package domain

import (
	"testing"
	"time"
)

func TestAudit20261221_ParseTxTimeAndTermLabelET(t *testing.T) {
	got := parseTxTime("20260415-14:32:10", "")
	want := time.Date(2026, 4, 15, 14, 32, 10, 0, time.UTC)
	if !got.Equal(want) {
		t.Fatalf("expected %v, got %v", want, got)
	}

	// Open at 2025-04-16 01:00 UTC (2025-04-15 21:00 EDT) -> closed at 2026-04-16 20:00 UTC (2026-04-16 16:00 EDT)
	// ET calendar days: 2025-04-15 -> 2026-04-16 (> 1 year => LONG), whereas UTC dates would be exact 1 year (SHORT).
	openT := time.Date(2025, 4, 16, 1, 0, 0, 0, time.UTC)
	closeT := time.Date(2026, 4, 16, 20, 0, 0, 0, time.UTC)
	if term := termLabelFor(openT, closeT); term != "LONG" {
		t.Fatalf("expected LONG under ET calendar rollover, got %q", term)
	}
}

func TestAudit20261221_WashSaleInclusiveT30ET(t *testing.T) {
	// Now: 2026-05-15 14:00 EDT (18:00 UTC) -> T-30 ET calendar day is 2026-04-15
	now := time.Date(2026, 5, 15, 18, 0, 0, 0, time.UTC)
	px := 150.0
	pf := PortfolioSummary{
		Positions: []AggregatedPosition{
			{Symbol: "AAPL", Quantity: 10, LastPrice: &px, AvgCost: 200, CostBasis: 2000},
		},
	}
	lots := []OpenTaxLot{
		{LotID: "LOT-acc1-buy-orig", AccountID: "acc1", Symbol: "AAPL", Quantity: 10, UnitCost: 200, OpenDate: "2025-12-01", Term: "SHORT"},
	}
	txs := []BrokerTransaction{
		// Exact T-30 ET day buy in ANOTHER account
		{TxID: "buy-other-acct", AccountID: "acc2", Symbol: "AAPL", Side: "BUY", TxType: "TRADE", TradeDate: "2026-04-15", TxTime: "2026-04-15T14:00:00Z"},
	}
	rep := ComputeTaxHarvest(pf, lots, txs, 20, 20, now)
	if rep.WashSaleFlagged != 1 || len(rep.Candidates) != 1 || !rep.Candidates[0].WashSaleRisk {
		t.Fatalf("expected inclusive T-30 ET cross-account wash-sale flag, got %+v", rep)
	}
}

func TestAudit20261221_ComputeEquityMetricsGuardsNonPositiveAdjEnd(t *testing.T) {
	series := []EquitySnapshot{
		{Day: "2026-12-01", Timestamp: time.Date(2026, 12, 1, 21, 0, 0, 0, time.UTC).Unix(), Total: 10000, NetCashFlow: 0},
		{Day: "2026-12-02", Timestamp: time.Date(2026, 12, 2, 21, 0, 0, 0, time.UTC).Unix(), Total: 10200, NetCashFlow: 15000}, // adjEnd = -4800 <= 0
		{Day: "2026-12-03", Timestamp: time.Date(2026, 12, 3, 21, 0, 0, 0, time.UTC).Unix(), Total: 10500, NetCashFlow: 0},
	}
	m := ComputeEquityMetricsWithBenchmark("1m", series, "", nil)
	if m == nil || m.TWRPct <= 0 {
		t.Fatalf("expected positive TWR skipping invalid adjEnd<=0 step, got %+v", m)
	}
}
