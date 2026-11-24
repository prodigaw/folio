package security

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// LoginRateLimiter implements a bounded sliding-window rate limiter per client IP
// (8 failures / 300s, max 1024 tracked IPs). Fixes legacy X-Forwarded-For spoofing by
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
		trustedProxies: nets,
		failures:       map[string][]time.Time{},
	}
}

func (l *LoginRateLimiter) isTrustedProxy(ipStr string) bool {
	ip := net.ParseIP(strings.TrimSpace(ipStr))
	if ip == nil {
		return false
	}
	for _, n := range l.trustedProxies {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

// ClientIP resolves the authentic client IP.
func (l *LoginRateLimiter) ClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil {
		host = strings.TrimSpace(r.RemoteAddr)
	}
	if !l.isTrustedProxy(host) {
		return host
	}
	if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" {
		if net.ParseIP(cf) != nil {
			return cf
		}
	}
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		parts := strings.Split(xff, ",")
		// Walk from right to left to find the first IP not in trustedProxies (prevents client header spoofing!)
		for i := len(parts) - 1; i >= 0; i-- {
			cand := strings.TrimSpace(parts[i])
			if net.ParseIP(cand) == nil {
				continue
			}
			if !l.isTrustedProxy(cand) {
				return cand
			}
		}
		if len(parts) > 0 {
			return strings.TrimSpace(parts[0])
		}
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

func pruneTimes(ts []time.Time, cutoff time.Time) []time.Time {
	out := ts[:0]
	for _, t := range ts {
		if t.After(cutoff) {
			out = append(out, t)
		}
	}
	return out
}
