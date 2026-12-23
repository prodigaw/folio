package insights

import (
	"context"
	"encoding/json"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/app/demo"
	"folio/internal/domain"
	"golang.org/x/sync/errgroup"
)

const (
	radarCacheKey = "radar_feed_v2"
	radarCacheTTL = 10 * time.Minute
)

var spxBellwethers = []struct {
	Symbol string
	Name   string
}{
	{"AAPL", "APPLE INC"},
	{"MSFT", "MICROSOFT CORP"},
	{"NVDA", "NVIDIA CORP"},
	{"AMZN", "AMAZON.COM INC"},
	{"GOOGL", "ALPHABET INC"},
	{"META", "META PLATFORMS INC"},
	{"TSLA", "TESLA INC"},
	{"AVGO", "BROADCOM INC"},
	{"JPM", "JPMORGAN CHASE & CO"},
	{"LLY", "ELI LILLY & CO"},
	{"V", "VISA INC"},
	{"XOM", "EXXON MOBIL CORP"},
	{"UNH", "UNITEDHEALTH GROUP"},
	{"WMT", "WALMART INC"},
	{"MA", "MASTERCARD INC"},
	{"COST", "COSTCO WHOLESALE"},
	{"HD", "HOME DEPOT INC"},
	{"PG", "PROCTER & GAMBLE"},
	{"ORCL", "ORACLE CORP"},
	{"NFLX", "NETFLIX INC"},
	{"AMD", "ADVANCED MICRO DEVICES"},
	{"INTC", "INTEL CORP"},
	{"MU", "MICRON TECHNOLOGY"},
	{"CRM", "SALESFORCE INC"},
	{"CVX", "CHEVRON CORP"},
	{"ABBV", "ABBVIE INC"},
	{"KO", "COCA-COLA CO"},
	{"PEP", "PEPSICO INC"},
	{"MRK", "MERCK & CO INC"},
	{"PLTR", "PALANTIR TECHNOLOGIES"},
}

// RadarFeed aggregates holding news, insider/ARK smart-money signals, and US macro focus.
func (s *Service) RadarFeed(ctx context.Context, summary domain.PortfolioSummary, watchlist []string, force, isDemo bool) map[string]any {
	if isDemo || s.cfgMgr.IsMock() {
		return buildDemoRadarFeed(summary, s.Movers(ctx, summary, force, true))
	}

	symbols := pickRadarSymbols(summary, watchlist, 6)
	session := "unknown"
	if s.clock != nil {
		session = s.clock.EffectiveSession(time.Now())
	}
	cacheKey := radarCacheKey + ":" + session + ":" + strings.Join(symbols, ",")

	if !force {
		if raw, _, expired, ok := s.store.LoadInsightCache(ctx, cacheKey); ok && !expired {
			var cached map[string]any
			if json.Unmarshal(raw, &cached) == nil {
				return cached
			}
		}
	}

	sfKey := cacheKey
	if force {
		sfKey += ":force"
	}
	ch := s.radarSF.DoChan(sfKey, func() (any, error) {
		if !force {
			if raw, _, expired, ok := s.store.LoadInsightCache(ctx, cacheKey); ok && !expired {
				var cached map[string]any
				if json.Unmarshal(raw, &cached) == nil {
					return cached, nil
				}
			}
		}
		callCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 25*time.Second)
		defer cancel()

		news := make([]map[string]any, 0, 24)
		smartAlerts := make([]map[string]any, 0, 12)
		macroFocus := []map[string]any{}

		cfg := s.cfgMgr.Snapshot()
		var dataMu sync.Mutex
		seenNews := map[string]bool{}
		var movers map[string]any
		var spxGainers, spxLosers []map[string]any
		upstreamSucceeded := 0

		var g errgroup.Group
		g.SetLimit(4)

		if s.moomooCli != nil && s.moomooCli.Enabled() {
			for _, sym := range symbols {
				sym := sym
				code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
				g.Go(func() error {
					// Fetch headlines only (skips 6 wasted SEC EDGAR filings lookups discarded by RadarFeed).
					nr := s.researchNewsItemsOnly(callCtx, sym, force)
					var extracted []map[string]any
					if rows, ok := nr["items"].([]map[string]any); ok {
						extracted = rows
					} else if rowsAny, ok := nr["items"].([]any); ok {
						for _, raw := range rowsAny {
							if row, ok := raw.(map[string]any); ok {
								extracted = append(extracted, row)
							}
						}
					}
					dataMu.Lock()
					if len(extracted) > 0 {
						upstreamSucceeded++
					}
					for _, row := range extracted {
						if len(news) >= 24 {
							break
						}
						k := cleanStr(row["title"])
						if k != "" && !seenNews[k] {
							seenNews[k] = true
							news = append(news, row)
						}
					}
					dataMu.Unlock()
					return nil
				})
				g.Go(func() error {
					if it, err := s.moomooCli.InsiderTrades(callCtx, code); err == nil {
						norm := normalizeInsiders(it)
						dataMu.Lock()
						upstreamSucceeded++
						for _, ins := range norm {
							if len(smartAlerts) >= 12 {
								break
							}
							ins["symbol"] = sym
							ins["kind"] = "INSIDER"
							smartAlerts = append(smartAlerts, ins)
						}
						dataMu.Unlock()
					}
					return nil
				})
			}
			g.Go(func() error {
				if mf, err := s.moomooCli.MacroFocus(callCtx); err == nil {
					dataMu.Lock()
					upstreamSucceeded++
					if rows, ok := mf["items"].([]any); ok {
						var local []map[string]any
						for _, r := range rows {
							if m, ok := r.(map[string]any); ok {
								local = append(local, m)
							}
							if len(local) >= 6 {
								break
							}
						}
						macroFocus = local
					}
					dataMu.Unlock()
				}
				return nil
			})
		}

		g.Go(func() error {
			m := s.Movers(callCtx, summary, force, false)
			dataMu.Lock()
			movers = m
			dataMu.Unlock()
			return nil
		})

		if s.schwabCli != nil && s.schwabCli.Enabled() {
			g.Go(func() error {
				if gUp, err := s.schwabCli.GetMarketMovers(callCtx, "$SPX", "up"); err == nil {
					dataMu.Lock()
					upstreamSucceeded++
					spxGainers = gUp
					dataMu.Unlock()
				}
				return nil
			})
			g.Go(func() error {
				if gDn, err := s.schwabCli.GetMarketMovers(callCtx, "$SPX", "down"); err == nil {
					dataMu.Lock()
					upstreamSucceeded++
					spxLosers = gDn
					dataMu.Unlock()
				}
				return nil
			})
		}
		_ = g.Wait()

		if movers == nil {
			movers = map[string]any{}
		}
		if len(spxGainers) > 0 || len(spxLosers) > 0 || (s.schwabCli != nil && s.schwabCli.Enabled()) {
			gainers, losers := partitionSPXMovers(normalizeSchwabScreener(spxGainers), normalizeSchwabScreener(spxLosers), nil)
			note := "Schwab Market Data API 实时筛选"
			if (len(gainers) < 4 || len(losers) < 4) && s.schwabCli != nil && s.schwabCli.Enabled() {
				bellSyms := make([]string, 0, len(spxBellwethers))
				bellNames := make(map[string]string, len(spxBellwethers))
				for _, b := range spxBellwethers {
					bellSyms = append(bellSyms, b.Symbol)
					bellNames[b.Symbol] = b.Name
				}
				if qs, err := s.schwabCli.GetMarketQuotes(callCtx, bellSyms); err == nil && len(qs) > 0 {
					upstreamSucceeded++
					sess := domain.NewMarketClock().EffectiveSession(time.Now())
					if s.clock != nil {
						sess = s.clock.EffectiveSession(time.Now())
					}
					supp := buildSPXQuoteSupplementForSession(qs, bellNames, sess)
					if len(supp) > 0 {
						gainers, losers = partitionSPXMovers(gainers, losers, supp)
						note = "Schwab S&P 500 实时广度（盘前/盘后含核心权重股补充）"
					}
				}
			}
			if len(gainers) > 0 || len(losers) > 0 {
				movers["spx_movers"] = map[string]any{
					"gainers": gainers,
					"losers":  losers,
					"note":    note,
				}
			}
		}

		payload := map[string]any{
			"news":        news,
			"smart_money": smartAlerts,
			"macro_focus": macroFocus,
			"movers":      movers,
			"symbols":     symbols,
			"updated_at":  time.Now().UTC().Format(time.RFC3339),
		}
		if callCtx.Err() == nil && upstreamSucceeded > 0 {
			_ = s.store.SaveInsightCache(callCtx, cacheKey, payload, radarCacheTTL)
		}
		return payload, nil
	})
	select {
	case res := <-ch:
		if p, ok := res.Val.(map[string]any); ok {
			return p
		}
	case <-ctx.Done():
	}
	return map[string]any{
		"news":        []map[string]any{},
		"smart_money": []map[string]any{},
		"macro_focus": []map[string]any{},
		"movers":      map[string]any{},
		"symbols":     []string{},
		"updated_at":  time.Now().UTC().Format(time.RFC3339),
	}
}

// USWatchlist returns strictly US.* watchlist tickers merged with held positions + momentum.
func (s *Service) USWatchlist(ctx context.Context, summary domain.PortfolioSummary, force, isDemo bool, demoQuotes map[string]domain.Quote) map[string]any {
	heldSet := map[string]domain.AggregatedPosition{}
	for _, p := range summary.Positions {
		heldSet[strings.ToUpper(p.Symbol)] = p
	}

	var syms []string
	seen := map[string]bool{}
	addSym := func(sym string) {
		u := strings.ToUpper(domain.PlainCode(strings.TrimSpace(sym)))
		if u == "" || seen[u] || strings.Contains(u, ":") {
			return
		}
		seen[u] = true
		syms = append(syms, u)
	}

	for _, p := range summary.Positions {
		addSym(p.Symbol)
	}

	if isDemo || s.cfgMgr.IsMock() {
		for _, s := range []string{"QQQ", "SPY", "LLY", "PLTR", "TSLA", "BRK.B", "COST", "JPM"} {
			addSym(s)
		}
	} else {
		cfg := s.cfgMgr.Current()
		stored, _ := s.store.ListWatchlistItems(ctx, "moomoo", cfg.Moomoo.Group)
		for sym, it := range stored {
			if it.Present {
				addSym(sym)
			}
		}
		if s.moomooCli != nil && s.moomooCli.Enabled() {
			var members []string
			cacheHit := false
			if !force {
				s.mu.RLock()
				if ent, ok := s.watchMembersCache[cfg.Moomoo.Group]; ok && time.Since(ent.at) < 3*time.Minute {
					members = ent.members
					cacheHit = true
				}
				s.mu.RUnlock()
			}
			if !cacheHit {
				if fetched, err := s.moomooCli.GetUSGroupMembers(ctx, cfg.Moomoo.Group); err == nil {
					members = fetched
					s.mu.Lock()
					if s.watchMembersCache == nil {
						s.watchMembersCache = map[string]watchMembersEntry{}
					}
					if _, exists := s.watchMembersCache[cfg.Moomoo.Group]; !exists && len(s.watchMembersCache) >= watchMembersCacheMax {
						var oldestKey string
						var oldestAt time.Time
						for k, v := range s.watchMembersCache {
							if oldestKey == "" || v.at.Before(oldestAt) {
								oldestKey = k
								oldestAt = v.at
							}
						}
						if oldestKey != "" {
							delete(s.watchMembersCache, oldestKey)
						}
					}
					s.watchMembersCache[cfg.Moomoo.Group] = watchMembersEntry{at: time.Now(), members: fetched}
					s.mu.Unlock()
				}
			}
			for _, code := range members {
				addSym(code)
			}
		}
	}

	var qMap map[string]domain.Quote
	if isDemo || s.cfgMgr.IsMock() {
		qMap = demoQuotes
	} else {
		qMap, _ = s.store.GetQuotesBySymbols(ctx, syms, true)
		if qMap == nil {
			qMap = map[string]domain.Quote{}
		}
		_, dbTTL := s.quoteTTLs()
		var missing []string
		for _, sym := range syms {
			q, ok := qMap[sym]
			if !ok || !s.isQuoteFresh(q, dbTTL) {
				missing = append(missing, sym)
			}
		}
		if len(missing) > 0 {
			for sym, fresh := range s.fetchLiveQuotesBatch(ctx, missing, force) {
				qMap[sym] = fresh
			}
		}
	}

	items := make([]map[string]any, 0, len(syms))
	for _, sym := range syms {
		q := qMap[sym]
		pos, held := heldSet[sym]
		var last, dayPct float64
		if q.LastPrice != nil {
			last = domain.Float64(*q.LastPrice, 2)
		}
		if pos.DayChangePct != nil {
			dayPct = *pos.DayChangePct
		} else if q.LastPrice != nil && q.PrevClose != nil && q.PrevClose.GreaterThan(domain.Zero) {
			dayPct = domain.Float64(q.LastPrice.Sub(*q.PrevClose).Div(*q.PrevClose).Mul(domain.Hundred), 2)
		}
		mv := q.Metrics["mcap"]
		if mv == nil {
			mv = q.Metrics["mv"]
		}
		name := q.CNName
		if name == "" {
			name = q.Name
		}
		items = append(items, map[string]any{
			"symbol":       sym,
			"name":         name,
			"in_portfolio": held,
			"quantity":     pos.Quantity,
			"weight_pct":   pos.Weight,
			"last_price":   last,
			"day_chg_pct":  dayPct,
			"chg_5d":       q.Metrics["chg_5d"],
			"chg_20d":      q.Metrics["chg_20d"],
			"chg_ytd":      q.Metrics["chg_ytd"],
			"pe":           q.Metrics["pe"],
			"mv":           mv,
			"is_shortable": q.Metrics["is_shortable"],
			"is_htb":       q.Metrics["is_htb"],
		})
	}
	sort.Slice(items, func(i, j int) bool {
		hi := items[i]["in_portfolio"].(bool)
		hj := items[j]["in_portfolio"].(bool)
		if hi != hj {
			return hi
		}
		return items[i]["symbol"].(string) < items[j]["symbol"].(string)
	})
	return map[string]any{
		"items":      items,
		"count":      len(items),
		"updated_at": time.Now().UTC().Format(time.RFC3339),
	}
}

func buildDemoRadarFeed(summary domain.PortfolioSummary, movers map[string]any) map[string]any {
	symbols := pickRadarSymbols(summary, nil, 4)
	if len(symbols) == 0 {
		symbols = []string{"NVDA", "VOO", "AAPL", "MSFT"}
	}
	news := make([]map[string]any, 0, len(symbols)*2)
	for _, sym := range symbols {
		dn := demo.DemoNews(sym)
		for i := 0; i < len(dn) && i < 2; i++ {
			news = append(news, dn[i])
		}
	}
	smart := []map[string]any{}
	for i := 0; i < len(symbols) && i < 2; i++ {
		sm := demo.DemoSmartMoney(symbols[i])
		if ins, ok := sm["insiders"].([]map[string]any); ok && len(ins) > 0 {
			row := map[string]any{}
			for k, v := range ins[0] {
				row[k] = v
			}
			row["symbol"] = symbols[i]
			row["kind"] = "INSIDER"
			smart = append(smart, row)
		}
	}
	return map[string]any{
		"news":        news,
		"smart_money": smart,
		"macro_focus": []map[string]any{
			{"title": "美联储 FOMC 利率预期维持温和宽松基调", "tag": "利率政策", "impact": "HIGH", "time": time.Now().UTC().Format("2006-01-02")},
			{"title": "北美云厂商 Q4 资本开支指引继续上修", "tag": "产业资本支出", "impact": "MEDIUM", "time": time.Now().UTC().Format("2006-01-02")},
		},
		"movers":     movers,
		"symbols":    symbols,
		"updated_at": time.Now().UTC().Format(time.RFC3339),
	}
}

func pickRadarSymbols(summary domain.PortfolioSummary, watchlist []string, limit int) []string {
	seen := map[string]bool{}
	out := make([]string, 0, limit)
	for _, p := range summary.Positions {
		u := strings.ToUpper(p.Symbol)
		if u != "" && !seen[u] {
			seen[u] = true
			out = append(out, u)
			if len(out) >= limit {
				return out
			}
		}
	}
	for _, w := range watchlist {
		u := strings.ToUpper(domain.PlainCode(w))
		if u != "" && !seen[u] {
			seen[u] = true
			out = append(out, u)
			if len(out) >= limit {
				return out
			}
		}
	}
	return out
}

func extractSchwabScreenerPct(r map[string]any) float64 {
	raw, _ := domain.D(r["netPercentChange"]).Float64()
	last, _ := domain.D(r["lastPrice"]).Float64()
	netChgD := domain.D(r["netChange"])
	if netChgD.IsZero() {
		netChgD = domain.D(r["change"])
	}
	netChg, _ := netChgD.Float64()

	if last > 0 && netChg != 0 {
		prev := last - netChg
		if prev > 0 {
			derived := (netChg / prev) * 100
			if raw == 0 {
				return math.Round(derived*100) / 100
			}
			// Disambiguate Schwab's fractional ratio (e.g. -0.0808 -> -8.08%) vs percentage points (-8.08)
			if math.Abs(raw*100-derived) < math.Abs(raw-derived) {
				return math.Round(raw*100*100) / 100
			}
			return math.Round(raw*100) / 100
		}
	}
	// Schwab /marketdata/v1/movers returns netPercentChange as a decimal fraction (e.g. -0.08 == -8.00%).
	if raw != 0 && math.Abs(raw) < 0.5 {
		return math.Round(raw*100*100) / 100
	}
	return math.Round(raw*100) / 100
}

func normalizeSchwabScreener(rows []map[string]any) []map[string]any {
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		sym := strings.ToUpper(cleanStr(r["symbol"]))
		if sym == "" {
			continue
		}
		vol := domain.Float64(domain.D(r["volume"]), 0)
		if vol == 0 {
			vol = domain.Float64(domain.D(r["totalVolume"]), 0)
		}
		out = append(out, map[string]any{
			"symbol":      sym,
			"description": cleanStr(r["description"]),
			"pct":         extractSchwabScreenerPct(r),
			"last":        domain.Float64(domain.D(r["lastPrice"]), 2),
			"volume":      vol,
		})
	}
	return out
}

func buildSPXQuoteSupplement(quotesMap map[string]domain.Quote, names map[string]string) []map[string]any {
	return buildSPXQuoteSupplementForSession(quotesMap, names, domain.NewMarketClock().EffectiveSession(time.Now()))
}

func buildSPXQuoteSupplementForSession(quotesMap map[string]domain.Quote, names map[string]string, sess string) []map[string]any {
	out := make([]map[string]any, 0, len(quotesMap))
	for sym, q := range quotesMap {
		if q.PrevClose == nil || !q.PrevClose.GreaterThan(domain.Zero) {
			continue
		}
		px := q.LastPrice
		switch sess {
		case "pre":
			if q.PrePrice != nil && q.PrePrice.GreaterThan(domain.Zero) {
				px = q.PrePrice
			}
		case "post":
			if q.PostPrice != nil && q.PostPrice.GreaterThan(domain.Zero) {
				px = q.PostPrice
			}
		case "overnight":
			if q.NightPrice != nil && q.NightPrice.GreaterThan(domain.Zero) {
				px = q.NightPrice
			} else if q.PostPrice != nil && q.PostPrice.GreaterThan(domain.Zero) {
				px = q.PostPrice
			}
		case "closed", "holiday":
			if q.PostPrice != nil && q.PostPrice.GreaterThan(domain.Zero) {
				px = q.PostPrice
			}
		}
		if px == nil || !px.GreaterThan(domain.Zero) {
			continue
		}
		prevF, _ := q.PrevClose.Float64()
		pxF, _ := px.Float64()
		if prevF <= 0 {
			continue
		}
		pct := math.Round(((pxF-prevF)/prevF)*100*100) / 100
		if pct == 0 {
			continue
		}
		desc := names[sym]
		if strings.TrimSpace(q.Name) != "" {
			desc = strings.TrimSpace(q.Name)
		}
		vol := domain.Float64(domain.D(q.Metrics["vol"]), 0)
		out = append(out, map[string]any{
			"symbol":      strings.ToUpper(sym),
			"description": desc,
			"pct":         pct,
			"last":        math.Round(pxF*100) / 100,
			"volume":      vol,
		})
	}
	return out
}

// partitionSPXMovers merges screener candidates and strictly separates gainers (pct > 0, sorted desc)
// from losers (pct < 0, sorted asc), guaranteeing zero symbol overlap between left & right columns.
func partitionSPXMovers(rawGainers, rawLosers, supplement []map[string]any) ([]map[string]any, []map[string]any) {
	bySym := map[string]map[string]any{}
	ingest := func(rows []map[string]any, overwrite bool) {
		for _, r := range rows {
			sym := strings.ToUpper(cleanStr(r["symbol"]))
			if sym == "" {
				continue
			}
			if _, exists := bySym[sym]; !exists || overwrite {
				bySym[sym] = r
			}
		}
	}
	ingest(rawGainers, true)
	ingest(rawLosers, false)

	gainers := make([]map[string]any, 0, 8)
	losers := make([]map[string]any, 0, 8)
	seen := map[string]bool{}
	collect := func(pool map[string]map[string]any) {
		for sym, r := range pool {
			if seen[sym] {
				continue
			}
			pct, _ := domain.D(r["pct"]).Float64()
			if pct > 0 {
				seen[sym] = true
				gainers = append(gainers, r)
			} else if pct < 0 {
				seen[sym] = true
				losers = append(losers, r)
			}
		}
	}
	collect(bySym)

	if len(supplement) > 0 && (len(gainers) < 4 || len(losers) < 4) {
		suppMap := map[string]map[string]any{}
		for _, r := range supplement {
			sym := strings.ToUpper(cleanStr(r["symbol"]))
			if sym == "" || seen[sym] {
				continue
			}
			pct, _ := domain.D(r["pct"]).Float64()
			if pct > 0 && len(gainers) < 4 {
				suppMap[sym] = r
			} else if pct < 0 && len(losers) < 4 {
				suppMap[sym] = r
			}
		}
		for sym, r := range suppMap {
			pct, _ := domain.D(r["pct"]).Float64()
			if pct > 0 {
				seen[sym] = true
				gainers = append(gainers, r)
			} else if pct < 0 {
				seen[sym] = true
				losers = append(losers, r)
			}
		}
	}

	sort.Slice(gainers, func(i, j int) bool {
		pi := fastAnyFloat(gainers[i]["pct"])
		pj := fastAnyFloat(gainers[j]["pct"])
		if pi != pj {
			return pi > pj
		}
		vi := fastAnyFloat(gainers[i]["volume"])
		vj := fastAnyFloat(gainers[j]["volume"])
		if vi != vj {
			return vi > vj
		}
		return cleanStr(gainers[i]["symbol"]) < cleanStr(gainers[j]["symbol"])
	})
	sort.Slice(losers, func(i, j int) bool {
		pi := fastAnyFloat(losers[i]["pct"])
		pj := fastAnyFloat(losers[j]["pct"])
		if pi != pj {
			return pi < pj
		}
		vi := fastAnyFloat(losers[i]["volume"])
		vj := fastAnyFloat(losers[j]["volume"])
		if vi != vj {
			return vi > vj
		}
		return cleanStr(losers[i]["symbol"]) < cleanStr(losers[j]["symbol"])
	})

	if len(gainers) > 8 {
		gainers = gainers[:8]
	}
	if len(losers) > 8 {
		losers = losers[:8]
	}
	return gainers, losers
}

func fastAnyFloat(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case int:
		return float64(x)
	case int64:
		return float64(x)
	default:
		f, _ := domain.D(v).Float64()
		return f
	}
}
