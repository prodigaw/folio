package trading

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"folio/internal/adapters/ibkr"
	"folio/internal/adapters/schwab"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

func TestMapBrokerErrPreserves4xxStatus(t *testing.T) {
	err400 := mapBrokerErr("schwab", &schwab.APIError{Status: 400, Message: "Invalid orderId"})
	te, ok := err400.(*TradeError)
	if !ok {
		t.Fatalf("expected *TradeError, got %T", err400)
	}
	if te.Status != 400 {
		t.Fatalf("expected HTTP 400 for Schwab 4xx rejection, got %d", te.Status)
	}
	if te.Code != "schwab_api_error" {
		t.Fatalf("unexpected code %q", te.Code)
	}

	err429 := mapBrokerErr("schwab", &schwab.APIError{Status: 429, Message: "rate limited"}).(*TradeError)
	if err429.Status != 429 {
		t.Fatalf("expected HTTP 429, got %d", err429.Status)
	}

	err500 := mapBrokerErr("schwab", &schwab.APIError{Status: 500, Message: "upstream down"}).(*TradeError)
	if err500.Status != 502 {
		t.Fatalf("expected HTTP 502 for upstream 5xx, got %d", err500.Status)
	}

	ib400 := mapBrokerErr("ibkr", &ibkr.APIError{Status: 400, Message: "未在 IBKR MCP 合约库找到标的 FFAI"}).(*TradeError)
	if ib400.Status != 400 || ib400.Code != "ibkr_api_error" {
		t.Fatalf("expected HTTP 400 ibkr_api_error, got %d %q", ib400.Status, ib400.Code)
	}

	ibAuth := mapBrokerErr("ibkr", fmt.Errorf("%w: expired", ibkr.ErrMCPAuthRequired)).(*TradeError)
	if ibAuth.Status != 401 || ibAuth.Code != "ibkr_auth" {
		t.Fatalf("expected HTTP 401 ibkr_auth, got %d %q", ibAuth.Status, ibAuth.Code)
	}

	ib503 := mapBrokerErr("ibkr", &ibkr.APIError{Status: 502, Message: "upstream timeout"}).(*TradeError)
	if ib503.Status != 503 {
		t.Fatalf("expected HTTP 503 for IBKR upstream 5xx, got %d", ib503.Status)
	}
}

func TestBrokerRulesErrorUsesAccurateBrokerLabel(t *testing.T) {
	p := 0.05
	_, err := domain.ValidateOrderInputWithRules(domain.OrderInput{
		Symbol:    "FFAI",
		Side:      "BUY",
		OrderMode: "SHARES",
		Quantity:  0.5,
		OrderType: "LIMIT",
		Session:   "NORMAL",
		Duration:  "DAY",
		Price:     &p,
	}, rulesForAccount(domain.TradeAccount{
		Broker:       "ibkr",
		BrokerLabel:  "Interactive Brokers",
		Capabilities: domain.BrokerCapabilities{FractionalShares: false, DollarOrders: false},
	}))
	if err == nil {
		t.Fatal("expected fractional error for IBKR MCP")
	}
	if !strings.Contains(err.Error(), "IBKR 远程 MCP") || strings.Contains(err.Error(), "嘉信") {
		t.Fatalf("unexpected error label for IBKR MCP fractional rejection: %q", err.Error())
	}
}

func newTestMockTradingService(t *testing.T, balances []domain.CashBalance, allowed []string) (*Service, *sqlite.Store, *config.Manager) {
	t.Helper()
	st, err := sqlite.Open(filepath.Join(t.TempDir(), "trading.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	if len(balances) > 0 {
		if err := st.SaveCashBalances(context.Background(), balances, "mock"); err != nil {
			t.Fatal(err)
		}
	}

	cfg := config.Default()
	cfg.Trading.Enabled = true
	cfg.Trading.RequirePreview = true
	cfg.Trading.MaxOrderNotional = 50000
	cfg.Trading.AllowedAccounts = allowed
	cfgMgr := config.NewManager(cfg, true)
	svc := NewService(cfgMgr, st, nil, nil, nil, nil, nil, nil)
	return svc, st, cfgMgr
}

func TestSubmitOrderPreviewTokenReplayConcurrency(t *testing.T) {
	ctx := context.Background()
	svc, _, _ := newTestMockTradingService(t, []domain.CashBalance{
		{
			AccountID:        "acct1",
			Broker:           "schwab",
			AccountLabel:     "…1234",
			Currency:         "USD",
			Amount:           decimal.NewFromInt(100000),
			BuyingPower:      decimal.NewFromInt(100000),
			LiquidationValue: decimal.NewFromInt(100000),
		},
	}, nil)

	px := 100.0
	input := domain.OrderInput{
		AccountHash: "acct1",
		Symbol:      "NVDA",
		Side:        "BUY",
		OrderMode:   "SHARES",
		Quantity:    1,
		OrderType:   "LIMIT",
		Session:     "NORMAL",
		Duration:    "DAY",
		Price:       &px,
	}
	prev, err := svc.PreviewOrder(ctx, input)
	if err != nil {
		t.Fatalf("PreviewOrder failed: %v", err)
	}

	const n = 8
	startCh := make(chan struct{})
	var wg sync.WaitGroup
	errs := make([]error, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-startCh
			_, errs[idx] = svc.SubmitOrder(ctx, SubmitInput{
				OrderInput:     input,
				PreviewToken:   prev.PreviewToken,
				IdempotencyKey: fmt.Sprintf("idem-replay-%02d", idx),
			}, "")
		}(i)
	}
	close(startCh)
	wg.Wait()

	okCount, failCount := 0, 0
	for _, e := range errs {
		if e == nil {
			okCount++
		} else {
			failCount++
		}
	}
	if okCount != 1 || failCount != n-1 {
		t.Fatalf("expected exactly 1 success and %d rejections on preview token replay, got ok=%d fail=%d errs=%v", n-1, okCount, failCount, errs)
	}
}

func TestSubmitOrderConcurrentBuyingPowerSerialization(t *testing.T) {
	ctx := context.Background()
	svc, _, _ := newTestMockTradingService(t, []domain.CashBalance{
		{
			AccountID:        "acct1",
			Broker:           "schwab",
			AccountLabel:     "…1234",
			Currency:         "USD",
			Amount:           decimal.NewFromInt(1000),
			BuyingPower:      decimal.NewFromInt(1000),
			LiquidationValue: decimal.NewFromInt(1000),
		},
	}, nil)

	px := 100.0
	in1 := domain.OrderInput{
		AccountHash: "acct1",
		Symbol:      "NVDA",
		Side:        "BUY",
		OrderMode:   "SHARES",
		Quantity:    8,
		OrderType:   "LIMIT",
		Session:     "NORMAL",
		Duration:    "DAY",
		Price:       &px,
	}
	in2 := in1
	in2.Symbol = "AAPL"

	prev1, err := svc.PreviewOrder(ctx, in1)
	if err != nil {
		t.Fatalf("PreviewOrder 1 failed: %v", err)
	}
	prev2, err := svc.PreviewOrder(ctx, in2)
	if err != nil {
		t.Fatalf("PreviewOrder 2 failed: %v", err)
	}

	startCh := make(chan struct{})
	var wg sync.WaitGroup
	errs := make([]error, 2)
	inputs := []struct {
		in  domain.OrderInput
		tok string
		key string
	}{
		{in1, prev1.PreviewToken, "idem-bp-concurrent-01"},
		{in2, prev2.PreviewToken, "idem-bp-concurrent-02"},
	}
	for i := range inputs {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-startCh
			_, errs[idx] = svc.SubmitOrder(ctx, SubmitInput{
				OrderInput:     inputs[idx].in,
				PreviewToken:   inputs[idx].tok,
				IdempotencyKey: inputs[idx].key,
			}, "")
		}(i)
	}
	close(startCh)
	wg.Wait()

	okCount, bpRejectCount := 0, 0
	for _, e := range errs {
		if e == nil {
			okCount++
			continue
		}
		if te, ok := e.(*TradeError); ok && te.Code == "insufficient_buying_power" {
			bpRejectCount++
		}
	}
	if okCount != 1 || bpRejectCount != 1 {
		t.Fatalf("expected 1 fill and 1 insufficient_buying_power rejection, got ok=%d bpReject=%d errs=%v", okCount, bpRejectCount, errs)
	}
}

func TestAllowedAccountsEnforcedInMockAndCancel(t *testing.T) {
	ctx := context.Background()
	svc, st, _ := newTestMockTradingService(t, []domain.CashBalance{
		{AccountID: "acct-allowed", Broker: "schwab", AccountLabel: "…1111", Currency: "USD", Amount: decimal.NewFromInt(5000), BuyingPower: decimal.NewFromInt(5000)},
		{AccountID: "acct-blocked", Broker: "schwab", AccountLabel: "…9999", Currency: "USD", Amount: decimal.NewFromInt(5000), BuyingPower: decimal.NewFromInt(5000)},
	}, []string{"acct-allowed"})

	accts, err := svc.ListAccounts(ctx, true)
	if err != nil {
		t.Fatalf("ListAccounts failed: %v", err)
	}
	if len(accts) != 1 || accts[0].AccountID != "acct-allowed" {
		t.Fatalf("expected only acct-allowed in ListAccounts, got %+v", accts)
	}

	px := 100.0
	if err := st.SaveTradeOrder(ctx, domain.TradeOrder{
		OrderID:           "MOCK-BLOCKED1",
		Broker:            "schwab",
		AccountID:         "acct-blocked",
		Account:           "…9999",
		Symbol:            "NVDA",
		AssetType:         "EQUITY",
		Side:              "BUY",
		OrderType:         "LIMIT",
		OrderMode:         "SHARES",
		Session:           "NORMAL",
		Duration:          "DAY",
		Quantity:          1,
		RemainingQuantity: 1,
		Price:             &px,
		Status:            "WORKING",
		Mode:              "mock",
		Editable:          true,
		Cancelable:        true,
	}, "idem-seeded-blocked", "hash-1", "test", nil); err != nil {
		t.Fatal(err)
	}

	_, err = svc.CancelOrder(ctx, "MOCK-BLOCKED1", "")
	if err == nil {
		t.Fatal("expected CancelOrder on disallowed account to fail")
	}
	te, ok := err.(*TradeError)
	if !ok || te.Status != 403 || te.Code != "account_not_allowed" {
		t.Fatalf("expected 403 account_not_allowed, got %T (%v)", err, err)
	}
}

func TestSchwabAccountHashesDoesNotBlockIBKR(t *testing.T) {
	cfg := config.Default()
	cfg.Trading.Enabled = true
	cfg.Trading.DryRun = true
	cfg.Schwab.AccountHashes = []string{"schwab-allowed-hash"}
	cfgMgr := config.NewManager(cfg, false)
	svc := NewService(cfgMgr, nil, nil, nil, nil, nil, nil, nil)

	if !svc.isAccountAllowed("schwab", "schwab-allowed-hash", "Schwab …1111") {
		t.Fatal("expected whitelisted schwab hash to be allowed")
	}
	if svc.isAccountAllowed("schwab", "schwab-other-hash", "Schwab …9999") {
		t.Fatal("expected non-whitelisted schwab hash to be blocked")
	}
	if svc.isAccountAllowed("", "schwab-other-hash", "Schwab …9999") {
		t.Fatal("expected empty broker with non-whitelisted hash to fall back to Schwab allowlist")
	}
	if !svc.isAccountAllowed("ibkr", "U***8801", "IBKR …8801") {
		t.Fatal("expected Schwab.AccountHashes allowlist never to block IBKR accounts")
	}
}

func TestEnrichLiveOrderTimesBackfillsEnteredAndFilledTimestamps(t *testing.T) {
	ctx := context.Background()
	svc, st, _ := newTestMockTradingService(t, nil, nil)

	// Seed a local live order submitted 10 minutes earlier than IBKR's lastExecutionTime
	if err := st.SaveTradeOrder(ctx, domain.TradeOrder{
		OrderID:       "IB-9001",
		BrokerOrderID: "IB-9001",
		Broker:        "ibkr",
		AccountID:     "ibkr-mcp-primary",
		Account:       "IBKR MCP",
		Symbol:        "VOO",
		AssetType:     "ETF",
		Side:          "BUY",
		OrderType:     "LIMIT",
		OrderMode:     "SHARES",
		Quantity:      1,
		Status:        "ACCEPTED",
		Mode:          "live",
		EnteredTime:   "2026-12-22T14:20:00Z",
	}, "idem-live-1", "hash-live-1", "submitted_live", nil); err != nil {
		t.Fatal(err)
	}

	// Seed a synced broker trade transaction for an order whose broker response lacked FilledTime
	if err := st.UpsertBrokerTransactions(ctx, []domain.BrokerTransaction{
		{
			TxID:         "ibkr:exec-9002",
			Broker:       "ibkr",
			AccountID:    "ibkr-mcp-primary",
			AccountLabel: "IBKR MCP",
			TxType:       "TRADE",
			Symbol:       "QQQ",
			AssetType:    "ETF",
			Side:         "BUY",
			Quantity:     2,
			Price:        500,
			NetAmount:    -1000,
			OrderID:      "IB-9002",
			TradeDate:    "2026-12-22",
			TxTime:       "2026-12-22T15:02:11Z",
		},
	}); err != nil {
		t.Fatal(err)
	}

	orders := []domain.TradeOrder{
		{
			OrderID:        "IB-9001",
			BrokerOrderID:  "IB-9001",
			Broker:         "ibkr",
			Status:         "FILLED",
			FilledQuantity: 1,
			EnteredTime:    "2026-12-22T14:30:00Z",
			FilledTime:     "2026-12-22T14:30:00Z",
			CloseTime:      "2026-12-22T14:30:00Z",
		},
		{
			OrderID:        "IB-9002",
			BrokerOrderID:  "IB-9002",
			Broker:         "ibkr",
			Status:         "FILLED",
			FilledQuantity: 2,
			EnteredTime:    "2026-12-22T15:00:00Z",
		},
	}

	svc.enrichLiveOrderTimes(ctx, orders, 14, "")

	if orders[0].EnteredTime != "2026-12-22T14:20:00Z" || orders[0].FilledTime != "2026-12-22T14:30:00Z" {
		t.Fatalf("expected IB-9001 EnteredTime backfilled to local submit time, got %+v", orders[0])
	}
	if orders[1].FilledTime != "2026-12-22T15:02:11Z" || orders[1].CloseTime != "2026-12-22T15:02:11Z" {
		t.Fatalf("expected IB-9002 FilledTime/CloseTime backfilled from broker_transactions, got %+v", orders[1])
	}
}
