package security

import (
	"net/http"
	"net/url"
	"strings"
)

// ApplySecurityHeaders attaches hardened response headers including CSP.
// Placed as the OUTERMOST HTTP middleware so 401/302/429 responses also receive them!
func ApplySecurityHeaders(w http.ResponseWriter) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "SAMEORIGIN")
	h.Set("Referrer-Policy", "same-origin")
	h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
	h.Set("Content-Security-Policy",
		"default-src 'self'; "+
			"script-src 'self'; "+
			"style-src 'self' 'unsafe-inline'; "+
			"img-src 'self' data: blob:; "+
			"font-src 'self' data:; "+
			"connect-src 'self'; "+
			"frame-ancestors 'self'; "+
			"base-uri 'self'; "+
			"form-action 'self'")
}

// ValidateCSRFOrigin protects state-mutating HTTP methods (POST/PUT/PATCH/DELETE)
// against Cross-Site Request Forgery by enforcing Sec-Fetch-Site / Origin / Referer same-origin checks.
func ValidateCSRFOrigin(r *http.Request, allowedOrigins []string) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	}

	// Non-browser API clients using explicit Bearer header without cookies skip browser CSRF check
	if strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") && r.Header.Get("Origin") == "" {
		return true
	}

	if sfs := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); sfs != "" {
		if sfs == "same-origin" || sfs == "none" {
			return true
		}
		if sfs == "cross-site" {
			origin := strings.TrimSpace(r.Header.Get("Origin"))
			return origin != "" && isOriginAllowed(origin, r, allowedOrigins)
		}
	}

	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		return isOriginAllowed(origin, r, allowedOrigins)
	}

	if ref := strings.TrimSpace(r.Header.Get("Referer")); ref != "" {
		u, err := url.Parse(ref)
		if err == nil && u.Host != "" {
			return strings.EqualFold(u.Host, r.Host) || isOriginAllowed(u.Scheme+"://"+u.Host, r, allowedOrigins)
		}
		return false
	}

	// Same-origin non-CORS scripts / CLI curl without Origin/Referer
	return true
}

func isOriginAllowed(origin string, r *http.Request, allowed []string) bool {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	if strings.EqualFold(u.Host, r.Host) {
		return true
	}
	for _, a := range allowed {
		if strings.EqualFold(strings.TrimRight(strings.TrimSpace(a), "/"), strings.TrimRight(origin, "/")) {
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
