package insights

import (
	"testing"

	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

func TestAudit20261221_MockCalendarSkipsETFsForEarnings(t *testing.T) {
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	svc := NewService(config.NewManager(config.Default(), true), st, domain.NewMarketClock(), nil, nil)
	cal := svc.mockCalendar([]string{"VOO", "SCHD", "NVDA"}, 14)
	items, _ := cal["items"].([]map[string]any)
	for _, it := range items {
		sym, _ := it["symbol"].(string)
		kind, _ := it["type"].(string)
		if (sym == "VOO" || sym == "SCHD") && (kind == "earnings" || kind == "buyback") {
			t.Fatalf("ETF %s must not receive %s event in mockCalendar: %+v", sym, kind, it)
		}
	}
}
