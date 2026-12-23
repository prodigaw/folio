package insights

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"folio/internal/domain"
	"folio/internal/netx"
)

const (
	searchCacheTTL = 15 * time.Minute
	searchCacheMax = 256
)

type searchCacheEntry struct {
	at    time.Time
	items []domain.SearchResult
}

var eastmoneyHTTP = &http.Client{
	Timeout: 2500 * time.Millisecond,
	Transport: netx.NewTransport(&tls.Config{
		MinVersion: tls.VersionTLS12,
	}, nil),
	CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

// SearchSymbols provides fast, bilingual (Chinese + English + Pinyin) and typo-tolerant fuzzy search
// strictly scoped to US Equities & ETFs, combining Portfolio holdings, local SQLite instruments,
// curated offline bilingual catalog, Moomoo OpenAPI search-quote, and Eastmoney US suggest fallback.
func (s *Service) SearchSymbols(ctx context.Context, query string, pf domain.PortfolioSummary, limit int, isDemo bool) []domain.SearchResult {
	if limit <= 0 {
		limit = 12
	}
	if limit > 25 {
		limit = 25
	}
	q := strings.TrimSpace(query)
	if runes := []rune(q); len(runes) > 64 {
		q = string(runes[:64])
	}

	bySym := map[string]*domain.SearchResult{}
	heldMap := map[string]domain.AggregatedPosition{}
	for _, p := range pf.Positions {
		sym := strings.ToUpper(strings.TrimSpace(p.Symbol))
		if sym != "" {
			heldMap[sym] = p
		}
	}

	upsert := func(item domain.SearchResult) {
		sym, err := domain.ValidateSymbol(item.Symbol)
		if err != nil {
			return
		}
		item.Symbol = sym
		if item.AssetType == "" {
			item.AssetType = "EQUITY"
		}
		if cat, ok := domain.LookupCatalogEntry(sym); ok {
			if item.CNName == "" {
				item.CNName = cat.CNName
			}
			if item.Name == "" {
				item.Name = cat.Name
			}
			if item.Exchange == "" {
				item.Exchange = cat.Exchange
			}
			if cat.AssetType == "ETF" {
				item.AssetType = "ETF"
			}
		}
		if pos, ok := heldMap[sym]; ok {
			item.InPortfolio = true
			if item.CNName == "" && pos.CNName != "" {
				item.CNName = pos.CNName
			}
			if item.Name == "" && pos.Description != "" {
				item.Name = pos.Description
			}
			if pos.LastPrice != nil {
				v := *pos.LastPrice
				item.LastPrice = &v
			}
			if pos.DayChangePct != nil {
				v := *pos.DayChangePct
				item.DayChangePct = &v
			}
			if pos.AssetType == "ETF" {
				item.AssetType = "ETF"
			}
		}

		cur, exists := bySym[sym]
		if !exists {
			cp := item
			bySym[sym] = &cp
			return
		}
		if item.Score > cur.Score {
			cur.Score = item.Score
			if item.Source != "" && cur.Source != "portfolio" {
				cur.Source = item.Source
			}
		}
		if cur.CNName == "" && item.CNName != "" {
			cur.CNName = item.CNName
		}
		if cur.Name == "" && item.Name != "" {
			cur.Name = item.Name
		}
		if cur.Exchange == "" && item.Exchange != "" {
			cur.Exchange = item.Exchange
		}
		if item.AssetType == "ETF" {
			cur.AssetType = "ETF"
		}
		if item.InPortfolio {
			cur.InPortfolio = true
		}
		if cur.LastPrice == nil && item.LastPrice != nil {
			cur.LastPrice = item.LastPrice
		}
		if cur.DayChangePct == nil && item.DayChangePct != nil {
			cur.DayChangePct = item.DayChangePct
		}
	}

	// Empty query -> surface top portfolio holdings + popular US stocks/ETFs
	if q == "" {
		for i, p := range pf.Positions {
			if i >= 6 {
				break
			}
			upsert(domain.SearchResult{
				Symbol:      p.Symbol,
				Name:        p.Description,
				CNName:      p.CNName,
				AssetType:   p.AssetType,
				Source:      "portfolio",
				InPortfolio: true,
				Score:       900 - i*10,
			})
		}
		for i, sym := range []string{"NVDA", "AAPL", "MSFT", "TSLA", "VOO", "QQQ", "IQ", "BABA", "PDD", "SCHD"} {
			if cat, ok := domain.LookupCatalogEntry(sym); ok {
				upsert(domain.SearchResult{
					Symbol:    cat.Symbol,
					Name:      cat.Name,
					CNName:    cat.CNName,
					AssetType: cat.AssetType,
					Exchange:  cat.Exchange,
					Source:    "catalog",
					Score:     700 - i*10,
				})
			}
		}
		return finalizeSearchResults(bySym, limit)
	}

	// 1. Search held positions (highest relevance with portfolio boost)
	for _, p := range pf.Positions {
		var aliases []string
		if cat, ok := domain.LookupCatalogEntry(p.Symbol); ok {
			aliases = cat.Aliases
		}
		if p.Fund != nil {
			if sec, ok := p.Fund["sector"].(string); ok && sec != "" {
				aliases = append(aliases, sec)
			}
		}
		sc := domain.ScoreSymbolMatch(q, p.Symbol, p.CNName, p.Description, aliases)
		if sc > 0 {
			upsert(domain.SearchResult{
				Symbol:      p.Symbol,
				Name:        p.Description,
				CNName:      p.CNName,
				AssetType:   p.AssetType,
				Source:      "portfolio",
				InPortfolio: true,
				Score:       sc + 35,
			})
		}
	}

	// 2. Search local SQLite quotes & instruments cache via targeted LIKE lookup (avoids full-table scan per keystroke!)
	// Only attach LastPrice / DayChangePct if the cached quote is fresh so sold/stale symbols never display outdated prices.
	if !isDemo && s.store != nil {
		_, dbTTL := s.quoteTTLs()
		if quotesMap, err := s.store.SearchQuotesLite(ctx, q, 60); err == nil {
			for sym, qt := range quotesMap {
				var aliases []string
				if cat, ok := domain.LookupCatalogEntry(sym); ok {
					aliases = cat.Aliases
				}
				sc := domain.ScoreSymbolMatch(q, sym, qt.CNName, qt.Name, aliases)
				if sc > 0 {
					var lp, pct *float64
					if s.isQuoteFresh(qt, dbTTL) {
						v := domain.Float64(*qt.LastPrice, 4)
						lp = &v
						if qt.PrevClose != nil && qt.PrevClose.GreaterThan(domain.Zero) {
							p := domain.Float64(qt.LastPrice.Sub(*qt.PrevClose).Div(*qt.PrevClose).Mul(domain.Hundred), 2)
							pct = &p
						}
					}
					upsert(domain.SearchResult{
						Symbol:       sym,
						Name:         qt.Name,
						CNName:       qt.CNName,
						AssetType:    "EQUITY",
						Source:       "local",
						LastPrice:    lp,
						DayChangePct: pct,
						Score:        sc + 10,
					})
				}
			}
		}
	}

	// 3. Search curated built-in bilingual US catalog (instant, offline-safe, Pinyin + Chinese + typos)
	for _, cat := range domain.USCatalog() {
		sc := domain.ScoreSymbolMatch(q, cat.Symbol, cat.CNName, cat.Name, cat.Aliases)
		if sc > 0 {
			upsert(domain.SearchResult{
				Symbol:    cat.Symbol,
				Name:      cat.Name,
				CNName:    cat.CNName,
				AssetType: cat.AssetType,
				Exchange:  cat.Exchange,
				Source:    "catalog",
				Score:     sc,
			})
		}
	}

	// 4. Remote live bilingual search (Moomoo OpenAPI -> Eastmoney US Suggest)
	// Strictly disabled in Visitor Demo mode so unauthenticated visitors never burn owner API quotas
	// or trigger outbound requests for arbitrary query strings.
	qRunes := []rune(q)
	shouldQueryRemote := !isDemo && !s.cfgMgr.IsMock() && (domain.ContainsCJK(q) || len(qRunes) >= 2)
	if shouldQueryRemote {
		remoteHits := s.fetchRemoteUSMatches(ctx, q)
		for idx, hit := range remoteHits {
			var aliases []string
			if cat, ok := domain.LookupCatalogEntry(hit.Symbol); ok {
				aliases = cat.Aliases
			}
			sc := domain.ScoreSymbolMatch(q, hit.Symbol, hit.CNName, hit.Name, aliases)
			remoteRank := 740 - idx*12
			if remoteRank < 520 {
				remoteRank = 520
			}
			if sc == 0 {
				sc = remoteRank
			} else if remoteRank > sc {
				// Preserve remote relevance order while keeping locally matched hits above unmatched ones at the same rank
				sc = remoteRank + 30
			}
			hit.Score = sc
			upsert(hit)
		}
	}

	// Re-apply subtle portfolio boost if a remote/catalog item turned out to be held
	for _, item := range bySym {
		if item.InPortfolio && item.Score < 1000 {
			item.Score += 25
		}
	}

	out := finalizeSearchResults(bySym, limit)

	// Hydrate any unpriced catalog/portfolio/remote matches from fresh local SQLite quotes via indexed IN (...) lookup
	// before making outbound live quote calls.
	if !isDemo && s.store != nil && len(out) > 0 {
		_, dbTTL := s.quoteTTLs()
		var missingLocal []string
		for i := range out {
			if out[i].LastPrice == nil {
				missingLocal = append(missingLocal, out[i].Symbol)
			}
		}
		if len(missingLocal) > 0 {
			if localMap, err := s.store.GetQuotesBySymbols(ctx, missingLocal, false); err == nil {
				for i := range out {
					if out[i].LastPrice != nil {
						continue
					}
					if qt, ok := localMap[out[i].Symbol]; ok && s.isQuoteFresh(qt, dbTTL) {
						v := domain.Float64(*qt.LastPrice, 4)
						out[i].LastPrice = &v
						if qt.PrevClose != nil && qt.PrevClose.GreaterThan(domain.Zero) {
							p := domain.Float64(qt.LastPrice.Sub(*qt.PrevClose).Div(*qt.PrevClose).Mul(domain.Hundred), 2)
							out[i].DayChangePct = &p
						}
						if out[i].CNName == "" && qt.CNName != "" {
							out[i].CNName = qt.CNName
						}
						if out[i].Name == "" && qt.Name != "" {
							out[i].Name = qt.Name
						}
					}
				}
			}
		}
	}

	// Enrich top unpriced non-held search hits with live quotes (bounded 1.2s timeout, cached in liveQuoteCache)
	// so searching MU/SNDK/etc. immediately shows accurate prices in the dropdown and warms the research view.
	if !isDemo && !s.cfgMgr.IsMock() && len(out) > 0 {
		var needQuotes []string
		for i := range out {
			if out[i].LastPrice == nil && len(needQuotes) < 6 {
				needQuotes = append(needQuotes, out[i].Symbol)
			}
		}
		if len(needQuotes) > 0 {
			qctx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
			liveMap := s.fetchLiveQuotesBatch(qctx, needQuotes, false)
			cancel()
			for i := range out {
				if qItem, ok := liveMap[out[i].Symbol]; ok && qItem.LastPrice != nil && qItem.LastPrice.GreaterThan(domain.Zero) {
					v := domain.Float64(*qItem.LastPrice, 4)
					out[i].LastPrice = &v
					if qItem.PrevClose != nil && qItem.PrevClose.GreaterThan(domain.Zero) {
						p := domain.Float64(qItem.LastPrice.Sub(*qItem.PrevClose).Div(*qItem.PrevClose).Mul(domain.Hundred), 2)
						out[i].DayChangePct = &p
					}
					if out[i].CNName == "" && qItem.CNName != "" {
						out[i].CNName = qItem.CNName
					}
					if out[i].Name == "" && qItem.Name != "" {
						out[i].Name = qItem.Name
					}
				}
			}
		}
	}
	return out
}

func finalizeSearchResults(bySym map[string]*domain.SearchResult, limit int) []domain.SearchResult {
	out := make([]domain.SearchResult, 0, len(bySym))
	for _, item := range bySym {
		out = append(out, *item)
	}
	domain.SortSearchResults(out)
	if len(out) > limit {
		out = out[:limit]
	}
	return out
}

func (s *Service) fetchRemoteUSMatches(ctx context.Context, query string) []domain.SearchResult {
	key := strings.ToLower(strings.TrimSpace(query))
	if key == "" {
		return nil
	}

	s.mu.RLock()
	if ent, ok := s.searchCache[key]; ok && time.Since(ent.at) < searchCacheTTL {
		cp := append([]domain.SearchResult(nil), ent.items...)
		s.mu.RUnlock()
		return cp
	}
	s.mu.RUnlock()

	ch := s.searchSF.DoChan(key, func() (any, error) {
		rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2500*time.Millisecond)
		defer cancel()

		var results []domain.SearchResult
		seen := map[string]bool{}
		add := func(it domain.SearchResult) {
			sym, err := domain.ValidateSymbol(it.Symbol)
			if err != nil || seen[sym] {
				return
			}
			seen[sym] = true
			it.Symbol = sym
			results = append(results, it)
		}

		anySucceeded := false

		// Primary: Moomoo official first-party bilingual search-quote (strictly US Stocks & ETFs)
		if s.moomooCli != nil && s.moomooCli.Enabled() {
			if hits, err := s.moomooCli.SearchQuote(rctx, query, 25); err == nil {
				anySucceeded = true
				for _, h := range hits {
					add(domain.SearchResult{
						Symbol:    h.Symbol,
						Name:      h.Name,
						CNName:    h.CNName,
						AssetType: h.AssetType,
						Exchange:  "US",
						Source:    "moomoo",
					})
				}
			}
		}

		// Secondary / Fallback: Eastmoney US-only Chinese/Pinyin suggest (MktNum 105=NASDAQ, 106=NYSE, 107=US ETF/AMEX)
		if len(results) < 6 {
			if emHits, ok := fetchEastmoneyUSSuggest(rctx, query, 20); ok {
				anySucceeded = true
				for _, h := range emHits {
					add(h)
				}
			}
		}

		if rctx.Err() == nil && anySucceeded {
			s.mu.Lock()
			if s.searchCache == nil {
				s.searchCache = map[string]searchCacheEntry{}
			}
			if _, exists := s.searchCache[key]; !exists && len(s.searchCache) >= searchCacheMax {
				now := time.Now()
				for k, v := range s.searchCache {
					if now.Sub(v.at) > searchCacheTTL {
						delete(s.searchCache, k)
					}
				}
				if len(s.searchCache) >= searchCacheMax {
					type kv struct {
						k  string
						at time.Time
					}
					all := make([]kv, 0, len(s.searchCache))
					for k, v := range s.searchCache {
						all = append(all, kv{k: k, at: v.at})
					}
					sort.Slice(all, func(i, j int) bool { return all[i].at.Before(all[j].at) })
					drop := max(1, len(all)/4)
					for i := 0; i < drop; i++ {
						delete(s.searchCache, all[i].k)
					}
				}
			}
			s.searchCache[key] = searchCacheEntry{at: time.Now(), items: results}
			s.mu.Unlock()
		}
		return results, nil
	})
	select {
	case res := <-ch:
		if items, ok := res.Val.([]domain.SearchResult); ok {
			return append([]domain.SearchResult(nil), items...)
		}
		return nil
	case <-ctx.Done():
		return nil
	}
}

func fetchEastmoneyUSSuggest(ctx context.Context, query string, count int) ([]domain.SearchResult, bool) {
	u := "https://searchapi.eastmoney.com/api/suggest/get?" + url.Values{
		"input": {query},
		"type":  {"14"},
		"token": {"D43BF722C8E33BDC906FB84D85E326E8"},
		"count": {"20"},
	}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36")
	req.Header.Set("Referer", "https://www.eastmoney.com/")
	req.Header.Set("Accept", "application/json")

	resp, err := eastmoneyHTTP.Do(req)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil, false
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	if err != nil {
		return nil, false
	}
	var payload struct {
		QuotationCodeTable struct {
			Data []struct {
				Code             string `json:"Code"`
				Name             string `json:"Name"`
				MktNum           string `json:"MktNum"`
				SecurityTypeName string `json:"SecurityTypeName"`
			} `json:"Data"`
		} `json:"QuotationCodeTable"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, false
	}

	out := make([]domain.SearchResult, 0, len(payload.QuotationCodeTable.Data))
	for _, d := range payload.QuotationCodeTable.Data {
		var exch string
		switch strings.TrimSpace(d.MktNum) {
		case "105":
			exch = "NASDAQ"
		case "106":
			exch = "NYSE"
		case "107":
			exch = "US"
		default:
			// Strictly US markets only!
			continue
		}
		secTypeName := strings.ToUpper(strings.TrimSpace(d.SecurityTypeName))
		if strings.Contains(secTypeName, "期权") || strings.Contains(secTypeName, "OPTION") ||
			strings.Contains(secTypeName, "期货") || strings.Contains(secTypeName, "指数") {
			continue
		}
		sym := strings.ToUpper(strings.TrimSpace(d.Code))
		sym = strings.ReplaceAll(sym, "_", ".")
		if _, err := domain.ValidateSymbol(sym); err != nil {
			continue
		}
		assetType := "EQUITY"
		if strings.Contains(secTypeName, "ETF") || strings.Contains(secTypeName, "基金") || domain.IsETFDescription(d.Name) {
			assetType = "ETF"
		}
		name := strings.TrimSpace(d.Name)
		cnName, enName := "", ""
		if domain.ContainsCJK(name) {
			cnName = name
		} else {
			enName = name
		}
		out = append(out, domain.SearchResult{
			Symbol:    sym,
			Name:      enName,
			CNName:    cnName,
			AssetType: assetType,
			Exchange:  exch,
			Source:    "eastmoney",
		})
		if len(out) >= count {
			break
		}
	}
	return out, true
}
