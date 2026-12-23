package auth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"folio/internal/security"
)

func TestAudit20261221_SessionNegativeMissCache(t *testing.T) {
	ctx := context.Background()
	svc, _, _ := newTestAuthService(t, true, true)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/state", nil)
	req.AddCookie(&http.Cookie{Name: SessionCookieName, Value: "unknown-miss-token-xyz"})

	if id := svc.ResolveRequest(ctx, req); id.Mode != ModeExpired {
		t.Fatalf("expected ModeExpired, got %+v", id)
	}
	th := security.HashToken("unknown-miss-token-xyz")
	svc.sessMu.RLock()
	_, cached := svc.sessMissCache[th]
	svc.sessMu.RUnlock()
	if !cached {
		t.Fatalf("expected unknown session token hash to be recorded in sessMissCache")
	}

	svc.invalidateSessionCache(th)
	svc.sessMu.RLock()
	_, stillCached := svc.sessMissCache[th]
	svc.sessMu.RUnlock()
	if stillCached {
		t.Fatalf("expected invalidateSessionCache to clear sessMissCache entry")
	}
}
