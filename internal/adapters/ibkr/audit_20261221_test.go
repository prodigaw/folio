package ibkr

import (
	"testing"
)

func TestAudit20261221_ParseIBKRTradeTimeAndFlexADRFee(t *testing.T) {
	txTime, td := parseIBKRTradeTime("20260415-14:32:10", 0)
	if txTime != "2026-04-15T14:32:10Z" || td != "2026-04-15" {
		t.Fatalf("unexpected compact trade_time parse: txTime=%q td=%q", txTime, td)
	}

	// Cross-midnight UTC -> US Eastern rollover (2026-04-16 02:00 UTC == 2026-04-15 22:00 EDT)
	txTime2, td2 := parseIBKRTradeTime("20260416-02:00:00", 0)
	if txTime2 != "2026-04-16T02:00:00Z" || td2 != "2026-04-15" {
		t.Fatalf("expected ET rollover to 2026-04-15, got txTime=%q td=%q", txTime2, td2)
	}

	// ADR pass-through fee classified as TAX/ADR_FEE
	typ, sub := classifyFlexCashType("Other Fees", -1.25, "ADR Pass-Through Fee TSM")
	if typ != "TAX" || sub != "ADR_FEE" {
		t.Fatalf("expected TAX/ADR_FEE, got %q/%q", typ, sub)
	}
	typ2, sub2 := classifyFlexCashType("Other Fees", -2.0, "Monthly market data fee")
	if typ2 != "JOURNAL" || sub2 != "BROKER_FEE" {
		t.Fatalf("expected JOURNAL/BROKER_FEE, got %q/%q", typ2, sub2)
	}
}
