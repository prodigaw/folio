package insights

import (
	"testing"

	"folio/internal/domain"
	"github.com/shopspring/decimal"
)

func TestExtractSchwabScreenerPct(t *testing.T) {
	// Fractional ratio with netChange (Schwab /marketdata/v1/movers format)
	if got := extractSchwabScreenerPct(map[string]any{
		"lastPrice":        141.98,
		"netChange":        -12.48,
		"netPercentChange": -0.0808,
	}); got != -8.08 {
		t.Fatalf("expected -8.08, got %v", got)
	}

	// Already percentage points with netChange
	if got := extractSchwabScreenerPct(map[string]any{
		"lastPrice":        141.98,
		"netChange":        -12.48,
		"netPercentChange": -8.08,
	}); got != -8.08 {
		t.Fatalf("expected -8.08, got %v", got)
	}

	// Fractional ratio without netChange
	if got := extractSchwabScreenerPct(map[string]any{
		"lastPrice":        152.66,
		"netPercentChange": -0.02,
	}); got != -2 {
		t.Fatalf("expected -2, got %v", got)
	}
}

func TestPartitionSPXMoversPreventsDuplicateSidesAndSupplements(t *testing.T) {
	// Simulate Schwab pre-market quirk: both UP and DOWN return identical volume-sorted negative rows.
	identicalNeg := normalizeSchwabScreener([]map[string]any{
		{"symbol": "NVDA", "description": "NVIDIA CORP", "lastPrice": 152.66, "netPercentChange": -0.02, "volume": 1777917},
		{"symbol": "MRVL", "description": "MARVELL", "lastPrice": 141.98, "netPercentChange": -0.08, "volume": 538902},
		{"symbol": "SNDK", "description": "SANDISK", "lastPrice": 88.22, "netPercentChange": -0.06, "volume": 1431422},
		{"symbol": "INTC", "description": "INTEL CORP", "lastPrice": 59.94, "netPercentChange": -0.04, "volume": 744747},
	})

	gainers, losers := partitionSPXMovers(identicalNeg, identicalNeg, nil)
	if len(gainers) != 0 {
		t.Fatalf("expected 0 gainers from all-negative screeners, got %+v", gainers)
	}
	if len(losers) != 4 {
		t.Fatalf("expected 4 losers, got %d", len(losers))
	}
	// Losers must be sorted by largest drop first (-8, -6, -4, -2), not volume
	if losers[0]["symbol"] != "MRVL" || losers[1]["symbol"] != "SNDK" || losers[2]["symbol"] != "INTC" || losers[3]["symbol"] != "NVDA" {
		t.Fatalf("unexpected loser order: %+v", losers)
	}

	// Now supplement with live Schwab quotes containing positive movers + overlapping NVDA
	d := func(v float64) *decimal.Decimal {
		x := decimal.NewFromFloat(v)
		return &x
	}
	supp := buildSPXQuoteSupplementForSession(map[string]domain.Quote{
		"NVDA": {Symbol: "NVDA", LastPrice: d(152.66), PrevClose: d(155.80)},
		"LLY":  {Symbol: "LLY", PrePrice: d(840.0), LastPrice: d(820.0), PrevClose: d(800.0)},
		"XOM":  {Symbol: "XOM", PrePrice: d(123.6), LastPrice: d(120.0), PrevClose: d(120.0)},
		"WMT":  {Symbol: "WMT", LastPrice: d(91.8), PrevClose: d(90.0)},
		"UNH":  {Symbol: "UNH", LastPrice: d(505.0), PrevClose: d(500.0)},
		"PG":   {Symbol: "PG", LastPrice: d(160.8), PrevClose: d(160.0)},
	}, map[string]string{
		"LLY": "ELI LILLY & CO",
		"XOM": "EXXON MOBIL CORP",
		"WMT": "WALMART INC",
		"UNH": "UNITEDHEALTH GROUP",
		"PG":  "PROCTER & GAMBLE",
	}, "pre")

	gainers2, losers2 := partitionSPXMovers(gainers, losers, supp)
	if len(gainers2) < 4 || len(losers2) != 4 {
		t.Fatalf("expected >=4 gainers and 4 losers, got %d / %d", len(gainers2), len(losers2))
	}
	if gainers2[0]["symbol"] != "LLY" || gainers2[1]["symbol"] != "XOM" {
		t.Fatalf("expected LLY (+5%%), XOM (+3%%) first, got %+v", gainers2)
	}

	// Verify regular session ignores sticky PrePrice/PostPrice and uses LastPrice only.
	regSupp := buildSPXQuoteSupplementForSession(map[string]domain.Quote{
		"LLY": {Symbol: "LLY", PrePrice: d(840.0), PostPrice: d(850.0), LastPrice: d(820.0), PrevClose: d(800.0)},
		"XOM": {Symbol: "XOM", PrePrice: d(123.6), PostPrice: d(125.0), LastPrice: d(120.0), PrevClose: d(120.0)},
	}, map[string]string{"LLY": "ELI LILLY & CO", "XOM": "EXXON MOBIL CORP"}, "regular")
	if len(regSupp) != 1 || regSupp[0]["symbol"] != "LLY" || regSupp[0]["pct"] != 2.5 {
		t.Fatalf("expected regular session to use LastPrice only (LLY +2.5%%, XOM 0%% dropped), got %+v", regSupp)
	}
	// Guarantee zero overlap between gainers and losers
	gSet := map[string]bool{}
	for _, g := range gainers2 {
		if pct, _ := domain.D(g["pct"]).Float64(); pct <= 0 {
			t.Fatalf("non-positive gainer: %+v", g)
		}
		gSet[cleanStr(g["symbol"])] = true
	}
	for _, l := range losers2 {
		if pct, _ := domain.D(l["pct"]).Float64(); pct >= 0 {
			t.Fatalf("non-negative loser: %+v", l)
		}
		if gSet[cleanStr(l["symbol"])] {
			t.Fatalf("symbol %v appeared in both gainers and losers", l["symbol"])
		}
	}
}
