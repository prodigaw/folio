package syncengine

import (
	"context"
	"testing"

	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

func TestAudit20261221_FundamentalsVersionAndUSDCashFilter(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	if err := st.UpsertAccounts(ctx, []domain.Account{
		{ID: "acc-hk", Broker: "ibkr", AccountNumberMasked: "U1234", DisplayName: "IBKR Multi", Currency: "USD", IsActive: true},
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveCashBalances(ctx, []domain.CashBalance{
		{
			AccountID:        "acc-hk",
			Broker:           "ibkr",
			AccountLabel:     "IBKR Multi",
			Currency:         "USD",
			Amount:           decimal.NewFromInt(1000),
			BuyingPower:      decimal.NewFromInt(1000),
			LiquidationValue: decimal.NewFromInt(1000),
		},
		{
			AccountID:        "acc-hk",
			Broker:           "ibkr",
			AccountLabel:     "IBKR Multi",
			Currency:         "HKD",
			Amount:           decimal.NewFromInt(50000),
			BuyingPower:      decimal.NewFromInt(50000),
			LiquidationValue: decimal.NewFromInt(50000),
		},
	}, "test"); err != nil {
		t.Fatal(err)
	}

	eng := NewEngine(config.NewManager(config.Default(), false), st, domain.NewMarketClock(), nil, nil, nil, nil, nil, nil, nil)
	v0 := eng.FundamentalsVersion()
	c0 := eng.CacheVersion()
	eng.InvalidateFundamentals()
	if eng.FundamentalsVersion() != v0+1 || eng.CacheVersion() <= c0 {
		t.Fatalf("expected InvalidateFundamentals to bump both FundamentalsVersion and CacheVersion")
	}

	pf, err := eng.portfolioSummary(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(pf.AccountDetails) != 1 {
		t.Fatalf("expected 1 account detail, got %+v", pf.AccountDetails)
	}
	if pf.AccountDetails[0].Cash != 1000 {
		t.Fatalf("expected USD-only cash balance 1000 (excluding HKD 50000), got %v", pf.AccountDetails[0].Cash)
	}
}
