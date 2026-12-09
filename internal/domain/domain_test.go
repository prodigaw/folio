package domain_test

import (
	"strings"
	"testing"
	"time"

	"folio/internal/domain"
	"github.com/shopspring/decimal"
)

func TestDecimalParsingAndFormatting(t *testing.T) {
	cases := []struct {
		raw  any
		want string
		ok   bool
	}{
		{"$1,234.56", "1234.56", true},
		{"($1,200.00)", "-1200", true},
		{"−42.50%", "-42.5", true},
		{"--", "0", false},
		{"NaN", "0", false},
		{"Infinity", "0", false},
		{12.3456, "12.3456", true},
	}
	for _, tc := range cases {
		got, ok := domain.ParseDecimal(tc.raw)
		if ok != tc.ok {
			t.Errorf("ParseDecimal(%v) ok=%v want %v", tc.raw, ok, tc.ok)
		}
		if ok && !got.Equal(decimal.RequireFromString(tc.want)) {
			t.Errorf("ParseDecimal(%v)=%s want %s", tc.raw, got, tc.want)
		}
	}
	if s := domain.FmtQty(decimal.RequireFromString("10.5000")); s != "10.5" {
		t.Fatalf("FmtQty got %q want 10.5", s)
	}
	if s := domain.FmtQty(decimal.RequireFromString("-0.00001")); s != "0" {
		t.Fatalf("FmtQty negative zero got %q want 0", s)
	}
}

func TestGICSNoFalseUtilities(t *testing.T) {
	// Fixes legacy bug where Electric Vehicles / Power Tools were misclassified as Utilities!
	if sec := domain.ToGICS("Electric Vehicles"); sec != "Consumer Cyclical" {
		t.Fatalf("Electric Vehicles got %q want Consumer Cyclical", sec)
	}
	if sec := domain.ToGICS("Power Tools & Hardware"); sec != "Consumer Cyclical" {
		t.Fatalf("Power Tools got %q want Consumer Cyclical", sec)
	}
	if sec := domain.ToGICS("Regulated Electric Utilities"); sec != "Utilities" {
		t.Fatalf("Regulated Electric Utilities got %q want Utilities", sec)
	}
	if sec := domain.ToGICS("Semiconductors"); sec != "Technology" {
		t.Fatalf("Semiconductors got %q want Technology", sec)
	}
}

func TestNYSEHolidaysBeyond2027(t *testing.T) {
	// Verifies algorithmic holidays work past legacy 2027 cliff (e.g. 2030 & 2032)
	if !domain.IsNYSEHoliday(2030, time.July, 4) {
		t.Fatal("July 4, 2030 should be NYSE holiday")
	}
	if !domain.IsNYSEHoliday(2030, time.November, 28) { // 4th Thursday of Nov 2030
		t.Fatal("Thanksgiving 2030 (Nov 28) should be NYSE holiday")
	}
	if !domain.IsNYSEHalfDay(2030, time.November, 29) { // Black Friday 2030
		t.Fatal("Black Friday 2030 should be NYSE half-day")
	}
}

func TestBuildPortfolioAndXRayAndCSVFormulaProtection(t *testing.T) {
	now := time.Now().UTC()
	positions := []domain.AccountPosition{
		{AccountID: "a1", AccountLabel: "…4402", Symbol: "AAPL", AssetType: "EQUITY", Description: "=CMD|' /C calc'!A0", Quantity: decimal.NewFromInt(10), AvgCost: decimal.NewFromInt(150), Currency: "USD", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "a2", AccountLabel: "…8801", Symbol: "AAPL", AssetType: "EQUITY", Description: "=CMD|' /C calc'!A0", Quantity: decimal.NewFromInt(5), AvgCost: decimal.NewFromInt(180), Currency: "USD", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "a1", AccountLabel: "…4402", Symbol: "VOO", AssetType: "ETF", Description: "Vanguard S&P 500 ETF", Quantity: decimal.NewFromInt(4), AvgCost: decimal.NewFromInt(450), Currency: "USD", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "a1", AccountLabel: "…4402", Symbol: "UNPRICED", AssetType: "EQUITY", Description: "No Quote Yet", Quantity: decimal.NewFromInt(2), AvgCost: decimal.NewFromInt(50), Currency: "USD", PositionChangedAt: now, LastVerifiedAt: now},
	}
	pAAPL := decimal.NewFromFloat(200.0)
	prevAAPL := decimal.NewFromFloat(190.0)
	pVOO := decimal.NewFromFloat(500.0)
	prevVOO := decimal.NewFromFloat(500.0)

	quotes := map[string]domain.Quote{
		"AAPL": {Symbol: "AAPL", LastPrice: &pAAPL, PrevClose: &prevAAPL, Source: "moomoo"},
		"VOO":  {Symbol: "VOO", LastPrice: &pVOO, PrevClose: &prevVOO, Source: "moomoo"},
	}
	funds := map[string]domain.FundamentalData{
		"AAPL": {Symbol: "AAPL", Sector: "Technology"},
		"VOO": {
			Symbol: "VOO",
			Holdings: []domain.ETFHolding{
				{Code: "US.AAPL", Name: "Apple", Pct: 40},
				{Code: "US.MSFT", Name: "Microsoft", Pct: 35},
			},
			ETFDist: map[string][]domain.SectorDistItem{
				"SECTORS": {{Name: "Technology", Pct: 70}, {Name: "Healthcare", Pct: 50}}, // sums to 120% -> must scale back to 100%!
			},
		},
	}
	cash := domain.CashSummary{Total: -500.0, ByAccount: map[string]float64{"…4402": -500.0}}

	pf := domain.BuildPortfolioSummary(positions, quotes, funds, cash)
	if pf.Count != 3 || pf.PricedCount != 2 {
		t.Fatalf("counts got %d/%d want 3/2", pf.PricedCount, pf.Count)
	}
	// MarketValue = 15*200 + 4*500 = 5000; Cash = -500 -> TotalAssets = 4500
	if pf.MarketValue != 5000 || pf.TotalAssets != 4500 {
		t.Fatalf("mv=%v total=%v want 5000/4500", pf.MarketValue, pf.TotalAssets)
	}
	// Unpriced position must have nil Weight (NOT 0.0!)
	for _, p := range pf.Positions {
		if p.Symbol == "UNPRICED" && p.Weight != nil {
			t.Fatalf("unpriced position weight should be nil, got %v", *p.Weight)
		}
		if p.Symbol == "AAPL" && len(p.Lots) != 2 {
			t.Fatalf("AAPL should have 2 lots, got %d", len(p.Lots))
		}
	}

	// X-Ray checks: AAPL should be mixed (3000 direct + 800 via VOO = 3800), VOO residual = 2000*(25%) = 500
	xray := domain.ComputeXRay(pf, funds, "")
	if xray.OverlapCount != 1 || xray.PenetratedCount != 1 {
		t.Fatalf("xray overlap=%d penetrated=%d want 1/1", xray.OverlapCount, xray.PenetratedCount)
	}
	// Account filter on …8801 should recalculate AAPL as "direct" (not "mixed", because …8801 holds no VOO!)
	xray8801 := domain.ComputeXRay(pf, funds, "…8801")
	if len(xray8801.Stocks) != 1 || xray8801.Stocks[0].Kind != "direct" {
		t.Fatalf("account-filtered xray should show AAPL as direct, got %+v", xray8801.Stocks)
	}

	// CSV formula injection protection + signed negative cash row export
	csvOut := string(domain.ExportPositionsCSV(pf))
	if !strings.Contains(csvOut, "'=CMD|") {
		t.Fatalf("CSV did not neutralize formula injection: %s", csvOut)
	}
	if !strings.Contains(csvOut, "CASH,Cash & Cash Investments,CASH") || !strings.Contains(csvOut, "-500.00") {
		t.Fatalf("CSV missing negative margin CASH row: %s", csvOut)
	}
	// Leading-whitespace and newline-prefixed formula payloads must also be neutralized.
	pfInject := domain.PortfolioSummary{
		Positions: []domain.AggregatedPosition{
			{Symbol: "NVDA", Description: "  =HYPERLINK(\"http://evil\")", AssetType: "EQUITY", Account: "\n+1+1", Currency: "USD", QuantityText: "1"},
		},
	}
	csvInject := string(domain.ExportPositionsCSV(pfInject))
	if !strings.Contains(csvInject, "'  =HYPERLINK") || !strings.Contains(csvInject, "'\r\n+1+1") {
		t.Fatalf("CSV did not neutralize leading-whitespace/newline formula payloads: %q", csvInject)
	}
}

func TestOrderCrossFieldValidation(t *testing.T) {
	p := 100.0
	// Pre-market MARKET order must fail
	if _, err := domain.ValidateOrderInput(domain.OrderInput{
		Symbol: "AAPL", Side: "BUY", Quantity: 10, OrderType: "MARKET", Session: "AM", Duration: "DAY",
	}); err == nil {
		t.Fatal("expected AM MARKET order to fail")
	}
	// Fractional share must fail
	if _, err := domain.ValidateOrderInput(domain.OrderInput{
		Symbol: "AAPL", Side: "BUY", Quantity: 1.5, OrderType: "LIMIT", Session: "NORMAL", Duration: "DAY", Price: &p,
	}); err == nil {
		t.Fatal("expected fractional quantity to fail")
	}
	// Valid pre-market LIMIT DAY must pass
	spec, err := domain.ValidateOrderInput(domain.OrderInput{
		Symbol: "brk.b", Side: "buy", Quantity: 5, OrderType: "limit", Session: "am", Duration: "day", Price: &p,
	})
	if err != nil || spec.Symbol != "BRK.B" || spec.Quantity != 5 {
		t.Fatalf("expected valid order, got spec=%+v err=%v", spec, err)
	}
}

func TestComputeEquityMetricsIntradayBenchmarkAcrossMidnight(t *testing.T) {
	baseTS := time.Date(2026, 11, 27, 14, 30, 0, 0, time.UTC).Unix() // 22:30 BJT
	rows := []domain.EquitySnapshot{
		{Granularity: "intraday", Day: "2026-11-27", Timestamp: baseTS, Total: 100.0},
		{Granularity: "intraday", Day: "2026-11-27", Timestamp: baseTS + 1800, Total: 101.0},
		{Granularity: "intraday", Day: "2026-11-28", Timestamp: baseTS + 6000, Total: 102.0}, // crosses BJT midnight
		{Granularity: "intraday", Day: "2026-11-28", Timestamp: baseTS + 7800, Total: 102.5},
	}
	benchBars := []domain.BenchmarkBar{
		{Symbol: "QQQ", Granularity: "intraday", BarDate: "2026-11-27T14:30:00Z", Timestamp: baseTS, Close: 500.0},
		{Symbol: "QQQ", Granularity: "intraday", BarDate: "2026-11-27T15:00:00Z", Timestamp: baseTS + 1800, Close: 505.0},
		{Symbol: "QQQ", Granularity: "intraday", BarDate: "2026-11-27T16:10:00Z", Timestamp: baseTS + 6000, Close: 502.5},
		{Symbol: "QQQ", Granularity: "intraday", BarDate: "2026-11-27T16:40:00Z", Timestamp: baseTS + 7800, Close: 510.0},
	}
	metrics := domain.ComputeEquityMetricsWithBenchmark("1d", rows, "QQQ", benchBars)
	if metrics == nil {
		t.Fatal("expected non-nil EquityMetrics")
	}
	if len(metrics.BenchmarkSeries) != len(rows) {
		t.Fatalf("expected %d intraday benchmark points (not collapsed to daily), got %d", len(rows), len(metrics.BenchmarkSeries))
	}
	if metrics.BenchmarkSeries[0].BenchmarkPct != 0 || metrics.BenchmarkSeries[1].BenchmarkPct != 1.0 || metrics.BenchmarkSeries[2].BenchmarkPct != 0.5 || metrics.BenchmarkSeries[3].BenchmarkPct != 2.0 {
		t.Fatalf("expected intraday QQQ curve [0, 1.0, 0.5, 2.0], got %+v", metrics.BenchmarkSeries)
	}
	if metrics.BenchmarkReturnPct == nil || *metrics.BenchmarkReturnPct != 2.0 {
		t.Fatalf("expected BenchmarkReturnPct=2.0, got %+v", metrics.BenchmarkReturnPct)
	}
}

func TestComputeEquityMetricsDailyBenchmarkUsesUSTradingDayAndOvernight(t *testing.T) {
	bj := time.FixedZone("CST", 8*3600)
	rows := []domain.EquitySnapshot{
		// 2026-11-17 08:00 BJ = 2026-11-16 19:00 ET -> must anchor to 2026-11-16 US close (739.95), NOT look ahead to 2026-11-17!
		{Granularity: "daily", Day: "2026-11-17", Timestamp: time.Date(2026, 11, 17, 8, 0, 0, 0, bj).Unix(), Total: 100.0},
		// 2026-11-21 08:00 BJ = 2026-11-20 19:00 ET -> must align to 2026-11-20 US close (689.81)
		{Granularity: "daily", Day: "2026-11-21", Timestamp: time.Date(2026, 11, 21, 8, 0, 0, 0, bj).Unix(), Total: 95.0},
		// 2026-11-29 23:59 BJ = 2026-11-29 10:59 ET (Sunday) -> must stay at 2026-11-27 US close (728.32), NOT peek at Monday overnight!
		{Granularity: "daily", Day: "2026-11-29", Timestamp: time.Date(2026, 11, 29, 23, 59, 0, 0, bj).Unix(), Total: 102.0},
		// 2026-11-30 12:00 BJ = 2026-11-29 23:00 ET (Monday overnight) -> must align to 2026-11-30 live overnight bar (733.28)
		{Granularity: "daily", Day: "2026-11-30", Timestamp: time.Date(2026, 11, 30, 12, 0, 0, 0, bj).Unix(), Total: 103.0},
	}
	benchBars := []domain.BenchmarkBar{
		{Symbol: "SPY", Granularity: "daily", BarDate: "2026-11-16", Timestamp: time.Date(2026, 11, 16, 6, 0, 0, 0, time.UTC).Unix(), Close: 739.95},
		{Symbol: "SPY", Granularity: "daily", BarDate: "2026-11-17", Timestamp: time.Date(2026, 11, 17, 6, 0, 0, 0, time.UTC).Unix(), Close: 732.44},
		{Symbol: "SPY", Granularity: "daily", BarDate: "2026-11-20", Timestamp: time.Date(2026, 11, 20, 6, 0, 0, 0, time.UTC).Unix(), Close: 689.81},
		{Symbol: "SPY", Granularity: "daily", BarDate: "2026-11-27", Timestamp: time.Date(2026, 11, 27, 6, 0, 0, 0, time.UTC).Unix(), Close: 728.32},
		{Symbol: "SPY", Granularity: "daily", BarDate: "2026-11-30", Timestamp: time.Date(2026, 11, 30, 4, 0, 0, 0, time.UTC).Unix(), Close: 733.28},
	}
	metrics := domain.ComputeEquityMetricsWithBenchmark("1m", rows, "SPY", benchBars)
	if metrics == nil || len(metrics.BenchmarkSeries) != 4 {
		t.Fatalf("expected 4 benchmark points, got %+v", metrics)
	}
	// Expected relative to 739.95:
	// [0] 739.95 -> 0.00%
	// [1] 689.81 -> -6.78%
	// [2] 728.32 -> -1.57%
	// [3] 733.28 -> -0.90%
	want := []float64{0, -6.78, -1.57, -0.9}
	for i, w := range want {
		if got := metrics.BenchmarkSeries[i].BenchmarkPct; got != w {
			t.Fatalf("point[%d] (%s) benchmark_pct=%.2f want %.2f (full=%+v)", i, metrics.BenchmarkSeries[i].Day, got, w, metrics.BenchmarkSeries)
		}
	}
}

func TestEquityMetricsSharpeSortinoAndMWR(t *testing.T) {
	// 1. Multi-day oscillating uptrend with a mid-period deposit -> TWR, MWR, Sharpe & Sortino should all compute cleanly
	rows := []domain.EquitySnapshot{
		{Granularity: "daily", Day: "2026-10-01", Total: 10000},
		{Granularity: "daily", Day: "2026-10-02", Total: 10150},
		{Granularity: "daily", Day: "2026-10-03", Total: 10020},
		{Granularity: "daily", Day: "2026-10-04", Total: 10280},
		{Granularity: "daily", Day: "2026-10-05", Total: 15450, NetCashFlow: 5000}, // +$5k deposit + $170 gain
		{Granularity: "daily", Day: "2026-10-06", Total: 15290},
		{Granularity: "daily", Day: "2026-10-07", Total: 15680},
		{Granularity: "daily", Day: "2026-10-08", Total: 15920},
	}
	m := domain.ComputeEquityMetrics("1m", rows)
	if m == nil {
		t.Fatal("expected non-nil metrics")
	}
	if m.MWRPct == nil || *m.MWRPct <= 0 {
		t.Fatalf("expected positive MWRPct, got %v", m.MWRPct)
	}
	if m.SharpeRatio == nil || *m.SharpeRatio <= 0 {
		t.Fatalf("expected positive SharpeRatio, got %v", m.SharpeRatio)
	}
	if m.SortinoRatio == nil || *m.SortinoRatio <= 0 {
		t.Fatalf("expected positive SortinoRatio, got %v", m.SortinoRatio)
	}
	if m.RiskFreeRatePct != 4.25 {
		t.Fatalf("expected RiskFreeRatePct=4.25, got %.2f", m.RiskFreeRatePct)
	}

	// 2. Flat series -> Sharpe & Sortino MUST stay nil (never NaN/Inf!)
	flat := []domain.EquitySnapshot{
		{Granularity: "daily", Day: "2026-10-01", Total: 10000},
		{Granularity: "daily", Day: "2026-10-02", Total: 10000},
		{Granularity: "daily", Day: "2026-10-03", Total: 10000},
		{Granularity: "daily", Day: "2026-10-04", Total: 10000},
		{Granularity: "daily", Day: "2026-10-05", Total: 10000},
		{Granularity: "daily", Day: "2026-10-06", Total: 10000},
	}
	mf := domain.ComputeEquityMetrics("1m", flat)
	if mf == nil {
		t.Fatal("expected non-nil flat metrics")
	}
	if mf.SharpeRatio != nil || mf.SortinoRatio != nil {
		t.Fatalf("expected nil Sharpe/Sortino on flat series, got sharpe=%v sortino=%v", mf.SharpeRatio, mf.SortinoRatio)
	}
}

func TestXRayFeeSummaryAndHealthCheck(t *testing.T) {
	mvSpy := 10000.0
	mvQqq := 10000.0
	mvAapl := 5000.0
	pf := domain.PortfolioSummary{
		TotalAssets:   28000,
		MarketValue:   25000,
		Cash:          3000,
		CoverageRatio: 1.0,
		Positions: []domain.AggregatedPosition{
			{Symbol: "SPY", AssetType: "ETF", Description: "SPDR S&P 500 ETF", Quantity: 20, MarketValue: &mvSpy, Account: "Schwab"},
			{Symbol: "QQQ", AssetType: "ETF", Description: "Invesco QQQ Trust", Quantity: 20, MarketValue: &mvQqq, Account: "IBKR"},
			{Symbol: "AAPL", AssetType: "EQUITY", Description: "Apple Inc", Quantity: 25, MarketValue: &mvAapl, Account: "Schwab"},
		},
	}
	funds := map[string]domain.FundamentalData{
		"SPY":  {Symbol: "SPY", Holdings: []domain.ETFHolding{{Code: "AAPL", Name: "Apple", Pct: 35}, {Code: "MSFT", Name: "Microsoft", Pct: 30}}},
		"QQQ":  {Symbol: "QQQ", Holdings: []domain.ETFHolding{{Code: "NVDA", Name: "NVIDIA", Pct: 40}, {Code: "MSFT", Name: "Microsoft", Pct: 30}}},
		"AAPL": {Symbol: "AAPL", Sector: "Technology"},
	}
	rep := domain.ComputeXRay(pf, funds, "")
	if rep.FeeSummary == nil {
		t.Fatal("expected non-nil FeeSummary")
	}
	// SPY 10k * 0.0945% = $9.45; QQQ 10k * 0.20% = $20.00 -> total $29.45
	if rep.FeeSummary.EstAnnualFeeUSD != 29.45 {
		t.Fatalf("expected EstAnnualFeeUSD=29.45, got %.2f", rep.FeeSummary.EstAnnualFeeUSD)
	}
	if len(rep.FeeSummary.OptimizationTips) < 2 {
		t.Fatalf("expected SPY & QQQ lower-fee tips, got %+v", rep.FeeSummary.OptimizationTips)
	}
	if rep.HealthCheck == nil || rep.HealthCheck.Score <= 0 || rep.HealthCheck.Score > 100 || len(rep.HealthCheck.Checks) != 5 {
		t.Fatalf("unexpected HealthCheck: %+v", rep.HealthCheck)
	}
}

func TestComputeXRay_TreasuryAndAggregateBuckets(t *testing.T) {
	mvSgov := 50000.0
	mvAapl := 10000.0
	pf := domain.PortfolioSummary{
		TotalAssets:   60000,
		MarketValue:   60000,
		Cash:          0,
		CoverageRatio: 1.0,
		Positions: []domain.AggregatedPosition{
			{Symbol: "SGOV", AssetType: "ETF", Description: "iShares 0-3 Month Treasury Bond ETF", Quantity: 500, MarketValue: &mvSgov, Account: "IBKR"},
			{Symbol: "AAPL", AssetType: "EQUITY", Description: "Apple Inc", Quantity: 50, MarketValue: &mvAapl, Account: "Schwab"},
		},
	}
	funds := map[string]domain.FundamentalData{
		"SGOV": {
			Symbol:         "SGOV",
			HoldingsSource: "sec_nport",
			HoldingsAsOf:   "2026-08-31",
			Holdings: []domain.ETFHolding{
				{Code: "BOND:UST", Name: "美国国债与政府短债", Pct: 99.2, AssetClass: "treasury"},
				{Code: "CASH:MMF", Name: "现金与货币市场基金", Pct: 0.8, AssetClass: "cash"},
			},
		},
		"AAPL": {Symbol: "AAPL", Sector: "Technology"},
	}

	rep := domain.ComputeXRay(pf, funds, "")
	if rep.PenetratedCount != 1 || len(rep.Unpenetrated) != 0 {
		t.Fatalf("expected SGOV penetrated via SEC N-PORT treasury buckets, got penetrated=%d unpenetrated=%v", rep.PenetratedCount, rep.Unpenetrated)
	}
	if len(rep.Funds) != 1 || rep.Funds[0].HoldingsSource != "sec_nport" || rep.Funds[0].HoldingsAsOf != "2026-08-31" {
		t.Fatalf("expected fund metadata populated, got %+v", rep.Funds)
	}
	// BOND:UST must be tagged kind="asset" and excluded from single-stock concentration alert!
	foundUST := false
	for _, st := range rep.Stocks {
		if st.Symbol == "BOND:UST" {
			foundUST = true
			if st.Kind != "asset" {
				t.Fatalf("expected BOND:UST kind=asset, got %q", st.Kind)
			}
		}
	}
	if !foundUST {
		t.Fatalf("expected BOND:UST bucket in stocks, got %+v", rep.Stocks)
	}
	if rep.HealthCheck == nil || len(rep.HealthCheck.Checks) == 0 {
		t.Fatalf("expected health check")
	}
	// Single-stock check should see AAPL (~16.7%, warn), NOT BOND:UST (~82.7%, alert)
	c1 := rep.HealthCheck.Checks[0]
	if c1.Status == "alert" || c1.ValueText[:4] != "AAPL" {
		t.Fatalf("expected single_stock check to measure AAPL rather than BOND:UST, got %+v", c1)
	}
	// Sector breakdown should infer Fixed Income · Treasury rather than 未披露部分
	hasTreasurySector := false
	for _, s := range rep.Sectors {
		if s.Sector == "Fixed Income · Treasury" && s.Amount > 49000 {
			hasTreasurySector = true
		}
	}
	if !hasTreasurySector {
		t.Fatalf("expected inferred Fixed Income · Treasury sector, got %+v", rep.Sectors)
	}
}

func TestComputeTaxHarvest_HonorsPerAccountCapabilities(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	p80 := 80.0
	p150 := 150.0
	pf := domain.PortfolioSummary{
		AccountDetails: []domain.AccountSummary{
			{
				AccountID:    "acct-frac",
				Broker:       "custom",
				AccountLabel: "Custom Fractional",
				Capabilities: domain.BrokerCapabilities{FractionalShares: true},
			},
			{
				AccountID:    "acct-whole",
				Broker:       "ibkr",
				AccountLabel: "Whole Only Override",
				Capabilities: domain.BrokerCapabilities{FractionalShares: false, ExtendedHours: true, Transactions: true},
			},
		},
		Positions: []domain.AggregatedPosition{
			{
				Symbol:    "NVDA",
				LastPrice: &p80,
			},
			{
				Symbol:    "AAPL",
				LastPrice: &p150,
			},
		},
	}
	lots := []domain.OpenTaxLot{
		{
			LotID: "lot-frac", Broker: "custom", AccountID: "acct-frac", AccountLabel: "Custom Fractional",
			Symbol: "NVDA", OpenDate: "2026-01-10", Quantity: 10, UnitCost: 120, TotalCost: 1200, HoldingDays: 140, Term: "SHORT",
		},
		{
			LotID: "lot-whole", Broker: "ibkr", AccountID: "acct-whole", AccountLabel: "Whole Only Override",
			Symbol: "AAPL", OpenDate: "2026-01-10", Quantity: 10, UnitCost: 200, TotalCost: 2000, HoldingDays: 140, Term: "SHORT",
		},
	}

	rep := domain.ComputeTaxHarvest(pf, lots, nil, 30, 15, now)
	if len(rep.Candidates) != 2 {
		t.Fatalf("expected 2 harvest candidates, got %d (%+v)", len(rep.Candidates), rep.Candidates)
	}
	byLot := map[string]bool{}
	for _, c := range rep.Candidates {
		byLot[c.LotID] = c.FractionalSupported
	}
	if !byLot["lot-frac"] {
		t.Fatalf("expected lot-frac to honor explicit AccountDetails.Capabilities FractionalShares=true")
	}
	if byLot["lot-whole"] {
		t.Fatalf("expected lot-whole to honor explicit AccountDetails.Capabilities FractionalShares=false")
	}
}

func TestIsETFDescriptionAndGICSAndValidation(t *testing.T) {
	if domain.IsETFDescription("NETFLIX INC") {
		t.Fatalf("NETFLIX INC must NOT be misclassified as an ETF")
	}
	if !domain.IsETFDescription("VANGUARD S&P 500 ETF") {
		t.Fatalf("VANGUARD S&P 500 ETF must be recognized as an ETF")
	}
	if !domain.IsETFDescription("ISHARES CORE ETFS") {
		t.Fatalf("ISHARES CORE ETFS must be recognized as an ETF")
	}

	if got := domain.ToGICS("Real Estate Investment Trust"); got != "Real Estate" {
		t.Fatalf("Real Estate Investment Trust -> %q, want Real Estate", got)
	}
	if got := domain.ToGICS("Industrial Automation"); got == "Consumer Discretionary" {
		t.Fatalf("Industrial Automation must not match auto -> Consumer Discretionary, got %q", got)
	}
	if got := domain.ToGICS("Internet Content & Information"); got != "Communication Services" {
		t.Fatalf("Internet Content & Information -> %q, want Communication Services", got)
	}

	if _, err := domain.ValidateSymbol("A..B"); err == nil {
		t.Fatalf("expected consecutive dot ticker A..B to fail ValidateSymbol")
	}
	tiny := 0.00001
	spec, err := domain.ValidateOrderInput(domain.OrderInput{
		AccountHash: "acct-1",
		Symbol:      "AAPL",
		Side:        "BUY",
		OrderType:   "LIMIT",
		Quantity:    1,
		Price:       &tiny,
	})
	if err != nil || spec.Price == nil || *spec.Price <= 0 {
		t.Fatalf("expected sub-tick limit price 0.00001 to clamp to positive min tick (0.0001), got spec=%+v err=%v", spec, err)
	}
}
