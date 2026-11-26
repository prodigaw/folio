package sqlite_test

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

func TestStoreNormalizedPositionsQuotesCOALESCEAndWatchlistSticky(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// 1. Multi-account & multi-broker normalized positions
	diff, err := st.ReplaceBrokerPositions(ctx, "schwab", []domain.AccountPosition{
		{AccountID: "h1", Broker: "schwab", AccountLabel: "…4402", Symbol: "NVDA", AssetType: "EQUITY", Quantity: decimal.NewFromFloat(10.5), AvgCost: decimal.NewFromInt(100), Currency: "USD", Source: "schwab-api"},
	})
	if err != nil || !diff.Changed || len(diff.Added) != 1 {
		t.Fatalf("unexpected schwab diff=%+v err=%v", diff, err)
	}

	diffIB, err := st.ReplaceBrokerPositions(ctx, "ibkr", []domain.AccountPosition{
		{AccountID: "U8801", Broker: "ibkr", AccountLabel: "U***8801", Symbol: "NVDA", AssetType: "EQUITY", Quantity: decimal.NewFromFloat(5.25), AvgCost: decimal.NewFromInt(120), Currency: "USD", Source: "ibkr-api"},
	})
	if err != nil || !diffIB.Changed {
		t.Fatalf("unexpected ibkr diff=%+v err=%v", diffIB, err)
	}

	// Updating schwab must NEVER wipe ibkr positions!
	_, err = st.ReplaceBrokerPositions(ctx, "schwab", []domain.AccountPosition{
		{AccountID: "h1", Broker: "schwab", AccountLabel: "…4402", Symbol: "NVDA", AssetType: "EQUITY", Quantity: decimal.NewFromFloat(11.5), AvgCost: decimal.NewFromInt(105), Currency: "USD", Source: "schwab-api"},
	})
	if err != nil {
		t.Fatal(err)
	}
	posAll, err := st.GetAccountPositions(ctx)
	if err != nil || len(posAll) != 2 {
		t.Fatalf("expected both schwab and ibkr positions preserved, got %+v err=%v", posAll, err)
	}
	accts, err := st.ListAccounts(ctx)
	if err != nil || len(accts) != 2 {
		t.Fatalf("expected 2 accounts with distinct brokers, got %+v", accts)
	}
	brokersFound := map[string]bool{}
	for _, a := range accts {
		brokersFound[a.Broker] = true
	}
	if !brokersFound["schwab"] || !brokersFound["ibkr"] {
		t.Fatalf("expected both schwab & ibkr brokers preserved, got %+v", accts)
	}

	// 2. Quote metrics COALESCE preservation when secondary quote source writes nil Metrics
	p1 := decimal.NewFromFloat(142.5)
	p2 := decimal.NewFromFloat(143.25)
	if err := st.UpsertQuotes(ctx, []domain.Quote{
		{Symbol: "NVDA", LastPrice: &p1, Source: "moomoo", Metrics: map[string]any{"pe": 52.4, "divy": 0.03}},
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertQuotes(ctx, []domain.Quote{
		{Symbol: "NVDA", LastPrice: &p2, Source: "schwab", Metrics: nil},
	}); err != nil {
		t.Fatal(err)
	}
	q, ok, err := st.GetQuote(ctx, "NVDA")
	if err != nil || !ok {
		t.Fatalf("GetQuote failed: ok=%v err=%v", ok, err)
	}
	if q.LastPrice.String() != "143.25" || q.Metrics["pe"] != 52.4 {
		t.Fatalf("COALESCE failed: price=%s metrics=%+v", q.LastPrice, q.Metrics)
	}

	// 3. Watchlist sticky ownership state machine
	_ = st.RecordWatchlistAction(ctx, "moomoo", "Schwab", "NVDA", "add", true, "")
	_ = st.RecordWatchlistAction(ctx, "moomoo", "Schwab", "NVDA", "keep", true, "")
	_ = st.RecordWatchlistAction(ctx, "moomoo", "Schwab", "MANUAL", "keep", true, "")

	wl, _ := st.ListWatchlistItems(ctx, "moomoo", "Schwab")
	if !wl["NVDA"].AddedBySystem || wl["MANUAL"].AddedBySystem {
		t.Fatalf("watchlist sticky state unexpected: %+v", wl)
	}
}

func TestLedgerTablesMarginBenchmarksAndOrdersV2(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	if err := st.UpsertAccounts(ctx, []domain.Account{{
		ID: "U8801", Broker: "ibkr", AccountNumberMasked: "U***8801", DisplayName: "IBKR Margin", Currency: "USD", IsActive: true,
	}}); err != nil {
		t.Fatal(err)
	}

	// Transactions
	err = st.UpsertBrokerTransactions(ctx, []domain.BrokerTransaction{
		{
			TxID: "tx-1", Broker: "ibkr", AccountID: "U8801", AccountLabel: "U***8801",
			TxType: "TRADE", Symbol: "NVDA", Side: "BUY", Quantity: 2.5, Price: 130, NetAmount: -325,
			TradeDate: "2026-11-20", TxTime: "2026-11-20T15:00:00Z", Description: "BUY 2.5 NVDA",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	txs, err := st.ListBrokerTransactions(ctx, sqlite.TransactionFilter{Symbol: "NVDA"})
	if err != nil || len(txs) != 1 || txs[0].Quantity != 2.5 {
		t.Fatalf("ListBrokerTransactions got %+v err=%v", txs, err)
	}

	// Margin snapshots
	err = st.UpsertMarginSnapshots(ctx, "ibkr", []domain.MarginSnapshot{{
		AccountID: "U8801", Broker: "ibkr", AccountType: "MARGIN", Equity: 50000, BuyingPower: 100000, MarginBalance: 10000, MaintenanceReq: 15000,
	}})
	if err != nil {
		t.Fatal(err)
	}
	ms, err := st.ListMarginSnapshots(ctx)
	if err != nil || len(ms) != 1 || ms[0].MarginUsagePct != 20 {
		t.Fatalf("ListMarginSnapshots got %+v err=%v", ms, err)
	}

	// Benchmark bars & research cache
	err = st.UpsertBenchmarkBars(ctx, []domain.BenchmarkBar{{
		Symbol: "SPY", Granularity: "daily", BarDate: "2026-11-20", Timestamp: 1795132800, Open: 580, High: 585, Low: 579, Close: 584,
	}})
	if err != nil {
		t.Fatal(err)
	}
	bars, err := st.QueryBenchmarkBars(ctx, "SPY", "daily", "2026-11-01")
	if err != nil || len(bars) != 1 || bars[0].Close != 584 {
		t.Fatalf("QueryBenchmarkBars got %+v err=%v", bars, err)
	}

	if err := st.SaveResearchCache(ctx, "NVDA", "financials", map[string]any{"eps": 1.25}, time.Hour); err != nil {
		t.Fatal(err)
	}
	raw, _, expired, ok := st.LoadResearchCache(ctx, "NVDA", "financials")
	if !ok || expired || len(raw) == 0 {
		t.Fatalf("LoadResearchCache failed: ok=%v expired=%v", ok, expired)
	}

	// Trade order v2 fields (broker, order_mode, cash_amount)
	cashAmt := 250.0
	err = st.SaveTradeOrder(ctx, domain.TradeOrder{
		OrderID: "MOCK-IBKR-1", Broker: "ibkr", AccountID: "U8801", Account: "U***8801",
		Symbol: "NVDA", AssetType: "EQUITY", Side: "BUY", OrderType: "MARKET", OrderMode: "DOLLARS",
		Session: "NORMAL", Duration: "DAY", Quantity: 0, CashAmount: &cashAmt, Status: "FILLED", Mode: "mock",
	}, "idem-ibkr-1", "hash-1", "submitted_mock", nil)
	if err != nil {
		t.Fatal(err)
	}
	ord, found, err := st.GetTradeOrder(ctx, "MOCK-IBKR-1")
	if err != nil || !found || ord.Broker != "ibkr" || ord.OrderMode != "DOLLARS" || ord.CashAmount == nil || *ord.CashAmount != 250 {
		t.Fatalf("GetTradeOrder v2 fields unexpected: %+v found=%v err=%v", ord, found, err)
	}
}

func TestMigrateScientificBrokerIDs(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "folio.db")

	st, err := sqlite.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	err = st.UpsertBrokerTransactions(ctx, []domain.BrokerTransaction{
		{
			TxID:       "schwab:1.37362789402e+11",
			Broker:     "schwab",
			AccountID:  "h1",
			TxType:     "TRADE",
			Symbol:     "COHR",
			Side:       "BUY",
			Quantity:   0.01,
			Price:      125,
			NetAmount:  -1.25,
			OrderID:    "1.00880595253e+12",
			TradeDate:  "2026-11-25",
			TxTime:     "2026-11-25T15:00:00Z",
		},
		{
			TxID:       "schwab:1.37362788452e+11",
			Broker:     "schwab",
			AccountID:  "h1",
			TxType:     "TRADE",
			Symbol:     "LRCX",
			Side:       "BUY",
			Quantity:   0.006,
			Price:      80,
			NetAmount:  -0.48,
			OrderID:    "1.008805952399e+12",
			TradeDate:  "2026-11-25",
			TxTime:     "2026-11-25T15:01:00Z",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	// Re-open triggers migrateScientificBrokerIDs()
	st2, err := sqlite.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()

	txs, err := st2.ListBrokerTransactions(ctx, sqlite.TransactionFilter{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(txs) != 2 {
		t.Fatalf("expected 2 migrated txs, got %d", len(txs))
	}
	gotBySym := map[string]domain.BrokerTransaction{}
	for _, tx := range txs {
		gotBySym[tx.Symbol] = tx
	}
	if gotBySym["COHR"].TxID != "schwab:137362789402" || gotBySym["COHR"].OrderID != "1008805952530" {
		t.Fatalf("unexpected COHR migrated tx: %+v", gotBySym["COHR"])
	}
	if gotBySym["LRCX"].TxID != "schwab:137362788452" || gotBySym["LRCX"].OrderID != "1008805952399" {
		t.Fatalf("unexpected LRCX migrated tx: %+v", gotBySym["LRCX"])
	}
}
