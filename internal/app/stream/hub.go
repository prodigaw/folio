package stream

import (
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"
)

// Event represents a server-sent event payload pushed to connected workstations.
type Event struct {
	Type string `json:"type"`
	TS   int64  `json:"ts"`
	Data any    `json:"data"`
	raw  []byte
}

type subscriber struct {
	ch     chan Event
	isDemo bool
}

// Hub is a lightweight fan-out pub-sub broker for /api/v1/stream (SSE)
// with strict owner/demo isolation and clean shutdown draining.
type Hub struct {
	mu         sync.RWMutex
	nextID     int64
	closed     bool
	clients    map[int64]*subscriber
	ownerCount atomic.Int64
	demoCount  atomic.Int64
}

func NewHub() *Hub {
	return &Hub{
		clients: make(map[int64]*subscriber),
	}
}

// Subscribe registers an SSE subscriber. Demo subscribers never receive owner-scoped events.
func (h *Hub) Subscribe(isDemo ...bool) (<-chan Event, func()) {
	demo := len(isDemo) > 0 && isDemo[0]
	ch := make(chan Event, 32)
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		close(ch)
		return ch, func() {}
	}
	h.nextID++
	id := h.nextID
	h.clients[id] = &subscriber{ch: ch, isDemo: demo}
	if demo {
		h.demoCount.Add(1)
	} else {
		h.ownerCount.Add(1)
	}
	h.mu.Unlock()

	return ch, func() {
		h.mu.Lock()
		if existing, ok := h.clients[id]; ok {
			delete(h.clients, id)
			if existing.isDemo {
				h.demoCount.Add(-1)
			} else {
				h.ownerCount.Add(-1)
			}
			close(existing.ch)
		}
		h.mu.Unlock()
	}
}

// Broadcast sends an owner-scoped event (quote_tick, quote_batch, order_update, sync_complete, alert_triggered)
// strictly to authenticated owner subscribers. Public events like "pulse" go to everyone.
func (h *Hub) Broadcast(eventType string, data any) {
	if eventType == "pulse" {
		h.BroadcastPublic(eventType, data)
		return
	}
	h.BroadcastOwner(eventType, data)
}

// BroadcastOwner delivers private events strictly to non-demo owner subscribers.
func (h *Hub) BroadcastOwner(eventType string, data any) {
	h.fanout(eventType, data, true)
}

// BroadcastPublic delivers public market events (such as benchmark pulse) to all subscribers.
func (h *Hub) BroadcastPublic(eventType string, data any) {
	h.fanout(eventType, data, false)
}

func (h *Hub) fanout(eventType string, data any, ownerOnly bool) {
	if h == nil {
		return
	}
	if ownerOnly {
		if h.ownerCount.Load() <= 0 {
			return
		}
	} else if h.ownerCount.Load()+h.demoCount.Load() <= 0 {
		return
	}
	evt := Event{
		Type: eventType,
		TS:   time.Now().UTC().Unix(),
		Data: data,
	}
	// Pre-encode SSE wire bytes ONCE before acquiring RLock so N subscribers share O(1) serialization.
	evt.raw = encodeEventWire(evt)
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, sub := range h.clients {
		if ownerOnly && sub.isDemo {
			continue
		}
		select {
		case sub.ch <- evt:
		default:
			// Non-blocking drop for slow clients so upstream WSS/sync never stalls
		}
	}
}

// CloseAll closes all active SSE subscriber channels so http.Server.Shutdown drains immediately.
func (h *Hub) CloseAll() {
	if h == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closed = true
	for id, sub := range h.clients {
		delete(h.clients, id)
		close(sub.ch)
	}
	h.ownerCount.Store(0)
	h.demoCount.Store(0)
}

func (h *Hub) ClientCount() int {
	if h == nil {
		return 0
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients)
}

func (h *Hub) RoleCounts() (owner, demo int) {
	if h == nil {
		return 0, 0
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, sub := range h.clients {
		if sub.isDemo {
			demo++
		} else {
			owner++
		}
	}
	return owner, demo
}

func encodeEventWire(evt Event) []byte {
	b, _ := json.Marshal(evt)
	out := make([]byte, 0, len(evt.Type)+len(b)+18)
	out = append(out, "event: "...)
	out = append(out, evt.Type...)
	out = append(out, "\ndata: "...)
	out = append(out, b...)
	out = append(out, "\n\n"...)
	return out
}

func EncodeSSE(evt Event) []byte {
	if len(evt.raw) > 0 {
		return evt.raw
	}
	return encodeEventWire(evt)
}
