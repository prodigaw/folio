package ledger

import (
	"context"
	"testing"
	"time"

	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

type stubBrokerWithDesc struct {
	txs        []domain.BrokerTransaction
	descHits   map[string][]domain.SearchResult
	descCalled []string
}

func (s *stubBrokerWithDesc) ID() string                         { return "schwab" }
func (s *stubBrokerWithDesc) Label() string                      { return "Charles Schwab" }
func (s *stubBrokerWithDesc) Enabled() bool                      { return true }
func (s *stubBrokerWithDesc) Capabilities() domain.BrokerCapabilities {
	return domain.BrokerCapabilitiesFor("schwab")
}
func (s *stubBrokerWithDesc) FetchPortfolio(context.Context) (broker.PortfolioResult, error) {
	return broker.PortfolioResult{}, nil
}
func (s *stubBrokerWithDesc) FetchTransactions(context.Context, string, time.Time, time.Time) ([]domain.BrokerTransaction, error) {
	return s.txs, nil
}
func (s *stubBrokerWithDesc) ListOrders(context.Context, string, int, string) ([]domain.TradeOrder, error) {
	return nil, nil
}
func (s *stubBrokerWithDesc) PreviewOrder(context.Context, string, domain.OrderSpec) (broker.BrokerPreview, error) {
	return broker.BrokerPreview{}, nil
}
func (s *stubBrokerWithDesc) PlaceOrder(context.Context, string, domain.OrderSpec) (string, string, error) {
	return "", "", nil
}
func (s *stubBrokerWithDesc) ReplaceOrder(context.Context, string, string, domain.OrderSpec) (string, error) {
	return "", nil
}
func (s *stubBrokerWithDesc) CancelOrder(context.Context, string, string) error { return nil }
func (s *stubBrokerWithDesc) Status(context.Context) map[string]any             { return nil }
func (s *stubBrokerWithDesc) SearchInstrumentsByDesc(_ context.Context, query string) ([]domain.SearchResult, error) {
	s.descCalled = append(s.descCalled, query)
	return s.descHits[query], nil
}

func TestDividendsReportBackfillsAndPersistsEmptySchwabSymbols(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	cfgMgr := config.NewManager(config.Default(), false)
	svc := NewService(cfgMgr, st, domain.NewMarketClock(), nil)

	if err := st.UpsertAccounts(ctx, []domain.Account{{
		ID:                  "acct-schwab-1",
		Broker:              "schwab",
		AccountNumberMasked: "…E7D8",
		DisplayName:         "MARGIN",
		IsActive:            true,
	}}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ReplaceBrokerPositions(ctx, "schwab", []domain.AccountPosition{{
		AccountID:    "acct-schwab-1",
		Broker:       "schwab",
		AccountLabel: "…E7D8",
		Symbol:       "SOXX",
		AssetType:    "ETF",
		Description:  "iShares Semiconductor ETF",
		Quantity:     decimal.NewFromFloat(0.01),
		AvgCost:      decimal.NewFromFloat(140),
	}}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertQuotes(ctx, []domain.Quote{{
		Symbol: "BX",
		Name:   "Blackstone",
	}}); err != nil {
		t.Fatal(err)
	}

	// Seed pre-existing empty-symbol Schwab dividend & journal rows + non-security cash rows.
	if err := st.UpsertBrokerTransactions(ctx, []domain.BrokerTransaction{
		{
			TxID: "schwab:135940144831", Broker: "schwab", AccountID: "acct-schwab-1", AccountLabel: "…E7D8",
			TxType: "DIVIDEND", SubType: "DIVIDEND_OR_INTEREST/MARGIN", Symbol: "",
			NetAmount: 0.01, TradeDate: "2026-11-10", TxTime: "2026-11-10T17:25:15+0000",
			Description: "TEXAS INSTRS INC",
		},
		{
			TxID: "schwab:135746777541", Broker: "schwab", AccountID: "acct-schwab-1", AccountLabel: "…E7D8",
			TxType: "DIVIDEND", SubType: "DIVIDEND_OR_INTEREST/MARGIN", Symbol: "",
			NetAmount: 0.01, TradeDate: "2026-11-09", TxTime: "2026-11-09T06:07:10+0000",
			Description: "BLACKSTONE INC",
		},
		{
			TxID: "schwab:137165479951", Broker: "schwab", AccountID: "acct-schwab-1", AccountLabel: "…E7D8",
			TxType: "JOURNAL", SubType: "JOURNAL/MARGIN", Symbol: "",
			NetAmount: 2.23, TradeDate: "2026-11-23", TxTime: "2026-11-23T21:54:33+0000",
			Description: "SANDISK CORP",
		},
		{
			TxID: "schwab:135732947314", Broker: "schwab", AccountID: "acct-schwab-1", AccountLabel: "…E7D8",
			TxType: "JOURNAL", SubType: "JOURNAL/MARGIN", Symbol: "",
			NetAmount: 0.55, TradeDate: "2026-11-06", TxTime: "2026-11-06T21:40:56+0000",
			Description: "ISHARES SEMICONDUCTOR ETF",
		},
		{
			TxID: "schwab:cash-1", Broker: "schwab", AccountID: "acct-schwab-1", AccountLabel: "…E7D8",
			TxType: "CASH_RECEIPT", SubType: "CASH_RECEIPT/MARGIN", Symbol: "",
			NetAmount: 15.0, TradeDate: "2026-11-20", TxTime: "2026-11-20T09:00:00+0000",
			Description: "Tfr COLUMN NATIONAL AS, PENG YANG",
		},
	}); err != nil {
		t.Fatal(err)
	}

	rep, err := svc.DividendsReport(ctx, domain.PortfolioSummary{}, nil, "ALL", false)
	if err != nil {
		t.Fatal(err)
	}
	if len(rep.Received) != 2 {
		t.Fatalf("expected 2 received dividends, got %d", len(rep.Received))
	}
	gotDivSyms := map[string]string{}
	for _, r := range rep.Received {
		gotDivSyms[r.TxID] = r.Symbol
	}
	if gotDivSyms["schwab:135940144831"] != "TXN" {
		t.Fatalf("expected TEXAS INSTRS INC -> TXN, got %q", gotDivSyms["schwab:135940144831"])
	}
	if gotDivSyms["schwab:135746777541"] != "BX" {
		t.Fatalf("expected BLACKSTONE INC -> BX, got %q", gotDivSyms["schwab:135746777541"])
	}

	// Verify backfill persisted to SQLite for JOURNAL rows too, while cash row stays empty
	txs, err := svc.Transactions(ctx, "ALL", "", "ALL", 0, false)
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]domain.BrokerTransaction{}
	for _, tx := range txs {
		byID[tx.TxID] = tx
	}
	if byID["schwab:137165479951"].Symbol != "SNDK" {
		t.Fatalf("expected SANDISK CORP -> SNDK, got %q", byID["schwab:137165479951"].Symbol)
	}
	if byID["schwab:135732947314"].Symbol != "SOXX" {
		t.Fatalf("expected ISHARES SEMICONDUCTOR ETF -> SOXX, got %q", byID["schwab:135732947314"].Symbol)
	}
	if byID["schwab:cash-1"].Symbol != "" {
		t.Fatalf("expected cash receipt symbol to remain empty, got %q", byID["schwab:cash-1"].Symbol)
	}
}

func TestSyncTransactionsUsesRemoteDescFallbackForUncatalogedSymbol(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	if err := st.UpsertAccounts(ctx, []domain.Account{{
		ID:                  "acct-schwab-1",
		Broker:              "schwab",
		AccountNumberMasked: "…E7D8",
		DisplayName:         "MARGIN",
		IsActive:            true,
	}}); err != nil {
		t.Fatal(err)
	}

	stub := &stubBrokerWithDesc{
		txs: []domain.BrokerTransaction{
			{
				TxID: "schwab:altria-1", Broker: "schwab", AccountID: "acct-schwab-1", AccountLabel: "…E7D8",
				TxType: "DIVIDEND", SubType: "DIVIDEND_OR_INTEREST/MARGIN", Symbol: "",
				NetAmount: 1.02, TradeDate: "2026-11-12", TxTime: "2026-11-12T10:00:00+0000",
				Description: "ALTRIA GRP INC",
			},
			{
				TxID: "schwab:ambig-1", Broker: "schwab", AccountID: "acct-schwab-1", AccountLabel: "…E7D8",
				TxType: "DIVIDEND", SubType: "DIVIDEND_OR_INTEREST/MARGIN", Symbol: "",
				NetAmount: 0.25, TradeDate: "2026-11-11", TxTime: "2026-11-11T10:00:00+0000",
				Description: "ALPHABET INC", // ambiguous between GOOGL and GOOG
			},
		},
		descHits: map[string][]domain.SearchResult{
			"ALTRIA GROUP": {
				{Symbol: "MO", Name: "Altria Group, Inc.", AssetType: "EQUITY"},
			},
		},
	}

	cfgMgr := config.NewManager(config.Default(), false)
	svc := NewService(cfgMgr, st, domain.NewMarketClock(), broker.NewRegistry(stub))
	res := svc.SyncTransactions(ctx, 30)
	if ok, _ := res["ok"].(bool); !ok {
		t.Fatalf("expected SyncTransactions ok=true, got %+v", res)
	}

	txs, err := st.ListBrokerTransactions(ctx, sqlite.TransactionFilter{Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]domain.BrokerTransaction{}
	for _, tx := range txs {
		byID[tx.TxID] = tx
	}
	if byID["schwab:altria-1"].Symbol != "MO" {
		t.Fatalf("expected ALTRIA GRP INC -> MO via remote desc fallback, got %q", byID["schwab:altria-1"].Symbol)
	}
	if byID["schwab:ambig-1"].Symbol != "" {
		t.Fatalf("expected ambiguous ALPHABET INC to stay empty instead of guessing GOOGL/GOOG, got %q", byID["schwab:ambig-1"].Symbol)
	}
}
