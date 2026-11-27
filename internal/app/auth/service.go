package auth

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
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
	Mode        IdentityMode `json:"mode"`
	Username    string       `json:"username"`
	AuthEnabled bool         `json:"auth_enabled"`
	IsDemo      bool         `json:"is_demo"`
	HasAuthHint bool         `json:"has_auth_hint"`
	SessionID   string       `json:"-"`
	TokenHash   string       `json:"-"`
	ExpiresAt   time.Time    `json:"-"`
}

type mfaChallenge struct {
	Username     string
	IP           string
	ExpiresAt    time.Time
	AttemptsLeft int
}

type Service struct {
	cfgMgr     *config.Manager
	store      *sqlite.Store
	limiter    *security.LoginRateLimiter
	keys       *security.KeyRing
	mfaMu      sync.Mutex
	challenges map[string]*mfaChallenge
}

func NewService(cfgMgr *config.Manager, store *sqlite.Store) *Service {
	cfg := cfgMgr.Current()
	return &Service{
		cfgMgr:     cfgMgr,
		store:      store,
		limiter:    security.NewLoginRateLimiter(8, 300*time.Second, cfg.App.TrustedProxies),
		keys:       security.NewEphemeralKeyRing(),
		challenges: map[string]*mfaChallenge{},
	}
}

// AttachKeyRing binds the persistent AES-256-GCM master key ring used to encrypt TOTP secrets at rest.
func (s *Service) AttachKeyRing(keys *security.KeyRing) {
	if keys != nil {
		s.keys = keys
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
	Token             string    `json:"token,omitempty"`
	Username          string    `json:"user,omitempty"`
	AuthOn            bool      `json:"auth_on"`
	ExpiresAt         time.Time `json:"expires_at,omitempty"`
	TTLDays           int       `json:"ttl_days,omitempty"`
	MFARequired       bool      `json:"mfa_required,omitempty"`
	MFAChallenge      string    `json:"mfa_challenge,omitempty"`
	MFAMethods        []string  `json:"mfa_methods,omitempty"`
	MFAExpiresIn      int       `json:"expires_in,omitempty"`
	MFAUsedRecovery   bool      `json:"mfa_used_recovery,omitempty"`
	RecoveryRemaining int       `json:"recovery_codes_remaining,omitempty"`
}

type MFAStatusResult struct {
	AuthEnabled            bool   `json:"auth_enabled"`
	Enabled                bool   `json:"enabled"`
	Method                 string `json:"method"`
	RecoveryCodesRemaining int    `json:"recovery_codes_remaining"`
	UpdatedAt              string `json:"updated_at,omitempty"`
}

type MFASetupResult struct {
	Secret     string `json:"secret"`
	OTPAuthURI string `json:"otpauth_uri"`
	Issuer     string `json:"issuer"`
	Account    string `json:"account"`
}

type MFAEnableResult struct {
	Enabled                bool     `json:"enabled"`
	RecoveryCodes          []string `json:"recovery_codes"`
	RecoveryCodesRemaining int      `json:"recovery_codes_remaining"`
}

type AuthError struct {
	Status     int
	Code       string
	Message    string
	RetryAfter int
}

func (e *AuthError) Error() string { return e.Message }

// IsMFAEnabled returns true when TOTP MFA is active for the specified username.
func (s *Service) IsMFAEnabled(ctx context.Context, username string) bool {
	u := strings.TrimSpace(username)
	if u == "" || !s.AuthEnabled() {
		return false
	}
	rec, ok, err := s.store.GetAuthMFA(ctx, u)
	return err == nil && ok && rec.Enabled && len(rec.SecretEnc) > 0
}

// Login validates credentials with rate limiting and constant-time KDF, then issues
// either a server-side revocable session or an MFA challenge when 2FA is active.
func (s *Service) Login(ctx context.Context, r *http.Request, username, password string) (LoginResult, error) {
	return s.LoginWithCode(ctx, r, username, password, "")
}

// LoginWithCode supports both two-step MFA login (mfaCode == "") and single-step login with an inline TOTP/recovery code.
func (s *Service) LoginWithCode(ctx context.Context, r *http.Request, username, password, mfaCode string) (LoginResult, error) {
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

	if len(username) > 256 || len(password) > 256 || len(mfaCode) > 64 {
		s.limiter.RecordFailure(ip)
		return LoginResult{}, &AuthError{
			Status:  http.StatusUnauthorized,
			Code:    "invalid_credentials",
			Message: "用户名或密码错误",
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

	canonUser := strings.TrimSpace(wcfg.AuthUser)

	// Two-factor authentication gate when owner has enabled TOTP MFA.
	if s.IsMFAEnabled(ctx, canonUser) {
		code := strings.TrimSpace(mfaCode)
		if code == "" {
			chToken, err := s.createMFAChallenge(canonUser, ip)
			if err != nil {
				return LoginResult{}, err
			}
			return LoginResult{
				AuthOn:       true,
				MFARequired:  true,
				MFAChallenge: chToken,
				MFAMethods:   []string{"totp", "recovery_code"},
				MFAExpiresIn: 300,
			}, nil
		}
		usedRecovery, remCodes, err := s.verifyUserMFACode(ctx, canonUser, code, true)
		if err != nil {
			s.limiter.RecordFailure(ip)
			s.store.AddSystemEvent(ctx, "warn", "auth", "二步验证码校验失败", map[string]any{"user": canonUser, "ip": ip})
			return LoginResult{}, err
		}
		s.limiter.Clear(ip)
		return s.issueSession(ctx, r, canonUser, ip, true, usedRecovery, remCodes)
	}

	s.limiter.Clear(ip)
	return s.issueSession(ctx, r, canonUser, ip, false, false, 0)
}

// VerifyMFAChallenge completes step 2 of MFA login using a 6-digit TOTP code or one-time recovery code.
func (s *Service) VerifyMFAChallenge(ctx context.Context, r *http.Request, challengeToken, code string) (LoginResult, error) {
	ip := s.limiter.ClientIP(r)
	if allowed, retryAfter := s.limiter.Allow(ip); !allowed {
		return LoginResult{}, &AuthError{
			Status:     http.StatusTooManyRequests,
			Code:       "rate_limited",
			Message:    "验证失败次数过多，请稍后再试",
			RetryAfter: retryAfter,
		}
	}

	chToken := strings.TrimSpace(challengeToken)
	rawCode := strings.TrimSpace(code)
	if chToken == "" || rawCode == "" || len(chToken) > 128 || len(rawCode) > 64 {
		s.limiter.RecordFailure(ip)
		return LoginResult{}, &AuthError{
			Status:  http.StatusBadRequest,
			Code:    "invalid_mfa_request",
			Message: "请输入有效的 6 位动态验证码或恢复码",
		}
	}

	chHash := security.HashToken(chToken)
	now := time.Now().UTC()

	s.mfaMu.Lock()
	ch, exists := s.challenges[chHash]
	if !exists || now.After(ch.ExpiresAt) || ch.AttemptsLeft <= 0 {
		delete(s.challenges, chHash)
		s.mfaMu.Unlock()
		s.limiter.RecordFailure(ip)
		return LoginResult{}, &AuthError{
			Status:  http.StatusUnauthorized,
			Code:    "mfa_challenge_expired",
			Message: "二次验证会话已过期，请重新输入账号密码",
		}
	}
	if ch.IP != "" && ip != "" && ch.IP != ip {
		s.mfaMu.Unlock()
		s.limiter.RecordFailure(ip)
		return LoginResult{}, &AuthError{
			Status:  http.StatusUnauthorized,
			Code:    "mfa_challenge_expired",
			Message: "网络环境发生变化，请重新登录",
		}
	}
	username := ch.Username
	s.mfaMu.Unlock()

	usedRecovery, remCodes, err := s.verifyUserMFACode(ctx, username, rawCode, true)
	if err != nil {
		s.mfaMu.Lock()
		if cur, ok := s.challenges[chHash]; ok {
			cur.AttemptsLeft--
			if cur.AttemptsLeft <= 0 {
				delete(s.challenges, chHash)
			}
		}
		s.mfaMu.Unlock()
		s.limiter.RecordFailure(ip)
		s.store.AddSystemEvent(ctx, "warn", "auth", "MFA 二步验证码错误", map[string]any{"user": username, "ip": ip})
		return LoginResult{}, err
	}

	s.mfaMu.Lock()
	delete(s.challenges, chHash)
	s.mfaMu.Unlock()

	s.limiter.Clear(ip)
	return s.issueSession(ctx, r, username, ip, true, usedRecovery, remCodes)
}

func (s *Service) createMFAChallenge(username, ip string) (string, error) {
	raw, err := security.RandomTokenHex(24)
	if err != nil {
		return "", err
	}
	now := time.Now().UTC()
	s.mfaMu.Lock()
	defer s.mfaMu.Unlock()
	for k, v := range s.challenges {
		if now.After(v.ExpiresAt) || v.AttemptsLeft <= 0 {
			delete(s.challenges, k)
		}
	}
	if len(s.challenges) >= 64 {
		// Evict oldest expiring challenge to bound memory
		var oldestKey string
		var oldestExp time.Time
		for k, v := range s.challenges {
			if oldestKey == "" || v.ExpiresAt.Before(oldestExp) {
				oldestKey = k
				oldestExp = v.ExpiresAt
			}
		}
		if oldestKey != "" {
			delete(s.challenges, oldestKey)
		}
	}
	s.challenges[security.HashToken(raw)] = &mfaChallenge{
		Username:     username,
		IP:           ip,
		ExpiresAt:    now.Add(5 * time.Minute),
		AttemptsLeft: 5,
	}
	return raw, nil
}

func (s *Service) issueSession(ctx context.Context, r *http.Request, canonUser, ip string, mfaVerified, usedRecovery bool, remCodes int) (LoginResult, error) {
	wcfg := s.cfgMgr.Current().Web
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

	msg := "管理员已登录"
	if mfaVerified && usedRecovery {
		msg = fmt.Sprintf("管理员使用一次性恢复码完成 MFA 登录（剩余 %d 枚恢复码）", remCodes)
	} else if mfaVerified {
		msg = "管理员已通过 TOTP 双因素认证登录"
	}
	s.store.AddSystemEvent(ctx, "info", "auth", msg, map[string]any{"user": canonUser, "ip": ip, "mfa": mfaVerified})
	return LoginResult{
		Token:             rawToken,
		Username:          canonUser,
		AuthOn:            true,
		ExpiresAt:         exp,
		TTLDays:           ttlDays,
		MFAUsedRecovery:   usedRecovery,
		RecoveryRemaining: remCodes,
	}, nil
}

func (s *Service) verifyUserMFACode(ctx context.Context, username, rawCode string, allowRecovery bool) (usedRecovery bool, remainingCodes int, err error) {
	rec, ok, dbErr := s.store.GetAuthMFA(ctx, username)
	if dbErr != nil {
		return false, 0, dbErr
	}
	if !ok || !rec.Enabled {
		return false, 0, &AuthError{
			Status:  http.StatusBadRequest,
			Code:    "mfa_not_enabled",
			Message: "当前账号尚未启用双因素认证",
		}
	}
	secretBytes, decErr := s.keys.Decrypt(rec.SecretEnc)
	if decErr != nil {
		return false, 0, fmt.Errorf("decrypt mfa secret: %w", decErr)
	}
	secret := string(secretBytes)

	if step, matched := security.VerifyTOTP(secret, rawCode, time.Now().UTC(), 1); matched {
		if step <= rec.LastUsedStep {
			return false, len(rec.RecoveryHashes), &AuthError{
				Status:  http.StatusUnauthorized,
				Code:    "mfa_code_replayed",
				Message: "该动态验证码已被使用，请等待下一组 6 位验证码",
			}
		}
		if err := s.store.UpdateAuthMFALastStep(ctx, username, step); err != nil {
			return false, len(rec.RecoveryHashes), err
		}
		return false, len(rec.RecoveryHashes), nil
	}

	if allowRecovery && len(rec.RecoveryHashes) > 0 {
		if rem, ok := security.VerifyAndConsumeRecoveryCode(rec.RecoveryHashes, rawCode); ok {
			if err := s.store.UpdateAuthMFARecoveryHashes(ctx, username, rem); err != nil {
				return false, len(rec.RecoveryHashes), err
			}
			return true, len(rem), nil
		}
	}

	return false, len(rec.RecoveryHashes), &AuthError{
		Status:  http.StatusUnauthorized,
		Code:    "invalid_mfa_code",
		Message: "动态验证码或恢复码错误，请确认验证器时间同步后重试",
	}
}

// MFAStatus returns the owner's current TOTP 2FA configuration summary.
func (s *Service) MFAStatus(ctx context.Context, username string) (MFAStatusResult, error) {
	if !s.AuthEnabled() {
		return MFAStatusResult{AuthEnabled: false, Enabled: false, Method: "totp"}, nil
	}
	u := strings.TrimSpace(username)
	if u == "" {
		u = strings.TrimSpace(s.cfgMgr.Current().Web.AuthUser)
	}
	rec, ok, err := s.store.GetAuthMFA(ctx, u)
	if err != nil {
		return MFAStatusResult{}, err
	}
	if !ok || !rec.Enabled {
		return MFAStatusResult{AuthEnabled: true, Enabled: false, Method: "totp"}, nil
	}
	return MFAStatusResult{
		AuthEnabled:            true,
		Enabled:                true,
		Method:                 rec.Method,
		RecoveryCodesRemaining: len(rec.RecoveryHashes),
		UpdatedAt:              rec.UpdatedAt,
	}, nil
}

// BeginMFASetup generates and persists a pending (disabled) encrypted TOTP secret for enrollment.
func (s *Service) BeginMFASetup(ctx context.Context, username string) (MFASetupResult, error) {
	if !s.AuthEnabled() {
		return MFASetupResult{}, &AuthError{
			Status:  http.StatusBadRequest,
			Code:    "auth_disabled",
			Message: "本地免密模式未开启账号密码认证，无需配置 MFA",
		}
	}
	u := strings.TrimSpace(username)
	if u == "" {
		u = strings.TrimSpace(s.cfgMgr.Current().Web.AuthUser)
	}
	if existing, ok, err := s.store.GetAuthMFA(ctx, u); err == nil && ok && existing.Enabled {
		return MFASetupResult{}, &AuthError{
			Status:  http.StatusConflict,
			Code:    "mfa_already_enabled",
			Message: "双因素认证已启用；如需更换密钥，请先关闭后再重新绑定",
		}
	}
	secret, err := security.GenerateTOTPSecret()
	if err != nil {
		return MFASetupResult{}, err
	}
	enc, err := s.keys.Encrypt([]byte(secret))
	if err != nil {
		return MFASetupResult{}, err
	}
	if err := s.store.UpsertAuthMFA(ctx, sqlite.AuthMFARecord{
		Username:       u,
		Method:         "totp",
		Enabled:        false,
		SecretEnc:      enc,
		RecoveryHashes: []string{},
		LastUsedStep:   0,
	}); err != nil {
		return MFASetupResult{}, err
	}
	issuer := "Folio Workstation"
	return MFASetupResult{
		Secret:     secret,
		OTPAuthURI: security.BuildOTPAuthURI(issuer, u, secret),
		Issuer:     issuer,
		Account:    u,
	}, nil
}

// ConfirmMFAEnable verifies the owner's current password and first 6-digit TOTP code,
// activates MFA, revokes other active sessions, and returns one-time recovery codes.
func (s *Service) ConfirmMFAEnable(ctx context.Context, username, currentTokenHash, password, code string) (MFAEnableResult, error) {
	wcfg := s.cfgMgr.Current().Web
	if !wcfg.AuthEnabled() {
		return MFAEnableResult{}, &AuthError{Status: http.StatusBadRequest, Code: "auth_disabled", Message: "未启用账号认证"}
	}
	u := strings.TrimSpace(username)
	if u == "" {
		u = strings.TrimSpace(wcfg.AuthUser)
	}
	if !security.VerifyCredentials(wcfg.AuthUser, wcfg.EffectivePasswordHash(), u, password) {
		return MFAEnableResult{}, &AuthError{
			Status:  http.StatusUnauthorized,
			Code:    "invalid_password",
			Message: "当前管理员密码错误",
		}
	}
	rec, ok, err := s.store.GetAuthMFA(ctx, u)
	if err != nil {
		return MFAEnableResult{}, err
	}
	if !ok || len(rec.SecretEnc) == 0 {
		return MFAEnableResult{}, &AuthError{
			Status:  http.StatusBadRequest,
			Code:    "mfa_setup_missing",
			Message: "请先生成双因素认证密钥与二维码",
		}
	}
	if rec.Enabled {
		return MFAEnableResult{}, &AuthError{
			Status:  http.StatusConflict,
			Code:    "mfa_already_enabled",
			Message: "双因素认证已处于启用状态",
		}
	}
	secretBytes, err := s.keys.Decrypt(rec.SecretEnc)
	if err != nil {
		return MFAEnableResult{}, err
	}
	step, matched := security.VerifyTOTP(string(secretBytes), code, time.Now().UTC(), 1)
	if !matched {
		return MFAEnableResult{}, &AuthError{
			Status:  http.StatusUnauthorized,
			Code:    "invalid_mfa_code",
			Message: "6 位动态验证码不正确，请确认手机验证器时间与密钥一致",
		}
	}
	plainCodes, hashes, err := security.GenerateRecoveryCodes(8)
	if err != nil {
		return MFAEnableResult{}, err
	}
	rec.Enabled = true
	rec.RecoveryHashes = hashes
	rec.LastUsedStep = step
	if err := s.store.UpsertAuthMFA(ctx, rec); err != nil {
		return MFAEnableResult{}, err
	}
	if currentTokenHash != "" {
		_ = s.store.RevokeOtherSessions(ctx, currentTokenHash)
	}
	s.store.AddSystemEvent(ctx, "info", "auth", "已启用管理员 TOTP 双因素认证 (MFA) 并吊销其他设备会话", map[string]any{"user": u})
	return MFAEnableResult{
		Enabled:                true,
		RecoveryCodes:          plainCodes,
		RecoveryCodesRemaining: len(plainCodes),
	}, nil
}

// RegenerateRecoveryCodes replaces all existing recovery codes after verifying password + current TOTP code.
func (s *Service) RegenerateRecoveryCodes(ctx context.Context, username, password, code string) ([]string, error) {
	wcfg := s.cfgMgr.Current().Web
	if !wcfg.AuthEnabled() {
		return nil, &AuthError{Status: http.StatusBadRequest, Code: "auth_disabled", Message: "未启用账号认证"}
	}
	u := strings.TrimSpace(username)
	if u == "" {
		u = strings.TrimSpace(wcfg.AuthUser)
	}
	if !security.VerifyCredentials(wcfg.AuthUser, wcfg.EffectivePasswordHash(), u, password) {
		return nil, &AuthError{Status: http.StatusUnauthorized, Code: "invalid_password", Message: "当前管理员密码错误"}
	}
	if _, _, err := s.verifyUserMFACode(ctx, u, code, false); err != nil {
		return nil, err
	}
	plainCodes, hashes, err := security.GenerateRecoveryCodes(8)
	if err != nil {
		return nil, err
	}
	if err := s.store.UpdateAuthMFARecoveryHashes(ctx, u, hashes); err != nil {
		return nil, err
	}
	s.store.AddSystemEvent(ctx, "info", "auth", "已重新生成 8 枚 MFA 一次性恢复码（旧恢复码已作废）", map[string]any{"user": u})
	return plainCodes, nil
}

// DisableMFA removes TOTP 2FA after verifying admin password and either a valid TOTP code or recovery code.
func (s *Service) DisableMFA(ctx context.Context, username, password, code string) error {
	wcfg := s.cfgMgr.Current().Web
	if !wcfg.AuthEnabled() {
		return &AuthError{Status: http.StatusBadRequest, Code: "auth_disabled", Message: "未启用账号认证"}
	}
	u := strings.TrimSpace(username)
	if u == "" {
		u = strings.TrimSpace(wcfg.AuthUser)
	}
	if !security.VerifyCredentials(wcfg.AuthUser, wcfg.EffectivePasswordHash(), u, password) {
		return &AuthError{Status: http.StatusUnauthorized, Code: "invalid_password", Message: "当前管理员密码错误"}
	}
	if _, _, err := s.verifyUserMFACode(ctx, u, code, true); err != nil {
		return err
	}
	if err := s.store.DeleteAuthMFA(ctx, u); err != nil {
		return err
	}
	s.store.AddSystemEvent(ctx, "warn", "auth", "已关闭管理员双因素认证 (MFA)", map[string]any{"user": u})
	return nil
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
	isHTTPS := security.IsSecureRequest(r, trustedProxies)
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

func ClearSessionCookie(w http.ResponseWriter, r *http.Request, trustedProxies ...string) {
	proxies := trustedProxies
	if len(proxies) == 0 {
		proxies = []string{"127.0.0.1", "::1"}
	}
	secure := security.IsSecureRequest(r, proxies)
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
