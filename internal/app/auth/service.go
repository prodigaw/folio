package auth

import (
	"context"
	"net/http"
	"strings"
	"time"

	"folio/internal/config"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

const SessionCookieName = "folio_session"

// IdentityMode describes the resolved caller identity on each request.
type IdentityMode string

const (
	ModeLocal     IdentityMode = "local"     // auth disabled -> unrestricted local operator
	ModeOwner     IdentityMode = "owner"     // authenticated owner via valid revocable session
	ModeDemo      IdentityMode = "demo"      // unauthenticated visitor with zero auth hint -> public demo
	ModeExpired   IdentityMode = "expired"   // invalid/expired/revoked cookie or Bearer -> MUST NOT degrade to demo!
	ModeAnonymous IdentityMode = "anonymous" // unauthenticated when public_demo=false
)

type Identity struct {
	Mode          IdentityMode `json:"mode"`
	Username      string       `json:"username"`
	AuthEnabled   bool         `json:"auth_enabled"`
	IsDemo        bool         `json:"is_demo"`
	HasAuthHint   bool         `json:"has_auth_hint"`
	SessionID     string       `json:"-"`
	TokenHash     string       `json:"-"`
	ExpiresAt     time.Time    `json:"-"`
}

type Service struct {
	cfgMgr  *config.Manager
	store   *sqlite.Store
	limiter *security.LoginRateLimiter
}

func NewService(cfgMgr *config.Manager, store *sqlite.Store) *Service {
	cfg := cfgMgr.Current()
	return &Service{
		cfgMgr:  cfgMgr,
		store:   store,
		limiter: security.NewLoginRateLimiter(8, 300*time.Second, cfg.App.TrustedProxies),
	}
}

func (s *Service) AuthEnabled() bool {
	return s.cfgMgr.Current().Web.AuthEnabled()
}

func (s *Service) ClientIP(r *http.Request) string {
	return s.limiter.ClientIP(r)
}

// ResolveRequest evaluates the request authentication status cleanly.
func (s *Service) ResolveRequest(ctx context.Context, r *http.Request) Identity {
	wcfg := s.cfgMgr.Current().Web
	if !wcfg.AuthEnabled() {
		return Identity{
			Mode:        ModeLocal,
			Username:    "local",
			AuthEnabled: false,
			IsDemo:      false,
		}
	}

	rawToken, hasHint := extractToken(r)
	if rawToken != "" {
		th := security.HashToken(rawToken)
		if rec, ok, err := s.store.FindActiveSession(ctx, th); err == nil && ok {
			return Identity{
				Mode:        ModeOwner,
				Username:    rec.Username,
				AuthEnabled: true,
				IsDemo:      false,
				HasAuthHint: true,
				SessionID:   rec.ID,
				TokenHash:   th,
				ExpiresAt:   rec.ExpiresAt,
			}
		}
	}

	if hasHint {
		// Critical security rule: expired/tampered credentials NEVER fall back to Demo!
		return Identity{
			Mode:        ModeExpired,
			AuthEnabled: true,
			IsDemo:      false,
			HasAuthHint: true,
		}
	}

	if wcfg.PublicDemo {
		return Identity{
			Mode:        ModeDemo,
			Username:    "visitor",
			AuthEnabled: true,
			IsDemo:      true,
			HasAuthHint: false,
		}
	}

	return Identity{
		Mode:        ModeAnonymous,
		AuthEnabled: true,
		IsDemo:      false,
		HasAuthHint: false,
	}
}

type LoginResult struct {
	Token     string    `json:"token,omitempty"`
	Username  string    `json:"user"`
	AuthOn    bool      `json:"auth_on"`
	ExpiresAt time.Time `json:"expires_at"`
	TTLDays   int       `json:"ttl_days"`
}

type AuthError struct {
	Status     int
	Code       string
	Message    string
	RetryAfter int
}

func (e *AuthError) Error() string { return e.Message }

// Login validates credentials with rate limiting and constant-time KDF, then issues
// a server-side revocable session stored in SQLite.
func (s *Service) Login(ctx context.Context, r *http.Request, username, password string) (LoginResult, error) {
	wcfg := s.cfgMgr.Current().Web
	if !wcfg.AuthEnabled() {
		return LoginResult{
			Username:  "local",
			AuthOn:    false,
			ExpiresAt: time.Now().UTC().AddDate(1, 0, 0),
			TTLDays:   wcfg.AuthTTLDays,
		}, nil
	}

	ip := s.limiter.ClientIP(r)
	if allowed, retryAfter := s.limiter.Allow(ip); !allowed {
		return LoginResult{}, &AuthError{
			Status:     http.StatusTooManyRequests,
			Code:       "rate_limited",
			Message:    "登录失败次数过多，请稍后再试",
			RetryAfter: retryAfter,
		}
	}

	if !security.VerifyCredentials(wcfg.AuthUser, wcfg.EffectivePasswordHash(), username, password) {
		s.limiter.RecordFailure(ip)
		s.store.AddSystemEvent(ctx, "warn", "auth", "登录失败（用户名或密码错误）", map[string]any{"ip": ip})
		return LoginResult{}, &AuthError{
			Status:  http.StatusUnauthorized,
			Code:    "invalid_credentials",
			Message: "用户名或密码错误",
		}
	}

	s.limiter.Clear(ip)

	rawToken, err := security.RandomTokenHex(32)
	if err != nil {
		return LoginResult{}, err
	}
	sessID, err := security.RandomTokenHex(16)
	if err != nil {
		return LoginResult{}, err
	}

	ttlDays := wcfg.AuthTTLDays
	if ttlDays < 1 {
		ttlDays = 30
	}
	now := time.Now().UTC()
	exp := now.Add(time.Duration(ttlDays) * 24 * time.Hour)
	canonUser := strings.TrimSpace(wcfg.AuthUser)

	if err := s.store.CreateSession(ctx, sqlite.SessionRecord{
		ID:        sessID,
		TokenHash: security.HashToken(rawToken),
		Username:  canonUser,
		UserAgent: truncateStr(r.UserAgent(), 200),
		IPAddr:    ip,
		CreatedAt: now,
		ExpiresAt: exp,
	}); err != nil {
		return LoginResult{}, err
	}

	s.store.AddSystemEvent(ctx, "info", "auth", "管理员已登录", map[string]any{"user": canonUser, "ip": ip})
	return LoginResult{
		Token:     rawToken,
		Username:  canonUser,
		AuthOn:    true,
		ExpiresAt: exp,
		TTLDays:   ttlDays,
	}, nil
}

// Logout immediately revokes the session token server-side!
func (s *Service) Logout(ctx context.Context, r *http.Request) {
	if raw, _ := extractToken(r); raw != "" {
		_ = s.store.RevokeSession(ctx, security.HashToken(raw))
	}
}

// SetSessionCookie writes an HttpOnly, SameSite=Lax, Secure (when HTTPS) cookie.
// Only trusts X-Forwarded-Proto / CF-Visitor when the immediate peer is in trustedProxies.
func SetSessionCookie(w http.ResponseWriter, r *http.Request, token string, ttlDays int, trustedProxies []string) {
	isHTTPS := isSecureRequest(r, trustedProxies)
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isHTTPS,
		MaxAge:   ttlDays * 86400,
	})
}

func ClearSessionCookie(w http.ResponseWriter, r ...*http.Request) {
	secure := false
	if len(r) > 0 && r[0] != nil {
		secure = isSecureRequest(r[0], []string{"127.0.0.1", "::1"})
	}
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   secure,
		MaxAge:   -1,
	})
}

func isSecureRequest(r *http.Request, trustedProxies []string) bool {
	if r == nil {
		return false
	}
	if r.TLS != nil {
		return true
	}
	if len(trustedProxies) > 0 {
		limiter := security.NewLoginRateLimiter(1, time.Minute, trustedProxies)
		host := r.RemoteAddr
		if idx := strings.LastIndex(host, ":"); idx > 0 {
			host = strings.Trim(host[:idx], "[]")
		}
		if limiter.ClientIP(r) != host || host == "127.0.0.1" || host == "::1" {
			xfp := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")))
			cfv := strings.ToLower(strings.TrimSpace(r.Header.Get("CF-Visitor")))
			if xfp == "https" || strings.Contains(cfv, `"https"`) {
				return true
			}
		}
	}
	return false
}

func extractToken(r *http.Request) (token string, hasHint bool) {
	if authHdr := strings.TrimSpace(r.Header.Get("Authorization")); authHdr != "" {
		hasHint = true
		if len(authHdr) > 7 && strings.EqualFold(authHdr[:7], "Bearer ") {
			token = strings.TrimSpace(authHdr[7:])
		}
	}
	if ck, err := r.Cookie(SessionCookieName); err == nil && strings.TrimSpace(ck.Value) != "" {
		hasHint = true
		if token == "" {
			token = strings.TrimSpace(ck.Value)
		}
	}
	return token, hasHint
}

func truncateStr(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen]
}
