package scheduler

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/ibkr"
	"folio/internal/adapters/schwab"
	"folio/internal/app/alerts"
	"folio/internal/app/insights"
	"folio/internal/app/ledger"
	"folio/internal/app/quotes"
	syncengine "folio/internal/app/sync"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

type WorkerStatus struct {
	Name      string `json:"name"`
	Running   bool   `json:"running"`
	LastRunAt string `json:"last_run_at"`
	LastError string `json:"last_error,omitempty"`
	RunCount  int64  `json:"run_count"`
}

// Scheduler runs independent background workers (each with its own dedicated wake channel)
// plus Schwab WSS Streamer when running in live API mode.
type Scheduler struct {
	cfgMgr    *config.Manager
	store     *sqlite.Store
	clock     *domain.MarketClock
	engine    *syncengine.Engine
	insightSv *insights.Service
	ledgerSvc *ledger.Service
	quoteSvc  *quotes.Service
	schwabCli *schwab.Client
	ibkrCli   *ibkr.Client
	alertSvc  *alerts.Service
	streamer  *schwab.Streamer

	mu       sync.RWMutex
	started  bool
	cancel   context.CancelFunc
	wg       sync.WaitGroup
	wakeChs  []chan struct{}
	statuses map[string]*WorkerStatus
}

func New(
	cfgMgr *config.Manager,
	store *sqlite.Store,
	clock *domain.MarketClock,
	engine *syncengine.Engine,
	insightSv *insights.Service,
	ledgerSvc *ledger.Service,
	quoteSvc *quotes.Service,
	schwabCli *schwab.Client,
	streamer *schwab.Streamer,
) *Scheduler {
	return &Scheduler{
		cfgMgr:    cfgMgr,
		store:     store,
		clock:     clock,
		engine:    engine,
		insightSv: insightSv,
		ledgerSvc: ledgerSvc,
		quoteSvc:  quoteSvc,
		schwabCli: schwabCli,
		streamer:  streamer,
		statuses:  map[string]*WorkerStatus{},
	}
}

func (s *Scheduler) AttachIBKR(cli *ibkr.Client) {
	s.ibkrCli = cli
}

func (s *Scheduler) AttachAlerts(svc *alerts.Service) {
	s.alertSvc = svc
}

func (s *Scheduler) Start(parentCtx context.Context) {
	s.mu.Lock()
	if s.started {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(parentCtx)
	s.cancel = cancel
	s.started = true
	s.mu.Unlock()

	if s.streamer != nil && !s.cfgMgr.IsMock() {
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			defer func() {
				if rec := recover(); rec != nil {
					slog.Error("streamer worker panic recovered", "panic", rec, "stack", string(debug.Stack()))
				}
			}()
			s.streamer.Run(ctx)
		}()
	}

	// Spawn broker session keepalive jobs immediately so slow startup warmup never stalls token refresh.
	s.spawn(ctx, "oauth_keepalive", 3*time.Hour, 45*time.Second, s.runKeepalive, func() time.Duration {
		return 3 * time.Hour
	})

	s.spawn(ctx, "ibkr_tickle", 12*time.Second, 45*time.Second, s.runIBKRTickle, func() time.Duration {
		if s.ibkrCli != nil && s.ibkrCli.IsMCPMode() {
			sec := s.cfgMgr.Snapshot().IBKR.KeepaliveSeconds
			if sec < 45 {
				sec = 180
			}
			return time.Duration(sec) * time.Second
		}
		return 55 * time.Second
	})

	// Coordinated sequential warmup tracked by s.wg so Stop() never races with spawn()!
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("scheduler warmup panic recovered", "panic", rec, "stack", string(debug.Stack()))
			}
		}()
		slog.Info("scheduler warmup started", "mode", s.engine.ModeName())
		warmCtx, warmCancel := context.WithTimeout(ctx, 60*time.Second)
		s.engine.FullSync(warmCtx, "startup")
		warmCancel()
		if ctx.Err() != nil {
			return
		}
		slog.Info("scheduler warmup complete")

		s.spawn(ctx, "positions", 45*time.Second, 60*time.Second, s.runPositions, func() time.Duration {
			c := s.cfgMgr.Snapshot().Schwab
			if s.clock.IsActiveHours(time.Now()) {
				return time.Duration(c.PollSecondsMarket) * time.Second
			}
			return time.Duration(c.PollSecondsOffhours) * time.Second
		})

		s.spawn(ctx, "orders_fills", 15*time.Second, 45*time.Second, s.runFills, func() time.Duration {
			c := s.cfgMgr.Snapshot().Schwab
			if s.clock.IsActiveHours(time.Now()) {
				return time.Duration(c.OrdersPollSeconds) * time.Second
			}
			return 60 * time.Second
		})

		s.spawn(ctx, "transactions", 5*time.Minute, 2*time.Minute, s.runTransactions, func() time.Duration {
			if s.clock.IsActiveHours(time.Now()) {
				return 15 * time.Minute
			}
			return 2 * time.Hour
		})

		s.spawn(ctx, "watchlist", 45*time.Second, 45*time.Second, s.runWatchlist, func() time.Duration {
			return 15 * time.Second
		})

		s.spawn(ctx, "quotes", 20*time.Second, 45*time.Second, s.runQuotes, func() time.Duration {
			c := s.cfgMgr.Snapshot()
			sess := s.clock.EffectiveSession(time.Now())
			if sess == "pre" || sess == "regular" || sess == "post" || sess == "overnight" {
				return time.Duration(c.Moomoo.QuoteSeconds) * time.Second
			}
			return 300 * time.Second
		})

		s.spawn(ctx, "benchmarks", 60*time.Second, 45*time.Second, s.runBenchmarks, func() time.Duration {
			if s.clock.IsActiveHours(time.Now()) {
				return 60 * time.Second
			}
			return 15 * time.Minute
		})

		s.spawn(ctx, "fundamentals", 45*time.Second, 5*time.Minute, s.runFundamentals, func() time.Duration {
			return 30 * time.Minute
		})

		s.spawn(ctx, "insights", 60*time.Second, 2*time.Minute, s.runInsights, func() time.Duration {
			if s.clock.IsActiveHours(time.Now()) {
				return 3 * time.Minute
			}
			return 25 * time.Minute
		})

		s.spawn(ctx, "trading_calendar", 25*time.Second, 60*time.Second, s.runTradingDays, func() time.Duration {
			return 6 * time.Hour
		})

		s.spawn(ctx, "alerts_eval", 20*time.Second, 45*time.Second, s.runAlertsEval, func() time.Duration {
			if s.clock.IsActiveHours(time.Now()) {
				return 30 * time.Second
			}
			return 3 * time.Minute
		})

		s.spawn(ctx, "db_housekeeping", 5*time.Minute, 2*time.Minute, s.runHousekeeping, func() time.Duration {
			return 6 * time.Hour
		})

		s.spawn(ctx, "kline_warmup", 8*time.Second, 2*time.Minute, s.runKlineWarmup, func() time.Duration {
			if s.clock.IsActiveHours(time.Now()) {
				return 4 * time.Minute
			}
			return 20 * time.Minute
		})
	}()
}

func (s *Scheduler) Stop() {
	s.mu.Lock()
	cancel := s.cancel
	s.started = false
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	s.wg.Wait()
}

func (s *Scheduler) WakeAll() {
	s.mu.RLock()
	chs := append([]chan struct{}(nil), s.wakeChs...)
	s.mu.RUnlock()
	for _, ch := range chs {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

func (s *Scheduler) Status() map[string]any {
	s.mu.RLock()
	defer s.mu.RUnlock()
	workers := make(map[string]WorkerStatus, len(s.statuses))
	for k, v := range s.statuses {
		workers[k] = *v
	}
	var streamStat any
	if s.streamer != nil {
		streamStat = s.streamer.Status()
	}
	return map[string]any{
		"running":  s.started,
		"workers":  workers,
		"streamer": streamStat,
	}
}

func (s *Scheduler) spawn(ctx context.Context, name string, initialDelay, runTimeout time.Duration, fn func(context.Context) error, nextInterval func() time.Duration) {
	if ctx.Err() != nil {
		return
	}
	wake := make(chan struct{}, 1)
	s.mu.Lock()
	if !s.started {
		s.mu.Unlock()
		return
	}
	s.wakeChs = append(s.wakeChs, wake)
	s.statuses[name] = &WorkerStatus{Name: name, Running: true}
	s.wg.Add(1)
	s.mu.Unlock()

	go func() {
		defer s.wg.Done()
		defer func() {
			s.mu.Lock()
			if st, ok := s.statuses[name]; ok {
				st.Running = false
			}
			s.mu.Unlock()
		}()

		timer := time.NewTimer(initialDelay)
		defer timer.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-wake:
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
			case <-timer.C:
			}

			if ctx.Err() != nil {
				return
			}
			err := func() (runErr error) {
				defer func() {
					if rec := recover(); rec != nil {
						slog.Error("scheduler worker panic recovered", "worker", name, "panic", rec, "stack", string(debug.Stack()))
						runErr = fmt.Errorf("panic recovered: %v", rec)
					}
				}()
				runCtx := ctx
				var cancel context.CancelFunc
				if runTimeout > 0 {
					runCtx, cancel = context.WithTimeout(ctx, runTimeout)
					defer cancel()
				}
				return fn(runCtx)
			}()
			s.mu.Lock()
			st := s.statuses[name]
			st.RunCount++
			st.LastRunAt = time.Now().UTC().Format(time.RFC3339)
			if err != nil {
				st.LastError = err.Error()
			} else {
				st.LastError = ""
			}
			s.mu.Unlock()

			iv := nextInterval()
			if iv < 5*time.Second {
				iv = 5 * time.Second
			}
			timer.Reset(iv)
		}
	}()
}

func (s *Scheduler) runPositions(ctx context.Context) error {
	res := s.engine.RefreshPositions(ctx, "schedule")
	if ok, exists := res["ok"].(bool); exists && !ok {
		if msg, _ := res["error"].(string); msg != "" {
			return fmt.Errorf("%s", msg)
		}
	}
	return nil
}

func (s *Scheduler) runFills(ctx context.Context) error {
	s.engine.CheckFills(ctx)
	return nil
}

func (s *Scheduler) runTransactions(ctx context.Context) error {
	if s.ledgerSvc != nil {
		res := s.ledgerSvc.SyncTransactions(ctx, 90)
		if s.engine != nil {
			s.engine.InvalidateLedger()
		}
		if errs, ok := res["errors"].([]string); ok && len(errs) > 0 {
			return fmt.Errorf("%s", errs[0])
		}
	}
	return nil
}

func (s *Scheduler) runWatchlist(ctx context.Context) error {
	res := s.engine.SyncWatchlist(ctx, false)
	if ok, exists := res["ok"].(bool); exists && !ok {
		if msg, _ := res["error"].(string); msg != "" {
			return fmt.Errorf("%s", msg)
		}
	}
	return nil
}

func (s *Scheduler) runQuotes(ctx context.Context) error {
	res := s.engine.RefreshQuotes(ctx)
	if len(res.Errors) > 0 {
		return fmt.Errorf("%s", res.Errors[0])
	}
	return nil
}

func (s *Scheduler) runBenchmarks(ctx context.Context) error {
	if s.quoteSvc != nil {
		s.quoteSvc.RefreshBenchmarks(ctx)
	}
	return nil
}

func (s *Scheduler) runFundamentals(ctx context.Context) error {
	pos, err := s.store.GetAccountPositions(ctx)
	if err != nil {
		return err
	}
	res := s.insightSv.RefreshFundamentals(ctx, pos, false)
	if count, ok := res["count"].(int); ok && count > 0 && s.engine != nil {
		s.engine.InvalidateFundamentals()
	}
	return nil
}

func (s *Scheduler) runInsights(ctx context.Context) error {
	pf, err := s.engine.PortfolioSummaryLite(ctx)
	if err != nil || pf.Count == 0 {
		return err
	}
	s.insightSv.Movers(ctx, pf, false, false)
	syms := make([]string, 0, len(pf.Positions))
	for _, p := range pf.Positions {
		syms = append(syms, p.Symbol)
	}
	s.insightSv.Calendar(ctx, syms, 14, false, false)
	var watchSyms []string
	cfg := s.cfgMgr.Snapshot()
	if items, wErr := s.store.ListWatchlistItems(ctx, "moomoo", cfg.Moomoo.Group); wErr == nil {
		for sym, it := range items {
			if it.Present {
				watchSyms = append(watchSyms, sym)
			}
		}
	}
	s.insightSv.RadarFeed(ctx, pf, watchSyms, false, false)
	return nil
}

func (s *Scheduler) runTradingDays(ctx context.Context) error {
	s.insightSv.RefreshTradingDays(ctx, false)
	return nil
}

func (s *Scheduler) runKeepalive(ctx context.Context) error {
	if s.engine.ModeName() != "api" || s.schwabCli == nil || !s.schwabCli.Enabled() {
		return nil
	}
	if _, err := s.schwabCli.Keepalive(ctx); err != nil {
		s.store.AddSystemEvent(ctx, "warn", "auth", "Schwab OAuth 保活续期失败: "+err.Error(), nil)
		return err
	}
	return nil
}

func (s *Scheduler) runIBKRTickle(ctx context.Context) error {
	if s.cfgMgr.IsMock() || s.ibkrCli == nil || !s.ibkrCli.Enabled() {
		return nil
	}
	return s.ibkrCli.Tickle(ctx)
}

func (s *Scheduler) runAlertsEval(ctx context.Context) error {
	if s.alertSvc == nil {
		return nil
	}
	var ruleSyms []string
	if s.store != nil {
		rules, rErr := s.store.ListAlertRules(ctx)
		if rErr == nil {
			enabledCount := 0
			for _, r := range rules {
				if !r.Enabled {
					continue
				}
				enabledCount++
				if sym := strings.ToUpper(strings.TrimSpace(r.Symbol)); sym != "" {
					ruleSyms = append(ruleSyms, sym)
				}
			}
			if enabledCount == 0 {
				return nil
			}
		}
	}
	pf, err := s.engine.PortfolioSummaryLite(ctx)
	if err != nil {
		return err
	}
	syms := make([]string, 0, len(pf.Positions)+len(ruleSyms))
	for _, p := range pf.Positions {
		if p.Symbol != "" {
			syms = append(syms, p.Symbol)
		}
	}
	syms = append(syms, ruleSyms...)
	qMap, _ := s.store.GetQuotesBySymbols(ctx, syms, false)
	margins, _ := s.store.ListMarginSnapshots(ctx)
	_, err = s.alertSvc.Evaluate(ctx, pf, qMap, margins)
	return err
}

func (s *Scheduler) runKlineWarmup(ctx context.Context) error {
	if s.quoteSvc == nil || s.engine == nil || s.cfgMgr.IsMock() {
		return nil
	}
	pf, err := s.engine.PortfolioSummaryLite(ctx)
	if err != nil || len(pf.Positions) == 0 {
		return err
	}
	syms := make([]string, 0, len(pf.Positions))
	for _, p := range pf.Positions {
		if p.Symbol != "" {
			syms = append(syms, p.Symbol)
		}
	}
	s.quoteSvc.WarmHeldKlines(ctx, syms)
	return nil
}

func (s *Scheduler) runHousekeeping(ctx context.Context) error {
	if s.store == nil {
		return nil
	}
	st, err := s.store.PurgeExpiredCaches(ctx)
	if err != nil {
		return err
	}
	_ = s.store.CheckpointWAL(ctx)

	var purgedLogos int64
	if s.cfgMgr != nil {
		logoDir := filepath.Join(s.cfgMgr.Current().App.DataDir, "logos")
		cutoff := time.Now().Add(-30 * 24 * time.Hour)
		if entries, rErr := os.ReadDir(logoDir); rErr == nil {
			for _, ent := range entries {
				if ent.IsDir() {
					continue
				}
				if info, iErr := ent.Info(); iErr == nil && info.ModTime().Before(cutoff) {
					if os.Remove(filepath.Join(logoDir, ent.Name())) == nil {
						purgedLogos++
					}
				}
			}
		}
	}

	if st.ExpiredResearch+st.ExpiredInsights+st.ExpiredSessions+st.OldAuditEvents+st.StaleQuotes+purgedLogos > 0 {
		slog.Info("sqlite housekeeping complete",
			"research", st.ExpiredResearch,
			"insights", st.ExpiredInsights,
			"sessions", st.ExpiredSessions,
			"audits", st.OldAuditEvents,
			"stale_quotes", st.StaleQuotes,
			"purged_logos", purgedLogos,
		)
	}
	return nil
}
