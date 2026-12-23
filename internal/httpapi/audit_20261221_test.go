package httpapi_test

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"folio/internal/adapters/ibkr"
	"folio/internal/adapters/moomoo"
	"folio/internal/adapters/schwab"
	"folio/internal/app/auth"
	"folio/internal/app/demo"
	"folio/internal/app/insights"
	"folio/internal/app/ledger"
	"folio/internal/app/quotes"
	"folio/internal/app/scheduler"
	"folio/internal/app/stream"
	syncengine "folio/internal/app/sync"
	"folio/internal/app/trading"
	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/httpapi"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

var (
	auditPassHashOnce sync.Once
	auditPassHash     string
)

func getAuditTestPasswordHash(t *testing.T) string {
	t.Helper()
	auditPassHashOnce.Do(func() {
		h, err := security.HashPassword("test-pass-123")
		if err != nil {
			panic(err)
		}
		auditPassHash = h
	})
	return auditPassHash
}

func buildAuditTestServer(t *testing.T, enabled bool, token, distDir string) (http.Handler, *stream.Hub) {
	t.Helper()
	cfg := config.Default()
	cfg.Web.PublicDemo = true
	cfg.Web.StaticDistDir = distDir
	cfg.Web.AuthUser = "owner"
	cfg.Web.AuthPasswordHash = getAuditTestPasswordHash(t)
	cfg.MCP.Enabled = enabled
	cfg.MCP.ReadOnlyToken = token

	cfgMgr := config.NewManager(cfg, true)
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	clock := domain.NewMarketClock()
	keys := security.NewEphemeralKeyRing()
	schwabCli := schwab.NewClient(cfgMgr, store, keys)
	ibkrCli := ibkr.NewClient(cfgMgr)
	moomooCli := moomoo.NewRestClient(cfgMgr)
	registry := broker.NewRegistry(schwabCli, ibkrCli)
	hub := stream.NewHub()

	authSvc := auth.NewService(cfgMgr, store)
	demoSvc := demo.NewService(cfgMgr, clock, moomooCli)
	quoteSvc := quotes.NewService(cfgMgr, store, clock, moomooCli, schwabCli, hub)
	insightSv := insights.NewService(cfgMgr, store, clock, moomooCli, schwabCli)
	ledgerSvc := ledger.NewService(cfgMgr, store, clock, registry)
	engine := syncengine.NewEngine(cfgMgr, store, clock, registry, schwabCli, moomooCli, quoteSvc, insightSv, ledgerSvc, hub)
	tradeSvc := trading.NewService(cfgMgr, store, registry, schwabCli, quoteSvc, engine, ledgerSvc, hub)
	sched := scheduler.New(cfgMgr, store, clock, engine, insightSv, ledgerSvc, quoteSvc, schwabCli, nil)

	engine.FullSync(context.Background(), "test-audit")
	srv := httpapi.NewServer(cfgMgr, store, clock, registry, authSvc, demoSvc, quoteSvc, insightSv, ledgerSvc, hub, engine, tradeSvc, sched, schwabCli)
	t.Cleanup(func() {
		srv.ShutdownBackground()
		tradeSvc.Shutdown()
		insightSv.Close()
		quoteSvc.Close()
		demoSvc.Close()
	})
	return srv.Handler(), hub
}

func TestAudit20261221_MCPOriginValidationAndDirectIndexHTML(t *testing.T) {
	distDir := t.TempDir()
	html := `<!doctype html><html><head><link rel="stylesheet" href="/assets/index-abc.css"><script type="module" src="/assets/index-abc.js"></script></head><body>ok</body></html>`
	if err := os.WriteFile(filepath.Join(distDir, "index.html"), []byte(html), 0o600); err != nil {
		t.Fatal(err)
	}

	const validToken = "folio-ro-token-audit-123456"
	h, hub := buildAuditTestServer(t, true, validToken, distDir)

	// 1. /mcp rejects cross-origin browser requests with evil Origin
	reqEvil := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	reqEvil.Header.Set("Authorization", "Bearer "+validToken)
	reqEvil.Header.Set("Origin", "https://evil.example.com")
	recEvil := httptest.NewRecorder()
	h.ServeHTTP(recEvil, reqEvil)
	if recEvil.Code != http.StatusForbidden {
		t.Fatalf("expected /mcp with evil Origin to return 403, got %d: %s", recEvil.Code, recEvil.Body.String())
	}

	// 2. /mcp still allows native/CLI clients with empty Origin
	reqCLI := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"initialize"}`))
	reqCLI.Header.Set("Authorization", "Bearer "+validToken)
	recCLI := httptest.NewRecorder()
	h.ServeHTTP(recCLI, reqCLI)
	if recCLI.Code != http.StatusOK {
		t.Fatalf("expected /mcp with no Origin to return 200, got %d: %s", recCLI.Code, recCLI.Body.String())
	}

	// 3. /llms.txt serves text/plain (not SPA HTML)
	reqLLMs := httptest.NewRequest(http.MethodGet, "/llms.txt", nil)
	recLLMs := httptest.NewRecorder()
	h.ServeHTTP(recLLMs, reqLLMs)
	if recLLMs.Code != http.StatusOK || !strings.Contains(strings.ToLower(recLLMs.Header().Get("Content-Type")), "text/plain") {
		t.Fatalf("expected /llms.txt 200 text/plain, got %d ct=%q", recLLMs.Code, recLLMs.Header().Get("Content-Type"))
	}

	// 4. Direct /index.html passes through SPA handler with no-cache & no redundant Link stylesheet preload
	reqIdx := httptest.NewRequest(http.MethodGet, "/index.html", nil)
	recIdx := httptest.NewRecorder()
	h.ServeHTTP(recIdx, reqIdx)
	if recIdx.Code != http.StatusOK {
		t.Fatalf("expected /index.html 200, got %d", recIdx.Code)
	}
	if cc := strings.ToLower(recIdx.Header().Get("Cache-Control")); !strings.Contains(cc, "no-store") && !strings.Contains(cc, "no-cache") {
		t.Fatalf("expected /index.html Cache-Control to include no-cache/no-store, got %q", recIdx.Header().Get("Cache-Control"))
	}
	if link := recIdx.Header().Get("Link"); strings.Contains(link, "as=style") {
		t.Fatalf("expected no redundant Link as=style preload header, got %q", link)
	}

	// 5. Demo SSE stream emits initial mock pulse only and drops live hub broadcasts (avoid ±25% whiplash)
	ctx, cancel := context.WithTimeout(context.Background(), 220*time.Millisecond)
	defer cancel()
	reqSSE := httptest.NewRequest(http.MethodGet, "/api/v1/stream", nil).WithContext(ctx)
	recSSE := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		h.ServeHTTP(recSSE, reqSSE)
	}()
	time.Sleep(40 * time.Millisecond)
	hub.Broadcast("pulse", []map[string]any{{"symbol": "$SPX", "price": 7301.33, "source": "schwab"}})
	time.Sleep(60 * time.Millisecond)
	cancel()
	<-done
	sseBody := recSSE.Body.String()
	if !strings.Contains(sseBody, `"source":"mock"`) {
		t.Fatalf("expected initial synthetic mock pulse on demo SSE connect, got %s", sseBody)
	}
	if strings.Contains(sseBody, "7301.33") || strings.Contains(sseBody, `"source":"schwab"`) {
		t.Fatalf("expected demo SSE stream to drop live schwab pulse broadcast, got %s", sseBody)
	}
}
