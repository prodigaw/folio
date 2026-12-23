package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/schwab"
	"folio/internal/app/auth"
	"folio/internal/app/demo"
	"folio/internal/app/quotes"
	"folio/internal/domain"
)

// --- Auth & Health Handlers ---

// handleHealth exposes minimal status publicly (never leaks private stats to unauthenticated users!).
func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	if id.Mode != auth.ModeLocal && id.Mode != auth.ModeOwner {
		WriteOK(w, http.StatusOK, map[string]any{
			"status": "up",
			"time":   time.Now().UTC().Format(time.RFC3339),
		})
		return
	}
	WriteOK(w, http.StatusOK, map[string]any{
		"status":         "up",
		"mode":           s.engine.ModeName(),
		"mock":           s.cfgMgr.IsMock(),
		"positions":      s.store.GetPositionCount(r.Context()),
		"market_session": s.clock.EffectiveSession(time.Now()),
		"scheduler":      s.sched.Status(),
		"time":           time.Now().UTC().Format(time.RFC3339),
	})
}

func (s *Server) buildSessionPayload(ctx context.Context, id auth.Identity) map[string]any {
	cfg := s.cfgMgr.Snapshot()
	isOwner := id.Mode == auth.ModeLocal || id.Mode == auth.ModeOwner
	displayTZ := "Asia/Shanghai"
	refreshSec := 5
	ledgerMethod := "hifo"
	if isOwner {
		displayTZ = cfg.App.DisplayTimezone
		refreshSec = cfg.Web.RefreshSeconds
		ledgerMethod = cfg.Ledger.CostBasisMethod
	}
	payload := map[string]any{
		"authenticated":   isOwner,
		"mode":            id.Mode,
		"user":            id.Username,
		"auth_enabled":    id.AuthEnabled,
		"is_demo":         id.IsDemo,
		"has_auth_hint":   id.HasAuthHint,
		"public_demo":     cfg.Web.PublicDemo,
		"mock":            s.cfgMgr.IsMock(),
		"display_tz":      displayTZ,
		"refresh_seconds": refreshSec,
		"ledger_method":   ledgerMethod,
		"version":         appVersion,
	}
	if id.Mode == auth.ModeOwner {
		payload["mfa_enabled"] = s.authSvc.IsMFAEnabled(ctx, id.Username)
	}
	return payload
}

func (s *Server) handleAuthSession(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	WriteOK(w, http.StatusOK, s.buildSessionPayload(r.Context(), id))
}

// handleBootstrap coalesces initial session, slim portfolio state, workspace layout, and default
// equity curve into a single RTT to eliminate the multi-hop client startup waterfall while preserving
// strict identity isolation.
func (s *Server) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id := GetIdentity(r)

	canLoad := id.Mode == auth.ModeLocal || id.Mode == auth.ModeOwner || id.Mode == auth.ModeDemo
	if !canLoad {
		WriteOK(w, http.StatusOK, map[string]any{
			"session":          s.buildSessionPayload(ctx, id),
			"state":            nil,
			"workspace_layout": nil,
			"equity_curve":     nil,
		})
		return
	}

	slim := r.URL.Query().Get("slim") != "0"
	curveRange := normalizeCurveRange(r.URL.Query().Get("curve_range"))
	rawCurveBench := strings.TrimSpace(r.URL.Query().Get("curve_benchmark"))
	curveBench := normalizeCurveBenchmark(rawCurveBench)
	if rawCurveBench == "" {
		curveBench = "SPY"
	}

	ttl := 5 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 30 * time.Second
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	cacheKey := fmt.Sprintf("bootstrap:%s:%s:%v:%v:%s:%s", id.Mode, id.Username, id.HasAuthHint, slim, curveRange, curveBench)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, ttl, ver, !id.IsDemo, func(computeCtx context.Context) (any, error) {
		sessionPayload := s.buildSessionPayload(computeCtx, id)
		var (
			wg            sync.WaitGroup
			statePayload  map[string]any
			stateErr      error
			layoutPayload map[string]any
			layoutErr     error
			curvePayload  map[string]any
			curveErr      error
		)
		wg.Add(3)
		go func() {
			defer wg.Done()
			defer func() {
				if rec := recover(); rec != nil {
					slog.Error("bootstrap state goroutine panicked", "panic", rec)
					stateErr = errors.New("bootstrap state panicked")
				}
			}()
			statePayload, stateErr = s.buildStatePayload(computeCtx, id, slim)
		}()
		go func() {
			defer wg.Done()
			defer func() {
				if rec := recover(); rec != nil {
					slog.Error("bootstrap workspace layout goroutine panicked", "panic", rec)
					layoutErr = errors.New("bootstrap layout panicked")
				}
			}()
			lp, err := s.buildWorkspaceLayoutPayload(computeCtx, id)
			if err != nil {
				layoutErr = err
				return
			}
			layoutPayload = lp
		}()
		go func() {
			defer wg.Done()
			defer func() {
				if rec := recover(); rec != nil {
					slog.Error("bootstrap equity curve goroutine panicked", "panic", rec)
					curveErr = errors.New("bootstrap curve panicked")
				}
			}()
			cp, err := s.buildEquityCurvePayload(computeCtx, id, curveRange, 0, curveBench)
			if err != nil {
				curveErr = err
				return
			}
			curvePayload = cp
		}()
		wg.Wait()

		if stateErr != nil {
			slog.Error("bootstrap portfolio summary error", "err", stateErr)
			return uncacheablePayload{data: map[string]any{
				"session":          sessionPayload,
				"state":            nil,
				"workspace_layout": layoutPayload,
				"equity_curve":     curvePayload,
			}}, nil
		}
		payload := map[string]any{
			"session":          sessionPayload,
			"state":            statePayload,
			"workspace_layout": layoutPayload,
			"equity_curve":     curvePayload,
		}
		if layoutErr != nil || curveErr != nil {
			return uncacheablePayload{data: payload}, nil
		}
		return payload, nil
	}, nil)
}

func (s *Server) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	WriteOK(w, http.StatusOK, map[string]any{
		"user":         id.Username,
		"auth_enabled": id.AuthEnabled,
		"mode":         id.Mode,
		"mfa_enabled":  s.authSvc.IsMFAEnabled(r.Context(), id.Username),
	})
}

func writeAuthError(w http.ResponseWriter, err error, fallbackMsg string) {
	if ae, ok := err.(*auth.AuthError); ok {
		if ae.RetryAfter > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(ae.RetryAfter))
		}
		WriteError(w, ae.Status, ae.Code, ae.Message)
		return
	}
	WriteError(w, http.StatusInternalServerError, "auth_error", fallbackMsg)
}

func (s *Server) handleAuthLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username     string `json:"username"`
		User         string `json:"user"`
		Password     string `json:"password"`
		P            string `json:"p"`
		TOTPCode     string `json:"totp_code"`
		Code         string `json:"code"`
		RecoveryCode string `json:"recovery_code"`
	}
	if err := DecodeJSON(r, 16*1024, &body); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	user := body.Username
	if user == "" {
		user = body.User
	}
	pass := body.Password
	if pass == "" {
		pass = body.P
	}
	mfaCode := body.TOTPCode
	if mfaCode == "" {
		mfaCode = body.Code
	}
	if mfaCode == "" {
		mfaCode = body.RecoveryCode
	}

	res, err := s.authSvc.LoginWithCode(r.Context(), r, user, pass, mfaCode)
	if err != nil {
		writeAuthError(w, err, "登录失败")
		return
	}
	if res.MFARequired {
		WriteOK(w, http.StatusOK, map[string]any{
			"mfa_required":  true,
			"mfa_challenge": res.MFAChallenge,
			"mfa_methods":   res.MFAMethods,
			"expires_in":    res.MFAExpiresIn,
		})
		return
	}
	if res.Token != "" {
		auth.SetSessionCookie(w, r, res.Token, res.TTLDays, s.cfgMgr.Current().App.TrustedProxies)
	}
	WriteOK(w, http.StatusOK, map[string]any{
		"user":                     res.Username,
		"auth_on":                  res.AuthOn,
		"expires_at":               res.ExpiresAt.Format(time.RFC3339),
		"ttl_days":                 res.TTLDays,
		"mfa_used_recovery":        res.MFAUsedRecovery,
		"recovery_codes_remaining": res.RecoveryRemaining,
	})
}

func (s *Server) handleAuthMFAVerify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		MFAChallenge string `json:"mfa_challenge"`
		Code         string `json:"code"`
	}
	if err := DecodeJSON(r, 16*1024, &body); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	res, err := s.authSvc.VerifyMFAChallenge(r.Context(), r, body.MFAChallenge, body.Code)
	if err != nil {
		writeAuthError(w, err, "二步验证失败")
		return
	}
	if res.Token != "" {
		auth.SetSessionCookie(w, r, res.Token, res.TTLDays, s.cfgMgr.Current().App.TrustedProxies)
	}
	WriteOK(w, http.StatusOK, map[string]any{
		"user":                     res.Username,
		"auth_on":                  res.AuthOn,
		"expires_at":               res.ExpiresAt.Format(time.RFC3339),
		"ttl_days":                 res.TTLDays,
		"mfa_used_recovery":        res.MFAUsedRecovery,
		"recovery_codes_remaining": res.RecoveryRemaining,
	})
}

func (s *Server) handleAuthMFAStatus(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	st, err := s.authSvc.MFAStatus(r.Context(), id.Username)
	if err != nil {
		writeAuthError(w, err, "读取 MFA 状态失败")
		return
	}
	WriteOK(w, http.StatusOK, st)
}

func (s *Server) handleAuthMFASetup(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	res, err := s.authSvc.BeginMFASetup(r.Context(), id.Username)
	if err != nil {
		writeAuthError(w, err, "初始化 MFA 密钥失败")
		return
	}
	WriteOK(w, http.StatusOK, res)
}

func (s *Server) handleAuthMFAEnable(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	var body struct {
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if err := DecodeJSON(r, 16*1024, &body); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	res, err := s.authSvc.ConfirmMFAEnable(r.Context(), r, id.Username, id.TokenHash, body.Password, body.Code)
	if err != nil {
		writeAuthError(w, err, "启用 MFA 失败")
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, res)
}

func (s *Server) handleAuthMFARegenerateRecovery(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	var body struct {
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if err := DecodeJSON(r, 16*1024, &body); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	codes, err := s.authSvc.RegenerateRecoveryCodes(r.Context(), r, id.Username, body.Password, body.Code)
	if err != nil {
		writeAuthError(w, err, "重置恢复码失败")
		return
	}
	WriteOK(w, http.StatusOK, map[string]any{
		"recovery_codes":           codes,
		"recovery_codes_remaining": len(codes),
	})
}

func (s *Server) handleAuthMFADisable(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	var body struct {
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if err := DecodeJSON(r, 16*1024, &body); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	if err := s.authSvc.DisableMFA(r.Context(), r, id.Username, id.TokenHash, body.Password, body.Code); err != nil {
		writeAuthError(w, err, "关闭 MFA 失败")
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, map[string]any{"enabled": false})
}

func (s *Server) handleAuthLogout(w http.ResponseWriter, r *http.Request) {
	s.authSvc.Logout(r.Context(), r)
	auth.ClearSessionCookie(w, r, s.cfgMgr.Current().App.TrustedProxies...)
	WriteOK(w, http.StatusOK, map[string]any{"logged_out": true})
}

// --- Portfolio & Market Handlers ---

func (s *Server) buildStatePayload(ctx context.Context, id auth.Identity, slim bool) (map[string]any, error) {
	cfg := s.cfgMgr.Snapshot()

	if id.IsDemo {
		pf := s.demoSvc.PortfolioSummary(ctx)
		demoMargins := demo.BuildDemoMarginSnapshots(pf)
		if slim {
			slimPortfolio(&pf)
		}
		session := s.clock.EffectiveSession(time.Now())
		demoSSE := 0
		if s.hub != nil {
			_, demoSSE = s.hub.RoleCounts()
		}
		return map[string]any{
			"is_demo":          true,
			"portfolio":        pf,
			"margin_snapshots": demoMargins,
			"pulse":            quotes.GenerateMockPulse(),
			"status": map[string]any{
				"mode":           "demo",
				"mock":           false,
				"health":         "healthy",
				"health_reason":  "访客演示模式（Schwab + IBKR 双券商仿真）",
				"market_session": session,
				"market_label":   domain.SessionLabel(session),
				"display_tz":     "Asia/Shanghai",
				"schwab":         map[string]any{"enabled": false, "mode": "demo"},
				"brokers": map[string]any{
					"schwab": map[string]any{"broker": "schwab", "label": "Charles Schwab", "enabled": true, "mode": "demo"},
					"ibkr":   map[string]any{"broker": "ibkr", "label": "Interactive Brokers", "enabled": true, "mode": "demo", "fractional": true},
				},
				"sse_clients": demoSSE,
				"moomoo":      map[string]any{"enabled": false, "group": "Demo", "present": pf.Count, "manage_mode": "readonly", "prune_scope": "none"},
				"quotes":      map[string]any{"provider": "demo", "last_source": "demo", "last_at": time.Now().UTC().Format(time.RFC3339), "priced": pf.PricedCount, "total": pf.Count, "errors": []string{}},
				"insights":    map[string]any{"enabled": true, "trading_days": map[string]any{"source": "demo"}},
				"trading":     map[string]any{"mode": "disabled", "enabled": false, "can_trade": false, "live": false, "dry_run": false, "mock": false, "require_preview": true, "max_order_notional": 0, "reason": "访客演示模式下不开放交易功能"},
				"updated_at":  time.Now().UTC().Format(time.RFC3339),
			},
			"events": []domain.SystemEvent{
				{ID: 1, Timestamp: time.Now().UTC().Add(-4 * time.Minute).Format(time.RFC3339), Level: "info", Category: "sync", Message: "示例组合已加载 9 只美股/ETF（跨越 Schwab 整股 + IBKR 碎股账户）"},
				{ID: 2, Timestamp: time.Now().UTC().Add(-2 * time.Minute).Format(time.RFC3339), Level: "info", Category: "quote", Message: "已接入 120 天 HIFO 税务批次流水、股息日历与 SPY 基准对比"},
			},
			"server": map[string]any{
				"version":         appVersion,
				"display_tz":      "Asia/Shanghai",
				"refresh_seconds": 5,
				"time":            time.Now().UTC().Format(time.RFC3339),
			},
		}, nil
	}

	var pf domain.PortfolioSummary
	var err error
	if slim {
		pf, err = s.engine.PortfolioSummaryLite(ctx)
	} else {
		pf, err = s.engine.PortfolioSummary(ctx)
	}
	if err != nil {
		return nil, err
	}
	if slim {
		slimPortfolio(&pf)
	}
	evLimit := 25
	if slim {
		evLimit = 15
	}
	events, _ := s.store.ListSystemEvents(ctx, evLimit)
	margins, _ := s.store.ListMarginSnapshots(ctx)

	return map[string]any{
		"is_demo":          false,
		"portfolio":        pf,
		"margin_snapshots": margins,
		"pulse":            s.quoteSvc.GetPulse(ctx),
		"status":           s.engine.StatusPayload(ctx, s.tradeSvc.Status()),
		"scheduler":        s.sched.Status(),
		"events":           events,
		"server": map[string]any{
			"version":         appVersion,
			"display_tz":      cfg.App.DisplayTimezone,
			"refresh_seconds": cfg.Web.RefreshSeconds,
			"time":            time.Now().UTC().Format(time.RFC3339),
		},
	}, nil
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	slim := r.URL.Query().Get("slim") == "1"
	ttl := 5 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 25 * time.Second
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	cacheKey := fmt.Sprintf("state:%s:%v", id.Mode, slim)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, ttl, ver, !id.IsDemo, func(ctx context.Context) (any, error) {
		return s.buildStatePayload(ctx, id, slim)
	}, func(err error) {
		slog.Error("portfolio summary error", "err", err)
		WriteError(w, http.StatusInternalServerError, "portfolio_error", "加载资产组合失败，请稍后重试")
	})
}

func (s *Server) buildEquityCurvePayload(ctx context.Context, id auth.Identity, rangeKey string, days int, bench string) (map[string]any, error) {
	metricsBench := bench
	if metricsBench == "" {
		metricsBench = "SPY"
	}

	if id.IsDemo {
		rows, metrics := s.demoSvc.EquityCurve(ctx, rangeKey, metricsBench)
		return map[string]any{
			"range":     rangeKey,
			"benchmark": bench,
			"rows":      rows,
			"metrics":   metrics,
		}, nil
	}

	loc := domain.LoadTimezoneCached(s.cfgMgr.Snapshot().App.DisplayTimezone)
	rows, err := s.store.QueryEquityCurveInTZ(ctx, rangeKey, days, loc)
	if err != nil {
		return nil, err
	}

	// Anchor tail of the curve with the live PortfolioSummaryLite (Total = MarketValue + Cash)
	// Lite skips heavy multi-decade fundamentals JSON blobs while preserving exact NAV totals & coverage.
	if pf, pfErr := s.engine.PortfolioSummaryLite(ctx); pfErr == nil && pf.TotalAssets > 0 && len(rows) > 0 {
		cfg := s.cfgMgr.Snapshot()
		minCov := cfg.Sync.MinSnapshotCoverage
		if pf.Count == 0 || pf.CoverageRatio >= minCov {
			loc := domain.LoadTimezoneCached(cfg.App.DisplayTimezone)
			now := time.Now()
			today := now.In(loc).Format("2006-01-02")
			pl := 0.0
			if pf.UnrealizedPL != nil {
				pl = *pf.UnrealizedPL
			}
			last := &rows[len(rows)-1]
			if last.Granularity == "intraday" {
				bucketSec := int64(600)
				if rangeKey == "1w" {
					bucketSec = 3600
				}
				tailTS := (now.UTC().Unix() / bucketSec) * bucketSec
				if tailTS > last.Timestamp {
					rows = append(rows, domain.EquitySnapshot{
						Granularity:   "intraday",
						BucketKey:     strconv.FormatInt(tailTS, 10),
						Day:           today,
						Timestamp:     tailTS,
						MarketValue:   pf.MarketValue,
						CostBasis:     pf.CostBasis,
						UnrealizedPL:  pl,
						DayChange:     pf.DayChange,
						Cash:          pf.Cash,
						Total:         pf.TotalAssets,
						PricedCount:   pf.PricedCount,
						TotalCount:    pf.Count,
						CoverageRatio: pf.CoverageRatio,
					})
				} else {
					last.MarketValue = pf.MarketValue
					last.CostBasis = pf.CostBasis
					last.UnrealizedPL = pl
					last.DayChange = pf.DayChange
					last.Cash = pf.Cash
					last.Total = pf.TotalAssets
				}
			} else if last.Day == today {
				last.MarketValue = pf.MarketValue
				last.CostBasis = pf.CostBasis
				last.UnrealizedPL = pl
				last.DayChange = pf.DayChange
				last.Cash = pf.Cash
				last.Total = pf.TotalAssets
			} else if last.Day < today {
				// Align tail anchor timestamp to 1-minute (active) / 10-minute (off-market) bucket
				// so repeated conditional GETs compute a stable ETag and return 0-byte 304 Not Modified.
				anchorBucket := int64(60)
				if s.isOffMarketNow() {
					anchorBucket = 600
				}
				tailTS := (now.UTC().Unix() / anchorBucket) * anchorBucket
				if tailTS <= last.Timestamp {
					tailTS = last.Timestamp + anchorBucket
				}
				rows = append(rows, domain.EquitySnapshot{
					Granularity:   last.Granularity,
					BucketKey:     today,
					Day:           today,
					Timestamp:     tailTS,
					MarketValue:   pf.MarketValue,
					CostBasis:     pf.CostBasis,
					UnrealizedPL:  pl,
					DayChange:     pf.DayChange,
					Cash:          pf.Cash,
					Total:         pf.TotalAssets,
					PricedCount:   pf.PricedCount,
					TotalCount:    pf.Count,
					CoverageRatio: pf.CoverageRatio,
				})
			}
		}
	}

	var benchBars []domain.BenchmarkBar
	if metricsBench != "" && len(rows) > 0 {
		benchBars = s.quoteSvc.BenchmarkBarsForRange(ctx, metricsBench, rangeKey, rows)
	}
	metrics := domain.ComputeEquityMetricsWithBenchmark(rangeKey, rows, metricsBench, benchBars)
	return map[string]any{
		"range":     rangeKey,
		"benchmark": bench,
		"rows":      rows,
		"metrics":   metrics,
	}, nil
}

func clampQueryStr(raw string, maxRunes int) string {
	s := strings.TrimSpace(raw)
	if maxRunes > 0 {
		if runes := []rune(s); len(runes) > maxRunes {
			return string(runes[:maxRunes])
		}
	}
	return s
}

func clampIntRange(v, minVal, maxVal int) int {
	if v < minVal {
		return minVal
	}
	if v > maxVal {
		return maxVal
	}
	return v
}

func (s *Server) handleEquityCurve(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	rangeKey := normalizeCurveRange(r.URL.Query().Get("range"))
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if days < 0 {
		days = 0
	} else if days > 3650 {
		days = 3650
	}
	bench := normalizeCurveBenchmark(r.URL.Query().Get("benchmark"))

	ttl := 30 * time.Second
	if id.IsDemo {
		ttl = 120 * time.Second
	} else if s.isOffMarketNow() {
		ttl = 5 * time.Minute
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	cacheKey := fmt.Sprintf("curve:%s:%s:%d:%s", id.Mode, rangeKey, days, bench)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "curve:"+string(id.Mode), ttl, ver, !id.IsDemo, false, func(ctx context.Context) (any, error) {
		return s.buildEquityCurvePayload(ctx, id, rangeKey, days, bench)
	}, func(err error) {
		slog.Error("equity curve query error", "err", err)
		WriteError(w, http.StatusInternalServerError, "curve_error", "查询净值曲线失败")
	})
}

func (s *Server) handleKlines(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	rawSym := strings.TrimSpace(r.URL.Query().Get("symbol"))
	if rawSym == "" {
		WriteError(w, http.StatusBadRequest, "missing_symbol", "缺少 symbol 参数")
		return
	}
	sym, symErr := domain.ValidateSymbol(rawSym)
	if symErr != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", symErr.Error())
		return
	}
	ktype, err := strconv.Atoi(r.URL.Query().Get("ktype"))
	if err != nil || ktype == 0 {
		ktype = 2
	}
	numStr := strings.TrimSpace(r.URL.Query().Get("num"))
	allHistory := r.URL.Query().Get("all") == "1" || strings.EqualFold(numStr, "all")
	num := 0
	if !allHistory && numStr != "" {
		parsedNum, parseErr := strconv.Atoi(numStr)
		if parseErr == nil && parsedNum > 0 {
			num = clampIntRange(parsedNum, 1, 5000)
		}
	}
	extended := r.URL.Query().Get("extended") == "1"
	startDate := strings.TrimSpace(r.URL.Query().Get("start"))
	var startCutoff int64
	if startDate != "" {
		parsedStart, startErr := time.Parse("2006-01-02", startDate)
		if startErr != nil {
			WriteError(w, http.StatusBadRequest, "invalid_start_date", "start 日期格式无效，请使用 YYYY-MM-DD")
			return
		}
		startCutoff = parsedStart.UTC().Unix()
	}
	endDate := strings.TrimSpace(r.URL.Query().Get("end"))
	if endDate != "" {
		if _, err := time.Parse("2006-01-02", endDate); err != nil {
			WriteError(w, http.StatusBadRequest, "invalid_end_date", "end 日期格式无效，请使用 YYYY-MM-DD")
			return
		}
	}

	ttl := 15 * time.Second
	if ktype == 2 || ktype == 3 || ktype == 4 || ktype == 5 || ktype == 11 {
		ttl = 60 * time.Second
	}
	if id.IsDemo {
		ttl = 120 * time.Second
	} else if s.isOffMarketNow() {
		ttl = 5 * time.Minute
	}
	// Pure market data: version 0 survives 3s WSS portfolio quote ticks (bounded by TTL).
	// Disable demo RAM cache (ttl = 0) for arbitrary custom date windows to prevent eviction churn.
	skipCache := id.IsDemo && (startDate != "" || endDate != "")
	if skipCache {
		ttl = 0
	}
	cacheKey := fmt.Sprintf("klines:%s:%s:%d:%d:%v:%s:%s", id.Mode, strings.ToUpper(sym), ktype, num, extended, startDate, endDate)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "klines:"+string(id.Mode), ttl, 0, !id.IsDemo, skipCache, func(ctx context.Context) (any, error) {
		var bars []domain.KlineBar
		var src string
		var kErr error
		if id.IsDemo {
			bars, src, kErr = s.quoteSvc.SyntheticKlines(sym, ktype, num, endDate)
		} else {
			bars, src, kErr = s.quoteSvc.Klines(ctx, sym, ktype, num, extended, id.IsDemo, endDate)
		}
		if kErr != nil {
			return nil, kErr
		}
		if startCutoff > 0 && len(bars) > 0 {
			filtered := make([]domain.KlineBar, 0, len(bars))
			for _, b := range bars {
				if b.Time >= startCutoff {
					filtered = append(filtered, b)
				}
			}
			bars = filtered
		}
		return map[string]any{
			"symbol": strings.ToUpper(sym),
			"ktype":  ktype,
			"source": src,
			"bars":   bars,
		}, nil
	}, func(kErr error) {
		WriteError(w, http.StatusBadRequest, "kline_error", kErr.Error())
	})
}

func (s *Server) loadFundamentalsForPortfolio(ctx context.Context, pf domain.PortfolioSummary, includeETFConstituents bool) map[string]domain.FundamentalData {
	if s.store == nil || len(pf.Positions) == 0 {
		return map[string]domain.FundamentalData{}
	}
	syms := make([]string, 0, len(pf.Positions))
	seen := make(map[string]bool, len(pf.Positions))
	for _, p := range pf.Positions {
		u := strings.ToUpper(strings.TrimSpace(p.Symbol))
		if u != "" && !seen[u] {
			seen[u] = true
			syms = append(syms, u)
		}
	}
	funds, err := s.store.GetFundamentalsBySymbols(ctx, syms)
	if err != nil || funds == nil {
		funds = map[string]domain.FundamentalData{}
	}
	if !includeETFConstituents {
		return funds
	}
	var extra []string
	for _, f := range funds {
		for _, h := range f.Holdings {
			u := strings.ToUpper(strings.TrimSpace(domain.PlainCode(h.Code)))
			if u != "" && !seen[u] {
				seen[u] = true
				extra = append(extra, u)
			}
		}
	}
	if len(extra) > 0 {
		if extraFunds, eErr := s.store.GetFundamentalsBySymbols(ctx, extra); eErr == nil {
			for k, v := range extraFunds {
				funds[k] = v
			}
		}
	}
	return funds
}

func isDemoCacheableAccountFilter(acct string) bool {
	switch strings.ToUpper(strings.TrimSpace(acct)) {
	case "", "ALL", "SCHWAB", "IBKR", "DEMO-SCHWAB-1", "DEMO-IBKR-1":
		return true
	default:
		return false
	}
}

func (s *Server) handleXRay(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	acctFilter := clampQueryStr(r.URL.Query().Get("account"), 128)
	ttl := 60 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 180 * time.Second
	}
	if id.IsDemo && !isDemoCacheableAccountFilter(acctFilter) {
		ttl = 0
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	cacheKey := fmt.Sprintf("xray:%s:%s", id.Mode, acctFilter)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, ttl, ver, !id.IsDemo, func(ctx context.Context) (any, error) {
		if id.IsDemo {
			return s.demoSvc.XRay(ctx, acctFilter), nil
		}
		pf, err := s.engine.PortfolioSummary(ctx)
		if err != nil {
			return nil, err
		}
		funds := s.loadFundamentalsForPortfolio(ctx, pf, true)
		return domain.ComputeXRay(pf, funds, acctFilter), nil
	}, func(err error) {
		slog.Error("xray portfolio error", "err", err)
		WriteError(w, http.StatusInternalServerError, "xray_error", "计算持仓穿透失败")
	})
}

func (s *Server) handleExportCSV(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	var pf domain.PortfolioSummary
	var err error
	filename := "folio_positions.csv"
	if id.IsDemo {
		pf = s.demoSvc.PortfolioSummary(r.Context())
		filename = "folio_demo_positions.csv"
	} else {
		pf, err = s.engine.PortfolioSummary(r.Context())
		if err != nil {
			slog.Error("export csv portfolio error", "err", err)
			WriteError(w, http.StatusInternalServerError, "export_error", "导出持仓数据失败")
			return
		}
	}
	csvBytes := domain.ExportPositionsCSV(pf)
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(csvBytes)
}

// --- Insights & Symbol Detail Handlers ---

func (s *Server) handleCalendar(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if days <= 0 {
		days = 14
	} else if days > 60 {
		days = 60
	}
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	ttl := 60 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 180 * time.Second
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.PositionVersion()*1_000_000 + s.engine.FundamentalsVersion()
	}
	cacheKey := fmt.Sprintf("calendar:%s:%d", id.Mode, days)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "calendar:"+string(id.Mode), ttl, ver, !id.IsDemo, force, func(ctx context.Context) (any, error) {
		var syms []string
		if id.IsDemo {
			pf := s.demoSvc.PortfolioSummary(ctx)
			for _, p := range pf.Positions {
				syms = append(syms, p.Symbol)
			}
		} else {
			pf, _ := s.engine.PortfolioSummaryLite(ctx)
			for _, p := range pf.Positions {
				syms = append(syms, p.Symbol)
			}
		}
		return s.insightSv.Calendar(ctx, syms, days, force, id.IsDemo), nil
	}, nil)
}

func (s *Server) handleMovers(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	ttl := 30 * time.Second
	if id.IsDemo {
		ttl = 120 * time.Second
	} else if s.isOffMarketNow() {
		ttl = 5 * time.Minute
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.PositionVersion()*1_000_000 + s.engine.FundamentalsVersion()
	}
	cacheKey := fmt.Sprintf("movers:%s", id.Mode)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "movers:"+string(id.Mode), ttl, ver, !id.IsDemo, force, func(ctx context.Context) (any, error) {
		var pf domain.PortfolioSummary
		if id.IsDemo {
			pf = s.demoSvc.PortfolioSummary(ctx)
		} else {
			pf, _ = s.engine.PortfolioSummaryLite(ctx)
		}
		return s.insightSv.Movers(ctx, pf, force, id.IsDemo), nil
	}, nil)
}

func (s *Server) handleSymbolDetail(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	sym, err := domain.ValidateSymbol(r.PathValue("symbol"))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	ttl := 15 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 60 * time.Second
	}
	cacheKey := fmt.Sprintf("symbol:%s:%s", id.Mode, sym)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "symbol:"+string(id.Mode), ttl, 0, !id.IsDemo, force, func(ctx context.Context) (any, error) {
		var demoQuotes map[string]domain.Quote
		if id.IsDemo {
			demoQuotes = s.demoSvc.GetQuotes(ctx)
		}
		return s.insightSv.SymbolDetail(ctx, sym, force, id.IsDemo, demoQuotes)
	}, func(err error) {
		slog.Error("symbol detail error", "symbol", sym, "err", err)
		WriteError(w, http.StatusInternalServerError, "symbol_detail_error", "加载标的详情失败")
	})
}

func (s *Server) handleFundamentalsRefresh(w http.ResponseWriter, r *http.Request) {
	pos, _ := s.store.GetAccountPositions(r.Context())
	res := s.insightSv.RefreshFundamentals(r.Context(), pos, true)
	if s.engine != nil {
		s.engine.InvalidateFundamentals()
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, res)
}

// --- Sync & CSV Import Handlers ---

func (s *Server) handleSync(w http.ResponseWriter, r *http.Request) {
	var body struct {
		What string `json:"what"`
	}
	if err := DecodeJSON(r, 16*1024, &body); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	what := strings.ToLower(strings.TrimSpace(body.What))
	if what == "" {
		what = "full"
	}
	ctx := r.Context()
	defer s.invalidateOwnerRespCache()
	switch what {
	case "full":
		WriteOK(w, http.StatusOK, s.engine.FullSync(ctx, "manual"))
	case "positions":
		WriteOK(w, http.StatusOK, s.engine.RefreshPositions(ctx, "manual"))
	case "quotes":
		WriteOK(w, http.StatusOK, s.engine.RefreshQuotes(ctx))
	case "watchlist":
		WriteOK(w, http.StatusOK, s.engine.SyncWatchlist(ctx, true))
	case "transactions":
		res := s.ledgerSvc.SyncTransactions(ctx, 90)
		if s.engine != nil {
			s.engine.InvalidateLedger()
		}
		WriteOK(w, http.StatusOK, res)
	case "benchmarks":
		WriteOK(w, http.StatusOK, map[string]any{"items": s.quoteSvc.RefreshBenchmarks(ctx)})
	default:
		WriteError(w, http.StatusBadRequest, "invalid_sync_target", "what 仅支持 full / positions / quotes / watchlist / transactions / benchmarks")
	}
}

func (s *Server) handleImportCSVPreview(w http.ResponseWriter, r *http.Request) {
	const maxCSVBytes = 3 * 1024 * 1024
	var body struct {
		Text string `json:"text"`
	}
	if err := DecodeJSON(r, maxCSVBytes+64*1024, &body); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	prev, err := schwab.PreviewGenericCSV(body.Text)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "csv_preview_error", err.Error())
		return
	}
	WriteOK(w, http.StatusOK, prev)
}

func (s *Server) handleImportCSV(w http.ResponseWriter, r *http.Request) {
	const maxCSVBytes = 3 * 1024 * 1024 // 3 MB limit
	ct := strings.ToLower(r.Header.Get("Content-Type"))
	filename := strings.TrimSpace(r.URL.Query().Get("name"))
	var csvText string
	var mode string
	var brokerLabel string
	var accountLabel string
	var colMapping map[string]int

	if strings.Contains(ct, "application/json") {
		var body struct {
			Text          string         `json:"text"`
			Name          string         `json:"name"`
			Mode          string         `json:"mode"`
			BrokerLabel   string         `json:"broker_label"`
			AccountLabel  string         `json:"account_label"`
			ColumnMapping map[string]int `json:"column_mapping"`
		}
		if err := DecodeJSON(r, maxCSVBytes+64*1024, &body); err != nil {
			WriteDecodeJSONError(w, err)
			return
		}
		csvText = body.Text
		if body.Name != "" {
			filename = body.Name
		}
		mode = strings.ToLower(strings.TrimSpace(body.Mode))
		brokerLabel = strings.TrimSpace(body.BrokerLabel)
		accountLabel = strings.TrimSpace(body.AccountLabel)
		colMapping = body.ColumnMapping
	} else {
		defer r.Body.Close()
		raw, err := io.ReadAll(io.LimitReader(r.Body, maxCSVBytes+1))
		if err != nil {
			WriteError(w, http.StatusBadRequest, "read_error", "读取 CSV 失败")
			return
		}
		if len(raw) > maxCSVBytes {
			WriteError(w, http.StatusRequestEntityTooLarge, "file_too_large", "CSV 文件不能超过 3 MB")
			return
		}
		trimmed := strings.TrimSpace(string(raw))
		if strings.HasPrefix(trimmed, "{") && strings.HasSuffix(trimmed, "}") {
			var body struct {
				Text string `json:"text"`
				Name string `json:"name"`
			}
			if jsonErr := json.Unmarshal(raw, &body); jsonErr == nil && body.Text != "" {
				csvText = body.Text
				if body.Name != "" {
					filename = body.Name
				}
			} else {
				csvText = string(raw)
			}
		} else {
			csvText = string(raw)
		}
	}

	filename = strings.ReplaceAll(strings.TrimSpace(filename), "\\", "/")
	if filename != "" {
		filename = filepath.Base(filename)
	}
	if filename == "" || filename == "." || filename == "/" {
		filename = "pasted.csv"
	}
	if runes := []rune(filename); len(runes) > 128 {
		filename = string(runes[:128])
	}
	var (
		res map[string]any
		err error
	)
	if mode == "generic" || len(colMapping) > 0 || (brokerLabel != "" && !strings.EqualFold(brokerLabel, "schwab")) {
		res, err = s.engine.ImportMappedCSV(r.Context(), csvText, filename, brokerLabel, accountLabel, colMapping)
	} else {
		res, err = s.engine.ImportCSV(r.Context(), csvText, filename)
	}
	if err != nil {
		if isUserCSVImportError(err) {
			WriteError(w, http.StatusBadRequest, "csv_parse_error", err.Error())
			return
		}
		slog.Error("import csv internal error", "filename", filename, "err", err)
		WriteError(w, http.StatusInternalServerError, "csv_import_error", "导入 CSV 失败，请稍后重试")
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, res)
}

func isUserCSVImportError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	for _, marker := range []string{
		"仅当 schwab.mode=csv",
		"模拟沙盒模式",
		"CSV 内容为空",
		"CSV 未包含任何有效持仓",
		"文件内容为空",
		"找不到表头",
		"没有解析到任何持仓",
		"未读取到有效 CSV 行",
		"未找到包含多列的表头行",
		"列映射必须至少指定",
		"按当前列映射未解析出任何有效美股持仓",
	} {
		if strings.Contains(msg, marker) {
			return true
		}
	}
	return false
}

func (s *Server) handleImportTemplate(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="positions_template.csv"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(domain.TemplateCSV()))
}

func slimPortfolio(pf *domain.PortfolioSummary) {
	if pf == nil || len(pf.Positions) == 0 {
		return
	}
	heavyKeys := []string{"holdings", "etf_dist", "splits", "buybacks", "plates"}
	positions := make([]domain.AggregatedPosition, len(pf.Positions))
	copy(positions, pf.Positions)
	for i := range positions {
		if positions[i].Fund != nil {
			trimmed := make(map[string]any, len(positions[i].Fund))
			for k, v := range positions[i].Fund {
				skip := false
				for _, hk := range heavyKeys {
					if k == hk {
						skip = true
						break
					}
				}
				if !skip {
					trimmed[k] = v
				}
			}
			positions[i].Fund = trimmed
		}
	}
	pf.Positions = positions
}
