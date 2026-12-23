package insights

import (
	"context"
	"fmt"
	"math"
	"net/url"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/adapters/sec"
	"folio/internal/app/demo"
	"folio/internal/app/quotes"
	"folio/internal/domain"
	"golang.org/x/sync/errgroup"
)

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
		cov := 0.0
		for _, h := range stat.Holdings {
			if h.Pct > 0 {
				cov += h.Pct
			}
		}
		if cov > 100.0 {
			cov = 100.0
		}
		fundMap["holdings_coverage_pct"] = domain.Float64(domain.D(cov), 2)
		fundMap["holdings_count"] = len(stat.Holdings)
	}
	if stat.HoldingsSource != "" {
		fundMap["holdings_source"] = stat.HoldingsSource
	}
	if stat.HoldingsAsOf != "" {
		fundMap["holdings_as_of"] = stat.HoldingsAsOf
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
	code := "US." + sym
	if !isDemo && !s.cfgMgr.IsMock() {
		code = moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
	}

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
		initialIsETF := isETF

		var (
			resMu          sync.Mutex
			errs           []string
			succeeded      int
			schwabFund     map[string]any
			moomooHoldings []domain.ETFHolding
			nportRep       *sec.NPortReport
			valuation      any
			analyst        any
			shortData      any
			profile        map[string]any
			flowData       any
		)
		addErr := func(msg string) {
			resMu.Lock()
			errs = append(errs, msg)
			resMu.Unlock()
		}
		markSuccess := func() {
			resMu.Lock()
			succeeded++
			resMu.Unlock()
		}

		var g errgroup.Group
		if s.schwabCli != nil && s.schwabCli.Enabled() {
			g.Go(func() error {
				if sf, err := s.schwabCli.GetInstrumentFundamentals(callCtx, sym); err == nil {
					markSuccess()
					if len(sf) > 0 {
						resMu.Lock()
						schwabFund = sf
						resMu.Unlock()
					}
				}
				return nil
			})
		}

		if cli := s.secClient(); cli != nil {
			needNport := len(stat.Holdings) == 0 || (stat.HoldingsSource != "sec_nport" && holdingsCoveragePct(stat.Holdings) < 55.0)
			if initialIsETF && needNport {
				g.Go(func() error {
					nportCtx, cancel := context.WithTimeout(callCtx, 12*time.Second)
					defer cancel()
					if rep, err := cli.FetchETFHoldings(nportCtx, sym); err == nil {
						markSuccess()
						if rep != nil && len(rep.Holdings) > 0 {
							resMu.Lock()
							nportRep = rep
							resMu.Unlock()
						}
					}
					return nil
				})
			} else if !initialIsETF {
				// Run SEC registered-fund check concurrently inside errgroup so plain equities
				// never block 5s on cold company_tickers_mf.json before launching Schwab/Moomoo calls.
				g.Go(func() error {
					fCtx, cancel := context.WithTimeout(callCtx, 5*time.Second)
					regFund := cli.IsRegisteredFund(fCtx, sym)
					cancel()
					if !regFund {
						return nil
					}
					resMu.Lock()
					isETF = true
					resMu.Unlock()
					if needNport {
						nportCtx, nCancel := context.WithTimeout(callCtx, 10*time.Second)
						defer nCancel()
						if rep, err := cli.FetchETFHoldings(nportCtx, sym); err == nil {
							markSuccess()
							if rep != nil && len(rep.Holdings) > 0 {
								resMu.Lock()
								nportRep = rep
								resMu.Unlock()
							}
						}
					}
					return nil
				})
			}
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
						succeeded++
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
						succeeded++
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

			if initialIsETF {
				if len(stat.Holdings) == 0 {
					g.Go(func() error {
						if hData, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/etf/top-holdings", nil); err == nil {
							h := parseMoomooETFHoldings(hData)
							resMu.Lock()
							succeeded++
							moomooHoldings = h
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
							succeeded++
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
							succeeded++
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
						succeeded++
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
						succeeded++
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
							succeeded++
							stat.Splits = sp
							resMu.Unlock()
						}
						return nil
					})
					g.Go(func() error {
						if bbData, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/"+esc+"/corporate-actions/buybacks", url.Values{"limit": {"20"}}); err == nil {
							bb := parseMoomooBuybacks(bbData)
							resMu.Lock()
							succeeded++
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
					succeeded++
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
					succeeded++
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
					succeeded++
					flowData = pf
					resMu.Unlock()
				} else {
					addErr("资金流: " + err.Error())
				}
				return nil
			})
		}

		_ = g.Wait()

		if isETF && (len(moomooHoldings) > 0 || nportRep != nil) {
			merged, src, asOf := mergeETFHoldings(stat.Holdings, stat.HoldingsSource, stat.HoldingsAsOf, moomooHoldings, nportRep)
			if len(merged) > 0 {
				stat.Holdings = merged
				stat.HoldingsSource = src
				stat.HoldingsAsOf = asOf
				stat.HoldingsUpdatedAt = time.Now().UTC().Format(time.RFC3339)
				if s.store != nil && stat.Symbol != "" {
					persistCtx, persistCancel := context.WithTimeout(context.WithoutCancel(callCtx), 3*time.Second)
					_ = s.store.UpsertFundamentals(persistCtx, []domain.FundamentalData{stat})
					persistCancel()
				}
			}
		}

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
		if callCtx.Err() == nil && succeeded > 0 {
			s.putDetailCache(sym, built)
		}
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
		s.goBackground("detail-swr:"+sym, func(baseCtx context.Context) {
			_, _, _ = s.researchSF.Do("detail:"+sym+":false", func() (any, error) {
				bgCtx, cancel := context.WithTimeout(baseCtx, 15*time.Second)
				defer cancel()
				return fetchDetail(bgCtx, qSnap), nil
			})
		})
	} else if !cacheHit {
		ch := s.researchSF.DoChan(sfKey, func() (any, error) {
			if !force {
				s.mu.RLock()
				if hit, ok := s.detailCache[sym]; ok && time.Since(hit.at) < detailCacheTTL {
					s.mu.RUnlock()
					return hit, nil
				}
				s.mu.RUnlock()
			}
			parentCtx := s.bgCtx
			if parentCtx == nil {
				parentCtx = context.WithoutCancel(ctx)
			}
			callCtx, cancel := context.WithTimeout(parentCtx, 18*time.Second)
			defer cancel()
			return fetchDetail(callCtx, q), nil
		})
		select {
		case rslt := <-ch:
			if built, ok := rslt.Val.(detailCacheEntry); ok {
				entry = built
			} else {
				entry = fetchDetail(ctx, q)
			}
		case <-ctx.Done():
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
