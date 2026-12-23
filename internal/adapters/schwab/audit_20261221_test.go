package schwab

import (
	"testing"
	"time"

	"folio/internal/domain"
)

func TestAudit20261221_ClassifyExtendedSessionDiscardsStalePostPrint(t *testing.T) {
	clock := domain.NewMarketClock()
	// Regular close today: 2026-12-18 21:00:00 UTC (16:00 ET)
	regTS := time.Date(2026, 12, 18, 21, 0, 0, 0, time.UTC).UnixMilli()
	// Stale after-hours trade from yesterday: 2026-12-17 22:30:00 UTC (17:30 ET)
	staleExtTS := time.Date(2026, 12, 17, 22, 30, 0, 0, time.UTC).UnixMilli()
	// Fresh after-hours trade today: 2026-12-18 21:30:00 UTC (16:30 ET)
	freshExtTS := time.Date(2026, 12, 18, 21, 30, 0, 0, time.UTC).UnixMilli()

	now := time.Date(2026, 12, 18, 22, 0, 0, 0, time.UTC)
	if got := classifyExtendedSession(
		clock,
		map[string]any{"tradeTime": staleExtTS},
		map[string]any{"regularMarketTradeTime": regTS},
		nil,
		now,
	); got != "" {
		t.Fatalf("expected stale extended-hours print to be discarded, got %q", got)
	}

	if got := classifyExtendedSession(
		clock,
		map[string]any{"tradeTime": freshExtTS},
		map[string]any{"regularMarketTradeTime": regTS},
		nil,
		now,
	); got != "post" {
		t.Fatalf("expected fresh after-hours print to classify as post, got %q", got)
	}
}
