package metrics

import (
	"fmt"
	"runtime"
	"strings"
	"sync/atomic"
	"time"
)

// Collector tracks lightweight lock-free runtime, HTTP, cache, and database telemetry.
type Collector struct {
	startedAt time.Time

	httpRequestsTotal atomic.Int64
	httpErrors5xx     atomic.Int64
	httpErrors4xx     atomic.Int64
	httpLatencyNanos  atomic.Int64
	httpLatLT25ms     atomic.Int64
	httpLatLT100ms    atomic.Int64
	httpLatLT500ms    atomic.Int64
	httpLatGE500ms    atomic.Int64

	portfolioCacheHits   atomic.Int64
	portfolioCacheMisses atomic.Int64

	wssTicksReceived atomic.Int64
	wssFlushesTotal  atomic.Int64
	alertsTriggered  atomic.Int64
}

func New() *Collector {
	return &Collector{startedAt: time.Now()}
}

func (c *Collector) RecordHTTP(status int, dur time.Duration) {
	if c == nil {
		return
	}
	c.httpRequestsTotal.Add(1)
	c.httpLatencyNanos.Add(dur.Nanoseconds())
	if status >= 500 {
		c.httpErrors5xx.Add(1)
	} else if status >= 400 {
		c.httpErrors4xx.Add(1)
	}
	ms := dur.Milliseconds()
	switch {
	case ms < 25:
		c.httpLatLT25ms.Add(1)
	case ms < 100:
		c.httpLatLT100ms.Add(1)
	case ms < 500:
		c.httpLatLT500ms.Add(1)
	default:
		c.httpLatGE500ms.Add(1)
	}
}

func (c *Collector) RecordPortfolioCache(hit bool) {
	if c == nil {
		return
	}
	if hit {
		c.portfolioCacheHits.Add(1)
	} else {
		c.portfolioCacheMisses.Add(1)
	}
}

func (c *Collector) RecordWSSTick() {
	if c != nil {
		c.wssTicksReceived.Add(1)
	}
}

func (c *Collector) RecordWSSFlush() {
	if c != nil {
		c.wssFlushesTotal.Add(1)
	}
}

func (c *Collector) RecordAlertTriggered() {
	if c != nil {
		c.alertsTriggered.Add(1)
	}
}

type Snapshot struct {
	UptimeSeconds      int64            `json:"uptime_seconds"`
	HTTPRequestsTotal  int64            `json:"http_requests_total"`
	HTTPErrors4xx      int64            `json:"http_errors_4xx"`
	HTTPErrors5xx      int64            `json:"http_errors_5xx"`
	HTTPAvgLatencyMs   float64          `json:"http_avg_latency_ms"`
	LatencyBuckets     map[string]int64 `json:"latency_buckets"`
	PortfolioCacheHits int64            `json:"portfolio_cache_hits"`
	PortfolioCacheMiss int64            `json:"portfolio_cache_misses"`
	PortfolioHitRate   float64          `json:"portfolio_hit_rate_pct"`
	WSSTicksReceived   int64            `json:"wss_ticks_received"`
	WSSBatchFlushes    int64            `json:"wss_batch_flushes"`
	AlertsTriggered    int64            `json:"alerts_triggered"`
	SSEClientsOwner    int              `json:"sse_clients_owner"`
	SSEClientsDemo     int              `json:"sse_clients_demo"`
	SQLiteWritesTotal  int64            `json:"sqlite_writes_total"`
	SQLiteWriteErrors  int64            `json:"sqlite_write_errors"`
	SQLiteAvgWriteMs   float64          `json:"sqlite_avg_write_ms"`
	Goroutines         int              `json:"goroutines"`
	HeapAllocMB        float64          `json:"heap_alloc_mb"`
	SysMemMB           float64          `json:"sys_mem_mb"`
	NumGC              uint32           `json:"num_gc"`
}

func (c *Collector) Snapshot(sseOwner, sseDemo int, sqlWrites, sqlErrs, sqlNanos int64) Snapshot {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)

	reqTotal := c.httpRequestsTotal.Load()
	avgLat := 0.0
	if reqTotal > 0 {
		avgLat = float64(c.httpLatencyNanos.Load()) / float64(reqTotal) / 1e6
	}
	hits := c.portfolioCacheHits.Load()
	misses := c.portfolioCacheMisses.Load()
	hitRate := 0.0
	if hits+misses > 0 {
		hitRate = float64(hits) * 100.0 / float64(hits+misses)
	}
	avgSQL := 0.0
	if sqlWrites > 0 {
		avgSQL = float64(sqlNanos) / float64(sqlWrites) / 1e6
	}
	return Snapshot{
		UptimeSeconds:     int64(time.Since(c.startedAt).Seconds()),
		HTTPRequestsTotal: reqTotal,
		HTTPErrors4xx:     c.httpErrors4xx.Load(),
		HTTPErrors5xx:     c.httpErrors5xx.Load(),
		HTTPAvgLatencyMs:  round2(avgLat),
		LatencyBuckets: map[string]int64{
			"lt_25ms":  c.httpLatLT25ms.Load(),
			"lt_100ms": c.httpLatLT100ms.Load(),
			"lt_500ms": c.httpLatLT500ms.Load(),
			"ge_500ms": c.httpLatGE500ms.Load(),
		},
		PortfolioCacheHits: hits,
		PortfolioCacheMiss: misses,
		PortfolioHitRate:   round2(hitRate),
		WSSTicksReceived:   c.wssTicksReceived.Load(),
		WSSBatchFlushes:    c.wssFlushesTotal.Load(),
		AlertsTriggered:    c.alertsTriggered.Load(),
		SSEClientsOwner:    sseOwner,
		SSEClientsDemo:     sseDemo,
		SQLiteWritesTotal:  sqlWrites,
		SQLiteWriteErrors:  sqlErrs,
		SQLiteAvgWriteMs:   round2(avgSQL),
		Goroutines:         runtime.NumGoroutine(),
		HeapAllocMB:        round2(float64(ms.HeapAlloc) / (1024 * 1024)),
		SysMemMB:           round2(float64(ms.Sys) / (1024 * 1024)),
		NumGC:              ms.NumGC,
	}
}

// RenderPrometheus renders the snapshot in standard Prometheus exposition text format.
func (s Snapshot) RenderPrometheus() string {
	var b strings.Builder
	b.WriteString("# HELP folio_uptime_seconds Process uptime in seconds.\n# TYPE folio_uptime_seconds gauge\n")
	fmt.Fprintf(&b, "folio_uptime_seconds %d\n", s.UptimeSeconds)
	b.WriteString("# HELP folio_http_requests_total Total HTTP requests handled.\n# TYPE folio_http_requests_total counter\n")
	fmt.Fprintf(&b, "folio_http_requests_total %d\n", s.HTTPRequestsTotal)
	fmt.Fprintf(&b, "folio_http_errors_4xx_total %d\n", s.HTTPErrors4xx)
	fmt.Fprintf(&b, "folio_http_errors_5xx_total %d\n", s.HTTPErrors5xx)
	fmt.Fprintf(&b, "folio_http_avg_latency_ms %.2f\n", s.HTTPAvgLatencyMs)
	fmt.Fprintf(&b, "folio_portfolio_cache_hits_total %d\n", s.PortfolioCacheHits)
	fmt.Fprintf(&b, "folio_portfolio_cache_misses_total %d\n", s.PortfolioCacheMiss)
	fmt.Fprintf(&b, "folio_wss_ticks_received_total %d\n", s.WSSTicksReceived)
	fmt.Fprintf(&b, "folio_wss_batch_flushes_total %d\n", s.WSSBatchFlushes)
	fmt.Fprintf(&b, "folio_alerts_triggered_total %d\n", s.AlertsTriggered)
	fmt.Fprintf(&b, "folio_sse_clients{role=\"owner\"} %d\n", s.SSEClientsOwner)
	fmt.Fprintf(&b, "folio_sse_clients{role=\"demo\"} %d\n", s.SSEClientsDemo)
	fmt.Fprintf(&b, "folio_sqlite_writes_total %d\n", s.SQLiteWritesTotal)
	fmt.Fprintf(&b, "folio_sqlite_write_errors_total %d\n", s.SQLiteWriteErrors)
	fmt.Fprintf(&b, "folio_sqlite_avg_write_ms %.2f\n", s.SQLiteAvgWriteMs)
	fmt.Fprintf(&b, "folio_go_goroutines %d\n", s.Goroutines)
	fmt.Fprintf(&b, "folio_go_heap_alloc_mb %.2f\n", s.HeapAllocMB)
	return b.String()
}

func round2(v float64) float64 {
	if v < 0 {
		return float64(int64(v*100-0.5)) / 100
	}
	return float64(int64(v*100+0.5)) / 100
}
