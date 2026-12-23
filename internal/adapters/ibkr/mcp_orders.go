package ibkr

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"folio/internal/broker"
	"folio/internal/domain"
	"golang.org/x/sync/errgroup"
)

func (c *Client) listOrdersMCP(ctx context.Context, statusFilter string) ([]domain.TradeOrder, error) {
	isAutonomous := false
	if ts, err := c.LoadMCPTokens(ctx); err == nil && strings.EqualFold(ts.FlowType, "AUTONOMOUS") {
		isAutonomous = true
	}

	var raw, instRaw json.RawMessage
	var err, iErr error
	var g errgroup.Group
	g.Go(func() error {
		raw, err = c.callMCPTool(ctx, "get_account_orders", map[string]any{"show_completed": true})
		return nil
	})
	g.Go(func() error {
		instRaw, iErr = c.callMCPTool(ctx, "get_order_instructions", nil)
		return nil
	})
	_ = g.Wait()
	if err != nil {
		return nil, err
	}
	var resp struct {
		Orders []map[string]any `json:"orders"`
	}
	if err := decodeJSONUseNumber(raw, &resp); err != nil {
		return nil, err
	}
	wantStatus := strings.ToUpper(strings.TrimSpace(statusFilter))
	seen := map[string]bool{}
	out := make([]domain.TradeOrder, 0, len(resp.Orders))
	for _, r := range resp.Orders {
		if !isAllowedEquityAssetClass(extractAssetClass(r)) {
			continue
		}
		oid := strOr(r, "order_id")
		if oid == "" {
			oid = strOr(r, "orderId")
		}
		if oid != "" {
			seen[oid] = true
		}
		st := mapIBKRStatus(strOr(r, "status"))
		if st == "" {
			st = mapIBKRStatus(strOr(r, "order_status"))
		}
		if wantStatus != "" && !strings.EqualFold(st, wantStatus) {
			continue
		}
		qty := domain.Float64(domain.D(r["size"]), 4)
		if qty == 0 {
			qty = domain.Float64(domain.D(r["totalSize"]), 4)
		}
		filled := domain.Float64(domain.D(r["filled_quantity"]), 4)
		if filled == 0 {
			filled = domain.Float64(domain.D(r["filledQuantity"]), 4)
		}
		rem := math.Max(0, qty-filled)
		var pPtr, spPtr, avgFillPtr *float64
		if p := domain.D(r["limit_price"]); p.GreaterThan(domain.Zero) {
			pPtr = domain.Float64Ptr(&p, 4)
		} else if p := domain.D(r["price"]); p.GreaterThan(domain.Zero) {
			pPtr = domain.Float64Ptr(&p, 4)
		}
		if sp := domain.D(r["stop_price"]); sp.GreaterThan(domain.Zero) {
			spPtr = domain.Float64Ptr(&sp, 4)
		}
		if ap := domain.D(r["avg_price"]); ap.GreaterThan(domain.Zero) {
			avgFillPtr = domain.Float64Ptr(&ap, 4)
		} else if ap := domain.D(r["avg_fill_price"]); ap.GreaterThan(domain.Zero) {
			avgFillPtr = domain.Float64Ptr(&ap, 4)
		} else if ap := domain.D(r["avgPrice"]); ap.GreaterThan(domain.Zero) {
			avgFillPtr = domain.Float64Ptr(&ap, 4)
		}
		isAct := domain.IsOrderActive(st)
		sym := strings.ToUpper(strOr(r, "symbol"))
		if sym == "" {
			sym = strings.ToUpper(strOr(r, "ticker"))
		}
		lastExecTime := parseIBKROrderTime(
			firstNonEmptyStr(strOr(r, "filled_at"), strOr(r, "filledAt"), strOr(r, "executed_at"), strOr(r, "executedAt"), strOr(r, "execution_time"), strOr(r, "last_execution_time"), strOr(r, "lastExecutionTime")),
			firstNonNil(r["filled_at_r"], r["last_execution_time_r"], r["lastExecutionTime_r"]),
		)
		enteredTime := parseIBKROrderTime(
			firstNonEmptyStr(strOr(r, "created_at"), strOr(r, "createdAt"), strOr(r, "entered_at"), strOr(r, "entered_time"), strOr(r, "submitted_at"), strOr(r, "timestamp")),
			firstNonNil(r["created_at_r"], r["entered_at_r"]),
		)
		if enteredTime == "" {
			enteredTime = lastExecTime
		}
		explicitClose := parseIBKROrderTime(
			firstNonEmptyStr(strOr(r, "closed_at"), strOr(r, "closedAt"), strOr(r, "close_time"), strOr(r, "closeTime")),
			firstNonNil(r["closed_at_r"], r["close_time_r"]),
		)
		updatedTime := parseIBKROrderTime(firstNonEmptyStr(strOr(r, "updated_at"), strOr(r, "updatedAt")), r["updated_at_r"])
		filledTime := ""
		if st == "FILLED" || filled > 0 {
			filledTime = firstNonEmptyStr(lastExecTime, explicitClose)
			if filledTime == "" && st == "FILLED" {
				filledTime = updatedTime
			}
		}
		closeTime := explicitClose
		if !isAct && closeTime == "" {
			closeTime = firstNonEmptyStr(filledTime, updatedTime, lastExecTime)
		}
		out = append(out, domain.TradeOrder{
			OrderID:           oid,
			BrokerOrderID:     oid,
			Broker:            "ibkr",
			AccountID:         MCPPrimaryAccountID,
			Account:           MCPPrimaryAccountLbl,
			Symbol:            sym,
			AssetType:         "EQUITY",
			Side:              strings.ToUpper(strOr(r, "side")),
			OrderType:         mapIBKROrderTypeReverse(strOr(r, "order_type")),
			OrderMode:         "SHARES",
			Session:           "NORMAL",
			Duration:          mapIBKRTIFReverse(firstNonEmptyStr(strOr(r, "tif"), strOr(r, "time_in_force"))),
			Quantity:          qty,
			FilledQuantity:    filled,
			RemainingQuantity: rem,
			Price:             pPtr,
			StopPrice:         spPtr,
			AvgFillPrice:      avgFillPtr,
			Status:            st,
			StatusLabel:       domain.OrderStatusLabel(st),
			Mode:              "live",
			Editable:          isAct && isAutonomous,
			Cancelable:        isAct,
			EnteredTime:       enteredTime,
			FilledTime:        filledTime,
			CloseTime:         closeTime,
		})
	}

	// Also merge staged AI Order Instructions (fetched concurrently above)
	if iErr == nil {
		for _, inst := range parseOrderInstructionsMCP(instRaw) {
			if wantStatus != "" && !strings.EqualFold(inst.Status, wantStatus) {
				continue
			}
			if inst.OrderID != "" && seen[inst.OrderID] {
				continue
			}
			if inst.OrderID != "" {
				seen[inst.OrderID] = true
			}
			out = append(out, inst)
		}
	}
	return out, nil
}

func parseOrderInstructionsMCP(raw json.RawMessage) []domain.TradeOrder {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil
	}
	var rows []map[string]any
	if trimmed[0] == '[' {
		_ = decodeJSONUseNumber(trimmed, &rows)
	} else {
		var env map[string]any
		if decodeJSONUseNumber(trimmed, &env) == nil {
			for _, key := range []string{"order_instructions", "instructions", "results", "items", "data"} {
				if arr, ok := env[key].([]any); ok {
					for _, it := range arr {
						if m, ok := it.(map[string]any); ok {
							rows = append(rows, m)
						}
					}
					if len(rows) > 0 {
						break
					}
				}
			}
		}
	}

	out := make([]domain.TradeOrder, 0, len(rows))
	for _, r := range rows {
		if !isAllowedEquityAssetClass(extractAssetClass(r)) {
			continue
		}
		id := strOr(r, "id")
		if id == "" {
			id = strOr(r, "instruction_id")
		}
		if id == "" {
			continue
		}
		sym := strings.ToUpper(strOr(r, "symbol"))
		if sym == "" {
			sym = strings.ToUpper(strOr(r, "ticker"))
		}
		if sym == "" {
			if ct, ok := r["contract"].(map[string]any); ok {
				sym = strings.ToUpper(strOr(ct, "symbol"))
			}
		}
		side := strings.ToUpper(strOr(r, "side"))
		ot := mapIBKROrderTypeReverse(strOr(r, "order_type"))
		tif := mapIBKRTIFReverse(firstNonEmptyStr(strOr(r, "time_in_force"), strOr(r, "tif")))
		qty := domain.Float64(domain.D(r["quantity"]), 4)
		if qty == 0 {
			qty = domain.Float64(domain.D(r["size"]), 4)
		}
		var pPtr *float64
		if p := domain.D(r["limit_price"]); p.GreaterThan(domain.Zero) {
			pPtr = domain.Float64Ptr(&p, 4)
		} else if p := domain.D(r["price"]); p.GreaterThan(domain.Zero) {
			pPtr = domain.Float64Ptr(&p, 4)
		}
		entered := parseIBKROrderTime(
			firstNonEmptyStr(strOr(r, "created_at"), strOr(r, "createdAt"), strOr(r, "timestamp")),
			r["created_at_r"],
		)
		if entered == "" {
			entered = time.Now().UTC().Format(time.RFC3339)
		}
		desc := "IBKR AI 委托草稿（需在 IBKR 客户端确认后生效）"
		if deepURL := strOr(r, "url"); deepURL != "" {
			desc = desc + " " + deepURL
		}
		out = append(out, domain.TradeOrder{
			OrderID:           id,
			BrokerOrderID:     id,
			Broker:            "ibkr",
			AccountID:         MCPPrimaryAccountID,
			Account:           MCPPrimaryAccountLbl,
			Symbol:            sym,
			AssetType:         "EQUITY",
			Side:              side,
			OrderType:         ot,
			OrderMode:         "SHARES",
			Session:           "NORMAL",
			Duration:          tif,
			Quantity:          qty,
			RemainingQuantity: qty,
			Price:             pPtr,
			Status:            "AWAITING_MANUAL_REVIEW",
			StatusLabel:       domain.OrderStatusLabel("AWAITING_MANUAL_REVIEW"),
			StatusDescription: desc,
			Mode:              "live",
			Editable:          false,
			Cancelable:        true,
			EnteredTime:       entered,
		})
	}
	return out
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

type mcpContractEntry struct {
	UnderlyingContractID any    `json:"underlying_contract_id"`
	ContractID           any    `json:"contract_id"`
	Symbol               string `json:"symbol"`
	Exchange             string `json:"exchange"`
	CountryCode          string `json:"country_code"`
	AssetClass           string `json:"asset_class"`
	Sections             []struct {
		SecurityType string `json:"security_type"`
	} `json:"sections"`
}

func (e mcpContractEntry) hasSTK() bool {
	if strings.EqualFold(e.AssetClass, "STK") || strings.EqualFold(e.AssetClass, "ETF") {
		return true
	}
	for _, sec := range e.Sections {
		if strings.EqualFold(sec.SecurityType, "STK") || strings.EqualFold(sec.SecurityType, "ETF") {
			return true
		}
	}
	return len(e.Sections) == 0 && e.AssetClass == ""
}

func (e mcpContractEntry) numericID() int64 {
	for _, cand := range []any{e.UnderlyingContractID, e.ContractID} {
		rawID := strings.TrimSpace(fmt.Sprint(cand))
		if rawID == "" || rawID == "<nil>" || rawID == "0" {
			continue
		}
		if idNum, err := strconv.ParseInt(rawID, 10, 64); err == nil && idNum > 0 {
			return idNum
		}
	}
	return 0
}

func (c *Client) resolveContractIDMCP(ctx context.Context, symbol string) (string, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	normSym := normalizeIBKRSymbol(sym)
	if normSym == "" {
		return "", &APIError{Status: http.StatusBadRequest, Message: fmt.Sprintf("无效的美股标的代码 %q", symbol)}
	}
	c.conidMu.RLock()
	if id, ok := c.conids[normSym]; ok && id > 0 {
		c.conidMu.RUnlock()
		return strconv.FormatInt(id, 10), nil
	}
	c.conidMu.RUnlock()

	raw, err := c.callMCPTool(ctx, "search_contracts", map[string]any{"query": sym})
	if err != nil {
		return "", err
	}
	var resp struct {
		Results   []mcpContractEntry `json:"results"`
		Contracts []mcpContractEntry `json:"contracts"`
	}
	if err := decodeJSONUseNumber(raw, &resp); err != nil {
		return "", &APIError{Status: http.StatusBadRequest, Message: fmt.Sprintf("解析 IBKR MCP 合约搜索结果失败 (%s): %v", sym, err)}
	}
	entries := resp.Results
	if len(entries) == 0 {
		entries = resp.Contracts
	}
	if len(entries) == 0 {
		return "", &APIError{Status: http.StatusBadRequest, Message: fmt.Sprintf("未在 IBKR MCP 合约库找到标的 %s", sym)}
	}

	bestScore := -1
	var bestID int64
	for _, ct := range entries {
		if normalizeIBKRSymbol(ct.Symbol) != normSym {
			continue
		}
		if !ct.hasSTK() {
			continue
		}
		id := ct.numericID()
		if id <= 0 {
			continue
		}
		score := 150
		if strings.EqualFold(strings.TrimSpace(ct.CountryCode), "US") {
			score += 30
		}
		switch strings.ToUpper(strings.TrimSpace(ct.Exchange)) {
		case "NASDAQ", "NYSE", "ARCA", "AMEX", "BATS", "IEX":
			score += 10
		}
		if score > bestScore {
			bestScore = score
			bestID = id
		}
	}
	if bestID <= 0 {
		return "", &APIError{Status: http.StatusBadRequest, Message: fmt.Sprintf("IBKR MCP 合约库未找到与 %s 精确匹配的现货美股标的（已拒绝模糊匹配）", sym)}
	}
	c.conidMu.Lock()
	c.conids[normSym] = bestID
	c.conidMu.Unlock()
	return strconv.FormatInt(bestID, 10), nil
}

func (c *Client) previewOrderMCP(ctx context.Context, spec domain.OrderSpec) (broker.BrokerPreview, error) {
	if spec.OrderMode == "DOLLARS" || spec.Quantity < 1 || math.Abs(spec.Quantity-math.Round(spec.Quantity)) > 1e-6 {
		return broker.BrokerPreview{
			Rejects: []string{"IBKR 远程 MCP 模式仅支持 >=1 的整股委托，不支持碎股或按金额下单（官方规则仅允许整股）；如需自动碎股下单请切换至本地 Client Portal Gateway"},
		}, nil
	}
	ft, err := c.cachedFlowTypeMCP(ctx)
	if err != nil {
		return broker.BrokerPreview{}, err
	}
	if !strings.EqualFold(ft, "AUTONOMOUS") {
		if spec.OrderType != "MARKET" && spec.OrderType != "LIMIT" {
			return broker.BrokerPreview{
				Rejects: []string{"IBKR MCP 审核模式（REVIEW_AND_APPROVE）仅支持市价单（MARKET）与限价单（LIMIT），暂不支持止损类委托"},
			}, nil
		}
		if _, err := c.resolveContractIDMCP(ctx, spec.Symbol); err != nil {
			return broker.BrokerPreview{}, err
		}
		return broker.BrokerPreview{
			Warnings: []string{"当前 IBKR MCP 处于 REVIEW_AND_APPROVE 审核模式：提交后将在 IBKR 客户端生成 AI Instruction 草稿指令，需手动确认后才会成交"},
		}, nil
	}
	if spec.Duration == "GOOD_TILL_CANCEL" || spec.Duration == "GTC" {
		return broker.BrokerPreview{
			Rejects: []string{"IBKR MCP 自动下单模式仅支持当日有效（DAY），暂不支持撤前有效（GTC）"},
		}, nil
	}
	conID, err := c.resolveContractIDMCP(ctx, spec.Symbol)
	if err != nil {
		return broker.BrokerPreview{}, err
	}
	args := map[string]any{
		"contract_id_ex": conID,
		"side":           strings.ToUpper(spec.Side),
		"order_type":     strings.ToUpper(spec.OrderType),
		"tif":            "DAY",
		"size":           math.Round(spec.Quantity),
		"outside_rth":    spec.Session != "NORMAL",
	}
	if spec.Price != nil && (spec.OrderType == "LIMIT" || spec.OrderType == "STOP_LIMIT") {
		args["limit_price"] = *spec.Price
	}
	if spec.StopPrice != nil && (spec.OrderType == "STOP" || spec.OrderType == "STOP_LIMIT") {
		args["stop_price"] = *spec.StopPrice
	}
	raw, err := c.callMCPTool(ctx, "preview_order", args)
	if err != nil {
		return broker.BrokerPreview{}, err
	}
	var out struct {
		Commission any `json:"commission"`
		Warnings   []struct {
			Text string `json:"text"`
		} `json:"warnings"`
		Errors []struct {
			Text string `json:"text"`
		} `json:"errors"`
	}
	_ = json.Unmarshal(raw, &out)
	var prev broker.BrokerPreview
	if comm, ok := domain.ParseDecimal(out.Commission); ok {
		prev.EstimatedCommission = domain.Float64(comm.Abs(), 2)
	}
	for _, w := range out.Warnings {
		if w.Text != "" {
			prev.Warnings = append(prev.Warnings, w.Text)
		}
	}
	for _, e := range out.Errors {
		if e.Text != "" {
			prev.Rejects = append(prev.Rejects, e.Text)
		}
	}
	return prev, nil
}

func (c *Client) placeOrderMCP(ctx context.Context, spec domain.OrderSpec) (string, string, error) {
	if spec.OrderMode == "DOLLARS" || spec.Quantity < 1 || math.Abs(spec.Quantity-math.Round(spec.Quantity)) > 1e-6 {
		return "", "", &APIError{Status: http.StatusBadRequest, Message: "IBKR 远程 MCP 模式仅支持 >=1 的整股委托，不支持碎股或按金额下单（官方规则仅允许整股）"}
	}
	conID, err := c.resolveContractIDMCP(ctx, spec.Symbol)
	if err != nil {
		return "", "", err
	}
	ft, err := c.cachedFlowTypeMCP(ctx)
	if err != nil {
		return "", "", err
	}
	if !strings.EqualFold(ft, "AUTONOMOUS") {
		if spec.OrderType != "MARKET" && spec.OrderType != "LIMIT" {
			return "", "", &APIError{Status: http.StatusBadRequest, Message: "IBKR MCP 审核模式（REVIEW_AND_APPROVE）仅支持市价单（MARKET）与限价单（LIMIT）"}
		}
		args := map[string]any{
			"contract_id_ex": conID,
			"side":           strings.ToUpper(spec.Side),
			"quantity":       math.Round(spec.Quantity),
			"order_type":     strings.ToUpper(spec.OrderType),
			"time_in_force":  "DAY",
		}
		if spec.Duration == "GOOD_TILL_CANCEL" || spec.Duration == "GTC" {
			args["time_in_force"] = "GTC"
		}
		if spec.Price != nil && spec.OrderType == "LIMIT" {
			args["limit_price"] = *spec.Price
		}
		raw, err := c.callMCPTool(ctx, "create_order_instruction", args)
		if err != nil {
			return "", "", err
		}
		var out map[string]any
		_ = decodeJSONUseNumber(raw, &out)
		instID := firstNonEmptyStr(strOr(out, "id"), strOr(out, "instruction_id"))
		if instID == "" {
			if nested, ok := out["instruction"].(map[string]any); ok {
				instID = firstNonEmptyStr(strOr(nested, "id"), strOr(nested, "instruction_id"))
			}
		}
		if instID == "" {
			return "", "", &APIError{Status: http.StatusBadGateway, Message: "IBKR MCP create_order_instruction 未返回有效的委托草稿 ID，请核对 IBKR 客户端状态后重试"}
		}
		if deepURL := strOr(out, "url"); deepURL != "" && c.store != nil {
			c.store.AddSystemEvent(ctx, "info", "trade", fmt.Sprintf("IBKR MCP 已生成待审核委托草稿 (%s %s %.0f 股)，请在 IBKR 确认: %s", spec.Side, spec.Symbol, spec.Quantity, deepURL), out)
		}
		return instID, "AWAITING_MANUAL_REVIEW", nil
	}

	if spec.Duration == "GOOD_TILL_CANCEL" || spec.Duration == "GTC" {
		return "", "", &APIError{Status: http.StatusBadRequest, Message: "IBKR MCP 自动下单模式仅支持当日有效（DAY），暂不支持撤前有效（GTC）"}
	}
	args := map[string]any{
		"contract_id_ex": conID,
		"side":           strings.ToUpper(spec.Side),
		"order_type":     strings.ToUpper(spec.OrderType),
		"tif":            "DAY",
		"size":           math.Round(spec.Quantity),
		"outside_rth":    spec.Session != "NORMAL",
	}
	if spec.Price != nil && (spec.OrderType == "LIMIT" || spec.OrderType == "STOP_LIMIT") {
		args["limit_price"] = *spec.Price
	}
	if spec.StopPrice != nil && (spec.OrderType == "STOP" || spec.OrderType == "STOP_LIMIT") {
		args["stop_price"] = *spec.StopPrice
	}
	raw, err := c.callMCPTool(ctx, "submit_order", args)
	if err != nil {
		return "", "", err
	}
	var out map[string]any
	_ = decodeJSONUseNumber(raw, &out)
	oid := firstNonEmptyStr(strOr(out, "order_id"), strOr(out, "orderId"))
	if oid == "" {
		return "", "", &APIError{Status: http.StatusBadGateway, Message: "IBKR MCP submit_order 未返回有效的 order_id，请核对 IBKR 委托状态后重试"}
	}
	st := mapIBKRStatus(firstNonEmptyStr(strOr(out, "order_status"), strOr(out, "status")))
	if st == "" {
		st = "ACCEPTED"
	}
	return oid, st, nil
}

func (c *Client) replaceOrderMCP(ctx context.Context, orderID string, spec domain.OrderSpec) (string, error) {
	if spec.OrderMode == "DOLLARS" || spec.Quantity < 1 || math.Abs(spec.Quantity-math.Round(spec.Quantity)) > 1e-6 {
		return "", &APIError{Status: http.StatusBadRequest, Message: "IBKR 远程 MCP 模式仅支持 >=1 的整股改单，不支持碎股或按金额改单"}
	}
	ft, err := c.cachedFlowTypeMCP(ctx)
	if err != nil {
		return "", err
	}
	if !strings.EqualFold(ft, "AUTONOMOUS") {
		return "", &APIError{Status: http.StatusBadRequest, Message: "IBKR 远程 MCP 审核模式暂不支持原地改单，请撤销原委托草稿后重新提交"}
	}
	if spec.Duration == "GOOD_TILL_CANCEL" || spec.Duration == "GTC" {
		return "", &APIError{Status: http.StatusBadRequest, Message: "IBKR MCP 自动下单模式仅支持当日有效（DAY），暂不支持撤前有效（GTC）"}
	}
	conID, err := c.resolveContractIDMCP(ctx, spec.Symbol)
	if err != nil {
		return "", err
	}
	args := map[string]any{
		"order_id":       orderID,
		"contract_id_ex": conID,
		"side":           strings.ToUpper(spec.Side),
		"order_type":     strings.ToUpper(spec.OrderType),
		"tif":            "DAY",
		"size":           math.Round(spec.Quantity),
		"outside_rth":    spec.Session != "NORMAL",
	}
	if spec.Price != nil && (spec.OrderType == "LIMIT" || spec.OrderType == "STOP_LIMIT") {
		args["limit_price"] = *spec.Price
	}
	if spec.StopPrice != nil && (spec.OrderType == "STOP" || spec.OrderType == "STOP_LIMIT") {
		args["stop_price"] = *spec.StopPrice
	}
	raw, err := c.callMCPTool(ctx, "modify_order", args)
	if err != nil {
		return "", err
	}
	var out map[string]any
	_ = decodeJSONUseNumber(raw, &out)
	if nid := strOr(out, "order_id"); nid != "" {
		return nid, nil
	}
	return orderID, nil
}

func (c *Client) cancelOrderMCP(ctx context.Context, orderID string) error {
	ft, err := c.cachedFlowTypeMCP(ctx)
	if err != nil {
		return err
	}
	if !strings.EqualFold(ft, "AUTONOMOUS") {
		_, delErr := c.callMCPTool(ctx, "delete_order_instruction", map[string]any{"id": orderID})
		if delErr == nil {
			return nil
		}
		// Fallback in case the user already converted an instruction into a live working order in IBKR
		if _, cancelErr := c.callMCPTool(ctx, "cancel_order", map[string]any{"order_id": orderID}); cancelErr == nil {
			return nil
		}
		return delErr
	}
	_, err = c.callMCPTool(ctx, "cancel_order", map[string]any{"order_id": orderID})
	return err
}
