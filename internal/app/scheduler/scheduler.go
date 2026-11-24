package scheduler

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"folio/internal/adapters/schwab"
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
			s.streamer.Run(ctx)
		}()
	}

	// Coordinated sequential warmup before spawning periodic timers
	go func() {
		slog.Info("scheduler warmup started", "mode", s.engine.ModeName())
		s.engine.FullSync(ctx, "startup")
		slog.Info("scheduler warmup complete")

		s.spawn(ctx, "positions", 5*time.Second, s.runPositions, func() time.Duration {
			c := s.cfgMgr.Current().Schwab
			if s.clock.IsActiveHours(time.Now()) {
				return time.Duration(c.PollSecondsMarket) * time.Second
			}
			return time.Duration(c.PollSecondsOffhours) * time.Second
		})

		s.spawn(ctx, "orders_fills", 10*time.Second, s.runFills, func() time.Duration {
			c := s.cfgMgr.Current().Schwab
			if s.clock.IsActiveHours(time.Now()) {
				return time.Duration(c.OrdersPollSeconds) * time.Second
			}
			return 60 * time.Second
		})

		s.spawn(ctx, "transactions", 20*time.Second, s.runTransactions, func() time.Duration {
			if s.clock.IsActiveHours(time.Now()) {
				return 15 * time.Minute
			}
			return 2 * time.Hour
		})

		s.spawn(ctx, "watchlist", 12*time.Second, s.runWatchlist, func() time.Duration {
			return 15 * time.Second
		})

		s.spawn(ctx, "quotes", 8*time.Second, s.runQuotes, func() time.Duration {
			c := s.cfgMgr.Current()
			sess := s.clock.EffectiveSession(time.Now())
			if sess == "pre" || sess == "regular" || sess == "post" || sess == "overnight" {
				return time.Duration(c.Moomoo.QuoteSeconds) * time.Second
			}
			return 300 * time.Second
		})

		s.spawn(ctx, "benchmarks", 15*time.Second, s.runBenchmarks, func() time.Duration {
			if s.clock.IsActiveHours(time.Now()) {
				return 60 * time.Second
			}
			return 15 * time.Minute
		})

		s.spawn(ctx, "fundamentals", 45*time.Second, s.runFundamentals, func() time.Duration {
			return 30 * time.Minute
		})

		s.spawn(ctx, "insights", 60*time.Second, s.runInsights, func() time.Duration {
			return 3 * time.Minute
		})

		s.spawn(ctx, "trading_calendar", 25*time.Second, s.runTradingDays, func() time.Duration {
			return 6 * time.Hour
		})

		s.spawn(ctx, "oauth_keepalive", 3*time.Hour, s.runKeepalive, func() time.Duration {
			return 3 * time.Hour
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

func (s *Scheduler) spawn(ctx context.Context, name string, initialDelay time.Duration, fn func(context.Context) error, nextInterval func() time.Duration) {
	wake := make(chan struct{}, 1)
	s.mu.Lock()
	s.wakeChs = append(s.wakeChs, wake)
	s.statuses[name] = &WorkerStatus{Name: name, Running: true}
	s.mu.Unlock()

	s.wg.Add(1)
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
			err := fn(ctx)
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
	s.engine.RefreshPositions(ctx, "schedule")
	return nil
}

func (s *Scheduler) runFills(ctx context.Context) error {
	s.engine.CheckFills(ctx)
	return nil
}

func (s *Scheduler) runTransactions(ctx context.Context) error {
	if s.ledgerSvc != nil {
		s.ledgerSvc.SyncTransactions(ctx, 90)
	}
	return nil
}

func (s *Scheduler) runWatchlist(ctx context.Context) error {
	s.engine.SyncWatchlist(ctx, false)
	return nil
}

func (s *Scheduler) runQuotes(ctx context.Context) error {
	s.engine.RefreshQuotes(ctx)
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
	s.insightSv.RefreshFundamentals(ctx, pos, false)
	return nil
}

func (s *Scheduler) runInsights(ctx context.Context) error {
	pf, err := s.engine.PortfolioSummary(ctx)
	if err != nil || pf.Count == 0 {
		return err
	}
	s.insightSv.Movers(ctx, pf, false, false)
	syms := make([]string, 0, len(pf.Positions))
	for _, p := range pf.Positions {
		syms = append(syms, p.Symbol)
	}
	s.insightSv.Calendar(ctx, syms, 14, false, false)
	s.insightSv.RadarFeed(ctx, pf, syms, false, false)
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
