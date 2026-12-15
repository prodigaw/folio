package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"folio/internal/domain"
	"folio/internal/security"
)

const (
	logoCacheTTL      = 30 * 24 * time.Hour
	logoMissTTL       = 6 * time.Hour
	logoMaxBodyBytes  = 512 * 1024
	logoFetchTimeout  = 6 * time.Second
	logoDiskMaxFiles  = 1000
	logoDiskMaxBytes  = 50 << 20
	logoMaxDimension  = 1024
	logoMaxPixels     = 512 * 512
	logoMaxMissCache  = 1024
	logoPruneInterval = 20
	logoRAMMaxEntries = 128
	logoRAMMaxBytes   = 4 << 20 // 4 MiB in-memory LRU cache for hot logos
)

var validLogoSymbolRe = regexp.MustCompile(`^[A-Z0-9][A-Z0-9.-]{0,9}$`)

var defaultLogoSources = []string{
	"https://financialmodelingprep.com/image-stock/%s.png",
	"https://api.elbstream.com/logos/symbol/%s",
	"https://raw.githubusercontent.com/nvstly/icons/main/ticker_icons/%s.png",
}

type logoInflightCall struct {
	done chan struct{}
	data []byte
	ct   string
	etag string
	ok   bool
}

type logoRAMEntry struct {
	data         []byte
	ct           string
	etag         string
	cachedAt     time.Time
	lastUsedUnix atomic.Int64
	byteSize     int
}

type logoProxy struct {
	client      *http.Client
	sources     []string
	fetchSem    chan struct{}
	missLimiter *security.RequestRateLimiter
	mu          sync.Mutex
	misses      map[string]time.Time
	inflight    map[string]*logoInflightCall
	ramMu       sync.RWMutex
	ram         map[string]*logoRAMEntry
	ramBytes    int
	writes      atomic.Uint64
	pruning     atomic.Bool
}

func newLogoProxy() *logoProxy {
	client := security.NewSSRFProtectedHTTPClient(logoFetchTimeout)
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 3 {
			return errors.New("too many redirects")
		}
		if req.URL == nil || !strings.EqualFold(req.URL.Scheme, "https") {
			return errors.New("non-https redirect rejected")
		}
		_, err := security.ValidateSafeExternalURL(req.URL.String())
		return err
	}
	return &logoProxy{
		client:      client,
		sources:     append([]string(nil), defaultLogoSources...),
		fetchSem:    make(chan struct{}, 4),
		missLimiter: security.NewRequestRateLimiter(120, time.Minute, 1024),
		misses:      map[string]time.Time{},
		inflight:    map[string]*logoInflightCall{},
		ram:         map[string]*logoRAMEntry{},
	}
}

func computeLogoETag(data []byte) string {
	sum := sha256.Sum256(data)
	return `"` + hex.EncodeToString(sum[:8]) + `"`
}

func (lp *logoProxy) getRAM(key string) ([]byte, string, string, bool) {
	if lp == nil {
		return nil, "", "", false
	}
	lp.ramMu.RLock()
	ent, ok := lp.ram[key]
	lp.ramMu.RUnlock()
	if !ok || time.Since(ent.cachedAt) > logoCacheTTL {
		return nil, "", "", false
	}
	ent.lastUsedUnix.Store(time.Now().UnixNano())
	return ent.data, ent.ct, ent.etag, true
}

func (lp *logoProxy) putRAM(key string, data []byte, ct, etag string) {
	if lp == nil || len(data) == 0 || len(data) > logoMaxBodyBytes {
		return
	}
	sz := len(data) + len(key) + len(ct) + len(etag) + 96
	now := time.Now()
	ent := &logoRAMEntry{
		data:     data,
		ct:       ct,
		etag:     etag,
		cachedAt: now,
		byteSize: sz,
	}
	ent.lastUsedUnix.Store(now.UnixNano())
	lp.ramMu.Lock()
	if lp.ram == nil {
		lp.ram = map[string]*logoRAMEntry{}
	}
	if prev, ok := lp.ram[key]; ok {
		lp.ramBytes -= prev.byteSize
		if lp.ramBytes < 0 {
			lp.ramBytes = 0
		}
	}
	for (len(lp.ram) >= logoRAMMaxEntries || lp.ramBytes+sz > logoRAMMaxBytes) && len(lp.ram) > 0 {
		var oldestKey string
		var oldestUsed int64
		for k, v := range lp.ram {
			u := v.lastUsedUnix.Load()
			if oldestKey == "" || u < oldestUsed {
				oldestKey = k
				oldestUsed = u
			}
		}
		if oldestKey == "" {
			break
		}
		lp.ramBytes -= lp.ram[oldestKey].byteSize
		if lp.ramBytes < 0 {
			lp.ramBytes = 0
		}
		delete(lp.ram, oldestKey)
	}
	lp.ram[key] = ent
	lp.ramBytes += sz
	lp.ramMu.Unlock()
}

func normalizeLogoSymbol(raw string) (string, bool) {
	s := strings.ToUpper(strings.TrimSpace(raw))
	s = strings.TrimSuffix(s, ".PNG")
	s = strings.TrimSuffix(s, ".WEBP")
	s = strings.TrimSuffix(s, ".JPG")
	if !validLogoSymbolRe.MatchString(s) || strings.Contains(s, "..") {
		return "", false
	}
	return s, true
}

func logoExtForContentType(ct string) (string, string, bool) {
	base := strings.ToLower(strings.TrimSpace(strings.Split(ct, ";")[0]))
	switch base {
	case "image/png":
		return ".png", "image/png", true
	case "image/jpeg":
		return ".jpg", "image/jpeg", true
	case "image/webp":
		return ".webp", "image/webp", true
	default:
		return "", "", false
	}
}

func (s *Server) logoCacheDir() string {
	dataDir := "data"
	if s.cfgMgr != nil {
		if d := strings.TrimSpace(s.cfgMgr.Snapshot().App.DataDir); d != "" {
			dataDir = d
		}
	}
	return filepath.Join(dataDir, "logos")
}

func readCachedLogo(cacheDir, sym string) ([]byte, string, bool) {
	candidates := []struct {
		ext string
		ct  string
	}{
		{".png", "image/png"},
		{".webp", "image/webp"},
		{".jpg", "image/jpeg"},
	}
	now := time.Now()
	for _, c := range candidates {
		path := filepath.Join(cacheDir, sym+c.ext)
		info, err := os.Stat(path)
		if err != nil || info.IsDir() || info.Size() == 0 {
			continue
		}
		if now.Sub(info.ModTime()) > logoCacheTTL {
			continue
		}
		data, err := os.ReadFile(path)
		if err == nil && len(data) > 0 {
			return data, c.ct, true
		}
	}
	return nil, "", false
}

func writeCachedLogo(cacheDir, sym, ext string, data []byte) {
	if err := os.MkdirAll(cacheDir, 0o700); err != nil {
		return
	}
	// Clean any older format for the same symbol
	for _, oldExt := range []string{".png", ".webp", ".jpg"} {
		if oldExt != ext {
			_ = os.Remove(filepath.Join(cacheDir, sym+oldExt))
		}
	}
	target := filepath.Join(cacheDir, sym+ext)
	tmp := fmt.Sprintf("%s.%d.tmp", target, time.Now().UnixNano())
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		_ = os.Remove(tmp)
		return
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		return
	}
}

func pruneLogoCache(cacheDir string, maxFiles int, maxBytes int64) {
	entries, err := os.ReadDir(cacheDir)
	if err != nil {
		return
	}
	type fileMeta struct {
		path    string
		size    int64
		modTime time.Time
	}
	now := time.Now()
	var items []fileMeta
	var totalBytes int64
	for _, ent := range entries {
		if ent.IsDir() {
			continue
		}
		info, err := ent.Info()
		if err != nil {
			continue
		}
		full := filepath.Join(cacheDir, ent.Name())
		if now.Sub(info.ModTime()) > logoCacheTTL {
			_ = os.Remove(full)
			continue
		}
		items = append(items, fileMeta{path: full, size: info.Size(), modTime: info.ModTime()})
		totalBytes += info.Size()
	}
	remaining := len(items)
	if remaining <= maxFiles && totalBytes <= maxBytes {
		return
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].modTime.Before(items[j].modTime)
	})
	for _, it := range items {
		if remaining <= maxFiles && totalBytes <= maxBytes {
			break
		}
		if err := os.Remove(it.path); err == nil {
			totalBytes -= it.size
			remaining--
		}
	}
}

// normalizeLogoVisibility detects pure white-on-transparent monochrome PNG logos
// (e.g. QQQ, MRVL from upstream providers) that would be invisible on a light badge plate,
// and recolors the monochrome ink to crisp deep slate (#0F172A) while preserving exact alpha anti-aliasing.
func normalizeLogoVisibility(data []byte, ct string) []byte {
	if ct != "image/png" {
		return data
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > logoMaxDimension || cfg.Height > logoMaxDimension || int64(cfg.Width)*int64(cfg.Height) > logoMaxPixels {
		return data
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return data
	}
	bounds := img.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	total := w * h
	if total <= 0 {
		return data
	}

	opaque := 0
	white := 0
	var lumSum float64
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			c := color.NRGBAModel.Convert(img.At(x, y)).(color.NRGBA)
			if c.A <= 30 {
				continue
			}
			opaque++
			if c.R > 220 && c.G > 220 && c.B > 220 {
				white++
			}
			lumSum += 0.299*float64(c.R) + 0.587*float64(c.G) + 0.114*float64(c.B)
		}
	}
	if opaque == 0 {
		return data
	}
	transRatio := float64(total-opaque) / float64(total)
	whiteRatio := float64(white) / float64(opaque)
	avgLum := lumSum / float64(opaque)
	if transRatio <= 0.10 || whiteRatio <= 0.85 || avgLum <= 225 {
		return data
	}

	out := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := color.NRGBAModel.Convert(img.At(bounds.Min.X+x, bounds.Min.Y+y)).(color.NRGBA)
			if c.A == 0 {
				continue
			}
			r := 15 + int(255-c.R)/2
			g := 23 + int(255-c.G)/2
			b := 42 + int(255-c.B)/2
			if r > 255 {
				r = 255
			}
			if g > 255 {
				g = 255
			}
			if b > 255 {
				b = 255
			}
			out.SetNRGBA(x, y, color.NRGBA{R: uint8(r), G: uint8(g), B: uint8(b), A: c.A})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, out); err != nil {
		return data
	}
	return buf.Bytes()
}

func (lp *logoProxy) fetchUpstream(ctx context.Context, sym string) ([]byte, string, string, bool) {
	for _, tmpl := range lp.sources {
		reqURL := fmt.Sprintf(tmpl, sym)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", "FolioWorkstation/4.0")
		req.Header.Set("Accept", "image/png,image/webp,image/jpeg,*/*;q=0.5")

		resp, err := lp.client.Do(req)
		if err != nil {
			continue
		}
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, logoMaxBodyBytes+1))
		_ = resp.Body.Close()
		if readErr != nil || resp.StatusCode != http.StatusOK {
			continue
		}
		if len(data) < 64 || len(data) > logoMaxBodyBytes {
			continue
		}
		detected := http.DetectContentType(data)
		ext, canonicalCT, ok := logoExtForContentType(detected)
		if !ok {
			continue
		}
		data = normalizeLogoVisibility(data, canonicalCT)
		return data, canonicalCT, ext, true
	}
	return nil, "", "", false
}

func (s *Server) resolveLogo(ctx context.Context, sym string, allowUpstream bool, clientIP string) ([]byte, string, string, bool, bool) {
	cacheDir := s.logoCacheDir()
	ramKey := cacheDir + "|" + sym
	if s.logos != nil {
		if data, ct, etag, ok := s.logos.getRAM(ramKey); ok {
			return data, ct, etag, true, false
		}
		s.logos.mu.Lock()
		missAt, isMiss := s.logos.misses[sym]
		s.logos.mu.Unlock()
		if isMiss && time.Since(missAt) < logoMissTTL {
			return nil, "", "", false, false
		}
	}
	if data, ct, ok := readCachedLogo(cacheDir, sym); ok {
		etag := computeLogoETag(data)
		if s.logos != nil {
			s.logos.putRAM(ramKey, data, ct, etag)
		}
		return data, ct, etag, true, false
	}
	if !allowUpstream {
		return nil, "", "", false, false
	}

	lp := s.logos
	if lp == nil {
		return nil, "", "", false, false
	}

	lp.mu.Lock()
	if missAt, ok := lp.misses[sym]; ok && time.Since(missAt) < logoMissTTL {
		lp.mu.Unlock()
		return nil, "", "", false, false
	}
	if call, waiting := lp.inflight[sym]; waiting {
		lp.mu.Unlock()
		select {
		case <-call.done:
			return call.data, call.ct, call.etag, call.ok, false
		case <-ctx.Done():
			return nil, "", "", false, false
		}
	}
	if lp.missLimiter != nil {
		if allowed, _ := lp.missLimiter.AllowAndRecord(clientIP); !allowed {
			lp.mu.Unlock()
			return nil, "", "", false, true
		}
	}
	call := &logoInflightCall{done: make(chan struct{})}
	lp.inflight[sym] = call
	lp.mu.Unlock()

	// Decouple upstream fetch & semaphore wait from caller 1's request context so
	// an aborted tab/prefetch never poisons waiting siblings with a cached 404.
	runFetch := func(parentCtx context.Context) {
		var data []byte
		var ct, ext, etag string
		var ok bool
		acquired := false
		if lp.fetchSem != nil {
			select {
			case lp.fetchSem <- struct{}{}:
				acquired = true
			case <-parentCtx.Done():
			}
		} else {
			acquired = true
		}
		if acquired {
			if lp.fetchSem != nil {
				defer func() { <-lp.fetchSem }()
			}
			fetchCtx, cancel := context.WithTimeout(parentCtx, logoFetchTimeout*time.Duration(len(lp.sources)+1))
			data, ct, ext, ok = lp.fetchUpstream(fetchCtx, sym)
			cancel()
			if ok {
				etag = computeLogoETag(data)
				writeCachedLogo(cacheDir, sym, ext, data)
				lp.putRAM(ramKey, data, ct, etag)
				if lp.writes.Add(1)%logoPruneInterval == 0 && lp.pruning.CompareAndSwap(false, true) {
					s.goBackground("logo-cache-prune", func(context.Context) {
						defer lp.pruning.Store(false)
						pruneLogoCache(cacheDir, logoDiskMaxFiles, logoDiskMaxBytes)
					})
				}
			}
		}
		lp.mu.Lock()
		call.data = data
		call.ct = ct
		call.etag = etag
		call.ok = ok
		if ok {
			delete(lp.misses, sym)
		} else if acquired && parentCtx.Err() == nil {
			now := time.Now()
			for k, ts := range lp.misses {
				if now.Sub(ts) >= logoMissTTL {
					delete(lp.misses, k)
				}
			}
			for len(lp.misses) >= logoMaxMissCache {
				var oldestKey string
				var oldestAt time.Time
				for k, ts := range lp.misses {
					if oldestKey == "" || ts.Before(oldestAt) {
						oldestKey = k
						oldestAt = ts
					}
				}
				if oldestKey == "" {
					break
				}
				delete(lp.misses, oldestKey)
			}
			lp.misses[sym] = now
		}
		delete(lp.inflight, sym)
		close(call.done)
		lp.mu.Unlock()
	}

	if !s.goBackground("logo-fetch", runFetch) {
		lp.mu.Lock()
		delete(lp.inflight, sym)
		close(call.done)
		lp.mu.Unlock()
		return nil, "", "", false, false
	}

	select {
	case <-call.done:
		return call.data, call.ct, call.etag, call.ok, false
	case <-ctx.Done():
		return nil, "", "", false, false
	}
}

func (s *Server) handleLogo(w http.ResponseWriter, r *http.Request) {
	sym, ok := normalizeLogoSymbol(r.PathValue("symbol"))
	if !ok {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", "无效的股票代码")
		return
	}
	id := GetIdentity(r)
	isPublicCatalog := (s.demoSvc != nil && s.demoSvc.SymbolAllowedInDemo(sym)) || domain.IsKnownCatalogSymbol(sym)
	allowUpstream := true
	if id.IsDemo {
		allowUpstream = isPublicCatalog
		if !allowUpstream {
			// Prevent demo visitors from probing owner-cached private symbols on disk.
			w.Header().Set("Cache-Control", "private, max-age=3600")
			w.Header().Add("Vary", "Cookie")
			w.WriteHeader(http.StatusNotFound)
			return
		}
	}
	privateCache := id.AuthEnabled && !isPublicCatalog
	ip := ""
	if s.authSvc != nil {
		ip = s.authSvc.ClientIP(r)
	}
	data, ct, etag, found, rateLimited := s.resolveLogo(r.Context(), sym, allowUpstream, ip)
	if rateLimited {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Retry-After", "10")
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	if !found || len(data) == 0 {
		if privateCache {
			w.Header().Set("Cache-Control", "private, max-age=3600")
			w.Header().Add("Vary", "Cookie")
		} else {
			w.Header().Set("Cache-Control", "public, max-age=3600")
		}
		w.WriteHeader(http.StatusNotFound)
		return
	}

	if etag == "" {
		etag = computeLogoETag(data)
	}
	w.Header().Set("Content-Type", ct)
	if privateCache {
		// Non-catalog owner symbols must never be cached in shared CDN/proxy caches.
		w.Header().Set("Cache-Control", "private, max-age=604800")
		w.Header().Add("Vary", "Cookie")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400")
	}
	w.Header().Set("ETag", etag)
	w.Header().Set("X-Content-Type-Options", "nosniff")

	if etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, err := w.Write(data)
		if err != nil && !errors.Is(err, context.Canceled) {
			return
		}
	}
}
