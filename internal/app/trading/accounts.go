package trading

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"folio/internal/broker"
	"folio/internal/domain"
	"golang.org/x/sync/errgroup"
)

func cloneTradeAccounts(in []domain.TradeAccount) []domain.TradeAccount {
	if len(in) == 0 {
		return nil
	}
	out := make([]domain.TradeAccount, len(in))
	for i, a := range in {
		if a.Positions != nil {
			posCopy := make(map[string]float64, len(a.Positions))
			for k, v := range a.Positions {
				posCopy[k] = v
			}
			a.Positions = posCopy
		}
		out[i] = a
	}
	return out
}

// ListAccounts returns eligible multi-broker trading accounts with buying power, capabilities, and per-account holdings.
func (s *Service) ListAccounts(ctx context.Context, forceRefresh bool) ([]domain.TradeAccount, error) {
	if err := s.requireEnabled(); err != nil {
		return nil, err
	}

	s.mu.Lock()
	if !forceRefresh && len(s.acctCache) > 0 && time.Since(s.acctCacheAt) < accountCacheTTL {
		out := cloneTradeAccounts(s.acctCache)
		s.mu.Unlock()
		return out, nil
	}
	s.mu.Unlock()

	sfKey := "accounts"
	if forceRefresh {
		sfKey = "accounts:force"
	}
	ch := s.acctSF.DoChan(sfKey, func() (any, error) {
		if !forceRefresh {
			s.mu.Lock()
			if len(s.acctCache) > 0 && time.Since(s.acctCacheAt) < accountCacheTTL {
				out := cloneTradeAccounts(s.acctCache)
				s.mu.Unlock()
				return out, nil
			}
			s.mu.Unlock()
		}
		baseCtx := s.bgCtx
		if baseCtx == nil {
			baseCtx = context.Background()
		}
		fetchCtx, cancel := context.WithTimeout(baseCtx, 20*time.Second)
		defer cancel()
		return s.loadTradeAccountsUncached(fetchCtx)
	})
	select {
	case res := <-ch:
		if res.Err != nil {
			return nil, res.Err
		}
		return cloneTradeAccounts(res.Val.([]domain.TradeAccount)), nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *Service) loadTradeAccountsUncached(ctx context.Context) ([]domain.TradeAccount, error) {
	s.mu.Lock()
	cacheGen := s.acctCacheGen
	s.mu.Unlock()
	var accounts []domain.TradeAccount
	var partialErr error
	mode := s.Mode()
	if mode == "mock" {
		storedAccts, _ := s.store.ListAccounts(ctx)
		acctBrokerMap := map[string]domain.Account{}
		for _, sa := range storedAccts {
			acctBrokerMap[sa.ID] = sa
		}
		posList, _ := s.store.GetAccountPositions(ctx)
		cashList, _ := s.store.ListCashBalances(ctx)
		byAcct := map[string]*domain.TradeAccount{}

		for _, cb := range cashList {
			brk := strings.ToLower(strings.TrimSpace(cb.Broker))
			if brk == "" {
				if sa, ok := acctBrokerMap[cb.AccountID]; ok && sa.Broker != "" {
					brk = strings.ToLower(sa.Broker)
				} else if strings.Contains(strings.ToLower(cb.AccountID), "ibkr") {
					brk = "ibkr"
				} else {
					brk = "schwab"
				}
			}
			bp := domain.Float64(cb.BuyingPower, 2)
			if bp <= 0 {
				bp = domain.Float64(cb.Amount, 2)
			}
			liq := domain.Float64(cb.LiquidationValue, 2)
			dispType := "MARGIN"
			if sa, ok := acctBrokerMap[cb.AccountID]; ok && sa.DisplayName != "" {
				dispType = sa.DisplayName
			}
			byAcct[cb.AccountID] = &domain.TradeAccount{
				AccountID:        cb.AccountID,
				AccountHash:      cb.AccountID,
				Broker:           brk,
				BrokerLabel:      domain.BrokerDisplayName(brk),
				Account:          cb.AccountLabel,
				Type:             dispType,
				BuyingPower:      bp,
				CashAvailable:    domain.Float64(cb.Amount, 2),
				LiquidationValue: liq,
				Positions:        map[string]float64{},
				Capabilities:     domain.BrokerCapabilitiesFor(brk),
			}
		}
		for _, p := range posList {
			a, ok := byAcct[p.AccountID]
			if !ok {
				brk := strings.ToLower(strings.TrimSpace(p.Broker))
				if brk == "" {
					brk = "schwab"
				}
				a = &domain.TradeAccount{
					AccountID:    p.AccountID,
					AccountHash:  p.AccountID,
					Broker:       brk,
					BrokerLabel:  domain.BrokerDisplayName(brk),
					Account:      p.AccountLabel,
					Type:         "MARGIN",
					Positions:    map[string]float64{},
					Capabilities: domain.BrokerCapabilitiesFor(brk),
				}
				byAcct[p.AccountID] = a
			}
			a.Positions[p.Symbol] += domain.Float64(p.Quantity, 4)
		}
		for _, a := range byAcct {
			if s.isAccountAllowed(a.Broker, a.AccountID, a.Account) {
				accounts = append(accounts, *a)
			}
		}
	} else {
		adapters := s.activeAdapters()
		type adapterAccounts struct {
			accts []domain.TradeAccount
			err   error
		}
		results := make([]adapterAccounts, len(adapters))
		var g errgroup.Group
		for idx, ad := range adapters {
			idx, ad := idx, ad
			g.Go(func() error {
				bRes, err := ad.FetchPortfolio(ctx)
				if err != nil {
					results[idx].err = mapBrokerErr(ad.ID(), err)
					return nil
				}
				results[idx].accts = s.buildTradeAccountsFromPortfolio(ad, bRes)
				return nil
			})
		}
		_ = g.Wait()
		var lastErr error
		for _, r := range results {
			if r.err != nil {
				lastErr = r.err
				continue
			}
			accounts = append(accounts, r.accts...)
		}
		if len(accounts) == 0 && lastErr != nil {
			return nil, lastErr
		}
		partialErr = lastErr
	}

	sort.Slice(accounts, func(i, j int) bool {
		if accounts[i].Broker != accounts[j].Broker {
			return accounts[i].Broker < accounts[j].Broker
		}
		return accounts[i].Account < accounts[j].Account
	})
	if partialErr == nil {
		s.mu.Lock()
		if s.acctCacheGen == cacheGen {
			s.acctCache = cloneTradeAccounts(accounts)
			s.acctCacheAt = time.Now()
		}
		s.mu.Unlock()
	}
	return accounts, nil
}

func (s *Service) resolveAccount(ctx context.Context, requested string) (domain.TradeAccount, error) {
	accts, err := s.ListAccounts(ctx, false)
	if err != nil {
		return domain.TradeAccount{}, err
	}
	if len(accts) == 0 {
		return domain.TradeAccount{}, &TradeError{Status: 400, Code: "no_accounts", Message: "未找到允许交易的账户"}
	}
	req := strings.TrimSpace(requested)
	if req == "" {
		if len(accts) == 1 {
			return accts[0], nil
		}
		return domain.TradeAccount{}, &TradeError{Status: 400, Code: "account_required", Message: "多账户环境下必须显式选择交易账户"}
	}
	for _, a := range accts {
		if a.AccountHash == req || a.AccountID == req || a.Account == req {
			return a, nil
		}
	}
	return domain.TradeAccount{}, &TradeError{Status: 403, Code: "account_not_allowed", Message: "指定账户不在允许交易白名单内"}
}

func (s *Service) buildTradeAccountsFromPortfolio(ad broker.Adapter, bRes broker.PortfolioResult) []domain.TradeAccount {
	cashMap := make(map[string]domain.CashBalance, len(bRes.Cash))
	for _, cb := range bRes.Cash {
		cashMap[cb.AccountID] = cb
	}
	posMap := map[string]map[string]float64{}
	for _, p := range bRes.Positions {
		if posMap[p.AccountID] == nil {
			posMap[p.AccountID] = map[string]float64{}
		}
		posMap[p.AccountID][p.Symbol] += domain.Float64(p.Quantity, 4)
	}
	out := make([]domain.TradeAccount, 0, len(bRes.Accounts))
	for _, a := range bRes.Accounts {
		if !s.isAccountAllowed(ad.ID(), a.ID, a.AccountNumberMasked) {
			continue
		}
		cb := cashMap[a.ID]
		out = append(out, domain.TradeAccount{
			AccountID:        a.ID,
			AccountHash:      a.ID,
			Broker:           ad.ID(),
			BrokerLabel:      ad.Label(),
			Account:          a.AccountNumberMasked,
			Type:             a.DisplayName,
			BuyingPower:      domain.Float64(cb.BuyingPower, 2),
			CashAvailable:    domain.Float64(cb.Amount, 2),
			LiquidationValue: domain.Float64(cb.LiquidationValue, 2),
			Positions:        nonNilFloatMap(posMap[a.ID]),
			Capabilities:     ad.Capabilities(),
		})
	}
	return out
}

// refreshAccountForSubmit refreshes only the target broker's portfolio in live/dry_run modes
// so submitting a Schwab order never stalls waiting on IBKR (or vice versa).
func (s *Service) refreshAccountForSubmit(ctx context.Context, acct domain.TradeAccount) (domain.TradeAccount, error) {
	if s.Mode() == "mock" {
		// Bypass shared acctSF during locked mock submit so a concurrent force-refresh cannot return pre-fill balances.
		freshAccts, err := s.loadTradeAccountsUncached(ctx)
		if err != nil {
			return domain.TradeAccount{}, err
		}
		for _, fa := range freshAccts {
			if fa.AccountHash == acct.AccountHash || fa.AccountID == acct.AccountID {
				return fa, nil
			}
		}
		return domain.TradeAccount{}, &TradeError{Status: 403, Code: "account_not_allowed", Message: "指定账户不在允许交易白名单内"}
	}
	ad := s.adapterForBroker(acct.Broker)
	if ad == nil {
		return domain.TradeAccount{}, &TradeError{Status: 503, Code: "broker_unavailable", Message: fmt.Sprintf("券商 %s 适配器未启用", acct.BrokerLabel)}
	}
	bRes, err := ad.FetchPortfolio(ctx)
	if err != nil {
		return domain.TradeAccount{}, mapBrokerErr(ad.ID(), err)
	}
	for _, fa := range s.buildTradeAccountsFromPortfolio(ad, bRes) {
		if fa.AccountHash == acct.AccountHash || fa.AccountID == acct.AccountID {
			return fa, nil
		}
	}
	return domain.TradeAccount{}, &TradeError{Status: 403, Code: "account_not_allowed", Message: "指定账户不在允许交易白名单内"}
}

func (s *Service) invalidateAccountCache() {
	s.mu.Lock()
	s.acctCacheGen++
	s.acctCache = nil
	s.acctCacheAt = time.Time{}
	s.mu.Unlock()
}
