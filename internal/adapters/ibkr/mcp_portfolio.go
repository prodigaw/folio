package ibkr

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"

	"folio/internal/broker"
	"folio/internal/domain"
	"github.com/shopspring/decimal"
	"golang.org/x/sync/errgroup"
)

const ibkrFlowTypeCacheTTL = 5 * time.Minute

func (c *Client) fetchFlowTypeMCP(ctx context.Context) (string, error) {
	raw, err := c.callMCPTool(ctx, "get_flow_type", nil)
	if err != nil {
		return "", err
	}
	var out struct {
		FlowType string `json:"flow_type"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return "", err
	}
	ft := strings.TrimSpace(out.FlowType)
	if ft != "" {
		c.flowMu.Lock()
		c.flowTypeCache = ft
		c.flowTypeAt = time.Now()
		c.flowMu.Unlock()
	}
	return ft, nil
}

func (c *Client) cachedFlowTypeMCP(ctx context.Context) (string, error) {
	c.flowMu.RLock()
	if c.flowTypeCache != "" && time.Since(c.flowTypeAt) < ibkrFlowTypeCacheTTL {
		ft := c.flowTypeCache
		c.flowMu.RUnlock()
		return ft, nil
	}
	c.flowMu.RUnlock()
	return c.fetchFlowTypeMCP(ctx)
}

func (c *Client) fetchPortfolioMCP(ctx context.Context) (broker.PortfolioResult, error) {
	var res broker.PortfolioResult

	curFilter := map[string]bool{}
	for _, cur := range c.cfgMgr.Current().IBKR.Currencies {
		u := strings.ToUpper(strings.TrimSpace(cur))
		if u != "" {
			curFilter[u] = true
		}
	}
	usdOnly := len(curFilter) == 1 && curFilter["USD"]

	// Run all 3 independent MCP portfolio RPCs concurrently (cutting ~3x round-trip latency).
	var sumRaw, balRaw, posRaw json.RawMessage
	var sumErr, balErr, posErr error
	var g errgroup.Group
	g.Go(func() error {
		sumRaw, sumErr = c.callMCPTool(ctx, "get_account_summary", nil)
		return nil
	})
	g.Go(func() error {
		balRaw, balErr = c.callMCPTool(ctx, "get_account_balances", nil)
		return nil
	})
	g.Go(func() error {
		posRaw, posErr = c.callMCPTool(ctx, "get_account_positions", nil)
		return nil
	})
	_ = g.Wait()

	if sumErr != nil {
		return res, sumErr
	}
	var sum struct {
		Currency           string  `json:"currency"`
		NetLiquidation     float64 `json:"net_liquidation"`
		EquityWithLoan     float64 `json:"equity_with_loan_value"`
		BuyingPower        float64 `json:"buying_power"`
		GrossPositionValue float64 `json:"gross_position_value"`
		TotalCashValue     float64 `json:"total_cash_value"`
		AvailableFunds     float64 `json:"available_funds"`
		InitialMargin      float64 `json:"initial_margin"`
		MaintenanceMargin  float64 `json:"maintenance_margin"`
		ExcessLiquidity    float64 `json:"excess_liquidity"`
	}
	if err := json.Unmarshal(sumRaw, &sum); err != nil {
		return res, fmt.Errorf("解析 IBKR MCP 账户摘要失败: %w", err)
	}

	cashAmt := decimal.NewFromFloat(sum.TotalCashValue)
	nlvAmt := decimal.NewFromFloat(sum.NetLiquidation)
	bpAmt := decimal.NewFromFloat(sum.BuyingPower)
	maintMargin := sum.MaintenanceMargin
	baseCur := defaultCur(sum.Currency)
	cashCur := baseCur
	foundUSDRow := false

	if balErr == nil {
		var bal struct {
			Balances []struct {
				Currency            string  `json:"currency"`
				CashBalance         float64 `json:"cash_balance"`
				SettledCash         float64 `json:"settled_cash"`
				NetLiquidationValue float64 `json:"net_liquidation_value"`
			} `json:"balances"`
		}
		if json.Unmarshal(balRaw, &bal) == nil {
			targetCur := "BASE"
			if usdOnly {
				targetCur = "USD"
			}
			for _, row := range bal.Balances {
				if strings.EqualFold(row.Currency, targetCur) {
					cashAmt = decimal.NewFromFloat(row.CashBalance)
					if row.NetLiquidationValue != 0 {
						nlvAmt = decimal.NewFromFloat(row.NetLiquidationValue)
					}
					if usdOnly {
						cashCur = "USD"
						foundUSDRow = true
					}
					break
				}
			}
		}
	}
	// Never mix non-USD baseCur BuyingPower / MaintenanceMargin / cash into a USD-only record.
	if usdOnly && !strings.EqualFold(baseCur, "USD") {
		if !foundUSDRow {
			cashAmt = domain.Zero
			nlvAmt = domain.Zero
			cashCur = "USD"
		}
		bpAmt = cashAmt
		if bpAmt.IsNegative() {
			bpAmt = domain.Zero
		}
		maintMargin = 0
	}

	res.Accounts = []domain.Account{{
		ID:                  MCPPrimaryAccountID,
		Broker:              "ibkr",
		AccountNumberMasked: MCPPrimaryAccountLbl,
		DisplayName:         "IBKR MCP",
		Currency:            baseCur,
		IsActive:            true,
	}}
	res.Cash = []domain.CashBalance{{
		AccountID:        MCPPrimaryAccountID,
		Broker:           "ibkr",
		AccountLabel:     MCPPrimaryAccountLbl,
		Currency:         cashCur,
		Amount:           domain.Q2(cashAmt),
		BuyingPower:      domain.Q2(bpAmt),
		LiquidationValue: domain.Q2(nlvAmt),
		Source:           "ibkr-mcp",
	}}

	marginDebt := domain.Zero
	if cashAmt.IsNegative() {
		marginDebt = cashAmt.Abs()
	}
	acctType := "CASH"
	if maintMargin > 0 || cashAmt.IsNegative() {
		acctType = "MARGIN"
	}
	res.Margins = []domain.MarginSnapshot{{
		AccountID:      MCPPrimaryAccountID,
		AccountLabel:   MCPPrimaryAccountLbl,
		Broker:         "ibkr",
		AccountType:    acctType,
		Equity:         domain.Float64(nlvAmt, 2),
		CashBalance:    domain.Float64(cashAmt, 2),
		BuyingPower:    domain.Float64(bpAmt, 2),
		StockBP:        domain.Float64(bpAmt, 2),
		MarginBalance:  domain.Float64(marginDebt, 2),
		MaintenanceReq: math.Round(maintMargin*100) / 100,
		UpdatedAt:      time.Now().UTC().Format(time.RFC3339),
	}}

	if posErr != nil {
		return res, posErr
	}
	var posResp struct {
		Positions []struct {
			ContractID          int64   `json:"contract_id"`
			ContractDescription string  `json:"contract_description"`
			Symbol              string  `json:"symbol"`
			Position            float64 `json:"position"`
			MarketPrice         float64 `json:"market_price"`
			MarketValue         float64 `json:"market_value"`
			Currency            string  `json:"currency"`
			AveragePrice        float64 `json:"average_price"`
			AssetClass          string  `json:"asset_class"`
		} `json:"positions"`
	}
	if err := json.Unmarshal(posRaw, &posResp); err != nil {
		return res, fmt.Errorf("解析 IBKR MCP 持仓失败: %w", err)
	}

	var skippedNonCur []string
	for _, p := range posResp.Positions {
		ac := strings.ToUpper(strings.TrimSpace(p.AssetClass))
		if ac != "" && ac != "STK" && ac != "ETF" && ac != "EQUITY" {
			continue
		}
		sym := strings.ToUpper(strings.TrimSpace(p.Symbol))
		if sym == "" {
			sym = strings.ToUpper(strings.TrimSpace(p.ContractDescription))
		}
		if sym == "" {
			continue
		}
		cur := defaultCur(p.Currency)
		if len(curFilter) > 0 && !curFilter[cur] {
			skippedNonCur = append(skippedNonCur, fmt.Sprintf("%s/%s", sym, cur))
			continue
		}
		qty := domain.Q4(decimal.NewFromFloat(p.Position))
		if qty.LessThanOrEqual(domain.Zero) {
			continue
		}
		avg := domain.Q4(decimal.NewFromFloat(p.AveragePrice))
		if avg.LessThanOrEqual(domain.Zero) && p.MarketPrice > 0 {
			avg = domain.Q4(decimal.NewFromFloat(p.MarketPrice))
		}
		if p.ContractID > 0 {
			if normKey := normalizeIBKRSymbol(sym); normKey != "" {
				c.conidMu.Lock()
				c.conids[normKey] = p.ContractID
				c.conidMu.Unlock()
			}
		}
		assetType := "EQUITY"
		if ac == "ETF" || domain.IsETFDescription(p.ContractDescription) {
			assetType = "ETF"
		}
		res.Positions = append(res.Positions, domain.AccountPosition{
			AccountID:    MCPPrimaryAccountID,
			Broker:       "ibkr",
			AccountLabel: MCPPrimaryAccountLbl,
			Symbol:       sym,
			AssetType:    assetType,
			Description:  p.ContractDescription,
			Quantity:     qty,
			AvgCost:      avg,
			Currency:     cur,
			Source:       "ibkr-mcp",
		})
	}
	if len(skippedNonCur) > 0 {
		res.Warnings = append(res.Warnings, fmt.Sprintf("IBKR MCP 已过滤 %d 只非目标币种持仓（%s）以保持美股净值口径一致", len(skippedNonCur), strings.Join(skippedNonCur, ", ")))
	}

	// Touch LastPingAt at most every 5 minutes (or immediately when clearing LastError)
	// to avoid unnecessary encrypted SQLite writes on every 30s portfolio poll.
	nowUnix := time.Now().Unix()
	c.tokenMu.Lock()
	if latest, lErr := c.LoadMCPTokens(ctx); lErr == nil && latest.RefreshToken != "" && (latest.LastError != "" || nowUnix-latest.LastPingAt >= 300) {
		latest.LastPingAt = nowUnix
		latest.LastError = ""
		saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		_ = c.SaveMCPTokens(saveCtx, latest)
		cancel()
	}
	c.tokenMu.Unlock()

	return res, nil
}

func (c *Client) fetchTransactionsMCP(ctx context.Context, accountID string) ([]domain.BrokerTransaction, error) {
	raw, err := c.callMCPTool(ctx, "get_account_trades", nil)
	if err != nil {
		return nil, err
	}
	var resp struct {
		Trades []map[string]any `json:"trades"`
	}
	if err := decodeJSONUseNumber(raw, &resp); err != nil {
		return nil, err
	}
	acctID := accountID
	if acctID == "" {
		acctID = MCPPrimaryAccountID
	}
	curFilter := map[string]bool{}
	for _, cur := range c.cfgMgr.Current().IBKR.Currencies {
		if u := strings.ToUpper(strings.TrimSpace(cur)); u != "" {
			curFilter[u] = true
		}
	}
	out := make([]domain.BrokerTransaction, 0, len(resp.Trades))
	for _, r := range resp.Trades {
		execID := strOr(r, "execution_id")
		if execID == "" {
			execID = strOr(r, "trade_id")
		}
		if execID == "" {
			continue
		}
		ac := extractAssetClass(r)
		if !isAllowedEquityAssetClass(ac) {
			continue
		}
		cur := defaultCur(strOr(r, "currency"))
		if len(curFilter) > 0 && !curFilter[cur] {
			continue
		}
		sym := strings.ToUpper(firstNonEmptyStr(strOr(r, "symbol"), strOr(r, "ticker")))
		if sym == "" {
			continue
		}
		side := strings.ToUpper(strOr(r, "side"))
		if side == "B" || side == "BOT" {
			side = "BUY"
		} else if side == "S" || side == "SLD" {
			side = "SELL"
		}
		rawQty := domain.Float64(domain.D(r["size"]), 4)
		if rawQty == 0 {
			rawQty = domain.Float64(domain.D(r["quantity"]), 4)
		}
		qty := math.Abs(rawQty)
		if qty <= 0 {
			continue
		}
		if side == "" {
			if rawQty < 0 {
				side = "SELL"
			} else {
				side = "BUY"
			}
		}
		px := math.Abs(domain.Float64(domain.D(r["price"]), 4))
		net := domain.Float64(domain.D(r["net_amount"]), 2)
		if net == 0 && qty > 0 && px > 0 {
			net = qty * px
			if side == "BUY" {
				net = -net
			}
		}
		fees := math.Abs(domain.Float64(domain.D(r["commission"]), 2))
		txTime := strOr(r, "trade_time")
		if txTime == "" {
			txTime = time.Now().UTC().Format(time.RFC3339)
		}
		td := txTime
		if len(td) >= 10 {
			td = td[:10]
		}
		desc := firstNonEmptyStr(strOr(r, "company_name"), strOr(r, "description"))
		assetType := "EQUITY"
		if ac == "ETF" || domain.IsETFDescription(desc) {
			assetType = "ETF"
		}
		out = append(out, domain.BrokerTransaction{
			TxID:         "ibkr-mcp:" + execID,
			Broker:       "ibkr",
			AccountID:    acctID,
			AccountLabel: MCPPrimaryAccountLbl,
			TxType:       "TRADE",
			SubType:      "IBKR_MCP_EXEC",
			Symbol:       sym,
			AssetType:    assetType,
			Side:         side,
			Quantity:     qty,
			Price:        px,
			NetAmount:    math.Round(net*100) / 100,
			Fees:         math.Round(fees*100) / 100,
			Currency:     cur,
			OrderID:      firstNonEmptyStr(strOr(r, "order_id"), strOr(r, "orderId")),
			TradeDate:    td,
			TxTime:       txTime,
			Description:  desc,
		})
	}
	return out, nil
}
