package sqlite

import (
	"context"
	"testing"
	"time"

	"folio/internal/domain"
)

func TestAudit20261221_SumExternalCashFlowForDayTimezone(t *testing.T) {
	ctx := context.Background()
	st, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// 2026-12-20 18:00:00 UTC is:
	// - 2026-12-21 02:00:00 Asia/Shanghai
	// - 2026-12-20 13:00:00 America/New_York
	err = st.UpsertBrokerTransactions(ctx, []domain.BrokerTransaction{
		{
			TxID:        "dep:tz1",
			Broker:      "schwab",
			AccountID:   "acc1",
			TxType:      "DEPOSIT",
			NetAmount:   1500,
			Currency:    "USD",
			TradeDate:   "2026-12-20",
			TxTime:      "2026-12-20T18:00:00Z",
			Description: "Wire deposit",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	shLoc := domain.LoadTimezoneCached("Asia/Shanghai")
	nyLoc := domain.LoadTimezoneCached("America/New_York")

	gotSH, err := st.SumExternalCashFlowForDay(ctx, "2026-12-21", shLoc)
	if err != nil {
		t.Fatal(err)
	}
	if gotSH != 1500 {
		t.Fatalf("expected Asia/Shanghai 2026-12-21 cash flow 1500, got %v", gotSH)
	}

	gotNY20, err := st.SumExternalCashFlowForDay(ctx, "2026-12-20", nyLoc)
	if err != nil {
		t.Fatal(err)
	}
	if gotNY20 != 1500 {
		t.Fatalf("expected America/New_York 2026-12-20 cash flow 1500, got %v", gotNY20)
	}

	gotNY21, err := st.SumExternalCashFlowForDay(ctx, "2026-12-21", nyLoc)
	if err != nil {
		t.Fatal(err)
	}
	if gotNY21 != 0 {
		t.Fatalf("expected America/New_York 2026-12-21 cash flow 0, got %v", gotNY21)
	}
}

func TestAudit20261221_ListActiveTradeOrdersNoCutoff(t *testing.T) {
	ctx := context.Background()
	st, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	oldEntered := time.Now().UTC().AddDate(0, 0, -120).Format(time.RFC3339)
	err = st.SaveTradeOrder(ctx, domain.TradeOrder{
		OrderID:           "ord-gtc-old",
		BrokerOrderID:     "brk-gtc-old",
		Broker:            "schwab",
		AccountID:         "acc1",
		Account:           "Schwab Main",
		Symbol:            "AAPL",
		AssetType:         "EQUITY",
		Side:              "BUY",
		OrderType:         "LIMIT",
		OrderMode:         "SHARES",
		Session:           "NORMAL",
		Duration:          "GOOD_TILL_CANCEL",
		Quantity:          5,
		RemainingQuantity: 5,
		Status:            "WORKING",
		Mode:              "dry_run",
		EnteredTime:       oldEntered,
	}, "idem-gtc-old", "hash-gtc-old", "TEST_CREATE", nil)
	if err != nil {
		t.Fatal(err)
	}

	active, err := st.ListActiveTradeOrders(ctx, "dry_run", "acc1")
	if err != nil {
		t.Fatal(err)
	}
	if len(active) != 1 || active[0].OrderID != "ord-gtc-old" {
		t.Fatalf("expected 120d-old GTC order to be returned, got %+v", active)
	}
}
