package security_test

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"folio/internal/security"
	"golang.org/x/crypto/pbkdf2"
)

func TestPasswordHashAndCompatibility(t *testing.T) {
	// 1. Primary Argon2id
	h, err := security.HashPassword("S3cur3-Folio!")
	if err != nil {
		t.Fatal(err)
	}
	if !security.VerifyCredentials("Admin", h, " admin ", "S3cur3-Folio!") {
		t.Fatal("Argon2id credential verification failed")
	}
	if security.VerifyCredentials("Admin", h, "admin", "wrong") {
		t.Fatal("Argon2id should reject wrong password")
	}
	if security.VerifyCredentials("Admin", h, "unknown-user", "S3cur3-Folio!") {
		t.Fatal("Argon2id should reject wrong username")
	}

	// 2. Legacy PBKDF2-HMAC-SHA256 compatibility
	salt := []byte("0123456789abcdef")
	dk := pbkdf2.Key([]byte("legacy-pass"), salt, 10000, 32, sha256.New)
	pbHash := "pbkdf2_sha256$10000$" + hex.EncodeToString(salt) + "$" + hex.EncodeToString(dk)
	if !security.VerifyPassword(pbHash, "legacy-pass") {
		t.Fatal("PBKDF2 legacy verification failed")
	}

	// 3. Earliest legacy SHA-256 compatibility
	sum := sha256.Sum256([]byte("schwab-sync:old-pass"))
	shaHash := hex.EncodeToString(sum[:])
	if !security.VerifyPassword(shaHash, "old-pass") {
		t.Fatal("SHA-256 legacy verification failed")
	}
}

func TestKeyRingEncryptDecrypt(t *testing.T) {
	kr := security.NewEphemeralKeyRing()
	secret := []byte(`{"refresh_token":"super-secret-7day-token"}`)
	enc, err := kr.Encrypt(secret)
	if err != nil {
		t.Fatal(err)
	}
	if string(enc) == string(secret) {
		t.Fatal("ciphertext must not equal plaintext")
	}
	dec, err := kr.Decrypt(enc)
	if err != nil || string(dec) != string(secret) {
		t.Fatalf("decrypt mismatch: got %q err=%v", dec, err)
	}
}

func TestRateLimiterTrustedProxyAndAntiSpoof(t *testing.T) {
	lim := security.NewLoginRateLimiter(2, time.Minute, []string{"127.0.0.1"})

	// Direct untrusted client spoofing X-Forwarded-For must be ignored
	reqSpoof := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
	reqSpoof.RemoteAddr = "203.0.113.9:54321"
	reqSpoof.Header.Set("X-Forwarded-For", "1.2.3.4")
	if ip := lim.ClientIP(reqSpoof); ip != "203.0.113.9" {
		t.Fatalf("untrusted proxy spoof leaked: got %s", ip)
	}

	// Trusted proxy sending XFF with spoofed leftmost IP -> rightmost untrusted hop wins
	reqProxy := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
	reqProxy.RemoteAddr = "127.0.0.1:12345"
	reqProxy.Header.Set("X-Forwarded-For", "9.9.9.9, 198.51.100.77")
	if ip := lim.ClientIP(reqProxy); ip != "198.51.100.77" {
		t.Fatalf("expected rightmost untrusted hop 198.51.100.77, got %s", ip)
	}

	lim.RecordFailure("198.51.100.77")
	lim.RecordFailure("198.51.100.77")
	if ok, _ := lim.Allow("198.51.100.77"); ok {
		t.Fatal("expected IP to be rate limited after 2 failures")
	}
	lim.Clear("198.51.100.77")
	if ok, _ := lim.Allow("198.51.100.77"); !ok {
		t.Fatal("expected IP to be allowed after Clear")
	}
}

func TestCSRFProtection(t *testing.T) {
	reqGood := httptest.NewRequest(http.MethodPost, "http://localhost:8787/api/v1/sync", nil)
	reqGood.Header.Set("Origin", "http://localhost:8787")
	if !security.ValidateCSRFOrigin(reqGood, nil) {
		t.Fatal("same-origin POST should be allowed")
	}

	reqBad := httptest.NewRequest(http.MethodPost, "http://localhost:8787/api/v1/sync", nil)
	reqBad.Header.Set("Origin", "https://evil.example.com")
	if security.ValidateCSRFOrigin(reqBad, nil) {
		t.Fatal("cross-origin POST must be blocked")
	}

	// Same-site subdomain POST without explicit allowlist must be blocked
	reqSameSite := httptest.NewRequest(http.MethodPost, "http://localhost:8787/api/v1/sync", nil)
	reqSameSite.Header.Set("Sec-Fetch-Site", "same-site")
	if security.ValidateCSRFOrigin(reqSameSite, nil) {
		t.Fatal("same-site POST without CORS allowlist must be blocked")
	}

	// Origin: null must be blocked
	reqNull := httptest.NewRequest(http.MethodPost, "http://localhost:8787/api/v1/sync", nil)
	reqNull.Header.Set("Origin", "null")
	if security.ValidateCSRFOrigin(reqNull, nil) {
		t.Fatal("Origin: null POST must be blocked")
	}

	// Sec-Fetch-Site: same-origin paired with a mismatched Origin must still be blocked
	reqMismatch := httptest.NewRequest(http.MethodPost, "http://localhost:8787/api/v1/sync", nil)
	reqMismatch.Header.Set("Sec-Fetch-Site", "same-origin")
	reqMismatch.Header.Set("Origin", "https://evil.example.com")
	if security.ValidateCSRFOrigin(reqMismatch, nil) {
		t.Fatal("Sec-Fetch-Site same-origin with mismatched Origin must be blocked")
	}

	// Oversized Argon2id parameters or wrong version must be rejected safely without OOM
	if security.VerifyPassword("$argon2id$v=19$m=99999999,t=3,p=2$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "pass") {
		t.Fatal("oversized Argon2id memory parameter must be rejected")
	}
	if security.VerifyPassword("$argon2id$v=18$m=65536,t=3,p=2$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "pass") {
		t.Fatal("unsupported Argon2id version must be rejected")
	}
}

func TestSSRFProtectionAndURLSanitization(t *testing.T) {
	blocked := []string{
		"http://127.0.0.1:8787/api/v1/sync",
		"http://localhost/admin",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.5/hook",
		"http://192.168.1.1/hook",
		"http://172.16.0.2/hook",
		"http://[::1]:8080/hook",
		"https://metadata.google.internal/computeMetadata/v1/",
		"https://user:pass@hooks.example.com/webhook",
		"javascript:alert(1)",
		"file:///etc/passwd",
	}
	for _, u := range blocked {
		if _, err := security.ValidateSafeExternalURL(u); err == nil {
			t.Fatalf("expected SSRF URL %q to be rejected", u)
		}
	}
	if _, err := security.ValidateSafeExternalURL("https://hooks.example.com/folio/alert"); err != nil {
		t.Fatalf("expected public webhook URL to pass, got %v", err)
	}

	// Regression: public IPv4/IPv6 must NEVER be blocked by IsBlockedSSRFIP (e.g. ::ffff:0:0/96 -> 0.0.0.0/0 bug)
	for _, pub := range []string{"1.1.1.1", "8.8.8.8", "3.216.97.121", "104.26.14.243", "185.199.108.133", "::ffff:8.8.8.8", "2606:4700::681a:ef3"} {
		if security.IsBlockedSSRFIP(net.ParseIP(pub)) {
			t.Fatalf("expected public IP %q to be allowed, but was blocked", pub)
		}
	}
	for _, priv := range []string{"127.0.0.1", "10.0.0.1", "100.64.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254", "::ffff:10.0.0.5", "fe80::1", "fc00::1"} {
		if !security.IsBlockedSSRFIP(net.ParseIP(priv)) {
			t.Fatalf("expected private/internal IP %q to be blocked", priv)
		}
	}

	if got := security.SanitizePublicURL("javascript:alert(1)"); got != "" {
		t.Fatalf("expected javascript: URL to be stripped, got %q", got)
	}
	if got := security.SanitizePublicURL("data:text/html,<script>alert(1)</script>"); got != "" {
		t.Fatalf("expected data: URL to be stripped, got %q", got)
	}
	if got := security.SanitizeWebsiteURL("www.nvidia.com"); got != "https://www.nvidia.com" {
		t.Fatalf("expected bare website to normalize to https, got %q", got)
	}
	if got := security.SanitizeWebsiteURL("javascript:alert(1)"); got != "" {
		t.Fatalf("expected malicious website to be stripped, got %q", got)
	}
}

func TestCloudflareHeaderAntiSpoofAndSecurityHeaders(t *testing.T) {
	lim := security.NewLoginRateLimiter(2, time.Minute, []string{"127.0.0.1"})

	// Direct-to-VPS caller behind local Caddy spoofing CF-Connecting-IP (rightmost XFF is NOT Cloudflare)
	reqSpoofCF := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
	reqSpoofCF.RemoteAddr = "127.0.0.1:12345"
	reqSpoofCF.Header.Set("X-Forwarded-For", "198.51.100.77")
	reqSpoofCF.Header.Set("CF-Connecting-IP", "8.8.8.8")
	if ip := lim.ClientIP(reqSpoofCF); ip != "198.51.100.77" {
		t.Fatalf("spoofed CF-Connecting-IP should be ignored when hop is not Cloudflare, got %s", ip)
	}

	// Genuine Cloudflare -> Caddy request (rightmost XFF is a Cloudflare edge IP)
	reqRealCF := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
	reqRealCF.RemoteAddr = "127.0.0.1:12345"
	reqRealCF.Header.Set("X-Forwarded-For", "198.51.100.88, 173.245.48.10")
	reqRealCF.Header.Set("CF-Connecting-IP", "198.51.100.88")
	if ip := lim.ClientIP(reqRealCF); ip != "198.51.100.88" {
		t.Fatalf("expected authentic CF-Connecting-IP 198.51.100.88, got %s", ip)
	}

	// Verify hardened security headers including HSTS on HTTPS
	rec := httptest.NewRecorder()
	reqHTTPS := httptest.NewRequest(http.MethodGet, "https://folio.example.com/cockpit", nil)
	reqHTTPS.RemoteAddr = "127.0.0.1:12345"
	reqHTTPS.Header.Set("X-Forwarded-Proto", "https")
	security.ApplySecurityHeadersForRequest(rec, reqHTTPS, []string{"127.0.0.1"})
	if rec.Header().Get("Strict-Transport-Security") == "" {
		t.Fatal("expected HSTS header on HTTPS request")
	}
	if rec.Header().Get("Cross-Origin-Opener-Policy") != "same-origin" {
		t.Fatal("missing COOP header")
	}
	if rec.Header().Get("Cross-Origin-Resource-Policy") != "same-origin" {
		t.Fatal("missing CORP header")
	}
}

func TestCSRFAndCFVisitorAndKeyRingHardening(t *testing.T) {
	// 1. Fail-closed CSRF when cookie session is sent without Origin/Referer/Sec-Fetch-Site.
	reqNoMeta := httptest.NewRequest(http.MethodPost, "http://folio.example.com/api/v1/sync", nil)
	reqNoMeta.AddCookie(&http.Cookie{Name: "folio_session", Value: "tok-123"})
	if security.ValidateCSRFOriginForRequest(reqNoMeta, nil, []string{"127.0.0.1"}) {
		t.Fatal("cookie-authenticated POST without origin/referer metadata must be rejected")
	}

	// Matching Origin against trusted CF-Visitor https scheme must succeed.
	reqCFOrigin := httptest.NewRequest(http.MethodPost, "http://folio.example.com/api/v1/sync", nil)
	reqCFOrigin.Host = "folio.example.com"
	reqCFOrigin.RemoteAddr = "127.0.0.1:12345"
	reqCFOrigin.Header.Set("X-Forwarded-For", "198.51.100.88, 173.245.48.10")
	reqCFOrigin.Header.Set("CF-Visitor", `{"scheme":"https"}`)
	reqCFOrigin.Header.Set("Origin", "https://folio.example.com")
	reqCFOrigin.AddCookie(&http.Cookie{Name: "folio_session", Value: "tok-123"})
	if !security.ValidateCSRFOriginForRequest(reqCFOrigin, nil, []string{"127.0.0.1"}) {
		t.Fatal("same-origin HTTPS request via trusted Cloudflare proxy should pass CSRF check")
	}

	// 2. IsSecureRequest rejects spoofed CF-Visitor from untrusted peers, honors via trusted proxy + CF IP.
	reqSpoofVisitor := httptest.NewRequest(http.MethodGet, "http://folio.example.com/cockpit", nil)
	reqSpoofVisitor.RemoteAddr = "203.0.113.5:1234"
	reqSpoofVisitor.Header.Set("CF-Visitor", `{"scheme":"https"}`)
	if security.IsSecureRequest(reqSpoofVisitor, []string{"127.0.0.1"}) {
		t.Fatal("spoofed CF-Visitor from untrusted peer must not count as secure")
	}
	reqRealVisitor := httptest.NewRequest(http.MethodGet, "http://folio.example.com/cockpit", nil)
	reqRealVisitor.RemoteAddr = "127.0.0.1:1234"
	reqRealVisitor.Header.Set("X-Forwarded-For", "198.51.100.88, 173.245.48.10")
	reqRealVisitor.Header.Set("CF-Visitor", `{"scheme":"https"}`)
	if !security.IsSecureRequest(reqRealVisitor, []string{"127.0.0.1"}) {
		t.Fatal("authentic CF-Visitor from trusted proxy with CF hop should count as secure")
	}

	// 3. SEC-H5: LoadOrCreateKeyRing must refuse to overwrite corrupt master.key.
	t.Setenv("FOLIO_MASTER_KEY", "")
	keyDir := t.TempDir()
	keyPath := filepath.Join(keyDir, "master.key")
	if err := os.WriteFile(keyPath, []byte("corrupt-not-hex\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := security.LoadOrCreateKeyRing(keyDir); err == nil {
		t.Fatal("expected error for corrupt master.key")
	}
	rawAfter, err := os.ReadFile(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(rawAfter) != "corrupt-not-hex\n" {
		t.Fatalf("corrupt master.key was overwritten! got %q", string(rawAfter))
	}

	// 4. 12-char v2 recovery codes + 8-char legacy compatibility.
	plain, hashes, err := security.GenerateRecoveryCodes(4)
	if err != nil {
		t.Fatal(err)
	}
	if len(plain) != 4 || len(hashes) != 4 {
		t.Fatalf("expected 4 recovery codes, got %d/%d", len(plain), len(hashes))
	}
	re12 := regexp.MustCompile(`^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$`)
	for i := range plain {
		if !re12.MatchString(plain[i]) {
			t.Fatalf("unexpected v2 recovery code format: %q", plain[i])
		}
		if !strings.HasPrefix(hashes[i], "v2$") {
			t.Fatalf("expected v2$ salted hash, got %q", hashes[i])
		}
	}
	rem, ok := security.VerifyAndConsumeRecoveryCode(hashes, strings.ToLower(plain[1]))
	if !ok || len(rem) != 3 {
		t.Fatalf("expected v2 recovery code match and consumption, ok=%v len=%d", ok, len(rem))
	}
	if _, okReplay := security.VerifyAndConsumeRecoveryCode(rem, plain[1]); okReplay {
		t.Fatal("reused v2 recovery code should be rejected")
	}

	legacyHashes := []string{security.HashToken("ABCD1234")}
	remLegacy, okLegacy := security.VerifyAndConsumeRecoveryCode(legacyHashes, "abcd-1234")
	if !okLegacy || len(remLegacy) != 0 {
		t.Fatalf("expected legacy 8-char recovery code compatibility, ok=%v len=%d", okLegacy, len(remLegacy))
	}
}

func TestIndexHTMLInlineScriptMatchesCSP(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "web", "index.html"))
	if err != nil {
		t.Fatalf("read web/index.html failed: %v", err)
	}
	re := regexp.MustCompile(`(?s)<script>(.*?)</script>`)
	matches := re.FindAllSubmatch(raw, -1)
	if len(matches) == 0 {
		t.Fatal("expected inline startup script in web/index.html")
	}
	rec := httptest.NewRecorder()
	security.ApplySecurityHeaders(rec)
	csp := rec.Header().Get("Content-Security-Policy")
	for _, m := range matches {
		sum := sha256.Sum256(m[1])
		token := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
		if !strings.Contains(csp, token) {
			t.Fatalf("CSP missing SHA-256 hash %s for web/index.html inline script; got CSP=%q", token, csp)
		}
	}
}
