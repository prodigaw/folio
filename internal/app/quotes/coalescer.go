package quotes

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"

	"folio/internal/app/metrics"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

// Coalescer buffers high-frequency WSS quote ticks in memory and flushes them
// in batched SQLite transactions every flushInterval, preventing write-lock storms.
type Coalescer struct {
	store    *sqlite.Store
	metrics  *metrics.Collector
	onFlush  func()
	interval time.Duration

	mu      sync.Mutex
	pending map[string]domain.Quote
	stopCh  chan struct{}
	doneCh  chan struct{}
	started bool
}

func NewCoalescer(store *sqlite.Store, m *metrics.Collector, interval time.Duration, onFlush func()) *Coalescer {
	if interval < 500*time.Millisecond {
		interval = 3 * time.Second
	}
	return &Coalescer{
		store:    store,
		metrics:  m,
		onFlush:  onFlush,
		interval: interval,
		pending:  map[string]domain.Quote{},
		stopCh:   make(chan struct{}),
		doneCh:   make(chan struct{}),
	}
}

func (c *Coalescer) Start() {
	c.mu.Lock()
	if c.started {
		c.mu.Unlock()
		return
	}
	c.started = true
	c.mu.Unlock()

	go func() {
		defer close(c.doneCh)
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("quote coalescer panic recovered", "panic", rec)
			}
		}()
		ticker := time.NewTicker(c.interval)
		defer ticker.Stop()
		for {
			select {
			case <-c.stopCh:
				c.Flush(context.Background())
				return
			case <-ticker.C:
				c.Flush(context.Background())
			}
		}
	}()
}

func (c *Coalescer) Enqueue(q domain.Quote) {
	sym := strings.ToUpper(strings.TrimSpace(q.Symbol))
	if sym == "" {
		return
	}
	q.Symbol = sym
	c.metrics.RecordWSSTick()
	c.mu.Lock()
	c.pending[sym] = q
	c.mu.Unlock()
}

func (c *Coalescer) Flush(ctx context.Context) int {
	c.mu.Lock()
	if len(c.pending) == 0 {
		c.mu.Unlock()
		return 0
	}
	batch := make([]domain.Quote, 0, len(c.pending))
	for _, q := range c.pending {
		batch = append(batch, q)
	}
	c.pending = map[string]domain.Quote{}
	c.mu.Unlock()

	flushCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := c.store.UpsertQuotes(flushCtx, batch); err == nil {
		c.metrics.RecordWSSFlush()
		if c.onFlush != nil {
			c.onFlush()
		}
	} else {
		slog.Warn("quote coalescer upsert failed; requeuing", "count", len(batch), "err", err)
		c.mu.Lock()
		for _, q := range batch {
			if _, newer := c.pending[q.Symbol]; !newer {
				c.pending[q.Symbol] = q
			}
		}
		c.mu.Unlock()
	}
	return len(batch)
}

func (c *Coalescer) Stop() {
	c.mu.Lock()
	if !c.started {
		c.mu.Unlock()
		return
	}
	c.started = false
	close(c.stopCh)
	c.mu.Unlock()
	<-c.doneCh
}
