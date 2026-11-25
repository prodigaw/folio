package security

import (
	"net"
	"net/http"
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

func parseTrustedProxies(trustedProxies []string) []*net.IPNet {
	nets := make([]*net.IPNet, 0, len(trustedProxies))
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

// RemotePeerIP extracts the immediate TCP peer IP without port.
func RemotePeerIP(r *http.Request) string {
	if r == nil {
		return ""
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil {
		return strings.Trim(strings.TrimSpace(r.RemoteAddr), "[]")
	}
	return strings.Trim(host, "[]")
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
	peer := RemotePeerIP(r)
	if !ipInNets(peer, parseTrustedProxies(trustedProxies)) {
		return false
	}
	xfp := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")))
	if xfp == "https" {
		return true
	}
	cfv := strings.ToLower(strings.TrimSpace(r.Header.Get("CF-Visitor")))
	return strings.Contains(cfv, `"https"`)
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

	// Determine rightmost non-trusted hop from X-Forwarded-For first
	var rightmostUntrusted string
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		parts := strings.Split(xff, ",")
		for i := len(parts) - 1; i >= 0; i-- {
			cand := strings.TrimSpace(parts[i])
			if net.ParseIP(cand) == nil {
				continue
			}
			if !l.isTrustedProxy(cand) {
				rightmostUntrusted = cand
				break
			}
		}
		if rightmostUntrusted == "" && len(parts) > 0 {
			cand := strings.TrimSpace(parts[0])
			if net.ParseIP(cand) != nil {
				rightmostUntrusted = cand
			}
		}
	}

	// Only honor CF-Connecting-IP if traffic genuinely came from a Cloudflare edge IP (or peer is Cloudflare),
	// preventing direct-to-VPS callers from spoofing CF-Connecting-IP to bypass rate limiting.
	if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" && net.ParseIP(cf) != nil {
		if isCloudflareIP(host) || (rightmostUntrusted != "" && isCloudflareIP(rightmostUntrusted)) {
			return cf
		}
	}

	if rightmostUntrusted != "" {
		return rightmostUntrusted
	}
	return host
}

// Allow returns true if ip is allowed to attempt login, plus Retry-After seconds if blocked.
func (l *LoginRateLimiter) Allow(ip string) (bool, int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-l.window)
	list := pruneTimes(l.failures[ip], cutoff)
	if len(list) == 0 {
		delete(l.failures, ip)
		return true, 0
	}
	l.failures[ip] = list
	if len(list) >= l.maxFailures {
		retryAfter := int(l.window.Seconds() - now.Sub(list[0]).Seconds())
		if retryAfter < 1 {
			retryAfter = 1
		}
		return false, retryAfter
	}
	return true, 0
}

func (l *LoginRateLimiter) RecordFailure(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-l.window)
	if len(l.failures) >= l.maxIPs {
		for k, v := range l.failures {
			pv := pruneTimes(v, cutoff)
			if len(pv) == 0 {
				delete(l.failures, k)
			} else {
				l.failures[k] = pv
			}
		}
		if len(l.failures) >= l.maxIPs {
			for k := range l.failures {
				delete(l.failures, k)
				break
			}
		}
	}
	list := pruneTimes(l.failures[ip], cutoff)
	list = append(list, now)
	l.failures[ip] = list
}

func (l *LoginRateLimiter) Clear(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.failures, ip)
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
	if ip == "" {
		return true, 0
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-l.window)

	if len(l.hits) >= l.maxIPs {
		for k, v := range l.hits {
			pv := pruneTimes(v, cutoff)
			if len(pv) == 0 {
				delete(l.hits, k)
			} else {
				l.hits[k] = pv
			}
		}
		if len(l.hits) >= l.maxIPs {
			for k := range l.hits {
				delete(l.hits, k)
				break
			}
		}
	}

	list := pruneTimes(l.hits[ip], cutoff)
	if len(list) >= l.maxReqs {
		l.hits[ip] = list
		retryAfter := int(l.window.Seconds() - now.Sub(list[0]).Seconds())
		if retryAfter < 1 {
			retryAfter = 1
		}
		return false, retryAfter
	}
	list = append(list, now)
	l.hits[ip] = list
	return true, 0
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
