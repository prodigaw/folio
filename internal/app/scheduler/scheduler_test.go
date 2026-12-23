package scheduler

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

func TestSchedulerSpawnWakePanicRecoveryAndCleanStop(t *testing.T) {
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = store.Close() }()

	cfg := config.Default()
	cfgMgr := config.NewManager(cfg, true)
	sched := New(cfgMgr, store, domain.NewMarketClock(), nil, nil, nil, nil, nil, nil)

	ctx, cancel := context.WithCancel(context.Background())
	sched.mu.Lock()
	sched.cancel = cancel
	sched.started = true
	sched.mu.Unlock()

	var runs atomic.Int32
	ranSecond := make(chan struct{})

	sched.spawn(ctx, "panic_test_worker", 5*time.Millisecond, time.Second, func(context.Context) error {
		n := runs.Add(1)
		if n == 1 {
			panic("simulated worker panic")
		}
		if n == 2 {
			close(ranSecond)
		}
		return nil
	}, func() time.Duration {
		return 10 * time.Second
	})

	// Wait for first panicking run to finish recording in WorkerStatus (post-recover)
	// before triggering WakeAll so the buffered wake signal is never coalesced into run 1.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		st := sched.Status()
		if workers, ok := st["workers"].(map[string]WorkerStatus); ok {
			if w, exists := workers["panic_test_worker"]; exists && w.RunCount >= 1 {
				break
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	if runs.Load() < 1 {
		t.Fatalf("worker did not execute initial run")
	}

	sched.WakeAll()
	select {
	case <-ranSecond:
	case <-time.After(3 * time.Second):
		t.Fatalf("worker did not recover from panic and run on WakeAll")
	}

	// Verify Stop() drains cleanly without hanging.
	stopped := make(chan struct{})
	go func() {
		sched.Stop()
		close(stopped)
	}()
	select {
	case <-stopped:
	case <-time.After(2 * time.Second):
		t.Fatalf("scheduler.Stop() did not drain cleanly")
	}

	st := sched.Status()
	workers, _ := st["workers"].(map[string]WorkerStatus)
	w, ok := workers["panic_test_worker"]
	if !ok || w.Name != "panic_test_worker" || w.RunCount < 2 {
		t.Fatalf("unexpected worker statuses: %+v", st)
	}
}
