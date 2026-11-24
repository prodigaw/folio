package broker

import (
	"context"
	"strings"
	"time"

	"folio/internal/domain"
)

// PortfolioResult bundles normalized accounts, fractional positions, cash balances,
// margin health snapshots, and non-fatal warnings returned by a broker adapter.
type PortfolioResult struct {
	Accounts  []domain.Account
	Positions []domain.AccountPosition
	Cash      []domain.CashBalance
	Margins   []domain.MarginSnapshot
	Warnings  []string
}

// BrokerPreview contains upstream broker order validation & commission estimates.
type BrokerPreview struct {
	EstimatedCommission float64
	EstimatedFees       float64
	Warnings            []string
	Rejects             []string
}

// Adapter is the unified multi-broker execution and account-sync contract.
type Adapter interface {
	ID() string
	Label() string
	Enabled() bool
	Capabilities() domain.BrokerCapabilities
	FetchPortfolio(ctx context.Context) (PortfolioResult, error)
	FetchTransactions(ctx context.Context, accountID string, start, end time.Time) ([]domain.BrokerTransaction, error)
	ListOrders(ctx context.Context, accountID string, daysBack int, status string) ([]domain.TradeOrder, error)
	PreviewOrder(ctx context.Context, accountID string, spec domain.OrderSpec) (BrokerPreview, error)
	PlaceOrder(ctx context.Context, accountID string, spec domain.OrderSpec) (brokerOrderID string, status string, err error)
	ReplaceOrder(ctx context.Context, accountID, orderID string, spec domain.OrderSpec) (newOrderID string, err error)
	CancelOrder(ctx context.Context, accountID, orderID string) error
	Status(ctx context.Context) map[string]any
}

// Registry maintains enabled broker adapters in deterministic priority order.
type Registry struct {
	order   []string
	clients map[string]Adapter
}

func NewRegistry(adapters ...Adapter) *Registry {
	r := &Registry{
		order:   make([]string, 0, len(adapters)),
		clients: make(map[string]Adapter, len(adapters)),
	}
	for _, a := range adapters {
		if a == nil {
			continue
		}
		id := strings.ToLower(strings.TrimSpace(a.ID()))
		if id == "" {
			continue
		}
		if _, exists := r.clients[id]; !exists {
			r.order = append(r.order, id)
		}
		r.clients[id] = a
	}
	return r
}

func (r *Registry) Get(id string) (Adapter, bool) {
	if r == nil {
		return nil, false
	}
	a, ok := r.clients[strings.ToLower(strings.TrimSpace(id))]
	return a, ok
}

func (r *Registry) All() []Adapter {
	if r == nil {
		return nil
	}
	out := make([]Adapter, 0, len(r.order))
	for _, id := range r.order {
		out = append(out, r.clients[id])
	}
	return out
}

func (r *Registry) Enabled() []Adapter {
	if r == nil {
		return nil
	}
	out := make([]Adapter, 0, len(r.order))
	for _, id := range r.order {
		if a := r.clients[id]; a != nil && a.Enabled() {
			out = append(out, a)
		}
	}
	return out
}
