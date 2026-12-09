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

func TestComputeTaxLotsSplitDeltaAndRatio(t *testing.T) {
	// Case A: Schwab SPLIT_DELTA| adds share delta to open lots while preserving total cost basis.
	deltaTxs := []domain.BrokerTransaction{
		{
			TxID: "b1", Broker: "schwab", AccountID: "acct1", AccountLabel: "Schwab · …4402",
			TxType: "TRADE", Symbol: "NVDA", Side: "BUY", Quantity: 10, Price: 1000, NetAmount: -10000,
			TradeDate: "2024-06-01", TxTime: "2024-06-01T14:00:00Z",
		},
		{
			TxID: "s1", Broker: "schwab", AccountID: "acct1", AccountLabel: "Schwab · …4402",
			TxType: "SPLIT", SubType: "SPLIT_DELTA|FORWARD", Symbol: "NVDA", Quantity: 90,
			TradeDate: "2024-06-10", TxTime: "2024-06-10T08:00:00Z",
		},
	}
	repDelta := domain.ComputeTaxLots(deltaTxs, "hifo")
	if len(repDelta.OpenLots) != 1 {
		t.Fatalf("expected 1 open lot after SPLIT_DELTA, got %d", len(repDelta.OpenLots))
	}
	lotA := repDelta.OpenLots[0]
	if math.Abs(lotA.Quantity-100) > 1e-4 || math.Abs(lotA.UnitCost-100) > 1e-4 || math.Abs(lotA.TotalCost-10000) > 0.01 {
		t.Fatalf("unexpected SPLIT_DELTA lot: %+v", lotA)
	}

	// Case B: Legacy ratio split (SubType empty, Quantity multiplier = 4) preserves cost conservation.
	ratioTxs := []domain.BrokerTransaction{
		{
			TxID: "b2", Broker: "ibkr", AccountID: "acct2", AccountLabel: "U***8801",
			TxType: "TRADE", Symbol: "AAPL", Side: "BUY", Quantity: 10, Price: 400, NetAmount: -4000,
			TradeDate: "2024-07-01", TxTime: "2024-07-01T14:00:00Z",
		},
		{
			TxID: "s2", Broker: "ibkr", AccountID: "acct2", AccountLabel: "U***8801",
			TxType: "SPLIT", SubType: "", Symbol: "AAPL", Quantity: 4,
			TradeDate: "2024-07-15", TxTime: "2024-07-15T08:00:00Z",
		},
	}
	repRatio := domain.ComputeTaxLots(ratioTxs, "hifo")
	if len(repRatio.OpenLots) != 1 {
		t.Fatalf("expected 1 open lot after ratio split, got %d", len(repRatio.OpenLots))
	}
	lotB := repRatio.OpenLots[0]
	if math.Abs(lotB.Quantity-40) > 1e-4 || math.Abs(lotB.UnitCost-100) > 1e-4 || math.Abs(lotB.TotalCost-4000) > 0.01 {
		t.Fatalf("unexpected ratio split lot: %+v", lotB)
	}
}

func TestComputeTaxLotsAverageCostConservation(t *testing.T) {
	txs := []domain.BrokerTransaction{
		{
			TxID: "b1", Broker: "schwab", AccountID: "acct1", AccountLabel: "…4402",
			TxType: "TRADE", Symbol: "MSFT", Side: "BUY", Quantity: 10, Price: 100, NetAmount: -1000,
			TradeDate: "2026-01-02", TxTime: "2026-01-02T15:00:00Z",
		},
		{
			TxID: "b2", Broker: "schwab", AccountID: "acct1", AccountLabel: "…4402",
			TxType: "TRADE", Symbol: "MSFT", Side: "BUY", Quantity: 10, Price: 200, NetAmount: -2000,
			TradeDate: "2026-01-10", TxTime: "2026-01-10T15:00:00Z",
		},
		{
			TxID: "s1", Broker: "schwab", AccountID: "acct1", AccountLabel: "…4402",
			TxType: "TRADE", Symbol: "MSFT", Side: "SELL", Quantity: 5, Price: 210, NetAmount: 1050,
			TradeDate: "2026-02-01", TxTime: "2026-02-01T15:00:00Z",
		},
		{
			TxID: "b3", Broker: "schwab", AccountID: "acct1", AccountLabel: "…4402",
			TxType: "TRADE", Symbol: "MSFT", Side: "BUY", Quantity: 15, Price: 90, NetAmount: -1350,
			TradeDate: "2026-02-15", TxTime: "2026-02-15T15:00:00Z",
		},
		{
			TxID: "s2", Broker: "schwab", AccountID: "acct1", AccountLabel: "…4402",
			TxType: "TRADE", Symbol: "MSFT", Side: "SELL", Quantity: 10, Price: 150, NetAmount: 1500,
			TradeDate: "2026-03-01", TxTime: "2026-03-01T15:00:00Z",
		},
	}

	avg := domain.ComputeTaxLots(txs, "avg")
	// Total buys = 4350; sell1 cost = 5*150=750 (+300 PL), remaining 15@150=2250;
	// buy3 +1350 -> 30@120=3600; sell2 cost = 10*120=1200 (+300 PL); total PL=600, open cost=2400.
	if math.Abs(avg.Summary.TotalRealizedPL-600.0) > 0.01 {
		t.Fatalf("avg realized P&L got %.2f want 600.00", avg.Summary.TotalRealizedPL)
	}
	openCost := 0.0
	openQty := 0.0
	for _, l := range avg.OpenLots {
		openCost += l.TotalCost
		openQty += l.Quantity
	}
	if math.Abs(openQty-20.0) > 1e-4 || math.Abs(openCost-2400.0) > 0.01 {
		t.Fatalf("avg open conservation mismatch: qty=%.4f cost=%.2f want 20 / 2400.00", openQty, openCost)
	}
}

func TestComputeTaxLotsSameDayOrderingAndUTC(t *testing.T) {
	// SELL appears before BUY in input slice, and timestamps mix +08:00 vs UTC:
	// "2026-04-01T23:00:00+08:00" == "2026-04-01T15:00:00Z", so BUY and SELL share
	// the exact UTC instant and txOrderPriority must execute BUY before SELL.
	txs := []domain.BrokerTransaction{
		{
			TxID: "sell-first-in-slice", Broker: "schwab", AccountID: "acct1", AccountLabel: "…4402",
			TxType: "TRADE", Symbol: "QQQ", Side: "SELL", Quantity: 10, Price: 120, NetAmount: 1200,
			TradeDate: "2026-04-01", TxTime: "2026-04-01T15:00:00Z",
		},
		{
			TxID: "buy-second-in-slice", Broker: "schwab", AccountID: "acct1", AccountLabel: "…4402",
			TxType: "TRADE", Symbol: "QQQ", Side: "BUY", Quantity: 10, Price: 100, NetAmount: -1000,
			TradeDate: "2026-04-01", TxTime: "2026-04-01T23:00:00+08:00",
		},
	}

	rep := domain.ComputeTaxLots(txs, "hifo")
	if len(rep.OpenLots) != 0 {
		t.Fatalf("expected all shares closed by same-instant BUY->SELL, open=%+v", rep.OpenLots)
	}
	if len(rep.RealizedTrades) != 1 {
		t.Fatalf("expected 1 realized trade, got %d", len(rep.RealizedTrades))
	}
	rt := rep.RealizedTrades[0]
	if math.Abs(rt.CostBasis-1000.0) > 0.01 || math.Abs(rt.RealizedPL-200.0) > 0.01 {
		t.Fatalf("unexpected cost/PL after UTC + priority sort: %+v", rt)
	}
}

func TestComputeTaxLots_DripReinvestDoesNotOffsetDividendsCash(t *testing.T) {
	txs := []domain.BrokerTransaction{
		{
			TxID: "div-1", Broker: "schwab", AccountID: "acct1", AccountLabel: "Schwab · …4402",
			TxType: "DIVIDEND", Symbol: "SCHD", NetAmount: 50.0,
			TradeDate: "2026-04-01", TxTime: "2026-04-01T10:00:00Z",
		},
		{
			TxID: "drip-1", Broker: "schwab", AccountID: "acct1", AccountLabel: "Schwab · …4402",
			TxType: "TRADE", Symbol: "SCHD", Side: "REINVEST", Quantity: 0.5, Price: 80.0, NetAmount: -40.0,
			TradeDate: "2026-04-01", TxTime: "2026-04-01T10:05:00Z",
		},
	}

	rep := domain.ComputeTaxLots(txs, "hifo")
	if math.Abs(rep.Summary.DividendsCash-50.0) > 0.001 {
		t.Fatalf("expected gross DividendsCash 50.00 without DRIP offset, got %.2f", rep.Summary.DividendsCash)
	}
	if len(rep.OpenLots) != 1 || math.Abs(rep.OpenLots[0].Quantity-0.5) > 0.0001 {
		t.Fatalf("expected 1 open DRIP lot of 0.5 shares, got %+v", rep.OpenLots)
	}
}

func TestComputeTaxLots_PartialWindowFeeProrationAndLeapYearTerm(t *testing.T) {
	txs := []domain.BrokerTransaction{
		// Acquired 2024-01-15 (leap year 2024 has 366 days between 2024-01-15 and 2025-01-15)
		{
			TxID: "b-leap-1", Broker: "schwab", AccountID: "acct1", AccountLabel: "…4402",
			TxType: "TRADE", Symbol: "AAPL", Side: "BUY", Quantity: 4, Price: 100, NetAmount: -400,
			TradeDate: "2024-01-15", TxTime: "2024-01-15T15:00:00Z",
		},
		// Sold 8 shares on exact 1-year anniversary (2025-01-15 = 366 days, STILL SHORT per IRS calendar year rule!)
		// Only 4 of 8 shares are covered by the history window, so Fees=$10 must pro-rate to $5.00.
		{
			TxID: "s-leap-exact", Broker: "schwab", AccountID: "acct1", AccountLabel: "…4402",
			TxType: "TRADE", Symbol: "AAPL", Side: "SELL", Quantity: 8, Price: 120, Fees: 10, NetAmount: 950,
			TradeDate: "2025-01-15", TxTime: "2025-01-15T15:00:00Z",
		},
		// Acquired 2024-01-15, sold 2025-01-16 -> strictly > 1 calendar year -> LONG
		{
			TxID: "b-leap-2", Broker: "schwab", AccountID: "acct2", AccountLabel: "…9901",
			TxType: "TRADE", Symbol: "MSFT", Side: "BUY", Quantity: 3, Price: 100.33, NetAmount: -300.99,
			TradeDate: "2024-01-15", TxTime: "2024-01-15T15:00:00Z",
		},
		{
			TxID: "b-short-2", Broker: "schwab", AccountID: "acct2", AccountLabel: "…9901",
			TxType: "TRADE", Symbol: "MSFT", Side: "BUY", Quantity: 3, Price: 100.33, NetAmount: -300.99,
			TradeDate: "2024-09-01", TxTime: "2024-09-01T15:00:00Z",
		},
		{
			TxID: "s-mixed", Broker: "schwab", AccountID: "acct2", AccountLabel: "…9901",
			TxType: "TRADE", Symbol: "MSFT", Side: "SELL", Quantity: 6, Price: 111.11, Fees: 1.01, NetAmount: 665.65,
			TradeDate: "2025-01-16", TxTime: "2025-01-16T15:00:00Z",
		},
	}

	rep := domain.ComputeTaxLots(txs, "hifo")
	if len(rep.RealizedTrades) != 2 {
		t.Fatalf("expected 2 realized trades, got %d", len(rep.RealizedTrades))
	}
	var aapl, msft domain.RealizedTrade
	for _, rt := range rep.RealizedTrades {
		if rt.Symbol == "AAPL" {
			aapl = rt
		} else if rt.Symbol == "MSFT" {
			msft = rt
		}
	}
	if aapl.Term != "SHORT" {
		t.Fatalf("exact 1-year leap-year anniversary (2024-01-15 -> 2025-01-15) must be SHORT, got %s", aapl.Term)
	}
	if math.Abs(aapl.Fees-5.0) > 0.001 {
		t.Fatalf("expected pro-rated fee 5.00 for 4/8 matched shares, got %.2f", aapl.Fees)
	}
	if msft.Term != "MIXED" {
		t.Fatalf("expected MSFT trade term MIXED (LONG + SHORT), got %s", msft.Term)
	}
	sumTerms := math.Round((rep.Summary.ShortTermPL+rep.Summary.LongTermPL)*100) / 100
	if math.Abs(sumTerms-rep.Summary.TotalRealizedPL) > 1e-6 {
		t.Fatalf("ShortTermPL (%.2f) + LongTermPL (%.2f) != TotalRealizedPL (%.2f)",
			rep.Summary.ShortTermPL, rep.Summary.LongTermPL, rep.Summary.TotalRealizedPL)
	}
}

func TestComputeTaxLots_IBKRFlexSplitDeltaFSAndRS(t *testing.T) {
	txs := []domain.BrokerTransaction{
		{
			TxID: "ibkr:buy:1", Broker: "ibkr", AccountID: "U1234567", AccountLabel: "IBKR",
			TxType: "TRADE", Symbol: "NVDA", Side: "BUY", Quantity: 2.5, Price: 1000, NetAmount: -2500,
			TradeDate: "2024-05-01", TxTime: "2024-05-01T14:00:00Z",
		},
		// 10-for-1 forward split: IBKR Flex reports delta +22.5 shares (2.5 -> 25.0 shares, $100 unit cost)
		{
			TxID: "ibkr:ca:fs1", Broker: "ibkr", AccountID: "U1234567", AccountLabel: "IBKR",
			TxType: "SPLIT", SubType: "FS", Symbol: "NVDA", Quantity: 22.5,
			TradeDate: "2024-06-10", TxTime: "2024-06-10T04:00:00Z",
		},
		// 1-for-5 reverse split: delta -20.0 shares (25.0 -> 5.0 shares, $500 unit cost)
		{
			TxID: "ibkr:ca:rs1", Broker: "ibkr", AccountID: "U1234567", AccountLabel: "IBKR",
			TxType: "SPLIT", SubType: "RS", Symbol: "NVDA", Quantity: -20.0,
			TradeDate: "2024-07-10", TxTime: "2024-07-10T04:00:00Z",
		},
	}

	rep := domain.ComputeTaxLots(txs, "hifo")
	if len(rep.OpenLots) != 1 {
		t.Fatalf("expected 1 open lot after FS+RS, got %d (%+v)", len(rep.OpenLots), rep.OpenLots)
	}
	lot := rep.OpenLots[0]
	if math.Abs(lot.Quantity-5.0) > 1e-4 {
		t.Fatalf("expected final split-adjusted quantity 5.0 (not multiplier 56.25), got %.6f", lot.Quantity)
	}
	if math.Abs(lot.UnitCost-500.0) > 0.01 || math.Abs(lot.TotalCost-2500.0) > 0.01 {
		t.Fatalf("expected preserved total cost $2500 and $500/sh unit cost, got unit=%.2f total=%.2f", lot.UnitCost, lot.TotalCost)
	}
}

func TestComputeTaxLots_ExcludesIBKRWithholdingFromDividendsCash(t *testing.T) {
	txs := []domain.BrokerTransaction{
		{
			TxID: "ibkr:div:1", Broker: "ibkr", AccountID: "U1234567",
			TxType: "DIVIDEND", SubType: "DIVIDEND", Symbol: "SCHD", NetAmount: 100.0,
			TradeDate: "2026-03-15", TxTime: "2026-03-15T12:00:00Z",
		},
		{
			TxID: "ibkr:wht:1", Broker: "ibkr", AccountID: "U1234567",
			TxType: "DIVIDEND", SubType: "WITHHOLDING_TAX", Symbol: "SCHD", NetAmount: -10.0,
			TradeDate: "2026-03-15", TxTime: "2026-03-15T12:00:01Z",
		},
		{
			TxID: "schwab:div:1", Broker: "schwab", AccountID: "S1",
			TxType: "DIVIDEND", SubType: "QUALIFIED_DIVIDEND", Symbol: "VOO", NetAmount: 50.0,
			TradeDate: "2026-03-16", TxTime: "2026-03-16T12:00:00Z",
		},
		{
			TxID: "schwab:tax:1", Broker: "schwab", AccountID: "S1",
			TxType: "TAX", SubType: "NRA_WITHHOLDING", Symbol: "VOO", NetAmount: -5.0,
			TradeDate: "2026-03-16", TxTime: "2026-03-16T12:00:01Z",
		},
	}
	rep := domain.ComputeTaxLots(txs, "hifo")
	if math.Abs(rep.Summary.DividendsCash-150.0) > 0.01 {
		t.Fatalf("expected consistent gross DividendsCash 150.00 across Schwab+IBKR, got %.2f", rep.Summary.DividendsCash)
	}
}

func TestGICSREITPriorityOverCyclicalAndHealthcare(t *testing.T) {
	cases := []string{
		"REIT - Retail",
		"REIT - Hotel & Motel",
		"REIT - Healthcare Facilities",
		"Real Estate Investment Trust - Mortgage",
	}
	for _, ind := range cases {
		if got := domain.ToGICS(ind); got != "Real Estate" {
			t.Fatalf("ToGICS(%q) = %q, want Real Estate", ind, got)
		}
	}
}
