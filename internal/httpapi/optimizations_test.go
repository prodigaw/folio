package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"folio/internal/app/auth"
	"folio/internal/app/insights"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

func TestHandleLogoNonCatalogUsesPrivateCacheControl(t *testing.T) {
	cfg := config.Default()
	cfg.App.DataDir = t.TempDir()
	cfgMgr := config.NewManager(cfg, false)
	srv := &Server{
		cfgMgr: cfgMgr,
		logos:  newLogoProxy(),
	}

	// Seed a private non-catalog symbol PNG into logo cache dir so no upstream fetch occurs.
	cacheDir := srv.logoCacheDir()
	if err := os.MkdirAll(cacheDir, 0o755); err != nil {
		t.Fatalf("mkdir logo cache: %v", err)
	}
	pngBytes := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	}
	if err := os.WriteFile(filepath.Join(cacheDir, "ZZZZ.png"), pngBytes, 0o600); err != nil {
		t.Fatalf("write ZZZZ.png: %v", err)
	}

	// Owner request for non-catalog symbol ZZZZ must return Cache-Control: private + Vary: Cookie.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/logo/ZZZZ.png", nil)
	req.SetPathValue("symbol", "ZZZZ.png")
	req = req.WithContext(context.WithValue(req.Context(), identityCtxKey, auth.Identity{
		Mode:        auth.ModeOwner,
		Username:    "admin",
		AuthEnabled: true,
		IsDemo:      false,
	}))
	w := httptest.NewRecorder()
	srv.handleLogo(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for owner cached logo, got %d", w.Code)
	}
	cc := w.Header().Get("Cache-Control")
	if !strings.Contains(cc, "private") || strings.Contains(cc, "public") {
		t.Fatalf("non-catalog owner logo must use private Cache-Control, got %q", cc)
	}
	if !headerContainsVary(w.Header(), "Cookie") {
		t.Fatalf("non-catalog owner logo must include Vary: Cookie, got %v", w.Header().Values("Vary"))
	}

	// Public catalog symbol AAPL can still be cached publicly.
	if err := os.WriteFile(filepath.Join(cacheDir, "AAPL.png"), pngBytes, 0o600); err != nil {
		t.Fatalf("write AAPL.png: %v", err)
	}
	reqPub := httptest.NewRequest(http.MethodGet, "/api/v1/logo/AAPL.png", nil)
	reqPub.SetPathValue("symbol", "AAPL.png")
	reqPub = reqPub.WithContext(context.WithValue(reqPub.Context(), identityCtxKey, auth.Identity{
		Mode:        auth.ModeOwner,
		Username:    "admin",
		AuthEnabled: true,
		IsDemo:      false,
	}))
	wPub := httptest.NewRecorder()
	srv.handleLogo(wPub, reqPub)
	if wPub.Code != http.StatusOK {
		t.Fatalf("expected 200 for public catalog logo, got %d", wPub.Code)
	}
	if !strings.Contains(wPub.Header().Get("Cache-Control"), "public") {
		t.Fatalf("expected public Cache-Control for catalog symbol AAPL, got %q", wPub.Header().Get("Cache-Control"))
	}
}

func TestRespCacheCorruptGzipEvictsAndRecomputesInsteadOfEmpty200(t *testing.T) {
	srv := &Server{
		ownerRespCache: newResponseCache(32),
		demoRespCache:  newResponseCache(32),
	}

	// Inject a corrupt gzip-only entry (>32KiB simulation where raw was cleared).
	srv.ownerRespCache.Set("corrupt-key", &respCacheEntry{
		raw:       nil,
		gz:        []byte("not-valid-gzip-bytes"),
		rawLen:    64,
		etag:      `W/"corrupt"`,
		version:   1,
		expiresAt: time.Now().Add(time.Minute),
		isOwner:   true,
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/test-corrupt", nil)
	w := httptest.NewRecorder()
	recomputed := false
	srv.writeCachedEndpointVersioned(w, req, "corrupt-key", "test:owner", time.Minute, 1, true, false, func(context.Context) (any, error) {
		recomputed = true
		return map[string]any{"status": "recovered"}, nil
	}, nil)

	if !recomputed {
		t.Fatalf("expected corrupt gzip cache entry to be evicted and recomputed")
	}
	if w.Code != http.StatusOK || w.Body.Len() == 0 {
		t.Fatalf("expected non-empty recovered 200 JSON, got status=%d body=%q", w.Code, w.Body.String())
	}
	var env struct {
		OK   bool           `json:"ok"`
		Data map[string]any `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil || !env.OK || env.Data["status"] != "recovered" {
		t.Fatalf("unexpected recovered JSON body: %q (err=%v)", w.Body.String(), err)
	}
}

func TestSPAVaryAcceptEncodingOnUncompressedAnd304(t *testing.T) {
	dist := t.TempDir()
	rawHTML := []byte(`<!doctype html><html><head><title>Folio</title></head><body>ok</body></html>`)
	if err := os.WriteFile(filepath.Join(dist, "index.html"), rawHTML, 0o644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dist, "index.html.br"), []byte("br-placeholder"), 0o644); err != nil {
		t.Fatalf("write index.html.br: %v", err)
	}
	cfg := config.Default()
	cfg.Web.StaticDistDir = dist
	srv := &Server{
		cfgMgr:      config.NewManager(cfg, false),
		staticCache: map[string]staticAssetMeta{},
	}

	// 1. Uncompressed client (no Accept-Encoding) must still receive Vary: Accept-Encoding.
	req := httptest.NewRequest(http.MethodGet, "/cockpit", nil)
	w := httptest.NewRecorder()
	srv.handleSPA(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	if !headerContainsVary(w.Header(), "Accept-Encoding") {
		t.Fatalf("uncompressed SPA response missing Vary: Accept-Encoding")
	}
	etag := w.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected non-empty ETag on SPA response")
	}

	// 2. 304 Not Modified must also include Vary: Accept-Encoding.
	req304 := httptest.NewRequest(http.MethodGet, "/cockpit", nil)
	req304.Header.Set("If-None-Match", etag)
	w304 := httptest.NewRecorder()
	srv.handleSPA(w304, req304)
	if w304.Code != http.StatusNotModified {
		t.Fatalf("expected 304, got %d", w304.Code)
	}
	if !headerContainsVary(w304.Header(), "Accept-Encoding") {
		t.Fatalf("304 SPA response missing Vary: Accept-Encoding")
	}
}

func TestUSWatchlistIncludesQuoteMetricsFromSQLite(t *testing.T) {
	ctx := context.Background()
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer store.Close()

	cfg := config.Default()
	cfg.Schwab.Mode = "csv"
	cfgMgr := config.NewManager(cfg, false)
	clock := domain.NewMarketClock()
	insightSvc := insights.NewService(cfgMgr, store, clock, nil, nil)
	defer insightSvc.Close()

	px := decimal.NewFromFloat(180.50)
	prev := decimal.NewFromFloat(175.00)
	err = store.UpsertQuotes(ctx, []domain.Quote{{
		Symbol:    "NVDA",
		Name:      "NVIDIA Corp",
		CNName:    "英伟达",
		LastPrice: &px,
		PrevClose: &prev,
		Session:   "regular",
		Source:    "schwab",
		AsOf:      time.Now().UTC().Format(time.RFC3339),
		Metrics: map[string]any{
			"mcap":         3200000000000.0,
			"pe":           45.2,
			"chg_5d":       4.1,
			"chg_20d":      11.8,
			"chg_ytd":      32.5,
			"is_shortable": true,
			"is_htb":       false,
		},
	}})
	if err != nil {
		t.Fatalf("upsert quote: %v", err)
	}

	w := 50.0
	summary := domain.PortfolioSummary{
		Positions: []domain.AggregatedPosition{{
			Symbol:   "NVDA",
			Quantity: 10,
			Weight:   &w,
		}},
	}

	res := insightSvc.USWatchlist(ctx, summary, false, false, nil)
	items, ok := res["items"].([]map[string]any)
	if !ok || len(items) != 1 {
		t.Fatalf("expected 1 watchlist item, got %+v", res["items"])
	}
	it := items[0]
	for _, field := range []string{"mv", "pe", "chg_5d", "chg_20d", "chg_ytd", "is_shortable", "is_htb"} {
		if it[field] == nil {
			t.Fatalf("USWatchlist regression: metric field %q is nil (quote metrics were not loaded)", field)
		}
	}
}

func TestSPARouteAwareEarlyHintsPreloadFromViteManifest(t *testing.T) {
	dist := t.TempDir()
	rawHTML := []byte(`<!doctype html><html><head><link rel="stylesheet" href="/assets/index-AAA.css"><link rel="modulepreload" href="/assets/vendor-BBB.js"><script type="module" src="/assets/index-CCC.js"></script></head><body>ok</body></html>`)
	if err := os.WriteFile(filepath.Join(dist, "index.html"), rawHTML, 0o644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}
	viteDir := filepath.Join(dist, ".vite")
	assetsDir := filepath.Join(dist, "assets")
	if err := os.MkdirAll(viteDir, 0o755); err != nil {
		t.Fatalf("mkdir .vite: %v", err)
	}
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		t.Fatalf("mkdir assets: %v", err)
	}
	// Create realistic asset files so size-ranked preload picks charts & WorkspaceGrid over tiny 300B icons
	_ = os.WriteFile(filepath.Join(assetsDir, "tiny-icon.js"), make([]byte, 300), 0o644)
	_ = os.WriteFile(filepath.Join(assetsDir, "WorkspaceGrid-222.js"), make([]byte, 32000), 0o644)
	_ = os.WriteFile(filepath.Join(assetsDir, "charts-444.js"), make([]byte, 240000), 0o644)
	manifestJSON := `{
		"_CockpitPage-111.js": {"file": "assets/CockpitPage-111.js", "imports": ["_tiny-icon.js", "_WorkspaceGrid-222.js"]},
		"_ResearchPage-333.js": {"file": "assets/ResearchPage-333.js", "imports": ["_tiny-icon.js", "_charts-444.js", "_WorkspaceGrid-222.js"]},
		"_tiny-icon.js": {"file": "assets/tiny-icon.js"},
		"_WorkspaceGrid-222.js": {"file": "assets/WorkspaceGrid-222.js"},
		"_charts-444.js": {"file": "assets/charts-444.js"}
	}`
	if err := os.WriteFile(filepath.Join(viteDir, "manifest.json"), []byte(manifestJSON), 0o644); err != nil {
		t.Fatalf("write manifest.json: %v", err)
	}

	cfg := config.Default()
	cfg.Web.StaticDistDir = dist
	srv := &Server{
		cfgMgr:      config.NewManager(cfg, false),
		staticCache: map[string]staticAssetMeta{},
	}

	// Android /me/ and /cockpit should preload CockpitPage + WorkspaceGrid chunks
	for _, p := range []string{"/", "/cockpit", "/me/"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		w := httptest.NewRecorder()
		srv.handleSPA(w, req)
		links := strings.Join(w.Header().Values("Link"), "\n")
		if !strings.Contains(links, "</assets/CockpitPage-111.js>; rel=modulepreload") {
			t.Fatalf("path %q missing CockpitPage preload Link header, got:\n%s", p, links)
		}
		if !strings.Contains(links, "</assets/WorkspaceGrid-222.js>; rel=modulepreload") {
			t.Fatalf("path %q missing WorkspaceGrid preload Link header, got:\n%s", p, links)
		}
	}

	// /research/NVDA should preload ResearchPage + klinecharts (charts-444.js)
	reqRes := httptest.NewRequest(http.MethodGet, "/research/NVDA", nil)
	wRes := httptest.NewRecorder()
	srv.handleSPA(wRes, reqRes)
	resLinks := strings.Join(wRes.Header().Values("Link"), "\n")
	if !strings.Contains(resLinks, "</assets/ResearchPage-333.js>; rel=modulepreload") ||
		!strings.Contains(resLinks, "</assets/charts-444.js>; rel=modulepreload") {
		t.Fatalf("/research/NVDA missing ResearchPage/charts preload Link headers, got:\n%s", resLinks)
	}
}
