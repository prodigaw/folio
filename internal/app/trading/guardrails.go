package trading

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"

	"folio/internal/domain"
)

// --- Risk Guardrails & Reference Pricing ---

func rulesForAccount(acct domain.TradeAccount) domain.BrokerOrderRules {
	lbl := strings.TrimSpace(acct.BrokerLabel)
	if acct.Broker == "ibkr" && !acct.Capabilities.FractionalShares {
		lbl = "IBKR 远程 MCP"
	} else if acct.Broker == "schwab" {
		lbl = "嘉信 Trader API"
	}
	return domain.BrokerOrderRules{
		AllowFractional:   acct.Capabilities.FractionalShares,
		AllowDollarOrders: acct.Capabilities.DollarOrders,
		BrokerLabel:       lbl,
	}
}

func computeNotionalAndShares(spec domain.OrderSpec, refPrice float64) (shares float64, notional float64) {
	if spec.OrderMode == "DOLLARS" && spec.CashAmount != nil && refPrice > 0 {
		notional = math.Round(*spec.CashAmount*100) / 100
		shares = math.Round((notional/refPrice)*10000) / 10000
		return shares, notional
	}
	shares = math.Round(spec.Quantity*10000) / 10000
	notional = math.Round(shares*refPrice*100) / 100
	return shares, notional
}

func (s *Service) computeHifoSellPreview(ctx context.Context, acct domain.TradeAccount, symbol string, qty, refPrice float64) *domain.HifoSellPreview {
	var openLots []domain.OpenTaxLot
	if s.ledgerSvc != nil {
		openLots, _ = s.ledgerSvc.OpenLots(ctx, symbol, acct.AccountID, "hifo", false)
	}
	if len(openLots) == 0 {
		if held := acct.Positions[symbol]; held > 0 {
			positions, _ := s.store.GetAccountPositions(ctx)
			for _, p := range positions {
				if p.AccountID == acct.AccountID && p.Symbol == symbol {
					uc := domain.Float64(p.AvgCost, 4)
					openLots = append(openLots, domain.OpenTaxLot{
						LotID:        "pos:" + acct.AccountID + ":" + symbol,
						Broker:       acct.Broker,
						AccountID:    acct.AccountID,
						AccountLabel: acct.Account,
						Symbol:       symbol,
						OpenDate:     time.Now().UTC().AddDate(0, -3, 0).Format("2006-01-02"),
						Quantity:     domain.Float64(p.Quantity, 4),
						UnitCost:     uc,
						TotalCost:    math.Round(domain.Float64(p.Quantity, 4)*uc*100) / 100,
						Term:         "SHORT",
					})
					break
				}
			}
		}
	}
	if len(openLots) == 0 {
		return nil
	}
	prev := domain.PreviewHIFOSell(openLots, acct.AccountID, symbol, qty, refPrice)
	return &prev
}

func (s *Service) listActiveOrdersForGuardrails(ctx context.Context, acct domain.TradeAccount) ([]domain.TradeOrder, error) {
	mode := s.Mode()
	if mode == "mock" {
		return s.store.ListActiveTradeOrders(ctx, "mock", acct.AccountHash)
	}
	ad := s.adapterForBroker(acct.Broker)
	if ad == nil {
		return nil, fmt.Errorf("broker adapter %s unavailable", acct.Broker)
	}
	days := 60
	if strings.EqualFold(acct.Broker, "schwab") {
		// Schwab GTC orders remain working up to 180 calendar days.
		days = 180
	}
	bOrders, err := ad.ListOrders(ctx, acct.AccountHash, days, "")
	if err != nil {
		return nil, mapBrokerErr(acct.Broker, err)
	}
	orders := make([]domain.TradeOrder, 0, len(bOrders))
	for _, o := range bOrders {
		if domain.IsOrderActive(o.Status) {
			orders = append(orders, o)
		}
	}
	if mode == "dry_run" {
		dryActive, dErr := s.store.ListActiveTradeOrders(ctx, "dry_run", acct.AccountHash)
		if dErr != nil {
			return nil, dErr
		}
		orders = append(orders, dryActive...)
	} else if mode == "live" && s.store != nil {
		localActive, lErr := s.store.ListActiveTradeOrders(ctx, "live", acct.AccountHash)
		if lErr != nil {
			return nil, lErr
		}
		seenIDs := make(map[string]struct{}, len(orders)*2)
		for _, o := range orders {
			if o.OrderID != "" {
				seenIDs[o.OrderID] = struct{}{}
			}
			if o.BrokerOrderID != "" {
				seenIDs[o.BrokerOrderID] = struct{}{}
			}
		}
		for _, lo := range localActive {
			st := strings.ToUpper(strings.TrimSpace(lo.Status))
			if st != "PENDING_SUBMIT" && st != "SUBMIT_UNKNOWN" {
				continue
			}
			if _, ok := seenIDs[lo.OrderID]; ok {
				continue
			}
			if lo.BrokerOrderID != "" {
				if _, ok := seenIDs[lo.BrokerOrderID]; ok {
					continue
				}
			}
			orders = append(orders, lo)
		}
	}
	return orders, nil
}

func (s *Service) enforceRiskGuardrails(ctx context.Context, acct domain.TradeAccount, spec domain.OrderSpec, estShares, estNotional float64, isReplace bool) error {
	tcfg := s.cfgMgr.Current().Trading
	if tcfg.MaxOrderNotional > 0 && estNotional > tcfg.MaxOrderNotional {
		return &TradeError{
			Status:  400,
			Code:    "notional_limit_exceeded",
			Message: fmt.Sprintf("预估委托金额 $%.2f 超出单笔风控上限 $%.2f", estNotional, tcfg.MaxOrderNotional),
		}
	}

	orders, listErr := s.listActiveOrdersForGuardrails(ctx, acct)
	if listErr != nil {
		// Fail-closed: never place live/simulated risk orders without verifying active open orders
		return &TradeError{
			Status:  503,
			Code:    "open_orders_unavailable",
			Message: "无法核验账户在途挂单状态，出于风控已拦截下单",
		}
	}

	if spec.Side == "SELL" {
		held := acct.Positions[spec.Symbol]
		reserved := 0.0
		for _, o := range orders {
			if o.Symbol == spec.Symbol && o.Side == "SELL" && o.OrderID != spec.ReplaceOrderID {
				rem := o.RemainingQuantity
				if rem <= 0 {
					rem = o.Quantity
				}
				reserved += rem
			}
		}
		available := held - reserved
		if estShares > available+1e-6 {
			return &TradeError{
				Status:  400,
				Code:    "insufficient_shares",
				Message: fmt.Sprintf("账户 %s 可卖 %s 股数不足（持有 %.4f，在途卖单占用 %.4f，可用 %.4f，禁止做空）", acct.Account, spec.Symbol, held, reserved, math.Max(0, available)),
			}
		}
	}

	if spec.Side == "BUY" {
		reservedBuy := 0.0
		unstagedBuy := 0.0
		prevNotional := 0.0
		prevStatus := ""
		var quoteCache map[string]domain.Quote
		needQuoteSyms := make([]string, 0, len(orders))
		needSeen := make(map[string]bool, len(orders))
		for _, o := range orders {
			if o.Side != "BUY" || (o.CashAmount != nil && *o.CashAmount > 0) || (o.Price != nil && *o.Price > 0) || (o.StopPrice != nil && *o.StopPrice > 0) {
				continue
			}
			u := strings.ToUpper(strings.TrimSpace(o.Symbol))
			if u != "" && !needSeen[u] {
				needSeen[u] = true
				needQuoteSyms = append(needQuoteSyms, u)
			}
		}
		quoteFor := func(sym string) float64 {
			if quoteCache == nil && s.store != nil && len(needQuoteSyms) > 0 {
				quoteCache, _ = s.store.GetQuotesBySymbols(ctx, needQuoteSyms, false)
			}
			if q, ok := quoteCache[strings.ToUpper(strings.TrimSpace(sym))]; ok && q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
				return domain.Float64(*q.LastPrice, 4)
			}
			return 0
		}
		orderNotional := func(o domain.TradeOrder) float64 {
			if o.CashAmount != nil && *o.CashAmount > 0 {
				if o.Quantity > 0 && o.RemainingQuantity >= 0 && o.RemainingQuantity < o.Quantity {
					return *o.CashAmount * (o.RemainingQuantity / o.Quantity)
				}
				return *o.CashAmount
			}
			rem := o.RemainingQuantity
			if rem <= 0 {
				rem = o.Quantity
			}
			px := 0.0
			if o.Price != nil && *o.Price > 0 {
				px = *o.Price
			} else if o.StopPrice != nil && *o.StopPrice > 0 {
				px = *o.StopPrice
			} else {
				px = quoteFor(o.Symbol)
			}
			return rem * px
		}
		for _, o := range orders {
			if o.Side != "BUY" {
				continue
			}
			n := orderNotional(o)
			if isReplace && spec.ReplaceOrderID != "" && o.OrderID == spec.ReplaceOrderID {
				prevNotional = n
				prevStatus = o.Status
				continue
			}
			reservedBuy += n
			if strings.EqualFold(o.Status, "AWAITING_MANUAL_REVIEW") {
				unstagedBuy += n
			}
		}
		if isReplace && prevNotional == 0 && spec.ReplaceOrderID != "" {
			if prev, ok, _ := s.store.GetTradeOrder(ctx, spec.ReplaceOrderID); ok && prev.Side == "BUY" && prev.AccountID == acct.AccountHash && domain.IsOrderActive(prev.Status) {
				prevNotional = orderNotional(prev)
				prevStatus = prev.Status
			}
		}

		mode := s.Mode()
		neededNotional := estNotional
		effectiveReserved := reservedBuy
		availBP := math.Max(0, acct.BuyingPower-reservedBuy)
		if mode == "live" {
			// In live mode broker BuyingPower already reflects open working orders;
			// only unstaged AWAITING_MANUAL_REVIEW drafts have not yet reduced broker BP.
			effectiveReserved = unstagedBuy
			availBP = math.Max(0, acct.BuyingPower-unstagedBuy)
			if isReplace && !strings.EqualFold(prevStatus, "AWAITING_MANUAL_REVIEW") {
				neededNotional = math.Max(0, estNotional-prevNotional)
			}
		}
		// In mock/dry_run mode working LIMIT orders do not decrement acct.BuyingPower,
		// and the replaced order was already excluded from reservedBuy above, so do NOT subtract prevNotional again.
		if neededNotional > 0 {
			if acct.BuyingPower <= 0 || neededNotional*1.05 > availBP {
				return &TradeError{
					Status:  400,
					Code:    "insufficient_buying_power",
					Message: fmt.Sprintf("预估需购买力（含 5%% 缓冲）$%.2f 超出账户剩余可用购买力 $%.2f（总额度 $%.2f，在途买单占用 $%.2f）", neededNotional*1.05, availBP, acct.BuyingPower, effectiveReserved),
				}
			}
		}
	}
	return nil
}

func (s *Service) isQuoteFreshForLiveTrade(q domain.Quote) bool {
	if s.Mode() != "live" {
		return true
	}
	if strings.TrimSpace(q.AsOf) == "" {
		return false
	}
	var parsed time.Time
	var err error
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		parsed, err = time.Parse(layout, strings.TrimSpace(q.AsOf))
		if err == nil {
			break
		}
	}
	if err != nil {
		return false
	}
	sess := s.clock.EffectiveSession(time.Now())
	maxAge := 24 * time.Hour
	if sess == "regular" || sess == "pre" || sess == "post" {
		maxAge = 15 * time.Minute
	}
	return time.Since(parsed) <= maxAge
}

func (s *Service) referencePrice(ctx context.Context, spec domain.OrderSpec) (float64, error) {
	if spec.Price != nil && *spec.Price > 0 {
		return *spec.Price, nil
	}
	if spec.StopPrice != nil && *spec.StopPrice > 0 {
		return *spec.StopPrice, nil
	}
	if q, ok, _ := s.store.GetQuote(ctx, spec.Symbol); ok && q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) && s.isQuoteFreshForLiveTrade(q) {
		return domain.Float64(*q.LastPrice, 4), nil
	}
	s.quoteSvc.Refresh(ctx, []string{spec.Symbol}, true)
	if q, ok, _ := s.store.GetQuote(ctx, spec.Symbol); ok && q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
		if !s.isQuoteFreshForLiveTrade(q) {
			return 0, &TradeError{Status: 400, Code: "stale_quote", Message: fmt.Sprintf("%s 实时行情已过期，请刷新行情或改用限价单", spec.Symbol)}
		}
		return domain.Float64(*q.LastPrice, 4), nil
	}
	return 0, &TradeError{Status: 400, Code: "no_reference_price", Message: fmt.Sprintf("无法获取 %s 的参考报价，请改用限价单", spec.Symbol)}
}
