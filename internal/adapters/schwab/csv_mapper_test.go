package schwab

import (
	"testing"
)

func TestPreviewAndParseMappedGenericCSV(t *testing.T) {
	csvText := `代码,名称,持股数量,成本价,证券类型
US.NVDA,英伟达,12.5,$120.40,股票
US.VOO,标普500ETF,4.25,510.00,ETF
AAPL 260619C200,苹果看涨期权,1,5.20,期权
Cash,现金,,$1,250.50,现金
总计,,16.75,,`

	prev, err := PreviewGenericCSV(csvText)
	if err != nil {
		t.Fatalf("PreviewGenericCSV failed: %v", err)
	}
	if prev.DetectedPreset != "generic" {
		t.Fatalf("expected generic preset, got %q", prev.DetectedPreset)
	}
	if prev.SuggestedMapping["symbol"] != 0 || prev.SuggestedMapping["quantity"] != 2 || prev.SuggestedMapping["avg_cost"] != 3 {
		t.Fatalf("unexpected suggested mapping: %+v", prev.SuggestedMapping)
	}
	if len(prev.SampleRows) != 5 {
		t.Fatalf("expected 5 sample rows, got %d", len(prev.SampleRows))
	}

	// Custom mapping where Cash amount is in avg_cost? Let's test normal market_value cash + US. prefix stripping
	csv2 := `Ticker,Name,Shares,Avg Price,Market Value,Type
US.NVDA,NVIDIA Corp,12.5,$120.40,$1750.00,Equity
US.VOO,Vanguard S&P 500 ETF,4.25,510.00,2210.00,ETF
NVDA260619C,Option Row,2,3.50,700.00,Option
Cash,Cash,,,$1250.50,Cash`

	prev2, err := PreviewGenericCSV(csv2)
	if err != nil {
		t.Fatalf("PreviewGenericCSV #2 failed: %v", err)
	}
	parsed, err := ParseMappedPositionsCSV(csv2, prev2.SuggestedMapping, "csv_webull", "Webull 美股")
	if err != nil {
		t.Fatalf("ParseMappedPositionsCSV failed: %v", err)
	}
	if len(parsed.Positions) != 2 {
		t.Fatalf("expected 2 valid US equity/ETF positions (option skipped), got %d: %+v", len(parsed.Positions), parsed.Positions)
	}
	if parsed.Positions[0].Symbol != "NVDA" || parsed.Positions[0].Quantity.String() != "12.5" || parsed.Positions[0].Broker != "csv_webull" {
		t.Fatalf("unexpected first parsed position: %+v", parsed.Positions[0])
	}
	if parsed.Positions[1].Symbol != "VOO" || parsed.Positions[1].AssetType != "ETF" {
		t.Fatalf("unexpected second parsed position: %+v", parsed.Positions[1])
	}
	if !parsed.SawCash || len(parsed.Cash) != 1 || parsed.Cash[0].Amount.String() != "1250.5" {
		t.Fatalf("expected cash=1250.5, got sawCash=%v cash=%+v", parsed.SawCash, parsed.Cash)
	}
}
