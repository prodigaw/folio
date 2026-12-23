package trading

import (
	"context"
	"testing"
	"time"

	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

func TestAudit20261221_MockReplaceGuardrailAndLongGTCActiveOrder(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	cfg := config.Default()
	cfg.Trading.Enabled = true
	cfg.Trading.DryRun = true
	cfg.Trading.MaxOrderNotional = 50000
	svc := NewService(config.NewManager(cfg, true), st, nil, nil, nil, nil, nil, nil)

	// Save an active 100-day-old GTC mock order reserving $4000
	oldEntered := time.Now().UTC().AddDate(0, 0, -100).Format(time.RFC3339)
	lim := 200.0
	if err := st.SaveTradeOrder(ctx, domain.TradeOrder{
		OrderID:           "gtc-100d",
		Broker:            "schwab",
		AccountID:         "mock-acct",
		Symbol:            "AAPL",
		Side:              "BUY",
		OrderType:         "LIMIT",
		OrderMode:         "SHARES",
		Duration:          "GOOD_TILL_CANCEL",
		Quantity:          20,
		RemainingQuantity: 20,
		Price:             &lim,
		Status:            "WORKING",
		Mode:              "mock",
		EnteredTime:       oldEntered,
	}, "idem-gtc-100d", "hash-gtc-100d", "TEST_CREATE", nil); err != nil {
		t.Fatal(err)
	}

	acct := domain.TradeAccount{AccountHash: "mock-acct", Broker: "schwab", BuyingPower: 4500}
	orders, err := svc.listActiveOrdersForGuardrails(ctx, acct)
	if err != nil {
		t.Fatal(err)
	}
	if len(orders) != 1 || orders[0].OrderID != "gtc-100d" {
		t.Fatalf("expected 100d GTC order loaded by listActiveOrdersForGuardrails, got %+v", orders)
	}

	// Placing another $1000 BUY order must fail due to $4000 reserved by 100d GTC order (only $500 left).
	err = svc.enforceRiskGuardrails(ctx, acct, domain.OrderSpec{
		Symbol: "MSFT", Side: "BUY", OrderType: "LIMIT", OrderMode: "SHARES", Quantity: 10, Price: floatPtr(100),
	}, 10, 1000, false)
	if err == nil {
		t.Fatalf("expected buying-power guardrail error when 100d GTC order reserves $4000")
	}
}

func floatPtr(v float64) *float64 { return &v }
