package domain_test

import (
	"math"
	"testing"

	"folio/internal/domain"
)

func TestHIFOvsFIFOCostBasisEngine(t *testing.T) {
	txs := []domain.BrokerTransaction{
		{
			TxID: "t1", Broker: "schwab", AccountID: "acct1", AccountLabel: "Schwab · …4402",
			TxType: "TRADE", Symbol: "NVDA", Side: "BUY", Quantity: 10, Price: 100, NetAmount: -1000,
			TradeDate: "2026-01-05", TxTime: "2026-01-05T15:00:00Z",
		},
		{
			TxID: "t2", Broker: "schwab", AccountID: "acct1", AccountLabel: "Schwab · …4402",
			TxType: "TRADE", Symbol: "NVDA", Side: "BUY", Quantity: 10, Price: 140, NetAmount: -1400,
			TradeDate: "2026-02-01", TxTime: "2026-02-01T15:00:00Z",
		},
		{
			TxID: "t3", Broker: "schwab", AccountID: "acct1", AccountLabel: "Schwab · …4402",
			TxType: "TRADE", Symbol: "NVDA", Side: "BUY", Quantity: 5, Price: 120, NetAmount: -600,
			TradeDate: "2026-03-01", TxTime: "2026-03-01T15:00:00Z",
		},
		{
			TxID: "t4", Broker: "schwab", AccountID: "acct1", AccountLabel: "Schwab · …4402",
			TxType: "TRADE", Symbol: "NVDA", Side: "SELL", Quantity: 12.5, Price: 150, NetAmount: 1875,
			TradeDate: "2026-04-01", TxTime: "2026-04-01T15:00:00Z",
		},
	}

	// HIFO: sells 10 @ $140 + 2.5 @ $120 = cost $1,700 -> proceeds $1,875 -> realized +$175
	hifo := domain.ComputeTaxLots(txs, "hifo")
	if hifo.Summary.Method != "hifo" {
		t.Fatalf("expected method hifo, got %s", hifo.Summary.Method)
	}
	if math.Abs(hifo.Summary.TotalRealizedPL-175.0) > 0.01 {
		t.Fatalf("HIFO realized P&L got %.2f want 175.00", hifo.Summary.TotalRealizedPL)
	}
	// Remaining open lots under HIFO: 2.5 @ $120 + 10 @ $100
	if len(hifo.OpenLots) != 2 {
		t.Fatalf("expected 2 open lots, got %d", len(hifo.OpenLots))
	}
	if hifo.OpenLots[0].UnitCost != 120 || hifo.OpenLots[0].Quantity != 2.5 {
		t.Fatalf("highest remaining lot should be 2.5 @ 120, got %+v", hifo.OpenLots[0])
	}

	// Pre-trade HIFO preview for selling 4 shares at $160: consumes 2.5 @ $120 + 1.5 @ $100 = $450 cost -> $640 proceeds = +$190
	prev := domain.PreviewHIFOSell(hifo.OpenLots, "acct1", "NVDA", 4.0, 160.0)
	if math.Abs(prev.EstRealizedPL-190.0) > 0.01 {
		t.Fatalf("HIFO sell preview P&L got %.2f want 190.00", prev.EstRealizedPL)
	}

	// FIFO: sells 10 @ $100 + 2.5 @ $140 = cost $1,350 -> proceeds $1,875 -> realized +$525
	fifo := domain.ComputeTaxLots(txs, "fifo")
	if math.Abs(fifo.Summary.TotalRealizedPL-525.0) > 0.01 {
		t.Fatalf("FIFO realized P&L got %.2f want 525.00", fifo.Summary.TotalRealizedPL)
	}
}

func TestMultiBrokerOrderValidationRules(t *testing.T) {
	p := 200.0
	cash := 150.0

	// 1. Schwab rejects fractional & dollar orders
	if _, err := domain.ValidateOrderInputWithRules(domain.OrderInput{
		Symbol: "NVDA", Side: "BUY", OrderMode: "SHARES", Quantity: 0.5, OrderType: "LIMIT", Session: "NORMAL", Duration: "DAY", Price: &p,
	}, domain.BrokerOrderRules{AllowFractional: false, AllowDollarOrders: false}); err == nil {
		t.Fatal("Schwab rules must reject fractional share orders")
	}
	if _, err := domain.ValidateOrderInputWithRules(domain.OrderInput{
		Symbol: "NVDA", Side: "BUY", OrderMode: "DOLLARS", CashAmount: &cash, OrderType: "MARKET", Session: "NORMAL", Duration: "DAY",
	}, domain.BrokerOrderRules{AllowFractional: false, AllowDollarOrders: false}); err == nil {
		t.Fatal("Schwab rules must reject dollar orders")
	}

	// 2. IBKR allows fractional shares & dollar orders
	specFrac, err := domain.ValidateOrderInputWithRules(domain.OrderInput{
		Symbol: "NVDA", Side: "BUY", OrderMode: "SHARES", Quantity: 0.375, OrderType: "LIMIT", Session: "NORMAL", Duration: "DAY", Price: &p,
	}, domain.BrokerOrderRules{AllowFractional: true, AllowDollarOrders: true})
	if err != nil || specFrac.Quantity != 0.375 {
		t.Fatalf("IBKR fractional failed: spec=%+v err=%v", specFrac, err)
	}

	specDollar, err := domain.ValidateOrderInputWithRules(domain.OrderInput{
		Symbol: "NVDA", Side: "BUY", OrderMode: "DOLLARS", CashAmount: &cash, OrderType: "MARKET", Session: "NORMAL", Duration: "DAY",
	}, domain.BrokerOrderRules{AllowFractional: true, AllowDollarOrders: true})
	if err != nil || specDollar.OrderMode != "DOLLARS" || specDollar.CashAmount == nil || *specDollar.CashAmount != 150.0 {
		t.Fatalf("IBKR dollar order failed: spec=%+v err=%v", specDollar, err)
	}
}
