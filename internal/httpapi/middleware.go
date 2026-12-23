package httpapi

import (
	"compress/gzip"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/app/auth"
	"folio/internal/app/metrics"
	"folio/internal/config"
	"folio/internal/security"
)

type ctxKey int

const identityCtxKey ctxKey = 1

var gzipWriterPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.DefaultCompression)
		return w
	},
}

// dynamicGzipWriterPool uses BestSpeed (~3x faster CPU with ~5% ratio diff) for uncached on-the-fly responses.
var dynamicGzipWriterPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return w
	},
}

const dynamicGzipMinBytes = 512

func GetIdentity(r *http.Request) auth.Identity {
	if id, ok := r.Context().Value(identityCtxKey).(auth.Identity); ok {
		return id
	}
	return auth.Identity{Mode: auth.ModeAnonymous}
}

func withIdentity(ctx context.Context, id auth.Identity) context.Context {
	return context.WithValue(ctx, identityCtxKey, id)
}

// ChainMiddleware applies middleware in strictly verified outer-to-inner security order:
// Recovery -> Metrics -> SecurityHeaders (outermost!) -> CORS -> GZip -> CacheHeaders -> CSRF -> IdentityResolver -> DemoRateLimit
func ChainMiddleware(cfgMgr *config.Manager, authSvc *auth.Service, next http.Handler, m ...*metrics.Collector) http.Handler {
	var col *metrics.Collector
	if len(m) > 0 {
		col = m[0]
	}
	demoLimiter := security.NewRequestRateLimiter(180, time.Minute, 2048)
	h := next
	h = bodyLimitMiddleware(h)
	h = demoRateLimitMiddleware(authSvc, demoLimiter, h)
	h = identityMiddleware(authSvc, h)
	h = csrfMiddleware(cfgMgr, h)
	h = cacheHeadersMiddleware(cfgMgr, h)
	h = gzipMiddleware(h)
	h = corsMiddleware(cfgMgr, h)
	h = securityHeadersMiddleware(cfgMgr, h)
	if col != nil {
		h = metricsMiddleware(col, h)
	}
	h = recoveryMiddleware(h)
	return h
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

func (sr *statusRecorder) Flush() {
	if f, ok := sr.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (sr *statusRecorder) Unwrap() http.ResponseWriter {
	return sr.ResponseWriter
}

func metricsMiddleware(col *metrics.Collector, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/v1/stream") {
			next.ServeHTTP(w, r)
			return
		}
		started := time.Now()
		sr := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sr, r)
		col.RecordHTTP(sr.status, time.Since(started))
	})
}

type recoveryResponseWriter struct {
	http.ResponseWriter
	wroteHeader bool
}

func (rw *recoveryResponseWriter) WriteHeader(code int) {
	rw.wroteHeader = true
	rw.ResponseWriter.WriteHeader(code)
}

func (rw *recoveryResponseWriter) Write(p []byte) (int, error) {
	rw.wroteHeader = true
	return rw.ResponseWriter.Write(p)
}

func (rw *recoveryResponseWriter) Unwrap() http.ResponseWriter {
	return rw.ResponseWriter
}

func (rw *recoveryResponseWriter) Flush() {
	if f, ok := rw.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func recoveryMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rw := &recoveryResponseWriter{ResponseWriter: w}
		defer func() {
			if rec := recover(); rec != nil {
				if err, ok := rec.(error); ok && errors.Is(err, http.ErrAbortHandler) {
					panic(rec)
				}
				slog.Error("http panic recovered", "path", r.URL.Path, "panic", rec, "stack", string(debug.Stack()))
				if !rw.wroteHeader {
					WriteError(w, http.StatusInternalServerError, "internal_error", "服务器内部错误")
				}
			}
		}()
		next.ServeHTTP(rw, r)
	})
}

func securityHeadersMiddleware(cfgMgr *config.Manager, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var trusted []string
		if cfgMgr != nil {
			trusted = cfgMgr.Snapshot().App.TrustedProxies
		}
		security.ApplySecurityHeadersForRequest(w, r, trusted)
		next.ServeHTTP(w, r)
	})
}

func bodyLimitMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Body != nil && r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
			limit := int64(2 << 20)
			if r.URL.Path == "/api/v1/import/csv" || r.URL.Path == "/api/v1/import/csv/preview" {
				limit = 4 << 20
			}
			r.Body = http.MaxBytesReader(w, r.Body, limit)
		}
		next.ServeHTTP(w, r)
	})
}

func demoRateLimitMiddleware(authSvc *auth.Service, limiter *security.RequestRateLimiter, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if !strings.HasPrefix(p, "/api/") || p == "/api/v1/health" || p == "/api/health" || p == "/api/v1/auth/login" || p == "/api/v1/auth/logout" || strings.HasPrefix(p, "/api/v1/logo/") {
			next.ServeHTTP(w, r)
			return
		}
		// Read-only AI REST data endpoints enforce their own dedicated Bearer auth + rate limiters.
		if strings.HasPrefix(p, "/api/ai/v1/") && p != "/api/ai/v1/openapi.json" && p != "/api/ai/v1/catalog" {
			next.ServeHTTP(w, r)
			return
		}
		id := GetIdentity(r)
		// Rate limit unauthenticated/demo/anonymous API traffic per IP; authenticated owners & local mode are exempt.
		if id.Mode == auth.ModeDemo || id.Mode == auth.ModeAnonymous || id.Mode == auth.ModeExpired {
			ip := ""
			if authSvc != nil {
				ip = authSvc.ClientIP(r)
			}
			if allowed, retryAfter := limiter.AllowAndRecord(ip); !allowed {
				w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
				WriteError(w, http.StatusTooManyRequests, "rate_limited", "演示模式请求过于频繁，请稍后再试")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func corsMiddleware(cfgMgr *config.Manager, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		allowed := cfgMgr.Snapshot().App.CORSOrigins
		if len(allowed) > 0 {
			w.Header().Add("Vary", "Origin")
		}
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		if origin != "" {
			for _, a := range allowed {
				if strings.EqualFold(strings.TrimRight(strings.TrimSpace(a), "/"), strings.TrimRight(origin, "/")) {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Access-Control-Allow-Credentials", "true")
					w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
					w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Requested-With")
					w.Header().Set("Access-Control-Max-Age", "600")
					break
				}
			}
		}
		if r.Method == http.MethodOptions {
			w.Header().Add("Vary", "Access-Control-Request-Method")
			w.Header().Add("Vary", "Access-Control-Request-Headers")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func cacheHeadersMiddleware(cfgMgr *config.Manager, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		switch {
		case strings.HasPrefix(p, "/api/v1/logo/"):
			// Handler sets explicit public cache headers for cached raster logos
		case p == "/llms.txt" || p == "/api/ai/v1/openapi.json" || p == "/api/ai/v1/catalog":
			if cfgMgr != nil && normalizedPublicOrigin(cfgMgr.Snapshot().App.PublicURL) != "" {
				w.Header().Set("Cache-Control", "public, max-age=300")
			} else {
				// Avoid shared proxy/CDN cache poisoning when base URL is derived from request Host/X-Forwarded-Host.
				w.Header().Set("Cache-Control", "private, no-cache")
				w.Header().Add("Vary", "Host")
				w.Header().Add("Vary", "X-Forwarded-Host")
			}
		case strings.HasPrefix(p, "/api/") || p == "/mcp":
			w.Header().Set("Cache-Control", "no-store")
		case strings.HasPrefix(p, "/assets/"):
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		case p == "/static/download/latest.json" || p == "/static/download/folio-latest.apk" || p == "/sw.js" || p == "/manifest.webmanifest":
			w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		}
		next.ServeHTTP(w, r)
	})
}

func csrfMiddleware(cfgMgr *config.Manager, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cfg := cfgMgr.Snapshot()
		// /mcp is strictly authenticated by a dedicated read-only Bearer token and never reads session cookies.
		// Native MCP clients send no Origin header (allowed); if a browser Origin header is present,
		// validate it strictly to defend against localhost DNS rebinding per MCP Streamable HTTP 2025-03-26.
		if r.URL.Path == "/mcp" {
			if strings.TrimSpace(r.Header.Get("Origin")) != "" &&
				!security.ValidateCSRFOriginForRequest(r, cfg.App.CORSOrigins, cfg.App.TrustedProxies) {
				WriteError(w, http.StatusForbidden, "csrf_blocked", "跨站请求已被安全策略拦截")
				return
			}
			next.ServeHTTP(w, r)
			return
		}
		if !security.ValidateCSRFOriginForRequest(r, cfg.App.CORSOrigins, cfg.App.TrustedProxies) {
			WriteError(w, http.StatusForbidden, "csrf_blocked", "跨站写请求已被安全策略拦截")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func isPublicNoIdentityPath(p string) bool {
	return strings.HasPrefix(p, "/assets/") ||
		strings.HasPrefix(p, "/static/download/") ||
		strings.HasPrefix(p, "/api/ai/v1/") ||
		p == "/mcp" ||
		p == "/api/v1/auth/login" ||
		p == "/api/v1/auth/mfa/verify" ||
		p == "/sw.js" ||
		p == "/manifest.webmanifest" ||
		p == "/.well-known/security.txt" ||
		p == "/llms.txt"
}

func identityMiddleware(authSvc *auth.Service, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isPublicNoIdentityPath(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		id := authSvc.ResolveRequest(r.Context(), r)
		next.ServeHTTP(w, r.WithContext(withIdentity(r.Context(), id)))
	})
}

// --- Route-Level Authorization Guards ---

func requireOwner(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := GetIdentity(r)
		if id.Mode == auth.ModeLocal || id.Mode == auth.ModeOwner {
			h(w, r)
			return
		}
		if id.Mode == auth.ModeExpired {
			WriteError(w, http.StatusUnauthorized, "session_expired", "登录会话已过期或已注销，请重新登录")
			return
		}
		WriteError(w, http.StatusUnauthorized, "auth_required", "此操作需要管理员登录授权")
	}
}

func requireOwnerOrDemo(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := GetIdentity(r)
		if id.Mode == auth.ModeLocal || id.Mode == auth.ModeOwner || id.Mode == auth.ModeDemo {
			h(w, r)
			return
		}
		if id.Mode == auth.ModeExpired {
			WriteError(w, http.StatusUnauthorized, "session_expired", "登录会话已过期，请重新登录")
			return
		}
		WriteError(w, http.StatusUnauthorized, "auth_required", "请先登录查看资产数据")
	}
}

// --- Pooled GZip ResponseWriter (zero ~800KB per-request allocation!) ---

type gzipResponseWriter struct {
	http.ResponseWriter
	gz          *gzip.Writer
	buf         []byte
	statusCode  int
	wroteHeader bool
	committed   bool
	skipGzip    bool
}

func (g *gzipResponseWriter) WriteHeader(code int) {
	if g.wroteHeader {
		return
	}
	g.wroteHeader = true
	g.statusCode = code
	if code == http.StatusNoContent ||
		code == http.StatusNotModified ||
		code == http.StatusPartialContent ||
		(code >= 100 && code < 200) ||
		g.Header().Get("Content-Encoding") != "" {
		g.skipGzip = true
		g.committed = true
		g.ResponseWriter.WriteHeader(code)
	}
}

func (g *gzipResponseWriter) startGzipLocked() {
	g.committed = true
	if g.Header().Get("Content-Encoding") != "" {
		g.skipGzip = true
		g.ResponseWriter.WriteHeader(g.statusCode)
		return
	}
	g.Header().Del("Content-Length")
	g.Header().Set("Content-Encoding", "gzip")
	g.ResponseWriter.WriteHeader(g.statusCode)
	gz := dynamicGzipWriterPool.Get().(*gzip.Writer)
	gz.Reset(g.ResponseWriter)
	g.gz = gz
}

func (g *gzipResponseWriter) Write(b []byte) (int, error) {
	if !g.wroteHeader {
		if g.Header().Get("Content-Type") == "" && len(b) > 0 {
			g.Header().Set("Content-Type", http.DetectContentType(b))
		}
		g.WriteHeader(http.StatusOK)
	}
	if len(b) == 0 {
		return 0, nil
	}
	if g.skipGzip {
		return g.ResponseWriter.Write(b)
	}
	if !g.committed {
		if g.Header().Get("Content-Encoding") != "" {
			g.skipGzip = true
			g.committed = true
			g.ResponseWriter.WriteHeader(g.statusCode)
			return g.ResponseWriter.Write(b)
		}
		// Buffer small writes until we cross dynamicGzipMinBytes; tiny JSON/error responses skip gzip.
		if len(g.buf)+len(b) < dynamicGzipMinBytes {
			g.buf = append(g.buf, b...)
			return len(b), nil
		}
		g.startGzipLocked()
		if len(g.buf) > 0 {
			if _, err := g.gz.Write(g.buf); err != nil {
				g.buf = nil
				return 0, err
			}
			g.buf = nil
		}
		return g.gz.Write(b)
	}
	return g.gz.Write(b)
}

func (g *gzipResponseWriter) Unwrap() http.ResponseWriter {
	return g.ResponseWriter
}

func (g *gzipResponseWriter) Flush() {
	if g.wroteHeader && !g.committed {
		if len(g.buf) > 0 && g.Header().Get("Content-Encoding") == "" {
			g.startGzipLocked()
			if g.gz != nil {
				_, _ = g.gz.Write(g.buf)
				g.buf = nil
			}
		} else {
			g.committed = true
			g.skipGzip = true
			g.ResponseWriter.WriteHeader(g.statusCode)
			if len(g.buf) > 0 {
				_, _ = g.ResponseWriter.Write(g.buf)
				g.buf = nil
			}
		}
	}
	if g.gz != nil {
		_ = g.gz.Flush()
	}
	if f, ok := g.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (g *gzipResponseWriter) Close() {
	if g.wroteHeader && !g.committed {
		g.committed = true
		g.skipGzip = true
		if len(g.buf) > 0 && g.Header().Get("Content-Length") == "" {
			g.Header().Set("Content-Length", strconv.Itoa(len(g.buf)))
		}
		g.ResponseWriter.WriteHeader(g.statusCode)
		if len(g.buf) > 0 {
			_, _ = g.ResponseWriter.Write(g.buf)
			g.buf = nil
		}
	}
	if g.gz != nil {
		_ = g.gz.Close()
		g.gz.Reset(io.Discard)
		dynamicGzipWriterPool.Put(g.gz)
		g.gz = nil
	}
}

func gzipMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.ToLower(r.URL.Path)
		accept := strings.ToLower(r.Header.Get("Accept"))
		if r.Method == http.MethodHead ||
			r.Header.Get("Range") != "" ||
			strings.HasPrefix(p, "/api/v1/stream") ||
			strings.HasPrefix(p, "/api/v1/logo/") ||
			strings.Contains(accept, "text/event-stream") ||
			!acceptsEncoding(r, "gzip") ||
			strings.HasSuffix(p, ".apk") ||
			strings.HasSuffix(p, ".png") ||
			strings.HasSuffix(p, ".jpg") ||
			strings.HasSuffix(p, ".jpeg") ||
			strings.HasSuffix(p, ".webp") ||
			strings.HasSuffix(p, ".woff2") ||
			strings.HasSuffix(p, ".gz") {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Add("Vary", "Accept-Encoding")
		gw := &gzipResponseWriter{ResponseWriter: w}
		completed := false
		defer func() {
			if completed {
				gw.Close()
			} else if gw.gz != nil {
				_ = gw.gz.Close()
				gw.gz.Reset(io.Discard)
				dynamicGzipWriterPool.Put(gw.gz)
				gw.gz = nil
			}
		}()
		next.ServeHTTP(gw, r)
		completed = true
	})
}
