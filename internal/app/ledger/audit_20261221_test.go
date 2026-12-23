package ledger

import (
	"context"
	"strings"
	"testing"
	"time"

	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

func TestAudit20261221_DividendsReportADRFeeAndMLPWHT(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC().Format("2006-01-02")
	err = st.UpsertBrokerTransactions(ctx, []domain.BrokerTransaction{
		{
			TxID:        "div:epd:1",
			Broker:      "schwab",
			AccountID:   "acc1",
			TxType:      "DIVIDEND",
			SubType:     "CASH_DIVIDEND",
			Symbol:      "EPD",
			NetAmount:   100,
			Currency:    "USD",
			TradeDate:   now,
			TxTime:      now + "T12:00:00Z",
			Description: "Enterprise Products Distribution",
		},
		{
			TxID:        "fee:adr:1",
			Broker:      "ibkr",
			AccountID:   "acc1",
			TxType:      "JOURNAL",
			SubType:     "BROKER_FEE",
			Symbol:      "TSM",
			NetAmount:   -3.50,
			Currency:    "USD",
			TradeDate:   now,
			TxTime:      now + "T12:05:00Z",
			Description: "ADR pass-through fee TSM",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	svc := NewService(config.NewManager(config.Default(), false), st, domain.NewMarketClock(), broker.NewRegistry())
	summary := domain.PortfolioSummary{
		AnnualDividend: 200,
		Positions: []domain.AggregatedPosition{
			{Symbol: "EPD", Quantity: 100, LastPrice: ptrFloat(30), MarketValue: ptrFloat(3000), AnnualDividend: 200},
		},
	}
	funds := map[string]domain.FundamentalData{
		"EPD": {Symbol: "EPD", DivPsTTM: 2.0},
	}
	rep, err := svc.DividendsReport(ctx, summary, funds, "", false)
	if err != nil {
		t.Fatal(err)
	}
	if rep.EstUSWithholding != 74 || rep.EstCNTopUpTax != 0 || rep.EstNetAnnualAfterTax != 122.5 {
		t.Fatalf("expected MLP 37%% WHT=74, CN top-up=0, net=122.5 (after $3.50 ADR fee), got %+v", rep)
	}
	has37 := false
	hasADR := false
	for _, w := range rep.TaxWarnings {
		if strings.Contains(w, "37%") {
			has37 = true
		}
		if strings.Contains(w, "$3.50") {
			hasADR = true
		}
	}
	if !has37 || !hasADR {
		t.Fatalf("expected TaxWarnings to include 37%% and $3.50 ADR fee, got %+v", rep.TaxWarnings)
	}
}

func TestAudit20261221_OpenLotsAndRecentTxsCrossAccountWashSale(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	nyLoc := domain.LoadTimezoneCached("America/New_York")
	todayET := time.Now().In(nyLoc).Format("2006-01-02")
	openET := time.Now().In(nyLoc).AddDate(0, -3, 0).Format("2006-01-02")

	err = st.UpsertBrokerTransactions(ctx, []domain.BrokerTransaction{
		{
			TxID:      "buy:acc1:orig",
			Broker:    "schwab",
			AccountID: "acc1",
			TxType:    "TRADE",
			Side:      "BUY",
			Symbol:    "MSFT",
			Quantity:  10,
			Price:     450,
			NetAmount: -4500,
			TradeDate: openET,
			TxTime:    openET + "T15:00:00Z",
		},
		{
			TxID:      "buy:acc2:recent",
			Broker:    "ibkr",
			AccountID: "acc2",
			TxType:    "TRADE",
			Side:      "BUY",
			Symbol:    "MSFT",
			Quantity:  2,
			Price:     400,
			NetAmount: -800,
			TradeDate: todayET,
			TxTime:    todayET + "T15:00:00Z",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	svc := NewService(config.NewManager(config.Default(), false), st, domain.NewMarketClock(), broker.NewRegistry())
	lots, recent, err := svc.OpenLotsAndRecentTxs(ctx, "acc1", 30, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(lots) != 1 || lots[0].AccountID != "acc1" {
		t.Fatalf("expected lots scoped strictly to acc1, got %+v", lots)
	}
	foundAcc2 := false
	for _, r := range recent {
		if r.TxID == "buy:acc2:recent" {
			foundAcc2 = true
		}
	}
	if !foundAcc2 {
		t.Fatalf("expected recent slice to include acc2 buy for IRS 1091 wash-sale detection, got %+v", recent)
	}
}

func ptrFloat(v float64) *float64 { return &v }
