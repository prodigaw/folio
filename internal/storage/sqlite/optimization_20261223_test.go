package sqlite_test

import (
	"context"
	"testing"
	"time"

	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

func TestSyncBrokerPortfolioAtomicAndSkipsUnchanged(t *testing.T) {
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctx := context.Background()

	accts := []domain.Account{
		{ID: "schwab:h1", Broker: "schwab", AccountNumberMasked: "…1234", DisplayName: "MARGIN", Currency: "USD", IsActive: true},
	}
	cash := []domain.CashBalance{
		{AccountID: "schwab:h1", Broker: "schwab", AccountLabel: "…1234", Currency: "USD", Amount: domain.D(12000), BuyingPower: domain.D(24000), LiquidationValue: domain.D(32000)},
	}
	margins := []domain.MarginSnapshot{
		{AccountID: "schwab:h1", Broker: "schwab", AccountType: "MARGIN", Equity: 32000, CashBalance: 12000, BuyingPower: 24000},
	}
	positions := []domain.AccountPosition{
		{AccountID: "schwab:h1", Broker: "schwab", AccountLabel: "…1234", Symbol: "NVDA", AssetType: "EQUITY", Description: "NVIDIA Corp", Quantity: domain.D(10), AvgCost: domain.D(110), Currency: "USD", Source: "schwab-api"},
	}

	// First sync commits all 4 domains inside 1 serialized transaction
	writesBefore, _, _ := store.WriteMetrics()
	diff, err := store.SyncBrokerPortfolio(ctx, "schwab", accts, cash, "schwab-api", margins, positions)
	if err != nil {
		t.Fatalf("SyncBrokerPortfolio failed: %v", err)
	}
	writesAfterFirst, _, _ := store.WriteMetrics()
	if writesAfterFirst-writesBefore != 1 {
		t.Fatalf("expected exactly 1 SQLite write tx for consolidated SyncBrokerPortfolio, got %d", writesAfterFirst-writesBefore)
	}
	if !diff.Changed || len(diff.Added) != 1 || diff.Added[0] != "NVDA" {
		t.Fatalf("unexpected initial diff: %+v", diff)
	}

	// Second identical poll must remain 1 tx with Changed=false and intact cash/margins
	diff2, err := store.SyncBrokerPortfolio(ctx, "schwab", accts, cash, "schwab-api", margins, positions)
	if err != nil {
		t.Fatalf("second SyncBrokerPortfolio failed: %v", err)
	}
	if diff2.Changed {
		t.Fatalf("expected second identical sync Changed=false, got %+v", diff2)
	}
	storedCash, err := store.ListCashBalances(ctx)
	if err != nil || len(storedCash) != 1 || !storedCash[0].Amount.Equal(domain.D(12000)) {
		t.Fatalf("unexpected stored cash: %+v err=%v", storedCash, err)
	}
	storedMargins, err := store.ListMarginSnapshots(ctx)
	if err != nil || len(storedMargins) != 1 || storedMargins[0].Equity != 32000 {
		t.Fatalf("unexpected stored margins: %+v err=%v", storedMargins, err)
	}
}

func TestSearchQuotesLiteTargetedLookupAndSchemaV11(t *testing.T) {
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctx := context.Background()

	p1 := domain.D(135.5)
	p2 := domain.D(210.0)
	now := time.Now().UTC().Format(time.RFC3339)
	if err := store.UpsertQuotes(ctx, []domain.Quote{
		{Symbol: "NVDA", Name: "NVIDIA Corporation", CNName: "英伟达", LastPrice: &p1, AsOf: now, Source: "test"},
		{Symbol: "AAPL", Name: "Apple Inc.", CNName: "苹果", LastPrice: &p2, AsOf: now, Source: "test"},
		{Symbol: "MSFT", Name: "Microsoft Corp", CNName: "微软", LastPrice: &p2, AsOf: now, Source: "test"},
	}); err != nil {
		t.Fatal(err)
	}

	// Symbol substring match
	hits, err := store.SearchQuotesLite(ctx, "nvd", 10)
	if err != nil || len(hits) != 1 || hits["NVDA"].Symbol != "NVDA" {
		t.Fatalf("expected only NVDA for 'nvd', got %+v err=%v", hits, err)
	}
	// Chinese name match
	cnHits, err := store.SearchQuotesLite(ctx, "苹果", 10)
	if err != nil || len(cnHits) != 1 || cnHits["AAPL"].Symbol != "AAPL" {
		t.Fatalf("expected only AAPL for '苹果', got %+v err=%v", cnHits, err)
	}
	// SQL LIKE wildcard characters must be escaped rather than matching everything
	wildHits, err := store.SearchQuotesLite(ctx, "%", 10)
	if err != nil || len(wildHits) != 0 {
		t.Fatalf("expected 0 hits for literal '%%', got %d err=%v", len(wildHits), err)
	}
}
