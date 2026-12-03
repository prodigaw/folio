package httpapi

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	defaultRespCacheMaxEntries = 384
	respCacheMinGzipBytes      = 1024
)

type respCacheEntry struct {
	raw       []byte
	gz        []byte
	etag      string
	version   int64
	expiresAt time.Time
	isOwner   bool
}

func precompressGzip(raw []byte) []byte {
	if len(raw) < respCacheMinGzipBytes {
		return nil
	}
	var buf bytes.Buffer
	buf.Grow(len(raw) / 3)
	gz := gzipWriterPool.Get().(*gzip.Writer)
	gz.Reset(&buf)
	_, err := gz.Write(raw)
	closeErr := gz.Close()
	gz.Reset(io.Discard)
	gzipWriterPool.Put(gz)
	if err != nil || closeErr != nil {
		return nil
	}
	out := buf.Bytes()
	if len(out) == 0 || len(out) >= len(raw) {
		return nil
	}
	return append([]byte(nil), out...)
}

// responseCache caches pre-marshaled JSON envelopes and their weak ETags in memory
// for heavy read-only endpoints so repeat/conditional GETs avoid DB queries, recomputation,
// and JSON re-serialization. Entries are strictly partitioned by identity mode in their key.
type responseCache struct {
	mu      sync.RWMutex
	entries map[string]respCacheEntry
	maxSize int
}

func newResponseCache(maxSize int) *responseCache {
	if maxSize <= 0 {
		maxSize = defaultRespCacheMaxEntries
	}
	return &responseCache{
		entries: make(map[string]respCacheEntry, 64),
		maxSize: maxSize,
	}
}

func (c *responseCache) Get(key string, version int64) (respCacheEntry, bool) {
	if c == nil {
		return respCacheEntry{}, false
	}
	now := time.Now()
	c.mu.RLock()
	e, ok := c.entries[key]
	c.mu.RUnlock()
	if !ok || e.version != version || now.After(e.expiresAt) {
		return respCacheEntry{}, false
	}
	return e, true
}

func (c *responseCache) Set(key string, entry respCacheEntry) {
	if c == nil {
		return
	}
	c.mu.Lock()
	if len(c.entries) >= c.maxSize {
		now := time.Now()
		for k, v := range c.entries {
			if now.After(v.expiresAt) {
				delete(c.entries, k)
			}
		}
		if len(c.entries) >= c.maxSize {
			// Still full: clear oldest half arbitrarily to bound memory strictly.
			n := len(c.entries) / 2
			for k := range c.entries {
				delete(c.entries, k)
				n--
				if n <= 0 {
					break
				}
			}
		}
	}
	c.entries[key] = entry
	c.mu.Unlock()
}

// InvalidateOwner purges all cached owner/local responses immediately upon state mutation.
func (c *responseCache) InvalidateOwner() {
	if c == nil {
		return
	}
	c.mu.Lock()
	for k, v := range c.entries {
		if v.isOwner {
			delete(c.entries, k)
		}
	}
	c.mu.Unlock()
}

func computeWeakETag(scope string, raw []byte) string {
	h := sha256.New()
	_, _ = h.Write([]byte(scope))
	_, _ = h.Write([]byte{':'})
	_, _ = h.Write(raw)
	return `W/"` + hex.EncodeToString(h.Sum(nil)[:12]) + `"`
}

func writePayloadMaybeGzip(w http.ResponseWriter, r *http.Request, raw, gz []byte) {
	if r != nil && r.Method != http.MethodHead && len(gz) > 0 && acceptsEncoding(r, "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		ensureVaryAcceptEncoding(w)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(gz)
		return
	}
	w.WriteHeader(http.StatusOK)
	if r == nil || r.Method != http.MethodHead {
		_, _ = w.Write(raw)
	}
}

func writeCachedJSONResponse(w http.ResponseWriter, r *http.Request, etag string, raw, gz []byte) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Add("Vary", "Cookie")
	w.Header().Set("ETag", etag)

	if r != nil && etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	writePayloadMaybeGzip(w, r, raw, gz)
}

// writeCachedEndpoint serves a private, identity-scoped, ETag-enabled JSON response backed by
// Server.respCache. When warm and matching If-None-Match, it returns 304 Not Modified without
// running computeFn or marshaling JSON, and serves pre-gzipped bytes directly on cache hit.
func (s *Server) writeCachedEndpoint(
	w http.ResponseWriter,
	r *http.Request,
	cacheKey string,
	etagScope string,
	ttl time.Duration,
	isOwner bool,
	skipCache bool,
	computeFn func() (any, error),
	onErr func(error),
) {
	var ver int64
	if isOwner && s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	if !skipCache && ttl > 0 && s.respCache != nil {
		if hit, ok := s.respCache.Get(cacheKey, ver); ok {
			writeCachedJSONResponse(w, r, hit.etag, hit.raw, hit.gz)
			return
		}
	}

	data, err := computeFn()
	if err != nil {
		if onErr != nil {
			onErr(err)
		}
		return
	}

	raw, marshalErr := json.Marshal(Envelope{
		OK:   true,
		Data: data,
	})
	if marshalErr != nil {
		WriteOK(w, http.StatusOK, data)
		return
	}
	etag := computeWeakETag(etagScope, raw)
	var gz []byte
	if ttl > 0 && s.respCache != nil {
		gz = precompressGzip(raw)
		s.respCache.Set(cacheKey, respCacheEntry{
			raw:       raw,
			gz:        gz,
			etag:      etag,
			version:   ver,
			expiresAt: time.Now().Add(ttl),
			isOwner:   isOwner,
		})
	}
	writeCachedJSONResponse(w, r, etag, raw, gz)
}

// writeServerCachedNoStoreEndpoint accelerates heavy endpoints (such as /api/v1/bootstrap and
// /api/v1/state) by caching pre-marshaled & pre-gzipped JSON envelopes strictly in server RAM
// while preserving `Cache-Control: no-store` on the wire so auth/session payloads are never
// written to browser or proxy HTTP caches.
func (s *Server) writeServerCachedNoStoreEndpoint(
	w http.ResponseWriter,
	r *http.Request,
	cacheKey string,
	ttl time.Duration,
	isOwner bool,
	computeFn func() (any, error),
	onErr func(error),
) {
	var ver int64
	if isOwner && s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	if ttl > 0 && s.respCache != nil {
		if hit, ok := s.respCache.Get(cacheKey, ver); ok {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			writePayloadMaybeGzip(w, r, hit.raw, hit.gz)
			return
		}
	}

	data, err := computeFn()
	if err != nil {
		if onErr != nil {
			onErr(err)
		}
		return
	}
	raw, marshalErr := json.Marshal(Envelope{
		OK:   true,
		Data: data,
	})
	if marshalErr != nil {
		WriteOK(w, http.StatusOK, data)
		return
	}
	var gz []byte
	if ttl > 0 && s.respCache != nil {
		gz = precompressGzip(raw)
		s.respCache.Set(cacheKey, respCacheEntry{
			raw:       raw,
			gz:        gz,
			version:   ver,
			expiresAt: time.Now().Add(ttl),
			isOwner:   isOwner,
		})
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	writePayloadMaybeGzip(w, r, raw, gz)
}

func (s *Server) invalidateOwnerRespCache() {
	if s != nil && s.respCache != nil {
		s.respCache.InvalidateOwner()
	}
}

func (s *Server) isOffMarketNow() bool {
	if s == nil || s.clock == nil {
		return false
	}
	sess := s.clock.EffectiveSession(time.Now())
	return sess == "closed" || sess == "holiday"
}

func normalizeCurveRange(raw string) string {
	rk := strings.ToLower(strings.TrimSpace(raw))
	switch rk {
	case "1d", "1w", "1m", "3m", "6m", "ytd", "1y", "all":
		return rk
	default:
		return "1m"
	}
}

func normalizeCurveBenchmark(raw string) string {
	b := strings.ToUpper(strings.TrimSpace(raw))
	if b == "SPY" || b == "QQQ" {
		return b
	}
	return ""
}
