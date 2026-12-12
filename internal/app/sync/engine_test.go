package syncengine

import (
	"context"
	"testing"
	"time"

	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

func TestRecordCoverageGuardedSnapshotSkipsOffMarketWhenHistoryExists(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	cfg := config.Default()
	cfg.App.DisplayTimezone = "Asia/Shanghai"
	cfgMgr := config.NewManager(cfg, false)
	clock := domain.NewMarketClock()
	engine := NewEngine(cfgMgr, st, clock, nil, nil, nil, nil, nil, nil, nil)

	// Seed one position + cash + active post-market quote
	if _, err := st.ReplaceBrokerPositions(ctx, "ibkr", []domain.AccountPosition{{
		AccountID:    "ibkr:1",
		Broker:       "ibkr",
		AccountLabel: "IBKR",
		Symbol:       "VOO",
		Quantity:     decimal.NewFromInt(1),
		AvgCost:      decimal.NewFromInt(600),
		Currency:     "USD",
	}}); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveBrokerCashBalances(ctx, "ibkr", []domain.CashBalance{{
		AccountID:    "ibkr:1",
		Broker:       "ibkr",
		AccountLabel: "IBKR",
		Currency:     "USD",
		Amount:       decimal.NewFromInt(100),
	}}, "ibkr-api"); err != nil {
		t.Fatal(err)
	}

	postPx := decimal.NewFromFloat(651.20)
	regPx := decimal.NewFromFloat(648.43)
	if err := st.UpsertQuotes(ctx, []domain.Quote{{
		Symbol:    "VOO",
		LastPrice: &postPx,
		Session:   "post",
		Source:    "moomoo·盘后",
		AsOf:      time.Now().UTC().Format(time.RFC3339),
	}}); err != nil {
		t.Fatal(err)
	}

	etLoc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	// Friday 2026-12-11 19:50 EST (post-market active) -> MUST persist snapshot (total = 751.20)
	friPost := time.Date(2026, 12, 11, 19, 50, 0, 0, etLoc)
	engine.recordCoverageGuardedSnapshotAt(ctx, friPost)

	latest1, ok, err := st.LatestIntradaySnapshot(ctx)
	if err != nil || !ok || latest1.Total != 751.20 {
		t.Fatalf("expected Friday post-market snapshot total=751.20, got ok=%v err=%v snap=%+v", ok, err, latest1)
	}

	// Switch stored quote to regular-close price (648.43) and advance to Friday 20:05 EST (closed)
	if err := st.UpsertQuotes(ctx, []domain.Quote{{
		Symbol:    "VOO",
		LastPrice: &regPx,
		Session:   "closed",
		Source:    "moomoo",
		AsOf:      time.Now().UTC().Format(time.RFC3339),
	}}); err != nil {
		t.Fatal(err)
	}
	engine.InvalidateCache()

	friClosed := time.Date(2026, 12, 11, 20, 5, 0, 0, etLoc)
	engine.recordCoverageGuardedSnapshotAt(ctx, friClosed)
	satClosed := time.Date(2026, 12, 12, 10, 0, 0, 0, etLoc)
	engine.recordCoverageGuardedSnapshotAt(ctx, satClosed)

	// Must NOT have appended any closed-session cliff drop or weekend flat line
	latest2, ok, err := st.LatestIntradaySnapshot(ctx)
	if err != nil || !ok {
		t.Fatalf("LatestIntradaySnapshot error: ok=%v err=%v", ok, err)
	}
	if latest2.Timestamp != latest1.Timestamp || latest2.Total != 751.20 {
		t.Fatalf("expected off-market refresh to preserve Friday post-market tail (ts=%d total=751.20), got ts=%d total=%.2f",
			latest1.Timestamp, latest2.Timestamp, latest2.Total)
	}
}
