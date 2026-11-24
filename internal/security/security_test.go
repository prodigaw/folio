package security_test

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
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
}
