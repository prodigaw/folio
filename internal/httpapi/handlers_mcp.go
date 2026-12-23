package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"folio/internal/app/demo"
	"folio/internal/domain"
)

const (
	mcpDefaultProtocolVersion = "2025-03-26"
	mcpMaxBodyBytes           = 256 * 1024
	mcpMaxBatchSize           = 8
)

var mcpSupportedProtocolVersions = map[string]bool{
	"2025-06-18": true,
	"2025-03-26": true,
	"2024-11-05": true,
}

func isReadOnlyAITool(name string) bool {
	for _, t := range mcpReadOnlyTools() {
		if t.Name == name {
			return true
		}
	}
	return false
}

func isSafeAIToolClientError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	for _, prefix := range []string{
		"invalid US ticker",
		"invalid symbol",
		"invalid tax rate",
		"unknown tool:",
	} {
		if strings.HasPrefix(msg, prefix) {
			return true
		}
	}
	return false
}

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
	return s.authorizeReadOnlyAI(w, r, true)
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
		if isNotification {
			return mcpRPCResponse{}, false
		}
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &params)
		proto := strings.TrimSpace(params.ProtocolVersion)
		if !mcpSupportedProtocolVersions[proto] {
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
					"version": appVersion,
				},
				"instructions": "Read-only US equity & ETF portfolio MCP server for Folio Workstation. IMPORTANT: Use get_full_portfolio_snapshot for a complete single-call view of ALL holdings (with per-broker lots, fundamentals, ETF fees, and quotes), cash/margin accounts, 0-100 health check, X-Ray exposures, and TWR/MWR/Sharpe performance. Other specialized tools: get_today_asset_summary (today's assets, P&L, and full compact holdings list), get_holdings (filterable/sortable complete holdings with optional HIFO tax lots), get_daily_briefing, get_portfolio_xray (ETF look-through, fee summary & health check), get_symbol_research (live quote, fundamentals, SEC EDGAR filings), get_tax_lots_and_wash_sale (HIFO/FIFO/AVG tax lots & IRS 30-day wash-sale scan), and get_dividends_and_ledger (dividends & transactions).",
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
		if isNotification {
			return mcpRPCResponse{}, false
		}
		return mcpRPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"tools": mcpReadOnlyTools(),
			},
		}, true

	case "tools/call":
		if isNotification {
			return mcpRPCResponse{}, false
		}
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
		toolName := strings.TrimSpace(params.Name)
		result, err := s.executeMCPTool(ctx, toolName, params.Arguments)
		if err != nil {
			errText := "Internal tool execution error"
			if isSafeAIToolClientError(err) {
				errText = err.Error()
			} else {
				slog.Warn("mcp tools/call failed", "tool", toolName, "err", err)
			}
			return mcpRPCResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"content": []map[string]any{
						{"type": "text", "text": errText},
					},
					"isError": true,
				},
			}, true
		}
		encoded, _ := json.Marshal(result)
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
			Name:        "get_full_portfolio_snapshot",
			Description: "Get the complete, untruncated portfolio snapshot in one call: ALL US equity & ETF holdings (including fractional shares, per-broker lots, cost basis, unrealized P&L, fundamentals, sector, dividend yield, ETF expense ratio, and HIFO cost), all accounts & margin snapshots, 0-100 portfolio health check, ETF fee summary, X-Ray top look-through exposures, and TWR/MWR/Sharpe performance attribution.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"include_tax_lots": map[string]any{
						"type":        "boolean",
						"description": "When true, also attaches open HIFO tax lots per symbol (default: false).",
					},
				},
				"additionalProperties": false,
			},
			Annotations: ro,
		},
		{
			Name:        "get_today_asset_summary",
			Description: "Get today's real-time portfolio asset status: total assets, cash, market value, today's P&L (USD and %), total unrealized P&L, US market session status, per-account & margin breakdown, health score, ETF fee estimate, 1M performance metrics, top daily gainers/losers, AND the full list of all current holdings.",
			InputSchema: map[string]any{
				"type":                 "object",
				"properties":           map[string]any{},
				"additionalProperties": false,
			},
			Annotations: ro,
		},
		{
			Name:        "get_holdings",
			Description: "List ALL current US equity and ETF holdings (including fractional shares, never truncated by default) with last price, cost basis, today's change, unrealized P&L, portfolio weight, sector, beta, PE, dividend yield, ETF expense ratio, per-broker account breakdown, and optional open HIFO tax lots.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"symbol": map[string]any{
						"type":        "string",
						"description": "Optional ticker symbol filter (e.g. AAPL, NVDA, VOO).",
					},
					"broker": map[string]any{
						"type":        "string",
						"description": "Optional broker filter (e.g. schwab, ibkr, csv_manual).",
					},
					"sort_by": map[string]any{
						"type":        "string",
						"enum":        []string{"weight", "day_change", "day_change_pct", "unrealized_pl", "market_value"},
						"description": "Sort order (default: weight descending).",
					},
					"limit": map[string]any{
						"type":        "integer",
						"minimum":     1,
						"maximum":     500,
						"description": "Optional max number of holdings to return (default: all holdings, up to 500).",
					},
					"include_tax_lots": map[string]any{
						"type":        "boolean",
						"description": "When true, attaches open HIFO tax lots for each holding (default: false).",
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
		{
			Name:        "get_symbol_research",
			Description: "Get US stock or ETF research snapshot: live quote, fundamentals with deterministic ok/not_meaningful metric status, analyst targets, recent official SEC EDGAR filings (10-K/10-Q/8-K/Form 4), and current holding summary if held.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"symbol"},
				"properties": map[string]any{
					"symbol": map[string]any{
						"type":        "string",
						"description": "US stock or ETF ticker symbol (e.g. NVDA, AAPL, VOO).",
					},
				},
				"additionalProperties": false,
			},
			Annotations: ro,
		},
		{
			Name:        "get_tax_lots_and_wash_sale",
			Description: "Inspect open tax lots (default HIFO, or FIFO/AVG) and run tax-loss harvesting + IRS Section 1091 30-day wash-sale risk scan across accounts.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"method": map[string]any{
						"type":        "string",
						"enum":        []string{"hifo", "fifo", "avg"},
						"description": "Cost basis method (default: hifo).",
					},
					"symbol": map[string]any{
						"type":        "string",
						"description": "Optional ticker filter.",
					},
					"short_term_rate_pct": map[string]any{
						"type":        "number",
						"description": "Optional short-term tax rate % for harvest estimation (default 20 for CN NRA; pass 35 for US resident).",
					},
					"long_term_rate_pct": map[string]any{
						"type":        "number",
						"description": "Optional long-term tax rate % for harvest estimation (default 20 for CN NRA; pass 15 for US resident).",
					},
				},
				"additionalProperties": false,
			},
			Annotations: ro,
		},
		{
			Name:        "get_dividends_and_ledger",
			Description: "Get received cash dividends, 45-day upcoming ex-dividend forecast, estimated after-tax yield, and recent normalized broker transactions.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"symbol": map[string]any{
						"type":        "string",
						"description": "Optional ticker filter.",
					},
					"days": map[string]any{
						"type":        "integer",
						"minimum":     1,
						"maximum":     730,
						"description": "Lookback days for recent transactions (default: 90).",
					},
					"limit": map[string]any{
						"type":        "integer",
						"minimum":     1,
						"maximum":     100,
						"description": "Max recent transactions to include (default: 30).",
					},
				},
				"additionalProperties": false,
			},
			Annotations: ro,
		},
	}
}

func (s *Server) executeMCPTool(ctx context.Context, name string, rawArgs json.RawMessage) (any, error) {
	return s.executeReadOnlyAITool(ctx, name, rawArgs, false)
}

func (s *Server) executeReadOnlyAITool(ctx context.Context, name string, rawArgs json.RawMessage, isDemo bool) (any, error) {
	switch name {
	case "get_full_portfolio_snapshot":
		var args struct {
			IncludeTaxLots bool `json:"include_tax_lots"`
		}
		if len(bytes.TrimSpace(rawArgs)) > 0 {
			_ = json.Unmarshal(rawArgs, &args)
		}
		return s.mcpFullPortfolioSnapshotMode(ctx, args.IncludeTaxLots, isDemo)
	case "get_today_asset_summary":
		return s.mcpTodayAssetSummaryMode(ctx, isDemo)
	case "get_holdings":
		var args struct {
			Symbol         string `json:"symbol"`
			Broker         string `json:"broker"`
			SortBy         string `json:"sort_by"`
			Limit          int    `json:"limit"`
			IncludeTaxLots bool   `json:"include_tax_lots"`
		}
		if len(bytes.TrimSpace(rawArgs)) > 0 {
			_ = json.Unmarshal(rawArgs, &args)
		}
		if args.Limit <= 0 || args.Limit > 500 {
			args.Limit = 500
		}
		return s.mcpHoldingsMode(ctx, args.Symbol, args.Broker, args.SortBy, args.Limit, args.IncludeTaxLots, isDemo)
	case "get_daily_briefing":
		return s.labSvc.Briefing(ctx, false, "", isDemo)
	case "get_portfolio_xray":
		var args struct {
			Account string `json:"account"`
		}
		if len(bytes.TrimSpace(rawArgs)) > 0 {
			_ = json.Unmarshal(rawArgs, &args)
		}
		if isDemo && s.demoSvc != nil {
			return s.demoSvc.XRay(ctx, strings.TrimSpace(args.Account)), nil
		}
		pf, err := s.engine.PortfolioSummary(ctx)
		if err != nil {
			return nil, fmt.Errorf("failed to load portfolio: %w", err)
		}
		funds := s.loadFundamentalsForPortfolio(ctx, pf, true)
		return domain.ComputeXRay(pf, funds, strings.TrimSpace(args.Account)), nil
	case "get_symbol_research":
		var args struct {
			Symbol string `json:"symbol"`
		}
		if len(bytes.TrimSpace(rawArgs)) > 0 {
			_ = json.Unmarshal(rawArgs, &args)
		}
		return s.mcpSymbolResearchMode(ctx, args.Symbol, isDemo)
	case "get_tax_lots_and_wash_sale":
		var args struct {
			Method           string   `json:"method"`
			Symbol           string   `json:"symbol"`
			ShortTermRatePct *float64 `json:"short_term_rate_pct"`
			LongTermRatePct  *float64 `json:"long_term_rate_pct"`
		}
		if len(bytes.TrimSpace(rawArgs)) > 0 {
			_ = json.Unmarshal(rawArgs, &args)
		}
		return s.mcpTaxLotsAndWashSaleMode(ctx, args.Method, args.Symbol, args.ShortTermRatePct, args.LongTermRatePct, isDemo)
	case "get_dividends_and_ledger":
		var args struct {
			Symbol string `json:"symbol"`
			Days   int    `json:"days"`
			Limit  int    `json:"limit"`
		}
		if len(bytes.TrimSpace(rawArgs)) > 0 {
			_ = json.Unmarshal(rawArgs, &args)
		}
		return s.mcpDividendsAndLedgerMode(ctx, args.Symbol, args.Days, args.Limit, isDemo)
	default:
		return nil, fmt.Errorf("unknown tool: %s", name)
	}
}

type mcpHoldingRow struct {
	Symbol            string               `json:"symbol"`
	Name              string               `json:"name,omitempty"`
	CNName            string               `json:"cn_name,omitempty"`
	AssetType         string               `json:"asset_type"`
	Sector            string               `json:"sector,omitempty"`
	Industry          string               `json:"industry,omitempty"`
	Brokers           []string             `json:"brokers,omitempty"`
	Accounts          []string             `json:"accounts,omitempty"`
	Quantity          float64              `json:"quantity"`
	QuantityText      string               `json:"quantity_text"`
	AvgCost           float64              `json:"avg_cost"`
	CostBasis         float64              `json:"cost_basis"`
	LastPrice         *float64             `json:"last_price,omitempty"`
	PrevClose         *float64             `json:"prev_close,omitempty"`
	MarketValue       *float64             `json:"market_value,omitempty"`
	DayChange         *float64             `json:"day_change,omitempty"`
	DayChangePct      *float64             `json:"day_change_pct,omitempty"`
	UnrealizedPL      *float64             `json:"unrealized_pl,omitempty"`
	UnrealizedPct     *float64             `json:"unrealized_pct,omitempty"`
	WeightPct         *float64             `json:"weight_pct,omitempty"`
	Beta              *float64             `json:"beta,omitempty"`
	PE                *float64             `json:"pe,omitempty"`
	DividendYieldPct  *float64             `json:"dividend_yield_pct,omitempty"`
	AnnualDividendEst *float64             `json:"annual_dividend_est,omitempty"`
	NextExDate        string               `json:"next_ex_date,omitempty"`
	ExpenseRatioPct   *float64             `json:"expense_ratio_pct,omitempty"`
	EstAnnualFeeUSD   float64              `json:"est_annual_fee_usd,omitempty"`
	HifoNextCost      *float64             `json:"hifo_next_cost,omitempty"`
	QuoteSource       string               `json:"quote_source,omitempty"`
	QuoteAsOf         string               `json:"quote_as_of,omitempty"`
	Lots              []domain.PositionLot `json:"lots,omitempty"`
	OpenTaxLots       []domain.OpenTaxLot  `json:"open_tax_lots,omitempty"`
}

func (s *Server) buildEnrichedMCPHoldings(
	ctx context.Context,
	pf domain.PortfolioSummary,
	funds map[string]domain.FundamentalData,
	symbolFilter string,
	brokerFilter string,
	sortBy string,
	includeTaxLots bool,
	isDemo bool,
) []mcpHoldingRow {
	sym := strings.ToUpper(strings.TrimSpace(symbolFilter))
	brk := strings.ToLower(strings.TrimSpace(brokerFilter))

	lotsBySym := map[string][]domain.OpenTaxLot{}
	if includeTaxLots && s.ledgerSvc != nil {
		if openLots, err := s.ledgerSvc.OpenLots(ctx, sym, "", "hifo", isDemo); err == nil {
			for _, lot := range openLots {
				lot.AccountID = ""
				u := strings.ToUpper(lot.Symbol)
				lotsBySym[u] = append(lotsBySym[u], lot)
			}
		}
	}

	rows := make([]mcpHoldingRow, 0, len(pf.Positions))
	for _, p := range pf.Positions {
		if sym != "" && !strings.EqualFold(p.Symbol, sym) {
			continue
		}
		if brk != "" {
			matchedBroker := false
			for _, b := range p.Brokers {
				if strings.EqualFold(b, brk) {
					matchedBroker = true
					break
				}
			}
			if !matchedBroker {
				continue
			}
		}
		name := p.Description
		if name == "" {
			name = p.CNName
		}
		var sanitizedLots []domain.PositionLot
		if len(p.Lots) > 0 {
			sanitizedLots = make([]domain.PositionLot, len(p.Lots))
			for idx, lot := range p.Lots {
				lot.AccountID = ""
				sanitizedLots[idx] = lot
			}
		}

		f := funds[strings.ToUpper(p.Symbol)]
		sector := f.Sector
		if sector == "" {
			sector = domain.ToGICS(f.Industry)
		}
		var betaPtr, pePtr, divyPtr, annDivPtr, erPtr *float64
		if p.Fund != nil {
			if rawBeta := domain.Float64(domain.D(p.Fund["beta"]), 2); rawBeta != 0 {
				v := rawBeta
				betaPtr = &v
			}
			if rawPE := domain.Float64(domain.D(p.Fund["pe"]), 2); rawPE > 0 && rawPE < 10000 {
				v := rawPE
				pePtr = &v
			}
			if rawDivy := domain.Float64(domain.D(p.Fund["divy"]), 2); rawDivy > 0 {
				v := rawDivy
				divyPtr = &v
			}
		}
		if p.DividendYield != nil && *p.DividendYield > 0 && divyPtr == nil {
			v := math.Round(*p.DividendYield*100) / 100
			divyPtr = &v
		}
		if p.AnnualDividend > 0 {
			v := math.Round(p.AnnualDividend*100) / 100
			annDivPtr = &v
		} else if f.DivPsTTM > 0 && p.Quantity > 0 {
			v := math.Round((f.DivPsTTM*p.Quantity)*100) / 100
			annDivPtr = &v
		} else if divyPtr != nil && p.MarketValue != nil && *p.MarketValue > 0 {
			v := math.Round((*p.MarketValue*(*divyPtr/100.0))*100) / 100
			annDivPtr = &v
		}

		estFee := 0.0
		at := strings.ToUpper(p.AssetType)
		if at == "ETF" || at == "MUTUAL_FUND" || at == "COLLECTIVE_INVESTMENT" || len(f.Holdings) > 0 {
			if er, ok := domain.ETFExpenseRatioPct(p.Symbol, f); ok {
				v := math.Round(er*10000) / 10000
				erPtr = &v
				if p.MarketValue != nil && *p.MarketValue > 0 {
					estFee = math.Round((*p.MarketValue*(er/100.0))*100) / 100
				}
			}
		}

		accts := make([]string, 0, len(sanitizedLots))
		acctSeen := map[string]bool{}
		for _, lot := range sanitizedLots {
			if lot.Account != "" && !acctSeen[lot.Account] {
				acctSeen[lot.Account] = true
				accts = append(accts, lot.Account)
			}
		}
		if len(accts) == 0 && p.Account != "" {
			accts = append(accts, p.Account)
		}

		rows = append(rows, mcpHoldingRow{
			Symbol:            p.Symbol,
			Name:              name,
			CNName:            p.CNName,
			AssetType:         p.AssetType,
			Sector:            sector,
			Industry:          f.Industry,
			Brokers:           p.Brokers,
			Accounts:          accts,
			Quantity:          p.Quantity,
			QuantityText:      p.QuantityText,
			AvgCost:           p.AvgCost,
			CostBasis:         p.CostBasis,
			LastPrice:         p.LastPrice,
			PrevClose:         p.PrevClose,
			MarketValue:       p.MarketValue,
			DayChange:         p.DayChange,
			DayChangePct:      p.DayChangePct,
			UnrealizedPL:      p.UnrealizedPL,
			UnrealizedPct:     p.UnrealizedPct,
			WeightPct:         p.Weight,
			Beta:              betaPtr,
			PE:                pePtr,
			DividendYieldPct:  divyPtr,
			AnnualDividendEst: annDivPtr,
			NextExDate:        f.NextEx,
			ExpenseRatioPct:   erPtr,
			EstAnnualFeeUSD:   estFee,
			HifoNextCost:      p.HifoNextCost,
			QuoteSource:       p.QuoteSource,
			QuoteAsOf:         p.QuoteAsOf,
			Lots:              sanitizedLots,
			OpenTaxLots:       lotsBySym[strings.ToUpper(p.Symbol)],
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
	return rows
}

func (s *Server) loadAIPortfolioAndFunds(ctx context.Context, isDemo bool) (domain.PortfolioSummary, map[string]domain.FundamentalData, error) {
	if isDemo && s.demoSvc != nil {
		pf := s.demoSvc.PortfolioSummary(ctx)
		funds := demo.BaseFundamentals(time.Now())
		return pf, funds, nil
	}
	pf, err := s.engine.PortfolioSummary(ctx)
	if err != nil {
		return domain.PortfolioSummary{}, nil, err
	}
	funds := s.loadFundamentalsForPortfolio(ctx, pf, true)
	return pf, funds, nil
}

func (s *Server) sanitizeMCPMarginsMode(ctx context.Context, isDemo bool) []map[string]any {
	var snaps []domain.MarginSnapshot
	if isDemo && s.demoSvc != nil {
		snaps = s.demoSvc.MarginSnapshots(ctx)
	} else {
		if s.store == nil {
			return []map[string]any{}
		}
		var err error
		snaps, err = s.store.ListMarginSnapshots(ctx)
		if err != nil {
			return []map[string]any{}
		}
	}
	if len(snaps) == 0 {
		return []map[string]any{}
	}
	out := make([]map[string]any, 0, len(snaps))
	for _, m := range snaps {
		out = append(out, map[string]any{
			"broker":           m.Broker,
			"account_label":    m.AccountLabel,
			"account_type":     m.AccountType,
			"equity":           m.Equity,
			"cash_balance":     m.CashBalance,
			"buying_power":     m.BuyingPower,
			"margin_balance":   m.MarginBalance,
			"maintenance_req":  m.MaintenanceReq,
			"cushion_pct":      m.CushionPct,
			"margin_usage_pct": m.MarginUsagePct,
			"is_in_call":       m.IsInCall,
			"updated_at":       m.UpdatedAt,
		})
	}
	return out
}

func (s *Server) mcpPerformanceSummaryMode(ctx context.Context, rangeKey string, isDemo bool) map[string]any {
	var m *domain.EquityMetrics
	if isDemo && s.demoSvc != nil {
		_, m = s.demoSvc.EquityCurve(ctx, rangeKey, "")
	} else {
		if s.store == nil {
			return nil
		}
		displayTZ := "Asia/Shanghai"
		if s.cfgMgr != nil {
			if tz := strings.TrimSpace(s.cfgMgr.Snapshot().App.DisplayTimezone); tz != "" {
				displayTZ = tz
			}
		}
		rows, err := s.store.QueryEquityCurveInTZ(ctx, rangeKey, 30, domain.LoadTimezoneCached(displayTZ))
		if err != nil || len(rows) < 2 {
			return nil
		}
		m = domain.ComputeEquityMetrics(rangeKey, rows)
	}
	if m == nil {
		return nil
	}
	return map[string]any{
		"range":                 m.Range,
		"start_total":           m.StartTotal,
		"end_total":             m.EndTotal,
		"total_return_amt":      m.TotalReturnAmt,
		"total_return_pct":      m.TotalReturnPct,
		"twr_pct":               m.TWRPct,
		"mwr_pct":               m.MWRPct,
		"max_drawdown_pct":      m.MaxDrawdownPct,
		"current_drawdown_pct":  m.CurrentDrawdownPct,
		"annualized_volatility": m.AnnualizedVolatility,
		"sharpe_ratio":          m.SharpeRatio,
		"sortino_ratio":         m.SortinoRatio,
		"win_rate_pct":          m.WinRatePct,
	}
}

func (s *Server) mcpFullPortfolioSnapshotMode(ctx context.Context, includeTaxLots, isDemo bool) (map[string]any, error) {
	pf, funds, err := s.loadAIPortfolioAndFunds(ctx, isDemo)
	if err != nil {
		return nil, fmt.Errorf("failed to load portfolio summary: %w", err)
	}
	xray := domain.ComputeXRay(pf, funds, "")
	allHoldings := s.buildEnrichedMCPHoldings(ctx, pf, funds, "", "", "weight", includeTaxLots, isDemo)

	now := time.Now()
	displayTZ := "Asia/Shanghai"
	if !isDemo {
		displayTZ = s.cfgMgr.Snapshot().App.DisplayTimezone
	}
	displayTime := now.In(domain.LoadTimezoneCached(displayTZ)).Format(time.RFC3339)
	session := s.clock.EffectiveSession(now)

	safeAccounts := make([]map[string]any, 0, len(pf.AccountDetails))
	for _, a := range pf.AccountDetails {
		safeAccounts = append(safeAccounts, map[string]any{
			"broker":            a.Broker,
			"broker_label":      a.BrokerLabel,
			"account_label":     a.AccountLabel,
			"display_name":      a.DisplayName,
			"cash":              a.Cash,
			"buying_power":      a.BuyingPower,
			"liquidation_value": a.LiquidationValue,
			"capabilities":      a.Capabilities,
		})
	}

	topStocks := xray.Stocks
	if len(topStocks) > 15 {
		topStocks = topStocks[:15]
	}

	return map[string]any{
		"as_of":                displayTime,
		"as_of_utc":            now.UTC().Format(time.RFC3339),
		"display_timezone":     displayTZ,
		"market_session":       session,
		"market_session_label": domain.SessionLabel(session),
		"summary": map[string]any{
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
		},
		"accounts":           safeAccounts,
		"margins":            s.sanitizeMCPMarginsMode(ctx, isDemo),
		"holdings_count":     len(allHoldings),
		"truncated":          false,
		"holdings":           allHoldings,
		"health_check":       xray.HealthCheck,
		"fee_summary":        xray.FeeSummary,
		"performance_1m":     s.mcpPerformanceSummaryMode(ctx, "1m", isDemo),
		"performance_ytd":    s.mcpPerformanceSummaryMode(ctx, "ytd", isDemo),
		"xray_sectors":       xray.Sectors,
		"xray_top_exposures": topStocks,
		"xray_overlap_count": xray.OverlapCount,
	}, nil
}

func (s *Server) mcpTodayAssetSummaryMode(ctx context.Context, isDemo bool) (map[string]any, error) {
	pf, funds, err := s.loadAIPortfolioAndFunds(ctx, isDemo)
	if err != nil {
		return nil, fmt.Errorf("failed to load portfolio summary: %w", err)
	}
	xray := domain.ComputeXRay(pf, funds, "")
	allHoldings := s.buildEnrichedMCPHoldings(ctx, pf, funds, "", "", "weight", false, isDemo)

	now := time.Now()
	displayTZ := "Asia/Shanghai"
	if !isDemo {
		displayTZ = s.cfgMgr.Snapshot().App.DisplayTimezone
	}
	displayTime := now.In(domain.LoadTimezoneCached(displayTZ)).Format(time.RFC3339)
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

	out := map[string]any{
		"as_of":                displayTime,
		"as_of_utc":            now.UTC().Format(time.RFC3339),
		"display_timezone":     displayTZ,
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
		"margins":              s.sanitizeMCPMarginsMode(ctx, isDemo),
		"performance_1m":       s.mcpPerformanceSummaryMode(ctx, "1m", isDemo),
		"top_gainers_today":    topGainers,
		"top_losers_today":     topLosers,
		"holdings_count":       len(allHoldings),
		"holdings":             allHoldings,
	}
	if xray.HealthCheck != nil {
		out["health_score"] = xray.HealthCheck.Score
		out["health_grade"] = xray.HealthCheck.Grade
	}
	if xray.FeeSummary != nil {
		out["est_annual_etf_fee_usd"] = xray.FeeSummary.EstAnnualFeeUSD
		out["weighted_etf_expense_pct"] = xray.FeeSummary.WeightedETFExpensePct
	}
	return out, nil
}

func (s *Server) mcpHoldingsMode(ctx context.Context, symbolFilter string, brokerFilter string, sortBy string, limit int, includeTaxLots, isDemo bool) (map[string]any, error) {
	pf, funds, err := s.loadAIPortfolioAndFunds(ctx, isDemo)
	if err != nil {
		return nil, fmt.Errorf("failed to load holdings: %w", err)
	}
	rows := s.buildEnrichedMCPHoldings(ctx, pf, funds, symbolFilter, brokerFilter, sortBy, includeTaxLots, isDemo)
	totalMatched := len(rows)

	if limit <= 0 || limit > 500 {
		limit = 500
	}
	truncated := false
	if limit < len(rows) {
		rows = rows[:limit]
		truncated = true
	}

	return map[string]any{
		"total_holdings_count": pf.Count,
		"matched_count":        totalMatched,
		"count":                len(rows),
		"truncated":            truncated,
		"total_assets":         pf.TotalAssets,
		"market_value":         pf.MarketValue,
		"cash":                 pf.Cash,
		"day_change":           pf.DayChange,
		"holdings":             rows,
	}, nil
}

// mcpMetric builds a deterministic value/status envelope (inspired by calc/SPEC.md)
// so AI clients never mistake missing or negative-denominator ratios for valid numbers.
func mcpMetric(val float64, ok bool, unit, reason string) map[string]any {
	if !ok || math.IsNaN(val) || math.IsInf(val, 0) {
		return map[string]any{
			"status": "not_meaningful",
			"value":  nil,
			"unit":   unit,
			"reason": reason,
		}
	}
	return map[string]any{
		"status": "ok",
		"value":  math.Round(val*10000) / 10000,
		"unit":   unit,
	}
}

func (s *Server) mcpSymbolResearchMode(ctx context.Context, symbol string, isDemo bool) (map[string]any, error) {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return nil, fmt.Errorf("invalid US ticker symbol: %w", err)
	}
	var demoQuotes map[string]domain.Quote
	if isDemo && s.demoSvc != nil {
		demoQuotes = s.demoSvc.GetQuotes(ctx)
	}
	detail, err := s.insightSv.SymbolDetail(ctx, sym, false, isDemo, demoQuotes)
	if err != nil {
		return nil, fmt.Errorf("failed to load research detail for %s: %w", sym, err)
	}
	filings := s.insightSv.ResearchSECFilings(ctx, sym, false, isDemo)

	// Extract deterministic metric hygiene for key valuation ratios
	metricHealth := map[string]any{}
	if fundMap, ok := detail["fund"].(map[string]any); ok {
		pe := domain.Float64(domain.D(fundMap["pe"]), 4)
		if pe > 0 && pe < 10000 {
			metricHealth["pe_ttm"] = mcpMetric(pe, true, "x", "")
		} else if pe < 0 {
			metricHealth["pe_ttm"] = mcpMetric(0, false, "x", "negative_earnings")
		} else {
			metricHealth["pe_ttm"] = mcpMetric(0, false, "x", "unavailable")
		}
		pb := domain.Float64(domain.D(fundMap["pb"]), 4)
		metricHealth["pb"] = mcpMetric(pb, pb > 0, "x", "unavailable_or_negative_book")
		divy := domain.Float64(domain.D(fundMap["divy"]), 4)
		metricHealth["dividend_yield_pct"] = mcpMetric(divy, divy >= 0, "%", "unavailable")
	}

	// Attach user's current holding snapshot if held (without raw account IDs)
	var holding map[string]any
	var pf domain.PortfolioSummary
	var pfErr error
	if isDemo && s.demoSvc != nil {
		pf = s.demoSvc.PortfolioSummary(ctx)
	} else if s.engine != nil {
		pf, pfErr = s.engine.PortfolioSummaryLite(ctx)
	}
	if pfErr == nil {
		for _, p := range pf.Positions {
			if strings.EqualFold(p.Symbol, sym) {
				holding = map[string]any{
					"quantity":       p.Quantity,
					"avg_cost":       p.AvgCost,
					"market_value":   p.MarketValue,
					"unrealized_pl":  p.UnrealizedPL,
					"unrealized_pct": p.UnrealizedPct,
					"weight_pct":     p.Weight,
					"brokers":        p.Brokers,
				}
				break
			}
		}
	}

	return map[string]any{
		"symbol":        sym,
		"quote":         detail["quote"],
		"is_etf":        detail["is_etf"],
		"fund":          detail["fund"],
		"metric_health": metricHealth,
		"analyst":       detail["analyst"],
		"sec_filings":   filings,
		"holding":       holding,
	}, nil
}

func (s *Server) mcpTaxLotsAndWashSaleMode(ctx context.Context, method, symbol string, stRatePtr, ltRatePtr *float64, isDemo bool) (map[string]any, error) {
	normMethod := domain.NormalizeCostBasisMethod(method)
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym != "" {
		validSym, err := domain.ValidateSymbol(sym)
		if err != nil {
			return nil, fmt.Errorf("invalid symbol filter: %w", err)
		}
		sym = validSym
	}

	stRate := 20.0
	if stRatePtr != nil {
		if math.IsNaN(*stRatePtr) || math.IsInf(*stRatePtr, 0) || *stRatePtr < 0 || *stRatePtr > 55 {
			return nil, fmt.Errorf("invalid tax rate: short_term_rate_pct must be between 0 and 55")
		}
		stRate = *stRatePtr
	}
	ltRate := 20.0
	if ltRatePtr != nil {
		if math.IsNaN(*ltRatePtr) || math.IsInf(*ltRatePtr, 0) || *ltRatePtr < 0 || *ltRatePtr > 35 {
			return nil, fmt.Errorf("invalid tax rate: long_term_rate_pct must be between 0 and 35")
		}
		ltRate = *ltRatePtr
	}

	openLots, err := s.ledgerSvc.OpenLots(ctx, sym, "", normMethod, isDemo)
	if err != nil {
		return nil, fmt.Errorf("failed to load open tax lots: %w", err)
	}
	sanitizedLots := make([]domain.OpenTaxLot, 0, len(openLots))
	for _, lot := range openLots {
		lot.AccountID = ""
		sanitizedLots = append(sanitizedLots, lot)
	}

	harvest, err := s.labSvc.TaxHarvest(ctx, stRate, ltRate, "", isDemo)
	if err != nil {
		return nil, fmt.Errorf("failed to run tax-loss harvesting scan: %w", err)
	}
	filteredCandidates := make([]domain.TaxHarvestCandidate, 0, len(harvest.Candidates))
	for _, c := range harvest.Candidates {
		if sym != "" && !strings.EqualFold(c.Symbol, sym) {
			continue
		}
		c.AccountID = ""
		filteredCandidates = append(filteredCandidates, c)
	}
	harvest.Candidates = filteredCandidates
	harvest.CandidateCount = len(filteredCandidates)
	if sym != "" {
		var totalLoss, totalSavings, cleanSavings float64
		washFlagged := 0
		for _, c := range filteredCandidates {
			totalLoss += c.UnrealizedLoss
			totalSavings += c.EstTaxSavings
			if c.WashSaleRisk {
				washFlagged++
			} else {
				cleanSavings += c.EstTaxSavings
			}
		}
		harvest.TotalHarvestLoss = math.Round(totalLoss*100) / 100
		harvest.TotalEstSavings = math.Round(totalSavings*100) / 100
		harvest.CleanSavings = math.Round(cleanSavings*100) / 100
		harvest.WashSaleFlagged = washFlagged
	}

	return map[string]any{
		"method":          normMethod,
		"symbol_filter":   sym,
		"open_lots_count": len(sanitizedLots),
		"open_lots":       sanitizedLots,
		"tax_harvest":     harvest,
	}, nil
}

func (s *Server) mcpDividendsAndLedgerMode(ctx context.Context, symbol string, days, limit int, isDemo bool) (map[string]any, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym != "" {
		validSym, err := domain.ValidateSymbol(sym)
		if err != nil {
			return nil, fmt.Errorf("invalid symbol filter: %w", err)
		}
		sym = validSym
	}
	if days <= 0 || days > 730 {
		days = 90
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}

	pf, funds, err := s.loadAIPortfolioAndFunds(ctx, isDemo)
	if err != nil {
		return nil, fmt.Errorf("failed to load portfolio summary: %w", err)
	}
	divReport, err := s.ledgerSvc.DividendsReport(ctx, pf, funds, "", isDemo)
	if err != nil {
		return nil, fmt.Errorf("failed to compute dividends report: %w", err)
	}
	for i := range divReport.Received {
		divReport.Received[i].AccountID = ""
	}
	if sym != "" {
		rec := make([]domain.ReceivedDividendItem, 0)
		for _, r := range divReport.Received {
			if strings.EqualFold(r.Symbol, sym) {
				rec = append(rec, r)
			}
		}
		divReport.Received = rec
		up := make([]domain.UpcomingDividendItem, 0)
		for _, u := range divReport.Upcoming45D {
			if strings.EqualFold(u.Symbol, sym) {
				up = append(up, u)
			}
		}
		divReport.Upcoming45D = up
	}

	txs, err := s.ledgerSvc.Transactions(ctx, "ALL", sym, "", days, isDemo)
	if err != nil {
		return nil, fmt.Errorf("failed to load transactions: %w", err)
	}
	if len(txs) > limit {
		txs = txs[:limit]
	}
	for i := range txs {
		txs[i].AccountID = ""
	}

	return map[string]any{
		"symbol_filter":       sym,
		"lookback_days":       days,
		"dividends":           divReport,
		"transactions_count":  len(txs),
		"recent_transactions": txs,
	}, nil
}
