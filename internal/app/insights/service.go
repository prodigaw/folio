package insights

import (
	"context"
	"fmt"
	"log/slog"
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
	detailCacheTTL           = 10 * time.Minute
	detailCacheStaleTTL      = 2 * time.Hour
	detailCacheMax           = 256
	liveQuoteCacheMax        = 512
	fundRefreshGap           = 12 * time.Hour
	nportRefreshGap          = 7 * 24 * time.Hour
	actionRefreshGap         = 7 * 24 * time.Hour
	calTTL                   = 30 * time.Minute
	moversTTL                = 3 * time.Minute
	tradingDaysTTL           = 12 * time.Hour
	holdingsErrCooldown      = 6 * time.Hour
	holdingsNonFilerCooldown = 24 * time.Hour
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

type watchMembersEntry struct {
	at      time.Time
	members []string
}

const watchMembersCacheMax = 64

type Service struct {
	cfgMgr    *config.Manager
	store     *sqlite.Store
	clock     *domain.MarketClock
	moomooCli *moomoo.RestClient
	schwabCli *schwab.Client
	secCli    *sec.Client

	mu                 sync.RWMutex
	fundRunning        bool
	lastFundAt         string
	lastFundErrors     []string
	detailCache        map[string]detailCacheEntry
	liveQuoteCache     map[string]liveQuoteEntry
	searchCache        map[string]searchCacheEntry
	watchMembersCache  map[string]watchMembersEntry
	holdingsAttemptAt  map[string]time.Time
	holdingsAttemptTTL map[string]time.Duration
	researchSF         singleflight.Group
	calendarSF         singleflight.Group
	radarSF            singleflight.Group
	searchSF           singleflight.Group
	moversSF           singleflight.Group

	bgMu     sync.Mutex
	bgClosed bool
	bgCtx    context.Context
	bgCancel context.CancelFunc
	bgWG     sync.WaitGroup
}

func NewService(cfgMgr *config.Manager, store *sqlite.Store, clock *domain.MarketClock, mm *moomoo.RestClient, sc *schwab.Client) *Service {
	bgCtx, bgCancel := context.WithCancel(context.Background())
	svc := &Service{
		cfgMgr:             cfgMgr,
		store:              store,
		clock:              clock,
		moomooCli:          mm,
		schwabCli:          sc,
		secCli:             sec.NewClient(),
		detailCache:        map[string]detailCacheEntry{},
		liveQuoteCache:     map[string]liveQuoteEntry{},
		searchCache:        map[string]searchCacheEntry{},
		watchMembersCache:  map[string]watchMembersEntry{},
		holdingsAttemptAt:  map[string]time.Time{},
		holdingsAttemptTTL: map[string]time.Duration{},
		bgCtx:              bgCtx,
		bgCancel:           bgCancel,
	}
	// Configure SEC EDGAR Fair-Access User-Agent from app.security_contact when provided.
	if cfgMgr != nil {
		if contact := strings.TrimSpace(cfgMgr.Current().App.SecurityContact); contact != "" {
			contact = strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(contact, "mailto:"), "MAILTO:"))
			if contact != "" && !strings.ContainsAny(contact, "\r\n") {
				svc.secCli.SetUserAgent(fmt.Sprintf("FolioWorkstation/4.2 (self-hosted personal research; %s)", contact))
			}
		}
	}
	// Restore persisted dynamic trading calendar on boot
	if days, src, upd, err := store.LoadTradingCalendar(context.Background(), "US"); err == nil && len(days) > 0 {
		clock.SetDynamicCalendar(days, src, upd)
	}
	return svc
}

// Close cancels and waits for all detached SWR background refresh goroutines.
func (s *Service) Close() {
	if s == nil {
		return
	}
	s.bgMu.Lock()
	s.bgClosed = true
	cancel := s.bgCancel
	s.bgMu.Unlock()
	if cancel != nil {
		cancel()
	}
	s.bgWG.Wait()
}

func (s *Service) tryAcquireBG() (context.Context, func(), bool) {
	if s == nil {
		return nil, nil, false
	}
	s.bgMu.Lock()
	if s.bgClosed {
		s.bgMu.Unlock()
		return nil, nil, false
	}
	ctx := s.bgCtx
	if ctx == nil {
		ctx = context.Background()
	}
	s.bgWG.Add(1)
	s.bgMu.Unlock()
	return ctx, s.bgWG.Done, true
}

func (s *Service) goBackground(name string, fn func(context.Context)) {
	if s == nil || fn == nil {
		return
	}
	ctx, done, ok := s.tryAcquireBG()
	if !ok {
		return
	}
	go func() {
		defer done()
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("insights background task panicked", "task", name, "panic", rec)
			}
		}()
		fn(ctx)
	}()
}

func (s *Service) isHoldingsCooldownActive(sym string, now time.Time) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	at, ok := s.holdingsAttemptAt[sym]
	if !ok {
		return false
	}
	cd := s.holdingsAttemptTTL[sym]
	if cd <= 0 {
		cd = holdingsErrCooldown
	}
	return now.Sub(at) < cd
}

func (s *Service) setHoldingsCooldown(sym string, now time.Time, cd time.Duration) {
	s.mu.Lock()
	if s.holdingsAttemptAt == nil {
		s.holdingsAttemptAt = map[string]time.Time{}
	}
	if s.holdingsAttemptTTL == nil {
		s.holdingsAttemptTTL = map[string]time.Duration{}
	}
	s.holdingsAttemptAt[sym] = now
	s.holdingsAttemptTTL[sym] = cd
	s.mu.Unlock()
}

func (s *Service) setHoldingsCooldownMin(sym string, now time.Time, cd time.Duration) {
	s.mu.Lock()
	if s.holdingsAttemptAt == nil {
		s.holdingsAttemptAt = map[string]time.Time{}
	}
	if s.holdingsAttemptTTL == nil {
		s.holdingsAttemptTTL = map[string]time.Duration{}
	}
	if prevAt, ok := s.holdingsAttemptAt[sym]; ok {
		prevCD := s.holdingsAttemptTTL[sym]
		if prevCD <= 0 {
			prevCD = holdingsErrCooldown
		}
		if prevAt.Add(prevCD).After(now.Add(cd)) {
			s.mu.Unlock()
			return
		}
	}
	s.holdingsAttemptAt[sym] = now
	s.holdingsAttemptTTL[sym] = cd
	s.mu.Unlock()
}

func (s *Service) clearHoldingsCooldown(sym string) {
	s.mu.Lock()
	delete(s.holdingsAttemptAt, sym)
	delete(s.holdingsAttemptTTL, sym)
	s.mu.Unlock()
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
		if s.moomooCli == nil || !s.moomooCli.Enabled() {
			meta["ok"] = false
			meta["reason"] = "moomoo_unavailable"
			return meta
		}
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

	symSet := make(map[string]struct{}, len(positions))
	heldSyms := make([]string, 0, len(positions))
	for _, p := range positions {
		sym := strings.ToUpper(strings.TrimSpace(p.Symbol))
		if sym == "" {
			continue
		}
		if _, dup := symSet[sym]; !dup {
			symSet[sym] = struct{}{}
			heldSyms = append(heldSyms, sym)
		}
	}
	existing, _ := s.store.GetFundamentalsBySymbols(ctx, heldSyms)
	isFundMap := map[string]bool{}
	var symbols []string
	for _, p := range positions {
		sym := strings.ToUpper(strings.TrimSpace(p.Symbol))
		if sym == "" {
			continue
		}
		at := strings.ToUpper(p.AssetType)
		prev := existing[sym]
		cat, hasCat := domain.LookupCatalogEntry(sym)
		// Recognize ETFs/funds even when a broker reports asset_type="EQUITY" (e.g. QQQ, SPCX)
		if at == "ETF" || at == "MUTUAL_FUND" || at == "COLLECTIVE_INVESTMENT" ||
			domain.IsETFDescription(p.Description) ||
			len(prev.Holdings) > 0 || prev.Style != "" ||
			(hasCat && cat.AssetType == "ETF") {
			isFundMap[sym] = true
		}
	}
	for sym := range symSet {
		symbols = append(symbols, sym)
	}
	sort.Strings(symbols)
	if secCli != nil {
		for _, sym := range symbols {
			if ctx.Err() != nil {
				break
			}
			if isFundMap[sym] {
				continue
			}
			fundCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			isReg := secCli.IsRegisteredFund(fundCtx, sym)
			cancel()
			if isReg {
				isFundMap[sym] = true
			}
		}
	}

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

		onCooldown := !force && s.isHoldingsCooldownActive(sym, now)
		needNPort := isFund && secCli != nil && needsNPortRefresh(prev, force) && !onCooldown
		needMoomoo := moomooOK && (force || prev.UpdatedAt == "")
		if moomooOK && !needMoomoo && prev.UpdatedAt != "" {
			if t, err := time.Parse(time.RFC3339, prev.UpdatedAt); err != nil || time.Since(t) >= fundRefreshGap {
				needMoomoo = true
			} else if isFund && len(prev.Holdings) == 0 && !onCooldown {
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
			nportErr := false
			nportNonFiler := false
			if needNPort {
				nportCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
				rep, err := secCli.FetchETFHoldings(nportCtx, sym)
				cancel()
				if err != nil {
					nportErr = true
					errs = append(errs, sym+" SEC N-PORT: "+err.Error())
					s.setHoldingsCooldown(sym, now, holdingsErrCooldown)
				} else if rep == nil || len(rep.Holdings) == 0 {
					nportNonFiler = true
					item.HoldingsUpdatedAt = now.Format(time.RFC3339)
					s.setHoldingsCooldown(sym, now, holdingsNonFilerCooldown)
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
			if needNPort && !nportErr && !nportNonFiler {
				if holdingsCoveragePct(item.Holdings) < domain.XRayMinPenetrationPct {
					s.setHoldingsCooldown(sym, now, holdingsErrCooldown)
				} else {
					s.clearHoldingsCooldown(sym)
				}
			}
			if needMoomoo && len(moomooHoldings) == 0 && len(item.Holdings) == 0 {
				s.setHoldingsCooldownMin(sym, now, holdingsErrCooldown)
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
	// Preserve cached fundamentals for penetrated ETF constituents so X-Ray sector
	// look-through does not lose GICS classifications on non-held constituent tickers.
	keepSet := make(map[string]struct{}, len(symSet)+64)
	for sym := range symSet {
		keepSet[sym] = struct{}{}
	}
	addConstituents := func(holdings []domain.ETFHolding) {
		for _, h := range holdings {
			cs := strings.ToUpper(strings.TrimSpace(h.Code))
			if cs != "" && !strings.Contains(cs, ":") {
				keepSet[cs] = struct{}{}
			}
		}
	}
	for _, f := range updated {
		addConstituents(f.Holdings)
	}
	for sym := range symSet {
		if ex, ok := existing[sym]; ok {
			addConstituents(ex.Holdings)
		}
	}
	_ = s.store.PruneFundamentals(ctx, keepSet)

	nowISO := now.Format(time.RFC3339)
	if len(errs) > 8 {
		errs = errs[:8]
	}
	s.mu.Lock()
	for sym := range s.holdingsAttemptAt {
		if _, held := symSet[sym]; !held {
			delete(s.holdingsAttemptAt, sym)
			delete(s.holdingsAttemptTTL, sym)
		}
	}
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
	if _, exists := s.detailCache[key]; !exists && len(s.detailCache) >= detailCacheMax {
		now := time.Now()
		for k, v := range s.detailCache {
			if now.Sub(v.at) > detailCacheStaleTTL {
				delete(s.detailCache, k)
			}
		}
		if len(s.detailCache) >= detailCacheMax {
			var oldestKey string
			var oldestAt time.Time
			for k, v := range s.detailCache {
				if oldestKey == "" || v.at.Before(oldestAt) {
					oldestKey = k
					oldestAt = v.at
				}
			}
			if oldestKey != "" {
				delete(s.detailCache, oldestKey)
			}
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
		if len(nportList) > 0 && nportCov >= baselineCov {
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
