package syncengine

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/app/stream"
	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

type fakeBrokerAdapter struct {
	id          string
	label       string
	enabled     bool
	portfolioFn func(ctx context.Context) (broker.PortfolioResult, error)
	ordersFn    func(ctx context.Context, accountID string) ([]domain.TradeOrder, error)
}

func (f *fakeBrokerAdapter) ID() string    { return f.id }
func (f *fakeBrokerAdapter) Label() string { return f.label }
func (f *fakeBrokerAdapter) Enabled() bool { return f.enabled }
func (f *fakeBrokerAdapter) Capabilities() domain.BrokerCapabilities {
	return domain.BrokerCapabilitiesFor(f.id)
}
func (f *fakeBrokerAdapter) FetchPortfolio(ctx context.Context) (broker.PortfolioResult, error) {
	if f.portfolioFn != nil {
		return f.portfolioFn(ctx)
	}
	return broker.PortfolioResult{}, nil
}
func (f *fakeBrokerAdapter) FetchTransactions(context.Context, string, time.Time, time.Time) ([]domain.BrokerTransaction, error) {
	return nil, nil
}
func (f *fakeBrokerAdapter) ListOrders(ctx context.Context, accountID string, _ int, _ string) ([]domain.TradeOrder, error) {
	if f.ordersFn != nil {
		return f.ordersFn(ctx, accountID)
	}
	return nil, nil
}
func (f *fakeBrokerAdapter) PreviewOrder(context.Context, string, domain.OrderSpec) (broker.BrokerPreview, error) {
	return broker.BrokerPreview{}, nil
}
func (f *fakeBrokerAdapter) PlaceOrder(context.Context, string, domain.OrderSpec) (string, string, error) {
	return "", "", nil
}
func (f *fakeBrokerAdapter) ReplaceOrder(context.Context, string, string, domain.OrderSpec) (string, error) {
	return "", nil
}
func (f *fakeBrokerAdapter) CancelOrder(context.Context, string, string) error { return nil }
func (f *fakeBrokerAdapter) Status(context.Context) map[string]any             { return map[string]any{} }

func newTestEngine(t *testing.T, adapters ...broker.Adapter) (*Engine, *sqlite.Store) {
	t.Helper()
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	cfg := config.Default()
	cfg.Schwab.Mode = "api"
	cfg.Schwab.Enabled = true
	cfgMgr := config.NewManager(cfg, false)
	reg := broker.NewRegistry(adapters...)
	hub := stream.NewHub()
	eng := NewEngine(cfgMgr, store, domain.NewMarketClock(), reg, nil, nil, nil, nil, nil, hub)
	return eng, store
}

func TestRefreshPositionsBrokerIsolationAndEmptyGuard(t *testing.T) {
	ctx := context.Background()
	schwabOK := true
	schwabEmpty := false

	schwabAd := &fakeBrokerAdapter{
		id:      "schwab",
		label:   "Schwab",
		enabled: true,
		portfolioFn: func(context.Context) (broker.PortfolioResult, error) {
			if !schwabOK {
				return broker.PortfolioResult{}, errors.New("upstream 503")
			}
			if schwabEmpty {
				return broker.PortfolioResult{}, nil
			}
			return broker.PortfolioResult{
				Accounts: []domain.Account{{
					ID: "schwab:1001", Broker: "schwab", AccountNumberMasked: "…1001", DisplayName: "Schwab", Currency: "USD", IsActive: true,
				}},
				Positions: []domain.AccountPosition{{
					AccountID: "schwab:1001", Broker: "schwab", AccountLabel: "…1001",
					Symbol: "NVDA", AssetType: "EQUITY", Quantity: decimal.NewFromInt(10), AvgCost: decimal.NewFromInt(100), Currency: "USD", Source: "schwab-api",
				}},
				Cash: []domain.CashBalance{{
					AccountID: "schwab:1001", Broker: "schwab", AccountLabel: "…1001", Currency: "USD", Amount: decimal.NewFromInt(5000),
				}},
			}, nil
		},
	}
	ibkrAd := &fakeBrokerAdapter{
		id:      "ibkr",
		label:   "IBKR",
		enabled: true,
		portfolioFn: func(context.Context) (broker.PortfolioResult, error) {
			return broker.PortfolioResult{}, errors.New("ibkr timeout")
		},
	}

	eng, store := newTestEngine(t, schwabAd, ibkrAd)

	// 1. Schwab succeeds while IBKR errors -> Schwab position persists (per-broker isolation).
	res := eng.RefreshPositions(ctx, "test")
	if ok, _ := res["ok"].(bool); !ok {
		t.Fatalf("expected partial multi-broker sync ok=true, got %+v", res)
	}
	pos, err := store.GetAccountPositions(ctx)
	if err != nil || len(pos) != 1 || pos[0].Symbol != "NVDA" {
		t.Fatalf("expected 1 NVDA position, got %+v err=%v", pos, err)
	}
	posVerAfterAdd := eng.PositionVersion()
	ledVerAfterAdd := eng.LedgerVersion()

	// 2. Unchanged poll must NOT bump PositionVersion or LedgerVersion (keeps downstream caches warm).
	res2 := eng.RefreshPositions(ctx, "poll")
	if changed, _ := res2["changed"].(bool); changed {
		t.Fatalf("expected unchanged poll changed=false")
	}
	if eng.PositionVersion() != posVerAfterAdd {
		t.Fatalf("unchanged poll bumped PositionVersion: %d -> %d", posVerAfterAdd, eng.PositionVersion())
	}
	if eng.LedgerVersion() != ledVerAfterAdd {
		t.Fatalf("unchanged poll bumped LedgerVersion: %d -> %d", ledVerAfterAdd, eng.LedgerVersion())
	}

	// 3. Empty-account guard: Schwab returning 0 accounts must protect existing NVDA holding.
	schwabEmpty = true
	_ = eng.RefreshPositions(ctx, "empty-guard")
	posAfterEmpty, _ := store.GetAccountPositions(ctx)
	if len(posAfterEmpty) != 1 || posAfterEmpty[0].Symbol != "NVDA" {
		t.Fatalf("empty-account guard failed: positions=%+v", posAfterEmpty)
	}
}

func TestCheckFillsCoalescingNoLostWakeup(t *testing.T) {
	ctx := context.Background()
	var calls atomic.Int32
	enteredFirst := make(chan struct{})
	releaseFirst := make(chan struct{})

	ad := &fakeBrokerAdapter{
		id:      "schwab",
		label:   "Schwab",
		enabled: true,
		ordersFn: func(context.Context, string) ([]domain.TradeOrder, error) {
			n := calls.Add(1)
			if n == 1 {
				close(enteredFirst)
				<-releaseFirst
			}
			return nil, nil
		},
	}

	eng, store := newTestEngine(t, ad)
	_ = store.UpsertAccounts(ctx, []domain.Account{{
		ID: "schwab:1001", Broker: "schwab", AccountNumberMasked: "…1001", DisplayName: "Schwab", Currency: "USD", IsActive: true,
	}})

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		_ = eng.CheckFills(ctx)
	}()

	<-enteredFirst
	// Trigger a concurrent CheckFills while the first pass is in-flight; it must mark dirty and coalesce.
	if got := eng.CheckFills(ctx); got != 0 {
		t.Fatalf("expected coalesced concurrent CheckFills to return 0 immediately, got %d", got)
	}
	close(releaseFirst)
	wg.Wait()

	if got := calls.Load(); got != 2 {
		t.Fatalf("expected exactly 2 coalesced passes (no lost wakeup), got %d", got)
	}
}

func TestInvalidateVersionsSeparation(t *testing.T) {
	eng, _ := newTestEngine(t)

	c0, p0, l0 := eng.CacheVersion(), eng.PositionVersion(), eng.LedgerVersion()

	eng.InvalidateQuotes()
	if eng.CacheVersion() <= c0 || eng.PositionVersion() != p0 || eng.LedgerVersion() != l0 {
		t.Fatalf("InvalidateQuotes must only bump CacheVersion")
	}

	c1 := eng.CacheVersion()
	eng.InvalidateFundamentals()
	if eng.CacheVersion() <= c1 || eng.PositionVersion() != p0 || eng.LedgerVersion() != l0 {
		t.Fatalf("InvalidateFundamentals must only bump CacheVersion")
	}

	eng.InvalidatePositions(true)
	if eng.PositionVersion() <= p0 || eng.LedgerVersion() != l0 {
		t.Fatalf("InvalidatePositions(true) must bump PositionVersion without bumping LedgerVersion")
	}

	eng.InvalidateLedger()
	if eng.LedgerVersion() <= l0 {
		t.Fatalf("InvalidateLedger must bump LedgerVersion")
	}
}
