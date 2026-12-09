package httpapi

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"
)

// uncacheablePayload wraps a response object returned from a computeFn when a partial
// or degraded response should be returned to the caller with no-store without populating respCache.
type uncacheablePayload struct {
	data any
}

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
	sf      singleflight.Group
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

// InvalidateAll purges all cached entries in this cache partition.
func (c *responseCache) InvalidateAll() {
	if c == nil {
		return
	}
	c.mu.Lock()
	clear(c.entries)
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

func (s *Server) respCacheFor(isOwner bool) *responseCache {
	if s == nil {
		return nil
	}
	if isOwner {
		return s.ownerRespCache
	}
	return s.demoRespCache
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
	w.Header().Add("Vary", "Authorization")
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
	cache := s.respCacheFor(isOwner)
	if !skipCache && ttl > 0 && cache != nil {
		if hit, ok := cache.Get(cacheKey, ver); ok {
			writeCachedJSONResponse(w, r, hit.etag, hit.raw, hit.gz)
			return
		}
	}

	type computedResp struct {
		raw       []byte
		gz        []byte
		etag      string
		cacheable bool
		fallback  any
	}
	build := func() (computedResp, error) {
		data, err := computeFn()
		if err != nil {
			return computedResp{}, err
		}
		cacheable := ttl > 0 && cache != nil
		if u, ok := data.(uncacheablePayload); ok {
			data = u.data
			cacheable = false
		}
		raw, marshalErr := json.Marshal(Envelope{
			OK:   true,
			Data: data,
		})
		if marshalErr != nil {
			return computedResp{fallback: data}, nil
		}
		var etag string
		var gz []byte
		if cacheable {
			etag = computeWeakETag(etagScope, raw)
			gz = precompressGzip(raw)
			cache.Set(cacheKey, respCacheEntry{
				raw:       raw,
				gz:        gz,
				etag:      etag,
				version:   ver,
				expiresAt: time.Now().Add(ttl),
				isOwner:   isOwner,
			})
		}
		return computedResp{raw: raw, gz: gz, etag: etag, cacheable: cacheable}, nil
	}

	var res computedResp
	var err error
	if !skipCache && ttl > 0 && cache != nil {
		sfKey := fmt.Sprintf("c:%d:%s", ver, cacheKey)
		v, sfErr, shared := cache.sf.Do(sfKey, func() (any, error) {
			if hit, ok := cache.Get(cacheKey, ver); ok {
				return computedResp{raw: hit.raw, gz: hit.gz, etag: hit.etag, cacheable: true}, nil
			}
			return build()
		})
		if sfErr != nil && shared && (r == nil || r.Context().Err() == nil) {
			res, err = build()
		} else if sfErr != nil {
			err = sfErr
		} else {
			res = v.(computedResp)
		}
	} else {
		res, err = build()
	}
	if err != nil {
		if onErr != nil {
			onErr(err)
		}
		return
	}
	if res.raw == nil {
		WriteOK(w, http.StatusOK, res.fallback)
		return
	}
	if !res.cacheable {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		writePayloadMaybeGzip(w, r, res.raw, res.gz)
		return
	}
	writeCachedJSONResponse(w, r, res.etag, res.raw, res.gz)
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
	cache := s.respCacheFor(isOwner)
	if ttl > 0 && cache != nil {
		if hit, ok := cache.Get(cacheKey, ver); ok {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			writePayloadMaybeGzip(w, r, hit.raw, hit.gz)
			return
		}
	}

	type computedNoStore struct {
		raw      []byte
		gz       []byte
		fallback any
	}
	build := func() (computedNoStore, error) {
		data, err := computeFn()
		if err != nil {
			return computedNoStore{}, err
		}
		cacheable := ttl > 0 && cache != nil
		if u, ok := data.(uncacheablePayload); ok {
			data = u.data
			cacheable = false
		}
		raw, marshalErr := json.Marshal(Envelope{
			OK:   true,
			Data: data,
		})
		if marshalErr != nil {
			return computedNoStore{fallback: data}, nil
		}
		var gz []byte
		if cacheable {
			gz = precompressGzip(raw)
			cache.Set(cacheKey, respCacheEntry{
				raw:       raw,
				gz:        gz,
				version:   ver,
				expiresAt: time.Now().Add(ttl),
				isOwner:   isOwner,
			})
		}
		return computedNoStore{raw: raw, gz: gz}, nil
	}

	var res computedNoStore
	var err error
	if ttl > 0 && cache != nil {
		sfKey := fmt.Sprintf("ns:%d:%s", ver, cacheKey)
		v, sfErr, shared := cache.sf.Do(sfKey, func() (any, error) {
			if hit, ok := cache.Get(cacheKey, ver); ok {
				return computedNoStore{raw: hit.raw, gz: hit.gz}, nil
			}
			return build()
		})
		if sfErr != nil && shared && (r == nil || r.Context().Err() == nil) {
			res, err = build()
		} else if sfErr != nil {
			err = sfErr
		} else {
			res = v.(computedNoStore)
		}
	} else {
		res, err = build()
	}
	if err != nil {
		if onErr != nil {
			onErr(err)
		}
		return
	}
	if res.raw == nil {
		WriteOK(w, http.StatusOK, res.fallback)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	writePayloadMaybeGzip(w, r, res.raw, res.gz)
}

func (s *Server) invalidateOwnerRespCache() {
	if s != nil && s.ownerRespCache != nil {
		s.ownerRespCache.InvalidateAll()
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
