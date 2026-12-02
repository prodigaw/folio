package httpapi_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"folio/internal/security"
)

func TestTOTPRFC6238AndRecoveryCodes(t *testing.T) {
	// RFC 6238 SHA-1 test vector: secret = ASCII "12345678901234567890" -> Base32 "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
	// At t = 59s (step 1), 8-digit code is 94287082 -> 6-digit code is 287082.
	const rfcSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
	code, err := security.TOTPCode(rfcSecret, time.Unix(59, 0).UTC())
	if err != nil {
		t.Fatalf("TOTPCode error: %v", err)
	}
	if code != "287082" {
		t.Fatalf("expected RFC 6238 code 287082, got %s", code)
	}
	if step, ok := security.VerifyTOTP(rfcSecret, "287 082", time.Unix(59, 0).UTC(), 1); !ok || step != 1 {
		t.Fatalf("expected VerifyTOTP to accept spaced code at step 1, got ok=%v step=%d", ok, step)
	}
	if _, ok := security.VerifyTOTP(rfcSecret, "000000", time.Unix(59, 0).UTC(), 1); ok {
		t.Fatal("expected VerifyTOTP to reject invalid code")
	}

	plain, hashes, err := security.GenerateRecoveryCodes(8)
	if err != nil {
		t.Fatalf("GenerateRecoveryCodes error: %v", err)
	}
	if len(plain) != 8 || len(hashes) != 8 {
		t.Fatalf("expected 8 recovery codes, got %d/%d", len(plain), len(hashes))
	}
	rem, ok := security.VerifyAndConsumeRecoveryCode(hashes, strings.ToLower(plain[2]))
	if !ok || len(rem) != 7 {
		t.Fatalf("expected recovery code consumption to succeed with 7 remaining, got ok=%v len=%d", ok, len(rem))
	}
	if _, ok := security.VerifyAndConsumeRecoveryCode(rem, plain[2]); ok {
		t.Fatal("consumed recovery code must not be accepted twice")
	}
}

func TestMFALoginEnrollmentAndRecoveryLifecycle(t *testing.T) {
	handler, _, _ := buildTestServer(t, true, true)

	doJSON := func(method, target string, body any, cookie *http.Cookie) *httptest.ResponseRecorder {
		var buf bytes.Buffer
		if body != nil {
			_ = json.NewEncoder(&buf).Encode(body)
		}
		req := httptest.NewRequest(method, target, &buf)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Requested-With", "Folio")
		req.RemoteAddr = "127.0.0.1:42000"
		if cookie != nil {
			req.AddCookie(cookie)
		}
		rr := httptest.NewRecorder()
		handler.ServeHTTP(rr, req)
		return rr
	}

	// 1. Unauthenticated caller cannot access MFA status or setup, and session does NOT leak mfa_enabled
	if rr := doJSON(http.MethodGet, "/api/v1/auth/mfa/status", nil, nil); rr.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated mfa status, got %d", rr.Code)
	}
	rrSessAnon := doJSON(http.MethodGet, "/api/v1/auth/session", nil, nil)
	var anonEnv struct {
		OK   bool           `json:"ok"`
		Data map[string]any `json:"data"`
	}
	_ = json.Unmarshal(rrSessAnon.Body.Bytes(), &anonEnv)
	if _, leaked := anonEnv.Data["mfa_enabled"]; leaked {
		t.Fatal("unauthenticated /api/v1/auth/session must not leak mfa_enabled")
	}

	// 2. Owner initial login succeeds directly (MFA not yet enabled)
	rrLogin := doJSON(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": "owner",
		"password": "test-pass-123",
	}, nil)
	if rrLogin.Code != http.StatusOK {
		t.Fatalf("expected initial login 200, got %d: %s", rrLogin.Code, rrLogin.Body.String())
	}
	var ownerCookie *http.Cookie
	for _, c := range rrLogin.Result().Cookies() {
		if c.Name == "folio_session" {
			ownerCookie = c
		}
	}
	if ownerCookie == nil {
		t.Fatal("expected folio_session cookie on initial login")
	}

	// 3. Begin MFA setup
	rrSetup := doJSON(http.MethodPost, "/api/v1/auth/mfa/setup", map[string]any{}, ownerCookie)
	if rrSetup.Code != http.StatusOK {
		t.Fatalf("expected mfa setup 200, got %d: %s", rrSetup.Code, rrSetup.Body.String())
	}
	var setupEnv struct {
		OK   bool `json:"ok"`
		Data struct {
			Secret     string `json:"secret"`
			OTPAuthURI string `json:"otpauth_uri"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rrSetup.Body.Bytes(), &setupEnv)
	if setupEnv.Data.Secret == "" || !strings.HasPrefix(setupEnv.Data.OTPAuthURI, "otpauth://totp/") {
		t.Fatalf("invalid MFA setup payload: %+v", setupEnv.Data)
	}

	// 4. Reject invalid password or invalid TOTP on enable
	if rrBadPass := doJSON(http.MethodPost, "/api/v1/auth/mfa/enable", map[string]string{
		"password": "wrong",
		"code":     "123456",
	}, ownerCookie); rrBadPass.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on wrong password enable, got %d", rrBadPass.Code)
	}

	// 5. Enable MFA with valid password + valid current TOTP code
	curCode, err := security.TOTPCode(setupEnv.Data.Secret, time.Now().UTC())
	if err != nil {
		t.Fatalf("TOTPCode failed: %v", err)
	}
	rrEnable := doJSON(http.MethodPost, "/api/v1/auth/mfa/enable", map[string]string{
		"password": "test-pass-123",
		"code":     curCode,
	}, ownerCookie)
	if rrEnable.Code != http.StatusOK {
		t.Fatalf("expected mfa enable 200, got %d: %s", rrEnable.Code, rrEnable.Body.String())
	}
	var enableEnv struct {
		OK   bool `json:"ok"`
		Data struct {
			Enabled       bool     `json:"enabled"`
			RecoveryCodes []string `json:"recovery_codes"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rrEnable.Body.Bytes(), &enableEnv)
	if !enableEnv.Data.Enabled || len(enableEnv.Data.RecoveryCodes) != 8 {
		t.Fatalf("expected enabled=true & 8 recovery codes, got %+v", enableEnv.Data)
	}

	// 6. Owner session now reports mfa_enabled: true
	rrSessOwner := doJSON(http.MethodGet, "/api/v1/auth/session", nil, ownerCookie)
	var ownerEnv struct {
		OK   bool           `json:"ok"`
		Data map[string]any `json:"data"`
	}
	_ = json.Unmarshal(rrSessOwner.Body.Bytes(), &ownerEnv)
	if ownerEnv.Data["mfa_enabled"] != true {
		t.Fatalf("expected owner session mfa_enabled=true, got %v", ownerEnv.Data["mfa_enabled"])
	}

	// 7. New login with password now returns mfa_required=true and NO session cookie
	rrLogin2 := doJSON(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": "owner",
		"password": "test-pass-123",
	}, nil)
	if rrLogin2.Code != http.StatusOK {
		t.Fatalf("expected step-1 login 200, got %d", rrLogin2.Code)
	}
	for _, c := range rrLogin2.Result().Cookies() {
		if c.Name == "folio_session" && c.Value != "" {
			t.Fatal("step-1 login must NOT issue folio_session cookie when MFA is required")
		}
	}
	var step1Env struct {
		OK   bool `json:"ok"`
		Data struct {
			MFARequired  bool   `json:"mfa_required"`
			MFAChallenge string `json:"mfa_challenge"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rrLogin2.Body.Bytes(), &step1Env)
	if !step1Env.Data.MFARequired || step1Env.Data.MFAChallenge == "" {
		t.Fatalf("expected mfa_required challenge, got %+v", step1Env.Data)
	}

	// 8. Replaying the same TOTP code used during enrollment must be rejected!
	rrReplay := doJSON(http.MethodPost, "/api/v1/auth/mfa/verify", map[string]string{
		"mfa_challenge": step1Env.Data.MFAChallenge,
		"code":          curCode,
	}, nil)
	if rrReplay.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on replayed TOTP code, got %d: %s", rrReplay.Code, rrReplay.Body.String())
	}

	// 9. Complete step-2 login using a recovery code -> issues session cookie & decrements remaining count to 7
	rrVerify := doJSON(http.MethodPost, "/api/v1/auth/mfa/verify", map[string]string{
		"mfa_challenge": step1Env.Data.MFAChallenge,
		"code":          enableEnv.Data.RecoveryCodes[0],
	}, nil)
	if rrVerify.Code != http.StatusOK {
		t.Fatalf("expected recovery code verify 200, got %d: %s", rrVerify.Code, rrVerify.Body.String())
	}
	var newCookie *http.Cookie
	for _, c := range rrVerify.Result().Cookies() {
		if c.Name == "folio_session" && c.Value != "" {
			newCookie = c
		}
	}
	if newCookie == nil {
		t.Fatal("expected folio_session cookie after MFA verify")
	}
	var verifyEnv struct {
		OK   bool `json:"ok"`
		Data struct {
			MFAUsedRecovery   bool `json:"mfa_used_recovery"`
			RecoveryRemaining int  `json:"recovery_codes_remaining"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rrVerify.Body.Bytes(), &verifyEnv)
	if !verifyEnv.Data.MFAUsedRecovery || verifyEnv.Data.RecoveryRemaining != 7 {
		t.Fatalf("expected mfa_used_recovery=true & 7 remaining, got %+v", verifyEnv.Data)
	}

	// 10. Disable MFA using password + second recovery code
	rrDisable := doJSON(http.MethodPost, "/api/v1/auth/mfa/disable", map[string]string{
		"password": "test-pass-123",
		"code":     enableEnv.Data.RecoveryCodes[1],
	}, newCookie)
	if rrDisable.Code != http.StatusOK {
		t.Fatalf("expected mfa disable 200, got %d: %s", rrDisable.Code, rrDisable.Body.String())
	}

	// 11. Login after disable succeeds directly without MFA challenge
	rrLogin3 := doJSON(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": "owner",
		"password": "test-pass-123",
	}, nil)
	var afterDisableEnv struct {
		OK   bool `json:"ok"`
		Data struct {
			MFARequired bool   `json:"mfa_required"`
			User        string `json:"user"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rrLogin3.Body.Bytes(), &afterDisableEnv)
	if afterDisableEnv.Data.MFARequired || afterDisableEnv.Data.User != "owner" {
		t.Fatalf("expected direct login after disable, got %+v", afterDisableEnv.Data)
	}
}

func TestMFAAccountRateLimitAcrossDistributedIPs(t *testing.T) {
	handler, _, _ := buildTestServer(t, true, true)

	doJSONFromIP := func(ip, method, target string, body any, cookie *http.Cookie) *httptest.ResponseRecorder {
		var buf bytes.Buffer
		if body != nil {
			_ = json.NewEncoder(&buf).Encode(body)
		}
		req := httptest.NewRequest(method, target, &buf)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Requested-With", "Folio")
		req.RemoteAddr = ip + ":42000"
		if cookie != nil {
			req.AddCookie(cookie)
		}
		rr := httptest.NewRecorder()
		handler.ServeHTTP(rr, req)
		return rr
	}

	// Enable MFA on owner account
	rrLogin := doJSONFromIP("198.51.100.1", http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": "owner",
		"password": "test-pass-123",
	}, nil)
	var ownerCookie *http.Cookie
	for _, c := range rrLogin.Result().Cookies() {
		if c.Name == "folio_session" {
			ownerCookie = c
		}
	}
	if ownerCookie == nil {
		t.Fatal("expected owner session cookie")
	}
	rrSetup := doJSONFromIP("198.51.100.1", http.MethodPost, "/api/v1/auth/mfa/setup", map[string]any{}, ownerCookie)
	var setupEnv struct {
		Data struct {
			Secret string `json:"secret"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rrSetup.Body.Bytes(), &setupEnv)
	validCode, err := security.TOTPCode(setupEnv.Data.Secret, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if rrEn := doJSONFromIP("198.51.100.1", http.MethodPost, "/api/v1/auth/mfa/enable", map[string]string{
		"password": "test-pass-123",
		"code":     validCode,
	}, ownerCookie); rrEn.Code != http.StatusOK {
		t.Fatalf("mfa enable failed: %d %s", rrEn.Code, rrEn.Body.String())
	}

	// Simulate distributed-IP brute-force of MFA codes using 16 distinct IPs; per-account MFA limiter must trip 429!
	got429 := false
	for i := 1; i <= 18; i++ {
		ip := "203.0.113." + string(rune('1'+(i%9)))
		if i > 9 {
			ip = "198.51.100." + string(rune('2'+(i%8)))
		}
		rr := doJSONFromIP(ip, http.MethodPost, "/api/v1/auth/login", map[string]string{
			"username":  "owner",
			"password":  "test-pass-123",
			"totp_code": "000000",
		}, nil)
		if rr.Code == http.StatusTooManyRequests {
			got429 = true
			break
		}
	}
	if !got429 {
		t.Fatal("expected distributed-IP MFA brute force to trigger per-account 429 rate limit")
	}
}
