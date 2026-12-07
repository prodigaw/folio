package insights

import (
	"context"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/adapters/schwab"
	"folio/internal/adapters/sec"
	"folio/internal/app/demo"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"golang.org/x/sync/singleflight"
)

const (
	detailCacheTTL      = 10 * time.Minute
	detailCacheStaleTTL = 2 * time.Hour
	detailCacheMax      = 256
	liveQuoteCacheMax   = 512
	fundRefreshGap      = 12 * time.Hour
	actionRefreshGap    = 7 * 24 * time.Hour
	calTTL              = 30 * time.Minute
	moversTTL           = 3 * time.Minute
	tradingDaysTTL      = 12 * time.Hour
)

type detailCacheEntry struct {
	at         time.Time
	isETF      bool
	staticFund domain.FundamentalData
	schwabFund map[string]any
	valuation  any
	analyst    any
	short      any
	profile    map[string]any
	flow       any
	errors     []string
}

type liveQuoteEntry struct {
	at    time.Time
	quote domain.Quote
}

type Service struct {
	cfgMgr    *config.Manager
	store     *sqlite.Store
	clock     *domain.MarketClock
	moomooCli *moomoo.RestClient
	schwabCli *schwab.Client
	secCli    *sec.Client

	mu             sync.RWMutex
	fundRunning    bool
	lastFundAt     string
	lastFundErrors []string
	detailCache    map[string]detailCacheEntry
	liveQuoteCache map[string]liveQuoteEntry
	searchCache    map[string]searchCacheEntry
	researchSF     singleflight.Group
}

func NewService(cfgMgr *config.Manager, store *sqlite.Store, clock *domain.MarketClock, mm *moomoo.RestClient, sc *schwab.Client) *Service {
	svc := &Service{
		cfgMgr:         cfgMgr,
		store:          store,
		clock:          clock,
		moomooCli:      mm,
		schwabCli:      sc,
		secCli:         sec.NewClient(),
		detailCache:    map[string]detailCacheEntry{},
		liveQuoteCache: map[string]liveQuoteEntry{},
		searchCache:    map[string]searchCacheEntry{},
	}
	// Restore persisted dynamic trading calendar on boot
	if days, src, upd, err := store.LoadTradingCalendar(context.Background(), "US"); err == nil && len(days) > 0 {
		clock.SetDynamicCalendar(days, src, upd)
	}
	return svc
}

func (s *Service) Enabled() bool {
	return s.cfgMgr.IsMock() ||
		(s.moomooCli != nil && s.moomooCli.Enabled()) ||
		(s.schwabCli != nil && s.schwabCli.Enabled())
}

// RefreshTradingDays syncs [-20d, +420d] dynamic trading days (including half-days).
func (s *Service) RefreshTradingDays(ctx context.Context, force bool) map[string]any {
	meta := s.clock.CalendarMeta()
	if !force {
		if upd, ok := meta["updated_at"].(string); ok && upd != "" {
			if t, err := time.Parse(time.RFC3339, upd); err == nil && time.Since(t) < tradingDaysTTL {
				meta["ok"] = true
				meta["skipped"] = true
				return meta
			}
		}
	}
	if !s.Enabled() {
		meta["ok"] = false
		return meta
	}

	today := s.clock.NowET()
	var days []domain.TradingDayInfo
	src := "mock"
	if s.cfgMgr.IsMock() {
		for offset := -20; offset <= 420; offset++ {
			d := today.AddDate(0, 0, offset)
			if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
				continue
			}
			if domain.IsNYSEHoliday(d.Year(), d.Month(), d.Day()) {
				continue
			}
			dt, secs := "WHOLE", 23400
			if domain.IsNYSEHalfDay(d.Year(), d.Month(), d.Day()) {
				dt, secs = "MORNING", 12600
			}
			days = append(days, domain.TradingDayInfo{
				Date:         d.Format("2006-01-02"),
				DayType:      dt,
				TradeSeconds: secs,
			})
		}
	} else {
		src = "moomoo"
		start := today.AddDate(0, 0, -20).Format("2006-01-02")
		end := today.AddDate(0, 0, 420).Format("2006-01-02")
		var err error
		days, err = s.moomooCli.TradingDays(ctx, s.cfgMgr.Current().Moomoo.MarketPrefix, start, end)
		if err != nil {
			meta["ok"] = false
			meta["error"] = err.Error()
			return meta
		}
	}
	if len(days) > 0 {
		_ = s.store.SaveTradingCalendar(ctx, "US", days, src)
		s.clock.SetDynamicCalendar(days, src, time.Now().UTC().Format(time.RFC3339))
	}
	out := s.clock.CalendarMeta()
	out["ok"] = len(days) > 0
	return out
}

// RefreshFundamentals fetches dividends, sector plates, ETF/MutualFund holdings & sector distributions,
// style boxes, splits, and buybacks for held symbols (12h / 7d cadence).
func (s *Service) RefreshFundamentals(ctx context.Context, positions []domain.AccountPosition, force bool) map[string]any {
	if len(positions) == 0 {
		return map[string]any{"ok": true, "count": 0, "skipped": true}
	}

	if s.cfgMgr.IsMock() {
		baseF := demo.BaseFundamentals(s.clock.NowET())
		items := make([]domain.FundamentalData, 0, len(baseF))
		for _, v := range baseF {
			items = append(items, v)
		}
		_ = s.store.UpsertFundamentals(ctx, items)
		nowISO := time.Now().UTC().Format(time.RFC3339)
		s.mu.Lock()
		s.lastFundAt = nowISO
		s.lastFundErrors = nil
		s.mu.Unlock()
		return map[string]any{"ok": true, "count": len(items), "at": nowISO}
	}

	if s.moomooCli == nil || !s.moomooCli.Enabled() {
		return map[string]any{"ok": false, "reason": "moomoo_unavailable"}
	}

	s.mu.Lock()
	if s.fundRunning {
		s.mu.Unlock()
		return map[string]any{"ok": false, "reason": "already_running"}
	}
	s.fundRunning = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.fundRunning = false
		s.mu.Unlock()
	}()

	existing, _ := s.store.GetFundamentals(ctx)
	isFundMap := map[string]bool{}
	symSet := map[string]struct{}{}
	var symbols []string
	for _, p := range positions {
		symSet[p.Symbol] = struct{}{}
		at := strings.ToUpper(p.AssetType)
		// Fixed: fetch ETF/fund composition for BOTH ETF and MUTUAL_FUND/COLLECTIVE_INVESTMENT!
		if at == "ETF" || at == "MUTUAL_FUND" || at == "COLLECTIVE_INVESTMENT" || strings.Contains(strings.ToUpper(p.Description), "ETF") {
			isFundMap[p.Symbol] = true
		}
	}
	for sym := range symSet {
		symbols = append(symbols, sym)
	}
	sort.Strings(symbols)

	cfg := s.cfgMgr.Current()
	now := time.Now().UTC()
	nowET := s.clock.NowET()
	var updated []domain.FundamentalData
	var errs []string

	for i, sym := range symbols {
		if ctx.Err() != nil {
			break
		}
		prev := existing[sym]
		if !force && prev.UpdatedAt != "" {
			if t, err := time.Parse(time.RFC3339, prev.UpdatedAt); err == nil && time.Since(t) < fundRefreshGap {
				if !isFundMap[sym] || len(prev.Holdings) > 0 {
					continue
				}
			}
		}

		code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
		esc := url.PathEscape(code)
		item := prev
		item.Symbol = sym
		hadErr := false

		// 1) Dividends
		if dData, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/"+esc+"/corporate-actions/dividends", nil); err == nil {
			recs := parseMoomooDividends(dData)
			item.DivHistory, item.DivPsTTM, item.DivCount, item.LastEx, item.NextEx, item.NextPs, item.EstimatedNextPs =
				domain.ComputeDividendSummary(recs, nowET)
		} else {
			errs = append(errs, sym+" 分红: "+err.Error())
			hadErr = true
		}

		// 2) Industry & Concept Plates
		if pData, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/"+esc+"/owner-plate", nil); err == nil {
			ind, sec, plates := parseMoomooPlates(pData)
			item.Industry = ind
			item.Sector = sec
			item.Plates = plates
		} else {
			errs = append(errs, sym+" 行业: "+err.Error())
			hadErr = true
		}

		// 3) ETF / Fund penetration datasets
		if isFundMap[sym] {
			if hData, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/"+esc+"/etf/top-holdings", nil); err == nil {
				item.Holdings = parseMoomooETFHoldings(hData)
			} else {
				errs = append(errs, sym+" 基金成分: "+err.Error())
				hadErr = true
			}
			if distData, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/"+esc+"/etf/investment-distribution", nil); err == nil {
				item.ETFDist = parseMoomooETFDist(distData)
			} else {
				errs = append(errs, sym+" 基金行业: "+err.Error())
				hadErr = true
			}
			if sbData, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/"+esc+"/etf/style-box", nil); err == nil {
				item.Style, item.StyleCode, item.StyleSize, item.StyleTone = parseMoomooStyleBox(sbData)
			}
		}

		// 4) Splits & Buybacks (7-day cadence for non-funds)
		needAct := force || item.ActionsUpdatedAt == ""
		if !needAct {
			if t, err := time.Parse(time.RFC3339, item.ActionsUpdatedAt); err != nil || time.Since(t) >= actionRefreshGap {
				needAct = true
			}
		}
		if needAct && !isFundMap[sym] {
			if spData, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/"+esc+"/corporate-actions/splits", nil); err == nil {
				item.Splits = parseMoomooSplits(spData)
			}
			if bbData, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/"+esc+"/corporate-actions/buybacks", url.Values{"limit": {"20"}}); err == nil {
				item.Buybacks = parseMoomooBuybacks(bbData)
			}
			item.ActionsUpdatedAt = now.Format(time.RFC3339)
		}

		if !hadErr {
			item.UpdatedAt = now.Format(time.RFC3339)
		}
		updated = append(updated, item)
		if i+1 < len(symbols) {
			select {
			case <-ctx.Done():
			case <-time.After(600 * time.Millisecond):
			}
		}
	}

	if len(updated) > 0 {
		_ = s.store.UpsertFundamentals(ctx, updated)
	}
	_ = s.store.PruneFundamentals(ctx, symSet)

	nowISO := now.Format(time.RFC3339)
	if len(errs) > 8 {
		errs = errs[:8]
	}
	s.mu.Lock()
	s.lastFundAt = nowISO
	s.lastFundErrors = errs
	s.mu.Unlock()
	return map[string]any{"ok": true, "count": len(updated), "errors": errs, "at": nowISO}
}

func (s *Service) Status() map[string]any {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return map[string]any{
		"enabled":      s.Enabled(),
		"fund_running": s.fundRunning,
		"last_fund_at": s.lastFundAt,
		"fund_errors":  s.lastFundErrors,
		"trading_days": s.clock.CalendarMeta(),
	}
}

func (s *Service) putDetailCache(key string, entry detailCacheEntry) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.detailCache) >= detailCacheMax {
		for k := range s.detailCache {
			delete(s.detailCache, k)
			break
		}
	}
	s.detailCache[key] = entry
}

func cleanStr(v any) string {
	if v == nil {
		return ""
	}
	s := strings.TrimSpace(fmt.Sprint(v))
	if s == "<nil>" {
		return ""
	}
	return s
}

func safePrefix(s string, n int) string {
	if s == "<nil>" {
		return ""
	}
	if len(s) > n {
		return s[:n]
	}
	return s
}
