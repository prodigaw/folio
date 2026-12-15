package broker

import (
	"context"
	"testing"
	"time"

	"folio/internal/domain"
)

type stubAdapter struct {
	id      string
	label   string
	enabled bool
}

func (s *stubAdapter) ID() string    { return s.id }
func (s *stubAdapter) Label() string { return s.label }
func (s *stubAdapter) Enabled() bool { return s.enabled }
func (s *stubAdapter) Capabilities() domain.BrokerCapabilities {
	return domain.BrokerCapabilitiesFor(s.id)
}
func (s *stubAdapter) FetchPortfolio(context.Context) (PortfolioResult, error) {
	return PortfolioResult{}, nil
}
func (s *stubAdapter) FetchTransactions(context.Context, string, time.Time, time.Time) ([]domain.BrokerTransaction, error) {
	return nil, nil
}
func (s *stubAdapter) ListOrders(context.Context, string, int, string) ([]domain.TradeOrder, error) {
	return nil, nil
}
func (s *stubAdapter) PreviewOrder(context.Context, string, domain.OrderSpec) (BrokerPreview, error) {
	return BrokerPreview{}, nil
}
func (s *stubAdapter) PlaceOrder(context.Context, string, domain.OrderSpec) (string, string, error) {
	return "", "", nil
}
func (s *stubAdapter) ReplaceOrder(context.Context, string, string, domain.OrderSpec) (string, error) {
	return "", nil
}
func (s *stubAdapter) CancelOrder(context.Context, string, string) error { return nil }
func (s *stubAdapter) Status(context.Context) map[string]any             { return map[string]any{} }

func TestRegistryOrderLookupAndFiltering(t *testing.T) {
	schwab1 := &stubAdapter{id: "Schwab", label: "Schwab v1", enabled: false}
	ibkr := &stubAdapter{id: "  IBKR ", label: "IBKR", enabled: true}
	schwab2 := &stubAdapter{id: "schwab", label: "Schwab v2", enabled: true}
	emptyID := &stubAdapter{id: "   ", label: "Ignored", enabled: true}

	reg := NewRegistry(nil, schwab1, emptyID, ibkr, schwab2)

	// Insertion order is preserved when duplicate ID replaces existing entry.
	all := reg.All()
	if len(all) != 2 {
		t.Fatalf("expected 2 adapters, got %d", len(all))
	}
	if all[0].Label() != "Schwab v2" || all[1].Label() != "IBKR" {
		t.Fatalf("unexpected adapter order/labels: %q, %q", all[0].Label(), all[1].Label())
	}

	got, ok := reg.Get("  SCHWAB ")
	if !ok || got.Label() != "Schwab v2" {
		t.Fatalf("expected case-insensitive Schwab v2 hit, got ok=%v label=%v", ok, got)
	}
	if _, ok := reg.Get("missing"); ok {
		t.Fatalf("expected missing adapter lookup to return false")
	}

	schwab2.enabled = false
	enabled := reg.Enabled()
	if len(enabled) != 1 || enabled[0].Label() != "IBKR" {
		t.Fatalf("expected only IBKR enabled, got %d", len(enabled))
	}
}

func TestRegistryNilReceiverSafety(t *testing.T) {
	var reg *Registry
	if _, ok := reg.Get("schwab"); ok {
		t.Fatalf("nil registry Get must return false")
	}
	if len(reg.All()) != 0 || len(reg.Enabled()) != 0 {
		t.Fatalf("nil registry All/Enabled must be empty")
	}
}
