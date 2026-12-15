package security

import (
	"encoding/json"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// cloudflareNets holds official Cloudflare IPv4 & IPv6 edge ranges so CF-Connecting-IP
// is only honored when traffic genuinely traversed Cloudflare (preventing direct-to-origin header spoofing).
var cloudflareNets []*net.IPNet

func init() {
	cfCIDRs := []string{
		"173.245.48.0/20",
		"103.21.244.0/22",
		"103.22.200.0/22",
		"103.31.4.0/22",
		"141.101.64.0/18",
		"108.162.192.0/18",
		"190.93.240.0/20",
		"188.114.96.0/20",
		"197.234.240.0/22",
		"198.41.128.0/17",
		"162.158.0.0/15",
		"104.16.0.0/13",
		"104.24.0.0/14",
		"172.64.0.0/13",
		"131.0.72.0/22",
		"2400:cb00::/32",
		"2606:4700::/32",
		"2803:f800::/32",
		"2405:b500::/32",
		"2405:8100::/32",
		"2a06:98c0::/29",
		"2c0f:f248::/32",
	}
	for _, raw := range cfCIDRs {
		if _, cidr, err := net.ParseCIDR(raw); err == nil {
			cloudflareNets = append(cloudflareNets, cidr)
		}
	}
}

func isCloudflareIP(ipStr string) bool {
	ip := net.ParseIP(strings.TrimSpace(ipStr))
	if ip == nil {
		return false
	}
	for _, n := range cloudflareNets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

var (
	trustedProxyCache sync.Map // map[string][]*net.IPNet
	loopbackProxyNets = []*net.IPNet{
		{IP: net.IPv4(127, 0, 0, 1), Mask: net.CIDRMask(32, 32)},
		{IP: net.IPv6loopback, Mask: net.CIDRMask(128, 128)},
	}
)

func parseTrustedProxies(trustedProxies []string) []*net.IPNet {
	n := len(trustedProxies)
	if n == 0 {
		return nil
	}
	// Fast zero-allocation path for the default local reverse-proxy pair ["127.0.0.1", "::1"].
	if n == 2 && trustedProxies[0] == "127.0.0.1" && trustedProxies[1] == "::1" {
		return loopbackProxyNets
	}
	var cacheKey string
	if n == 1 {
		cacheKey = trustedProxies[0]
	} else {
		cacheKey = strings.Join(trustedProxies, "\x00")
	}
	if cached, ok := trustedProxyCache.Load(cacheKey); ok {
		return cached.([]*net.IPNet)
	}
	nets := make([]*net.IPNet, 0, n)
	for _, raw := range trustedProxies {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if !strings.Contains(s, "/") {
			ip := net.ParseIP(s)
			if ip == nil {
				continue
			}
			bits := 32
			if ip.To4() == nil {
				bits = 128
			}
			nets = append(nets, &net.IPNet{IP: ip, Mask: net.CIDRMask(bits, bits)})
		} else if _, cidr, err := net.ParseCIDR(s); err == nil {
			nets = append(nets, cidr)
		}
	}
	trustedProxyCache.Store(cacheKey, nets)
	return nets
}

func ipInNets(ipStr string, nets []*net.IPNet) bool {
	ip := net.ParseIP(strings.TrimSpace(ipStr))
	if ip == nil {
		return false
	}
	for _, n := range nets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

func isValidNumericPort(port string) bool {
	if port == "" || len(port) > 5 {
		return false
	}
	n, err := strconv.Atoi(port)
	return err == nil && n >= 0 && n <= 65535
}

func stripZone(host string) string {
	if zone := strings.IndexByte(host, '%'); zone > 0 {
		return host[:zone]
	}
	return host
}

var ipv6Prefix64Mask = net.CIDRMask(64, 128)

func stripIPPortParsed(raw string) (string, net.IP) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	// Only strip :port when port is numeric AND host is a valid IP (v4 or v6).
	// This prevents non-IP keys like "owner:admin" or "mfa:12345" from being silently truncated.
	if host, port, err := net.SplitHostPort(s); err == nil && isValidNumericPort(port) {
		cand := stripZone(strings.Trim(host, "[]"))
		if cand != "" {
			if ip := net.ParseIP(cand); ip != nil {
				return cand, ip
			}
		}
	}
	unwrapped := stripZone(strings.Trim(s, "[]"))
	if unwrapped != "" {
		if ip := net.ParseIP(unwrapped); ip != nil {
			return unwrapped, ip
		}
	}
	return s, nil
}

func stripIPPort(raw string) string {
	clean, _ := stripIPPortParsed(raw)
	return clean
}

// NormalizeRateLimitKey normalizes IPv4 to canonical address and IPv6 to its /64 prefix
// so attackers rotating interface IDs inside a /64 cannot bypass per-IP rate limits.
func NormalizeRateLimitKey(ipStr string) string {
	clean, ip := stripIPPortParsed(ipStr)
	if clean == "" {
		return ""
	}
	if ip == nil {
		return clean
	}
	if ip4 := ip.To4(); ip4 != nil {
		return ip4.String()
	}
	masked := ip.Mask(ipv6Prefix64Mask)
	if masked == nil {
		return ip.String()
	}
	return masked.String() + "/64"
}

// IsTrustedProxy reports whether ipStr belongs to the configured trusted proxy list.
func IsTrustedProxy(ipStr string, trustedProxies []string) bool {
	if len(trustedProxies) == 0 {
		return false
	}
	return ipInNets(stripIPPort(ipStr), parseTrustedProxies(trustedProxies))
}

func rightmostUntrustedXFF(r *http.Request, trustedNets []*net.IPNet) string {
	if r == nil {
		return ""
	}
	var all []string
	for _, hdr := range r.Header.Values("X-Forwarded-For") {
		for _, part := range strings.Split(hdr, ",") {
			cand := stripIPPort(part)
			if ip := net.ParseIP(cand); ip != nil {
				if ip4 := ip.To4(); ip4 != nil {
					all = append(all, ip4.String())
				} else {
					all = append(all, ip.String())
				}
			}
		}
	}
	for i := len(all) - 1; i >= 0; i-- {
		if !ipInNets(all[i], trustedNets) {
			return all[i]
		}
	}
	if len(all) > 0 {
		return all[0]
	}
	return ""
}

// RemotePeerIP extracts the immediate TCP peer IP without port.
func RemotePeerIP(r *http.Request) string {
	if r == nil {
		return ""
	}
	return stripIPPort(r.RemoteAddr)
}

func rightmostForwardedValue(r *http.Request, header string) string {
	if r == nil {
		return ""
	}
	vals := r.Header.Values(header)
	for i := len(vals) - 1; i >= 0; i-- {
		parts := strings.Split(vals[i], ",")
		for j := len(parts) - 1; j >= 0; j-- {
			if s := strings.TrimSpace(parts[j]); s != "" {
				return s
			}
		}
	}
	return ""
}

// IsSecureRequest reports whether the request arrived over HTTPS directly or via a trusted reverse proxy.
func IsSecureRequest(r *http.Request, trustedProxies []string) bool {
	if r == nil {
		return false
	}
	if r.TLS != nil {
		return true
	}
	if len(trustedProxies) == 0 {
		return false
	}
	trustedNets := parseTrustedProxies(trustedProxies)
	peer := RemotePeerIP(r)
	if !ipInNets(peer, trustedNets) {
		return false
	}
	if xfp := strings.ToLower(rightmostForwardedValue(r, "X-Forwarded-Proto")); xfp == "https" {
		return true
	}
	if cfvRaw := strings.TrimSpace(r.Header.Get("CF-Visitor")); cfvRaw != "" {
		var cfv struct {
			Scheme string `json:"scheme"`
		}
		if json.Unmarshal([]byte(cfvRaw), &cfv) == nil && strings.EqualFold(strings.TrimSpace(cfv.Scheme), "https") {
			rightmost := rightmostUntrustedXFF(r, trustedNets)
			if isCloudflareIP(peer) || (rightmost != "" && isCloudflareIP(rightmost)) {
				return true
			}
		}
	}
	return false
}

// LoginRateLimiter implements a bounded sliding-window rate limiter per client IP
// (8 failures / 300s, max 1024 tracked IPs). Fixes legacy X-Forwarded-For & CF-Connecting-IP spoofing by
// ONLY trusting forwarded headers from explicitly configured trusted proxies and taking
// the rightmost untrusted hop!
type LoginRateLimiter struct {
	mu             sync.Mutex
	maxFailures    int
	window         time.Duration
	maxIPs         int
	trustedProxies []*net.IPNet
	failures       map[string][]time.Time
	inflight       map[string]int
}

func NewLoginRateLimiter(maxFailures int, window time.Duration, trustedProxies []string) *LoginRateLimiter {
	if maxFailures <= 0 {
		maxFailures = 8
	}
	if window <= 0 {
		window = 300 * time.Second
	}
	return &LoginRateLimiter{
		maxFailures:    maxFailures,
		window:         window,
		maxIPs:         1024,
		trustedProxies: parseTrustedProxies(trustedProxies),
		failures:       map[string][]time.Time{},
		inflight:       map[string]int{},
	}
}

func (l *LoginRateLimiter) isTrustedProxy(ipStr string) bool {
	return ipInNets(ipStr, l.trustedProxies)
}

// ClientIP resolves the authentic client IP.
func (l *LoginRateLimiter) ClientIP(r *http.Request) string {
	host := RemotePeerIP(r)
	if !l.isTrustedProxy(host) {
		return host
	}

	rightmostUntrusted := rightmostUntrustedXFF(r, l.trustedProxies)

	// Only honor CF-Connecting-IP if traffic genuinely came from a Cloudflare edge IP (or peer is Cloudflare),
	// preventing direct-to-VPS callers from spoofing CF-Connecting-IP to bypass rate limiting.
	if cf := stripIPPort(r.Header.Get("CF-Connecting-IP")); cf != "" {
		if ip := net.ParseIP(cf); ip != nil {
			if isCloudflareIP(host) || (rightmostUntrusted != "" && isCloudflareIP(rightmostUntrusted)) {
				if ip4 := ip.To4(); ip4 != nil {
					return ip4.String()
				}
				return ip.String()
			}
		}
	}

	if rightmostUntrusted != "" {
		return rightmostUntrusted
	}
	return host
}

// TryBeginAttempt atomically reserves an auth attempt slot (preventing concurrent burst bypass)
// and returns a finish callback to either record a failure or release the slot.
func (l *LoginRateLimiter) TryBeginAttempt(ip string) (func(failed bool), bool, int) {
	key := NormalizeRateLimitKey(ip)
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-l.window)
	list := pruneTimes(l.failures[key], cutoff)
	if len(list) == 0 {
		delete(l.failures, key)
	} else {
		l.failures[key] = list
	}
	if len(list)+l.inflight[key] >= l.maxFailures {
		retryAfter := 1
		if len(list) > 0 {
			retryAfter = int(l.window.Seconds() - now.Sub(list[0]).Seconds())
			if retryAfter < 1 {
				retryAfter = 1
			}
		}
		return nil, false, retryAfter
	}
	l.inflight[key]++
	var once sync.Once
	return func(failed bool) {
		once.Do(func() {
			l.mu.Lock()
			defer l.mu.Unlock()
			if l.inflight[key] <= 1 {
				delete(l.inflight, key)
			} else {
				l.inflight[key]--
			}
			if failed {
				l.recordFailureLocked(key, time.Now())
			}
		})
	}, true, 0
}

// Allow returns true if ip is allowed to attempt login, plus Retry-After seconds if blocked.
func (l *LoginRateLimiter) Allow(ip string) (bool, int) {
	key := NormalizeRateLimitKey(ip)
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-l.window)
	list := pruneTimes(l.failures[key], cutoff)
	if len(list) == 0 {
		delete(l.failures, key)
	} else {
		l.failures[key] = list
	}
	if len(list)+l.inflight[key] >= l.maxFailures {
		retryAfter := 1
		if len(list) > 0 {
			retryAfter = int(l.window.Seconds() - now.Sub(list[0]).Seconds())
			if retryAfter < 1 {
				retryAfter = 1
			}
		}
		return false, retryAfter
	}
	return true, 0
}

func (l *LoginRateLimiter) RecordFailure(ip string) {
	key := NormalizeRateLimitKey(ip)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.recordFailureLocked(key, time.Now())
}

func (l *LoginRateLimiter) recordFailureLocked(key string, now time.Time) {
	cutoff := now.Add(-l.window)
	if _, exists := l.failures[key]; !exists && len(l.failures) >= l.maxIPs {
		for k, v := range l.failures {
			pv := pruneTimes(v, cutoff)
			if len(pv) == 0 {
				delete(l.failures, k)
			} else {
				l.failures[k] = pv
			}
		}
		if len(l.failures) >= l.maxIPs {
			evictOldestBatch(l.failures, l.maxFailures, max(1, l.maxIPs/16))
		}
	}
	list := pruneTimes(l.failures[key], cutoff)
	list = append(list, now)
	l.failures[key] = list
}

func (l *LoginRateLimiter) Clear(ip string) {
	key := NormalizeRateLimitKey(ip)
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.failures, key)
}

// RequestRateLimiter is a bounded sliding-window per-IP request limiter for public/demo APIs.
type RequestRateLimiter struct {
	mu      sync.Mutex
	maxReqs int
	window  time.Duration
	maxIPs  int
	hits    map[string][]time.Time
}

func NewRequestRateLimiter(maxReqs int, window time.Duration, maxIPs int) *RequestRateLimiter {
	if maxReqs <= 0 {
		maxReqs = 180
	}
	if window <= 0 {
		window = time.Minute
	}
	if maxIPs <= 0 {
		maxIPs = 2048
	}
	return &RequestRateLimiter{
		maxReqs: maxReqs,
		window:  window,
		maxIPs:  maxIPs,
		hits:    map[string][]time.Time{},
	}
}

// AllowAndRecord atomically checks quota for ip and records the request if allowed.
func (l *RequestRateLimiter) AllowAndRecord(ip string) (bool, int) {
	return l.AllowAndRecordN(ip, 1)
}

// AllowAndRecordN atomically checks quota for ip and records cost request units if allowed.
func (l *RequestRateLimiter) AllowAndRecordN(ip string, cost int) (bool, int) {
	key := NormalizeRateLimitKey(ip)
	if key == "" {
		return true, 0
	}
	if cost < 1 {
		cost = 1
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-l.window)

	if _, exists := l.hits[key]; !exists && len(l.hits) >= l.maxIPs {
		for k, v := range l.hits {
			pv := pruneTimes(v, cutoff)
			if len(pv) == 0 {
				delete(l.hits, k)
			} else {
				l.hits[k] = pv
			}
		}
		if len(l.hits) >= l.maxIPs {
			evictOldestBatch(l.hits, l.maxReqs, max(1, l.maxIPs/16))
		}
	}

	list := pruneTimes(l.hits[key], cutoff)
	if len(list)+cost > l.maxReqs {
		if len(list) == 0 {
			delete(l.hits, key)
		} else {
			l.hits[key] = list
		}
		retryAfter := 1
		if len(list) > 0 {
			retryAfter = int(l.window.Seconds() - now.Sub(list[0]).Seconds())
			if retryAfter < 1 {
				retryAfter = 1
			}
		}
		return false, retryAfter
	}
	for i := 0; i < cost; i++ {
		list = append(list, now)
	}
	l.hits[key] = list
	return true, 0
}

// evictOldestBatch removes up to batch entries, preferring unblocked buckets with the oldest
// last-seen timestamp first, then falling back to oldest blocked buckets only if needed.
func evictOldestBatch(buckets map[string][]time.Time, blockThreshold, batch int) {
	if batch <= 0 || len(buckets) == 0 {
		return
	}
	type cand struct {
		key     string
		blocked bool
		last    time.Time
	}
	cands := make([]cand, 0, len(buckets))
	for k, ts := range buckets {
		if len(ts) == 0 {
			delete(buckets, k)
			batch--
			if batch == 0 {
				return
			}
			continue
		}
		cands = append(cands, cand{
			key:     k,
			blocked: len(ts) >= blockThreshold,
			last:    ts[len(ts)-1],
		})
	}
	if len(cands) == 0 {
		return
	}
	sort.Slice(cands, func(i, j int) bool {
		if cands[i].blocked != cands[j].blocked {
			return !cands[i].blocked
		}
		return cands[i].last.Before(cands[j].last)
	})
	if batch > len(cands) {
		batch = len(cands)
	}
	for i := 0; i < batch; i++ {
		delete(buckets, cands[i].key)
	}
}

func pruneTimes(ts []time.Time, cutoff time.Time) []time.Time {
	out := ts[:0]
	for _, t := range ts {
		if t.After(cutoff) {
			out = append(out, t)
		}
	}
	return out
}
