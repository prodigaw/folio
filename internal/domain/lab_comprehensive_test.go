package domain

import (
	"math"
	"testing"
	"time"
)

func TestComputeTaxHarvestDefaultsToCNNRA20Pct(t *testing.T) {
	px := 80.0
	mv := 800.0
	pf := PortfolioSummary{
		Positions: []AggregatedPosition{
			{Symbol: "NVDA", Quantity: 10, AvgCost: 100, LastPrice: &px, MarketValue: &mv},
		},
	}
	lots := []OpenTaxLot{
		{
			LotID:        "LOT-1-tx1",
			Broker:       "ibkr",
			AccountID:    "ibkr:U1",
			AccountLabel: "IBKR · U1",
			Symbol:       "NVDA",
			OpenDate:     "2025-01-10",
			Quantity:     10,
			UnitCost:     100,
			TotalCost:    1000,
			HoldingDays:  400,
			Term:         "LONG",
		},
	}
	// Passing out-of-range rates triggers fallback defaults -> CN NRA 20% / 20%
	rep := ComputeTaxHarvest(pf, lots, nil, -1, 99, time.Date(2026, 6, 17, 15, 0, 0, 0, time.UTC))
	if rep.ShortTermRatePct != 20.0 || rep.LongTermRatePct != 20.0 {
		t.Fatalf("expected CN NRA 20/20 defaults, got st=%.1f lt=%.1f", rep.ShortTermRatePct, rep.LongTermRatePct)
	}
	if rep.TotalEstSavings != 40.0 {
		t.Fatalf("expected $200 loss * 20%% = $40 savings, got %.2f", rep.TotalEstSavings)
	}
}

func TestComputeRebalanceWithPrices_CrossAccountHIFOAndFractional(t *testing.T) {
	pxNVDA := 100.0
	mvNVDA := 10000.0
	pxVOO := 500.0
	mvVOO := 5000.0
	mvLotSchwab := 6000.0
	mvLotIBKR := 4000.0
	pf := PortfolioSummary{
		MarketValue: 15000,
		Cash:        5000,
		TotalAssets: 20000,
		AccountDetails: []AccountSummary{
			{AccountID: "schwab:1", AccountLabel: "Schwab · 1", Broker: "schwab", Cash: 3000, Capabilities: BrokerCapabilitiesFor("schwab")},
			{AccountID: "ibkr:1", AccountLabel: "IBKR · 1", Broker: "ibkr", Cash: 2000, Capabilities: BrokerCapabilitiesFor("ibkr")},
		},
		Positions: []AggregatedPosition{
			{
				Symbol: "NVDA", Quantity: 100, AvgCost: 80, CostBasis: 8000, LastPrice: &pxNVDA, MarketValue: &mvNVDA,
				Lots: []PositionLot{
					{AccountID: "schwab:1", Account: "Schwab · 1", Broker: "schwab", Quantity: 60, AvgCost: 70, CostBasis: 4200, MarketValue: &mvLotSchwab},
					{AccountID: "ibkr:1", Account: "IBKR · 1", Broker: "ibkr", Quantity: 40, AvgCost: 95, CostBasis: 3800, MarketValue: &mvLotIBKR},
				},
			},
			{
				Symbol: "VOO", Quantity: 10, AvgCost: 450, CostBasis: 4500, LastPrice: &pxVOO, MarketValue: &mvVOO,
				Lots: []PositionLot{
					{AccountID: "schwab:1", Account: "Schwab · 1", Broker: "schwab", Quantity: 10, AvgCost: 450, CostBasis: 4500, MarketValue: &mvVOO},
				},
			},
		},
	}
	openLots := []OpenTaxLot{
		{LotID: "l1", AccountID: "schwab:1", Symbol: "NVDA", Quantity: 60, UnitCost: 70},
		{LotID: "l2", AccountID: "ibkr:1", Symbol: "NVDA", Quantity: 40, UnitCost: 95},
	}

	plan := ComputeRebalanceWithPrices(pf, openLots, nil, RebalanceRequest{
		Targets: []RebalanceTarget{
			{Symbol: "NVDA", TargetWeight: 35}, // 35% of $20k = $7k -> sell $3k (should hit highest-cost IBKR lot first!)
			{Symbol: "VOO", TargetWeight: 45},  // 45% of $20k = $9k -> buy $4k via IBKR fractional
		},
		DriftThreshold: 1.0,
		PreferIBKRFrac: true,
	})
	if plan.TotalSellValue <= 0 || plan.TotalBuyValue <= 0 {
		t.Fatalf("expected non-zero buy and sell legs: %+v", plan)
	}
	var nvdaSell *RebalanceAction
	var vooBuy *RebalanceAction
	for i := range plan.Actions {
		if plan.Actions[i].Symbol == "NVDA" && plan.Actions[i].Action == "SELL" {
			nvdaSell = &plan.Actions[i]
		}
		if plan.Actions[i].Symbol == "VOO" && plan.Actions[i].Action == "BUY" {
			vooBuy = &plan.Actions[i]
		}
	}
	if nvdaSell == nil || nvdaSell.AccountID != "ibkr:1" {
		t.Fatalf("expected cross-account HIFO sell to prioritize higher-cost ibkr:1 lot, got %+v", nvdaSell)
	}
	if vooBuy == nil || vooBuy.Broker != "ibkr" || vooBuy.OrderMode != "DOLLARS" || vooBuy.WholeShareOnly {
		t.Fatalf("expected IBKR fractional BUY in DOLLARS mode, got %+v", vooBuy)
	}

	// Account slicing preserves isolated metrics and margins
	sub := FilterPortfolioByAccount(pf, "ibkr:1")
	if sub.Count != 1 || sub.MarketValue != 4000 || sub.Cash != 2000 || sub.TotalAssets != 6000 {
		t.Fatalf("unexpected FilterPortfolioByAccount result: %+v", sub)
	}
	margins := []MarginSnapshot{
		{AccountID: "schwab:1", AccountLabel: "Schwab · 1", MaintenanceReq: 2000},
		{AccountID: "ibkr:1", AccountLabel: "IBKR · 1", MaintenanceReq: 1500},
	}
	subMargins := FilterMarginsByAccount(margins, "ibkr:1")
	if len(subMargins) != 1 || subMargins[0].AccountID != "ibkr:1" {
		t.Fatalf("unexpected FilterMarginsByAccount result: %+v", subMargins)
	}
}

func TestComputeStressTestAndMonteCarlo(t *testing.T) {
	mvNVDA := 15000.0
	mvSCHD := 5000.0
	pf := PortfolioSummary{
		MarketValue: 20000,
		Cash:        -8000,
		TotalAssets: 12000,
		Positions: []AggregatedPosition{
			{Symbol: "NVDA", AssetType: "EQUITY", MarketValue: &mvNVDA, Fund: map[string]any{"sector": "Technology", "beta": 1.7}},
			{Symbol: "SCHD", AssetType: "ETF", MarketValue: &mvSCHD, Fund: map[string]any{"sector": "Consumer Staples"}},
		},
	}
	margins := []MarginSnapshot{
		{AccountID: "acct1", Equity: 12000, MaintenanceReq: 8000},
	}
	rep := ComputeStressTest(pf, margins)
	if len(rep.Scenarios) != 5 {
		t.Fatalf("expected 5 stress scenarios, got %d", len(rep.Scenarios))
	}
	if rep.PortfolioBeta <= 1.0 || rep.EstAnnualVolPct <= 0 || rep.DailyVaR95 <= 0 || rep.MonthlyCVaR95 < rep.MonthlyVaR95 {
		t.Fatalf("invalid stress metrics: %+v", rep)
	}
	if len(rep.MonteCarlo) != 13 {
		t.Fatalf("expected 13 monthly GBM points (0..12), got %d", len(rep.MonteCarlo))
	}
	lastMC := rep.MonteCarlo[12]
	if !(lastMC.P10 < lastMC.P25 && lastMC.P25 < lastMC.P50 && lastMC.P50 < lastMC.P75 && lastMC.P75 < lastMC.P90) {
		t.Fatalf("expected strictly ordered GBM percentiles at month 12, got %+v", lastMC)
	}
	gfcHit := false
	for _, sc := range rep.Scenarios {
		if sc.ID == "gfc_2008" {
			gfcHit = true
			if sc.WorstSymbol != "NVDA" || !sc.MarginCallRisk {
				t.Fatalf("expected GFC scenario worst=NVDA with MarginCallRisk=true, got %+v", sc)
			}
		}
	}
	if !gfcHit {
		t.Fatalf("missing gfc_2008 scenario")
	}
}

func TestEstimateOptionOverlayAndFXExposure(t *testing.T) {
	cc := EstimateOptionOverlay(OptionOverlayRequest{
		Symbol:    "NVDA",
		Strategy:  "COVERED_CALL",
		SpotPrice: 120,
		Strike:    130,
		DTEDays:   30,
		IVPct:     45,
		Contracts: 2,
		CostBasis: 100,
	})
	if cc.OptionPrice <= 0 || cc.TotalPremium <= 0 || cc.ThetaPerDay <= 0 || cc.CostBasisBreakeven == nil {
		t.Fatalf("unexpected covered call result: %+v", cc)
	}
	if cc.Delta <= 0 || cc.Delta >= 1 || cc.Gamma <= 0 {
		t.Fatalf("invalid covered call greeks: delta=%.4f gamma=%.4f", cc.Delta, cc.Gamma)
	}

	csp := EstimateOptionOverlay(OptionOverlayRequest{
		Symbol:    "AAPL",
		Strategy:  "CASH_SECURED_PUT",
		SpotPrice: 200,
		Strike:    190,
		DTEDays:   45,
		IVPct:     28,
		Contracts: 1,
	})
	if csp.OptionPrice <= 0 || csp.ThetaPerDay <= 0 || csp.Delta >= 0 || csp.CollateralRequired != 19000 {
		t.Fatalf("unexpected cash-secured put result: %+v", csp)
	}

	fx := ComputeFXExposure(PortfolioSummary{TotalAssets: 100000, Cash: 10000})
	if len(fx) != 5 || fx[0].Code != "USD" || fx[0].FXShock5Pct != 0 || fx[1].Code != "CNY" || fx[1].FXShock5Pct <= 0 {
		t.Fatalf("unexpected FX exposure output: %+v", fx)
	}
}

func TestComputeTaxLotsNormalizesPositiveWithdrawalAndPartiallyFilledActive(t *testing.T) {
	txs := []BrokerTransaction{
		{TxID: "d1", AccountID: "a1", TxType: "DEPOSIT", NetAmount: 10000, TradeDate: "2026-01-05", TxTime: "2026-01-05T15:00:00Z"},
		// Positive-signed withdrawal magnitude must subtract from NetDeposits
		{TxID: "w1", AccountID: "a1", TxType: "WITHDRAWAL", NetAmount: 2500, TradeDate: "2026-02-05", TxTime: "2026-02-05T15:00:00Z"},
		// Negative-signed withdrawal must also subtract once
		{TxID: "w2", AccountID: "a1", TxType: "WITHDRAWAL", NetAmount: -1500, TradeDate: "2026-03-05", TxTime: "2026-03-05T15:00:00Z"},
	}
	rep := ComputeTaxLots(txs, "hifo")
	if math.Abs(rep.Summary.NetDeposits-6000) > 1e-6 {
		t.Fatalf("expected NetDeposits=6000.00, got %.2f", rep.Summary.NetDeposits)
	}
	if !IsOrderActive("PARTIALLY_FILLED") {
		t.Fatalf("expected PARTIALLY_FILLED to be classified as an active order status")
	}
}
