package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"folio/internal/domain"
)

const (
	mcpDefaultProtocolVersion = "2025-03-26"
	mcpMaxBodyBytes           = 256 * 1024
	mcpMaxBatchSize           = 8
)

type mcpRPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type mcpRPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type mcpRPCResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *mcpRPCError    `json:"error,omitempty"`
}

type mcpToolDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	Annotations map[string]any `json:"annotations,omitempty"`
}

func (s *Server) authorizeMCP(w http.ResponseWriter, r *http.Request) bool {
	cfg := s.cfgMgr.Current().MCP
	if !cfg.Enabled || cfg.ReadOnlyToken == "" {
		writeMCPHTTPError(w, http.StatusNotFound, -32004, "MCP endpoint is disabled")
		return false
	}
	ip := s.authSvc.ClientIP(r)
	if s.mcpReqLimiter != nil {
		if allowed, retryAfter := s.mcpReqLimiter.AllowAndRecord(ip); !allowed {
			w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
			writeMCPHTTPError(w, http.StatusTooManyRequests, -32002, "Too many MCP requests")
			return false
		}
	}
	if s.mcpLimiter != nil {
		if allowed, retryAfter := s.mcpLimiter.Allow(ip); !allowed {
			w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
			writeMCPHTTPError(w, http.StatusTooManyRequests, -32002, "Too many failed MCP authentication attempts")
			return false
		}
	}
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authz) < 8 || !strings.EqualFold(authz[:7], "Bearer ") {
		if s.mcpLimiter != nil {
			s.mcpLimiter.RecordFailure(ip)
		}
		w.Header().Set("WWW-Authenticate", `Bearer realm="folio-mcp"`)
		writeMCPHTTPError(w, http.StatusUnauthorized, -32001, "Missing or invalid Bearer token")
		return false
	}
	got := strings.TrimSpace(authz[7:])
	gotHash := sha256.Sum256([]byte(got))
	wantHash := sha256.Sum256([]byte(cfg.ReadOnlyToken))
	if len(got) > 512 || subtle.ConstantTimeCompare(gotHash[:], wantHash[:]) != 1 {
		if s.mcpLimiter != nil {
			s.mcpLimiter.RecordFailure(ip)
		}
		if s.store != nil {
			s.store.AddSystemEvent(r.Context(), "warn", "mcp", "MCP 鉴权失败（无效只读令牌）", map[string]any{"ip": ip})
		}
		w.Header().Set("WWW-Authenticate", `Bearer realm="folio-mcp", error="invalid_token"`)
		writeMCPHTTPError(w, http.StatusUnauthorized, -32001, "Invalid MCP read-only token")
		return false
	}
	if s.mcpLimiter != nil {
		s.mcpLimiter.Clear(ip)
	}
	return true
}

func writeMCPHTTPError(w http.ResponseWriter, status int, code int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(mcpRPCResponse{
		JSONRPC: "2.0",
		ID:      json.RawMessage("null"),
		Error:   &mcpRPCError{Code: code, Message: msg},
	})
}

func (s *Server) handleMCPMethodNotAllowed(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeMCP(w, r) {
		return
	}
	// Per MCP Streamable HTTP specification, returning 405 on GET indicates
	// the server does not offer a standalone server-initiated SSE stream.
	w.Header().Set("Allow", "POST, DELETE")
	w.WriteHeader(http.StatusMethodNotAllowed)
}

func (s *Server) handleMCPDelete(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeMCP(w, r) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleMCP(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeMCP(w, r) {
		return
	}

	raw, err := io.ReadAll(io.LimitReader(r.Body, mcpMaxBodyBytes+1))
	if err != nil {
		writeMCPHTTPError(w, http.StatusBadRequest, -32700, "Failed to read request body")
		return
	}
	if len(raw) > mcpMaxBodyBytes {
		writeMCPHTTPError(w, http.StatusRequestEntityTooLarge, -32600, "Request payload too large")
		return
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		writeMCPHTTPError(w, http.StatusBadRequest, -32700, "Empty JSON-RPC payload")
		return
	}

	// Support both single JSON-RPC request and JSON-RPC batch arrays.
	if trimmed[0] == '[' {
		var batch []mcpRPCRequest
		if err := json.Unmarshal(trimmed, &batch); err != nil {
			writeMCPHTTPError(w, http.StatusBadRequest, -32700, "Invalid JSON-RPC batch")
			return
		}
		if len(batch) == 0 {
			writeMCPHTTPError(w, http.StatusBadRequest, -32600, "Empty JSON-RPC batch")
			return
		}
		if len(batch) > mcpMaxBatchSize {
			writeMCPHTTPError(w, http.StatusBadRequest, -32600, "JSON-RPC batch size exceeds limit")
			return
		}
		if len(batch) > 1 && s.mcpReqLimiter != nil {
			ip := s.authSvc.ClientIP(r)
			if allowed, retryAfter := s.mcpReqLimiter.AllowAndRecordN(ip, len(batch)-1); !allowed {
				w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
				writeMCPHTTPError(w, http.StatusTooManyRequests, -32002, "Too many MCP requests")
				return
			}
		}
		responses := make([]mcpRPCResponse, 0, len(batch))
		for _, req := range batch {
			if resp, hasResp := s.dispatchMCPRequest(r.Context(), req); hasResp {
				responses = append(responses, resp)
			}
		}
		if len(responses) == 0 {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(responses)
		return
	}

	var req mcpRPCRequest
	if err := json.Unmarshal(trimmed, &req); err != nil {
		writeMCPHTTPError(w, http.StatusBadRequest, -32700, "Invalid JSON-RPC payload")
		return
	}
	resp, hasResp := s.dispatchMCPRequest(r.Context(), req)
	if !hasResp {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(resp)
}

func hasRPCID(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) > 0 && !bytes.Equal(trimmed, []byte("null"))
}

func (s *Server) dispatchMCPRequest(ctx context.Context, req mcpRPCRequest) (mcpRPCResponse, bool) {
	isNotification := !hasRPCID(req.ID) || strings.HasPrefix(req.Method, "notifications/")
	if req.JSONRPC != "" && req.JSONRPC != "2.0" {
		if isNotification {
			return mcpRPCResponse{}, false
		}
		return mcpRPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &mcpRPCError{Code: -32600, Message: "Unsupported jsonrpc version"},
		}, true
	}

	switch req.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &params)
		proto := strings.TrimSpace(params.ProtocolVersion)
		if proto == "" || len(proto) > 32 || strings.ContainsAny(proto, "\r\n\t<>\"'") {
			proto = mcpDefaultProtocolVersion
		}
		return mcpRPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"protocolVersion": proto,
				"capabilities": map[string]any{
					"tools": map[string]any{
						"listChanged": false,
					},
				},
				"serverInfo": map[string]any{
					"name":    "folio-workstation",
					"version": "4.0.0",
				},
				"instructions": "Read-only US equity & ETF portfolio MCP server for Folio Workstation. Use get_today_asset_summary for today's total assets, cash, and P&L; get_holdings for position details; get_daily_briefing for structured portfolio diagnostics; and get_portfolio_xray for sector and asset-type concentration.",
			},
		}, true

	case "notifications/initialized", "notifications/cancelled":
		return mcpRPCResponse{}, false

	case "ping":
		if isNotification {
			return mcpRPCResponse{}, false
		}
		return mcpRPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{},
		}, true

	case "tools/list":
		return mcpRPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"tools": mcpReadOnlyTools(),
			},
		}, true

	case "tools/call":
		var params struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil || strings.TrimSpace(params.Name) == "" {
			return mcpRPCResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &mcpRPCError{Code: -32602, Message: "Invalid tools/call parameters"},
			}, true
		}
		result, err := s.executeMCPTool(ctx, strings.TrimSpace(params.Name), params.Arguments)
		if err != nil {
			return mcpRPCResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"content": []map[string]any{
						{"type": "text", "text": err.Error()},
					},
					"isError": true,
				},
			}, true
		}
		encoded, _ := json.MarshalIndent(result, "", "  ")
		return mcpRPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"content": []map[string]any{
					{"type": "text", "text": string(encoded)},
				},
				"structuredContent": result,
				"isError":           false,
			},
		}, true

	default:
		if isNotification {
			return mcpRPCResponse{}, false
		}
		return mcpRPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &mcpRPCError{Code: -32601, Message: fmt.Sprintf("Method not found: %s", req.Method)},
		}, true
	}
}

func mcpReadOnlyTools() []mcpToolDef {
	ro := map[string]any{
		"readOnlyHint":    true,
		"destructiveHint": false,
		"idempotentHint":  true,
		"openWorldHint":   false,
	}
	return []mcpToolDef{
		{
			Name:        "get_today_asset_summary",
			Description: "Get today's real-time portfolio asset status: total assets, cash, market value, today's P&L (USD and %), total unrealized P&L, US market session status, per-account breakdown, and top daily gainers/losers.",
			InputSchema: map[string]any{
				"type":                 "object",
				"properties":           map[string]any{},
				"additionalProperties": false,
			},
			Annotations: ro,
		},
		{
			Name:        "get_holdings",
			Description: "List current US equity and ETF holdings (including fractional shares) with last price, cost basis, today's change, unrealized P&L, portfolio weight, and per-broker account breakdown.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"symbol": map[string]any{
						"type":        "string",
						"description": "Optional ticker symbol filter (e.g. AAPL, NVDA, VOO).",
					},
					"sort_by": map[string]any{
						"type":        "string",
						"enum":        []string{"weight", "day_change", "day_change_pct", "unrealized_pl", "market_value"},
						"description": "Sort order (default: weight descending).",
					},
					"limit": map[string]any{
						"type":        "integer",
						"minimum":     1,
						"maximum":     200,
						"description": "Optional max number of holdings to return.",
					},
				},
				"additionalProperties": false,
			},
			Annotations: ro,
		},
		{
			Name:        "get_daily_briefing",
			Description: "Get today's structured portfolio daily briefing including key market takeaways, risk alerts, and performance highlights.",
			InputSchema: map[string]any{
				"type":                 "object",
				"properties":           map[string]any{},
				"additionalProperties": false,
			},
			Annotations: ro,
		},
		{
			Name:        "get_portfolio_xray",
			Description: "Get portfolio X-Ray diagnostics: GICS sector allocation, asset type breakdown, and concentration metrics.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"account": map[string]any{
						"type":        "string",
						"description": "Optional account filter.",
					},
				},
				"additionalProperties": false,
			},
			Annotations: ro,
		},
	}
}

func (s *Server) executeMCPTool(ctx context.Context, name string, rawArgs json.RawMessage) (any, error) {
	switch name {
	case "get_today_asset_summary":
		return s.mcpTodayAssetSummary(ctx)
	case "get_holdings":
		var args struct {
			Symbol string `json:"symbol"`
			SortBy string `json:"sort_by"`
			Limit  int    `json:"limit"`
		}
		if len(bytes.TrimSpace(rawArgs)) > 0 {
			_ = json.Unmarshal(rawArgs, &args)
		}
		if args.Limit <= 0 || args.Limit > 200 {
			args.Limit = 200
		}
		return s.mcpHoldings(ctx, args.Symbol, args.SortBy, args.Limit)
	case "get_daily_briefing":
		return s.labSvc.Briefing(ctx, false, "", false)
	case "get_portfolio_xray":
		var args struct {
			Account string `json:"account"`
		}
		if len(bytes.TrimSpace(rawArgs)) > 0 {
			_ = json.Unmarshal(rawArgs, &args)
		}
		pf, err := s.engine.PortfolioSummary(ctx)
		if err != nil {
			return nil, fmt.Errorf("failed to load portfolio: %w", err)
		}
		funds, _ := s.store.GetFundamentals(ctx)
		return domain.ComputeXRay(pf, funds, strings.TrimSpace(args.Account)), nil
	default:
		return nil, fmt.Errorf("unknown tool: %s", name)
	}
}

func (s *Server) mcpTodayAssetSummary(ctx context.Context) (map[string]any, error) {
	pf, err := s.engine.PortfolioSummary(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to load portfolio summary: %w", err)
	}

	now := time.Now()
	cfg := s.cfgMgr.Current()
	displayTime := now.UTC().Format(time.RFC3339)
	if loc, err := time.LoadLocation(cfg.App.DisplayTimezone); err == nil {
		displayTime = now.In(loc).Format(time.RFC3339)
	}
	session := s.clock.EffectiveSession(now)

	type mover struct {
		Symbol       string   `json:"symbol"`
		Name         string   `json:"name,omitempty"`
		LastPrice    *float64 `json:"last_price,omitempty"`
		DayChange    float64  `json:"day_change"`
		DayChangePct *float64 `json:"day_change_pct,omitempty"`
		WeightPct    *float64 `json:"weight_pct,omitempty"`
	}
	movers := make([]mover, 0, len(pf.Positions))
	for _, p := range pf.Positions {
		if p.DayChange == nil {
			continue
		}
		name := p.CNName
		if name == "" {
			name = p.Description
		}
		movers = append(movers, mover{
			Symbol:       p.Symbol,
			Name:         name,
			LastPrice:    p.LastPrice,
			DayChange:    *p.DayChange,
			DayChangePct: p.DayChangePct,
			WeightPct:    p.Weight,
		})
	}
	sort.Slice(movers, func(i, j int) bool {
		return movers[i].DayChange > movers[j].DayChange
	})

	topGainers := make([]mover, 0, 5)
	for _, m := range movers {
		if m.DayChange > 0 && len(topGainers) < 5 {
			topGainers = append(topGainers, m)
		}
	}
	topLosers := make([]mover, 0, 5)
	for i := len(movers) - 1; i >= 0 && len(topLosers) < 5; i-- {
		if movers[i].DayChange < 0 {
			topLosers = append(topLosers, movers[i])
		}
	}

	type safeAccountSummary struct {
		Broker           string                    `json:"broker"`
		BrokerLabel      string                    `json:"broker_label"`
		AccountLabel     string                    `json:"account_label"`
		DisplayName      string                    `json:"display_name"`
		Cash             float64                   `json:"cash"`
		BuyingPower      float64                   `json:"buying_power"`
		LiquidationValue float64                   `json:"liquidation_value"`
		Capabilities     domain.BrokerCapabilities `json:"capabilities"`
	}
	safeAccounts := make([]safeAccountSummary, 0, len(pf.AccountDetails))
	for _, a := range pf.AccountDetails {
		safeAccounts = append(safeAccounts, safeAccountSummary{
			Broker:           a.Broker,
			BrokerLabel:      a.BrokerLabel,
			AccountLabel:     a.AccountLabel,
			DisplayName:      a.DisplayName,
			Cash:             a.Cash,
			BuyingPower:      a.BuyingPower,
			LiquidationValue: a.LiquidationValue,
			Capabilities:     a.Capabilities,
		})
	}

	return map[string]any{
		"as_of":                displayTime,
		"as_of_utc":            now.UTC().Format(time.RFC3339),
		"display_timezone":     cfg.App.DisplayTimezone,
		"market_session":       session,
		"market_session_label": domain.SessionLabel(session),
		"currency":             "USD",
		"total_assets":         pf.TotalAssets,
		"market_value":         pf.MarketValue,
		"cash":                 pf.Cash,
		"cash_by_account":      pf.CashDetail.ByAccount,
		"cost_basis":           pf.CostBasis,
		"day_change":           pf.DayChange,
		"day_change_pct":       pf.DayChangePct,
		"unrealized_pl":        pf.UnrealizedPL,
		"unrealized_pct":       pf.UnrealizedPct,
		"positions_count":      pf.Count,
		"priced_count":         pf.PricedCount,
		"coverage_ratio":       pf.CoverageRatio,
		"top5_concentration":   pf.Top5Concentration,
		"portfolio_beta":       pf.PortfolioBeta,
		"annual_dividend_est":  pf.AnnualDividend,
		"monthly_dividend_est": pf.MonthlyDividend,
		"portfolio_yield_pct":  pf.PortfolioYield,
		"accounts":             safeAccounts,
		"top_gainers_today":    topGainers,
		"top_losers_today":     topLosers,
	}, nil
}

func (s *Server) mcpHoldings(ctx context.Context, symbolFilter string, sortBy string, limit int) (map[string]any, error) {
	pf, err := s.engine.PortfolioSummary(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to load holdings: %w", err)
	}

	sym := strings.ToUpper(strings.TrimSpace(symbolFilter))
	type holdingRow struct {
		Symbol        string               `json:"symbol"`
		Name          string               `json:"name,omitempty"`
		AssetType     string               `json:"asset_type"`
		Brokers       []string             `json:"brokers,omitempty"`
		Quantity      float64              `json:"quantity"`
		QuantityText  string               `json:"quantity_text"`
		AvgCost       float64              `json:"avg_cost"`
		CostBasis     float64              `json:"cost_basis"`
		LastPrice     *float64             `json:"last_price,omitempty"`
		PrevClose     *float64             `json:"prev_close,omitempty"`
		MarketValue   *float64             `json:"market_value,omitempty"`
		DayChange     *float64             `json:"day_change,omitempty"`
		DayChangePct  *float64             `json:"day_change_pct,omitempty"`
		UnrealizedPL  *float64             `json:"unrealized_pl,omitempty"`
		UnrealizedPct *float64             `json:"unrealized_pct,omitempty"`
		WeightPct     *float64             `json:"weight_pct,omitempty"`
		HifoNextCost  *float64             `json:"hifo_next_cost,omitempty"`
		QuoteSource   string               `json:"quote_source,omitempty"`
		QuoteAsOf     string               `json:"quote_as_of,omitempty"`
		Lots          []domain.PositionLot `json:"lots,omitempty"`
	}

	rows := make([]holdingRow, 0, len(pf.Positions))
	for _, p := range pf.Positions {
		if sym != "" && !strings.EqualFold(p.Symbol, sym) {
			continue
		}
		name := p.CNName
		if name == "" {
			name = p.Description
		}
		var sanitizedLots []domain.PositionLot
		if len(p.Lots) > 0 {
			sanitizedLots = make([]domain.PositionLot, len(p.Lots))
			for idx, lot := range p.Lots {
				lot.AccountID = ""
				sanitizedLots[idx] = lot
			}
		}
		rows = append(rows, holdingRow{
			Symbol:        p.Symbol,
			Name:          name,
			AssetType:     p.AssetType,
			Brokers:       p.Brokers,
			Quantity:      p.Quantity,
			QuantityText:  p.QuantityText,
			AvgCost:       p.AvgCost,
			CostBasis:     p.CostBasis,
			LastPrice:     p.LastPrice,
			PrevClose:     p.PrevClose,
			MarketValue:   p.MarketValue,
			DayChange:     p.DayChange,
			DayChangePct:  p.DayChangePct,
			UnrealizedPL:  p.UnrealizedPL,
			UnrealizedPct: p.UnrealizedPct,
			WeightPct:     p.Weight,
			HifoNextCost:  p.HifoNextCost,
			QuoteSource:   p.QuoteSource,
			QuoteAsOf:     p.QuoteAsOf,
			Lots:          sanitizedLots,
		})
	}

	ptrVal := func(v *float64) float64 {
		if v == nil {
			return -1e18
		}
		return *v
	}
	switch strings.ToLower(strings.TrimSpace(sortBy)) {
	case "day_change":
		sort.Slice(rows, func(i, j int) bool { return ptrVal(rows[i].DayChange) > ptrVal(rows[j].DayChange) })
	case "day_change_pct":
		sort.Slice(rows, func(i, j int) bool { return ptrVal(rows[i].DayChangePct) > ptrVal(rows[j].DayChangePct) })
	case "unrealized_pl":
		sort.Slice(rows, func(i, j int) bool { return ptrVal(rows[i].UnrealizedPL) > ptrVal(rows[j].UnrealizedPL) })
	case "market_value":
		sort.Slice(rows, func(i, j int) bool { return ptrVal(rows[i].MarketValue) > ptrVal(rows[j].MarketValue) })
	default:
		sort.Slice(rows, func(i, j int) bool { return ptrVal(rows[i].WeightPct) > ptrVal(rows[j].WeightPct) })
	}

	if limit <= 0 || limit > 200 {
		limit = 200
	}
	if limit < len(rows) {
		rows = rows[:limit]
	}

	return map[string]any{
		"count":        len(rows),
		"total_assets": pf.TotalAssets,
		"market_value": pf.MarketValue,
		"cash":         pf.Cash,
		"day_change":   pf.DayChange,
		"holdings":     rows,
	}, nil
}
