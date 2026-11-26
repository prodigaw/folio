package insights

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/app/demo"
	"folio/internal/domain"
	"golang.org/x/sync/errgroup"
)

const radarCacheTTL = 10 * time.Minute

var (
	watchMembersMu    sync.RWMutex
	watchMembersCache map[string]struct {
		at      time.Time
		members []string
	} = map[string]struct {
		at      time.Time
		members []string
	}{}
)

// RadarFeed aggregates holding news, insider/ARK smart-money signals, and US macro focus.
func (s *Service) RadarFeed(ctx context.Context, summary domain.PortfolioSummary, watchlist []string, force, isDemo bool) map[string]any {
	if isDemo || s.cfgMgr.IsMock() {
		return buildDemoRadarFeed(summary, s.Movers(ctx, summary, force, true))
	}

	if !force {
		if raw, _, expired, ok := s.store.LoadInsightCache(ctx, "radar_feed"); ok && !expired {
			var cached map[string]any
			if json.Unmarshal(raw, &cached) == nil {
				return cached
			}
		}
	}

	symbols := pickRadarSymbols(summary, watchlist, 6)
	news := make([]map[string]any, 0, 24)
	smartAlerts := make([]map[string]any, 0, 12)
	macroFocus := []map[string]any{}

	cfg := s.cfgMgr.Current()
	var dataMu sync.Mutex
	seenNews := map[string]bool{}
	var movers map[string]any
	var spxGainers, spxLosers []map[string]any

	var g errgroup.Group
	g.SetLimit(4)

	if s.moomooCli != nil && s.moomooCli.Enabled() {
		for _, sym := range symbols {
			sym := sym
			code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
			g.Go(func() error {
				if nr, err := s.ResearchNews(ctx, sym, force, false); err == nil {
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
				}
				return nil
			})
			g.Go(func() error {
				if it, err := s.moomooCli.InsiderTrades(ctx, code); err == nil {
					norm := normalizeInsiders(it)
					dataMu.Lock()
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
			if mf, err := s.moomooCli.MacroFocus(ctx); err == nil {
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
					dataMu.Lock()
					macroFocus = local
					dataMu.Unlock()
				}
			}
			return nil
		})
	}

	g.Go(func() error {
		m := s.Movers(ctx, summary, force, false)
		dataMu.Lock()
		movers = m
		dataMu.Unlock()
		return nil
	})

	if s.schwabCli != nil && s.schwabCli.Enabled() {
		g.Go(func() error {
			if gUp, err := s.schwabCli.GetMarketMovers(ctx, "$SPX", "up"); err == nil {
				dataMu.Lock()
				spxGainers = gUp
				dataMu.Unlock()
			}
			return nil
		})
		g.Go(func() error {
			if gDn, err := s.schwabCli.GetMarketMovers(ctx, "$SPX", "down"); err == nil {
				dataMu.Lock()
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
	if len(spxGainers) > 0 || len(spxLosers) > 0 {
		movers["spx_movers"] = map[string]any{
			"gainers": normalizeSchwabScreener(spxGainers),
			"losers":  normalizeSchwabScreener(spxLosers),
		}
	}

	payload := map[string]any{
		"news":         news,
		"smart_money":  smartAlerts,
		"macro_focus":  macroFocus,
		"movers":       movers,
		"symbols":      symbols,
		"updated_at":   time.Now().UTC().Format(time.RFC3339),
	}
	_ = s.store.SaveInsightCache(ctx, "radar_feed", payload, radarCacheTTL)
	return payload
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
				watchMembersMu.RLock()
				if ent, ok := watchMembersCache[cfg.Moomoo.Group]; ok && time.Since(ent.at) < 3*time.Minute {
					members = ent.members
					cacheHit = true
				}
				watchMembersMu.RUnlock()
			}
			if !cacheHit {
				if fetched, err := s.moomooCli.GetUSGroupMembers(ctx, cfg.Moomoo.Group); err == nil {
					members = fetched
					watchMembersMu.Lock()
					watchMembersCache[cfg.Moomoo.Group] = struct {
						at      time.Time
						members []string
					}{at: time.Now(), members: fetched}
					watchMembersMu.Unlock()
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
		qMap, _ = s.store.GetQuotes(ctx)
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

func normalizeSchwabScreener(rows []map[string]any) []map[string]any {
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		sym := strings.ToUpper(cleanStr(r["symbol"]))
		if sym == "" {
			continue
		}
		out = append(out, map[string]any{
			"symbol":      sym,
			"description": cleanStr(r["description"]),
			"pct":         domain.Float64(domain.D(r["netPercentChange"]), 2),
			"last":        domain.Float64(domain.D(r["lastPrice"]), 2),
			"volume":      domain.Float64(domain.D(r["volume"]), 0),
		})
		if len(out) >= 8 {
			break
		}
	}
	return out
}
