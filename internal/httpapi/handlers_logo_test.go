package httpapi

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"folio/internal/app/auth"
	"folio/internal/config"
)

func makeTestPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	for y := 0; y < 16; y++ {
		for x := 0; x < 16; x++ {
			img.Set(x, y, color.RGBA{R: 20, G: 140, B: 240, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func TestLogoProxyFetchCacheFallbackAndValidation(t *testing.T) {
	pngBytes := makeTestPNG(t)
	var hits atomic.Int32

	up1 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/PDD.png" {
			// Return SVG/HTML to verify non-raster payloads are rejected and trigger fallback
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write([]byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer up1.Close()

	up2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.URL.Path == "/PDD" {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(pngBytes)
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer up2.Close()

	tmpDir := t.TempDir()
	cfg := config.Default()
	cfg.App.DataDir = tmpDir
	cfgMgr := config.NewManager(cfg, false)

	srv := &Server{
		cfgMgr: cfgMgr,
		logos:  newLogoProxy(),
	}
	srv.logos.client = up1.Client()
	srv.logos.sources = []string{
		up1.URL + "/%s.png",
		up2.URL + "/%s",
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/logo/{symbol}", srv.handleLogo)
	mux.HandleFunc("HEAD /api/v1/logo/{symbol}", srv.handleLogo)

	// 1. Invalid symbol rejected with 400
	if _, ok := normalizeLogoSymbol(".."); ok {
		t.Fatalf("expected normalizeLogoSymbol(\"..\") to be false")
	}
	for _, bad := range []string{"BAD$SYM", "TOOLONGSYMBOL99", "A..B"} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/logo/"+bad, nil))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("bad symbol %q expected 400, got %d", bad, rec.Code)
		}
	}

	// 2. Cold fetch falls back from SVG up1 -> PNG up2 and caches on disk
	rec1 := httptest.NewRecorder()
	mux.ServeHTTP(rec1, httptest.NewRequest(http.MethodGet, "/api/v1/logo/pdd", nil))
	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200 for PDD, got %d", rec1.Code)
	}
	if ct := rec1.Header().Get("Content-Type"); ct != "image/png" {
		t.Fatalf("expected image/png, got %q", ct)
	}
	if !bytes.Equal(rec1.Body.Bytes(), pngBytes) {
		t.Fatalf("response PNG bytes mismatch")
	}
	etag := rec1.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected non-empty ETag header")
	}
	if hits.Load() != 1 {
		t.Fatalf("expected 1 upstream hit, got %d", hits.Load())
	}

	// 3. Second request served from disk cache (still 1 upstream hit) + ETag 304
	req304 := httptest.NewRequest(http.MethodGet, "/api/v1/logo/PDD", nil)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	mux.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified, got %d", rec304.Code)
	}
	if hits.Load() != 1 {
		t.Fatalf("cached request should not hit upstream again, hits=%d", hits.Load())
	}

	// 4. Missing symbol returns 404 and uses negative cache on repeat
	recMiss1 := httptest.NewRecorder()
	mux.ServeHTTP(recMiss1, httptest.NewRequest(http.MethodGet, "/api/v1/logo/ZZZZ", nil))
	if recMiss1.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for ZZZZ, got %d", recMiss1.Code)
	}
	hitsAfterMiss := hits.Load()
	recMiss2 := httptest.NewRecorder()
	mux.ServeHTTP(recMiss2, httptest.NewRequest(http.MethodGet, "/api/v1/logo/ZZZZ", nil))
	if recMiss2.Code != http.StatusNotFound {
		t.Fatalf("expected cached 404 for ZZZZ, got %d", recMiss2.Code)
	}
	if hits.Load() != hitsAfterMiss {
		t.Fatalf("negative cache should prevent repeat upstream fetch")
	}
}

func TestNormalizeLogoVisibilityRecolorsWhiteOnTransparent(t *testing.T) {
	// 1. White-on-transparent monochrome PNG (like QQQ / MRVL)
	whiteImg := image.NewNRGBA(image.Rect(0, 0, 16, 16))
	for y := 4; y < 12; y++ {
		for x := 4; x < 12; x++ {
			whiteImg.SetNRGBA(x, y, color.NRGBA{R: 255, G: 255, B: 255, A: 255})
		}
	}
	var whiteBuf bytes.Buffer
	if err := png.Encode(&whiteBuf, whiteImg); err != nil {
		t.Fatalf("encode white png: %v", err)
	}

	normBytes := normalizeLogoVisibility(whiteBuf.Bytes(), "image/png")
	decoded, err := png.Decode(bytes.NewReader(normBytes))
	if err != nil {
		t.Fatalf("decode normalized png: %v", err)
	}
	center := color.NRGBAModel.Convert(decoded.At(8, 8)).(color.NRGBA)
	corner := color.NRGBAModel.Convert(decoded.At(0, 0)).(color.NRGBA)
	if corner.A != 0 {
		t.Fatalf("expected transparent corner preserved, got alpha=%d", corner.A)
	}
	if center.A != 255 || center.R >= 40 || center.G >= 50 || center.B >= 70 {
		t.Fatalf("expected white ink recolored to deep slate, got %+v", center)
	}

	// 2. Normal colored PNG remains byte-for-byte identical
	colored := makeTestPNG(t)
	same := normalizeLogoVisibility(colored, "image/png")
	if !bytes.Equal(same, colored) {
		t.Fatalf("colored PNG should not be altered")
	}
}

func TestLogoProxyBlocksDemoCacheSideChannel(t *testing.T) {
	pngBytes := makeTestPNG(t)
	var hits atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(pngBytes)
	}))
	defer up.Close()

	cfg := config.Default()
	cfg.App.DataDir = t.TempDir()
	srv := &Server{
		cfgMgr: config.NewManager(cfg, false),
		logos:  newLogoProxy(),
	}
	srv.logos.client = up.Client()
	srv.logos.sources = []string{up.URL + "/%s.png"}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/logo/{symbol}", srv.handleLogo)

	// 1. Owner caches a non-catalog private symbol XYZQ on disk
	ownerReq := httptest.NewRequest(http.MethodGet, "/api/v1/logo/XYZQ", nil)
	ownerReq = ownerReq.WithContext(withIdentity(ownerReq.Context(), auth.Identity{Mode: auth.ModeOwner}))
	ownerRec := httptest.NewRecorder()
	mux.ServeHTTP(ownerRec, ownerReq)
	if ownerRec.Code != http.StatusOK {
		t.Fatalf("expected owner to fetch & cache XYZQ (200), got %d", ownerRec.Code)
	}
	if hits.Load() != 1 {
		t.Fatalf("expected 1 upstream hit for owner, got %d", hits.Load())
	}

	// 2. Demo visitor requesting the same non-catalog cached symbol MUST get 404 without probing disk cache
	demoReq := httptest.NewRequest(http.MethodGet, "/api/v1/logo/XYZQ", nil)
	demoReq = demoReq.WithContext(withIdentity(demoReq.Context(), auth.Identity{Mode: auth.ModeDemo, IsDemo: true}))
	demoRec := httptest.NewRecorder()
	mux.ServeHTTP(demoRec, demoReq)
	if demoRec.Code != http.StatusNotFound {
		t.Fatalf("demo visitor must receive 404 for owner-cached non-catalog symbol, got %d", demoRec.Code)
	}
	if cc := demoRec.Header().Get("Cache-Control"); !bytes.Contains([]byte(cc), []byte("private")) {
		t.Fatalf("expected private Cache-Control on demo 404, got %q", cc)
	}
	if hits.Load() != 1 {
		t.Fatalf("demo visitor must not trigger upstream fetch, hits=%d", hits.Load())
	}
}
