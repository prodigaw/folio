package insights

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/adapters/schwab"
	"folio/internal/adapters/sec"
	"folio/internal/app/demo"
	"folio/internal/app/quotes"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
	"golang.org/x/sync/errgroup"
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

var macroCN = map[string]string{
	"Retail Sales (MoM)":                        "零售销售（环比）",
	"Retail Sales (YoY)":                        "零售销售（同比）",
	"Core Retail Sales (MoM)":                   "核心零售销售（环比）",
	"Core Retail Sales (YoY)":                   "核心零售销售（同比）",
	"CPI (YoY)":                                 "CPI 物价指数（同比）",
	"CPI (MoM)":                                 "CPI 物价指数（环比）",
	"Core CPI (YoY)":                            "核心 CPI（同比）",
	"Core CPI (MoM)":                            "核心 CPI（环比）",
	"Core PCE Price Index (YoY)":                "核心 PCE 物价指数（同比）",
	"Core PCE Price Index (MoM)":                "核心 PCE 物价指数（环比）",
	"PCE Price Index (YoY)":                     "PCE 物价指数（同比）",
	"Nonfarm Payrolls":                          "非农就业人数",
	"Unemployment Rate":                         "失业率",
	"Initial Jobless Claims":                    "初请失业救济人数",
	"Continuing Jobless Claims":                 "续请失业救济人数",
	"ADP Employment Change":                     "ADP 就业人数变化",
	"ADP Employment Change Weekly":              "ADP 周度就业变化",
	"ISM Manufacturing PMI":                     "ISM 制造业 PMI",
	"ISM Services PMI":                          "ISM 服务业 PMI",
	"S&P 500 Non-Manufacturing PMI":             "标普 500 非制造业 PMI",
	"Chicago PMI":                               "芝加哥 PMI",
	"Dallas Fed Manufacturing PMI":              "达拉斯联储制造业 PMI",
	"Philadelphia Fed Manufacturing Index":      "费城联储制造业指数",
	"Consumer Confidence":                       "消费者信心指数",
	"University of Michigan Consumer Sentiment": "密歇根大学消费者信心",
	"Existing Home Sales":                       "成屋销售",
	"New Home Sales":                            "新屋销售",
	"Housing Starts":                            "新屋开工",
	"Building Permits":                          "营建许可",
	"Durable Goods Orders":                      "耐用品订单",
	"Industrial Production":                     "工业产出",
	"Factory Orders":                            "工厂订单",
	"Factory Orders (MoM)":                      "工厂订单（环比）",
	"GDP (QoQ)":                                 "GDP（环比）",
	"GDP (YoY)":                                 "GDP（同比）",
	"FOMC Rate Decision":                        "FOMC 利率决议",
	"FOMC Statement":                            "FOMC 声明",
	"FOMC Press Conference":                     "FOMC 主席记者会",
	"FOMC Meeting Minutes":                      "FOMC 会议纪要",
	"EIA Crude Oil Inventories":                 "EIA 原油库存",
	"EIA Natural Gas Storage":                   "EIA 天然气库存",
	"Fed Balance Sheet":                         "美联储资产负债表",
	"Fed's Balance Sheet":                       "美联储资产负债表",
	"Trade Balance":                             "贸易帐",
	"Current Account":                           "经常帐",
	"Pending Home Sales":                        "待售房屋销售",
	"3-Month Bill Auction":                      "3 个月期国库券拍卖",
	"6-Month Bill Auction":                      "6 个月期国库券拍卖",
	"Average Earnings Index":                    "平均周薪指数",
	"Empire State Manufacturing Index":          "纽约州制造业指数",
	"CFTC S&P 500 speculative net positions":    "CFTC 标普 500 投机净持仓",
	"CFTC Nasdaq 100 speculative net positions": "CFTC 纳指 100 投机净持仓",
	"Baker Hughes Rig Count":                    "贝克休斯钻机数",
	"Consumer Credit":                           "消费者信贷",
	"Wholesale Inventories":                     "批发库存",
	"Import Price Index (MoM)":                  "进口物价指数（环比）",
	"Export Price Index (MoM)":                  "出口物价指数（环比）",
	"Total Vehicle Sales":                       "汽车总销量",
	"30-Year Fixed Mortgage Rate":               "30 年期固定房贷利率",
}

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

// quoteTTLs returns freshness thresholds for memory and SQLite quote caches depending on session activity.
func (s *Service) quoteTTLs() (memTTL, dbTTL time.Duration) {
	sess := s.clock.EffectiveSession(time.Now())
	if sess == "closed" || sess == "holiday" {
		return 60 * time.Second, 5 * time.Minute
	}
	return 15 * time.Second, 45 * time.Second
}

func (s *Service) isQuoteFresh(q domain.Quote, maxAge time.Duration) bool {
	if q.LastPrice == nil || !q.LastPrice.GreaterThan(domain.Zero) || strings.TrimSpace(q.AsOf) == "" {
		return false
	}
	t, err := time.Parse(time.RFC3339, q.AsOf)
	if err != nil {
		return false
	}
	return time.Since(t) < maxAge
}

func hasRichQuoteMetrics(q domain.Quote) bool {
	if len(q.Metrics) == 0 {
		return false
	}
	for _, k := range []string{"open", "mcap", "w52h", "vol"} {
		if v, ok := q.Metrics[k]; ok && !domain.D(v).IsZero() {
			return true
		}
	}
	return false
}

func (s *Service) putLiveQuoteCache(sym string, q domain.Quote) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.liveQuoteCache == nil {
		s.liveQuoteCache = map[string]liveQuoteEntry{}
	}
	for len(s.liveQuoteCache) >= liveQuoteCacheMax {
		var oldestKey string
		var oldestAt time.Time
		for k, ent := range s.liveQuoteCache {
			if oldestKey == "" || ent.at.Before(oldestAt) {
				oldestKey = k
				oldestAt = ent.at
			}
		}
		if oldestKey == "" {
			break
		}
		delete(s.liveQuoteCache, oldestKey)
	}
	s.liveQuoteCache[sym] = liveQuoteEntry{at: time.Now(), quote: q}
}

// fetchLiveQuotesBatch resolves fresh quotes for arbitrary US symbols (including non-held ones)
// using Moomoo Snapshot primary -> Schwab Market Data fallback, updating both memory cache and SQLite.
func (s *Service) fetchLiveQuotesBatch(ctx context.Context, symbols []string, force bool) map[string]domain.Quote {
	out := map[string]domain.Quote{}
	if len(symbols) == 0 || s.cfgMgr.IsMock() {
		return out
	}

	memTTL, _ := s.quoteTTLs()
	var missing []string
	seen := map[string]bool{}
	s.mu.RLock()
	for _, raw := range symbols {
		sym := strings.ToUpper(strings.TrimSpace(raw))
		if sym == "" || seen[sym] {
			continue
		}
		seen[sym] = true
		if !force {
			if hit, ok := s.liveQuoteCache[sym]; ok && time.Since(hit.at) < memTTL && hit.quote.LastPrice != nil && hit.quote.LastPrice.GreaterThan(domain.Zero) {
				out[sym] = hit.quote
				continue
			}
		}
		missing = append(missing, sym)
	}
	s.mu.RUnlock()

	if len(missing) == 0 {
		return out
	}

	cfg := s.cfgMgr.Current()
	provider := strings.ToLower(cfg.Quotes.Provider)
	session := s.clock.EffectiveSession(time.Now())
	fresh := map[string]bool{}
	var batch []domain.Quote

	// 1) Moomoo REST Snapshot (105 fields: multi-session, OHLCV, valuation, 52W, momentum, CN name)
	if (provider == "auto" || provider == "moomoo") && s.moomooCli != nil && s.moomooCli.Enabled() {
		codeToSym := make(map[string]string, len(missing))
		codes := make([]string, 0, len(missing))
		for _, sym := range missing {
			code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
			codeToSym[code] = sym
			codes = append(codes, code)
		}
		if snap, err := s.moomooCli.Snapshot(ctx, codes); err == nil {
			for code, sym := range codeToSym {
				q, ok := snap[code]
				if !ok || q.LastPrice == nil || !q.LastPrice.GreaterThan(domain.Zero) {
					continue
				}
				picked, srcLabel := quotes.PickSessionPrice(q, session)
				q.Symbol = sym
				q.LastPrice = picked
				q.Session = session
				q.Source = srcLabel
				q.Error = ""
				out[sym] = q
				fresh[sym] = true
				batch = append(batch, q)
			}
		}
	}

	// 2) Schwab Market Data fallback (or primary if provider=schwab)
	var schwabTargets []string
	if provider == "schwab" {
		schwabTargets = missing
	} else if provider == "auto" {
		for _, sym := range missing {
			if !fresh[sym] {
				schwabTargets = append(schwabTargets, sym)
			}
		}
	}
	if len(schwabTargets) > 0 && s.schwabCli != nil && s.schwabCli.Enabled() {
		if sq, err := s.schwabCli.GetMarketQuotes(ctx, schwabTargets); err == nil {
			for _, sym := range schwabTargets {
				q, ok := sq[sym]
				if !ok || q.LastPrice == nil || !q.LastPrice.GreaterThan(domain.Zero) {
					continue
				}
				picked, srcLabel := quotes.PickSessionPrice(q, session)
				q.Symbol = sym
				q.LastPrice = picked
				q.Session = session
				q.Source = srcLabel
				q.Error = ""
				out[sym] = q
				fresh[sym] = true
				batch = append(batch, q)
			}
		}
	}

	if len(batch) > 0 {
		for _, q := range batch {
			s.putLiveQuoteCache(q.Symbol, q)
		}
		if s.store != nil {
			_ = s.store.UpsertQuotes(ctx, batch)
		}
	}
	return out
}

// resolveLiveQuote returns a fresh live quote for sym (even for non-held symbols not synced by the scheduler),
// replacing missing or stale SQLite rows with a real-time Moomoo/Schwab fetch.
func (s *Service) resolveLiveQuote(ctx context.Context, sym string, force bool) (domain.Quote, bool) {
	u := strings.ToUpper(strings.TrimSpace(sym))
	if u == "" {
		return domain.Quote{}, false
	}
	memTTL, dbTTL := s.quoteTTLs()
	if !force {
		s.mu.RLock()
		if hit, ok := s.liveQuoteCache[u]; ok && time.Since(hit.at) < memTTL && hit.quote.LastPrice != nil && hit.quote.LastPrice.GreaterThan(domain.Zero) {
			s.mu.RUnlock()
			return hit.quote, true
		}
		s.mu.RUnlock()
	}

	var stored domain.Quote
	var hasStored bool
	if s.store != nil {
		stored, hasStored, _ = s.store.GetQuote(ctx, u)
		if !force && hasStored && s.isQuoteFresh(stored, dbTTL) && hasRichQuoteMetrics(stored) {
			s.putLiveQuoteCache(u, stored)
			return stored, true
		}
	}

	fetched := s.fetchLiveQuotesBatch(ctx, []string{u}, force)
	if q, ok := fetched[u]; ok && q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
		return q, true
	}
	if hasStored && stored.LastPrice != nil && stored.LastPrice.GreaterThan(domain.Zero) {
		return stored, true
	}
	return domain.Quote{}, false
}

func detectIsETF(sym string, stat domain.FundamentalData, q domain.Quote) bool {
	if len(stat.Holdings) > 0 || stat.Style != "" {
		return true
	}
	if cat, ok := domain.LookupCatalogEntry(sym); ok && cat.AssetType == "ETF" {
		return true
	}
	if q.Metrics != nil {
		if secType := strings.ToUpper(cleanStr(q.Metrics["sec_type"])); secType == "ETF" || secType == "TRUST" {
			return true
		}
		if v, ok := q.Metrics["aum"]; ok && !domain.D(v).IsZero() {
			return true
		}
	}
	switch sym {
	case "VOO", "SCHD", "QQQ", "SPY", "IVV", "VTI", "VT", "DIA", "IWM", "SGOV", "TLT", "GLD", "SOXX", "SMH":
		return true
	}
	return false
}

func applyStaticFundToMap(fundMap map[string]any, stat domain.FundamentalData) {
	if stat.Sector != "" {
		fundMap["sector"] = stat.Sector
	}
	if stat.Industry != "" {
		fundMap["industry"] = stat.Industry
	}
	if len(stat.Plates) > 0 {
		fundMap["plates"] = stat.Plates
	}
	if stat.DivPsTTM > 0 || stat.DivCount > 0 || len(stat.DivHistory) > 0 || stat.LastEx != "" || stat.NextEx != "" {
		fundMap["div_ps_ttm"] = stat.DivPsTTM
		fundMap["div_count"] = stat.DivCount
		fundMap["div_history"] = stat.DivHistory
		fundMap["last_ex"] = stat.LastEx
		fundMap["next_ex"] = stat.NextEx
		fundMap["next_ps"] = stat.NextPs
		fundMap["estimated_next_ps"] = stat.EstimatedNextPs
	}
	if len(stat.Holdings) > 0 {
		fundMap["holdings"] = stat.Holdings
	}
	if len(stat.ETFDist) > 0 {
		fundMap["etf_dist"] = stat.ETFDist
	}
	if len(stat.Splits) > 0 {
		fundMap["splits"] = stat.Splits
	}
	if len(stat.Buybacks) > 0 {
		fundMap["buybacks"] = stat.Buybacks
	}
	if stat.Style != "" {
		fundMap["style"] = stat.Style
		fundMap["style_size"] = stat.StyleSize
		fundMap["style_tone"] = stat.StyleTone
	}
}

func enrichProfileFallback(sym string, base map[string]any, q domain.Quote, fundMap map[string]any) map[string]any {
	prof := map[string]any{}
	for k, v := range base {
		prof[k] = v
	}
	cat, hasCat := domain.LookupCatalogEntry(sym)
	if cleanStr(prof["name"]) == "" {
		switch {
		case q.Name != "" && !strings.EqualFold(q.Name, sym):
			prof["name"] = q.Name
		case hasCat && cat.Name != "":
			prof["name"] = cat.Name
		case q.CNName != "":
			prof["name"] = q.CNName
		case hasCat && cat.CNName != "":
			prof["name"] = cat.CNName
		}
	}
	if cleanStr(prof["sector"]) == "" {
		if sec := cleanStr(fundMap["sector"]); sec != "" {
			prof["sector"] = sec
		}
	}
	if cleanStr(prof["industry"]) == "" {
		if ind := cleanStr(fundMap["industry"]); ind != "" {
			prof["industry"] = ind
		}
	}
	if cleanStr(prof["market"]) == "" && hasCat && cat.Exchange != "" {
		prof["market"] = cat.Exchange
	}
	if len(prof) == 0 {
		return nil
	}
	return prof
}

// SymbolDetail returns complete research profile (fresh live quote + static fundamentals + valuation + analyst + short + flow + company profile).
// Works identically for BOTH held and arbitrary non-held US symbols in Live and Demo/Mock modes!
func (s *Service) SymbolDetail(ctx context.Context, symbol string, force bool, isDemo bool, demoQuotes map[string]domain.Quote) (map[string]any, error) {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return nil, err
	}

	cfg := s.cfgMgr.Current()
	code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)

	if s.cfgMgr.IsMock() || isDemo {
		q := demoQuotes[sym]
		if !isDemo && s.cfgMgr.IsMock() && (q.LastPrice == nil || !q.LastPrice.GreaterThan(domain.Zero)) && s.store != nil {
			if stored, ok, _ := s.store.GetQuote(ctx, sym); ok && stored.LastPrice != nil && stored.LastPrice.GreaterThan(domain.Zero) {
				q = stored
			}
		}
		if q.LastPrice == nil || !q.LastPrice.GreaterThan(domain.Zero) {
			if gen := quotes.GenerateMockQuotes([]string{sym}, s.clock.EffectiveSession(time.Now())); len(gen) > 0 {
				q = gen[0]
			}
		}
		if cat, ok := domain.LookupCatalogEntry(sym); ok {
			if q.CNName == "" {
				q.CNName = cat.CNName
			}
			if q.Name == "" || strings.EqualFold(q.Name, sym) {
				q.Name = cat.Name
			}
		}
		stat := demo.BaseFundamentals(s.clock.NowET())[sym]
		fundMap := map[string]any{}
		for k, v := range q.Metrics {
			fundMap[k] = v
		}
		applyStaticFundToMap(fundMap, stat)
		isETF := detectIsETF(sym, stat, q)
		if _, ok := fundMap["beta"]; !ok {
			if isETF {
				fundMap["beta"] = 1.00
			} else {
				fundMap["beta"] = 1.24
			}
		}
		if isETF {
			if _, ok := fundMap["aum"]; !ok {
				fundMap["aum"] = 542000000000.0
			}
			if _, ok := fundMap["premium"]; !ok {
				fundMap["premium"] = 0.02
			}
		} else {
			if _, ok := fundMap["gross_margin"]; !ok {
				fundMap["gross_margin"] = 74.6
			}
			if _, ok := fundMap["roe"]; !ok {
				fundMap["roe"] = 48.2
			}
			if _, ok := fundMap["current_ratio"]; !ok {
				fundMap["current_ratio"] = 2.85
			}
		}
		out := map[string]any{
			"symbol":     sym,
			"code":       code,
			"is_etf":     isETF,
			"quote":      quoteToView(q, sym),
			"fund":       fundMap,
			"valuation":  nil,
			"analyst":    nil,
			"short":      nil,
			"profile":    nil,
			"flow":       nil,
			"errors":     []string{},
			"fetched_at": time.Now().UTC().Format(time.RFC3339),
		}
		populateMockResearch(sym, isETF, q, out)
		return out, nil
	}

	// Live mode: ALWAYS overlay a fresh live quote (15s/60s TTL) so non-held & recently-sold symbols
	// never show blank or days-old prices!
	q, _ := s.resolveLiveQuote(ctx, sym, force)

	fetchDetail := func(callCtx context.Context, liveQ domain.Quote) detailCacheEntry {
		var stat domain.FundamentalData
		hasStat := false
		if s.store != nil {
			stat, hasStat, _ = s.store.GetFundamental(callCtx, sym)
		}
		isNonHeldStat := !hasStat || stat.Symbol == ""
		if isNonHeldStat {
			stat.Symbol = sym
		}
		isETF := detectIsETF(sym, stat, liveQ)

		var (
			resMu      sync.Mutex
			errs       []string
			schwabFund map[string]any
			valuation  any
			analyst    any
			shortData  any
			profile    map[string]any
			flowData   any
		)
		addErr := func(msg string) {
			resMu.Lock()
			errs = append(errs, msg)
			resMu.Unlock()
		}

		var g errgroup.Group
		if s.schwabCli != nil && s.schwabCli.Enabled() {
			g.Go(func() error {
				if sf, err := s.schwabCli.GetInstrumentFundamentals(callCtx, sym); err == nil && len(sf) > 0 {
					resMu.Lock()
					schwabFund = sf
					resMu.Unlock()
				}
				return nil
			})
		}

		if s.moomooCli == nil || !s.moomooCli.Enabled() {
			addErr("当前未启用 moomoo REST 行情通道，仅展示 Schwab 与本地缓存资料")
		} else {
			esc := url.PathEscape(code)
			nowET := s.clock.NowET()

			if stat.Industry == "" || stat.Sector == "" {
				g.Go(func() error {
					if pData, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/owner-plate", nil); err == nil {
						ind, sec, plates := parseMoomooPlates(pData)
						resMu.Lock()
						if ind != "" {
							stat.Industry = ind
						}
						if sec != "" {
							stat.Sector = sec
						}
						if len(plates) > 0 && len(stat.Plates) == 0 {
							stat.Plates = plates
						}
						resMu.Unlock()
					}
					return nil
				})
			}

			// On-demand dividends for non-held symbols (not populated by held-only RefreshFundamentals)
			if isNonHeldStat {
				g.Go(func() error {
					if dData, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/corporate-actions/dividends", nil); err == nil {
						recs := parseMoomooDividends(dData)
						hist, ttm, cnt, lastEx, nextEx, nextPs, estNext := domain.ComputeDividendSummary(recs, nowET)
						resMu.Lock()
						stat.DivHistory = hist
						stat.DivPsTTM = ttm
						stat.DivCount = cnt
						stat.LastEx = lastEx
						stat.NextEx = nextEx
						stat.NextPs = nextPs
						stat.EstimatedNextPs = estNext
						resMu.Unlock()
					}
					return nil
				})
			}

			if isETF {
				if len(stat.Holdings) == 0 {
					g.Go(func() error {
						if hData, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/etf/top-holdings", nil); err == nil {
							h := parseMoomooETFHoldings(hData)
							resMu.Lock()
							stat.Holdings = h
							resMu.Unlock()
						}
						return nil
					})
				}
				if len(stat.ETFDist) == 0 {
					g.Go(func() error {
						if distData, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/etf/investment-distribution", nil); err == nil {
							d := parseMoomooETFDist(distData)
							resMu.Lock()
							stat.ETFDist = d
							resMu.Unlock()
						}
						return nil
					})
				}
				if stat.Style == "" {
					g.Go(func() error {
						if sbData, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/etf/style-box", nil); err == nil {
							st, sc, sz, tn := parseMoomooStyleBox(sbData)
							resMu.Lock()
							stat.Style, stat.StyleCode, stat.StyleSize, stat.StyleTone = st, sc, sz, tn
							resMu.Unlock()
						}
						return nil
					})
				}
			} else {
				g.Go(func() error {
					if v, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/valuation/detail", url.Values{"valuation_type": {"1"}, "interval_type": {"3"}}); err == nil {
						pv := parseValuation(v)
						resMu.Lock()
						valuation = pv
						resMu.Unlock()
					} else {
						addErr("估值: " + err.Error())
					}
					return nil
				})
				g.Go(func() error {
					if a, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/research/analyst-consensus", nil); err == nil {
						pa := parseAnalyst(a)
						resMu.Lock()
						analyst = pa
						resMu.Unlock()
					} else {
						addErr("分析师: " + err.Error())
					}
					return nil
				})
				if isNonHeldStat {
					g.Go(func() error {
						if spData, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/corporate-actions/splits", nil); err == nil {
							sp := parseMoomooSplits(spData)
							resMu.Lock()
							stat.Splits = sp
							resMu.Unlock()
						}
						return nil
					})
					g.Go(func() error {
						if bbData, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/corporate-actions/buybacks", url.Values{"limit": {"20"}}); err == nil {
							bb := parseMoomooBuybacks(bbData)
							resMu.Lock()
							stat.Buybacks = bb
							resMu.Unlock()
						}
						return nil
					})
				}
			}

			g.Go(func() error {
				if sh, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/short/interest", url.Values{"count": {"3"}}); err == nil {
					ps := parseShort(sh)
					resMu.Lock()
					shortData = ps
					resMu.Unlock()
				} else {
					addErr("做空: " + err.Error())
				}
				return nil
			})
			g.Go(func() error {
				if cp, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/company/profile", nil); err == nil {
					pc := parseCompanyProfile(cp)
					resMu.Lock()
					profile = pc
					resMu.Unlock()
				} else {
					addErr("公司资料: " + err.Error())
				}
				return nil
			})
			g.Go(func() error {
				if fl, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/capital-distribution", nil); err == nil {
					pf := parseCapitalFlow(fl)
					resMu.Lock()
					flowData = pf
					resMu.Unlock()
				} else {
					addErr("资金流: " + err.Error())
				}
				return nil
			})
		}

		_ = g.Wait()

		isETF = isETF || len(stat.Holdings) > 0 || stat.Style != ""
		if errs == nil {
			errs = []string{}
		}
		built := detailCacheEntry{
			at:         time.Now(),
			isETF:      isETF,
			staticFund: stat,
			schwabFund: schwabFund,
			valuation:  valuation,
			analyst:    analyst,
			short:      shortData,
			profile:    profile,
			flow:       flowData,
			errors:     errs,
		}
		s.putDetailCache(sym, built)
		return built
	}

	var entry detailCacheEntry
	cacheHit := false
	staleHit := false
	if !force {
		s.mu.RLock()
		if hit, ok := s.detailCache[sym]; ok {
			age := time.Since(hit.at)
			if age < detailCacheTTL {
				entry = hit
				cacheHit = true
			} else if age < detailCacheStaleTTL {
				entry = hit
				staleHit = true
			}
		}
		s.mu.RUnlock()
	}

	sfKey := fmt.Sprintf("detail:%s:%v", sym, force)
	if staleHit {
		// Stale-While-Revalidate: return warm research profile immediately while refreshing upstream in background.
		qSnap := q
		go func() {
			_, _, _ = s.researchSF.Do("detail:"+sym+":false", func() (any, error) {
				bgCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				return fetchDetail(bgCtx, qSnap), nil
			})
		}()
	} else if !cacheHit {
		v, _, _ := s.researchSF.Do(sfKey, func() (any, error) {
			if !force {
				s.mu.RLock()
				if hit, ok := s.detailCache[sym]; ok && time.Since(hit.at) < detailCacheTTL {
					s.mu.RUnlock()
					return hit, nil
				}
				s.mu.RUnlock()
			}
			callCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 18*time.Second)
			defer cancel()
			return fetchDetail(callCtx, q), nil
		})
		if built, ok := v.(detailCacheEntry); ok {
			entry = built
		} else {
			entry = fetchDetail(ctx, q)
		}
	}

	// Build a fresh response map combining live quote metrics + cached research data (race-free)
	fundMap := map[string]any{}
	for k, v := range q.Metrics {
		fundMap[k] = v
	}
	if len(entry.schwabFund) > 0 {
		mergeSchwabFundamentals(fundMap, entry.schwabFund)
	}
	applyStaticFundToMap(fundMap, entry.staticFund)

	prof := enrichProfileFallback(sym, entry.profile, q, fundMap)
	errsCopy := append([]string{}, entry.errors...)

	return map[string]any{
		"symbol":     sym,
		"code":       code,
		"is_etf":     entry.isETF,
		"quote":      quoteToView(q, sym),
		"fund":       fundMap,
		"valuation":  entry.valuation,
		"analyst":    entry.analyst,
		"short":      entry.short,
		"profile":    prof,
		"flow":       entry.flow,
		"errors":     errsCopy,
		"fetched_at": time.Now().UTC().Format(time.RFC3339),
	}, nil
}

// Calendar aggregates 7-day chunked earnings + exdiv + splits + buybacks + 60-item CN macro events.
func (s *Service) Calendar(ctx context.Context, symbols []string, days int, force bool, isDemo bool) map[string]any {
	if days < 1 {
		days = 14
	}
	if days > 60 {
		days = 60
	}
	if isDemo || s.cfgMgr.IsMock() {
		return s.mockCalendar(symbols, days)
	}

	todayET := s.clock.NowET().Format("2006-01-02")
	normSyms := make([]string, 0, len(symbols))
	seenSymKey := map[string]bool{}
	for _, sym := range symbols {
		u := strings.ToUpper(strings.TrimSpace(sym))
		if u != "" && !seenSymKey[u] {
			seenSymKey[u] = true
			normSyms = append(normSyms, u)
		}
	}
	sort.Strings(normSyms)
	cacheKey := fmt.Sprintf("calendar:%s:%d:%s", todayET, days, strings.Join(normSyms, ","))
	if !force {
		if raw, _, expired, ok := s.store.LoadInsightCache(ctx, cacheKey); ok && !expired {
			var cached map[string]any
			if json.Unmarshal(raw, &cached) == nil {
				return cached
			}
		}
	}

	if s.moomooCli == nil || !s.moomooCli.Enabled() {
		if raw, _, _, ok := s.store.LoadInsightCache(ctx, cacheKey); ok {
			var stale map[string]any
			if json.Unmarshal(raw, &stale) == nil {
				stale["stale"] = true
				return stale
			}
		}
		return s.buildLocalOnlyCalendar(ctx, symbols, days)
	}

	today := s.clock.NowET()
	todayStr := today.Format("2006-01-02")
	end := today.AddDate(0, 0, days)
	endStr := end.Format("2006-01-02")
	wanted := map[string]bool{}
	for _, sym := range symbols {
		wanted[strings.ToUpper(sym)] = true
	}

	var items []map[string]any
	var errs []string
	seen := map[string]bool{}
	cfg := s.cfgMgr.Current()

	// 1) Earnings in strict 7-day slices (Moomoo rejects >7d spans with ret=-3!)
	for offset := 0; offset <= days; offset += 7 {
		begin := today.AddDate(0, 0, offset)
		finish := begin.AddDate(0, 0, 6)
		if finish.After(end) {
			finish = end
		}
		if begin.After(end) {
			break
		}
		data, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/earnings-calendar", url.Values{
			"market":     {cfg.Moomoo.MarketPrefix},
			"begin_date": {begin.Format("2006-01-02")},
			"end_date":   {finish.Format("2006-01-02")},
			"sort_type":  {"MARKET_CAP"},
			"count":      {"300"},
		})
		if err != nil {
			errs = append(errs, "财报日历: "+err.Error())
		} else if rows, ok := data["items"].([]any); ok {
			for _, r := range rows {
				m, ok := r.(map[string]any)
				if !ok {
					continue
				}
				sym := domain.PlainCode(fmt.Sprint(m["code"]))
				if !wanted[sym] {
					continue
				}
				d := safePrefix(fmt.Sprint(m["earnings_date"]), 10)
				if d == "" || seen[sym+":"+d] {
					continue
				}
				seen[sym+":"+d] = true
				pub := map[string]string{"BEFORE": "盘前", "AFTER": "盘后", "REGULAR": "盘中"}[strings.ToUpper(fmt.Sprint(m["pub_type"]))]
				var bits []string
				if pt := strings.TrimSpace(fmt.Sprint(m["period_text"])); pt != "" && pt != "<nil>" {
					bits = append(bits, pt)
				}
				if pub != "" {
					bits = append(bits, pub)
				}
				if eps, ok := domain.ParseDecimal(m["eps_predict"]); ok {
					bits = append(bits, fmt.Sprintf("预期 EPS %.2f", domain.Float64(eps, 2)))
				}
				items = append(items, map[string]any{
					"date":   d,
					"symbol": sym,
					"kind":   "earnings",
					"title":  sym + " 财报",
					"detail": strings.Join(bits, " · "),
				})
			}
		}
		select {
		case <-ctx.Done():
		case <-time.After(550 * time.Millisecond):
		}
	}

	// 2) Ex-dividend / splits / buybacks from local fundamentals
	funds, _ := s.store.GetFundamentals(ctx)
	items = append(items, collectLocalCorporateEvents(wanted, funds, todayStr, endStr)...)

	// 3) Macro economic calendar (star >= 2, US first, top 6, CN translated)
	macro := s.fetchMacro(ctx, &errs)

	payload := assembleCalendarPayload(days, items, macro, errs)
	_ = s.store.SaveInsightCache(ctx, cacheKey, payload, calTTL)
	return payload
}

// Movers returns BOTH active session leaderboard AND `by_session` (pre/regular/post/overnight)
// so switching tabs in MoversPanel works authentically across all 4 sessions!
func (s *Service) Movers(ctx context.Context, summary domain.PortfolioSummary, force bool, isDemo bool) map[string]any {
	rawSession := s.clock.EffectiveSession(time.Now())
	session := rawSession
	if session == "closed" || session == "holiday" {
		session = "post"
	}

	// Always compute live portfolio per-session movers from held quotes!
	bySession := buildPortfolioBySessionMovers(summary)

	if isDemo || s.cfgMgr.IsMock() {
		return s.mockMovers(summary, rawSession, session, bySession)
	}

	moversCacheKey := fmt.Sprintf("movers:%s:%s", s.clock.NowET().Format("2006-01-02"), session)
	if !force {
		if raw, _, expired, ok := s.store.LoadInsightCache(ctx, moversCacheKey); ok && !expired {
			var cached map[string]any
			if json.Unmarshal(raw, &cached) == nil {
				cached["by_session"] = bySession
				return cached
			}
		}
	}

	if s.moomooCli == nil || !s.moomooCli.Enabled() || session == "regular" {
		note := "盘中请直接查看持仓涨跌榜"
		if session != "regular" {
			note = "未启用 moomoo REST 通道，仅展示本地持仓分时段涨跌"
		}
		return map[string]any{
			"session":    session,
			"label":      domain.SessionLabel(session),
			"board":      []any{},
			"top":        []any{},
			"by_session": bySession,
			"checked":    0,
			"note":       note,
			"updated_at": time.Now().UTC().Format(time.RFC3339),
			"errors":     []string{},
		}
	}

	rankEndpoints := map[string][2]string{
		"pre":       {"/api/v1.0/quote/rank/us-pre-market", "pre_market_change_ratio"},
		"post":      {"/api/v1.0/quote/rank/us-after-hours", "after_hours_change_ratio"},
		"overnight": {"/api/v1.0/quote/rank/us-overnight", "overnight_change_ratio"},
	}
	ep := rankEndpoints[session]
	wanted := map[string]bool{}
	for _, p := range summary.Positions {
		wanted[p.Symbol] = true
	}

	board := make([]map[string]any, 0)
	top := make([]map[string]any, 0)
	scanned := 0
	var errs []string

	for _, pair := range [][2]string{{"gain", "DESCENDING"}, {"loss", "ASCENDING"}} {
		side, dir := pair[0], pair[1]
		data, err := s.moomooCli.GetData(ctx, ep[0], url.Values{"sort_dir": {dir}, "page_size": {"100"}})
		if err != nil {
			errs = append(errs, err.Error())
			continue
		}
		rows, _ := data["items"].([]any)
		for i, r := range rows {
			m, ok := r.(map[string]any)
			if !ok {
				continue
			}
			scanned++
			sym := domain.PlainCode(fmt.Sprint(m["code"]))
			pct := domain.Float64(domain.D(m[ep[1]]), 2)
			if i == 0 {
				top = append(top, map[string]any{"symbol": sym, "pct": pct, "side": side})
			}
			if wanted[sym] {
				priceKey := strings.Replace(ep[1], "_change_ratio", "_price", 1)
				board = append(board, map[string]any{
					"symbol": sym,
					"side":   side,
					"rank":   i + 1,
					"pct":    pct,
					"price":  domain.Float64(domain.D(m[priceKey]), 2),
				})
			}
		}
		select {
		case <-ctx.Done():
		case <-time.After(550 * time.Millisecond):
		}
	}

	sort.Slice(board, func(i, j int) bool {
		return math.Abs(board[i]["pct"].(float64)) > math.Abs(board[j]["pct"].(float64))
	})
	payload := map[string]any{
		"session":    session,
		"label":      domain.SessionLabel(session),
		"board":      board,
		"top":        top,
		"by_session": bySession,
		"checked":    scanned,
		"updated_at": time.Now().UTC().Format(time.RFC3339),
		"errors":     errs,
	}
	_ = s.store.SaveInsightCache(ctx, moversCacheKey, payload, moversTTL)
	return payload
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

func (s *Service) fetchMacro(ctx context.Context, errs *[]string) []map[string]any {
	tzName := s.cfgMgr.Current().App.DisplayTimezone
	loc, err := time.LoadLocation(tzName)
	if err != nil {
		loc = time.UTC
	}
	today := time.Now().In(loc)
	data, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/economic-calendar/list", url.Values{
		"begin_date": {today.Format("2006-01-02")},
		"end_date":   {today.AddDate(0, 0, 7).Format("2006-01-02")},
		"tab_type":   {"ECONOMIC_DATA"},
		"market":     {"ALL"},
		"page_size":  {"60"},
	})
	if err != nil {
		*errs = append(*errs, "宏观日历: "+err.Error())
		return []map[string]any{}
	}
	rows, _ := data["items"].([]any)
	nowUnix := time.Now().Unix()
	var us, rest []map[string]any

	for _, r := range rows {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		star := int(domain.Float64(domain.D(m["star"]), 0))
		if star < 2 {
			continue
		}
		ts := int64(domain.Float64(domain.D(m["timestamp"]), 0))
		if ts > 0 && ts < nowUnix-3600 {
			continue
		}
		rawTitle := strings.TrimSpace(fmt.Sprint(m["title"]))
		if rawTitle == "" || rawTitle == "<nil>" {
			continue
		}
		cnTitle := rawTitle
		if translated, ok := macroCN[rawTitle]; ok {
			cnTitle = translated
		}
		when, isoDate := "", ""
		if ts > 0 {
			t := time.Unix(ts, 0).In(loc)
			when = t.Format("01-02 15:04")
			isoDate = t.Format("2006-01-02")
		}
		country := strings.TrimSpace(fmt.Sprint(m["country"]))
		entry := map[string]any{
			"title":     cnTitle,
			"raw_title": rawTitle,
			"date":      isoDate,
			"when":      when,
			"ts":        ts,
			"star":      star,
			"country":   country,
			"previous":  cleanStr(m["previous"]),
			"forecast":  cleanStr(m["consensus"]),
			"actual":    cleanStr(m["actual"]),
		}
		if country == "United States" {
			us = append(us, entry)
		} else {
			rest = append(rest, entry)
		}
	}
	sortMacro := func(list []map[string]any) {
		sort.Slice(list, func(i, j int) bool {
			si, sj := list[i]["star"].(int), list[j]["star"].(int)
			if si != sj {
				return si > sj
			}
			return list[i]["ts"].(int64) < list[j]["ts"].(int64)
		})
	}
	sortMacro(us)
	sortMacro(rest)
	combined := append(us, rest...)
	if len(combined) > 6 {
		combined = combined[:6]
	}
	return combined
}

func (s *Service) buildLocalOnlyCalendar(ctx context.Context, symbols []string, days int) map[string]any {
	today := s.clock.NowET()
	wanted := map[string]bool{}
	for _, sym := range symbols {
		wanted[strings.ToUpper(sym)] = true
	}
	funds, _ := s.store.GetFundamentals(ctx)
	items := collectLocalCorporateEvents(wanted, funds, today.Format("2006-01-02"), today.AddDate(0, 0, days).Format("2006-01-02"))
	return assembleCalendarPayload(days, items, []map[string]any{}, []string{})
}

func collectLocalCorporateEvents(wanted map[string]bool, funds map[string]domain.FundamentalData, todayStr, endStr string) []map[string]any {
	var items []map[string]any
	for sym := range wanted {
		f := funds[sym]
		if f.NextEx != "" && f.NextEx >= todayStr && f.NextEx <= endStr {
			detail := "已公告除息"
			if f.NextPs > 0 {
				detail = fmt.Sprintf("每股 $%.2f", f.NextPs)
			}
			items = append(items, map[string]any{
				"date": f.NextEx, "symbol": sym, "kind": "exdiv", "title": sym + " 除息", "detail": detail,
			})
		}
		for _, sp := range f.Splits {
			if sp.ExDate >= todayStr && sp.ExDate <= endStr {
				items = append(items, map[string]any{
					"date": sp.ExDate, "symbol": sym, "kind": "split", "title": sym + " 拆股", "detail": "比例 " + sp.Rate,
				})
			}
		}
		for _, bb := range f.Buybacks {
			if bb.Date >= todayStr && bb.Date <= endStr {
				detail := "回购公告"
				if bb.Amount > 0 {
					detail = fmt.Sprintf("金额 %.0f", bb.Amount)
				}
				items = append(items, map[string]any{
					"date": bb.Date, "symbol": sym, "kind": "buyback", "title": sym + " 回购", "detail": detail,
				})
			}
		}
	}
	return items
}

func assembleCalendarPayload(days int, items []map[string]any, macro []map[string]any, errs []string) map[string]any {
	grouped := map[string][]map[string]any{}
	for _, it := range items {
		d := fmt.Sprint(it["date"])
		grouped[d] = append(grouped[d], it)
	}
	dates := make([]string, 0, len(grouped))
	for d := range grouped {
		dates = append(dates, d)
	}
	sort.Strings(dates)

	daysOut := make([]map[string]any, 0, len(dates))
	for _, d := range dates {
		rows := grouped[d]
		sort.Slice(rows, func(i, j int) bool {
			ei := rows[i]["kind"] == "earnings"
			ej := rows[j]["kind"] == "earnings"
			if ei != ej {
				return ei
			}
			return fmt.Sprint(rows[i]["symbol"]) < fmt.Sprint(rows[j]["symbol"])
		})
		daysOut = append(daysOut, map[string]any{"date": d, "items": rows})
	}
	if errs == nil {
		errs = []string{}
	}
	return map[string]any{
		"window_days": days,
		"updated_at":  time.Now().UTC().Format(time.RFC3339),
		"days":        daysOut,
		"macro":       macro,
		"count":       len(items),
		"errors":      errs,
	}
}

func (s *Service) mockCalendar(symbols []string, days int) map[string]any {
	today := s.clock.NowET()
	picks := symbols
	if len(picks) == 0 {
		picks = []string{"NVDA", "MSFT", "VOO", "AAPL", "SCHD"}
	}
	type evtSpec struct {
		gap          int
		kind, detail string
	}
	plan := []evtSpec{
		{2, "earnings", "FY27 Q3 · 盘后 · 预期 EPS 0.89"},
		{4, "exdiv", "每股 $0.75"},
		{6, "earnings", "FY27 Q2 · 盘后 · 预期 EPS 3.18"},
		{9, "exdiv", "每股 $1.71"},
		{12, "buyback", "授权回购 10,000,000,000 USD"},
	}
	var items []map[string]any
	for i, spec := range plan {
		if i >= len(picks) || spec.gap > days {
			break
		}
		sym := picks[i]
		d := today.AddDate(0, 0, spec.gap).Format("2006-01-02")
		titleMap := map[string]string{"earnings": " 财报", "exdiv": " 除息", "split": " 拆股", "buyback": " 回购"}
		items = append(items, map[string]any{
			"date": d, "symbol": sym, "kind": spec.kind, "title": sym + titleMap[spec.kind], "detail": spec.detail,
		})
	}
	d1 := today.AddDate(0, 0, 1)
	d2 := today.AddDate(0, 0, 3)
	d3 := today.AddDate(0, 0, 5)
	macro := []map[string]any{
		{"title": "核心 PCE 物价指数（同比）", "raw_title": "Core PCE Price Index (YoY)", "date": d1.Format("2006-01-02"), "when": d1.Format("01-02") + " 21:30", "ts": d1.Unix(), "star": 3, "country": "United States", "previous": "2.7%", "forecast": "2.6%", "actual": ""},
		{"title": "FOMC 会议纪要", "raw_title": "FOMC Meeting Minutes", "date": d2.Format("2006-01-02"), "when": d2.Format("01-02") + " 03:00", "ts": d2.Unix(), "star": 3, "country": "United States", "previous": "—", "forecast": "—", "actual": ""},
		{"title": "初请失业救济人数", "raw_title": "Initial Jobless Claims", "date": d3.Format("2006-01-02"), "when": d3.Format("01-02") + " 21:30", "ts": d3.Unix(), "star": 2, "country": "United States", "previous": "21.7万", "forecast": "22.0万", "actual": ""},
	}
	return assembleCalendarPayload(days, items, macro, []string{})
}

func buildPortfolioBySessionMovers(summary domain.PortfolioSummary) map[string][]map[string]any {
	out := map[string][]map[string]any{
		"regular":   {},
		"pre":       {},
		"post":      {},
		"overnight": {},
	}
	for _, p := range summary.Positions {
		price := 0.0
		if p.LastPrice != nil {
			price = *p.LastPrice
		}
		if p.DayChangePct != nil {
			out["regular"] = append(out["regular"], map[string]any{
				"symbol": p.Symbol, "name": p.Description, "pct": *p.DayChangePct, "price": price,
			})
		}
		for sess, key := range map[string]string{"pre": "pre_chg", "post": "post_chg", "overnight": "night_chg"} {
			if v, ok := p.Fund[key]; ok {
				pct := domain.Float64(domain.D(v), 2)
				out[sess] = append(out[sess], map[string]any{
					"symbol": p.Symbol, "name": p.Description, "pct": pct, "price": price,
				})
			}
		}
	}
	for k := range out {
		list := out[k]
		sort.Slice(list, func(i, j int) bool {
			return math.Abs(list[i]["pct"].(float64)) > math.Abs(list[j]["pct"].(float64))
		})
		if len(list) > 12 {
			list = list[:12]
		}
		out[k] = list
	}
	return out
}

func (s *Service) mockMovers(summary domain.PortfolioSummary, rawSession, activeSession string, bySession map[string][]map[string]any) map[string]any {
	posBySym := map[string]domain.AggregatedPosition{}
	for _, p := range summary.Positions {
		posBySym[strings.ToUpper(p.Symbol)] = p
	}
	board := []map[string]any{}
	sorted := append([]domain.AggregatedPosition(nil), summary.Positions...)
	sort.Slice(sorted, func(i, j int) bool {
		a, b := 0.0, 0.0
		if sorted[i].DayChangePct != nil {
			a = math.Abs(*sorted[i].DayChangePct)
		}
		if sorted[j].DayChangePct != nil {
			b = math.Abs(*sorted[j].DayChangePct)
		}
		return a > b
	})
	for idx, p := range sorted {
		if idx >= 2 {
			break
		}
		pct := 0.0
		if p.DayChangePct != nil {
			pct = *p.DayChangePct
		}
		px := 0.0
		if p.LastPrice != nil {
			px = *p.LastPrice
		}
		side := "gain"
		if pct < 0 {
			side = "loss"
		}
		board = append(board, map[string]any{"symbol": p.Symbol, "side": side, "rank": idx + 1, "pct": pct, "price": px})
	}
	label := domain.SessionLabel(rawSession)
	if rawSession == "closed" || rawSession == "holiday" {
		label = domain.SessionLabel(rawSession) + "（最近交易日快照）"
	}
	tzName := s.cfgMgr.Current().App.DisplayTimezone
	return map[string]any{
		"session":    activeSession,
		"label":      label,
		"board":      board,
		"top":        board,
		"by_session": bySession,
		"spx_movers": demoSPXMovers(posBySym, tzName),
		"checked":    len(demo.DemoUniverse),
		"updated_at": time.Now().UTC().Format(time.RFC3339),
		"errors":     []string{},
	}
}

func quoteToView(q domain.Quote, sym string) map[string]any {
	name := q.Name
	cnName := q.CNName
	if cat, ok := domain.LookupCatalogEntry(sym); ok {
		if cnName == "" {
			cnName = cat.CNName
		}
		if name == "" || strings.EqualFold(name, sym) {
			name = cat.Name
		}
	}
	return map[string]any{
		"last":       domain.Float64Ptr(q.LastPrice, 4),
		"prev_close": domain.Float64Ptr(q.PrevClose, 4),
		"pre":        domain.Float64Ptr(q.PrePrice, 4),
		"post":       domain.Float64Ptr(q.PostPrice, 4),
		"night":      domain.Float64Ptr(q.NightPrice, 4),
		"session":    q.Session,
		"source":     q.Source,
		"as_of":      q.AsOf,
		"error":      q.Error,
		"name":       name,
		"cn_name":    cnName,
	}
}

func populateMockResearch(sym string, isETF bool, q domain.Quote, out map[string]any) {
	price := 150.0
	if q.LastPrice != nil {
		price = domain.Float64(*q.LastPrice, 2)
	}
	pe := 28.5
	if v, ok := q.Metrics["pe"]; ok {
		pe = domain.Float64(domain.D(v), 2)
	}
	if !isETF {
		out["valuation"] = map[string]any{
			"type":          "PE",
			"current":       pe,
			"percentile":    61.4,
			"avg":           math.Round(pe*0.92*10) / 10,
			"median":        math.Round(pe*0.88*10) / 10,
			"ranking":       42,
			"total":         180,
			"plate_name":    "美股核心科技",
			"plate_avg":     math.Round(pe*0.96*10) / 10,
			"plate_ranking": 18,
		}
		out["analyst"] = map[string]any{
			"avg":        math.Round(price*1.16*100) / 100,
			"high":       math.Round(price*1.38*100) / 100,
			"low":        math.Round(price*0.91*100) / 100,
			"rating":     1.65,
			"total":      46,
			"strong_buy": 24,
			"buy":        15,
			"hold":       6,
			"sell":       1,
			"date":       time.Now().UTC().Format("2006-01-02"),
		}
	}
	out["short"] = map[string]any{
		"pct":    1.28,
		"days":   1.9,
		"shares": 14850000,
		"date":   time.Now().UTC().AddDate(0, 0, -5).Format("2006-01-02"),
	}
	out["flow"] = map[string]any{
		"in":       428500000.0,
		"out":      376200000.0,
		"net":      52300000.0,
		"main_net": 38400000.0,
	}
	out["profile"] = map[string]any{
		"name":      q.Name,
		"ceo":       "Executive Management",
		"founded":   "1993",
		"listed":    "1999-01-22",
		"isin":      "US" + sym + "0001",
		"market":    "NASDAQ / NYSE",
		"sector":    out["fund"].(map[string]any)["sector"],
		"industry":  out["fund"].(map[string]any)["industry"],
		"employees": "52,000+",
		"website":   "https://finance.yahoo.com/quote/" + sym,
	}
}

// --- Moomoo JSON Parsers ---

func parseMoomooDividends(data map[string]any) []domain.DividendRecord {
	list, _ := data["dividend_list"].([]any)
	out := make([]domain.DividendRecord, 0, len(list))
	for _, r := range list {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		ps := domain.D(m["dividend_per_share"])
		ex, okEx := domain.ParseDate(cleanStr(m["ex_date"]))
		if ps.LessThanOrEqual(domain.Zero) || !okEx {
			continue
		}
		pay, okPay := domain.ParseDate(cleanStr(m["dividend_payable_date"]))
		if !okPay {
			pay = ex
		}
		cur := cleanStr(m["currency"])
		if cur == "" {
			cur = "USD"
		}
		out = append(out, domain.DividendRecord{
			ExDate:   ex.Format("2006-01-02"),
			PayDate:  pay.Format("2006-01-02"),
			PerShare: domain.Float64(domain.Q4(ps), 4),
			Currency: cur,
		})
	}
	return out
}

func parseMoomooPlates(data map[string]any) (industry, sector string, plates []string) {
	list, _ := data["sectors"].([]any)
	seen := map[string]bool{}
	for _, r := range list {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		pt := strings.ToUpper(cleanStr(m["plate_type"]))
		name := cleanStr(m["plate_name"])
		scName := cleanStr(m["plate_sc_name"])
		if pt == "INDUSTRY" && industry == "" && name != "" {
			industry = name
		}
		if pt == "CONCEPT" || pt == "SPECIAL" {
			tag := scName
			if tag == "" {
				tag = name
			}
			if tag != "" && !seen[tag] && len(plates) < 12 {
				seen[tag] = true
				plates = append(plates, tag)
			}
		}
	}
	sector = domain.ToGICS(industry)
	return
}

func parseMoomooETFHoldings(data map[string]any) []domain.ETFHolding {
	list, _ := data["items"].([]any)
	out := make([]domain.ETFHolding, 0, len(list))
	for _, r := range list {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		pct := domain.Float64(domain.D(m["holding_rate"]), 4)
		if pct <= 0 {
			continue
		}
		out = append(out, domain.ETFHolding{
			Code: cleanStr(m["code"]),
			Name: cleanStr(m["holding_name"]),
			Pct:  pct,
		})
	}
	return out
}

func parseMoomooETFDist(data map[string]any) map[string][]domain.SectorDistItem {
	out := map[string][]domain.SectorDistItem{}
	blocks, _ := data["distributions"].([]any)
	for _, b := range blocks {
		bm, ok := b.(map[string]any)
		if !ok {
			continue
		}
		kind := strings.ToUpper(cleanStr(bm["distribution_type"]))
		rawItems, _ := bm["items"].([]any)
		var items []domain.SectorDistItem
		for _, ri := range rawItems {
			im, ok := ri.(map[string]any)
			if !ok {
				continue
			}
			pct := domain.Float64(domain.D(im["weight_pct"]), 4)
			if pct > 0 {
				items = append(items, domain.SectorDistItem{Name: cleanStr(im["name"]), Pct: pct})
			}
		}
		if len(items) > 0 {
			out[kind] = items
		}
	}
	return out
}

func parseMoomooStyleBox(data map[string]any) (style string, code int, size, tone string) {
	items, _ := data["items"].([]any)
	for _, it := range items {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		c := int(domain.Float64(domain.D(m["style_type"]), 0))
		if c < 10 || c > 18 {
			continue
		}
		name := cleanStr(m["style_name"])
		low := strings.ToLower(name)
		switch {
		case strings.Contains(low, "large"):
			size = "大盘"
		case strings.Contains(low, "mid"):
			size = "中盘"
		case strings.Contains(low, "small"):
			size = "小盘"
		}
		switch {
		case strings.Contains(low, "growth"):
			tone = "成长"
		case strings.Contains(low, "value"):
			tone = "价值"
		case strings.Contains(low, "blend"), strings.Contains(low, "core"):
			tone = "均衡"
		}
		return name, c, size, tone
	}
	return "", 0, "", ""
}

func parseMoomooSplits(data map[string]any) []domain.SplitRecord {
	list, _ := data["split_list"].([]any)
	var out []domain.SplitRecord
	for _, r := range list {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		d, okD := domain.ParseDate(cleanStr(m["ex_date_str"]))
		if !okD {
			continue
		}
		out = append(out, domain.SplitRecord{ExDate: d.Format("2006-01-02"), Rate: cleanStr(m["rate"]), Type: cleanStr(m["reform_type"])})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ExDate > out[j].ExDate })
	if len(out) > 12 {
		out = out[:12]
	}
	return out
}

func parseMoomooBuybacks(data map[string]any) []domain.BuybackRecord {
	var out []domain.BuybackRecord
	for _, key := range []string{"buy_back_list", "buyback_list", "hk_buy_back_list", "a_buy_back_list", "items"} {
		list, _ := data[key].([]any)
		for _, r := range list {
			m, ok := r.(map[string]any)
			if !ok {
				continue
			}
			var dt time.Time
			var okD bool
			for _, dk := range []string{"publ_date_str", "change_date_str", "start_date_str", "end_date_str"} {
				if t, ok := domain.ParseDate(cleanStr(m[dk])); ok {
					dt, okD = t, true
					break
				}
			}
			if !okD {
				continue
			}
			cur := cleanStr(m["currency"])
			if cur == "" {
				cur = "USD"
			}
			out = append(out, domain.BuybackRecord{
				Date:     dt.Format("2006-01-02"),
				Amount:   domain.Float64(domain.D(m["buy_back_money"]), 2),
				Shares:   int64(domain.Float64(domain.D(m["buy_back_sum"]), 0)),
				Currency: cur,
			})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Date > out[j].Date })
	if len(out) > 12 {
		out = out[:12]
	}
	return out
}

func parseValuation(data map[string]any) map[string]any {
	trend, _ := data["trend"].(map[string]any)
	market, _ := data["market_distribution"].(map[string]any)
	plate, _ := data["plate_distribution"].(map[string]any)
	cur := domain.Float64(domain.D(trend["current_value"]), 2)
	tot := int(domain.Float64(domain.D(market["total"]), 0))
	if cur == 0 && tot == 0 {
		return nil
	}
	return map[string]any{
		"type":          "PE",
		"current":       cur,
		"percentile":    domain.Float64(domain.D(trend["valuation_percentile"]), 2),
		"avg":           domain.Float64(domain.D(market["average_value"]), 2),
		"median":        domain.Float64(domain.D(market["median_value"]), 2),
		"ranking":       int(domain.Float64(domain.D(market["ranking"]), 0)),
		"total":         tot,
		"plate_name":    cleanStr(plate["plate_sc_name"]),
		"plate_avg":     domain.Float64(domain.D(plate["plate_average_value"]), 2),
		"plate_ranking": int(domain.Float64(domain.D(plate["plate_ranking"]), 0)),
	}
}

func parseAnalyst(data map[string]any) map[string]any {
	tot := int(domain.Float64(domain.D(data["total"]), 0))
	if tot <= 0 {
		tot = int(domain.Float64(domain.D(data["num_of_target_analysts"]), 0))
	}
	if tot <= 0 {
		return nil
	}
	return map[string]any{
		"avg":        domain.Float64(domain.D(data["average"]), 2),
		"high":       domain.Float64(domain.D(data["highest"]), 2),
		"low":        domain.Float64(domain.D(data["lowest"]), 2),
		"rating":     domain.Float64(domain.D(data["rating"]), 2),
		"total":      tot,
		"strong_buy": domain.Float64(domain.D(data["strong_buy"]), 0),
		"buy":        domain.Float64(domain.D(data["buy"]), 0),
		"hold":       domain.Float64(domain.D(data["hold"]), 0),
		"sell":       domain.Float64(domain.D(data["sell"]), 0),
		"date":       cleanStr(data["update_time_str"]),
	}
}

func parseShort(data map[string]any) map[string]any {
	items, _ := data["items"].([]any)
	if len(items) == 0 {
		return nil
	}
	m, ok := items[0].(map[string]any)
	if !ok {
		return nil
	}
	return map[string]any{
		"pct":    domain.Float64(domain.D(m["short_percent"]), 2),
		"days":   domain.Float64(domain.D(m["days_to_cover"]), 2),
		"shares": domain.Float64(domain.D(m["shares_short"]), 0),
		"date":   cleanStr(m["timestamp_str"]),
	}
}

func parseCompanyProfile(data map[string]any) map[string]any {
	keep := map[string]string{
		"Company Name": "name", "CEO": "ceo", "Founded": "founded",
		"Listing Date": "listed", "Market": "market", "ISIN": "isin",
		"Industry": "industry", "Sector": "sector", "Website": "website",
		"Employees": "employees", "Description": "description",
	}
	items, _ := data["items"].([]any)
	prof := map[string]any{}
	for _, it := range items {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		if key, ok := keep[cleanStr(m["name"])]; ok {
			if v := cleanStr(m["value"]); v != "" {
				if key == "website" {
					v = security.SanitizeWebsiteURL(v)
					if v == "" {
						continue
					}
				}
				prof[key] = v
			}
		}
	}
	if len(prof) == 0 {
		return nil
	}
	return prof
}

func parseCapitalFlow(data map[string]any) map[string]any {
	if len(data) == 0 {
		return nil
	}
	inflow := domain.D(data["capital_in_super"]).Add(domain.D(data["capital_in_big"])).Add(domain.D(data["capital_in_mid"])).Add(domain.D(data["capital_in_small"]))
	outflow := domain.D(data["capital_out_super"]).Add(domain.D(data["capital_out_big"])).Add(domain.D(data["capital_out_mid"])).Add(domain.D(data["capital_out_small"]))
	mainIn := domain.D(data["capital_in_super"]).Add(domain.D(data["capital_in_big"]))
	mainOut := domain.D(data["capital_out_super"]).Add(domain.D(data["capital_out_big"]))
	return map[string]any{
		"in":       domain.Float64(domain.Q2(inflow), 2),
		"out":      domain.Float64(domain.Q2(outflow), 2),
		"net":      domain.Float64(domain.Q2(inflow.Sub(outflow)), 2),
		"main_net": domain.Float64(domain.Q2(mainIn.Sub(mainOut)), 2),
	}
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
