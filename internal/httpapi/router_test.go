package httpapi

import (
	"bytes"
	"compress/gzip"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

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
