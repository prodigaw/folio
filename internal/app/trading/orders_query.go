package trading

import (
	"context"
	"log/slog"
	"sort"
	"strings"
	"time"

	"folio/internal/broker"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"golang.org/x/sync/errgroup"
)

// ListOrders returns recent orders across enabled brokers (or mock/dry_run ledger).
func (s *Service) ListOrders(ctx context.Context, days int, statusFilter, accountFilter string) ([]domain.TradeOrder, error) {
	if err := s.requireEnabled(); err != nil {
		return nil, err
	}
	if days < 1 {
		days = 14
	}
	if days > 60 {
		days = 60
	}

	mode := s.Mode()
	var orders []domain.TradeOrder
	if mode == "mock" {
		local, err := s.store.ListTradeOrders(ctx, "mock", days, accountFilter)
		if err != nil {
			return nil, err
		}
		orders = local
	} else {
		accts, err := s.ListAccounts(ctx, false)
		if err != nil {
			return nil, err
		}
		type targetAcct struct {
			acct domain.TradeAccount
			ad   broker.Adapter
		}
		targets := make([]targetAcct, 0, len(accts))
		for _, a := range accts {
			if accountFilter != "" && a.AccountHash != accountFilter && a.Account != accountFilter {
				continue
			}
			ad := s.adapterForBroker(a.Broker)
			if ad == nil {
				continue
			}
			targets = append(targets, targetAcct{acct: a, ad: ad})
		}
		type acctOrdersRes struct {
			orders []domain.TradeOrder
			err    error
		}
		results := make([]acctOrdersRes, len(targets))
		var g errgroup.Group
		for idx, tgt := range targets {
			idx, tgt := idx, tgt
			g.Go(func() error {
				bOrders, err := tgt.ad.ListOrders(ctx, tgt.acct.AccountHash, days, "")
				if err != nil {
					results[idx].err = mapBrokerErr(tgt.acct.Broker, err)
					slog.Warn("broker list orders failed", "broker", tgt.acct.Broker, "account", tgt.acct.Account, "err", err)
					return nil
				}
				for i := range bOrders {
					if tgt.acct.Account != "" {
						bOrders[i].Account = tgt.acct.Account
					}
					if bOrders[i].Broker == "" {
						bOrders[i].Broker = tgt.acct.Broker
					}
				}
				results[idx].orders = bOrders
				return nil
			})
		}
		_ = g.Wait()

		var lastErr error
		successBrokers := 0
		for _, r := range results {
			if r.err != nil {
				lastErr = r.err
				if accountFilter != "" {
					return nil, lastErr
				}
				continue
			}
			successBrokers++
			orders = append(orders, r.orders...)
		}
		if successBrokers == 0 && lastErr != nil {
			return nil, lastErr
		}
		s.enrichLiveOrderTimes(ctx, orders, days, accountFilter)
		if mode == "dry_run" {
			dryOrders, dErr := s.store.ListTradeOrders(ctx, "dry_run", days, accountFilter)
			if dErr != nil {
				return nil, dErr
			}
			orders = append(orders, dryOrders...)
		}
	}

	if sf := strings.ToUpper(strings.TrimSpace(statusFilter)); sf != "" && sf != "ALL" {
		filtered := make([]domain.TradeOrder, 0, len(orders))
		for _, o := range orders {
			switch sf {
			case "ACTIVE":
				if domain.IsOrderActive(o.Status) {
					filtered = append(filtered, o)
				}
			case "FILLED":
				if o.Status == "FILLED" {
					filtered = append(filtered, o)
				}
			case "CLOSED":
				if !domain.IsOrderActive(o.Status) && o.Status != "FILLED" {
					filtered = append(filtered, o)
				}
			default:
				if o.Status == sf {
					filtered = append(filtered, o)
				}
			}
		}
		orders = filtered
	}

	sort.Slice(orders, func(i, j int) bool {
		ti, okI := parseOrderTimestamp(orders[i].EnteredTime)
		tj, okJ := parseOrderTimestamp(orders[j].EnteredTime)
		if okI && okJ && !ti.Equal(tj) {
			return ti.After(tj)
		}
		return orders[i].EnteredTime > orders[j].EnteredTime
	})
	return orders, nil
}

func parseOrderTimestamp(raw string) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02T15:04:05.999999999-0700",
		"2006-01-02T15:04:05-0700",
	} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

// enrichLiveOrderTimes backfills missing submission/fill timestamps on live broker orders
// from local trade_orders and synced broker_transactions (for example, when IBKR Gateway
// only reports lastExecutionTime or IBKR MCP omits filled_at).
func (s *Service) enrichLiveOrderTimes(ctx context.Context, orders []domain.TradeOrder, days int, accountFilter string) {
	if s.store == nil || len(orders) == 0 {
		return
	}

	// 1. Backfill true submission time (EnteredTime) from local live trade_orders ledger.
	if localOrders, err := s.store.ListTradeOrders(ctx, "live", days+7, accountFilter); err == nil && len(localOrders) > 0 {
		byID := make(map[string]domain.TradeOrder, len(localOrders)*2)
		for _, lo := range localOrders {
			if lo.OrderID != "" {
				byID[lo.OrderID] = lo
			}
			if lo.BrokerOrderID != "" {
				byID[lo.BrokerOrderID] = lo
			}
		}
		for i := range orders {
			o := &orders[i]
			lo, ok := byID[o.OrderID]
			if !ok && o.BrokerOrderID != "" {
				lo, ok = byID[o.BrokerOrderID]
			}
			if !ok || strings.TrimSpace(lo.EnteredTime) == "" {
				continue
			}
			if strings.TrimSpace(o.EnteredTime) == "" {
				o.EnteredTime = lo.EnteredTime
				continue
			}
			// IBKR Gateway often reports only lastExecutionTime for both submission and fill;
			// prefer the earlier local Folio submission timestamp when they match.
			if o.Broker == "ibkr" && o.FilledTime != "" && o.EnteredTime == o.FilledTime {
				localT, okL := parseOrderTimestamp(lo.EnteredTime)
				brokerT, okB := parseOrderTimestamp(o.EnteredTime)
				if okL && okB && localT.Before(brokerT) {
					o.EnteredTime = lo.EnteredTime
				}
			}
		}
	}

	// 2. Backfill missing FilledTime for filled/partially-filled orders from synced trade transactions.
	needFillLookup := false
	for _, o := range orders {
		if (o.Status == "FILLED" || o.FilledQuantity > 0) && strings.TrimSpace(o.FilledTime) == "" {
			needFillLookup = true
			break
		}
	}
	if !needFillLookup {
		return
	}
	txs, err := s.store.ListBrokerTransactions(ctx, sqlite.TransactionFilter{
		TxType:    "TRADE",
		AccountID: accountFilter,
		Days:      days + 7,
		Limit:     500,
	})
	if err != nil || len(txs) == 0 {
		return
	}
	latestTxByOrder := make(map[string]string, len(txs))
	latestTxTime := make(map[string]time.Time, len(txs))
	for _, tx := range txs {
		oid := strings.TrimSpace(tx.OrderID)
		ts := strings.TrimSpace(tx.TxTime)
		if oid == "" || ts == "" {
			continue
		}
		if parsed, ok := parseOrderTimestamp(ts); ok {
			if prev, exists := latestTxTime[oid]; !exists || parsed.After(prev) {
				latestTxTime[oid] = parsed
				latestTxByOrder[oid] = parsed.UTC().Format(time.RFC3339)
			}
		} else if _, exists := latestTxByOrder[oid]; !exists {
			latestTxByOrder[oid] = ts
		}
	}
	for i := range orders {
		o := &orders[i]
		if (o.Status != "FILLED" && o.FilledQuantity <= 0) || strings.TrimSpace(o.FilledTime) != "" {
			continue
		}
		ts := latestTxByOrder[o.OrderID]
		if ts == "" && o.BrokerOrderID != "" {
			ts = latestTxByOrder[o.BrokerOrderID]
		}
		if ts != "" {
			o.FilledTime = ts
			if o.Status == "FILLED" && strings.TrimSpace(o.CloseTime) == "" {
				o.CloseTime = ts
			}
		}
	}
}
