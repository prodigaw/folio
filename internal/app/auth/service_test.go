package auth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"folio/internal/config"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

func newTestAuthService(t *testing.T, authEnabled, publicDemo bool) (*Service, *sqlite.Store, string) {
	t.Helper()
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	cfg := config.Default()
	password := "StrongPass!2026"
	if authEnabled {
		hash, err := security.HashPassword(password)
		if err != nil {
			t.Fatalf("hash password: %v", err)
		}
		cfg.Web.AuthUser = "Admin"
		cfg.Web.AuthPasswordHash = hash
	}
	cfg.Web.PublicDemo = publicDemo
	cfg.Web.AuthTTLDays = 7

	cfgMgr := config.NewManager(cfg, false)
	svc := NewService(cfgMgr, store)
	svc.AttachKeyRing(security.NewEphemeralKeyRing())
	return svc, store, password
}

func TestResolveRequestModeMatrix(t *testing.T) {
	ctx := context.Background()

	// 1. Auth disabled -> ModeLocal
	localSvc, _, _ := newTestAuthService(t, false, true)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/state", nil)
	if id := localSvc.ResolveRequest(ctx, req); id.Mode != ModeLocal || id.IsDemo {
		t.Fatalf("expected ModeLocal, got %+v", id)
	}

	// 2. Auth enabled + public_demo=true + no cookie -> ModeDemo
	demoSvc, _, pw := newTestAuthService(t, true, true)
	if id := demoSvc.ResolveRequest(ctx, req); id.Mode != ModeDemo || !id.IsDemo || id.HasAuthHint {
		t.Fatalf("expected ModeDemo, got %+v", id)
	}

	// 3. Invalid cookie MUST return ModeExpired (never degrade to demo!)
	expiredReq := httptest.NewRequest(http.MethodGet, "/api/v1/state", nil)
	expiredReq.AddCookie(&http.Cookie{Name: SessionCookieName, Value: "tampered-token"})
	if id := demoSvc.ResolveRequest(ctx, expiredReq); id.Mode != ModeExpired || id.IsDemo || !id.HasAuthHint {
		t.Fatalf("expected ModeExpired without demo degradation, got %+v", id)
	}

	// 4. Auth enabled + public_demo=false + no cookie -> ModeAnonymous
	privSvc, _, _ := newTestAuthService(t, true, false)
	if id := privSvc.ResolveRequest(ctx, req); id.Mode != ModeAnonymous || id.IsDemo {
		t.Fatalf("expected ModeAnonymous, got %+v", id)
	}

	// 5. Valid login -> ModeOwner, and Logout immediately revokes (no stale 15s cache hit)
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
	loginReq.RemoteAddr = "198.51.100.10:12345"
	res, err := demoSvc.Login(ctx, loginReq, "admin", pw)
	if err != nil || res.Token == "" {
		t.Fatalf("login failed: %v", err)
	}
	authedReq := httptest.NewRequest(http.MethodGet, "/api/v1/state", nil)
	authedReq.AddCookie(&http.Cookie{Name: SessionCookieName, Value: res.Token})
	if id := demoSvc.ResolveRequest(ctx, authedReq); id.Mode != ModeOwner {
		t.Fatalf("expected ModeOwner, got %+v", id)
	}

	demoSvc.Logout(ctx, authedReq)
	if id := demoSvc.ResolveRequest(ctx, authedReq); id.Mode != ModeExpired {
		t.Fatalf("expected ModeExpired immediately after Logout, got %+v", id)
	}
}

func TestSessionCacheRevocationConcurrencyNoTOCTOU(t *testing.T) {
	ctx := context.Background()
	svc, _, pw := newTestAuthService(t, true, true)

	for iter := 0; iter < 10; iter++ {
		loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
		loginReq.RemoteAddr = "198.51.100.20:22222"
		res, err := svc.Login(ctx, loginReq, "Admin", pw)
		if err != nil {
			t.Fatalf("iter %d login failed: %v", iter, err)
		}
		authedReq := httptest.NewRequest(http.MethodGet, "/api/v1/state", nil)
		authedReq.AddCookie(&http.Cookie{Name: SessionCookieName, Value: res.Token})

		var wg sync.WaitGroup
		for i := 0; i < 6; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_ = svc.ResolveRequest(ctx, authedReq)
			}()
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			svc.Logout(ctx, authedReq)
		}()
		wg.Wait()

		// After Logout completes and all concurrent readers settle, the revoked session must NEVER be cached as ModeOwner.
		if id := svc.ResolveRequest(ctx, authedReq); id.Mode != ModeExpired {
			t.Fatalf("iter %d: revoked session resurrected from cache: %+v", iter, id)
		}
	}
}

func TestMFALifecycleIPBindingAndCacheInvalidation(t *testing.T) {
	ctx := context.Background()
	svc, _, pw := newTestAuthService(t, true, false)

	// Log in two sessions so we can verify ConfirmMFAEnable revokes the other session.
	req1 := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
	req1.RemoteAddr = "203.0.113.10:10001"
	s1, err := svc.Login(ctx, req1, "Admin", pw)
	if err != nil {
		t.Fatalf("s1 login: %v", err)
	}
	s2, err := svc.Login(ctx, req1, "Admin", pw)
	if err != nil {
		t.Fatalf("s2 login: %v", err)
	}

	if svc.IsMFAEnabled(ctx, "Admin") {
		t.Fatalf("expected MFA disabled initially")
	}

	setup, err := svc.BeginMFASetup(ctx, "Admin")
	if err != nil || setup.Secret == "" {
		t.Fatalf("BeginMFASetup: %v", err)
	}
	if setup.Account != "admin" {
		t.Fatalf("expected canonical lowercase MFA account, got %q", setup.Account)
	}

	now := time.Now().UTC()
	code, err := security.TOTPCode(setup.Secret, now)
	if err != nil {
		t.Fatalf("GenerateTOTPCode: %v", err)
	}
	enRes, err := svc.ConfirmMFAEnable(ctx, req1, "Admin", security.HashToken(s1.Token), pw, code)
	if err != nil || !enRes.Enabled || len(enRes.RecoveryCodes) != 8 {
		t.Fatalf("ConfirmMFAEnable failed: %+v err=%v", enRes, err)
	}

	// IsMFAEnabled cache must immediately reflect enabled=true.
	if !svc.IsMFAEnabled(ctx, "Admin") {
		t.Fatalf("expected IsMFAEnabled=true immediately after ConfirmMFAEnable")
	}

	// Other session s2 must be revoked immediately, while s1 remains active.
	rS1 := httptest.NewRequest(http.MethodGet, "/api/v1/state", nil)
	rS1.AddCookie(&http.Cookie{Name: SessionCookieName, Value: s1.Token})
	rS2 := httptest.NewRequest(http.MethodGet, "/api/v1/state", nil)
	rS2.AddCookie(&http.Cookie{Name: SessionCookieName, Value: s2.Token})
	if svc.ResolveRequest(ctx, rS1).Mode != ModeOwner {
		t.Fatalf("expected current session s1 to remain ModeOwner")
	}
	if svc.ResolveRequest(ctx, rS2).Mode != ModeExpired {
		t.Fatalf("expected other session s2 to be revoked")
	}

	// Two-step MFA login issues challenge bound to client IP.
	step1, err := svc.Login(ctx, req1, "Admin", pw)
	if err != nil || !step1.MFARequired || step1.MFAChallenge == "" {
		t.Fatalf("expected MFA challenge, got %+v err=%v", step1, err)
	}
	wrongIPReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/mfa/verify", nil)
	wrongIPReq.RemoteAddr = "203.0.113.99:44444"
	if _, err := svc.VerifyMFAChallenge(ctx, wrongIPReq, step1.MFAChallenge, enRes.RecoveryCodes[0]); err == nil {
		t.Fatalf("expected IP-mismatched MFA challenge verification to fail")
	}

	// Recovery code succeeds from matching IP.
	step2, err := svc.VerifyMFAChallenge(ctx, req1, step1.MFAChallenge, enRes.RecoveryCodes[0])
	if err != nil || step2.Token == "" || !step2.MFAUsedRecovery {
		t.Fatalf("VerifyMFAChallenge with recovery code failed: %+v err=%v", step2, err)
	}

	// Disable MFA using a second recovery code and verify cache clears immediately.
	if err := svc.DisableMFA(ctx, req1, "Admin", security.HashToken(step2.Token), pw, enRes.RecoveryCodes[1]); err != nil {
		t.Fatalf("DisableMFA failed: %v", err)
	}
	if svc.IsMFAEnabled(ctx, "Admin") {
		t.Fatalf("expected IsMFAEnabled=false immediately after DisableMFA")
	}
}
