package quotes

import (
	"testing"
	"time"

	"folio/internal/config"
	"folio/internal/domain"
)

func TestAudit20261221_PutKlineCacheAtAndEvictDerived(t *testing.T) {
	svc := NewService(config.NewManager(config.Default(), false), nil, domain.NewMarketClock(), nil, nil, nil)
	oldAt := time.Now().Add(-2 * time.Hour)
	bars := []domain.KlineBar{{Time: 1700000000, Open: 100, High: 105, Low: 99, Close: 103, Volume: 1000}}

	svc.putKlineCacheAt(false, "AAPL:2:0:360", bars, "schwab", oldAt)
	svc.putKlineCacheAt(false, "AAPL:3:0:160", bars, "schwab", oldAt)
	svc.putKlineCacheAt(false, "AAPL:4:0:0", bars, "schwab", oldAt)
	svc.putKlineCacheAt(false, "MSFT:3:0:160", bars, "schwab", oldAt)

	svc.klineMu.RLock()
	gotDaily := svc.authKlineCache["AAPL:2:0:360"]
	svc.klineMu.RUnlock()
	if !gotDaily.fetchedAt.Equal(oldAt) {
		t.Fatalf("expected fetchedAt preserved as %v, got %v", oldAt, gotDaily.fetchedAt)
	}

	svc.evictDerivedKlineCache("AAPL")
	svc.klineMu.RLock()
	_, hasDay := svc.authKlineCache["AAPL:2:0:360"]
	_, hasWeek := svc.authKlineCache["AAPL:3:0:160"]
	_, hasMonth := svc.authKlineCache["AAPL:4:0:0"]
	_, hasOther := svc.authKlineCache["MSFT:3:0:160"]
	svc.klineMu.RUnlock()

	if !hasDay || hasWeek || hasMonth || !hasOther {
		t.Fatalf("unexpected eviction state: day=%v week=%v month=%v other=%v", hasDay, hasWeek, hasMonth, hasOther)
	}
}
