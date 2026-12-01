package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"
)

const defaultRespCacheMaxEntries = 256

type respCacheEntry struct {
	raw       []byte
	etag      string
	version   int64
	expiresAt time.Time
	isOwner   bool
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

func writeCachedJSONResponse(w http.ResponseWriter, r *http.Request, etag string, raw []byte) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Add("Vary", "Cookie")
	w.Header().Set("ETag", etag)

	if r != nil && etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

// writeCachedEndpoint serves a private, identity-scoped, ETag-enabled JSON response backed by
// Server.respCache. When warm and matching If-None-Match, it returns 304 Not Modified without
// running computeFn or marshaling JSON.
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
			writeCachedJSONResponse(w, r, hit.etag, hit.raw)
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
	if !skipCache && ttl > 0 && s.respCache != nil {
		s.respCache.Set(cacheKey, respCacheEntry{
			raw:       raw,
			etag:      etag,
			version:   ver,
			expiresAt: time.Now().Add(ttl),
			isOwner:   isOwner,
		})
	}
	writeCachedJSONResponse(w, r, etag, raw)
}

// writeServerCachedNoStoreEndpoint accelerates heavy endpoints (such as /api/v1/bootstrap and
// /api/v1/state) by caching pre-marshaled JSON envelopes strictly in server RAM while preserving
// `Cache-Control: no-store` on the wire so auth/session payloads are never written to browser or
// proxy HTTP caches.
func (s *Server) writeServerCachedNoStoreEndpoint(
	w http.ResponseWriter,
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
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(hit.raw)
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
	if ttl > 0 && s.respCache != nil {
		s.respCache.Set(cacheKey, respCacheEntry{
			raw:       raw,
			version:   ver,
			expiresAt: time.Now().Add(ttl),
			isOwner:   isOwner,
		})
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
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
