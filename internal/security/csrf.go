package security

import (
	"net/http"
	"net/url"
	"strings"
)

// ApplySecurityHeaders attaches hardened response headers including CSP.
// Placed as the OUTERMOST HTTP middleware so 401/302/429 responses also receive them!
func ApplySecurityHeaders(w http.ResponseWriter) {
	ApplySecurityHeadersForRequest(w, nil, nil)
}

// ApplySecurityHeadersForRequest attaches hardened response headers including HSTS when served over HTTPS.
func ApplySecurityHeadersForRequest(w http.ResponseWriter, r *http.Request, trustedProxies []string) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "SAMEORIGIN")
	h.Set("Referrer-Policy", "same-origin")
	h.Set("Cross-Origin-Opener-Policy", "same-origin")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("X-Permitted-Cross-Domain-Policies", "none")
	h.Set("X-Robots-Tag", "noindex, nofollow")
	h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
	h.Set("Content-Security-Policy",
		"default-src 'self'; "+
			"script-src 'self' https://static.cloudflareinsights.com; "+
			"style-src 'self' 'unsafe-inline'; "+
			"img-src 'self' data: blob:; "+
			"font-src 'self' data:; "+
			"connect-src 'self' https://cloudflareinsights.com; "+
			"object-src 'none'; "+
			"frame-src 'none'; "+
			"frame-ancestors 'self'; "+
			"base-uri 'self'; "+
			"form-action 'self'")
	if r != nil && IsSecureRequest(r, trustedProxies) {
		h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
	}
}

// ValidateCSRFOrigin protects state-mutating HTTP methods (POST/PUT/PATCH/DELETE)
// against Cross-Site Request Forgery by enforcing Sec-Fetch-Site / Origin / Referer same-origin checks.
func ValidateCSRFOrigin(r *http.Request, allowedOrigins []string) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	}

	// Non-browser API clients using explicit Bearer header without cookies or Origin skip browser CSRF check
	if strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") &&
		r.Header.Get("Origin") == "" &&
		r.Header.Get("Sec-Fetch-Site") == "" {
		return true
	}

	if sfs := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); sfs != "" {
		if sfs == "same-origin" || sfs == "none" {
			return true
		}
		// Both cross-site AND same-site (e.g. sibling subdomain) MUST match explicit CORS allowlist
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		return origin != "" && isExplicitlyAllowedOrigin(origin, allowedOrigins)
	}

	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		return isOriginAllowed(origin, r, allowedOrigins)
	}

	if ref := strings.TrimSpace(r.Header.Get("Referer")); ref != "" {
		u, err := url.Parse(ref)
		if err == nil && u.Host != "" && (u.Scheme == "http" || u.Scheme == "https") {
			return strings.EqualFold(u.Host, r.Host) || isExplicitlyAllowedOrigin(u.Scheme+"://"+u.Host, allowedOrigins)
		}
		return false
	}

	// Same-origin non-CORS scripts / CLI curl without browser fetch metadata
	return true
}

func isOriginAllowed(origin string, r *http.Request, allowed []string) bool {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return false
	}
	if strings.EqualFold(u.Host, r.Host) {
		return true
	}
	return isExplicitlyAllowedOrigin(origin, allowed)
}

func isExplicitlyAllowedOrigin(origin string, allowed []string) bool {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return false
	}
	norm := strings.TrimRight(origin, "/")
	for _, a := range allowed {
		if strings.EqualFold(strings.TrimRight(strings.TrimSpace(a), "/"), norm) {
			return true
		}
	}
	return false
}

// SafeNext sanitizes post-login redirect paths against open redirects.
func SafeNext(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || !strings.HasPrefix(s, "/") || strings.HasPrefix(s, "//") || strings.ContainsAny(s, "\r\n\\") {
		return "/overview"
	}
	return s
}
