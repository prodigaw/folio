package syncengine

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/adapters/schwab"
	"folio/internal/app/demo"
	"folio/internal/app/insights"
	"folio/internal/app/ledger"
	"folio/internal/app/metrics"
	"folio/internal/app/quotes"
	"folio/internal/app/stream"
	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
	"golang.org/x/sync/errgroup"
	"golang.org/x/sync/singleflight"
)

const (
	portfolioCacheTTLActive    = 3 * time.Second
	portfolioCacheTTLOffMarket = 15 * time.Second
)

type Engine struct {
	cfgMgr    *config.Manager
	store     *sqlite.Store
	clock     *domain.MarketClock
	registry  *broker.Registry
	schwabCli *schwab.Client
	moomooCli *moomoo.RestClient
	quoteSvc  *quotes.Service
	insightSv *insights.Service
	ledgerSvc *ledger.Service
	hub       *stream.Hub
	metrics   *metrics.Collector

	mu               sync.RWMutex
	posSyncMu        sync.Mutex
	watchSyncMu      sync.Mutex
	lastPosSync      map[string]any
	lastWatchSync    map[string]any
	watchDirtyAt     time.Time
	watchRetryAfter  time.Time
	lastWatchReconAt time.Time
	lastLowCovWarnAt time.Time
	lastError        string
	moomooGroups     []string

	cacheMu             sync.RWMutex
	quoteVersion        int64
	positionVersion     int64
	ledgerVersion       int64
	fundamentalsVersion int64
	fullCacheVer        int64
	fullCacheAt         time.Time
	fullCache           domain.PortfolioSummary
	liteCacheVer        int64
	liteCacheAt         time.Time
	liteCache           domain.PortfolioSummary
	hifoHintsVer        int64
	hifoHintsAt         time.Time
	hifoHints           map[string]float64
	cashFlowDay         string
	cashFlowVer         int64
	cashFlowVal         float64
	summarySF           singleflight.Group

	fillsMu      sync.Mutex
	fillsRunning bool
	fillsDirty   bool
}

func NewEngine(
	cfgMgr *config.Manager,
	store *sqlite.Store,
	clock *domain.MarketClock,
	registry *broker.Registry,
	schwabCli *schwab.Client,
	moomooCli *moomoo.RestClient,
	quoteSvc *quotes.Service,
	insightSv *insights.Service,
	ledgerSvc *ledger.Service,
	hub *stream.Hub,
) *Engine {
	return &Engine{
		cfgMgr:    cfgMgr,
		store:     store,
		clock:     clock,
		registry:  registry,
		schwabCli: schwabCli,
		moomooCli: moomooCli,
		quoteSvc:  quoteSvc,
		insightSv: insightSv,
		ledgerSvc: ledgerSvc,
		hub:       hub,
	}
}

func (e *Engine) ModeName() string {
	if e.cfgMgr.IsMock() {
		return "mock"
	}
	if e.cfgMgr.Snapshot().Schwab.Mode == "api" || (e.registry != nil && len(e.registry.Enabled()) > 0) {
		return "api"
	}
	return "csv"
}

func (e *Engine) SetMetrics(m *metrics.Collector) {
	e.metrics = m
}

// InvalidateQuotes bumps ONLY the quote generation so 3-second WSS quote ticks refresh portfolio
// mark-to-market views WITHOUT destroying HIFO tax-lot hints or cached ledger/research/K-line payloads.
func (e *Engine) InvalidateQuotes() {
	e.cacheMu.Lock()
	e.quoteVersion++
	e.fullCacheAt = time.Time{}
	e.liteCacheAt = time.Time{}
	e.cacheMu.Unlock()
}

// InvalidateLedger bumps the ledger/tax-lot generation (called on SyncTransactions & new fills).
func (e *Engine) InvalidateLedger() {
	e.cacheMu.Lock()
	e.ledgerVersion++
	e.fullCacheAt = time.Time{}
	e.liteCacheAt = time.Time{}
	e.hifoHintsAt = time.Time{}
	e.hifoHints = nil
	e.cashFlowDay = ""
	e.cacheMu.Unlock()
}

// InvalidateFundamentals clears cached full portfolio summaries and bumps fundamentalsVersion
// so dividends, calendars, and X-Ray caches refresh immediately without wiping ledger/HIFO hints.
func (e *Engine) InvalidateFundamentals() {
	e.cacheMu.Lock()
	e.quoteVersion++
	e.fundamentalsVersion++
	e.fullCacheAt = time.Time{}
	e.cacheMu.Unlock()
}

// InvalidatePositions updates read-model versions after a position/cash poll.
// When positions actually changed, it bumps positionVersion; on unchanged 30s polls
// it only refreshes cached summaries + quoteVersion (for cash/margin updates) so
// ledgerVersion, HIFO hints, and PositionVersion-keyed caches remain warm.
func (e *Engine) InvalidatePositions(changed bool) {
	e.cacheMu.Lock()
	if changed {
		e.positionVersion++
	} else {
		e.quoteVersion++
	}
	e.fullCacheAt = time.Time{}
	e.liteCacheAt = time.Time{}
	e.cacheMu.Unlock()
}

// InvalidateCache bumps all read-model generations (positions, cash, ledger, quotes) on structural updates.
func (e *Engine) InvalidateCache() {
	e.cacheMu.Lock()
	e.positionVersion++
	e.ledgerVersion++
	e.fullCacheAt = time.Time{}
	e.liteCacheAt = time.Time{}
	e.hifoHintsAt = time.Time{}
	e.hifoHints = nil
	e.cashFlowDay = ""
	e.cacheMu.Unlock()
}

// CacheVersion returns the combined monotonic version of portfolio + quote read-model state.
func (e *Engine) CacheVersion() int64 {
	if e == nil {
		return 0
	}
	e.cacheMu.RLock()
	v := e.quoteVersion + e.positionVersion + e.ledgerVersion + e.fundamentalsVersion
	e.cacheMu.RUnlock()
	return v
}

// FundamentalsVersion returns the monotonic fundamentals generation (refreshed by scheduler/manual pulls).
func (e *Engine) FundamentalsVersion() int64 {
	if e == nil {
		return 0
	}
	e.cacheMu.RLock()
	v := e.fundamentalsVersion
	e.cacheMu.RUnlock()
	return v
}

// PositionVersion returns the structural portfolio version (unaffected by 3s quote ticks).
func (e *Engine) PositionVersion() int64 {
	if e == nil {
		return 0
	}
	e.cacheMu.RLock()
	v := e.positionVersion + e.ledgerVersion
	e.cacheMu.RUnlock()
	return v
}

// LedgerVersion returns the tax-lot / transaction ledger version (unaffected by quote ticks).
func (e *Engine) LedgerVersion() int64 {
	if e == nil {
		return 0
	}
	e.cacheMu.RLock()
	v := e.ledgerVersion
	e.cacheMu.RUnlock()
	return v
}

// HeldSymbols returns the current unique held ticker set without replaying HIFO lots or decoding fundamentals.
func (e *Engine) HeldSymbols(ctx context.Context) map[string]bool {
	out := map[string]bool{}
	if pos, err := e.store.GetAccountPositions(ctx); err == nil {
		for _, p := range pos {
			u := strings.ToUpper(strings.TrimSpace(p.Symbol))
			if u != "" {
				out[u] = true
			}
		}
	}
	return out
}

// PortfolioSummary returns the authoritative multi-broker read-model from SQLite,
// enriched with AccountDetails (Capabilities) and per-symbol HifoNextCost, using a short-TTL versioned cache.
func (e *Engine) PortfolioSummary(ctx context.Context) (domain.PortfolioSummary, error) {
	return e.portfolioSummary(ctx, false)
}

// PortfolioSummaryLite skips heavy fundamentals blobs (full div_history, etf_holdings, splits, buybacks)
// while preserving recent dividend history (18m) for cashflow charts, prices, weights, cash, accounts, and HIFO hints.
func (e *Engine) PortfolioSummaryLite(ctx context.Context) (domain.PortfolioSummary, error) {
	return e.portfolioSummary(ctx, true)
}

func (e *Engine) effectivePortfolioCacheTTL(now time.Time) time.Duration {
	if e.clock != nil {
		sess := e.clock.EffectiveSession(now)
		if sess == "closed" || sess == "holiday" {
			return portfolioCacheTTLOffMarket
		}
	}
	return portfolioCacheTTLActive
}

func deriveCashSummary(rows []domain.CashBalance) domain.CashSummary {
	total := decimal.Zero
	byAcct := map[string]float64{}
	source := ""
	asOf := ""
	stale := false
	for _, b := range rows {
		cur := strings.ToUpper(strings.TrimSpace(b.Currency))
		if cur != "" && cur != "USD" {
			continue
		}
		lbl := b.AccountLabel
		if lbl == "" {
			lbl = b.AccountID
		}
		total = total.Add(b.Amount)
		byAcct[lbl] = domain.Float64(domain.Q2(domain.D(byAcct[lbl]).Add(b.Amount)), 2)
		if b.Source != "" {
			source = b.Source
		}
		if b.UpdatedAt > asOf {
			asOf = b.UpdatedAt
		}
		if b.IsStale {
			stale = true
		}
	}
	return domain.CashSummary{
		Total:     domain.Float64(domain.Q2(total), 2),
		ByAccount: byAcct,
		Source:    source,
		AsOf:      asOf,
		Stale:     stale,
	}
}

func (e *Engine) portfolioSummary(ctx context.Context, lite bool) (domain.PortfolioSummary, error) {
	now := time.Now()
	ttl := e.effectivePortfolioCacheTTL(now)
	e.cacheMu.RLock()
	ver := e.quoteVersion + e.positionVersion + e.ledgerVersion
	ledgerVer := e.ledgerVersion
	if lite && e.liteCacheVer == ver && !e.liteCacheAt.IsZero() && now.Sub(e.liteCacheAt) < ttl {
		cached := clonePortfolioSummary(e.liteCache)
		e.cacheMu.RUnlock()
		e.metrics.RecordPortfolioCache(true)
		return cached, nil
	}
	if !lite && e.fullCacheVer == ver && !e.fullCacheAt.IsZero() && now.Sub(e.fullCacheAt) < ttl {
		cached := clonePortfolioSummary(e.fullCache)
		e.cacheMu.RUnlock()
		e.metrics.RecordPortfolioCache(true)
		return cached, nil
	}
	e.cacheMu.RUnlock()
	e.metrics.RecordPortfolioCache(false)

	sfKey := fmt.Sprintf("%v:%d", lite, ver)
	ch := e.summarySF.DoChan(sfKey, func() (any, error) {
		// Re-check cache in case a peer just populated it.
		e.cacheMu.RLock()
		curVer := e.quoteVersion + e.positionVersion + e.ledgerVersion
		if curVer == ver {
			if lite && e.liteCacheVer == ver && !e.liteCacheAt.IsZero() && time.Since(e.liteCacheAt) < ttl {
				cached := clonePortfolioSummary(e.liteCache)
				e.cacheMu.RUnlock()
				return cached, nil
			}
			if !lite && e.fullCacheVer == ver && !e.fullCacheAt.IsZero() && time.Since(e.fullCacheAt) < ttl {
				cached := clonePortfolioSummary(e.fullCache)
				e.cacheMu.RUnlock()
				return cached, nil
			}
		}
		e.cacheMu.RUnlock()

		callCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()

		pos, err := e.store.GetAccountPositions(callCtx)
		if err != nil {
			return domain.PortfolioSummary{}, err
		}
		heldSyms := make([]string, 0, len(pos))
		for _, p := range pos {
			if p.Symbol != "" {
				heldSyms = append(heldSyms, p.Symbol)
			}
		}
		qMap, err := e.store.GetQuotesBySymbols(callCtx, heldSyms, true)
		if err != nil {
			return domain.PortfolioSummary{}, err
		}
		var fMap map[string]domain.FundamentalData
		if lite {
			fMap, err = e.store.GetFundamentalsLiteBySymbols(callCtx, heldSyms)
		} else {
			fMap, err = e.store.GetFundamentalsBySymbols(callCtx, heldSyms)
		}
		if err != nil {
			return domain.PortfolioSummary{}, err
		}
		cashRows, err := e.store.ListCashBalances(callCtx)
		if err != nil {
			return domain.PortfolioSummary{}, err
		}
		cash := deriveCashSummary(cashRows)
		summary := domain.BuildPortfolioSummary(pos, qMap, fMap, cash)

		// Attach AccountDetails (with live adapter Capabilities)
		capByBroker := map[string]domain.BrokerCapabilities{}
		if e.registry != nil {
			for _, ad := range e.registry.All() {
				capByBroker[strings.ToLower(ad.ID())] = ad.Capabilities()
			}
		}
		accts, _ := e.store.ListAccounts(callCtx)
		cashByAcct := make(map[string]domain.CashBalance, len(cashRows))
		for _, cb := range cashRows {
			cur := strings.ToUpper(strings.TrimSpace(cb.Currency))
			if cur != "" && cur != "USD" {
				continue
			}
			cashByAcct[cb.AccountID] = cb
		}
		details := make([]domain.AccountSummary, 0, len(accts))
		for _, a := range accts {
			if !a.IsActive {
				continue
			}
			brk := strings.ToLower(strings.TrimSpace(a.Broker))
			if brk == "" {
				brk = "schwab"
			}
			cb, hasCash := cashByAcct[a.ID]
			if e.cfgMgr.IsMock() && !hasCash {
				continue
			}
			caps, hasCap := capByBroker[brk]
			if !hasCap {
				caps = domain.BrokerCapabilitiesFor(brk)
			}
			details = append(details, domain.AccountSummary{
				AccountID:        a.ID,
				Broker:           brk,
				BrokerLabel:      domain.BrokerDisplayName(brk),
				AccountLabel:     a.AccountNumberMasked,
				DisplayName:      a.DisplayName,
				Cash:             domain.Float64(cb.Amount, 2),
				BuyingPower:      domain.Float64(cb.BuyingPower, 2),
				LiquidationValue: domain.Float64(cb.LiquidationValue, 2),
				Capabilities:     caps,
			})
		}
		if len(details) == 0 && e.cfgMgr.IsMock() {
			details = demo.BaseAccountDetails()
		}
		summary.AccountDetails = details

		// Attach HIFO next sell cost basis hint per held symbol — keyed strictly on ledgerVersion
		// so 3-second quote ticks never wipe HIFO tax-lot hints!
		if e.ledgerSvc != nil && len(summary.Positions) > 0 {
			var nextHifo map[string]float64
			e.cacheMu.RLock()
			if e.hifoHints != nil && e.hifoHintsVer == ledgerVer && time.Since(e.hifoHintsAt) < 5*time.Minute {
				nextHifo = e.hifoHints
			}
			e.cacheMu.RUnlock()
			if nextHifo == nil {
				if lots, lErr := e.ledgerSvc.OpenLots(callCtx, "", "", "hifo", false); lErr == nil {
					// Store non-nil empty map when len(lots)==0 (e.g. CSV-only mode) so we don't re-query every rebuild!
					nextHifo = make(map[string]float64, len(lots))
					for _, l := range lots {
						if _, exists := nextHifo[l.Symbol]; !exists || l.UnitCost > nextHifo[l.Symbol] {
							nextHifo[l.Symbol] = l.UnitCost
						}
					}
					e.cacheMu.Lock()
					if e.ledgerVersion == ledgerVer {
						e.hifoHints = nextHifo
						e.hifoHintsVer = ledgerVer
						e.hifoHintsAt = time.Now()
					}
					e.cacheMu.Unlock()
				}
			}
			if len(nextHifo) > 0 {
				for i := range summary.Positions {
					if v, ok := nextHifo[summary.Positions[i].Symbol]; ok {
						val := v
						summary.Positions[i].HifoNextCost = &val
					}
				}
			}
		}

		e.cacheMu.Lock()
		if e.quoteVersion+e.positionVersion+e.ledgerVersion == ver {
			if lite {
				e.liteCache = clonePortfolioSummary(summary)
				e.liteCacheVer = ver
				e.liteCacheAt = time.Now()
			} else {
				e.fullCache = clonePortfolioSummary(summary)
				e.fullCacheVer = ver
				e.fullCacheAt = time.Now()
			}
		}
		e.cacheMu.Unlock()

		return summary, nil
	})
	select {
	case res := <-ch:
		if res.Err != nil {
			return domain.PortfolioSummary{}, res.Err
		}
		return clonePortfolioSummary(res.Val.(domain.PortfolioSummary)), nil
	case <-ctx.Done():
		return domain.PortfolioSummary{}, ctx.Err()
	}
}

func clonePortfolioSummary(src domain.PortfolioSummary) domain.PortfolioSummary {
	dst := src
	dst.Positions = append([]domain.AggregatedPosition(nil), src.Positions...)
	dst.Accounts = append([]string(nil), src.Accounts...)
	dst.AccountDetails = append([]domain.AccountSummary(nil), src.AccountDetails...)
	return dst
}

// FullSync performs a coordinated position -> quotes -> transactions -> benchmarks -> watchlist sync.
func (e *Engine) FullSync(ctx context.Context, trigger string) map[string]any {
	posRes := e.RefreshPositions(ctx, trigger)
	quoteRes := e.RefreshQuotes(ctx)
	var txRes any
	if e.ledgerSvc != nil {
		txRes = e.ledgerSvc.SyncTransactions(ctx, 90)
		e.InvalidateLedger()
	}
	var pulse any
	if e.quoteSvc != nil {
		pulse = e.quoteSvc.RefreshBenchmarks(ctx)
	}
	watchRes := e.SyncWatchlist(ctx, true)
	if e.cfgMgr.IsMock() {
		e.SeedMockHistoryIfEmpty(ctx)
		pos, _ := e.store.GetAccountPositions(ctx)
		e.insightSv.RefreshFundamentals(ctx, pos, false)
		e.insightSv.RefreshTradingDays(ctx, false)
	}
	return map[string]any{
		"positions":    posRes,
		"quotes":       quoteRes,
		"transactions": txRes,
		"pulse":        pulse,
		"watchlist":    watchRes,
	}
}

// SeedMockHistoryIfEmpty populates 1y daily + 1w/1d intraday snapshots & benchmarks in --mock mode.
func (e *Engine) SeedMockHistoryIfEmpty(ctx context.Context) {
	if !e.cfgMgr.IsMock() {
		return
	}
	existing, _ := e.store.QueryEquityCurve(ctx, "1y", 365)
	if len(existing) < 30 {
		pf, err := e.PortfolioSummary(ctx)
		if err == nil && pf.TotalAssets > 0 {
			daily := demo.BuildSyntheticCurve("1y", pf.MarketValue, pf.CostBasis, pf.Cash, e.clock.NowET())
			weekly := demo.BuildSyntheticCurve("1w", pf.MarketValue, pf.CostBasis, pf.Cash, e.clock.NowET())
			intraday := demo.BuildSyntheticCurve("1d", pf.MarketValue, pf.CostBasis, pf.Cash, e.clock.NowET())
			all := make([]domain.EquitySnapshot, 0, len(daily)+len(weekly)+len(intraday))
			all = append(all, daily...)
			all = append(all, weekly...)
			all = append(all, intraday...)
			_ = e.store.BulkInsertSnapshots(ctx, all)
		}
	}
	if e.ledgerSvc != nil {
		e.ledgerSvc.SyncTransactions(ctx, 120)
	}
	if e.quoteSvc != nil {
		e.quoteSvc.RefreshBenchmarks(ctx)
	}
}

// RefreshPositions pulls positions across all enabled broker adapters (with per-broker isolation)
// or initializes multi-broker Mock accounts in --mock mode.
func (e *Engine) RefreshPositions(ctx context.Context, trigger string) map[string]any {
	e.posSyncMu.Lock()
	defer e.posSyncMu.Unlock()

	started := time.Now()
	nowISO := started.UTC().Format(time.RFC3339)

	switch e.ModeName() {
	case "mock":
		existing, _ := e.store.GetAccountPositions(ctx)
		acctsInDB, _ := e.store.ListAccounts(ctx)
		hasV4Mock := false
		for _, a := range acctsInDB {
			if a.ID == "demo:ibkr:8801" {
				hasV4Mock = true
				break
			}
		}
		var diff sqlite.PositionDiff
		if len(existing) == 0 || !hasV4Mock {
			positions := demo.BasePositions()
			for i := range positions {
				positions[i].Source = "mock"
			}
			details := demo.BaseAccountDetails()
			accts := make([]domain.Account, 0, len(details))
			cashList := make([]domain.CashBalance, 0, len(details))
			for _, d := range details {
				accts = append(accts, domain.Account{
					ID:                  d.AccountID,
					Broker:              d.Broker,
					AccountNumberMasked: d.AccountLabel,
					DisplayName:         d.DisplayName,
					Currency:            "USD",
					IsActive:            true,
				})
				cashList = append(cashList, domain.CashBalance{
					AccountID:        d.AccountID,
					Broker:           d.Broker,
					AccountLabel:     d.AccountLabel,
					Currency:         "USD",
					Amount:           decimal.NewFromFloat(d.Cash),
					BuyingPower:      decimal.NewFromFloat(d.BuyingPower),
					LiquidationValue: decimal.NewFromFloat(d.LiquidationValue),
					Source:           "mock",
				})
			}
			_ = e.store.UpsertAccounts(ctx, accts)
			_ = e.store.SaveCashBalances(ctx, cashList, "mock")
			_ = e.store.UpsertMarginSnapshots(ctx, "", demo.BaseMarginSnapshots())
			var err error
			diff, err = e.store.ReplacePositions(ctx, positions)
			if err != nil {
				e.setLastError("持仓入库失败: " + err.Error())
				return map[string]any{"ok": false, "error": err.Error()}
			}
			if e.ledgerSvc != nil {
				e.ledgerSvc.SyncTransactions(ctx, 120)
			}
		} else {
			if snaps, _ := e.store.ListMarginSnapshots(ctx); len(snaps) == 0 {
				_ = e.store.UpsertMarginSnapshots(ctx, "", demo.BaseMarginSnapshots())
			}
		}
		if diff.Changed {
			e.InvalidateCache()
			e.markWatchDirty()
		} else {
			e.InvalidatePositions(false)
		}
		e.setLastError("")
		res := map[string]any{
			"ok":      true,
			"at":      nowISO,
			"count":   e.store.GetPositionCount(ctx),
			"trigger": trigger,
			"changed": diff.Changed,
			"diff":    diff,
			"ms":      time.Since(started).Milliseconds(),
		}
		e.setLastPosSync(res)
		e.broadcastSync(res)
		return res

	case "api":
		adapters := e.activeAdapters()
		if len(adapters) == 0 {
			return map[string]any{"ok": false, "error": "未配置任何可用的 API 券商适配器"}
		}

		mergedDiff := sqlite.PositionDiff{Added: []string{}, Updated: []string{}, Removed: []string{}}
		var warnings []string
		var errs []string
		existingAll, _ := e.store.GetAccountPositions(ctx)
		countByBroker := map[string]int{}
		for _, p := range existingAll {
			countByBroker[strings.ToLower(p.Broker)]++
		}

		type brokerFetchOut struct {
			ad  broker.Adapter
			res broker.PortfolioResult
			err error
		}
		results := make([]brokerFetchOut, len(adapters))
		var g errgroup.Group
		g.SetLimit(4)
		for i, ad := range adapters {
			i, ad := i, ad
			g.Go(func() error {
				bRes, err := ad.FetchPortfolio(ctx)
				results[i] = brokerFetchOut{ad: ad, res: bRes, err: err}
				return nil
			})
		}
		_ = g.Wait()

		for _, item := range results {
			ad := item.ad
			brk := ad.ID()
			bRes, err := item.res, item.err
			if err != nil {
				msg := fmt.Sprintf("%s 同步失败: %v", ad.Label(), err)
				errs = append(errs, msg)
				_ = e.store.MarkBrokerCashStale(ctx, brk)
				e.store.AddSystemEvent(ctx, "error", "sync", msg, map[string]any{"broker": brk, "trigger": trigger})
				continue
			}
			// Empty-account guard per broker
			if len(bRes.Accounts) == 0 && countByBroker[brk] > 0 {
				msg := fmt.Sprintf("%s 返回 0 个匹配账户，已保护该券商现有持仓不被清空", ad.Label())
				errs = append(errs, msg)
				e.store.AddSystemEvent(ctx, "warn", "sync", msg, map[string]any{"broker": brk})
				continue
			}
			_ = e.store.UpsertAccounts(ctx, bRes.Accounts)
			_ = e.store.SaveBrokerCashBalances(ctx, brk, bRes.Cash, brk+"-api")
			_ = e.store.UpsertMarginSnapshots(ctx, brk, bRes.Margins)
			warnings = append(warnings, bRes.Warnings...)

			bDiff, err := e.store.ReplaceBrokerPositions(ctx, brk, bRes.Positions)
			if err != nil {
				errs = append(errs, fmt.Sprintf("%s 持仓入库失败: %v", ad.Label(), err))
				continue
			}
			mergedDiff.Added = append(mergedDiff.Added, bDiff.Added...)
			mergedDiff.Updated = append(mergedDiff.Updated, bDiff.Updated...)
			mergedDiff.Removed = append(mergedDiff.Removed, bDiff.Removed...)
			if bDiff.Changed {
				mergedDiff.Changed = true
			}
		}
		e.InvalidatePositions(mergedDiff.Changed)

		if mergedDiff.Changed {
			e.markWatchDirty()
			e.store.AddSystemEvent(ctx, "info", "sync",
				fmt.Sprintf("多券商持仓变更（+%d / ~%d / -%d）", len(mergedDiff.Added), len(mergedDiff.Updated), len(mergedDiff.Removed)),
				map[string]any{"added": mergedDiff.Added, "updated": mergedDiff.Updated, "removed": mergedDiff.Removed, "trigger": trigger})
		}

		if len(errs) == len(adapters) {
			errMsg := strings.Join(errs, "；")
			e.setLastError(errMsg)
			return map[string]any{"ok": false, "error": errMsg, "errors": errs}
		}
		if len(errs) > 0 {
			e.setLastError(strings.Join(errs, "；"))
		} else {
			e.setLastError("")
		}

		res := map[string]any{
			"ok":       true,
			"at":       nowISO,
			"count":    e.store.GetPositionCount(ctx),
			"trigger":  trigger,
			"changed":  mergedDiff.Changed,
			"diff":     mergedDiff,
			"warnings": warnings,
			"errors":   errs,
			"ms":       time.Since(started).Milliseconds(),
		}
		e.setLastPosSync(res)
		e.broadcastSync(res)
		return res

	default: // csv
		existing, _ := e.store.GetAccountPositions(ctx)
		res := map[string]any{
			"ok":      true,
			"at":      nowISO,
			"count":   len(existing),
			"trigger": trigger,
			"changed": false,
			"ms":      time.Since(started).Milliseconds(),
		}
		e.setLastPosSync(res)
		return res
	}
}

func (e *Engine) activeAdapters() []broker.Adapter {
	if e.registry != nil {
		return e.registry.Enabled()
	}
	if e.schwabCli != nil && e.schwabCli.Enabled() {
		return []broker.Adapter{e.schwabCli}
	}
	return nil
}

// ImportCSV parses and imports Schwab CSV text (ONLY allowed when schwab.mode=csv; scopes overwrite to schwab).
func (e *Engine) ImportCSV(ctx context.Context, text, filename string) (map[string]any, error) {
	e.posSyncMu.Lock()
	defer e.posSyncMu.Unlock()

	cfg := e.cfgMgr.Current()
	if e.cfgMgr.IsMock() || cfg.Schwab.Mode != "csv" {
		return nil, fmt.Errorf("仅当 schwab.mode=csv 且非 mock 模式时允许导入 CSV")
	}
	parsed, err := schwab.ParsePositionsCSV(text, cfg.Schwab)
	if err != nil {
		return nil, err
	}
	if len(parsed.Positions) == 0 && e.store.GetPositionCount(ctx) > 0 && !parsed.SawCash {
		return nil, fmt.Errorf("CSV 未包含任何有效持仓，已拒绝覆盖现有快照")
	}

	var diff sqlite.PositionDiff
	if len(parsed.Positions) > 0 {
		diff, err = e.store.ReplaceBrokerPositions(ctx, "schwab", parsed.Positions)
		if err != nil {
			return nil, err
		}
	}
	if parsed.SawCash {
		if err := e.store.SaveBrokerCashBalances(ctx, "schwab", parsed.Cash, "schwab-csv"); err != nil {
			return nil, err
		}
	} else {
		_ = e.store.MarkBrokerCashStale(ctx, "schwab")
	}

	if diff.Changed {
		e.markWatchDirty()
	}
	e.store.AddSystemEvent(ctx, "info", "sync",
		fmt.Sprintf("已导入 CSV（%s）：%d 条分账户持仓，现金行=%v", filename, len(parsed.Positions), parsed.SawCash),
		map[string]any{"file": filename, "warnings": parsed.Warnings})

	qRes := e.RefreshQuotes(ctx)
	e.InvalidateCache()
	wRes := e.SyncWatchlist(ctx, true)
	nowISO := time.Now().UTC().Format(time.RFC3339)
	posSync := map[string]any{
		"ok":      true,
		"at":      nowISO,
		"count":   e.store.GetPositionCount(ctx),
		"trigger": "csv-import",
		"changed": diff.Changed,
	}
	e.setLastPosSync(posSync)
	e.broadcastSync(posSync)

	return map[string]any{
		"imported":  len(parsed.Positions),
		"saw_cash":  parsed.SawCash,
		"warnings":  parsed.Warnings,
		"positions": diff,
		"quotes":    qRes,
		"watchlist": wRes,
	}, nil
}

// ImportMappedCSV imports arbitrary US broker CSV positions using an explicit column mapping
// into an isolated broker namespace (never overwriting live Schwab API or IBKR positions).
func (e *Engine) ImportMappedCSV(
	ctx context.Context,
	text string,
	filename string,
	brokerLabel string,
	accountLabel string,
	mapping map[string]int,
) (map[string]any, error) {
	e.posSyncMu.Lock()
	defer e.posSyncMu.Unlock()

	if e.cfgMgr.IsMock() {
		return nil, fmt.Errorf("模拟沙盒模式不支持写入外部 CSV 持仓")
	}
	bLabel := strings.TrimSpace(brokerLabel)
	aLabel := strings.TrimSpace(accountLabel)
	if aLabel == "" {
		aLabel = bLabel
	}
	if aLabel == "" {
		aLabel = "外部美股 CSV"
	}

	// Build a clean isolated broker key ("csv_<slug>") so Schwab API & IBKR API data stay untouched.
	var slug strings.Builder
	for _, r := range strings.ToLower(bLabel) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			slug.WriteRune(r)
		}
	}
	brokerKey := "csv_manual"
	if slug.Len() > 0 {
		s := slug.String()
		if len(s) > 16 {
			s = s[:16]
		}
		if s != "schwab" && s != "ibkr" {
			brokerKey = "csv_" + s
		}
	}

	parsed, err := schwab.ParseMappedPositionsCSV(text, mapping, brokerKey, aLabel)
	if err != nil {
		return nil, err
	}

	// Ensure corresponding account rows exist so PortfolioSummary groups cleanly.
	acctSeen := map[string]domain.Account{}
	for _, p := range parsed.Positions {
		if _, ok := acctSeen[p.AccountID]; !ok {
			acctSeen[p.AccountID] = domain.Account{
				ID:                  p.AccountID,
				Broker:              brokerKey,
				AccountNumberMasked: p.AccountLabel,
				DisplayName:         aLabel,
				Currency:            "USD",
				IsActive:            true,
			}
		}
	}
	for _, c := range parsed.Cash {
		if _, ok := acctSeen[c.AccountID]; !ok {
			acctSeen[c.AccountID] = domain.Account{
				ID:                  c.AccountID,
				Broker:              brokerKey,
				AccountNumberMasked: c.AccountLabel,
				DisplayName:         aLabel,
				Currency:            "USD",
				IsActive:            true,
			}
		}
	}
	if len(acctSeen) > 0 {
		accts := make([]domain.Account, 0, len(acctSeen))
		for _, a := range acctSeen {
			accts = append(accts, a)
		}
		_ = e.store.UpsertAccounts(ctx, accts)
	}

	var diff sqlite.PositionDiff
	if len(parsed.Positions) > 0 {
		diff, err = e.store.ReplaceBrokerPositions(ctx, brokerKey, parsed.Positions)
		if err != nil {
			return nil, err
		}
	}
	if parsed.SawCash {
		if err := e.store.SaveBrokerCashBalances(ctx, brokerKey, parsed.Cash, brokerKey); err != nil {
			return nil, err
		}
	}
	if diff.Changed {
		e.markWatchDirty()
	}
	e.store.AddSystemEvent(ctx, "info", "sync",
		fmt.Sprintf("已导入通用券商 CSV（%s / %s）：%d 条持仓，现金行=%v", aLabel, filename, len(parsed.Positions), parsed.SawCash),
		map[string]any{"file": filename, "broker": brokerKey, "warnings": parsed.Warnings})

	qRes := e.RefreshQuotes(ctx)
	e.InvalidateCache()
	nowISO := time.Now().UTC().Format(time.RFC3339)
	posSync := map[string]any{
		"ok":      true,
		"at":      nowISO,
		"count":   e.store.GetPositionCount(ctx),
		"trigger": "csv-mapped-import",
		"changed": diff.Changed,
	}
	e.setLastPosSync(posSync)
	e.broadcastSync(posSync)

	return map[string]any{
		"imported":      len(parsed.Positions),
		"broker":        brokerKey,
		"account_label": aLabel,
		"saw_cash":      parsed.SawCash,
		"warnings":      parsed.Warnings,
		"positions":     diff,
		"quotes":        qRes,
	}, nil
}

// RefreshQuotes updates live quotes for all held symbols (plus SPY/QQQ) and records coverage-guarded equity snapshots.
func (e *Engine) RefreshQuotes(ctx context.Context) quotes.RefreshResult {
	pos, _ := e.store.GetAccountPositions(ctx)
	syms := make([]string, 0, len(pos))
	for _, p := range pos {
		syms = append(syms, p.Symbol)
	}
	res := e.quoteSvc.Refresh(ctx, syms, false)
	e.InvalidateQuotes()
	e.recordCoverageGuardedSnapshot(ctx)
	return res
}

func (e *Engine) recordCoverageGuardedSnapshot(ctx context.Context) {
	pf, err := e.PortfolioSummaryLite(ctx)
	if err != nil || pf.TotalAssets <= 0 {
		return
	}
	minCov := e.cfgMgr.Snapshot().Sync.MinSnapshotCoverage
	if pf.Count > 0 && pf.CoverageRatio < minCov {
		e.mu.Lock()
		shouldWarn := e.lastLowCovWarnAt.IsZero() || time.Since(e.lastLowCovWarnAt) >= 15*time.Minute
		if shouldWarn {
			e.lastLowCovWarnAt = time.Now()
		}
		e.mu.Unlock()
		if shouldWarn {
			e.store.AddSystemEvent(ctx, "warn", "quote",
				fmt.Sprintf("报价覆盖率仅 %.0f%%（低于 %.0f%% 门槛），已跳过本次净值快照写入以防假回撤污染",
					pf.CoverageRatio*100, minCov*100),
				map[string]any{"priced": pf.PricedCount, "total": pf.Count})
		}
		return
	}

	tzName := e.cfgMgr.Snapshot().App.DisplayTimezone
	loc := domain.LoadTimezoneCached(tzName)
	now := time.Now()
	dayStr := now.In(loc).Format("2006-01-02")
	netCashFlow := e.todayNetExternalCashFlow(ctx, dayStr, loc)
	pl := 0.0
	if pf.UnrealizedPL != nil {
		pl = *pf.UnrealizedPL
	}
	_ = e.store.RecordEquitySnapshotWithDailyCashFlow(ctx, domain.EquitySnapshot{
		Day:           dayStr,
		Timestamp:     now.UTC().Unix(),
		MarketValue:   pf.MarketValue,
		CostBasis:     pf.CostBasis,
		UnrealizedPL:  pl,
		DayChange:     pf.DayChange,
		Cash:          pf.Cash,
		Total:         pf.TotalAssets,
		PricedCount:   pf.PricedCount,
		TotalCount:    pf.Count,
		CoverageRatio: pf.CoverageRatio,
	}, netCashFlow)
}

func (e *Engine) todayNetExternalCashFlow(ctx context.Context, dayStr string, loc *time.Location) float64 {
	if e.store == nil || dayStr == "" {
		return 0
	}
	e.cacheMu.RLock()
	lVer := e.ledgerVersion
	if e.cashFlowDay == dayStr && e.cashFlowVer == lVer {
		v := e.cashFlowVal
		e.cacheMu.RUnlock()
		return v
	}
	e.cacheMu.RUnlock()

	total, err := e.store.SumExternalCashFlowForDay(ctx, dayStr, loc)
	if err != nil {
		return 0
	}
	e.cacheMu.Lock()
	if e.ledgerVersion == lVer {
		e.cashFlowDay = dayStr
		e.cashFlowVer = lVer
		e.cashFlowVal = total
	}
	e.cacheMu.Unlock()
	return total
}

func (e *Engine) SyncWatchlist(ctx context.Context, force bool) map[string]any {
	e.watchSyncMu.Lock()
	defer e.watchSyncMu.Unlock()

	now := time.Now()
	nowISO := now.UTC().Format(time.RFC3339)
	cfg := e.cfgMgr.Current()

	if e.cfgMgr.IsMock() || !cfg.Moomoo.Enabled || e.moomooCli == nil || !e.moomooCli.Enabled() {
		return map[string]any{"ok": true, "skipped": true, "reason": "moomoo_disabled", "at": nowISO}
	}

	e.mu.RLock()
	retryAfter := e.watchRetryAfter
	dirtyAt := e.watchDirtyAt
	lastRecon := e.lastWatchReconAt
	e.mu.RUnlock()

	if !force {
		if now.Before(retryAfter) {
			return map[string]any{"ok": true, "skipped": true, "reason": "cooldown", "at": nowISO}
		}
		dueDebounce := !dirtyAt.IsZero() && now.Sub(dirtyAt) >= time.Duration(cfg.Sync.DebounceSeconds)*time.Second
		dueRecon := lastRecon.IsZero() || now.Sub(lastRecon) >= time.Duration(cfg.Sync.ReconcileSeconds)*time.Second
		if !dueDebounce && !dueRecon {
			return map[string]any{"ok": true, "skipped": true, "reason": "not_due", "at": nowISO}
		}
	}

	group := cfg.Moomoo.Group
	groups, err := e.moomooCli.ListGroups(ctx)
	if err != nil {
		e.tripWatchCooldown(err)
		return map[string]any{"ok": false, "error": err.Error(), "at": nowISO}
	}
	e.mu.Lock()
	e.moomooGroups = groups
	e.mu.Unlock()

	groupExists := false
	for _, g := range groups {
		if g == group {
			groupExists = true
			break
		}
	}
	if !groupExists {
		msg := fmt.Sprintf("moomoo 自选分组「%s」不存在，请先在 moomoo App 中手动创建", group)
		res := map[string]any{"ok": false, "error": msg, "groups": groups, "at": nowISO}
		e.setLastWatchSync(res)
		return res
	}

	actualCodes, err := e.moomooCli.GetGroupMembers(ctx, group)
	if err != nil {
		e.tripWatchCooldown(err)
		return map[string]any{"ok": false, "error": err.Error(), "at": nowISO}
	}

	pos, _ := e.store.GetAccountPositions(ctx)
	desiredCodeToSym := map[string]string{}
	for _, p := range pos {
		code := moomoo.ToMoomoo(p.Symbol, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
		desiredCodeToSym[code] = p.Symbol
	}
	actualSet := map[string]bool{}
	for _, c := range actualCodes {
		actualSet[c] = true
	}

	tracked, _ := e.store.ListWatchlistItems(ctx, "moomoo", group)

	var toAdd, toKeep, toRemove []string
	for code := range desiredCodeToSym {
		if actualSet[code] {
			toKeep = append(toKeep, code)
		} else {
			toAdd = append(toAdd, code)
		}
	}

	if cfg.Moomoo.ManageMode == "mirror" {
		for code := range actualSet {
			if _, want := desiredCodeToSym[code]; want {
				continue
			}
			sym := moomoo.ToSchwab(code, cfg.Moomoo.SymbolOverrides)
			if cfg.Moomoo.PruneScope == "all" || tracked[sym].AddedBySystem {
				toRemove = append(toRemove, code)
			}
		}
	}
	sort.Strings(toAdd)
	sort.Strings(toRemove)

	if cfg.Sync.DryRun {
		e.clearWatchDirty(now)
		res := map[string]any{
			"ok": true, "dry_run": true, "group": group,
			"would_add": toAdd, "would_remove": toRemove, "at": nowISO,
		}
		e.setLastWatchSync(res)
		e.store.AddSystemEvent(ctx, "info", "watchlist",
			fmt.Sprintf("自选演练（%s）：计划新增 %d / 移出 %d", group, len(toAdd), len(toRemove)), res)
		return res
	}

	batchUpdates := make([]sqlite.WatchlistActionUpdate, 0, len(toAdd)+len(toRemove)+len(toKeep))
	for _, code := range toKeep {
		sym := desiredCodeToSym[code]
		if prev, ok := tracked[sym]; !ok || !prev.Present || prev.LastError != "" {
			batchUpdates = append(batchUpdates, sqlite.WatchlistActionUpdate{
				Symbol: sym, Action: "keep", Present: true,
			})
		}
	}

	addedOK, removedOK, failedCount := 0, 0, 0
	if len(toAdd) > 0 {
		failed, fatal := e.moomooCli.ModifyWatchlist(ctx, "ADD", group, toAdd)
		failMap := map[string]bool{}
		for _, f := range failed {
			failMap[f] = true
		}
		for _, code := range toAdd {
			sym := desiredCodeToSym[code]
			if failMap[code] {
				failedCount++
				batchUpdates = append(batchUpdates, sqlite.WatchlistActionUpdate{
					Symbol: sym, Action: "add", Present: false, LastErr: "ADD failed",
				})
			} else {
				addedOK++
				batchUpdates = append(batchUpdates, sqlite.WatchlistActionUpdate{
					Symbol: sym, Action: "add", Present: true,
				})
			}
		}
		if fatal != nil {
			_ = e.store.RecordWatchlistActionsBatch(ctx, "moomoo", group, batchUpdates)
			e.tripWatchCooldown(fatal)
			res := map[string]any{"ok": false, "error": fatal.Error(), "added": addedOK, "failed": failedCount, "at": nowISO}
			e.setLastWatchSync(res)
			return res
		}
	}

	if len(toRemove) > 0 {
		failed, fatal := e.moomooCli.ModifyWatchlist(ctx, "MOVE_OUT", group, toRemove)
		failMap := map[string]bool{}
		for _, f := range failed {
			failMap[f] = true
		}
		for _, code := range toRemove {
			sym := moomoo.ToSchwab(code, cfg.Moomoo.SymbolOverrides)
			if failMap[code] {
				failedCount++
				batchUpdates = append(batchUpdates, sqlite.WatchlistActionUpdate{
					Symbol: sym, Action: "remove", Present: true, LastErr: "MOVE_OUT failed",
				})
			} else {
				removedOK++
				batchUpdates = append(batchUpdates, sqlite.WatchlistActionUpdate{
					Symbol: sym, Action: "remove", Present: false,
				})
			}
		}
		if fatal != nil {
			_ = e.store.RecordWatchlistActionsBatch(ctx, "moomoo", group, batchUpdates)
			e.tripWatchCooldown(fatal)
			res := map[string]any{"ok": false, "error": fatal.Error(), "added": addedOK, "removed": removedOK, "failed": failedCount, "at": nowISO}
			e.setLastWatchSync(res)
			return res
		}
	}
	if len(batchUpdates) > 0 {
		_ = e.store.RecordWatchlistActionsBatch(ctx, "moomoo", group, batchUpdates)
	}

	e.clearWatchDirty(now)
	res := map[string]any{
		"ok": true, "group": group, "added": addedOK, "removed": removedOK, "failed": failedCount, "at": nowISO,
	}
	e.setLastWatchSync(res)
	if addedOK > 0 || removedOK > 0 || failedCount > 0 {
		e.store.AddSystemEvent(ctx, "info", "watchlist",
			fmt.Sprintf("自选同步（%s）：新增 %d / 移出 %d / 失败 %d", group, addedOK, removedOK, failedCount), res)
	}
	return res
}

// CheckFills polls all enabled brokers for recent FILLED orders and refreshes positions + ledger on new fills.
// Coalesces concurrent calls (e.g. bursts of Schwab ACCT_ACTIVITY events) so broker APIs are never hammered.
func (e *Engine) CheckFills(ctx context.Context) int {
	if e.ModeName() != "api" {
		return 0
	}
	e.fillsMu.Lock()
	if e.fillsRunning {
		e.fillsDirty = true
		e.fillsMu.Unlock()
		return 0
	}
	e.fillsRunning = true
	e.fillsDirty = false
	e.fillsMu.Unlock()

	totalNewFills := 0
	for {
		totalNewFills += e.checkFillsOnce(ctx)
		e.fillsMu.Lock()
		if !e.fillsDirty || ctx.Err() != nil {
			e.fillsRunning = false
			e.fillsDirty = false
			e.fillsMu.Unlock()
			break
		}
		e.fillsDirty = false
		e.fillsMu.Unlock()
	}
	return totalNewFills
}

func (e *Engine) checkFillsOnce(ctx context.Context) int {
	adapters := e.activeAdapters()
	if len(adapters) == 0 {
		return 0
	}
	accts, _ := e.store.ListAccounts(ctx)
	var batch []sqlite.SeenFillInput
	ordersByID := map[string]domain.TradeOrder{}
	for _, ad := range adapters {
		for _, a := range accts {
			if strings.ToLower(a.Broker) != ad.ID() || !a.IsActive {
				continue
			}
			orders, err := ad.ListOrders(ctx, a.ID, 2, "FILLED")
			if err != nil {
				continue
			}
			for _, o := range orders {
				if o.OrderID == "" {
					continue
				}
				batch = append(batch, sqlite.SeenFillInput{
					OrderID:   o.OrderID,
					Status:    o.Status,
					FilledQty: fmt.Sprintf("%.4f", o.FilledQuantity),
				})
				ordersByID[o.OrderID] = o
			}
		}
	}
	if len(batch) == 0 {
		return 0
	}
	changedIDs, err := e.store.RecordSeenFillsBatch(ctx, batch)
	if err != nil || len(changedIDs) == 0 {
		return 0
	}
	newFills := 0
	for oid := range changedIDs {
		newFills++
		if e.hub != nil {
			if o, ok := ordersByID[oid]; ok {
				e.hub.Broadcast("order_update", o)
			}
		}
	}
	if newFills > 0 {
		e.store.AddSystemEvent(ctx, "info", "sync", fmt.Sprintf("检测到 %d 笔新成交，已触发即时刷新持仓与账本", newFills), nil)
		e.RefreshPositions(ctx, "fill")
		e.RefreshQuotes(ctx)
		if e.ledgerSvc != nil {
			e.ledgerSvc.SyncTransactions(ctx, 7)
			e.InvalidateLedger()
		}
	}
	return newFills
}

func (e *Engine) MoomooGroups(ctx context.Context) []string {
	e.mu.RLock()
	cached := append([]string(nil), e.moomooGroups...)
	e.mu.RUnlock()
	if len(cached) > 0 {
		return cached
	}
	if !e.cfgMgr.IsMock() && e.moomooCli != nil && e.moomooCli.Enabled() {
		if g, err := e.moomooCli.ListGroups(ctx); err == nil {
			e.mu.Lock()
			e.moomooGroups = g
			e.mu.Unlock()
			return g
		}
	}
	return []string{e.cfgMgr.Current().Moomoo.Group}
}

// StatusPayload builds unified sync health & multi-broker runtime status.
func (e *Engine) StatusPayload(ctx context.Context, tradingStatus map[string]any) map[string]any {
	cfg := e.cfgMgr.Current()
	session := e.clock.EffectiveSession(time.Now())
	qStat := e.quoteSvc.LastRefreshStatus(ctx)

	e.mu.RLock()
	lPos := e.lastPosSync
	lWatch := e.lastWatchSync
	lErr := e.lastError
	e.mu.RUnlock()

	health := "healthy"
	healthReason := "运行正常"
	qErrs, _ := qStat["errors"].([]string)
	if lErr != "" {
		health = "error"
		healthReason = lErr
	} else if len(qErrs) > 0 {
		health = "degraded"
		healthReason = "行情源告警：" + qErrs[0]
	} else if e.ModeName() == "csv" && e.store.GetPositionCount(ctx) == 0 {
		health = "idle"
		healthReason = "尚未导入 CSV 持仓快照"
	}

	brokersStatus := map[string]any{}
	if e.registry != nil {
		for _, ad := range e.registry.All() {
			brokersStatus[ad.ID()] = ad.Status(ctx)
		}
	}

	schwabStatus := map[string]any{
		"enabled": cfg.Schwab.Enabled,
		"mode":    cfg.Schwab.Mode,
	}
	if !e.cfgMgr.IsMock() && cfg.Schwab.Mode == "api" {
		if sb, ok := brokersStatus["schwab"].(map[string]any); ok {
			if tok, ok := sb["token"]; ok {
				schwabStatus["token"] = tok
			}
		} else if e.schwabCli != nil {
			schwabStatus["token"] = e.schwabCli.TokenStatus(ctx)
		}
	}

	sseClients := 0
	if e.hub != nil {
		sseClients = e.hub.ClientCount()
	}

	return map[string]any{
		"mode":           e.ModeName(),
		"mock":           e.cfgMgr.IsMock(),
		"health":         health,
		"health_reason":  healthReason,
		"market_session": session,
		"market_label":   domain.SessionLabel(session),
		"display_tz":     cfg.App.DisplayTimezone,
		"schwab":         schwabStatus,
		"brokers":        brokersStatus,
		"sse_clients":    sseClients,
		"moomoo": map[string]any{
			"enabled":     cfg.Moomoo.Enabled && !e.cfgMgr.IsMock(),
			"channel":     cfg.Moomoo.Channel,
			"group":       cfg.Moomoo.Group,
			"manage_mode": cfg.Moomoo.ManageMode,
			"prune_scope": cfg.Moomoo.PruneScope,
			"dry_run":     cfg.Sync.DryRun,
			"present":     e.store.CountPresentWatchlist(ctx, "moomoo", cfg.Moomoo.Group),
			"last_sync":   lWatch,
		},
		"quotes":        qStat,
		"insights":      e.insightSv.Status(),
		"trading":       tradingStatus,
		"last_pos_sync": lPos,
		"last_error":    lErr,
		"updated_at":    time.Now().UTC().Format(time.RFC3339),
	}
}

func (e *Engine) broadcastSync(res map[string]any) {
	if e.hub != nil {
		e.hub.Broadcast("sync_complete", res)
	}
}

func (e *Engine) markWatchDirty() {
	e.mu.Lock()
	if e.watchDirtyAt.IsZero() {
		e.watchDirtyAt = time.Now()
	}
	e.mu.Unlock()
}

func (e *Engine) clearWatchDirty(now time.Time) {
	e.mu.Lock()
	e.watchDirtyAt = time.Time{}
	e.lastWatchReconAt = now
	e.mu.Unlock()
}

func (e *Engine) tripWatchCooldown(err error) {
	e.mu.Lock()
	e.watchRetryAfter = time.Now().Add(120 * time.Second)
	e.mu.Unlock()
	e.store.AddSystemEvent(context.Background(), "error", "watchlist", "自选同步熔断 120s: "+err.Error(), nil)
}

func (e *Engine) setLastPosSync(m map[string]any) {
	e.mu.Lock()
	e.lastPosSync = m
	e.mu.Unlock()
}

func (e *Engine) setLastWatchSync(m map[string]any) {
	e.mu.Lock()
	e.lastWatchSync = m
	e.mu.Unlock()
}

func (e *Engine) setLastError(msg string) {
	e.mu.Lock()
	e.lastError = msg
	e.mu.Unlock()
}
