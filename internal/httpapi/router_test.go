package httpapi

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"folio/internal/config"
)

func TestSafeResolveUnderDirHandlesLeadingSlashCrossPlatform(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "robots.txt"), []byte("User-agent: *\nDisallow: /\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "assets", "app.js"), []byte("console.log('ok');"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte("SECRET=1"), 0o644); err != nil {
		t.Fatal(err)
	}

	if got, ok := safeResolveUnderDir(dir, "/robots.txt"); !ok || filepath.Base(got) != "robots.txt" {
		t.Fatalf("expected /robots.txt to resolve, got ok=%v path=%q", ok, got)
	}
	if got, ok := safeResolveUnderDir(dir, "robots.txt"); !ok || filepath.Base(got) != "robots.txt" {
		t.Fatalf("expected robots.txt to resolve, got ok=%v path=%q", ok, got)
	}
	if got, ok := safeResolveUnderDir(dir, "/assets/app.js"); !ok || filepath.Base(got) != "app.js" {
		t.Fatalf("expected /assets/app.js to resolve, got ok=%v path=%q", ok, got)
	}
	if _, ok := safeResolveUnderDir(dir, "/assets/missing.js"); ok {
		t.Fatalf("expected missing file to fail resolution")
	}
	if _, ok := safeResolveUnderDir(dir, "/.env"); ok {
		t.Fatalf("expected hidden dotfile to be rejected")
	}
	if _, ok := safeResolveUnderDir(dir, `/..\secret.txt`); ok {
		t.Fatalf("expected backslash traversal to be rejected")
	}
	if _, ok := safeResolveUnderDir(dir, "/C:/Windows/win.ini"); ok {
		t.Fatalf("expected drive-letter path to be rejected")
	}
}

func TestHandleSPAServesPrecompressedBrotliAndGzipWithoutDoubleEncoding(t *testing.T) {
	dist := t.TempDir()
	assetsDir := filepath.Join(dist, "assets")
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	rawJS := []byte("console.log('folio-perf-test');")
	fakeBr := []byte("BROTLI_PRECOMPRESSED_PAYLOAD")
	var gzBuf bytes.Buffer
	gw := gzip.NewWriter(&gzBuf)
	_, _ = gw.Write(rawJS)
	_ = gw.Close()
	rawGz := gzBuf.Bytes()

	if err := os.WriteFile(filepath.Join(assetsDir, "app-123.js"), rawJS, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assetsDir, "app-123.js.br"), fakeBr, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assetsDir, "app-123.js.gz"), rawGz, 0o644); err != nil {
		t.Fatal(err)
	}

	rawHTML := []byte(`<!doctype html><html><head><script type="module" src="/assets/app-123.js"></script></head><body>ok</body></html>`)
	fakeHTMLBr := []byte("HTML_BROTLI_PAYLOAD")
	if err := os.WriteFile(filepath.Join(dist, "index.html"), rawHTML, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dist, "index.html.br"), fakeHTMLBr, 0o644); err != nil {
		t.Fatal(err)
	}

	cfg := config.Default()
	cfg.Web.StaticDistDir = dist
	cfgMgr := config.NewManager(cfg, false)
	srv := &Server{cfgMgr: cfgMgr}
	handler := gzipMiddleware(http.HandlerFunc(srv.handleSPA))

	// 1. Static JS asset with Accept-Encoding: gzip, br -> serves .br directly without double-gzipping
	reqBr := httptest.NewRequest(http.MethodGet, "/assets/app-123.js", nil)
	reqBr.Header.Set("Accept-Encoding", "gzip, deflate, br")
	recBr := httptest.NewRecorder()
	handler.ServeHTTP(recBr, reqBr)
	if recBr.Code != http.StatusOK {
		t.Fatalf("expected 200 for .br asset, got %d", recBr.Code)
	}
	if got := recBr.Header().Get("Content-Encoding"); got != "br" {
		t.Fatalf("expected Content-Encoding: br, got %q", got)
	}
	if !strings.Contains(recBr.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("expected javascript Content-Type, got %q", recBr.Header().Get("Content-Type"))
	}
	if !bytes.Equal(recBr.Body.Bytes(), fakeBr) {
		t.Fatalf("expected exact precompressed .br bytes without re-compression, got %q", recBr.Body.String())
	}

	// 2. Static JS asset with Accept-Encoding: gzip -> serves .gz directly without double-gzipping
	reqGz := httptest.NewRequest(http.MethodGet, "/assets/app-123.js", nil)
	reqGz.Header.Set("Accept-Encoding", "gzip")
	recGz := httptest.NewRecorder()
	handler.ServeHTTP(recGz, reqGz)
	if recGz.Code != http.StatusOK || recGz.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected 200 gzip for .gz asset, got %d enc=%q", recGz.Code, recGz.Header().Get("Content-Encoding"))
	}
	if !bytes.Equal(recGz.Body.Bytes(), rawGz) {
		t.Fatalf("expected exact precompressed .gz bytes without double-gzip")
	}

	// 3. SPA HTML navigation (/me/ for Android WebView) -> serves in-memory .br HTML + ETag + 304
	reqHTML := httptest.NewRequest(http.MethodGet, "/me/", nil)
	reqHTML.Header.Set("Accept-Encoding", "gzip, br")
	recHTML := httptest.NewRecorder()
	handler.ServeHTTP(recHTML, reqHTML)
	if recHTML.Code != http.StatusOK || recHTML.Header().Get("Content-Encoding") != "br" {
		t.Fatalf("expected 200 br for /me/ HTML, got %d enc=%q", recHTML.Code, recHTML.Header().Get("Content-Encoding"))
	}
	if !bytes.Equal(recHTML.Body.Bytes(), fakeHTMLBr) {
		t.Fatalf("expected exact in-memory .br HTML bytes, got %q", recHTML.Body.String())
	}
	etag := recHTML.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected ETag on HTML shell response")
	}
	req304 := httptest.NewRequest(http.MethodGet, "/cockpit", nil)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	handler.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified || rec304.Body.Len() != 0 {
		t.Fatalf("expected 304 0-byte HTML revalidation, got %d len=%d", rec304.Code, rec304.Body.Len())
	}
}

func TestSecurityTxtRFC9116AndNoHostReflection(t *testing.T) {
	// 1. Default config (no PublicURL / CORSOrigins): must include Expires and MUST NOT reflect untrusted Host
	cfg := config.Default()
	srv := &Server{cfgMgr: config.NewManager(cfg, false)}
	req := httptest.NewRequest(http.MethodGet, "http://evil.attacker.com/.well-known/security.txt", nil)
	req.Host = "evil.attacker.com"
	rec := httptest.NewRecorder()
	srv.handleSecurityTxt(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	body := rec.Body.String()
	if strings.Contains(body, "evil.attacker.com") {
		t.Fatalf("security.txt must not reflect untrusted Host header, got:\n%s", body)
	}
	if !strings.Contains(body, "Contact: mailto:security@example.com\n") {
		t.Fatalf("security.txt missing default Contact, got:\n%s", body)
	}
	var expiresVal string
	for _, line := range strings.Split(body, "\n") {
		if strings.HasPrefix(line, "Expires: ") {
			expiresVal = strings.TrimPrefix(line, "Expires: ")
		}
	}
	if expiresVal == "" {
		t.Fatalf("security.txt missing RFC 9116 Expires field, got:\n%s", body)
	}
	expTime, err := time.Parse(time.RFC3339, expiresVal)
	if err != nil {
		t.Fatalf("Expires %q is not valid RFC3339: %v", expiresVal, err)
	}
	until := time.Until(expTime)
	if until <= 0 || until > 366*24*time.Hour {
		t.Fatalf("Expires %q should be in the future and <= 1 year ahead, got %v", expiresVal, until)
	}
	if strings.Contains(body, "Canonical:") {
		t.Fatalf("security.txt should omit Canonical when no trusted public origin is configured, got:\n%s", body)
	}

	// 2. Configured PublicURL & SecurityContact: emits configured Canonical and ignores forged Host
	cfg2 := config.Default()
	cfg2.App.PublicURL = "https://folio.trusted.test/"
	cfg2.App.SecurityContact = "sec@trusted.test"
	srv2 := &Server{cfgMgr: config.NewManager(cfg2, false)}
	rec2 := httptest.NewRecorder()
	srv2.handleSecurityTxt(rec2, req)
	body2 := rec2.Body.String()
	if strings.Contains(body2, "evil.attacker.com") {
		t.Fatalf("configured security.txt reflected untrusted Host:\n%s", body2)
	}
	if !strings.Contains(body2, "Contact: mailto:sec@trusted.test\n") {
		t.Fatalf("expected normalized mailto contact, got:\n%s", body2)
	}
	if !strings.Contains(body2, "Canonical: https://folio.trusted.test/.well-known/security.txt\n") {
		t.Fatalf("expected configured Canonical URL, got:\n%s", body2)
	}

	// 3. Matching CORSOrigins host emits Canonical; non-matching host does not
	cfg3 := config.Default()
	cfg3.App.CORSOrigins = []string{"https://app.folio.test"}
	srv3 := &Server{cfgMgr: config.NewManager(cfg3, false)}
	reqMatch := httptest.NewRequest(http.MethodGet, "https://app.folio.test/.well-known/security.txt", nil)
	recMatch := httptest.NewRecorder()
	srv3.handleSecurityTxt(recMatch, reqMatch)
	if !strings.Contains(recMatch.Body.String(), "Canonical: https://app.folio.test/.well-known/security.txt\n") {
		t.Fatalf("expected CORS-allowlisted host Canonical, got:\n%s", recMatch.Body.String())
	}
}

func TestGzipResponseWriterUnwrapAndFlush(t *testing.T) {
	inner := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		_, _ = w.Write([]byte("chunk-one-"))
		rc := http.NewResponseController(w)
		if err := rc.Flush(); err != nil {
			t.Errorf("ResponseController.Flush through gzipMiddleware failed: %v", err)
		}
		_, _ = w.Write([]byte("chunk-two"))
	})

	h := gzipMiddleware(inner)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/test", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip 200 response, got code=%d enc=%q", rec.Code, rec.Header().Get("Content-Encoding"))
	}
	if !rec.Flushed {
		t.Fatalf("expected underlying ResponseWriter to be flushed")
	}
	gr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("gzip reader failed: %v", err)
	}
	defer gr.Close()
	decoded, err := io.ReadAll(gr)
	if err != nil {
		t.Fatalf("read gzip body failed: %v", err)
	}
	if string(decoded) != "chunk-one-chunk-two" {
		t.Fatalf("unexpected decoded payload: %q", string(decoded))
	}
}

func TestDeriveRequestBaseURLUsesTrustedCFVisitorOnly(t *testing.T) {
	trusted := []string{"127.0.0.1", "::1"}

	// Forged CF-Visitor from local trusted proxy without a Cloudflare edge IP in XFF must NOT force https on loopback/IP
	reqSpoof := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8787/api/ai/v1/openapi.json", nil)
	reqSpoof.RemoteAddr = "127.0.0.1:51234"
	reqSpoof.Header.Set("X-Forwarded-Proto", "http")
	reqSpoof.Header.Set("CF-Visitor", `{"scheme":"https"}`)
	if got := deriveRequestBaseURL(reqSpoof, trusted); got != "http://127.0.0.1:8787" {
		t.Fatalf("forged CF-Visitor without Cloudflare IP should stay http, got %q", got)
	}

	// Authentic Cloudflare edge IP in X-Forwarded-For + CF-Visitor: {"scheme":"https"} -> https
	reqCF := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8787/api/ai/v1/openapi.json", nil)
	reqCF.RemoteAddr = "127.0.0.1:51234"
	reqCF.Header.Set("X-Forwarded-Proto", "http")
	reqCF.Header.Set("X-Forwarded-For", "198.51.100.10, 173.245.48.5")
	reqCF.Header.Set("CF-Visitor", `{"scheme":"https"}`)
	if got := deriveRequestBaseURL(reqCF, trusted); got != "https://127.0.0.1:8787" {
		t.Fatalf("Cloudflare edge IP with CF-Visitor https should resolve https, got %q", got)
	}
}

func TestSchwabOAuthStateSessionBindingAndCachePoisoningGuard(t *testing.T) {
	// 1. Schwab OAuth state must fail closed on missing or mismatched sessionID.
	srv := &Server{cfgMgr: config.NewManager(config.Default(), false)}
	st, err := srv.issueSchwabOAuthState("sess-owner-1")
	if err != nil || st == "" {
		t.Fatalf("issueSchwabOAuthState failed: %v", err)
	}
	if srv.consumeSchwabOAuthState(st, "") {
		t.Fatal("expected Schwab OAuth state to reject empty sessionID when bound to a session")
	}
	if srv.consumeSchwabOAuthState(st, "sess-other-2") {
		t.Fatal("expected Schwab OAuth state to reject mismatched sessionID")
	}
	if !srv.consumeSchwabOAuthState(st, "sess-owner-1") {
		t.Fatal("expected Schwab OAuth state to succeed for matching sessionID")
	}
	if srv.consumeSchwabOAuthState(st, "sess-owner-1") {
		t.Fatal("expected Schwab OAuth state to be single-use")
	}

	// 2. AI discovery endpoints must NOT emit public Cache-Control when app.public_url is unset (anti-cache-poisoning).
	noPubCfg := config.Default()
	noPubMgr := config.NewManager(noPubCfg, false)
	hNoPub := cacheHeadersMiddleware(noPubMgr, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	for _, p := range []string{"/llms.txt", "/api/ai/v1/openapi.json", "/api/ai/v1/catalog"} {
		req := httptest.NewRequest(http.MethodGet, "http://evil.host"+p, nil)
		rec := httptest.NewRecorder()
		hNoPub.ServeHTTP(rec, req)
		cc := rec.Header().Get("Cache-Control")
		if strings.Contains(cc, "public") || !strings.Contains(cc, "private") {
			t.Fatalf("%s without public_url must not be publicly cacheable, got Cache-Control=%q", p, cc)
		}
		if !headerContainsVary(rec.Header(), "Host") {
			t.Fatalf("%s without public_url must set Vary: Host, got Vary=%v", p, rec.Header().Values("Vary"))
		}
	}

	// With app.public_url configured, public caching is safe.
	pubCfg := config.Default()
	pubCfg.App.PublicURL = "https://folio.trusted.test"
	pubMgr := config.NewManager(pubCfg, false)
	hPub := cacheHeadersMiddleware(pubMgr, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	recPub := httptest.NewRecorder()
	hPub.ServeHTTP(recPub, httptest.NewRequest(http.MethodGet, "https://folio.trusted.test/llms.txt", nil))
	if recPub.Header().Get("Cache-Control") != "public, max-age=300" {
		t.Fatalf("expected public, max-age=300 when public_url configured, got %q", recPub.Header().Get("Cache-Control"))
	}
}

func TestResponseCachePrecompressesGzipAndServes304(t *testing.T) {
	srv := &Server{
		ownerRespCache: newResponseCache(32),
		demoRespCache:  newResponseCache(32),
	}
	payload := map[string]any{
		"symbol": "NVDA",
		"blob":   strings.Repeat("ohlcv-data-payload-", 120),
	}
	computes := 0
	h := gzipMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		srv.writeCachedEndpoint(w, r, "test:nvda", "test:owner", time.Minute, true, false, func() (any, error) {
			computes++
			return payload, nil
		}, nil)
	}))

	// 1. Cold miss: populates raw + pre-gzipped RAM cache
	req1 := httptest.NewRequest(http.MethodGet, "/api/v1/test", nil)
	req1.Header.Set("Accept-Encoding", "gzip")
	rec1 := httptest.NewRecorder()
	h.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK || rec1.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected 200 gzip on cold request, got code=%d enc=%q", rec1.Code, rec1.Header().Get("Content-Encoding"))
	}
	etag := rec1.Header().Get("ETag")
	if etag == "" || computes != 1 {
		t.Fatalf("expected non-empty ETag and 1 compute, got etag=%q computes=%d", etag, computes)
	}
	gr1, err := gzip.NewReader(rec1.Body)
	if err != nil {
		t.Fatalf("gzip decode 1 failed: %v", err)
	}
	decoded1, err := io.ReadAll(gr1)
	_ = gr1.Close()
	if err != nil || !strings.Contains(string(decoded1), `"NVDA"`) {
		t.Fatalf("unexpected decoded payload 1: err=%v body=%q", err, string(decoded1))
	}

	// 2. Warm hit with Accept-Encoding: gzip serves cached pre-gzipped bytes without recomputing
	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/test", nil)
	req2.Header.Set("Accept-Encoding", "gzip")
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK || rec2.Header().Get("Content-Encoding") != "gzip" || computes != 1 {
		t.Fatalf("expected cached gzip hit without recompute, got code=%d enc=%q computes=%d", rec2.Code, rec2.Header().Get("Content-Encoding"), computes)
	}
	gr2, err := gzip.NewReader(rec2.Body)
	if err != nil {
		t.Fatalf("gzip decode 2 failed: %v", err)
	}
	decoded2, err := io.ReadAll(gr2)
	_ = gr2.Close()
	if err != nil || string(decoded2) != string(decoded1) {
		t.Fatalf("cached gzip payload mismatch: err=%v", err)
	}

	// 3. Conditional GET with matching ETag returns 0-byte 304 Not Modified without recomputing
	req3 := httptest.NewRequest(http.MethodGet, "/api/v1/test", nil)
	req3.Header.Set("If-None-Match", etag)
	req3.Header.Set("Accept-Encoding", "gzip")
	rec3 := httptest.NewRecorder()
	h.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusNotModified || rec3.Body.Len() != 0 || computes != 1 {
		t.Fatalf("expected 0-byte 304 without recompute, got code=%d len=%d computes=%d", rec3.Code, rec3.Body.Len(), computes)
	}
	if !headerContainsVary(rec1.Header(), "Authorization") || !headerContainsVary(rec1.Header(), "Cookie") {
		t.Fatalf("expected Vary to include both Cookie and Authorization, got %v", rec1.Header().Values("Vary"))
	}
}

func TestGzipMiddlewareRespectsQZeroRangeAndEmptyBody(t *testing.T) {
	bodyHandler := gzipMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("hello world payload"))
	}))

	// 1. gzip;q=0 must NOT be gzipped
	reqQ0 := httptest.NewRequest(http.MethodGet, "/api/v1/sample", nil)
	reqQ0.Header.Set("Accept-Encoding", "gzip;q=0, identity;q=1")
	recQ0 := httptest.NewRecorder()
	bodyHandler.ServeHTTP(recQ0, reqQ0)
	if enc := recQ0.Header().Get("Content-Encoding"); enc != "" {
		t.Fatalf("expected uncompressed response for gzip;q=0, got Content-Encoding=%q", enc)
	}

	// 2. Range request must bypass gzip
	reqRange := httptest.NewRequest(http.MethodGet, "/api/v1/sample", nil)
	reqRange.Header.Set("Accept-Encoding", "gzip")
	reqRange.Header.Set("Range", "bytes=0-4")
	recRange := httptest.NewRecorder()
	bodyHandler.ServeHTTP(recRange, reqRange)
	if enc := recRange.Header().Get("Content-Encoding"); enc != "" {
		t.Fatalf("expected Range request to bypass gzip, got Content-Encoding=%q", enc)
	}

	// 3. Empty 200 response must omit Content-Encoding: gzip
	emptyHandler := gzipMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	reqEmpty := httptest.NewRequest(http.MethodGet, "/api/v1/empty", nil)
	reqEmpty.Header.Set("Accept-Encoding", "gzip")
	recEmpty := httptest.NewRecorder()
	emptyHandler.ServeHTTP(recEmpty, reqEmpty)
	if recEmpty.Code != http.StatusOK || recEmpty.Header().Get("Content-Encoding") != "" {
		t.Fatalf("expected empty 200 without Content-Encoding, got code=%d enc=%q", recEmpty.Code, recEmpty.Header().Get("Content-Encoding"))
	}
}
