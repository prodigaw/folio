package domain

import "testing"

func TestScoreSymbolMatchChineseAndFuzzy(t *testing.T) {
	iq, ok := LookupCatalogEntry("IQ")
	if !ok {
		t.Fatal("expected IQ in curated US catalog")
	}

	cases := []struct {
		query string
		want  string
	}{
		{"爱奇艺", "IQ"},
		{"奇艺", "IQ"},
		{"爱艺", "IQ"},     // CJK ordered subsequence fuzzy
		{"爱期艺", "IQ"},    // CJK typo Levenshtein
		{"aiqiyi", "IQ"}, // full pinyin
		{"aqy", "IQ"},    // pinyin initials
		{"iq", "IQ"},
		{"英伟达", "NVDA"},
		{"ywd", "NVDA"},
		{"nvida", "NVDA"}, // typo tolerance
		{"b站", "BILI"},
		{"小破站", "BILI"},
		{"tesal", "TSLA"}, // typo tolerance
		{"标普500", "VOO"},
		{"中概互联", "KWEB"},
	}

	for _, tc := range cases {
		bestSym := ""
		bestScore := 0
		for _, c := range USCatalog() {
			sc := ScoreSymbolMatch(tc.query, c.Symbol, c.CNName, c.Name, c.Aliases)
			if sc > bestScore {
				bestScore = sc
				bestSym = c.Symbol
			}
		}
		if bestScore <= 0 {
			t.Fatalf("query %q returned 0 matches (want %s)", tc.query, tc.want)
		}
		if tc.want == "VOO" && (bestSym == "VOO" || bestSym == "SPY" || bestSym == "IVV") {
			continue
		}
		if bestSym != tc.want {
			t.Fatalf("query %q top match = %s (score=%d), want %s (IQ cn=%s)", tc.query, bestSym, bestScore, tc.want, iq.CNName)
		}
	}
}
