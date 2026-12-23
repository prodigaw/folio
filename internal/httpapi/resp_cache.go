package httpapi

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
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
	ownerRespCacheMaxBytes     = 24 << 20 // 24 MiB RAM budget
	demoRespCacheMaxBytes      = 16 << 20 // 16 MiB RAM budget
	respCacheMaxEntryBytes     = 2 << 20  // 2 MiB max single cached payload
	respCacheMinGzipBytes      = 1024
	respCacheDropRawThreshold  = 32 * 1024 // keep only pre-gzipped bytes above 32 KiB
	respCacheSFTimeout         = 25 * time.Second
)

type respCacheEntry struct {
	raw          []byte
	gz           []byte
	rawLen       int
	byteSize     int
	etag         string
	version      int64
	expiresAt    time.Time
	lastUsedUnix atomic.Int64
	isOwner      bool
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

func gunzipBytes(gz []byte, expectedLen int) ([]byte, error) {
	gr, err := gzip.NewReader(bytes.NewReader(gz))
	if err != nil {
		return nil, err
	}
	defer gr.Close()
	var buf bytes.Buffer
	if expectedLen > 0 && expectedLen <= 32<<20 {
		buf.Grow(expectedLen)
	}
	if _, err := io.Copy(&buf, io.LimitReader(gr, 32<<20)); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// responseCache caches pre-marshaled JSON envelopes and their weak ETags in memory
// for heavy read-only endpoints so repeat/conditional GETs avoid DB queries, recomputation,
// and JSON re-serialization. Entries are strictly partitioned by identity mode in their key
// and bounded by both entry count and total byte size with LRU eviction.
type responseCache struct {
	mu         sync.RWMutex
	entries    map[string]*respCacheEntry
	maxSize    int
	maxBytes   int
	totalBytes int
	sf         singleflight.Group
}

func newResponseCache(maxSize int, maxBytes ...int) *responseCache {
	if maxSize <= 0 {
		maxSize = defaultRespCacheMaxEntries
	}
	byteBudget := ownerRespCacheMaxBytes
	if len(maxBytes) > 0 && maxBytes[0] > 0 {
		byteBudget = maxBytes[0]
	}
	return &responseCache{
		entries:  make(map[string]*respCacheEntry, 64),
		maxSize:  maxSize,
		maxBytes: byteBudget,
	}
}

func (c *responseCache) Get(key string, version int64) (*respCacheEntry, bool) {
	if c == nil {
		return nil, false
	}
	now := time.Now()
	c.mu.RLock()
	e, ok := c.entries[key]
	c.mu.RUnlock()
	if !ok || e.version != version || now.After(e.expiresAt) {
		return nil, false
	}
	e.lastUsedUnix.Store(now.UnixNano())
	return e, true
}

func (c *responseCache) Set(key string, ent *respCacheEntry) {
	if c == nil || ent == nil {
		return
	}
	if ent.rawLen == 0 {
		ent.rawLen = len(ent.raw)
	}
	// Above 32 KiB, keep only the pre-gzipped payload (~70% RAM reduction on 1GB VPS)
	// and decompress lazily only for rare non-gzip clients.
	if len(ent.gz) > 0 && len(ent.raw) > respCacheDropRawThreshold {
		ent.raw = nil
	}
	ent.byteSize = len(ent.raw) + len(ent.gz) + len(key) + len(ent.etag) + 128
	if ent.byteSize > respCacheMaxEntryBytes {
		return
	}
	now := time.Now()
	ent.lastUsedUnix.Store(now.UnixNano())

	c.mu.Lock()
	if prev, ok := c.entries[key]; ok {
		c.totalBytes -= prev.byteSize
		if c.totalBytes < 0 {
			c.totalBytes = 0
		}
	}
	// First sweep expired entries when approaching either entry or byte cap.
	if len(c.entries) >= c.maxSize || c.totalBytes+ent.byteSize > c.maxBytes {
		for k, v := range c.entries {
			if now.After(v.expiresAt) {
				c.totalBytes -= v.byteSize
				delete(c.entries, k)
			}
		}
		if c.totalBytes < 0 {
			c.totalBytes = 0
		}
	}
	// Evict least-recently-used entries until both count and byte budget are satisfied.
	for (len(c.entries) >= c.maxSize || c.totalBytes+ent.byteSize > c.maxBytes) && len(c.entries) > 0 {
		var oldestKey string
		var oldestUsed int64
		for k, v := range c.entries {
			u := v.lastUsedUnix.Load()
			if oldestKey == "" || u < oldestUsed {
				oldestKey = k
				oldestUsed = u
			}
		}
		if oldestKey == "" {
			break
		}
		c.totalBytes -= c.entries[oldestKey].byteSize
		if c.totalBytes < 0 {
			c.totalBytes = 0
		}
		delete(c.entries, oldestKey)
	}
	c.entries[key] = ent
	c.totalBytes += ent.byteSize
	c.mu.Unlock()
}

// Delete removes a single entry from this cache partition.
func (c *responseCache) Delete(key string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	if prev, ok := c.entries[key]; ok {
		c.totalBytes -= prev.byteSize
		if c.totalBytes < 0 {
			c.totalBytes = 0
		}
		delete(c.entries, key)
	}
	c.mu.Unlock()
}

// InvalidateAll purges all cached entries in this cache partition.
func (c *responseCache) InvalidateAll() {
	if c == nil {
		return
	}
	c.mu.Lock()
	clear(c.entries)
	c.totalBytes = 0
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

func writePayloadMaybeGzip(w http.ResponseWriter, r *http.Request, raw, gz []byte, rawLen int) bool {
	if r != nil && r.Method != http.MethodHead && len(gz) > 0 && acceptsEncoding(r, "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Length", strconv.Itoa(len(gz)))
		ensureVaryAcceptEncoding(w)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(gz)
		return true
	}
	if r != nil && r.Method == http.MethodHead {
		if rawLen <= 0 {
			rawLen = len(raw)
		}
		if rawLen > 0 {
			w.Header().Set("Content-Length", strconv.Itoa(rawLen))
		}
		w.WriteHeader(http.StatusOK)
		return true
	}
	if len(raw) == 0 && len(gz) > 0 {
		unzipped, err := gunzipBytes(gz, rawLen)
		if err != nil {
			return false
		}
		raw = unzipped
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(raw)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
	return true
}

func writeCachedJSONResponse(w http.ResponseWriter, r *http.Request, etag string, raw, gz []byte, rawLen int) bool {
	if r != nil && etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "private, no-cache")
		w.Header().Add("Vary", "Cookie")
		w.Header().Add("Vary", "Authorization")
		w.Header().Set("ETag", etag)
		w.WriteHeader(http.StatusNotModified)
		return true
	}
	// Materialize plain bytes before writing response headers when gzip fallback is needed
	// so a corrupt cached gzip payload never emits an empty HTTP 200.
	if len(raw) == 0 && len(gz) > 0 && (r == nil || (r.Method != http.MethodHead && !acceptsEncoding(r, "gzip"))) {
		unzipped, err := gunzipBytes(gz, rawLen)
		if err != nil {
			return false
		}
		raw = unzipped
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Add("Vary", "Cookie")
	w.Header().Add("Vary", "Authorization")
	w.Header().Set("ETag", etag)
	return writePayloadMaybeGzip(w, r, raw, gz, rawLen)
}

// writeCachedEndpoint serves a private, identity-scoped, ETag-enabled JSON response backed by
// Server.respCache using the default portfolio CacheVersion.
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
	s.writeCachedEndpointVersioned(w, r, cacheKey, etagScope, ttl, ver, isOwner, skipCache, func(context.Context) (any, error) {
		return computeFn()
	}, onErr)
}

// writeCachedEndpointVersioned serves a private, identity-scoped, ETag-enabled JSON response
// keyed by an explicit version generation (e.g., 0 for market data, LedgerVersion for tax lots,
// PositionVersion for held-symbol insights, or CacheVersion for live mark-to-market views).
// Shared singleflight calls execute under a detached bounded context so one disconnecting
// caller never poisons sibling callers or caches degraded partial payloads.
func (s *Server) writeCachedEndpointVersioned(
	w http.ResponseWriter,
	r *http.Request,
	cacheKey string,
	etagScope string,
	ttl time.Duration,
	ver int64,
	isOwner bool,
	skipCache bool,
	computeFn func(ctx context.Context) (any, error),
	onErr func(error),
) {
	cache := s.respCacheFor(isOwner)
	if !skipCache && ttl > 0 && cache != nil {
		if hit, ok := cache.Get(cacheKey, ver); ok {
			if writeCachedJSONResponse(w, r, hit.etag, hit.raw, hit.gz, hit.rawLen) {
				return
			}
			cache.Delete(cacheKey)
		}
	}

	type computedResp struct {
		raw       []byte
		gz        []byte
		rawLen    int
		etag      string
		cacheable bool
		fallback  any
	}
	build := func(ctx context.Context) (computedResp, error) {
		data, err := computeFn(ctx)
		if err != nil {
			return computedResp{}, err
		}
		if ctx.Err() != nil {
			return computedResp{}, ctx.Err()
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
		rawLen := len(raw)
		var etag string
		var gz []byte
		if cacheable {
			etag = computeWeakETag(etagScope, raw)
			gz = precompressGzip(raw)
			cache.Set(cacheKey, &respCacheEntry{
				raw:       raw,
				gz:        gz,
				rawLen:    rawLen,
				etag:      etag,
				version:   ver,
				expiresAt: time.Now().Add(ttl),
				isOwner:   isOwner,
			})
		}
		return computedResp{raw: raw, gz: gz, rawLen: rawLen, etag: etag, cacheable: cacheable}, nil
	}

	var res computedResp
	var err error
	if !skipCache && ttl > 0 && cache != nil {
		sfKey := fmt.Sprintf("c:%d:%s", ver, cacheKey)
		ch := cache.sf.DoChan(sfKey, func() (any, error) {
			if hit, ok := cache.Get(cacheKey, ver); ok {
				return computedResp{raw: hit.raw, gz: hit.gz, rawLen: hit.rawLen, etag: hit.etag, cacheable: true}, nil
			}
			baseCtx, ok := s.beginBGTask()
			if !ok {
				return computedResp{}, context.Canceled
			}
			defer s.endBGTask()
			sfCtx, cancel := context.WithTimeout(baseCtx, respCacheSFTimeout)
			defer cancel()
			return build(sfCtx)
		})
		var reqDone <-chan struct{}
		if r != nil {
			reqDone = r.Context().Done()
		}
		select {
		case rslt := <-ch:
			if rslt.Err != nil {
				err = rslt.Err
			} else {
				res = rslt.Val.(computedResp)
			}
		case <-reqDone:
			return
		}
	} else {
		reqCtx := context.Background()
		if r != nil {
			reqCtx = r.Context()
		}
		res, err = build(reqCtx)
	}
	if err != nil {
		if r != nil && r.Context().Err() != nil && errors.Is(err, context.Canceled) {
			return
		}
		if onErr != nil {
			onErr(err)
		}
		return
	}
	if res.raw == nil && len(res.gz) == 0 {
		WriteOK(w, http.StatusOK, res.fallback)
		return
	}
	if !res.cacheable {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		if !writePayloadMaybeGzip(w, r, res.raw, res.gz, res.rawLen) {
			WriteError(w, http.StatusInternalServerError, "cache_decode_error", "缓存解压失败，请重试")
		}
		return
	}
	if !writeCachedJSONResponse(w, r, res.etag, res.raw, res.gz, res.rawLen) {
		WriteError(w, http.StatusInternalServerError, "cache_decode_error", "缓存解压失败，请重试")
	}
}

func (s *Server) writeServerCachedNoStoreEndpointVersioned(
	w http.ResponseWriter,
	r *http.Request,
	cacheKey string,
	ttl time.Duration,
	ver int64,
	isOwner bool,
	computeFn func(ctx context.Context) (any, error),
	onErr func(error),
) {
	cache := s.respCacheFor(isOwner)
	if ttl > 0 && cache != nil {
		if hit, ok := cache.Get(cacheKey, ver); ok {
			raw := hit.raw
			if len(raw) == 0 && len(hit.gz) > 0 && (r == nil || (r.Method != http.MethodHead && !acceptsEncoding(r, "gzip"))) {
				if unzipped, uErr := gunzipBytes(hit.gz, hit.rawLen); uErr == nil {
					raw = unzipped
				} else {
					cache.Delete(cacheKey)
					goto computeFresh
				}
			}
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			writePayloadMaybeGzip(w, r, raw, hit.gz, hit.rawLen)
			return
		}
	}
computeFresh:

	type computedNoStore struct {
		raw      []byte
		gz       []byte
		rawLen   int
		fallback any
	}
	build := func(ctx context.Context) (computedNoStore, error) {
		data, err := computeFn(ctx)
		if err != nil {
			return computedNoStore{}, err
		}
		if ctx.Err() != nil {
			return computedNoStore{}, ctx.Err()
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
		rawLen := len(raw)
		var gz []byte
		if cacheable {
			gz = precompressGzip(raw)
			cache.Set(cacheKey, &respCacheEntry{
				raw:       raw,
				gz:        gz,
				rawLen:    rawLen,
				version:   ver,
				expiresAt: time.Now().Add(ttl),
				isOwner:   isOwner,
			})
		}
		return computedNoStore{raw: raw, gz: gz, rawLen: rawLen}, nil
	}

	var res computedNoStore
	var err error
	if ttl > 0 && cache != nil {
		sfKey := fmt.Sprintf("ns:%d:%s", ver, cacheKey)
		ch := cache.sf.DoChan(sfKey, func() (any, error) {
			if hit, ok := cache.Get(cacheKey, ver); ok {
				return computedNoStore{raw: hit.raw, gz: hit.gz, rawLen: hit.rawLen}, nil
			}
			baseCtx, ok := s.beginBGTask()
			if !ok {
				return computedNoStore{}, context.Canceled
			}
			defer s.endBGTask()
			sfCtx, cancel := context.WithTimeout(baseCtx, respCacheSFTimeout)
			defer cancel()
			return build(sfCtx)
		})
		var reqDone <-chan struct{}
		if r != nil {
			reqDone = r.Context().Done()
		}
		select {
		case rslt := <-ch:
			if rslt.Err != nil {
				err = rslt.Err
			} else {
				res = rslt.Val.(computedNoStore)
			}
		case <-reqDone:
			return
		}
	} else {
		reqCtx := context.Background()
		if r != nil {
			reqCtx = r.Context()
		}
		res, err = build(reqCtx)
	}
	if err != nil {
		if r != nil && r.Context().Err() != nil && errors.Is(err, context.Canceled) {
			return
		}
		if onErr != nil {
			onErr(err)
		}
		return
	}
	if res.raw == nil && len(res.gz) == 0 {
		WriteOK(w, http.StatusOK, res.fallback)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if !writePayloadMaybeGzip(w, r, res.raw, res.gz, res.rawLen) {
		WriteError(w, http.StatusInternalServerError, "cache_decode_error", "缓存解压失败，请重试")
	}
}

// writeServerCachedMarkdownEndpointVersioned caches pre-rendered AI Markdown responses in the
// server-side identity-scoped cache (no-store on wire, singleflight-coalesced, pre-gzipped).
func (s *Server) writeServerCachedMarkdownEndpointVersioned(
	w http.ResponseWriter,
	r *http.Request,
	cacheKey string,
	ttl time.Duration,
	ver int64,
	isOwner bool,
	computeFn func(ctx context.Context) (string, error),
	onErr func(error),
) {
	cache := s.respCacheFor(isOwner)
	if ttl > 0 && cache != nil {
		if hit, ok := cache.Get(cacheKey, ver); ok {
			raw := hit.raw
			if len(raw) == 0 && len(hit.gz) > 0 && (r == nil || (r.Method != http.MethodHead && !acceptsEncoding(r, "gzip"))) {
				if unzipped, uErr := gunzipBytes(hit.gz, hit.rawLen); uErr == nil {
					raw = unzipped
				} else {
					cache.Delete(cacheKey)
					goto computeFreshMD
				}
			}
			w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			writePayloadMaybeGzip(w, r, raw, hit.gz, hit.rawLen)
			return
		}
	}
computeFreshMD:

	type computedMD struct {
		raw    []byte
		gz     []byte
		rawLen int
	}
	build := func(ctx context.Context) (computedMD, error) {
		md, err := computeFn(ctx)
		if err != nil {
			return computedMD{}, err
		}
		if ctx.Err() != nil {
			return computedMD{}, ctx.Err()
		}
		raw := []byte(md)
		rawLen := len(raw)
		var gz []byte
		if ttl > 0 && cache != nil {
			gz = precompressGzip(raw)
			cache.Set(cacheKey, &respCacheEntry{
				raw:       raw,
				gz:        gz,
				rawLen:    rawLen,
				version:   ver,
				expiresAt: time.Now().Add(ttl),
				isOwner:   isOwner,
			})
		}
		return computedMD{raw: raw, gz: gz, rawLen: rawLen}, nil
	}

	var res computedMD
	var err error
	if ttl > 0 && cache != nil {
		sfKey := fmt.Sprintf("md:%d:%s", ver, cacheKey)
		ch := cache.sf.DoChan(sfKey, func() (any, error) {
			if hit, ok := cache.Get(cacheKey, ver); ok {
				return computedMD{raw: hit.raw, gz: hit.gz, rawLen: hit.rawLen}, nil
			}
			baseCtx, ok := s.beginBGTask()
			if !ok {
				return computedMD{}, context.Canceled
			}
			defer s.endBGTask()
			sfCtx, cancel := context.WithTimeout(baseCtx, respCacheSFTimeout)
			defer cancel()
			return build(sfCtx)
		})
		var reqDone <-chan struct{}
		if r != nil {
			reqDone = r.Context().Done()
		}
		select {
		case rslt := <-ch:
			if rslt.Err != nil {
				err = rslt.Err
			} else {
				res = rslt.Val.(computedMD)
			}
		case <-reqDone:
			return
		}
	} else {
		reqCtx := context.Background()
		if r != nil {
			reqCtx = r.Context()
		}
		res, err = build(reqCtx)
	}
	if err != nil {
		if r != nil && r.Context().Err() != nil && errors.Is(err, context.Canceled) {
			return
		}
		if onErr != nil {
			onErr(err)
		}
		return
	}
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if !writePayloadMaybeGzip(w, r, res.raw, res.gz, res.rawLen) {
		WriteError(w, http.StatusInternalServerError, "cache_decode_error", "缓存解压失败，请重试")
	}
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
