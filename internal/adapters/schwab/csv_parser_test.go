package schwab_test

import (
	"testing"

	"folio/internal/adapters/schwab"
	"folio/internal/config"
)

func TestSchwabCSVMultiAccountNegativeCashAndZeroClear(t *testing.T) {
	csvText := `Positions for All-Accounts as of Nov 23, 2026
Individual ...4402
Symbol,Description,Quantity,Price,Price Change $,Market Value,Cost Basis,Security Type
AAPL,APPLE INC,10.5,$234.50,$1.20,$2462.25,$1892.63,Equity
VOO,VANGUARD S&P 500 ETF,2,$548.90,$2.10,$1097.80,$960.20,ETFs & Closed End Funds
Cash & Cash Investments,,--,--,--,"($1,200.50)",--,Cash and Money Market
Account Total,,,,,$2359.55,$2852.83,

Roth IRA ...8801
Symbol,Description,Quantity,Average Cost,Market Value,Security Type
AAPL,APPLE INC,5,$190.00,$1172.50,Equity
912797KL0,US TREASURY BILL,10,$99.50,$995.00,Fixed Income
Cash & Cash Investments,,,,$0.00,Cash
`
	res, err := schwab.ParsePositionsCSV(csvText, config.Default().Schwab)
	if err != nil {
		t.Fatalf("ParsePositionsCSV error: %v", err)
	}
	if len(res.Positions) != 4 {
		t.Fatalf("expected 4 physical account positions (including CUSIP & 2 AAPL accounts), got %d: %+v", len(res.Positions), res.Positions)
	}
	if !res.SawCash || len(res.Cash) != 2 {
		t.Fatalf("expected SawCash=true and 2 cash accounts (including $0.00), got saw=%v cash=%+v", res.SawCash, res.Cash)
	}
	cashMap := map[string]string{}
	for _, c := range res.Cash {
		cashMap[c.AccountLabel] = c.Amount.StringFixed(2)
	}
	if cashMap["…4402"] != "-1200.50" || cashMap["…8801"] != "0.00" {
		t.Fatalf("unexpected cash values: %+v", cashMap)
	}
}
