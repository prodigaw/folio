package stream

import (
	"strings"
	"sync"
	"testing"
	"time"
)

func TestHubOwnerDemoIsolationAndLifecycle(t *testing.T) {
	hub := NewHub()

	ownerCh, unsubOwner := hub.Subscribe(false)
	demoCh, unsubDemo := hub.Subscribe(true)

	if hub.ClientCount() != 2 {
		t.Fatalf("expected 2 clients, got %d", hub.ClientCount())
	}
	if o, d := hub.RoleCounts(); o != 1 || d != 1 {
		t.Fatalf("expected RoleCounts (1, 1), got (%d, %d)", o, d)
	}

	// Private owner event must NOT reach demo subscriber
	hub.Broadcast("quote_tick", map[string]any{"symbol": "NVDA", "price": 150.0})
	select {
	case evt := <-ownerCh:
		if evt.Type != "quote_tick" {
			t.Fatalf("expected quote_tick for owner, got %+v", evt)
		}
	case <-time.After(time.Second):
		t.Fatal("owner did not receive quote_tick")
	}
	select {
	case evt := <-demoCh:
		t.Fatalf("demo subscriber must NOT receive owner event, got %+v", evt)
	default:
	}

	// Public pulse event reaches both owner and demo subscribers
	hub.Broadcast("pulse", map[string]any{"spx": 6000.0})
	for name, ch := range map[string]<-chan Event{"owner": ownerCh, "demo": demoCh} {
		select {
		case evt := <-ch:
			if evt.Type != "pulse" {
				t.Fatalf("%s expected pulse event, got %+v", name, evt)
			}
			encoded := string(EncodeSSE(evt))
			if !strings.HasPrefix(encoded, "event: pulse\ndata: ") || !strings.HasSuffix(encoded, "\n\n") {
				t.Fatalf("unexpected SSE framing: %q", encoded)
			}
		case <-time.After(time.Second):
			t.Fatalf("%s did not receive pulse event", name)
		}
	}

	// Unsubscribe closes channel and decrements count
	unsubDemo()
	if _, open := <-demoCh; open {
		t.Fatal("expected unsubscribed demo channel to be closed")
	}
	if o, d := hub.RoleCounts(); o != 1 || d != 0 {
		t.Fatalf("expected RoleCounts (1, 0) after demo unsub, got (%d, %d)", o, d)
	}

	// Idempotent unsubscribe & CloseAll draining
	unsubDemo()
	hub.CloseAll()
	if _, open := <-ownerCh; open {
		t.Fatal("expected CloseAll to close remaining owner channel")
	}
	unsubOwner()
	if hub.ClientCount() != 0 {
		t.Fatalf("expected 0 clients after CloseAll, got %d", hub.ClientCount())
	}

	// Subscribe after CloseAll returns an already-closed channel immediately
	lateCh, lateUnsub := hub.Subscribe(false)
	if _, open := <-lateCh; open {
		t.Fatal("expected Subscribe after CloseAll to return closed channel")
	}
	lateUnsub()
}

func TestHubSlowSubscriberDropsNonBlockingAndConcurrentSafe(t *testing.T) {
	hub := NewHub()
	defer hub.CloseAll()

	slowCh, unsub := hub.Subscribe(false)
	defer unsub()

	// Fill past buffer capacity (32) without reading — must never block
	done := make(chan struct{})
	go func() {
		for i := 0; i < 100; i++ {
			hub.BroadcastOwner("quote_tick", i)
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("BroadcastOwner blocked on slow subscriber")
	}
	if len(slowCh) != 32 {
		t.Fatalf("expected buffer saturated at 32, got %d", len(slowCh))
	}

	// Concurrent subscribe/broadcast/unsubscribe under -race
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			ch, off := hub.Subscribe(id%2 == 0)
			defer off()
			for j := 0; j < 20; j++ {
				hub.BroadcastPublic("pulse", j)
				select {
				case <-ch:
				default:
				}
			}
		}(i)
	}
	wg.Wait()
}
