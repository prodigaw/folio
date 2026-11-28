package httpapi

import (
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
		if _, err := w.Write(stream.EncodeSSE(stream.Event{Type: "pulse", TS: time.Now().Unix(), Data: quotes.GenerateMockPulse()})); err != nil {
			return
		}
	} else if s.quoteSvc != nil {
		pulse := s.quoteSvc.GetPulse(r.Context())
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
			// Double-guard: Demo visitors NEVER receive private owner events
			if id.IsDemo && evt.Type != "pulse" {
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

func (s *Server) handleLedgerSummary(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	method := strings.TrimSpace(r.URL.Query().Get("method"))
	acct := strings.TrimSpace(r.URL.Query().Get("account"))
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	rep, err := s.ledgerSvc.Report(r.Context(), method, acct, days, id.IsDemo)
	if err != nil {
		slog.Error("ledger error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "ledger_error", "加载账本数据失败")
		return
	}
	WriteOKCacheable(w, r, "ledger-summary:"+string(id.Mode), map[string]any{
		"method":  rep.Method,
		"summary": rep.Summary,
	})
}

func (s *Server) handleLedgerTaxLots(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	method := strings.TrimSpace(r.URL.Query().Get("method"))
	acct := strings.TrimSpace(r.URL.Query().Get("account"))
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	rep, err := s.ledgerSvc.Report(r.Context(), method, acct, days, id.IsDemo)
	if err != nil {
		slog.Error("ledger error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "ledger_error", "加载账本数据失败")
		return
	}
	WriteOKCacheable(w, r, "ledger-tax-lots:"+string(id.Mode), rep)
}

func (s *Server) handleLedgerTransactions(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	txType := strings.TrimSpace(r.URL.Query().Get("type"))
	sym := strings.TrimSpace(r.URL.Query().Get("symbol"))
	acct := strings.TrimSpace(r.URL.Query().Get("account"))
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	txs, err := s.ledgerSvc.Transactions(r.Context(), txType, sym, acct, days, id.IsDemo)
	if err != nil {
		slog.Error("ledger error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "ledger_error", "加载账本数据失败")
		return
	}
	WriteOKCacheable(w, r, "ledger-tx:"+string(id.Mode), map[string]any{"items": txs, "count": len(txs)})
}

func (s *Server) handleLedgerDividends(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	ctx := r.Context()
	acct := strings.TrimSpace(r.URL.Query().Get("account"))

	var pf domain.PortfolioSummary
	var funds map[string]domain.FundamentalData
	if id.IsDemo {
		pf = s.demoSvc.PortfolioSummary(ctx)
		funds = demo.BaseFundamentals(s.clock.NowET())
	} else {
		var err error
		pf, err = s.engine.PortfolioSummary(ctx)
		if err != nil {
			slog.Error("ledger dividends portfolio error", "path", r.URL.Path, "err", err)
			WriteError(w, http.StatusInternalServerError, "ledger_error", "加载账本数据失败")
			return
		}
		funds, _ = s.store.GetFundamentals(ctx)
	}
	rep, err := s.ledgerSvc.DividendsReport(ctx, pf, funds, acct, id.IsDemo)
	if err != nil {
		slog.Error("ledger error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "ledger_error", "加载账本数据失败")
		return
	}
	WriteOKCacheable(w, r, "ledger-div:"+string(id.Mode), rep)
}

func (s *Server) handleLedgerSync(w http.ResponseWriter, r *http.Request) {
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if days <= 0 {
		days = 90
	}
	WriteOK(w, http.StatusOK, s.ledgerSvc.SyncTransactions(r.Context(), days))
}

// --- Equity / ETF Research Workbench (Zero Options Endpoints) ---

func (s *Server) demoQuotesIfDemo(r *http.Request) (bool, map[string]domain.Quote) {
	id := GetIdentity(r)
	if id.IsDemo {
		return true, s.demoSvc.GetQuotes(r.Context())
	}
	return false, nil
}

func (s *Server) handleResearchOverview(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	isDemo, dq := s.demoQuotesIfDemo(r)
	force := r.URL.Query().Get("refresh") == "1" && !isDemo
	res, err := s.insightSv.ResearchOverview(r.Context(), r.PathValue("symbol"), force, isDemo, dq)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	WriteOKCacheable(w, r, "res-ov:"+string(id.Mode), res)
}

func (s *Server) handleResearchFinancials(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	isDemo, dq := s.demoQuotesIfDemo(r)
	force := r.URL.Query().Get("refresh") == "1" && !isDemo
	res, err := s.insightSv.ResearchFinancials(r.Context(), r.PathValue("symbol"), force, isDemo, dq)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	WriteOKCacheable(w, r, "res-fin:"+string(id.Mode), res)
}

func (s *Server) handleResearchSmartMoney(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	res, err := s.insightSv.ResearchSmartMoney(r.Context(), r.PathValue("symbol"), force, id.IsDemo)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	WriteOKCacheable(w, r, "res-sm:"+string(id.Mode), res)
}

func (s *Server) handleResearchSignals(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	res, err := s.insightSv.ResearchSignals(r.Context(), r.PathValue("symbol"), force, id.IsDemo)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	WriteOKCacheable(w, r, "res-sig:"+string(id.Mode), res)
}

func (s *Server) handleResearchOrderBook(w http.ResponseWriter, r *http.Request) {
	isDemo, dq := s.demoQuotesIfDemo(r)
	res, err := s.insightSv.ResearchOrderBook(r.Context(), r.PathValue("symbol"), isDemo, dq)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	WriteOK(w, http.StatusOK, res)
}

func (s *Server) handleResearchNews(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	res, err := s.insightSv.ResearchNews(r.Context(), r.PathValue("symbol"), force, id.IsDemo)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	WriteOKCacheable(w, r, "res-news:"+string(id.Mode), res)
}

func (s *Server) handleResearchExecutions(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	res, err := s.ledgerSvc.SymbolExecutions(r.Context(), r.PathValue("symbol"), id.IsDemo)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	WriteOKCacheable(w, r, "res-exec:"+string(id.Mode), res)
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
	ctx := r.Context()
	force := r.URL.Query().Get("refresh") == "1" && !id.IsDemo
	var pf domain.PortfolioSummary
	if id.IsDemo {
		pf = s.demoSvc.PortfolioSummary(ctx)
	} else {
		pf, _ = s.engine.PortfolioSummary(ctx)
	}
	var watchSyms []string
	if !id.IsDemo {
		cfg := s.cfgMgr.Current()
		if items, err := s.store.ListWatchlistItems(ctx, "moomoo", cfg.Moomoo.Group); err == nil {
			for sym, it := range items {
				if it.Present {
					watchSyms = append(watchSyms, sym)
				}
			}
		}
	}
	WriteOKCacheable(w, r, "radar:"+string(id.Mode), s.insightSv.RadarFeed(ctx, pf, watchSyms, force, id.IsDemo))
}

func (s *Server) handleUSWatchlist(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	isDemo, dq := s.demoQuotesIfDemo(r)
	ctx := r.Context()
	force := r.URL.Query().Get("refresh") == "1" && !isDemo
	var pf domain.PortfolioSummary
	if isDemo {
		pf = s.demoSvc.PortfolioSummary(ctx)
	} else {
		pf, _ = s.engine.PortfolioSummary(ctx)
	}
	WriteOKCacheable(w, r, "watchlist:"+string(id.Mode), s.insightSv.USWatchlist(ctx, pf, force, isDemo, dq))
}
