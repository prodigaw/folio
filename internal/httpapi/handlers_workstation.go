package httpapi

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"folio/internal/app/demo"
	"folio/internal/app/quotes"
	"folio/internal/app/stream"
	"folio/internal/domain"
)

// --- Live SSE & Benchmarks ---

func (s *Server) handleStream(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	ip := s.authSvc.ClientIP(r)
	if !s.acquireSSEIP(ip, id.IsDemo) {
		WriteError(w, http.StatusTooManyRequests, "sse_limit_exceeded", "同一客户端实时流连接数已达上限")
		return
	}
	defer s.releaseSSEIP(ip, id.IsDemo)

	flusher, ok := w.(http.Flusher)
	if !ok {
		WriteError(w, http.StatusInternalServerError, "stream_unsupported", "当前连接不支持服务器推送流")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	// Clear read/write deadlines on SSE stream if supported by Go 1.20+ ResponseController
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Time{})
	_ = rc.SetWriteDeadline(time.Now().Add(10 * time.Second))

	if _, err := fmt.Fprintf(w, ": connected\n\n"); err != nil {
		return
	}
	if id.IsDemo {
		// Demo mode strictly uses synthetic pulse and NEVER triggers owner upstream quotes.GetPulse
		_ = rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if _, err := w.Write(stream.EncodeSSE(stream.Event{Type: "pulse", TS: time.Now().Unix(), Data: quotes.GenerateMockPulse()})); err != nil {
			return
		}
	} else if s.quoteSvc != nil {
		pulse := s.quoteSvc.GetPulse(r.Context())
		_ = rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if _, err := w.Write(stream.EncodeSSE(stream.Event{Type: "pulse", TS: time.Now().Unix(), Data: pulse})); err != nil {
			return
		}
	}
	flusher.Flush()

	if s.hub == nil {
		<-r.Context().Done()
		return
	}

	ch, unsub := s.hub.Subscribe(id.IsDemo)
	defer unsub()

	pingTicker := time.NewTicker(20 * time.Second)
	defer pingTicker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-pingTicker.C:
			_ = rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if _, err := fmt.Fprintf(w, ": ping %d\n\n", time.Now().Unix()); err != nil {
				return
			}
			flusher.Flush()
		case evt, ok := <-ch:
			if !ok {
				return
			}
			// Double-guard: Demo visitors NEVER receive private owner events or live Schwab/Moomoo pulse
			// updates that would clash with the initial synthetic GenerateMockPulse() snapshot.
			if id.IsDemo {
				continue
			}
			_ = rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if _, err := w.Write(stream.EncodeSSE(evt)); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (s *Server) handlePulse(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	if id.IsDemo || s.cfgMgr.IsMock() {
		WriteOK(w, http.StatusOK, map[string]any{"items": quotes.GenerateMockPulse(), "is_demo": id.IsDemo})
		return
	}
	WriteOK(w, http.StatusOK, map[string]any{"items": s.quoteSvc.GetPulse(r.Context()), "is_demo": false})
}

// --- Ledger (Transactions, HIFO Tax Lots, Dividends) ---

func isDemoCacheableLedgerMethod(method string) bool {
	switch strings.ToLower(strings.TrimSpace(method)) {
	case "", "hifo", "fifo", "avg":
		return true
	default:
		return false
	}
}

func isDemoCacheableLedgerDays(days int) bool {
	switch days {
	case 0, 30, 90, 180, 365, 730, 1095, 3650:
		return true
	default:
		return false
	}
}

func (s *Server) handleLedgerSummary(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	method := clampQueryStr(r.URL.Query().Get("method"), 16)
	acct := clampQueryStr(r.URL.Query().Get("account"), 128)
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if days < 0 {
		days = 0
	} else if days > 3650 {
		days = 3650
	}
	ttl := 45 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 120 * time.Second
	}
	if id.IsDemo && (!isDemoCacheableLedgerMethod(method) || !isDemoCacheableAccountFilter(acct) || !isDemoCacheableLedgerDays(days)) {
		ttl = 0
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.LedgerVersion()
	}
	cacheKey := fmt.Sprintf("ledger-summary:%s:%s:%s:%d", id.Mode, method, acct, days)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, ttl, ver, !id.IsDemo, func(ctx context.Context) (any, error) {
		rep, err := s.ledgerSvc.Report(ctx, method, acct, days, id.IsDemo)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"method":  rep.Method,
			"summary": rep.Summary,
		}, nil
	}, func(err error) {
		slog.Error("ledger error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "ledger_error", "加载账本数据失败")
	})
}

func (s *Server) handleLedgerTaxLots(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	method := clampQueryStr(r.URL.Query().Get("method"), 16)
	acct := clampQueryStr(r.URL.Query().Get("account"), 128)
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if days < 0 {
		days = 0
	} else if days > 3650 {
		days = 3650
	}
	ttl := 45 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 120 * time.Second
	}
	if id.IsDemo && (!isDemoCacheableLedgerMethod(method) || !isDemoCacheableAccountFilter(acct) || !isDemoCacheableLedgerDays(days)) {
		ttl = 0
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.LedgerVersion()
	}
	cacheKey := fmt.Sprintf("ledger-tax-lots:%s:%s:%s:%d", id.Mode, method, acct, days)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, ttl, ver, !id.IsDemo, func(ctx context.Context) (any, error) {
		return s.ledgerSvc.Report(ctx, method, acct, days, id.IsDemo)
	}, func(err error) {
		slog.Error("ledger error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "ledger_error", "加载账本数据失败")
	})
}

func (s *Server) handleLedgerTransactions(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	txType := clampQueryStr(r.URL.Query().Get("type"), 32)
	sym := clampQueryStr(r.URL.Query().Get("symbol"), 24)
	acct := clampQueryStr(r.URL.Query().Get("account"), 128)
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if days < 0 {
		days = 0
	} else if days > 3650 {
		days = 3650
	}
	ttl := 45 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 120 * time.Second
	}
	if id.IsDemo && (sym != "" || !isDemoCacheableAccountFilter(acct) || !isDemoCacheableLedgerDays(days) ||
		(txType != "" && !strings.EqualFold(txType, "TRADE") && !strings.EqualFold(txType, "DIVIDEND") && !strings.EqualFold(txType, "CASH") && !strings.EqualFold(txType, "SPLIT"))) {
		ttl = 0
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.LedgerVersion()
	}
	cacheKey := fmt.Sprintf("ledger-tx:%s:%s:%s:%s:%d", id.Mode, txType, sym, acct, days)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, ttl, ver, !id.IsDemo, func(ctx context.Context) (any, error) {
		txs, err := s.ledgerSvc.Transactions(ctx, txType, sym, acct, days, id.IsDemo)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": txs, "count": len(txs)}, nil
	}, func(err error) {
		slog.Error("ledger error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "ledger_error", "加载账本数据失败")
	})
}

func (s *Server) handleLedgerDividends(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	acct := clampQueryStr(r.URL.Query().Get("account"), 128)
	ttl := 45 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 120 * time.Second
	}
	if id.IsDemo && !isDemoCacheableAccountFilter(acct) {
		ttl = 0
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.LedgerVersion()*1_000_000 + s.engine.FundamentalsVersion()
	}
	cacheKey := fmt.Sprintf("ledger-div:%s:%s", id.Mode, acct)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, ttl, ver, !id.IsDemo, func(ctx context.Context) (any, error) {
		var pf domain.PortfolioSummary
		var funds map[string]domain.FundamentalData
		if id.IsDemo {
			pf = s.demoSvc.PortfolioSummary(ctx)
			funds = demo.BaseFundamentals(s.clock.NowET())
		} else {
			var err error
			pf, err = s.engine.PortfolioSummary(ctx)
			if err != nil {
				return nil, err
			}
			funds = s.loadFundamentalsForPortfolio(ctx, pf, false)
		}
		return s.ledgerSvc.DividendsReport(ctx, pf, funds, acct, id.IsDemo)
	}, func(err error) {
		slog.Error("ledger error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "ledger_error", "加载账本数据失败")
	})
}

func (s *Server) handleLedgerSync(w http.ResponseWriter, r *http.Request) {
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if days <= 0 {
		days = 90
	}
	if days > 3650 {
		days = 3650
	}
	res := s.ledgerSvc.SyncTransactions(r.Context(), days)
	if s.engine != nil {
		s.engine.InvalidateCache()
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, res)
}

// --- Equity / ETF Research Workbench (Zero Options Endpoints) ---

func (s *Server) handleResearchOverview(w http.ResponseWriter, r *http.Request) {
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
	cacheKey := fmt.Sprintf("res-ov:%s:%s", id.Mode, sym)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "res-ov:"+string(id.Mode), ttl, 0, !id.IsDemo, force, func(ctx context.Context) (any, error) {
		var dq map[string]domain.Quote
		if id.IsDemo {
			dq = s.demoSvc.GetQuotes(ctx)
		}
		return s.insightSv.ResearchOverview(ctx, sym, force, id.IsDemo, dq)
	}, func(err error) {
		slog.Error("research overview error", "symbol", sym, "err", err)
		WriteError(w, http.StatusInternalServerError, "research_error", "加载投研总览失败")
	})
}

func (s *Server) handleResearchFinancials(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	sym, err := domain.ValidateSymbol(r.PathValue("symbol"))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	ttl := 3 * time.Minute
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 5 * time.Minute
	}
	cacheKey := fmt.Sprintf("res-fin:%s:%s", id.Mode, sym)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "res-fin:"+string(id.Mode), ttl, 0, !id.IsDemo, force, func(ctx context.Context) (any, error) {
		var dq map[string]domain.Quote
		if id.IsDemo {
			dq = s.demoSvc.GetQuotes(ctx)
		}
		return s.insightSv.ResearchFinancials(ctx, sym, force, id.IsDemo, dq)
	}, func(err error) {
		slog.Error("research financials error", "symbol", sym, "err", err)
		WriteError(w, http.StatusInternalServerError, "research_error", "加载财务数据失败")
	})
}

func (s *Server) handleResearchSmartMoney(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	sym, err := domain.ValidateSymbol(r.PathValue("symbol"))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	ttl := 2 * time.Minute
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 5 * time.Minute
	}
	cacheKey := fmt.Sprintf("res-sm:%s:%s", id.Mode, sym)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "res-sm:"+string(id.Mode), ttl, 0, !id.IsDemo, force, func(ctx context.Context) (any, error) {
		return s.insightSv.ResearchSmartMoney(ctx, sym, force, id.IsDemo)
	}, func(err error) {
		slog.Error("research smart money error", "symbol", sym, "err", err)
		WriteError(w, http.StatusInternalServerError, "research_error", "加载聪明钱数据失败")
	})
}

func (s *Server) handleResearchSignals(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	sym, err := domain.ValidateSymbol(r.PathValue("symbol"))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	ttl := 2 * time.Minute
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 5 * time.Minute
	}
	cacheKey := fmt.Sprintf("res-sig:%s:%s", id.Mode, sym)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "res-sig:"+string(id.Mode), ttl, 0, !id.IsDemo, force, func(ctx context.Context) (any, error) {
		return s.insightSv.ResearchSignals(ctx, sym, force, id.IsDemo)
	}, func(err error) {
		slog.Error("research signals error", "symbol", sym, "err", err)
		WriteError(w, http.StatusInternalServerError, "research_error", "加载技术信号失败")
	})
}

func (s *Server) handleResearchOrderBook(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	sym, err := domain.ValidateSymbol(r.PathValue("symbol"))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	ttl := 4 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 30 * time.Second
	}
	cacheKey := fmt.Sprintf("res-ob:%s:%s", id.Mode, sym)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "res-ob:"+string(id.Mode), ttl, 0, !id.IsDemo, false, func(ctx context.Context) (any, error) {
		var dq map[string]domain.Quote
		if id.IsDemo {
			dq = s.demoSvc.GetQuotes(ctx)
		}
		return s.insightSv.ResearchOrderBook(ctx, sym, id.IsDemo, dq)
	}, func(err error) {
		slog.Error("research order book error", "symbol", sym, "err", err)
		WriteError(w, http.StatusInternalServerError, "research_error", "加载盘口深度失败")
	})
}

func (s *Server) handleResearchNews(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	sym, err := domain.ValidateSymbol(r.PathValue("symbol"))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	ttl := 90 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 3 * time.Minute
	}
	cacheKey := fmt.Sprintf("res-news:%s:%s", id.Mode, sym)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "res-news:"+string(id.Mode), ttl, 0, !id.IsDemo, force, func(ctx context.Context) (any, error) {
		return s.insightSv.ResearchNews(ctx, sym, force, id.IsDemo)
	}, func(err error) {
		slog.Error("research news error", "symbol", sym, "err", err)
		WriteError(w, http.StatusInternalServerError, "research_error", "加载新闻与公告失败")
	})
}

func (s *Server) handleResearchExecutions(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	sym, err := domain.ValidateSymbol(r.PathValue("symbol"))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	ttl := 45 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 120 * time.Second
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.LedgerVersion()
	}
	cacheKey := fmt.Sprintf("res-exec:%s:%s", id.Mode, sym)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "res-exec:"+string(id.Mode), ttl, ver, !id.IsDemo, false, func(ctx context.Context) (any, error) {
		return s.ledgerSvc.SymbolExecutions(ctx, sym, id.IsDemo)
	}, func(err error) {
		slog.Error("research executions error", "symbol", sym, "err", err)
		WriteError(w, http.StatusInternalServerError, "executions_error", "加载成交记录失败")
	})
}

// --- Radar, Search & US Watchlist ---

func (s *Server) handleSearch(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	ctx := r.Context()
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if runes := []rune(q); len(runes) > 64 {
		q = string(runes[:64])
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 {
		limit = 12
	}
	var pf domain.PortfolioSummary
	if id.IsDemo {
		pf = s.demoSvc.PortfolioSummary(ctx)
	} else {
		// Lightweight held-symbol snapshot without replaying HIFO lots or decoding fundamentals per keystroke
		held := s.engine.HeldSymbols(ctx)
		pf.Positions = make([]domain.AggregatedPosition, 0, len(held))
		for sym := range held {
			pf.Positions = append(pf.Positions, domain.AggregatedPosition{Symbol: sym})
		}
	}
	items := s.insightSv.SearchSymbols(ctx, q, pf, limit, id.IsDemo)
	WriteOK(w, http.StatusOK, map[string]any{
		"query": q,
		"items": items,
		"count": len(items),
	})
}

func (s *Server) handleRadarFeed(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	ttl := 45 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 120 * time.Second
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.PositionVersion()
	}
	cacheKey := fmt.Sprintf("radar:%s", id.Mode)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "radar:"+string(id.Mode), ttl, ver, !id.IsDemo, force, func(ctx context.Context) (any, error) {
		var pf domain.PortfolioSummary
		if id.IsDemo {
			pf = s.demoSvc.PortfolioSummary(ctx)
		} else {
			pf, _ = s.engine.PortfolioSummaryLite(ctx)
		}
		var watchSyms []string
		if !id.IsDemo {
			cfg := s.cfgMgr.Snapshot()
			if items, err := s.store.ListWatchlistItems(ctx, "moomoo", cfg.Moomoo.Group); err == nil {
				for sym, it := range items {
					if it.Present {
						watchSyms = append(watchSyms, sym)
					}
				}
			}
		}
		return s.insightSv.RadarFeed(ctx, pf, watchSyms, force, id.IsDemo), nil
	}, nil)
}

func (s *Server) handleUSWatchlist(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	isDemo := id.IsDemo
	force := r.URL.Query().Get("refresh") == "1" && !isDemo
	ttl := 30 * time.Second
	if isDemo || s.isOffMarketNow() {
		ttl = 90 * time.Second
	}
	var ver int64
	if !isDemo && s.engine != nil {
		ver = s.engine.PositionVersion()
	}
	cacheKey := fmt.Sprintf("watchlist:%s", id.Mode)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "watchlist:"+string(id.Mode), ttl, ver, !isDemo, force, func(ctx context.Context) (any, error) {
		var pf domain.PortfolioSummary
		var dq map[string]domain.Quote
		if isDemo {
			pf = s.demoSvc.PortfolioSummary(ctx)
			dq = s.demoSvc.GetQuotes(ctx)
		} else {
			pf, _ = s.engine.PortfolioSummaryLite(ctx)
		}
		return s.insightSv.USWatchlist(ctx, pf, force, isDemo, dq), nil
	}, nil)
}
