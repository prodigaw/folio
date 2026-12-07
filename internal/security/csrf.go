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
	csp := "default-src 'self'; " +
		"script-src 'self' 'sha256-v97Rd3WhNX7Vrwbvj+7GE6YmeYION6HyifYMblD9soc=' 'sha256-1PhhnWYPqB5LpBSSMe6fwSOzUd6H2VlvcyV3mBJxMAU=' 'sha256-JyPId4iBEkH0Odwj7t0nfD83BkThM8Zoc/22aPA0MO0=' 'sha256-/XqC9b5zLE06tAcufEYTX1+G2eTcQfko23bmB6i/CjU=' 'sha256-qOUvufqZcDtKcGzOGF/Q/IIaE+GEkAJje7XJ6zmukUQ=' 'sha256-pUTlctyUjB/Oywb7J/d9RbjAlKe5o1yib3cB7uTJ168=' https://static.cloudflareinsights.com; " +
		"style-src 'self' 'unsafe-inline'; " +
		"img-src 'self' data: blob:; " +
		"font-src 'self' data:; " +
		"connect-src 'self' https://cloudflareinsights.com; " +
		"worker-src 'self'; " +
		"manifest-src 'self'; " +
		"object-src 'none'; " +
		"frame-src 'none'; " +
		"frame-ancestors 'self'; " +
		"base-uri 'self'; " +
		"form-action 'self'"
	if r != nil && IsSecureRequest(r, trustedProxies) {
		csp += "; upgrade-insecure-requests"
		h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
	}
	h.Set("Content-Security-Policy", csp)
}

// ValidateCSRFOrigin protects state-mutating HTTP methods (POST/PUT/PATCH/DELETE)
// against Cross-Site Request Forgery by enforcing Sec-Fetch-Site / Origin / Referer same-origin checks.
func ValidateCSRFOrigin(r *http.Request, allowedOrigins []string) bool {
	return ValidateCSRFOriginForRequest(r, allowedOrigins, nil)
}

// ValidateCSRFOriginForRequest enforces same-origin checks including HTTPS scheme matching behind trusted proxies.
func ValidateCSRFOriginForRequest(r *http.Request, allowedOrigins, trustedProxies []string) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	}

	_, err := r.Cookie("folio_session")
	hasSessionCookie := err == nil

	// Non-browser API clients using explicit Bearer header without cookies or browser metadata skip browser CSRF check
	if !hasSessionCookie &&
		len(r.Header.Get("Authorization")) > 7 &&
		strings.EqualFold(r.Header.Get("Authorization")[:7], "Bearer ") &&
		r.Header.Get("Origin") == "" &&
		r.Header.Get("Referer") == "" &&
		r.Header.Get("Sec-Fetch-Site") == "" {
		return true
	}

	expectedScheme := "http"
	if IsSecureRequest(r, trustedProxies) || strings.EqualFold(r.URL.Scheme, "https") {
		expectedScheme = "https"
	}

	if sfs := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); sfs != "" {
		if sfs == "same-origin" {
			if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
				return isOriginAllowed(origin, r, expectedScheme, allowedOrigins)
			}
			return true
		}
		if sfs == "none" {
			return false
		}
		// Both cross-site AND same-site (e.g. sibling subdomain) MUST match explicit CORS allowlist
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		return origin != "" && isExplicitlyAllowedOrigin(origin, allowedOrigins)
	}

	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		return isOriginAllowed(origin, r, expectedScheme, allowedOrigins)
	}

	if ref := strings.TrimSpace(r.Header.Get("Referer")); ref != "" {
		u, err := url.Parse(ref)
		if err == nil && u.Host != "" && u.User == nil && (u.Scheme == "http" || u.Scheme == "https") {
			if strings.EqualFold(u.Scheme, expectedScheme) && strings.EqualFold(u.Host, r.Host) {
				return true
			}
			return isExplicitlyAllowedOrigin(u.Scheme+"://"+u.Host, allowedOrigins)
		}
		return false
	}

	// Reject cookie-authenticated mutating requests that lack all fetch/origin metadata and X-Requested-With.
	if hasSessionCookie && strings.TrimSpace(r.Header.Get("X-Requested-With")) == "" {
		return false
	}
	return true
}

func isOriginAllowed(origin string, r *http.Request, expectedScheme string, allowed []string) bool {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return false
	}
	if strings.EqualFold(u.Scheme, expectedScheme) && strings.EqualFold(u.Host, r.Host) {
		return true
	}
	return isExplicitlyAllowedOrigin(origin, allowed)
}

func isExplicitlyAllowedOrigin(origin string, allowed []string) bool {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return false
	}
	if u.Path != "" && u.Path != "/" || u.RawQuery != "" || u.Fragment != "" {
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
