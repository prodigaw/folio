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
	nportRefreshGap     = 7 * 24 * time.Hour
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

func (s *Service) SetSECClient(cli *sec.Client) {
	s.mu.Lock()
	s.secCli = cli
	s.mu.Unlock()
}

func (s *Service) secClient() *sec.Client {
	s.mu.RLock()
	cli := s.secCli
	s.mu.RUnlock()
	return cli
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

	moomooOK := s.moomooCli != nil && s.moomooCli.Enabled()
	secCli := s.secClient()
	if !moomooOK && secCli == nil {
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
		prev := existing[p.Symbol]
		cat, hasCat := domain.LookupCatalogEntry(p.Symbol)
		// Recognize ETFs/funds even when a broker reports asset_type="EQUITY" (e.g. QQQ, SPCX)
		if at == "ETF" || at == "MUTUAL_FUND" || at == "COLLECTIVE_INVESTMENT" ||
			strings.Contains(strings.ToUpper(p.Description), "ETF") ||
			len(prev.Holdings) > 0 || prev.Style != "" ||
			(hasCat && cat.AssetType == "ETF") ||
			(secCli != nil && secCli.IsRegisteredFund(ctx, p.Symbol)) {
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
		isFund := isFundMap[sym]
		if !moomooOK && !isFund {
			continue
		}

		needNPort := isFund && secCli != nil && needsNPortRefresh(prev, force)
		needMoomoo := moomooOK && (force || prev.UpdatedAt == "")
		if moomooOK && !needMoomoo && prev.UpdatedAt != "" {
			if t, err := time.Parse(time.RFC3339, prev.UpdatedAt); err != nil || time.Since(t) >= fundRefreshGap {
				needMoomoo = true
			} else if isFund && len(prev.Holdings) == 0 {
				needMoomoo = true
			}
		}
		if !needMoomoo && !needNPort {
			continue
		}

		code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
		esc := url.PathEscape(code)
		item := prev
		item.Symbol = sym
		hadErr := false

		var moomooHoldings []domain.ETFHolding
		if needMoomoo {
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
				ind, secName, plates := parseMoomooPlates(pData)
				item.Industry = ind
				item.Sector = secName
				item.Plates = plates
			} else {
				errs = append(errs, sym+" 行业: "+err.Error())
				hadErr = true
			}

			// 3) ETF / Fund penetration datasets (Moomoo top holdings + sector dist + style box)
			if isFund {
				if hData, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/"+esc+"/etf/top-holdings", nil); err == nil {
					moomooHoldings = parseMoomooETFHoldings(hData)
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
			if needAct && !isFund {
				if spData, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/"+esc+"/corporate-actions/splits", nil); err == nil {
					item.Splits = parseMoomooSplits(spData)
				}
				if bbData, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/"+esc+"/corporate-actions/buybacks", url.Values{"limit": {"20"}}); err == nil {
					item.Buybacks = parseMoomooBuybacks(bbData)
				}
				item.ActionsUpdatedAt = now.Format(time.RFC3339)
			}
		}

		// 5) SEC Form NPORT-P full look-through holdings enrichment (covers ~98-100% of ETF constituents)
		if isFund {
			var nportRep *sec.NPortReport
			if needNPort {
				nportCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
				rep, err := secCli.FetchETFHoldings(nportCtx, sym)
				cancel()
				if err != nil {
					errs = append(errs, sym+" SEC N-PORT: "+err.Error())
				} else {
					nportRep = rep
					item.HoldingsUpdatedAt = now.Format(time.RFC3339)
				}
			}
			merged, src, asOf := mergeETFHoldings(item.Holdings, item.HoldingsSource, item.HoldingsAsOf, moomooHoldings, nportRep)
			if len(merged) > 0 {
				item.Holdings = merged
				item.HoldingsSource = src
				item.HoldingsAsOf = asOf
			}
		}

		if needMoomoo && !hadErr {
			item.UpdatedAt = now.Format(time.RFC3339)
		}
		updated = append(updated, item)
		if needMoomoo && i+1 < len(symbols) {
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

func holdingsCoveragePct(list []domain.ETFHolding) float64 {
	sum := 0.0
	for _, h := range list {
		if h.Pct > 0 {
			sum += h.Pct
		}
	}
	if sum > 100.0 {
		return 100.0
	}
	return sum
}

func needsNPortRefresh(prev domain.FundamentalData, force bool) bool {
	if force {
		return true
	}
	if prev.HoldingsUpdatedAt == "" {
		return true
	}
	// Retry once if a legacy record has holdings without source attribution or an incomplete <30% SEC N-PORT snapshot.
	if len(prev.Holdings) > 0 && prev.HoldingsSource == "" {
		return true
	}
	if prev.HoldingsSource == "sec_nport" && holdingsCoveragePct(prev.Holdings) < domain.XRayMinPenetrationPct {
		return true
	}
	t, err := time.Parse(time.RFC3339, prev.HoldingsUpdatedAt)
	if err != nil {
		return true
	}
	return time.Since(t) >= nportRefreshGap
}

// mergeETFHoldings chooses the deepest holdings dataset between SEC Form NPORT-P (full look-through)
// and Moomoo top-holdings (typically Top 10), enriching N-PORT rows with clean display names where available.
func mergeETFHoldings(
	prev []domain.ETFHolding,
	prevSrc, prevAsOf string,
	moomooH []domain.ETFHolding,
	nport *sec.NPortReport,
) ([]domain.ETFHolding, string, string) {
	moomooNames := map[string]string{}
	for _, h := range moomooH {
		pc := domain.PlainCode(h.Code)
		if pc != "" && h.Name != "" {
			moomooNames[pc] = h.Name
		}
	}

	prevCov := holdingsCoveragePct(prev)
	moomooCov := holdingsCoveragePct(moomooH)
	baselineCov := moomooCov
	if prevCov > baselineCov {
		baselineCov = prevCov
	}

	if nport != nil && len(nport.Holdings) > 0 {
		nportList := make([]domain.ETFHolding, 0, len(nport.Holdings))
		for _, h := range nport.Holdings {
			if h.Pct <= 0 || h.Code == "" {
				continue
			}
			name := h.Name
			if alt, ok := moomooNames[h.Code]; ok && alt != "" && (h.AssetClass == "" || h.AssetClass == "equity") {
				name = alt
			}
			nportList = append(nportList, domain.ETFHolding{
				Code:       h.Code,
				Name:       name,
				Pct:        h.Pct,
				AssetClass: h.AssetClass,
			})
		}
		nportCov := holdingsCoveragePct(nportList)
		// Never downgrade a higher-coverage existing/Moomoo dataset to a sparse N-PORT snapshot.
		if len(nportList) > 0 && (nportCov >= baselineCov || (nportCov >= domain.XRayMinPenetrationPct && len(nportList) > len(moomooH) && nportCov >= moomooCov)) {
			return nportList, "sec_nport", nport.ReportDate
		}
	}

	// Preserve existing SEC N-PORT full dataset when only Moomoo Top-10 was refreshed on a 12h cycle.
	if prevSrc == "sec_nport" && len(prev) > 0 && prevCov > moomooCov+5.0 {
		return prev, prevSrc, prevAsOf
	}

	if len(moomooH) > 0 {
		return moomooH, "moomoo", ""
	}
	if len(prev) > 0 && prevSrc == "" {
		return prev, "moomoo", prevAsOf
	}
	return prev, prevSrc, prevAsOf
}
