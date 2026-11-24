package stream

import (
	"encoding/json"
	"fmt"
	"sync"
	"time"
)

// Event represents a server-sent event payload pushed to connected workstations.
type Event struct {
	Type string `json:"type"`
	TS   int64  `json:"ts"`
	Data any    `json:"data"`
}

// Hub is a lightweight fan-out pub-sub broker for /api/v1/stream (SSE).
type Hub struct {
	mu      sync.RWMutex
	nextID  int64
	clients map[int64]chan Event
}

func NewHub() *Hub {
	return &Hub{
		clients: make(map[int64]chan Event),
	}
}

func (h *Hub) Subscribe() (<-chan Event, func()) {
	ch := make(chan Event, 32)
	h.mu.Lock()
	h.nextID++
	id := h.nextID
	h.clients[id] = ch
	h.mu.Unlock()

	return ch, func() {
		h.mu.Lock()
		if existing, ok := h.clients[id]; ok {
			delete(h.clients, id)
			close(existing)
		}
		h.mu.Unlock()
	}
}

func (h *Hub) Broadcast(eventType string, data any) {
	if h == nil {
		return
	}
	evt := Event{
		Type: eventType,
		TS:   time.Now().UTC().Unix(),
		Data: data,
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, ch := range h.clients {
		select {
		case ch <- evt:
		default:
			// Non-blocking drop for slow clients so upstream WSS/sync never stalls
		}
	}
}

func (h *Hub) ClientCount() int {
	if h == nil {
		return 0
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients)
}

func EncodeSSE(evt Event) []byte {
	b, _ := json.Marshal(evt)
	return []byte(fmt.Sprintf("event: %s\ndata: %s\n\n", evt.Type, string(b)))
}
