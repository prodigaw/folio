package ledger

import (
	"context"
	"math"
	"testing"
	"time"

	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

func TestDividendsReportDoesNotDoubleDeductADRWithholding(t *testing.T) {
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	cfgMgr := config.NewManager(config.Default(), false)
	clock := domain.NewMarketClock()
	svc := NewService(cfgMgr, store, clock, broker.NewRegistry())
	ctx := context.Background()
	today := clock.NowET().Format("2006-01-02")
	nowISO := time.Now().UTC().Format(time.RFC3339)

	// Insert:
	// 1) ADR foreign dividend withholding tax row containing "ADR" in description -> MUST NOT be counted as ADR custody fee!
	// 2) Actual ADR custody pass-through fee ($2.50) -> MUST be counted in adrFeeTotal!
	if err := store.UpsertBrokerTransactions(ctx, []domain.BrokerTransaction{
		{
			TxID: "tx-div-1", Broker: "schwab", AccountID: "acct1", AccountLabel: "…1111",
			TxType: "DIVIDEND", Symbol: "TSM", NetAmount: 79.00, TradeDate: today, TxTime: nowISO,
			Description: "TAIWAN SEMICONDUCTOR SPONSORED ADR CASH DIV",
		},
		{
			TxID: "tx-wht-1", Broker: "schwab", AccountID: "acct1", AccountLabel: "…1111",
			TxType: "TAX", SubType: "WITHHOLDING|FOREIGN_TAX", Symbol: "TSM", NetAmount: -21.00, TradeDate: today, TxTime: nowISO,
			Description: "TAIWAN SEMICONDUCTOR SPONSORED ADR FOREIGN TAX WITHHELD",
		},
		{
			TxID: "tx-adr-fee-1", Broker: "schwab", AccountID: "acct1", AccountLabel: "…1111",
			TxType: "TAX", SubType: "ADR_FEE|TAX", Symbol: "TSM", NetAmount: -2.50, TradeDate: today, TxTime: nowISO,
			Description: "TSM ADR PASS-THROUGH FEE",
		},
	}); err != nil {
		t.Fatal(err)
	}

	mv := 10000.0
	summary := domain.PortfolioSummary{
		MarketValue:    10000,
		AnnualDividend: 100,
		PortfolioYield: 1.0,
		Positions: []domain.AggregatedPosition{
			{Symbol: "TSM", Quantity: 50, MarketValue: &mv, AnnualDividend: 100},
		},
	}

	rep, err := svc.DividendsReport(ctx, summary, map[string]domain.FundamentalData{}, "", false)
	if err != nil {
		t.Fatalf("DividendsReport failed: %v", err)
	}
	// TSM has 21% foreign WHT ($21), 0% CN top-up, and $2.50 genuine ADR fee -> EstNetAnnualAfterTax = 100 - 21 - 0 - 2.50 = 76.50
	// If withholding ($21) had been double-counted as ADR fee, EstNetAnnualAfterTax would have dropped to 55.50!
	if math.Abs(rep.EstNetAnnualAfterTax-76.50) > 0.01 {
		t.Fatalf("expected EstNetAnnualAfterTax=76.50 (no double deduction of ADR WHT), got %.2f (usWHT=%.2f cnTopUp=%.2f)",
			rep.EstNetAnnualAfterTax, rep.EstUSWithholding, rep.EstCNTopUpTax)
	}
}

func TestLedgerReportWindowNormalizesPositiveWithdrawal(t *testing.T) {
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	cfgMgr := config.NewManager(config.Default(), false)
	clock := domain.NewMarketClock()
	svc := NewService(cfgMgr, store, clock, broker.NewRegistry())
	ctx := context.Background()
	today := clock.NowET().Format("2006-01-02")
	nowISO := time.Now().UTC().Format(time.RFC3339)

	if err := store.UpsertBrokerTransactions(ctx, []domain.BrokerTransaction{
		{TxID: "dep-1", Broker: "ibkr", AccountID: "a1", TxType: "DEPOSIT", NetAmount: 5000, TradeDate: today, TxTime: nowISO},
		{TxID: "wd-pos", Broker: "ibkr", AccountID: "a1", TxType: "WITHDRAWAL", NetAmount: 1200, TradeDate: today, TxTime: nowISO},
	}); err != nil {
		t.Fatal(err)
	}

	rep, err := svc.Report(ctx, "hifo", "", 30, false)
	if err != nil {
		t.Fatalf("Report failed: %v", err)
	}
	if math.Abs(rep.Summary.NetDeposits-3800) > 0.01 {
		t.Fatalf("expected windowed NetDeposits=3800.00, got %.2f", rep.Summary.NetDeposits)
	}
}
