package insights

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/adapters/sec"
	"folio/internal/app/demo"
	"folio/internal/domain"
	"folio/internal/security"
	"golang.org/x/sync/errgroup"
)

const (
	researchFinTTL   = 6 * time.Hour
	researchSmartTTL = 2 * time.Hour
	researchSigTTL   = 30 * time.Minute
	researchNewsTTL  = 10 * time.Minute
)

func (s *Service) ResearchOverview(ctx context.Context, symbol string, force bool, isDemo bool, demoQuotes map[string]domain.Quote) (map[string]any, error) {
	return s.SymbolDetail(ctx, symbol, force, isDemo, demoQuotes)
}

func (s *Service) ResearchFinancials(ctx context.Context, symbol string, force, isDemo bool, demoQuotes map[string]domain.Quote) (map[string]any, error) {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return nil, err
	}
	if isDemo || s.cfgMgr.IsMock() {
		price := 0.0
		if q, ok := demoQuotes[sym]; ok && q.LastPrice != nil {
			price = domain.Float64(*q.LastPrice, 2)
		}
		return demo.DemoFinancials(sym, price), nil
	}
	return s.cachedResearch(ctx, sym, "financials", researchFinTTL, force, func(callCtx context.Context) (map[string]any, bool) {
		cfg := s.cfgMgr.Current()
		code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
		out := map[string]any{
			"symbol":            sym,
			"currency":          "USD",
			"estimates":         map[string]any{"historical": []any{}, "future": []any{}},
			"revenue_breakdown": []any{},
			"statements":        []any{},
			"ratios":            map[string]any{},
			"source":            "live",
			"updated_at":        time.Now().UTC().Format(time.RFC3339),
		}
		var (
			mu        sync.Mutex
			succeeded int
		)
		var g errgroup.Group
		if s.schwabCli != nil && s.schwabCli.Enabled() {
			g.Go(func() error {
				if sf, err := s.schwabCli.GetInstrumentFundamentals(callCtx, sym); err == nil {
					mu.Lock()
					succeeded++
					if len(sf) > 0 {
						ratios := map[string]any{}
						mergeSchwabFundamentals(ratios, sf)
						out["ratios"] = ratios
					}
					mu.Unlock()
				}
				return nil
			})
		}
		if s.moomooCli != nil && s.moomooCli.Enabled() {
			g.Go(func() error {
				if est, err := s.moomooCli.FinancialEstimates(callCtx, code); err == nil {
					norm := normalizeEstimates(est)
					cur := cleanStr(est["currency"])
					mu.Lock()
					succeeded++
					if cur != "" {
						out["currency"] = cur
					}
					out["estimates"] = norm
					mu.Unlock()
				}
				return nil
			})
			g.Go(func() error {
				if rb, err := s.moomooCli.RevenueBreakdown(callCtx, code); err == nil {
					norm := normalizeRevenueBreakdown(rb)
					mu.Lock()
					succeeded++
					out["revenue_breakdown"] = norm
					mu.Unlock()
				}
				return nil
			})
			g.Go(func() error {
				if st, err := s.moomooCli.FinancialStatements(callCtx, code, 1); err == nil {
					norm := normalizeStatements(st)
					mu.Lock()
					succeeded++
					out["statements"] = norm
					mu.Unlock()
				}
				return nil
			})
		}
		_ = g.Wait()
		return out, callCtx.Err() == nil && succeeded > 0
	}), nil
}

func (s *Service) ResearchSmartMoney(ctx context.Context, symbol string, force, isDemo bool) (map[string]any, error) {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return nil, err
	}
	if isDemo || s.cfgMgr.IsMock() {
		return demo.DemoSmartMoney(sym), nil
	}
	return s.cachedResearch(ctx, sym, "smart_money", researchSmartTTL, force, func(callCtx context.Context) (map[string]any, bool) {
		cfg := s.cfgMgr.Current()
		code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
		out := map[string]any{
			"symbol":       sym,
			"history_flow": []any{},
			"insiders":     []any{},
			"institutions": []any{},
			"changes":      map[string]any{},
			"ark":          nil,
			"overview":     map[string]any{},
			"source":       "live",
			"updated_at":   time.Now().UTC().Format(time.RFC3339),
		}
		if s.moomooCli == nil || !s.moomooCli.Enabled() {
			return out, false
		}
		var (
			mu        sync.Mutex
			succeeded int
			rawOv     map[string]any
			rawIh     map[string]any
			rawCh     map[string]any
		)
		var g errgroup.Group
		g.Go(func() error {
			if fl, err := s.moomooCli.CapitalFlowHistory(callCtx, code); err == nil {
				norm := normalizeHistoryFlow(fl)
				mu.Lock()
				succeeded++
				out["history_flow"] = norm
				mu.Unlock()
			}
			return nil
		})
		g.Go(func() error {
			if ov, err := s.moomooCli.ShareholdersOverview(callCtx, code); err == nil {
				mu.Lock()
				succeeded++
				rawOv = ov
				mu.Unlock()
			}
			return nil
		})
		g.Go(func() error {
			if ih, err := s.moomooCli.InstitutionalHolders(callCtx, code); err == nil {
				mu.Lock()
				succeeded++
				rawIh = ih
				mu.Unlock()
			}
			return nil
		})
		g.Go(func() error {
			if ch, err := s.moomooCli.HoldingChanges(callCtx, code); err == nil {
				mu.Lock()
				succeeded++
				rawCh = ch
				mu.Unlock()
			}
			return nil
		})
		g.Go(func() error {
			if it, err := s.moomooCli.InsiderTrades(callCtx, code); err == nil {
				norm := normalizeInsiders(it)
				mu.Lock()
				succeeded++
				out["insiders"] = norm
				mu.Unlock()
			}
			return nil
		})
		g.Go(func() error {
			if ak, err := s.moomooCli.ArkDynamic(callCtx, code); err == nil {
				mu.Lock()
				succeeded++
				if len(ak) > 0 && (cleanStr(ak["dynamic_type"]) != "NO_DYNAMIC" || domain.Float64(domain.D(ak["net_shares"]), 0) != 0) {
					out["ark"] = ak
				}
				mu.Unlock()
			}
			return nil
		})
		_ = g.Wait()

		out["overview"] = normalizeShareholdersOverview(rawOv, rawIh)
		out["changes"] = normalizeHoldingChanges(rawCh, rawIh)
		out["institutions"] = normalizeInstitutions(rawIh, rawOv, rawCh)
		return out, callCtx.Err() == nil && succeeded > 0
	}), nil
}

func (s *Service) ResearchSignals(ctx context.Context, symbol string, force, isDemo bool) (map[string]any, error) {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return nil, err
	}
	if isDemo || s.cfgMgr.IsMock() {
		return demo.DemoSignals(sym), nil
	}
	return s.cachedResearch(ctx, sym, "signals", researchSigTTL, force, func(callCtx context.Context) (map[string]any, bool) {
		cfg := s.cfgMgr.Current()
		code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
		out := map[string]any{
			"symbol":     sym,
			"shape":      nil,
			"backtest":   nil,
			"chains":     []any{},
			"source":     "live",
			"updated_at": time.Now().UTC().Format(time.RFC3339),
		}
		if s.moomooCli == nil || !s.moomooCli.Enabled() {
			return out, false
		}
		var (
			mu        sync.Mutex
			succeeded int
		)
		var g errgroup.Group
		g.Go(func() error {
			if sh, err := s.moomooCli.KlineShape(callCtx, code); err == nil {
				mu.Lock()
				succeeded++
				if len(sh) > 0 {
					out["shape"] = normalizeKlineShape(sh)
				}
				mu.Unlock()
			}
			return nil
		})
		g.Go(func() error {
			if bt, err := s.moomooCli.IndicatorBacktest(callCtx, code, 1); err == nil {
				mu.Lock()
				succeeded++
				if len(bt) > 0 {
					if cleanStr(bt["indicator"]) == "" {
						bt["indicator"] = "MACD 趋势信号"
					}
					out["backtest"] = bt
				}
				mu.Unlock()
			}
			return nil
		})
		g.Go(func() error {
			if ic, err := s.moomooCli.IndustrialChain(callCtx); err == nil {
				mu.Lock()
				succeeded++
				if rows, ok := ic["items"].([]any); ok {
					out["chains"] = normalizeIndustrialChains(rows)
				}
				mu.Unlock()
			}
			return nil
		})
		_ = g.Wait()
		return out, callCtx.Err() == nil && succeeded > 0
	}), nil
}

func (s *Service) ResearchOrderBook(ctx context.Context, symbol string, isDemo bool, demoQuotes map[string]domain.Quote) (map[string]any, error) {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return nil, err
	}
	if isDemo || s.cfgMgr.IsMock() {
		price := 0.0
		if q, ok := demoQuotes[sym]; ok && q.LastPrice != nil {
			price = domain.Float64(*q.LastPrice, 2)
		}
		return demo.DemoOrderBook(sym, price), nil
	}
	if s.moomooCli != nil && s.moomooCli.Enabled() {
		cfg := s.cfgMgr.Current()
		code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
		if ob, err := s.moomooCli.OrderBook(ctx, code, 10); err == nil {
			bids := normalizeBookSide(ob["bid_list"], ob["bids"])
			asks := normalizeBookSide(ob["ask_list"], ob["asks"])
			if len(bids) > 0 || len(asks) > 0 {
				sort.Slice(bids, func(i, j int) bool {
					return bids[i]["price"].(float64) > bids[j]["price"].(float64)
				})
				sort.Slice(asks, func(i, j int) bool {
					return asks[i]["price"].(float64) < asks[j]["price"].(float64)
				})
				return map[string]any{
					"symbol":     sym,
					"bids":       bids,
					"asks":       asks,
					"source":     "moomoo-lv2",
					"updated_at": time.Now().UTC().Format(time.RFC3339),
				}, nil
			}
		}
	}
	// Fallback: top-of-book NBBO from live quote (Moomoo Snapshot / Schwab Market Data / fresh SQLite).
	q, ok := s.resolveLiveQuote(ctx, sym, false)
	bids, asks := []map[string]any{}, []map[string]any{}
	if ok {
		bid := domain.Float64(domain.D(q.Metrics["bid"]), 2)
		ask := domain.Float64(domain.D(q.Metrics["ask"]), 2)
		bidv := domain.Float64(domain.D(q.Metrics["bidv"]), 0)
		askv := domain.Float64(domain.D(q.Metrics["askv"]), 0)
		if bid > 0 {
			bids = append(bids, map[string]any{"price": bid, "volume": bidv, "orders": 0})
		}
		if ask > 0 {
			asks = append(asks, map[string]any{"price": ask, "volume": askv, "orders": 0})
		}
	}
	return map[string]any{
		"symbol":     sym,
		"bids":       bids,
		"asks":       asks,
		"source":     "nbbo",
		"updated_at": time.Now().UTC().Format(time.RFC3339),
	}, nil
}

func (s *Service) ResearchNews(ctx context.Context, symbol string, force, isDemo bool) (map[string]any, error) {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return nil, err
	}
	if isDemo || s.cfgMgr.IsMock() {
		return map[string]any{
			"symbol":      sym,
			"items":       demo.DemoNews(sym),
			"sec_filings": demo.DemoSECFilings(sym),
			"source":      "demo",
			"updated_at":  time.Now().UTC().Format(time.RFC3339),
		}, nil
	}
	var (
		news    map[string]any
		filings []sec.Filing
		wg      sync.WaitGroup
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("research news fetch panicked", "symbol", sym, "panic", rec)
			}
		}()
		news = s.researchNewsItemsOnly(ctx, sym, force)
	}()
	go func() {
		defer wg.Done()
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("research sec filings fetch panicked", "symbol", sym, "panic", rec)
			}
		}()
		filings = s.ResearchSECFilings(ctx, sym, force, false)
	}()
	wg.Wait()
	if news == nil {
		news = map[string]any{
			"symbol":     sym,
			"items":      []map[string]any{},
			"source":     "live",
			"updated_at": time.Now().UTC().Format(time.RFC3339),
		}
	}
	if filings == nil {
		filings = []sec.Filing{}
	}
	out := make(map[string]any, len(news)+1)
	for k, v := range news {
		out[k] = v
	}
	out["sec_filings"] = filings
	return out, nil
}

// researchNewsItemsOnly fetches cached symbol news headlines WITHOUT triggering SEC EDGAR filings lookups
// (used by RadarFeed which only consumes news headlines and discards sec_filings).
func (s *Service) researchNewsItemsOnly(ctx context.Context, sym string, force bool) map[string]any {
	return s.cachedResearch(ctx, sym, "news", researchNewsTTL, force, func(callCtx context.Context) (map[string]any, bool) {
		cfg := s.cfgMgr.Snapshot()
		code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
		items := []map[string]any{}
		ok := false
		if s.moomooCli != nil && s.moomooCli.Enabled() {
			if raw, err := s.moomooCli.NewsBySecurity(callCtx, code, 20); err == nil {
				items = normalizeNewsItems(sym, raw["items"])
				ok = true
			}
		}
		return map[string]any{
			"symbol":     sym,
			"items":      items,
			"source":     "live",
			"updated_at": time.Now().UTC().Format(time.RFC3339),
		}, callCtx.Err() == nil && ok
	})
}

// ResearchSECFilings returns recent official SEC EDGAR filings (10-K/10-Q/8-K/Form 4) cached for 6 hours.
func (s *Service) ResearchSECFilings(ctx context.Context, symbol string, force, isDemo bool) []sec.Filing {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return []sec.Filing{}
	}
	if isDemo || s.cfgMgr.IsMock() {
		raw := demo.DemoSECFilings(sym)
		out := make([]sec.Filing, 0, len(raw))
		for _, item := range raw {
			out = append(out, sec.Filing{
				Form:            cleanStr(item["form"]),
				FormLabel:       cleanStr(item["form_label"]),
				FilingDate:      cleanStr(item["filing_date"]),
				ReportDate:      cleanStr(item["report_date"]),
				AccessionNumber: cleanStr(item["accession_number"]),
				Description:     cleanStr(item["description"]),
				URL:             cleanStr(item["url"]),
			})
		}
		return out
	}
	cli := s.secClient()
	if cli == nil {
		return []sec.Filing{}
	}
	cached := s.cachedResearch(ctx, sym, "sec_filings", researchFinTTL, force, func(callCtx context.Context) (map[string]any, bool) {
		fCtx, cancel := context.WithTimeout(callCtx, 6*time.Second)
		defer cancel()
		list, err := cli.RecentFilings(fCtx, sym, 8)
		cacheable := err == nil && fCtx.Err() == nil && callCtx.Err() == nil
		if err != nil || list == nil {
			list = []sec.Filing{}
		}
		return map[string]any{
			"symbol":     sym,
			"filings":    list,
			"source":     "sec-edgar",
			"updated_at": time.Now().UTC().Format(time.RFC3339),
		}, cacheable
	})
	if list, ok := cached["filings"].([]sec.Filing); ok {
		if list == nil {
			return []sec.Filing{}
		}
		return list
	}
	rawBytes, err := json.Marshal(cached["filings"])
	if err != nil {
		return []sec.Filing{}
	}
	var out []sec.Filing
	if json.Unmarshal(rawBytes, &out) != nil || out == nil {
		return []sec.Filing{}
	}
	return out
}

func (s *Service) cachedResearch(ctx context.Context, sym, section string, ttl time.Duration, force bool, build func(context.Context) (map[string]any, bool)) map[string]any {
	const swrMaxAge = 24 * time.Hour
	baseSFKey := sym + ":" + section
	if !force && s.store != nil {
		if raw, upd, expired, ok := s.store.LoadResearchCache(ctx, sym, section); ok {
			var cached map[string]any
			if json.Unmarshal(raw, &cached) == nil {
				if !expired {
					return cached
				}
				// Stale-While-Revalidate: serve recently-expired SQLite cache immediately while refreshing in background.
				// Shares baseSFKey with foreground misses so SWR and foreground never duplicate upstream fetches.
				if !upd.IsZero() && time.Since(upd) < swrMaxAge {
					s.goBackground("research-swr:"+baseSFKey, func(baseCtx context.Context) {
						_, _, _ = s.researchSF.Do(baseSFKey, func() (any, error) {
							bgCtx, cancel := context.WithTimeout(baseCtx, 20*time.Second)
							defer cancel()
							res, cacheable := build(bgCtx)
							if cacheable && bgCtx.Err() == nil {
								_ = s.store.SaveResearchCache(bgCtx, sym, section, res, ttl)
							}
							return res, nil
						})
					})
					return cached
				}
			}
		}
	}
	sfKey := baseSFKey
	if force {
		sfKey = baseSFKey + ":force"
	}
	ch := s.researchSF.DoChan(sfKey, func() (any, error) {
		if !force && s.store != nil {
			if raw, _, expired, ok := s.store.LoadResearchCache(ctx, sym, section); ok && !expired {
				var cached map[string]any
				if json.Unmarshal(raw, &cached) == nil {
					return cached, nil
				}
			}
		}
		callCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 22*time.Second)
		defer cancel()
		res, cacheable := build(callCtx)
		if s.store != nil && cacheable && callCtx.Err() == nil {
			_ = s.store.SaveResearchCache(callCtx, sym, section, res, ttl)
		}
		return res, nil
	})
	select {
	case res := <-ch:
		if m, ok := res.Val.(map[string]any); ok {
			return m
		}
	case <-ctx.Done():
		return map[string]any{"symbol": sym, "source": "canceled"}
	}
	res, _ := build(ctx)
	return res
}

func mergeSchwabFundamentals(dst, sf map[string]any) {
	mapKeys := map[string]string{
		"beta":                "beta",
		"grossMarginTTM":      "gross_margin",
		"operatingMarginTTM":  "operating_margin",
		"netProfitMarginTTM":  "net_margin",
		"returnOnEquity":      "roe",
		"returnOnAssets":      "roa",
		"currentRatio":        "current_ratio",
		"quickRatio":          "quick_ratio",
		"totalDebtToEquity":   "debt_to_equity",
		"epsChangePercentTTM": "eps_growth_ttm",
		"divGrowthRate3Year":  "div_growth_3y",
		"dividendAmount":      "div",
		"dividendYield":       "divy",
		"peRatio":             "pe",
		"marketCap":           "mv",
	}
	for srcKey, dstKey := range mapKeys {
		if v, ok := sf[srcKey]; ok && v != nil {
			d := domain.D(v)
			if !d.IsZero() {
				val := domain.Float64(d, 4)
				// Filter out bogus ETF margin numbers (> 250%) from Schwab fundamental projection
				if (dstKey == "operating_margin" || dstKey == "net_margin" || dstKey == "gross_margin") && (val > 250 || val < -250) {
					continue
				}
				// Schwab /instruments?projection=fundamental returns marketCap in millions of USD
				// while Moomoo total_market_val (mcap) & UI expect raw USD dollars.
				if dstKey == "mv" && val > 0 && val < 1e8 {
					val = val * 1e6
				}
				// Do not overwrite fresher live snapshot values for pe/div/divy/mv when already populated
				if dstKey == "pe" || dstKey == "div" || dstKey == "divy" || dstKey == "mv" {
					if cur, exists := dst[dstKey]; exists && !domain.D(cur).IsZero() {
						continue
					}
					if dstKey == "mv" {
						if curMcap, exists := dst["mcap"]; exists && !domain.D(curMcap).IsZero() {
							continue
						}
					}
				}
				dst[dstKey] = val
			}
		}
	}
}

func normalizeBookSide(primary, secondary any) []map[string]any {
	raw, ok := primary.([]any)
	if !ok {
		raw, _ = secondary.([]any)
	}
	byPrice := map[float64]int{}
	out := make([]map[string]any, 0, len(raw))
	for _, it := range raw {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		p := domain.Float64(domain.D(m["price"]), 4)
		v := domain.Float64(domain.D(m["volume"]), 0)
		o := int(domain.Float64(domain.D(m["order_count"]), 0))
		if p <= 0 || v <= 0 {
			continue
		}
		if idx, exists := byPrice[p]; exists {
			out[idx]["volume"] = out[idx]["volume"].(float64) + v
			out[idx]["orders"] = out[idx]["orders"].(int) + o
			continue
		}
		byPrice[p] = len(out)
		out = append(out, map[string]any{
			"price":  p,
			"volume": v,
			"orders": o,
		})
	}
	return out
}

func normalizeNewsItems(sym string, raw any) []map[string]any {
	list, _ := raw.([]any)
	out := make([]map[string]any, 0, len(list))
	for _, it := range list {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		title := cleanStr(m["title"])
		if title == "" {
			continue
		}
		timeStr := cleanStr(m["publish_time_str"])
		if timeStr == "" {
			timeStr = cleanStr(m["time"])
		}
		if timeStr == "" {
			if ts := int64(domain.Float64(domain.D(m["publish_time"]), 0)); ts > 0 {
				if ts > 1e12 {
					ts /= 1000
				}
				timeStr = time.Unix(ts, 0).UTC().Format("2006-01-02 15:04")
			}
		}
		out = append(out, map[string]any{
			"id":      cleanStr(m["news_id"]),
			"symbol":  sym,
			"title":   title,
			"source":  cleanStr(m["source"]),
			"time":    timeStr,
			"url":     security.SanitizePublicURL(cleanStr(m["url"])),
			"summary": cleanStr(m["summary"]),
		})
	}
	return out
}

func normalizeEstimates(raw map[string]any) map[string]any {
	mapRows := func(key string) []map[string]any {
		rows, _ := raw[key].([]any)
		out := make([]map[string]any, 0, len(rows))
		for _, r := range rows {
			m, ok := r.(map[string]any)
			if !ok {
				continue
			}
			period := cleanStr(m["period_str"])
			if period == "" {
				period = cleanStr(m["period"])
			}
			dateStr := cleanStr(m["report_date"])
			if dateStr == "" {
				if na := int(domain.Float64(domain.D(m["num_analysts"]), 0)); na > 0 {
					dateStr = fmt.Sprintf("%d位分析师", na)
				}
			}
			est := domain.Float64(domain.D(m["consensus_mean"]), 4)
			if est == 0 {
				est = domain.Float64(domain.D(m["eps_estimate"]), 4)
			}
			act := domain.Float64(domain.D(m["actual_value"]), 4)
			if act == 0 {
				act = domain.Float64(domain.D(m["eps_actual"]), 4)
			}
			surprise := domain.Float64(domain.D(m["surprise_percent"]), 2)
			if est != 0 && act != 0 && surprise == 0 {
				surprise = domain.Float64(domain.D((act-est)/absNonZero(est)*100), 2)
			}
			if period == "" && est == 0 && act == 0 {
				continue
			}
			out = append(out, map[string]any{
				"period":   period,
				"date":     dateStr,
				"eps_est":  est,
				"eps_act":  act,
				"surprise": surprise,
			})
		}
		return out
	}
	return map[string]any{
		"historical": mapRows("historical_estimates"),
		"future":     mapRows("future_estimates"),
	}
}

func normalizeRevenueBreakdown(raw map[string]any) []map[string]any {
	rows, _ := raw["breakdown_list"].([]any)
	out := make([]map[string]any, 0, 8)
	// Moomoo returns grouped breakdown_list: type=8 (Business Segment), type=4 (Region).
	// Sort so type=8 (Business Segment) comes before type=4 (Region).
	sort.SliceStable(rows, func(i, j int) bool {
		mi, _ := rows[i].(map[string]any)
		mj, _ := rows[j].(map[string]any)
		ti := int(domain.Float64(domain.D(mi["type"]), 0))
		tj := int(domain.Float64(domain.D(mj["type"]), 0))
		return ti > tj
	})
	for _, r := range rows {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		bType := int(domain.Float64(domain.D(m["type"]), 0))
		catPrefix := ""
		if bType == 4 && len(rows) > 1 {
			catPrefix = "[地区] "
		} else if bType == 8 && len(rows) > 1 {
			catPrefix = "[业务] "
		}
		if itemList, ok := m["item_list"].([]any); ok && len(itemList) > 0 {
			for _, it := range itemList {
				im, ok := it.(map[string]any)
				if !ok {
					continue
				}
				name := cleanStr(im["name"])
				if name == "" {
					name = cleanStr(im["item_name"])
				}
				if name == "" {
					continue
				}
				out = append(out, map[string]any{
					"name":   catPrefix + name,
					"value":  domain.Float64(domain.D(im["ratio"]), 2),
					"amount": domain.Float64(domain.D(im["main_oper_income"]), 2),
					"yoy":    domain.Float64(domain.D(im["yoy"]), 2),
				})
			}
			continue
		}
		name := cleanStr(m["item_name"])
		if name == "" {
			name = cleanStr(m["name"])
		}
		if name == "" {
			continue
		}
		out = append(out, map[string]any{
			"name":   name,
			"value":  domain.Float64(domain.D(m["ratio"]), 2),
			"amount": domain.Float64(domain.D(m["main_oper_income"]), 2),
			"yoy":    domain.Float64(domain.D(m["yoy"]), 2),
		})
	}
	return out
}

func normalizeStatements(raw map[string]any) []map[string]any {
	// Moomoo /financials/statements returns report_list with nested item_list
	if repList, ok := raw["report_list"].([]any); ok && len(repList) > 0 {
		out := make([]map[string]any, 0, len(repList))
		for _, r := range repList {
			m, ok := r.(map[string]any)
			if !ok {
				continue
			}
			period := cleanStr(m["period_text"])
			if period == "" {
				period = cleanStr(m["report_date"])
			}
			items, _ := m["item_list"].([]any)
			var rev, revYoY, grossProfit, opProfit, netInc, netYoY, fcfVal float64
			var hasFCF bool
			for _, it := range items {
				im, ok := it.(map[string]any)
				if !ok {
					continue
				}
				fid := int(domain.Float64(domain.D(im["field_id"]), 0))
				dName := strings.ToLower(cleanStr(im["display_name"]))
				val := domain.Float64(domain.D(im["data"]), 2)
				yoy := domain.Float64(domain.D(im["yoy"]), 2)
				switch {
				case fid == 1 || (rev == 0 && (fid == 2 || strings.Contains(dName, "total revenue"))):
					rev = val
					revYoY = yoy
				case fid == 4 || strings.Contains(dName, "gross profit"):
					grossProfit = val
				case fid == 17 || strings.Contains(dName, "operating profit"):
					opProfit = val
				case fid == 37 || (netInc == 0 && (fid == 43 || strings.Contains(dName, "net profit") || strings.Contains(dName, "net income"))):
					netInc = val
					netYoY = yoy
				case strings.Contains(dName, "free cash flow"):
					fcfVal = val
					hasFCF = true
				}
			}
			if rev == 0 && netInc == 0 {
				continue
			}
			gm := 0.0
			if rev > 0 && grossProfit != 0 {
				gm = math.Round((grossProfit/rev)*10000) / 100
			}
			var fcfAny any
			if hasFCF {
				fcfAny = fcfVal
			}
			out = append(out, map[string]any{
				"period":           period,
				"revenue":          rev,
				"revenue_yoy":      revYoY,
				"gross_margin":     gm,
				"operating_profit": opProfit,
				"net_income":       netInc,
				"net_income_yoy":   netYoY,
				"fcf":              fcfAny,
			})
		}
		return out
	}

	rows, _ := raw["statements"].([]any)
	if len(rows) == 0 {
		rows, _ = raw["items"].([]any)
	}
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		out = append(out, map[string]any{
			"period":           cleanStr(m["report_date"]),
			"revenue":          domain.Float64(domain.D(m["total_revenue"]), 2),
			"gross_margin":     domain.Float64(domain.D(m["gross_margin"]), 2),
			"operating_profit": domain.Float64(domain.D(m["operating_profit"]), 2),
			"net_income":       domain.Float64(domain.D(m["net_income"]), 2),
			"fcf":              domain.Float64(domain.D(m["free_cash_flow"]), 2),
		})
	}
	return out
}

func normalizeHistoryFlow(raw map[string]any) []map[string]any {
	rows, _ := raw["flow_list"].([]any)
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		d := cleanStr(m["date"])
		if d == "" {
			d = cleanStr(m["time_str"])
		}
		if d == "" {
			if ts := int64(domain.Float64(domain.D(m["capital_flow_item_time"]), 0)); ts > 0 {
				if ts > 1e12 {
					ts /= 1000
				}
				d = time.Unix(ts, 0).UTC().Format("2006-01-02")
			}
		}
		mainNet := domain.D(m["main_in_flow"])
		if mainNet.IsZero() {
			mainNet = domain.D(m["main_inflow"])
		}
		if mainNet.IsZero() {
			mainNet = domain.D(m["super_in_flow"]).Add(domain.D(m["big_in_flow"]))
		}
		if mainNet.IsZero() {
			mainNet = domain.D(m["capital_in_super"]).Add(domain.D(m["capital_in_big"])).
				Sub(domain.D(m["capital_out_super"])).Sub(domain.D(m["capital_out_big"]))
		}

		totalNet := domain.D(m["in_flow"])
		if totalNet.IsZero() {
			totalNet = mainNet.Add(domain.D(m["mid_in_flow"])).Add(domain.D(m["sml_in_flow"]))
		}
		if totalNet.IsZero() {
			totalNet = mainNet.Add(domain.D(m["capital_in_mid"])).Add(domain.D(m["capital_in_small"])).
				Sub(domain.D(m["capital_out_mid"])).Sub(domain.D(m["capital_out_small"]))
		}
		if d == "" && mainNet.IsZero() && totalNet.IsZero() {
			continue
		}
		out = append(out, map[string]any{
			"date":     d,
			"main_net": domain.Float64(domain.Q2(mainNet), 2),
			"net":      domain.Float64(domain.Q2(totalNet), 2),
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return fmt.Sprint(out[i]["date"]) < fmt.Sprint(out[j]["date"])
	})
	if len(out) > 30 {
		out = out[len(out)-30:]
	}
	return out
}

func normalizeInstitutions(rawIh, rawOv, rawCh map[string]any) []map[string]any {
	out := make([]map[string]any, 0, 12)
	seen := map[string]bool{}

	// 1. Check holding-changes list (contains full name, share_num, share_ratio, share_change_num)
	if chList, ok := rawCh["changes"].([]any); ok && len(chList) > 0 {
		// Also merge top main_holder from overview first so BlackRock / Vanguard appear at the top
		changeByName := map[string]map[string]any{}
		for _, item := range chList {
			if m, ok := item.(map[string]any); ok {
				n := cleanStr(m["name"])
				if n != "" {
					changeByName[strings.ToLower(n)] = m
				}
			}
		}
		if mhList, ok := rawOv["main_holder"].([]any); ok {
			for _, item := range mhList {
				m, ok := item.(map[string]any)
				if !ok {
					continue
				}
				name := cleanStr(m["name"])
				if name == "" || strings.EqualFold(name, "Other") || seen[name] {
					continue
				}
				pct := domain.Float64(domain.D(m["holder_pct"]), 2)
				var shares, chgShares float64
				if cm, ok := changeByName[strings.ToLower(name)]; ok {
					shares = domain.Float64(domain.D(cm["share_num"]), 0)
					chgShares = domain.Float64(domain.D(cm["share_change_num"]), 0)
				}
				seen[name] = true
				out = append(out, map[string]any{
					"name":          name,
					"shares":        shares,
					"pct":           pct,
					"change_shares": chgShares,
				})
			}
		}
		for _, item := range chList {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			name := cleanStr(m["name"])
			if name == "" || seen[name] {
				continue
			}
			seen[name] = true
			out = append(out, map[string]any{
				"name":          name,
				"shares":        domain.Float64(domain.D(m["share_num"]), 0),
				"pct":           domain.Float64(domain.D(m["share_ratio"]), 2),
				"change_shares": domain.Float64(domain.D(m["share_change_num"]), 0),
			})
			if len(out) >= 10 {
				break
			}
		}
		if len(out) > 0 {
			return out
		}
	}

	// 2. Fallback to overview.main_holder
	if mhList, ok := rawOv["main_holder"].([]any); ok && len(mhList) > 0 {
		for _, item := range mhList {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			name := cleanStr(m["name"])
			if name == "" || strings.EqualFold(name, "Other") {
				continue
			}
			out = append(out, map[string]any{
				"name":          name,
				"shares":        domain.Float64(domain.D(m["shares"]), 0),
				"pct":           domain.Float64(domain.D(m["holder_pct"]), 2),
				"change_shares": 0.0,
			})
		}
		if len(out) > 0 {
			return out
		}
	}

	// 3. Legacy fallback
	rows, _ := rawIh["holders"].([]any)
	for _, r := range rows {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		name := cleanStr(m["holder_name"])
		if name == "" {
			continue
		}
		out = append(out, map[string]any{
			"name":          name,
			"shares":        domain.Float64(domain.D(m["shares"]), 0),
			"pct":           domain.Float64(domain.D(m["ratio"]), 2),
			"change_shares": domain.Float64(domain.D(m["change"]), 0),
		})
	}
	return out
}

func normalizeShareholdersOverview(rawOv, rawIh map[string]any) map[string]any {
	out := map[string]any{}
	var instPct, insPct float64
	var instCnt int

	// Moomoo /shareholders/institutional holders[0] has total institutional ownership stats!
	if holders, ok := rawIh["holders"].([]any); ok && len(holders) > 0 {
		if h0, ok := holders[0].(map[string]any); ok {
			instPct = domain.Float64(domain.D(h0["holder_pct"]), 2)
			instCnt = int(domain.Float64(domain.D(h0["institution_quantity"]), 0))
		}
	}
	if htList, ok := rawOv["holder_type"].([]any); ok {
		for _, it := range htList {
			m, ok := it.(map[string]any)
			if !ok {
				continue
			}
			n := strings.ToLower(cleanStr(m["name"]))
			pct := domain.Float64(domain.D(m["holder_pct"]), 2)
			if strings.Contains(n, "insider") || strings.Contains(n, "individual") {
				insPct = pct
			}
		}
	}
	if instPct > 0 {
		out["institution_pct"] = instPct
	}
	if instCnt > 0 {
		out["institution_count"] = instCnt
	}
	if insPct > 0 {
		out["insider_pct"] = insPct
	}
	return out
}

func normalizeHoldingChanges(rawCh, rawIh map[string]any) map[string]any {
	out := map[string]any{}
	var netShares float64
	if holders, ok := rawIh["holders"].([]any); ok && len(holders) > 0 {
		if h0, ok := holders[0].(map[string]any); ok {
			netShares = domain.Float64(domain.D(h0["holder_quantity_change"]), 0)
		}
	}
	var inc, dec int
	if chList, ok := rawCh["changes"].([]any); ok {
		for _, it := range chList {
			m, ok := it.(map[string]any)
			if !ok {
				continue
			}
			sc := domain.Float64(domain.D(m["share_change_num"]), 0)
			if sc > 0 {
				inc++
			} else if sc < 0 {
				dec++
			}
		}
	}
	if inc > 0 || dec > 0 {
		out["increased_count"] = inc
		out["decreased_count"] = dec
	}
	if netShares != 0 {
		out["net_change_shares"] = netShares
	}
	return out
}

func normalizeInsiders(raw map[string]any) []map[string]any {
	rows, _ := raw["trades"].([]any)
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		name := cleanStr(m["name"])
		if name == "" {
			name = cleanStr(m["insider_name"])
		}
		rawShares := domain.Float64(domain.D(m["trade_shares"]), 0)
		if rawShares == 0 {
			rawShares = domain.Float64(domain.D(m["shares"]), 0)
		}
		price := domain.Float64(domain.D(m["max_price"]), 2)
		if price == 0 {
			price = domain.Float64(domain.D(m["min_price"]), 2)
		}
		if price == 0 {
			price = domain.Float64(domain.D(m["price"]), 2)
		}
		dateStr := cleanStr(m["max_trade_date_str"])
		if dateStr == "" {
			dateStr = cleanStr(m["min_trade_date_str"])
		}
		if dateStr == "" {
			dateStr = cleanStr(m["transaction_date"])
		}
		txType := cleanStr(m["transaction_type"])
		action := "SELL"
		if rawShares > 0 && !strings.Contains(strings.ToLower(txType), "sell") && !strings.Contains(strings.ToLower(txType), "disposition") {
			action = "BUY"
		} else if strings.Contains(strings.ToLower(txType), "buy") || strings.Contains(strings.ToLower(txType), "acquisition") {
			action = "BUY"
		}
		title := cleanStr(m["title"])
		if txType != "" && !strings.EqualFold(txType, action) {
			if title != "" {
				title = title + " · " + txType
			} else {
				title = txType
			}
		}
		out = append(out, map[string]any{
			"name":   name,
			"action": action,
			"shares": math.Abs(rawShares),
			"price":  price,
			"date":   dateStr,
			"note":   title,
		})
	}
	return out
}

func normalizeKlineShape(sh map[string]any) map[string]any {
	name := cleanStr(sh["shape_name"])
	dir := cleanStr(sh["direction"])
	forecast := cleanStr(sh["forecast"])
	if name == "" || strings.EqualFold(name, "NONE") || name == "0" {
		name = "当前周期均线走平，暂无显著反转形态"
		dir = ""
		forecast = ""
	}
	return map[string]any{
		"shape_name": name,
		"direction":  dir,
		"forecast":   forecast,
	}
}

func normalizeIndustrialChains(rows []any) []map[string]any {
	out := make([]map[string]any, 0, 8)
	for _, r := range rows {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		name := cleanStr(m["name"])
		if name == "" {
			continue
		}
		detail := cleanStr(m["detail"])
		stocksNum := int(domain.Float64(domain.D(m["stocks_num"]), 0))
		mcap := domain.Float64(domain.D(m["market_cap"]), 0)
		role := cleanStr(m["role"])
		if role == "" {
			var parts []string
			if stocksNum > 0 {
				parts = append(parts, fmt.Sprintf("涵盖 %d 只美股", stocksNum))
			}
			if detail != "" {
				parts = append(parts, detail)
			}
			role = strings.Join(parts, " · ")
		}
		item := map[string]any{
			"name":       name,
			"role":       role,
			"stocks_num": stocksNum,
			"market_cap": mcap,
		}
		if v, ok := m["change_pct"]; ok && v != nil {
			item["change_pct"] = domain.Float64(domain.D(v), 2)
		}
		out = append(out, item)
		if len(out) >= 6 {
			break
		}
	}
	return out
}

func absNonZero(v float64) float64 {
	if v == 0 {
		return 1
	}
	if v < 0 {
		return -v
	}
	return v
}

func demoSPXMovers(posBySym map[string]domain.AggregatedPosition, tzName string) map[string]any {
	loc, err := time.LoadLocation(tzName)
	if err != nil || strings.TrimSpace(tzName) == "" {
		loc = time.UTC
	}
	type item struct {
		sym, desc string
		pct, last float64
		vol       int64
	}
	// Seed with non-held SPX benchmark names, then merge held portfolio symbols using their single-source-of-truth prices!
	candidates := []item{
		{"PLTR", "PALANTIR TECH", 3.91, 64.80, 41200000},
		{"LLY", "ELI LILLY & CO", 2.45, 824.10, 4120000},
		{"JPM", "JPMORGAN CHASE", 1.62, 242.50, 9800000},
		{"COST", "COSTCO WHOLESALE", 1.15, 926.40, 2150000},
		{"TSLA", "TESLA INC", -3.14, 318.60, 64100000},
		{"PEP", "PEPSICO INC", -1.42, 162.30, 5210000},
		{"CVX", "CHEVRON CORP", -1.18, 154.90, 7450000},
	}
	seen := map[string]bool{}
	for _, c := range candidates {
		seen[c.sym] = true
	}
	for sym, p := range posBySym {
		if seen[sym] || p.AssetType == "ETF" || p.LastPrice == nil || p.DayChangePct == nil {
			continue
		}
		seen[sym] = true
		candidates = append(candidates, item{
			sym:  sym,
			desc: p.Description,
			pct:  *p.DayChangePct,
			last: *p.LastPrice,
			vol:  28500000,
		})
	}

	gainers := make([]map[string]any, 0, 5)
	losers := make([]map[string]any, 0, 5)
	var upList, dnList []item
	for _, c := range candidates {
		if c.pct >= 0 {
			upList = append(upList, c)
		} else {
			dnList = append(dnList, c)
		}
	}
	sort.Slice(upList, func(i, j int) bool { return upList[i].pct > upList[j].pct })
	sort.Slice(dnList, func(i, j int) bool { return dnList[i].pct < dnList[j].pct })
	for i := 0; i < len(upList) && i < 4; i++ {
		c := upList[i]
		gainers = append(gainers, map[string]any{
			"symbol": c.sym, "description": c.desc, "pct": c.pct, "last": c.last, "volume": c.vol,
		})
	}
	for i := 0; i < len(dnList) && i < 4; i++ {
		c := dnList[i]
		losers = append(losers, map[string]any{
			"symbol": c.sym, "description": c.desc, "pct": c.pct, "last": c.last, "volume": c.vol,
		})
	}
	return map[string]any{
		"gainers": gainers,
		"losers":  losers,
		"note":    fmt.Sprintf("演示示例广度快照（%s）", time.Now().In(loc).Format("15:04")),
	}
}
