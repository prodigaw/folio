package sqlite_test

import (
	"context"
	"database/sql"
	"fmt"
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

	nowTS := time.Now().UTC().Truncate(5 * time.Minute).Unix()
	err = st.UpsertBenchmarkBars(ctx, []domain.BenchmarkBar{
		{Symbol: "QQQ", Granularity: "intraday", BarDate: time.Unix(nowTS-300, 0).UTC().Format("2006-01-02T15:04:05Z"), Timestamp: nowTS - 300, Open: 500, High: 501, Low: 499, Close: 500.5},
		{Symbol: "QQQ", Granularity: "intraday", BarDate: time.Unix(nowTS, 0).UTC().Format("2006-01-02T15:04:05Z"), Timestamp: nowTS, Open: 500.5, High: 502, Low: 500, Close: 501.8},
	})
	if err != nil {
		t.Fatal(err)
	}
	intraBars, err := st.QueryBenchmarkBarsSinceTS(ctx, "QQQ", "intraday", nowTS-600)
	if err != nil || len(intraBars) != 2 || intraBars[1].Close != 501.8 {
		t.Fatalf("QueryBenchmarkBarsSinceTS got %+v err=%v", intraBars, err)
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
			TxID:      "schwab:1.37362789402e+11",
			Broker:    "schwab",
			AccountID: "h1",
			TxType:    "TRADE",
			Symbol:    "COHR",
			Side:      "BUY",
			Quantity:  0.01,
			Price:     125,
			NetAmount: -1.25,
			OrderID:   "1.00880595253e+12",
			TradeDate: "2026-11-25",
			TxTime:    "2026-11-25T15:00:00Z",
		},
		{
			TxID:      "schwab:1.37362788452e+11",
			Broker:    "schwab",
			AccountID: "h1",
			TxType:    "TRADE",
			Symbol:    "LRCX",
			Side:      "BUY",
			Quantity:  0.006,
			Price:     80,
			NetAmount: -0.48,
			OrderID:   "1.008805952399e+12",
			TradeDate: "2026-11-25",
			TxTime:    "2026-11-25T15:01:00Z",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	// Simulate upgrading a pre-v8 database so migrateScientificBrokerIDs() runs once on v8 upgrade.
	rawDB, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := rawDB.Exec("PRAGMA user_version = 7"); err != nil {
		_ = rawDB.Close()
		t.Fatal(err)
	}
	if err := rawDB.Close(); err != nil {
		t.Fatal(err)
	}

	// Re-open triggers migrateScientificBrokerIDs() on v7 -> v8 upgrade.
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

func TestQueryEquityCurveTimeScales(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// Align base to a 1-hour boundary 3 hours ago so all points fall inside both 1d and 1w windows.
	now := time.Now().UTC()
	baseTS := ((now.Add(-3 * time.Hour).Unix()) / 3600) * 3600
	baseDay := time.Unix(baseTS, 0).UTC().Format("2006-01-02")

	// Seed 12 consecutive 10-minute snapshots spanning two 1-hour buckets:
	// Bucket 0 [baseTS, baseTS+3600): close total=1025, sumCF=75
	// Bucket 1 [baseTS+3600, baseTS+7200): close total=1055, sumCF=5
	samples := []struct {
		offsetSec int64
		mv        float64
		cash      float64
		cf        float64
	}{
		{0, 900, 100, 0},
		{600, 905, 100, 20},
		{1200, 910, 100, 30},
		{1800, 915, 100, 0},
		{2400, 920, 100, 0},
		{3000, 925, 100, 25},
		{3600, 930, 100, 10},
		{4200, 935, 100, 0},
		{4800, 940, 100, 0},
		{5400, 945, 100, 0},
		{6000, 950, 100, 0},
		{6600, 955, 100, -5},
	}
	for _, s := range samples {
		ts := baseTS + s.offsetSec
		if err := st.RecordEquitySnapshots(ctx, domain.EquitySnapshot{
			Day:           time.Unix(ts, 0).UTC().Format("2006-01-02"),
			Timestamp:     ts,
			MarketValue:   s.mv,
			CostBasis:     800,
			UnrealizedPL:  s.mv - 800,
			Cash:          s.cash,
			Total:         s.mv + s.cash,
			NetCashFlow:   s.cf,
			PricedCount:   5,
			TotalCount:    5,
			CoverageRatio: 1.0,
		}); err != nil {
			t.Fatal(err)
		}
	}

	// 1d MUST preserve native 10-minute (600s) resolution
	rows1d, err := st.QueryEquityCurve(ctx, "1d", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows1d) != 12 {
		t.Fatalf("1d expected 12 10-minute points, got %d: %+v", len(rows1d), rows1d)
	}
	for i := 1; i < len(rows1d); i++ {
		if diff := rows1d[i].Timestamp - rows1d[i-1].Timestamp; diff != 600 {
			t.Fatalf("1d expected 600s step at idx %d, got %ds", i, diff)
		}
	}

	// 1w MUST downsample intraday snapshots to 1-hour (3600s) buckets
	rows1w, err := st.QueryEquityCurve(ctx, "1w", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows1w) != 2 {
		t.Fatalf("1w expected 2 1-hour buckets, got %d: %+v", len(rows1w), rows1w)
	}
	if rows1w[0].Timestamp != baseTS || rows1w[0].Total != 1025 || rows1w[0].NetCashFlow != 75 {
		t.Fatalf("1w bucket[0] unexpected: %+v", rows1w[0])
	}
	if rows1w[1].Timestamp != baseTS+3600 || rows1w[1].Total != 1055 || rows1w[1].NetCashFlow != 5 {
		t.Fatalf("1w bucket[1] unexpected: %+v", rows1w[1])
	}
	if rows1w[0].Day != baseDay {
		t.Fatalf("1w bucket[0] day mismatch: got %s want %s", rows1w[0].Day, baseDay)
	}

	// Verify earlier daily fallback rows stay intact alongside 1-hour intraday buckets when <4 intraday days exist
	earlierDay := now.AddDate(0, 0, -4).Format("2006-01-02")
	if err := st.BulkInsertSnapshots(ctx, []domain.EquitySnapshot{{
		Granularity:   "daily",
		BucketKey:     earlierDay,
		Day:           earlierDay,
		Timestamp:     now.AddDate(0, 0, -4).Unix(),
		MarketValue:   880,
		CostBasis:     800,
		UnrealizedPL:  80,
		Cash:          100,
		Total:         980,
		PricedCount:   5,
		TotalCount:    5,
		CoverageRatio: 1.0,
	}}); err != nil {
		t.Fatal(err)
	}
	rows1wMerged, err := st.QueryEquityCurve(ctx, "1w", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows1wMerged) != 3 || rows1wMerged[0].Granularity != "daily" || rows1wMerged[1].Timestamp != baseTS || rows1wMerged[2].Timestamp != baseTS+3600 {
		t.Fatalf("1w merged daily+1h unexpected: %+v", rows1wMerged)
	}
}

func TestDailyKlineCacheUpsertAndReplace(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	seed := []domain.KlineBar{
		{Time: 1700000000, Open: 100, High: 105, Low: 99, Close: 104, Volume: 1000},
		{Time: 1700086400, Open: 104, High: 108, Low: 103, Close: 107, Volume: 1200},
	}
	if err := st.UpsertDailyKlineCache(ctx, "NVDA", seed, "schwab", false); err != nil {
		t.Fatal(err)
	}
	got, src, upd, err := st.QueryDailyKlineCache(ctx, "nvda")
	if err != nil || src != "schwab" || upd.IsZero() || len(got) != 2 || got[1].Close != 107 {
		t.Fatalf("QueryDailyKlineCache unexpected: len=%d src=%q err=%v", len(got), src, err)
	}

	// Replace all (e.g. post-split) must cleanly remove stale timestamps
	replaced := []domain.KlineBar{
		{Time: 1700086400, Open: 52, High: 54, Low: 51.5, Close: 53.5, Volume: 2400},
	}
	if err := st.UpsertDailyKlineCache(ctx, "NVDA", replaced, "schwab", true); err != nil {
		t.Fatal(err)
	}
	got2, _, _, err := st.QueryDailyKlineCache(ctx, "NVDA")
	if err != nil || len(got2) != 1 || got2[0].Close != 53.5 {
		t.Fatalf("replaceAll unexpected: %+v err=%v", got2, err)
	}
}

func TestDailyKlineCacheDeduplicatesSameDayAndMigratesLegacyDuplicates(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "kline_dedup.db")
	st, err := sqlite.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}

	dec1EST := time.Date(2026, 12, 1, 5, 0, 0, 0, time.UTC).Unix()
	dec1CST := time.Date(2026, 12, 1, 6, 0, 0, 0, time.UTC).Unix()
	dec2EST := time.Date(2026, 12, 2, 5, 0, 0, 0, time.UTC).Unix()
	dec2CST := time.Date(2026, 12, 2, 6, 0, 0, 0, time.UTC).Unix()

	// 1. Seed preliminary 05:00 UTC Dec 1 candle
	if err := st.UpsertDailyKlineCache(ctx, "GOOG", []domain.KlineBar{
		{Time: dec1EST, Open: 291.77, High: 298.15, Low: 291.25, Close: 295.0, Volume: 30496154},
	}, "schwab", false); err != nil {
		t.Fatal(err)
	}
	// 2. Incremental tail upsert brings settled 06:00 UTC Dec 1 + dual Dec 2 candles
	if err := st.UpsertDailyKlineCache(ctx, "GOOG", []domain.KlineBar{
		{Time: dec1CST, Open: 291.77, High: 298.15, Low: 291.25, Close: 296.6, Volume: 30750530},
		{Time: dec2EST, Open: 295.32, High: 296.38, Low: 287.55, Close: 288.49, Volume: 20889101},
		{Time: dec2CST, Open: 295.32, High: 296.38, Low: 287.55, Close: 288.49, Volume: 21050862},
	}, "schwab", false); err != nil {
		t.Fatal(err)
	}
	got, _, _, err := st.QueryDailyKlineCache(ctx, "GOOG")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("expected 2 deduplicated bars after incremental upsert, got %d: %+v", len(got), got)
	}
	if got[0].Time != dec1CST || got[0].Close != 296.6 || got[1].Time != dec2CST || got[1].Volume != 21050862 {
		t.Fatalf("unexpected settled bars: %+v", got)
	}

	// 3. Simulate legacy v6 database containing duplicate 05:00 & 06:00 rows, then reopen to verify v7 migration purges them
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO kline_daily_cache (symbol, bar_ts, open, high, low, close, volume, source, updated_at)
			VALUES ('AMAT', ?, 339.5, 340.0, 326.0, 331.23, 7153564, 'schwab', '2026-12-03T08:09:00Z'),
			       ('AMAT', ?, 339.5, 340.0, 326.0, 331.23, 7176535, 'schwab', '2026-12-03T08:09:00Z')
		`, dec2EST, dec2CST); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `PRAGMA user_version = 6`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	_ = st.Close()

	st2, err := sqlite.Open(dbPath)
	if err != nil {
		t.Fatalf("reopen for v7 migration: %v", err)
	}
	defer st2.Close()

	amatBars, _, _, err := st2.QueryDailyKlineCache(ctx, "AMAT")
	if err != nil {
		t.Fatal(err)
	}
	if len(amatBars) != 1 || amatBars[0].Time != dec2CST || amatBars[0].Volume != 7176535 {
		t.Fatalf("expected v7 migration to keep only settled 06:00 UTC AMAT bar, got %+v", amatBars)
	}
}

func TestQueryEquityCurvePreservesClosedFlatLine(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// Closed/off-hours snapshots remain visible as a flat horizontal line through current time
	now := time.Now().UTC()
	baseTS := ((now.Add(-6 * time.Hour).Unix()) / 600) * 600
	totals := []float64{100, 101, 102, 103, 104, 104, 104, 104, 104}
	for i, tot := range totals {
		ts := baseTS + int64(i)*600
		if err := st.RecordEquitySnapshots(ctx, domain.EquitySnapshot{
			Day:           time.Unix(ts, 0).UTC().Format("2006-01-02"),
			Timestamp:     ts,
			MarketValue:   tot - 10,
			CostBasis:     90,
			UnrealizedPL:  tot - 100,
			Cash:          10,
			Total:         tot,
			PricedCount:   5,
			TotalCount:    5,
			CoverageRatio: 1.0,
		}); err != nil {
			t.Fatal(err)
		}
	}

	rows1d, err := st.QueryEquityCurve(ctx, "1d", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows1d) != len(totals) {
		t.Fatalf("expected all %d points including closed flat line, got %d", len(totals), len(rows1d))
	}
	if rows1d[len(rows1d)-1].Timestamp != baseTS+int64(len(totals)-1)*600 {
		t.Fatalf("expected curve to extend to latest closed timestamp, got %+v", rows1d[len(rows1d)-1])
	}

	latest, ok, err := st.LatestIntradaySnapshot(ctx)
	if err != nil || !ok || latest.Total != 104 {
		t.Fatalf("LatestIntradaySnapshot unexpected: ok=%v err=%v latest=%+v", ok, err, latest)
	}
}

func TestQueryEquityCurve1DWindowIs24Hours(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC()
	staleTS := ((now.Add(-25 * time.Hour).Unix()) / 600) * 600
	recentBaseTS := ((now.Add(-2 * time.Hour).Unix()) / 600) * 600

	for _, ts := range []int64{staleTS, recentBaseTS, recentBaseTS + 600} {
		if err := st.RecordEquitySnapshots(ctx, domain.EquitySnapshot{
			Day:           time.Unix(ts, 0).UTC().Format("2006-01-02"),
			Timestamp:     ts,
			MarketValue:   1000,
			CostBasis:     900,
			UnrealizedPL:  100,
			Cash:          100,
			Total:         1100,
			PricedCount:   5,
			TotalCount:    5,
			CoverageRatio: 1.0,
		}); err != nil {
			t.Fatal(err)
		}
	}

	rows1d, err := st.QueryEquityCurve(ctx, "1d", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows1d) != 2 {
		t.Fatalf("1d must only include last 24h snapshots (excluding 25h-old point), got %d: %+v", len(rows1d), rows1d)
	}
	if rows1d[0].Timestamp != recentBaseTS || rows1d[1].Timestamp != recentBaseTS+600 {
		t.Fatalf("unexpected 1d timestamps: %+v", rows1d)
	}
}

func TestGetFundamentalsLitePreservesRecentDivHistory(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC()
	recentEx := now.AddDate(0, -2, 0).Format("2006-01-02")
	recentPay := now.AddDate(0, -1, 0).Format("2006-01-02")
	oldEx := now.AddDate(-3, 0, 0).Format("2006-01-02")
	oldPay := now.AddDate(-3, 0, 10).Format("2006-01-02")

	err = st.UpsertFundamentals(ctx, []domain.FundamentalData{{
		Symbol:   "AVGO",
		Sector:   "Technology",
		DivPsTTM: 2.6,
		DivCount: 64,
		DivHistory: []domain.DividendRecord{
			{ExDate: recentEx, PayDate: recentPay, PerShare: 0.65, Currency: "USD"},
			{ExDate: oldEx, PayDate: oldPay, PerShare: 0.46, Currency: "USD"},
		},
		UpdatedAt: now.Format(time.RFC3339),
	}})
	if err != nil {
		t.Fatal(err)
	}

	lite, err := st.GetFundamentalsLite(ctx)
	if err != nil {
		t.Fatal(err)
	}
	avgo, ok := lite["AVGO"]
	if !ok {
		t.Fatalf("expected AVGO in GetFundamentalsLite, got %+v", lite)
	}
	if len(avgo.DivHistory) != 1 || avgo.DivHistory[0].PayDate != recentPay {
		t.Fatalf("expected only recent 18m div_history preserved in lite mode, got %+v", avgo.DivHistory)
	}
}

func TestListAllBrokerTransactionsNoTruncationAndUniqueIdemKey(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// 1. Insert 1,050 transactions and confirm ListAllBrokerTransactions returns all 1,050 in ASC order (no 1000-row truncation)
	const totalTxs = 1050
	batch := make([]domain.BrokerTransaction, 0, totalTxs)
	base := time.Date(2025, 1, 1, 14, 30, 0, 0, time.UTC)
	for i := 0; i < totalTxs; i++ {
		ts := base.Add(time.Duration(i) * time.Minute)
		batch = append(batch, domain.BrokerTransaction{
			TxID:      fmt.Sprintf("schwab:tx-%04d", i),
			Broker:    "schwab",
			AccountID: "acct-1",
			TxType:    "TRADE",
			Symbol:    "VOO",
			Side:      "BUY",
			Quantity:  0.1,
			Price:     500,
			NetAmount: -50,
			TradeDate: ts.Format("2006-01-02"),
			TxTime:    ts.Format(time.RFC3339),
		})
	}
	if err := st.UpsertBrokerTransactions(ctx, batch); err != nil {
		t.Fatal(err)
	}
	all, err := st.ListAllBrokerTransactions(ctx, "acct-1")
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != totalTxs {
		t.Fatalf("ListAllBrokerTransactions truncated: got %d want %d", len(all), totalTxs)
	}
	if all[0].TxID != "schwab:tx-0000" || all[totalTxs-1].TxID != fmt.Sprintf("schwab:tx-%04d", totalTxs-1) {
		t.Fatalf("ListAllBrokerTransactions expected ASC order, got first=%s last=%s", all[0].TxID, all[totalTxs-1].TxID)
	}

	// 2. Partial UNIQUE index idx_trade_orders_idem enforces uniqueness on non-empty idempotency_key while allowing multiple empty keys
	if err := st.SaveTradeOrder(ctx, domain.TradeOrder{
		OrderID: "ord-a", Broker: "schwab", AccountID: "acct-1", Symbol: "AAPL", Side: "BUY",
		OrderType: "MARKET", Quantity: 1, Status: "PENDING_SUBMIT",
		EnteredTime: base.Format(time.RFC3339),
	}, "idem-key-1", "hash-1", "pending", nil); err != nil {
		t.Fatalf("first SaveTradeOrder failed: %v", err)
	}
	if err := st.SaveTradeOrder(ctx, domain.TradeOrder{
		OrderID: "ord-b", Broker: "schwab", AccountID: "acct-1", Symbol: "AAPL", Side: "BUY",
		OrderType: "MARKET", Quantity: 1, Status: "PENDING_SUBMIT",
		EnteredTime: base.Format(time.RFC3339),
	}, "idem-key-1", "hash-1", "pending", nil); err == nil {
		t.Fatalf("expected duplicate non-empty idempotency_key to fail unique index constraint")
	}
	for _, oid := range []string{"ord-empty-1", "ord-empty-2"} {
		if err := st.SaveTradeOrder(ctx, domain.TradeOrder{
			OrderID: oid, Broker: "schwab", AccountID: "acct-1", Symbol: "AAPL", Side: "BUY",
			OrderType: "MARKET", Quantity: 1, Status: "WORKING",
			EnteredTime: base.Format(time.RFC3339),
		}, "", "", "working", nil); err != nil {
			t.Fatalf("empty idempotency_key %s must be allowed by partial unique index: %v", oid, err)
		}
	}
}

func TestRecordEquitySnapshotWithDailyCashFlowNoIntradayDuplication(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC()
	baseTS := (now.Unix()/3600)*3600 - 3600
	day := time.Unix(baseTS, 0).UTC().Format("2006-01-02")

	// Seed an old daily snapshot (>500d ago) to ensure daily retention is NOT pruned at 450d.
	oldDay := now.AddDate(0, 0, -520).Format("2006-01-02")
	if err := st.BulkInsertSnapshots(ctx, []domain.EquitySnapshot{{
		Granularity: "daily", BucketKey: oldDay, Day: oldDay,
		Timestamp: now.AddDate(0, 0, -520).Unix(), MarketValue: 5000, Total: 5000, CoverageRatio: 1,
	}}); err != nil {
		t.Fatal(err)
	}

	// Simulate 4 intraday buckets on the same day with cumulative day cashflow:
	// t+0m: $0 -> t+10m: +$10,000 deposit -> t+20m: still +$10,000 -> t+30m: -$10,000 withdrawal (net $0).
	steps := []struct {
		offset  int64
		total   float64
		dailyCF float64
	}{
		{0, 10000, 0},
		{600, 20000, 10000},
		{1200, 20050, 10000},
		{1800, 10050, 0},
	}
	for _, sp := range steps {
		if err := st.RecordEquitySnapshotWithDailyCashFlow(ctx, domain.EquitySnapshot{
			Day: day, Timestamp: baseTS + sp.offset,
			MarketValue: sp.total, Total: sp.total,
			PricedCount: 1, TotalCount: 1, CoverageRatio: 1,
		}, sp.dailyCF); err != nil {
			t.Fatal(err)
		}
	}

	rows1d, err := st.QueryEquityCurve(ctx, "1d", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows1d) != 4 {
		t.Fatalf("expected 4 intraday buckets, got %d", len(rows1d))
	}
	wantBucketCF := []float64{0, 10000, 0, -10000}
	for i, want := range wantBucketCF {
		if rows1d[i].NetCashFlow != want {
			t.Fatalf("bucket[%d] NetCashFlow=%.2f want %.2f", i, rows1d[i].NetCashFlow, want)
		}
	}

	rowsAll, err := st.QueryEquityCurve(ctx, "all", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(rowsAll) < 2 || rowsAll[0].Day != oldDay {
		t.Fatalf("expected >450d daily row %s preserved in range=all, got %+v", oldDay, rowsAll)
	}
	lastDaily := rowsAll[len(rowsAll)-1]
	if lastDaily.Day != day || lastDaily.NetCashFlow != 0 {
		t.Fatalf("expected daily NetCashFlow reset cleanly to 0.00 after matching withdrawal, got %+v", lastDaily)
	}
}

func TestQueryEquityCurve1DAnchorsToLatestSessionAcrossWeekend(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// Simulate Sunday viewing Friday's last post-market snapshot (28h ago) plus a 24h trading cycle before it.
	now := time.Now().UTC()
	lastFriPostTS := ((now.Add(-28 * time.Hour).Unix()) / 600) * 600
	withinLast24h := lastFriPostTS - 20*3600
	olderThan24h := lastFriPostTS - 26*3600

	for _, ts := range []int64{olderThan24h, withinLast24h, lastFriPostTS - 600, lastFriPostTS} {
		if err := st.RecordEquitySnapshots(ctx, domain.EquitySnapshot{
			Day:           time.Unix(ts, 0).UTC().Format("2006-01-02"),
			Timestamp:     ts,
			MarketValue:   166,
			CostBasis:     150,
			UnrealizedPL:  16,
			Cash:          13,
			Total:         179,
			PricedCount:   10,
			TotalCount:    10,
			CoverageRatio: 1.0,
		}); err != nil {
			t.Fatal(err)
		}
	}

	rows1d, err := st.QueryEquityCurve(ctx, "1d", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows1d) != 3 {
		t.Fatalf("expected 1d across weekend to anchor 24h window to latest trading snapshot (3 pts), got %d: %+v", len(rows1d), rows1d)
	}
	if rows1d[0].Timestamp != withinLast24h || rows1d[2].Timestamp != lastFriPostTS {
		t.Fatalf("unexpected weekend-anchored 1d range: %+v", rows1d)
	}
}
