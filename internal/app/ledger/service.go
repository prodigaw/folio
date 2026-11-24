package ledger

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"folio/internal/app/demo"
	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

type Service struct {
	cfgMgr   *config.Manager
	store    *sqlite.Store
	clock    *domain.MarketClock
	registry *broker.Registry
}

func NewService(cfgMgr *config.Manager, store *sqlite.Store, clock *domain.MarketClock, reg *broker.Registry) *Service {
	return &Service{
		cfgMgr:   cfgMgr,
		store:    store,
		clock:    clock,
		registry: reg,
	}
}

// SyncTransactions pulls executions, dividends, deposits/withdrawals, and margin interest
// from all enabled broker adapters into SQLite `broker_transactions`.
func (s *Service) SyncTransactions(ctx context.Context, days int) map[string]any {
	if days <= 0 {
		days = 90
	}
	if s.cfgMgr.IsMock() {
		txs := demo.BaseTransactions(time.Now().UTC())
		existing, _ := s.store.ListBrokerTransactions(ctx, sqlite.TransactionFilter{Limit: 20})
		if len(existing) == 0 {
			_ = s.store.UpsertBrokerTransactions(ctx, txs)
		}
		return map[string]any{"ok": true, "mode": "mock", "synced": len(txs)}
	}
	if s.registry == nil {
		return map[string]any{"ok": true, "synced": 0}
	}

	accts, _ := s.store.ListAccounts(ctx)
	end := time.Now().UTC()
	start := end.AddDate(0, 0, -days)
	synced := 0
	var errs []string

	for _, adapter := range s.registry.Enabled() {
		for _, a := range accts {
			if strings.ToLower(a.Broker) != adapter.ID() || !a.IsActive {
				continue
			}
			txs, err := adapter.FetchTransactions(ctx, a.ID, start, end)
			if err != nil {
				errs = append(errs, fmt.Sprintf("%s(%s): %v", adapter.ID(), a.AccountNumberMasked, err))
				continue
			}
			for i := range txs {
				if txs[i].AccountLabel == "" {
					txs[i].AccountLabel = a.AccountNumberMasked
				}
			}
			if err := s.store.UpsertBrokerTransactions(ctx, txs); err != nil {
				errs = append(errs, err.Error())
				continue
			}
			synced += len(txs)
		}
	}

	return map[string]any{
		"ok":     len(errs) == 0,
		"synced": synced,
		"errors": errs,
		"at":     time.Now().UTC().Format(time.RFC3339),
	}
}

func (s *Service) loadTransactions(ctx context.Context, filter sqlite.TransactionFilter, isDemo bool) ([]domain.BrokerTransaction, error) {
	if isDemo {
		all := demo.BaseTransactions(time.Now().UTC())
		out := make([]domain.BrokerTransaction, 0, len(all))
		cutoff := ""
		if filter.Days > 0 {
			cutoff = time.Now().UTC().AddDate(0, 0, -filter.Days).Format("2006-01-02")
		}
		for _, t := range all {
			if filter.TxType != "" && filter.TxType != "ALL" && !strings.EqualFold(t.TxType, filter.TxType) {
				continue
			}
			if filter.Symbol != "" && !strings.EqualFold(t.Symbol, filter.Symbol) {
				continue
			}
			if filter.AccountID != "" && filter.AccountID != "ALL" && t.AccountID != filter.AccountID && t.AccountLabel != filter.AccountID {
				continue
			}
			if cutoff != "" && t.TradeDate < cutoff {
				continue
			}
			out = append(out, t)
		}
		sort.Slice(out, func(i, j int) bool { return out[i].TxTime > out[j].TxTime })
		return out, nil
	}
	return s.store.ListBrokerTransactions(ctx, filter)
}

func (s *Service) EffectiveMethod(requested string) string {
	if strings.TrimSpace(requested) != "" {
		return domain.NormalizeCostBasisMethod(requested)
	}
	return domain.NormalizeCostBasisMethod(s.cfgMgr.Current().Ledger.CostBasisMethod)
}

// Report computes TaxLotsReport (Realized P&L + Open Lots + Summary) using HIFO by default.
func (s *Service) Report(ctx context.Context, method, accountFilter string, days int, isDemo bool) (domain.TaxLotsReport, error) {
	m := s.EffectiveMethod(method)
	txs, err := s.loadTransactions(ctx, sqlite.TransactionFilter{
		AccountID: accountFilter,
		Days:      days,
		Limit:     2000,
	}, isDemo)
	if err != nil {
		return domain.TaxLotsReport{}, err
	}
	return domain.ComputeTaxLots(txs, m), nil
}

func (s *Service) Transactions(ctx context.Context, txType, symbol, accountFilter string, days int, isDemo bool) ([]domain.BrokerTransaction, error) {
	return s.loadTransactions(ctx, sqlite.TransactionFilter{
		TxType:    txType,
		Symbol:    symbol,
		AccountID: accountFilter,
		Days:      days,
		Limit:     1000,
	}, isDemo)
}

func (s *Service) OpenLots(ctx context.Context, symbol, accountFilter, method string, isDemo bool) ([]domain.OpenTaxLot, error) {
	rep, err := s.Report(ctx, method, accountFilter, 0, isDemo)
	if err != nil {
		return nil, err
	}
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym == "" {
		return rep.OpenLots, nil
	}
	out := make([]domain.OpenTaxLot, 0)
	for _, l := range rep.OpenLots {
		if l.Symbol == sym {
			out = append(out, l)
		}
	}
	return out, nil
}

// SymbolExecutions returns historical B/S trades (for K-line overlay markers) + open HIFO lots for a ticker.
func (s *Service) SymbolExecutions(ctx context.Context, symbol string, isDemo bool) (map[string]any, error) {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return nil, err
	}
	txs, err := s.loadTransactions(ctx, sqlite.TransactionFilter{
		TxType: "TRADE",
		Symbol: sym,
		Limit:  500,
	}, isDemo)
	if err != nil {
		return nil, err
	}
	lots, err := s.OpenLots(ctx, sym, "", "hifo", isDemo)
	if err != nil {
		return nil, err
	}
	markers := make([]map[string]any, 0, len(txs))
	for _, t := range txs {
		if t.Side != "BUY" && t.Side != "SELL" {
			continue
		}
		var ts int64
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02"} {
			if pt, err := time.Parse(layout, t.TxTime); err == nil {
				ts = pt.Unix()
				break
			}
		}
		if ts <= 0 && len(t.TradeDate) >= 10 {
			if pt, err := time.Parse("2006-01-02", t.TradeDate[:10]); err == nil {
				ts = pt.Unix()
			}
		}
		markers = append(markers, map[string]any{
			"tx_id":         t.TxID,
			"ts":            ts,
			"date":          t.TradeDate,
			"side":          t.Side,
			"quantity":      t.Quantity,
			"price":         t.Price,
			"account_label": t.AccountLabel,
			"broker":        t.Broker,
		})
	}
	var nextHifoCost *float64
	if len(lots) > 0 {
		v := lots[0].UnitCost
		nextHifoCost = &v
	}
	return map[string]any{
		"symbol":         sym,
		"method":         "hifo",
		"markers":        markers,
		"open_lots":      lots,
		"hifo_next_cost": nextHifoCost,
	}, nil
}

// DividendsReport strictly separates Realized Received Cash Dividends (from broker_transactions)
// from Projected Upcoming 45D & Annual Dividends (from fundamentals + current fractional shares).
func (s *Service) DividendsReport(ctx context.Context, summary domain.PortfolioSummary, funds map[string]domain.FundamentalData, accountFilter string, isDemo bool) (domain.DividendLedgerReport, error) {
	txs, err := s.loadTransactions(ctx, sqlite.TransactionFilter{
		TxType:    "DIVIDEND",
		AccountID: accountFilter,
		Limit:     1000,
	}, isDemo)
	if err != nil {
		return domain.DividendLedgerReport{}, err
	}

	monthMap := map[string]*domain.MonthlyDividendStat{}
	received := make([]domain.ReceivedDividendItem, 0, len(txs))
	receivedTotal := 0.0

	for _, t := range txs {
		amt := math.Round(t.NetAmount*100) / 100
		receivedTotal += amt
		d := t.TradeDate
		if d == "" && len(t.TxTime) >= 10 {
			d = t.TxTime[:10]
		}
		received = append(received, domain.ReceivedDividendItem{
			TxID:         t.TxID,
			Broker:       t.Broker,
			AccountID:    t.AccountID,
			AccountLabel: t.AccountLabel,
			Symbol:       t.Symbol,
			Date:         d,
			NetAmount:    amt,
			Description:  t.Description,
		})
		if len(d) >= 7 {
			m := d[:7]
			st, ok := monthMap[m]
			if !ok {
				st = &domain.MonthlyDividendStat{Month: m}
				monthMap[m] = st
			}
			st.Received = math.Round((st.Received+amt)*100) / 100
		}
	}

	nowET := s.clock.NowET()
	todayStr := nowET.Format("2006-01-02")
	horizonStr := nowET.AddDate(0, 0, 45).Format("2006-01-02")
	upcoming := make([]domain.UpcomingDividendItem, 0)
	proj45D := 0.0

	for _, p := range summary.Positions {
		qty := p.Quantity
		if accountFilter != "" && accountFilter != "ALL" {
			qty = 0
			for _, l := range p.Lots {
				if l.AccountID == accountFilter || l.Account == accountFilter {
					qty += l.Quantity
				}
			}
		}
		if qty <= 0 {
			continue
		}
		f := funds[p.Symbol]
		if f.NextEx != "" && f.NextEx >= todayStr && f.NextEx <= horizonStr {
			ps := f.NextPs
			est := false
			if ps <= 0 {
				ps = f.EstimatedNextPs
				est = true
			}
			if ps > 0 {
				cash := math.Round(ps*qty*100) / 100
				proj45D += cash
				upcoming = append(upcoming, domain.UpcomingDividendItem{
					Symbol:        p.Symbol,
					ExDate:        f.NextEx,
					PerShare:      ps,
					Estimated:     est,
					SharesHeld:    math.Round(qty*10000) / 10000,
					ProjectedCash: cash,
				})
				m := f.NextEx[:7]
				st, ok := monthMap[m]
				if !ok {
					st = &domain.MonthlyDividendStat{Month: m}
					monthMap[m] = st
				}
				st.Projected = math.Round((st.Projected+cash)*100) / 100
			}
		}
	}
	sort.Slice(upcoming, func(i, j int) bool { return upcoming[i].ExDate < upcoming[j].ExDate })

	monthly := make([]domain.MonthlyDividendStat, 0, len(monthMap))
	for _, st := range monthMap {
		monthly = append(monthly, *st)
	}
	sort.Slice(monthly, func(i, j int) bool { return monthly[i].Month < monthly[j].Month })

	return domain.DividendLedgerReport{
		ReceivedTotal:   math.Round(receivedTotal*100) / 100,
		ProjectedAnnual: summary.AnnualDividend,
		Projected45D:    math.Round(proj45D*100) / 100,
		PortfolioYield:  summary.PortfolioYield,
		Received:        received,
		Upcoming45D:     upcoming,
		Monthly:         monthly,
	}, nil
}
