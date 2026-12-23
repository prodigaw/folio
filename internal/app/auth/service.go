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
	inFlight     bool
}

type cachedSession struct {
	rec      sqlite.SessionRecord
	cachedAt time.Time
}

type cachedMFAEnabled struct {
	enabled  bool
	cachedAt time.Time
}

const (
	sessionCacheTTL     = 15 * time.Second
	sessionCacheMax     = 64
	sessionMissCacheTTL = 30 * time.Second
	sessionMissCacheMax = 2048
	mfaCacheTTL         = 30 * time.Second
)

type Service struct {
	cfgMgr            *config.Manager
	store             *sqlite.Store
	limiter           *security.LoginRateLimiter
	accountLimiter    *security.LoginRateLimiter
	mfaAccountLimiter *security.LoginRateLimiter
	challengeLimiter  *security.RequestRateLimiter
	kdfSem            chan struct{}
	keys              *security.KeyRing
	mfaMu             sync.Mutex
	challenges        map[string]*mfaChallenge
	sessMu            sync.RWMutex
	sessCache         map[string]cachedSession
	sessMissCache     map[string]time.Time
	sessGen           uint64
	mfaCacheMu        sync.RWMutex
	mfaCache          map[string]cachedMFAEnabled
	mfaCacheGen       uint64
}

func NewService(cfgMgr *config.Manager, store *sqlite.Store) *Service {
	cfg := cfgMgr.Snapshot()
	return &Service{
		cfgMgr:            cfgMgr,
		store:             store,
		limiter:           security.NewLoginRateLimiter(8, 300*time.Second, cfg.App.TrustedProxies),
		accountLimiter:    security.NewLoginRateLimiter(24, 600*time.Second, cfg.App.TrustedProxies),
		mfaAccountLimiter: security.NewLoginRateLimiter(15, 600*time.Second, cfg.App.TrustedProxies),
		challengeLimiter:  security.NewRequestRateLimiter(12, 300*time.Second, 1024),
		kdfSem:            make(chan struct{}, 2),
		keys:              security.NewEphemeralKeyRing(),
		challenges:        map[string]*mfaChallenge{},
		sessCache:         map[string]cachedSession{},
		sessMissCache:     map[string]time.Time{},
		mfaCache:          map[string]cachedMFAEnabled{},
	}
}

func (s *Service) invalidateSessionCache(tokenHash string) {
	s.sessMu.Lock()
	s.sessGen++
	if tokenHash == "" {
		clear(s.sessCache)
		clear(s.sessMissCache)
	} else {
		delete(s.sessCache, tokenHash)
		delete(s.sessMissCache, tokenHash)
	}
	s.sessMu.Unlock()
}

func (s *Service) invalidateOtherSessionCache(keepTokenHash string) {
	s.sessMu.Lock()
	s.sessGen++
	for k := range s.sessCache {
		if k != keepTokenHash {
			delete(s.sessCache, k)
		}
	}
	s.sessMu.Unlock()
}

func (s *Service) invalidateMFACache() {
	s.mfaCacheMu.Lock()
	s.mfaCacheGen++
	clear(s.mfaCache)
	s.mfaCacheMu.Unlock()
}

func (s *Service) canonicalMFAUser(username string) string {
	u := strings.ToLower(strings.TrimSpace(username))
	if u == "" {
		u = strings.ToLower(strings.TrimSpace(s.cfgMgr.Snapshot().Web.AuthUser))
	}
	return u
}

func (s *Service) lookupActiveSession(ctx context.Context, th string) (sqlite.SessionRecord, bool, error) {
	now := time.Now().UTC()
	s.sessMu.RLock()
	gen := s.sessGen
	if ent, ok := s.sessCache[th]; ok && now.Sub(ent.cachedAt) < sessionCacheTTL {
		s.sessMu.RUnlock()
		if !ent.rec.ExpiresAt.IsZero() && now.After(ent.rec.ExpiresAt) {
			s.invalidateSessionCache(th)
			return sqlite.SessionRecord{}, false, nil
		}
		return ent.rec, true, nil
	}
	if missExp, ok := s.sessMissCache[th]; ok && now.Before(missExp) {
		s.sessMu.RUnlock()
		return sqlite.SessionRecord{}, false, nil
	}
	s.sessMu.RUnlock()

	rec, ok, err := s.store.FindActiveSession(ctx, th)
	if err != nil {
		return sqlite.SessionRecord{}, false, err
	}
	if !ok {
		s.sessMu.Lock()
		if s.sessGen == gen {
			if s.sessMissCache == nil {
				s.sessMissCache = map[string]time.Time{}
			}
			if len(s.sessMissCache) >= sessionMissCacheMax {
				for k, exp := range s.sessMissCache {
					if !now.Before(exp) {
						delete(s.sessMissCache, k)
					}
				}
				if len(s.sessMissCache) >= sessionMissCacheMax {
					clear(s.sessMissCache)
				}
			}
			s.sessMissCache[th] = now.Add(sessionMissCacheTTL)
		}
		s.sessMu.Unlock()
		return sqlite.SessionRecord{}, false, nil
	}
	s.sessMu.Lock()
	if s.sessGen == gen {
		delete(s.sessMissCache, th)
		if len(s.sessCache) >= sessionCacheMax {
			for k, v := range s.sessCache {
				if now.Sub(v.cachedAt) >= sessionCacheTTL {
					delete(s.sessCache, k)
				}
			}
			if len(s.sessCache) >= sessionCacheMax {
				clear(s.sessCache)
			}
		}
		s.sessCache[th] = cachedSession{rec: rec, cachedAt: now}
	}
	s.sessMu.Unlock()
	return rec, true, nil
}

func (s *Service) acquireKDF(ctx context.Context) (func(), error) {
	if s.kdfSem == nil {
		return func() {}, nil
	}
	timer := time.NewTimer(2 * time.Second)
	defer timer.Stop()
	select {
	case s.kdfSem <- struct{}{}:
		return func() { <-s.kdfSem }, nil
	case <-timer.C:
		return nil, &AuthError{
			Status:     http.StatusTooManyRequests,
			Code:       "auth_busy",
			Message:    "认证服务繁忙，请稍后再试",
			RetryAfter: 2,
		}
	case <-ctx.Done():
		return nil, &AuthError{
			Status:  http.StatusRequestTimeout,
			Code:    "request_canceled",
			Message: "请求已取消",
		}
	}
}

// AttachKeyRing binds the persistent AES-256-GCM master key ring used to encrypt TOTP secrets at rest.
func (s *Service) AttachKeyRing(keys *security.KeyRing) {
	if keys != nil {
		s.keys = keys
	}
}

func (s *Service) AuthEnabled() bool {
	return s.cfgMgr.Snapshot().Web.AuthEnabled()
}

func (s *Service) ClientIP(r *http.Request) string {
	return s.limiter.ClientIP(r)
}

// ResolveRequest evaluates the request authentication status cleanly.
func (s *Service) ResolveRequest(ctx context.Context, r *http.Request) Identity {
	wcfg := s.cfgMgr.Snapshot().Web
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
		if rec, ok, err := s.lookupActiveSession(ctx, th); err == nil && ok {
			if strings.EqualFold(strings.TrimSpace(rec.Username), strings.TrimSpace(wcfg.AuthUser)) {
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
			_ = s.store.RevokeSession(ctx, th)
			s.invalidateSessionCache(th)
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
	if !s.AuthEnabled() {
		return false
	}
	u := s.canonicalMFAUser(username)
	if u == "" {
		return false
	}
	now := time.Now().UTC()
	s.mfaCacheMu.RLock()
	gen := s.mfaCacheGen
	if ent, ok := s.mfaCache[u]; ok && now.Sub(ent.cachedAt) < mfaCacheTTL {
		s.mfaCacheMu.RUnlock()
		return ent.enabled
	}
	s.mfaCacheMu.RUnlock()

	rec, ok, err := s.store.GetAuthMFA(ctx, u)
	if err != nil {
		return false
	}
	enabled := ok && rec.Enabled && len(rec.SecretEnc) > 0
	s.mfaCacheMu.Lock()
	if s.mfaCacheGen == gen {
		s.mfaCache[u] = cachedMFAEnabled{enabled: enabled, cachedAt: now}
	}
	s.mfaCacheMu.Unlock()
	return enabled
}

// Login validates credentials with rate limiting and constant-time KDF, then issues
// either a server-side revocable session or an MFA challenge when 2FA is active.
func (s *Service) Login(ctx context.Context, r *http.Request, username, password string) (LoginResult, error) {
	return s.LoginWithCode(ctx, r, username, password, "")
}

// LoginWithCode supports both two-step MFA login (mfaCode == "") and single-step login with an inline TOTP/recovery code.
func (s *Service) LoginWithCode(ctx context.Context, r *http.Request, username, password, mfaCode string) (LoginResult, error) {
	wcfg := s.cfgMgr.Snapshot().Web
	if !wcfg.AuthEnabled() {
		return LoginResult{
			Username:  "local",
			AuthOn:    false,
			ExpiresAt: time.Now().UTC().AddDate(1, 0, 0),
			TTLDays:   wcfg.AuthTTLDays,
		}, nil
	}

	ip := s.limiter.ClientIP(r)
	finishIP, allowed, retryAfter := s.limiter.TryBeginAttempt(ip)
	if !allowed {
		return LoginResult{}, &AuthError{
			Status:     http.StatusTooManyRequests,
			Code:       "rate_limited",
			Message:    "登录失败次数过多，请稍后再试",
			RetryAfter: retryAfter,
		}
	}
	defer finishIP(false)

	acctKey := "owner:" + strings.ToLower(strings.TrimSpace(wcfg.AuthUser))
	finishAcct, allowedAcct, retryAcct := s.accountLimiter.TryBeginAttempt(acctKey)
	if !allowedAcct {
		return LoginResult{}, &AuthError{
			Status:     http.StatusTooManyRequests,
			Code:       "rate_limited",
			Message:    "账号登录保护触发，请稍后再试",
			RetryAfter: retryAcct,
		}
	}
	defer finishAcct(false)

	if len(username) > 256 || len(password) > 256 || len(mfaCode) > 64 {
		finishIP(true)
		finishAcct(true)
		return LoginResult{}, &AuthError{
			Status:  http.StatusUnauthorized,
			Code:    "invalid_credentials",
			Message: "用户名或密码错误",
		}
	}

	releaseKDF, kdfErr := s.acquireKDF(ctx)
	if kdfErr != nil {
		return LoginResult{}, kdfErr
	}
	credOK := security.VerifyCredentials(wcfg.AuthUser, wcfg.EffectivePasswordHash(), username, password)
	releaseKDF()

	if !credOK {
		finishIP(true)
		finishAcct(true)
		s.store.AddSystemEvent(ctx, "warn", "auth", "登录失败（用户名或密码错误）", map[string]any{"ip": ip})
		return LoginResult{}, &AuthError{
			Status:  http.StatusUnauthorized,
			Code:    "invalid_credentials",
			Message: "用户名或密码错误",
		}
	}

	canonUser := strings.ToLower(strings.TrimSpace(wcfg.AuthUser))

	// Two-factor authentication gate when owner has enabled TOTP MFA.
	if s.IsMFAEnabled(ctx, canonUser) {
		mfaAcctKey := "mfa:" + canonUser
		code := strings.TrimSpace(mfaCode)
		if code == "" {
			if okMfa, mfaRetry := s.mfaAccountLimiter.Allow(mfaAcctKey); !okMfa {
				return LoginResult{}, &AuthError{
					Status:     http.StatusTooManyRequests,
					Code:       "rate_limited",
					Message:    "二步验证保护已触发，请稍后再试",
					RetryAfter: mfaRetry,
				}
			}
			if okCh, chRetry := s.challengeLimiter.AllowAndRecord(ip); !okCh {
				return LoginResult{}, &AuthError{
					Status:     http.StatusTooManyRequests,
					Code:       "rate_limited",
					Message:    "二次验证请求过于频繁，请稍后再试",
					RetryAfter: chRetry,
				}
			}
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
		finishMFA, allowedMFA, retryMFA := s.mfaAccountLimiter.TryBeginAttempt(mfaAcctKey)
		if !allowedMFA {
			return LoginResult{}, &AuthError{
				Status:     http.StatusTooManyRequests,
				Code:       "rate_limited",
				Message:    "二步验证失败次数过多，请稍后再试",
				RetryAfter: retryMFA,
			}
		}
		defer finishMFA(false)

		usedRecovery, remCodes, err := s.verifyUserMFACode(ctx, canonUser, code, true)
		if err != nil {
			finishIP(true)
			finishAcct(true)
			finishMFA(true)
			s.store.AddSystemEvent(ctx, "warn", "auth", "二步验证码校验失败", map[string]any{"user": canonUser, "ip": ip})
			return LoginResult{}, err
		}
		finishIP(false)
		finishAcct(false)
		finishMFA(false)
		s.limiter.Clear(ip)
		s.accountLimiter.Clear(acctKey)
		s.mfaAccountLimiter.Clear(mfaAcctKey)
		return s.issueSession(ctx, r, canonUser, ip, true, usedRecovery, remCodes)
	}

	finishIP(false)
	finishAcct(false)
	s.limiter.Clear(ip)
	s.accountLimiter.Clear(acctKey)
	return s.issueSession(ctx, r, canonUser, ip, false, false, 0)
}

// VerifyMFAChallenge completes step 2 of MFA login using a 6-digit TOTP code or one-time recovery code.
func (s *Service) VerifyMFAChallenge(ctx context.Context, r *http.Request, challengeToken, code string) (LoginResult, error) {
	ip := s.limiter.ClientIP(r)
	finishIP, allowed, retryAfter := s.limiter.TryBeginAttempt(ip)
	if !allowed {
		return LoginResult{}, &AuthError{
			Status:     http.StatusTooManyRequests,
			Code:       "rate_limited",
			Message:    "验证失败次数过多，请稍后再试",
			RetryAfter: retryAfter,
		}
	}
	defer finishIP(false)

	chToken := strings.TrimSpace(challengeToken)
	rawCode := strings.TrimSpace(code)
	if chToken == "" || rawCode == "" || len(chToken) > 128 || len(rawCode) > 64 {
		finishIP(true)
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
		finishIP(true)
		return LoginResult{}, &AuthError{
			Status:  http.StatusUnauthorized,
			Code:    "mfa_challenge_expired",
			Message: "二次验证会话已过期，请重新输入账号密码",
		}
	}
	if ch.inFlight {
		s.mfaMu.Unlock()
		return LoginResult{}, &AuthError{
			Status:     http.StatusTooManyRequests,
			Code:       "mfa_inflight",
			Message:    "验证码正在校验中，请勿并发重复提交",
			RetryAfter: 1,
		}
	}
	if ch.IP != "" && ip != "" && ch.IP != ip {
		s.mfaMu.Unlock()
		finishIP(true)
		return LoginResult{}, &AuthError{
			Status:  http.StatusUnauthorized,
			Code:    "mfa_challenge_expired",
			Message: "网络环境发生变化，请重新登录",
		}
	}
	ch.inFlight = true
	username := ch.Username
	s.mfaMu.Unlock()

	mfaAcctKey := "mfa:" + strings.ToLower(strings.TrimSpace(username))
	finishMFA, allowedMFA, retryMFA := s.mfaAccountLimiter.TryBeginAttempt(mfaAcctKey)
	if !allowedMFA {
		s.mfaMu.Lock()
		if cur, ok := s.challenges[chHash]; ok {
			cur.inFlight = false
		}
		s.mfaMu.Unlock()
		return LoginResult{}, &AuthError{
			Status:     http.StatusTooManyRequests,
			Code:       "rate_limited",
			Message:    "二步验证失败次数过多，请稍后再试",
			RetryAfter: retryMFA,
		}
	}
	defer finishMFA(false)

	s.mfaMu.Lock()
	if cur, ok := s.challenges[chHash]; ok {
		cur.AttemptsLeft--
	}
	s.mfaMu.Unlock()

	usedRecovery, remCodes, err := s.verifyUserMFACode(ctx, username, rawCode, true)
	if err != nil {
		s.mfaMu.Lock()
		if cur, ok := s.challenges[chHash]; ok {
			cur.inFlight = false
			if cur.AttemptsLeft <= 0 {
				delete(s.challenges, chHash)
			}
		}
		s.mfaMu.Unlock()
		finishIP(true)
		finishMFA(true)
		s.store.AddSystemEvent(ctx, "warn", "auth", "MFA 二步验证码错误", map[string]any{"user": username, "ip": ip})
		return LoginResult{}, err
	}

	s.mfaMu.Lock()
	delete(s.challenges, chHash)
	s.mfaMu.Unlock()

	finishIP(false)
	finishMFA(false)
	s.limiter.Clear(ip)
	s.accountLimiter.Clear("owner:" + strings.ToLower(strings.TrimSpace(username)))
	s.mfaAccountLimiter.Clear(mfaAcctKey)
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
	wcfg := s.cfgMgr.Snapshot().Web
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
	if decErr == nil {
		secret := string(secretBytes)
		if step, matched := security.VerifyTOTP(secret, rawCode, time.Now().UTC(), 1); matched {
			claimed, stepErr := s.store.ConsumeAuthMFAStep(ctx, username, step)
			if stepErr != nil {
				return false, len(rec.RecoveryHashes), stepErr
			}
			if !claimed {
				return false, len(rec.RecoveryHashes), &AuthError{
					Status:  http.StatusUnauthorized,
					Code:    "mfa_code_replayed",
					Message: "该动态验证码已被使用，请等待下一组 6 位验证码",
				}
			}
			return false, len(rec.RecoveryHashes), nil
		}
	}

	if allowRecovery && len(rec.RecoveryHashes) > 0 {
		used, remCount, recErr := s.store.ConsumeAuthMFARecoveryCode(ctx, username, rawCode, security.VerifyAndConsumeRecoveryCode)
		if recErr != nil {
			return false, len(rec.RecoveryHashes), recErr
		}
		if used {
			return true, remCount, nil
		}
	}

	if decErr != nil {
		return false, len(rec.RecoveryHashes), fmt.Errorf("decrypt mfa secret: %w", decErr)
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
	u := s.canonicalMFAUser(username)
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
	u := s.canonicalMFAUser(username)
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
	s.invalidateMFACache()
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
func (s *Service) ConfirmMFAEnable(ctx context.Context, r *http.Request, username, currentTokenHash, password, code string) (MFAEnableResult, error) {
	wcfg := s.cfgMgr.Snapshot().Web
	if !wcfg.AuthEnabled() {
		return MFAEnableResult{}, &AuthError{Status: http.StatusBadRequest, Code: "auth_disabled", Message: "未启用账号认证"}
	}
	ip := s.limiter.ClientIP(r)
	finishIP, allowed, retryAfter := s.limiter.TryBeginAttempt(ip)
	if !allowed {
		return MFAEnableResult{}, &AuthError{Status: http.StatusTooManyRequests, Code: "rate_limited", Message: "操作失败次数过多，请稍后再试", RetryAfter: retryAfter}
	}
	defer finishIP(false)

	if len(password) > 256 || len(code) > 64 {
		finishIP(true)
		return MFAEnableResult{}, &AuthError{Status: http.StatusBadRequest, Code: "invalid_mfa_request", Message: "密码或验证码长度超出限制"}
	}

	u := strings.ToLower(strings.TrimSpace(username))
	if u == "" {
		u = strings.ToLower(strings.TrimSpace(wcfg.AuthUser))
	}
	acctKey := "mfa:" + u
	finishAcct, acctAllowed, acctRetry := s.mfaAccountLimiter.TryBeginAttempt(acctKey)
	if !acctAllowed {
		return MFAEnableResult{}, &AuthError{Status: http.StatusTooManyRequests, Code: "rate_limited", Message: "操作失败次数过多，请稍后再试", RetryAfter: acctRetry}
	}
	defer finishAcct(false)

	releaseKDF, kdfErr := s.acquireKDF(ctx)
	if kdfErr != nil {
		return MFAEnableResult{}, kdfErr
	}
	credOK := security.VerifyCredentials(wcfg.AuthUser, wcfg.EffectivePasswordHash(), u, password)
	releaseKDF()
	if !credOK {
		finishIP(true)
		finishAcct(true)
		s.store.AddSystemEvent(ctx, "warn", "auth", "启用 MFA 密码校验失败", map[string]any{"user": u, "ip": ip})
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
		finishIP(true)
		finishAcct(true)
		s.store.AddSystemEvent(ctx, "warn", "auth", "启用 MFA 动态验证码校验失败", map[string]any{"user": u, "ip": ip})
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
	s.invalidateMFACache()
	finishIP(false)
	finishAcct(false)
	s.limiter.Clear(ip)
	s.mfaAccountLimiter.Clear(acctKey)
	if currentTokenHash != "" {
		_ = s.store.RevokeOtherSessions(ctx, currentTokenHash)
		s.invalidateOtherSessionCache(currentTokenHash)
	}
	s.store.AddSystemEvent(ctx, "info", "auth", "已启用管理员 TOTP 双因素认证 (MFA) 并吊销其他设备会话", map[string]any{"user": u})
	return MFAEnableResult{
		Enabled:                true,
		RecoveryCodes:          plainCodes,
		RecoveryCodesRemaining: len(plainCodes),
	}, nil
}

// RegenerateRecoveryCodes replaces all existing recovery codes after verifying password + current TOTP code.
func (s *Service) RegenerateRecoveryCodes(ctx context.Context, r *http.Request, username, password, code string) ([]string, error) {
	wcfg := s.cfgMgr.Snapshot().Web
	if !wcfg.AuthEnabled() {
		return nil, &AuthError{Status: http.StatusBadRequest, Code: "auth_disabled", Message: "未启用账号认证"}
	}
	ip := s.limiter.ClientIP(r)
	finishIP, allowed, retryAfter := s.limiter.TryBeginAttempt(ip)
	if !allowed {
		return nil, &AuthError{Status: http.StatusTooManyRequests, Code: "rate_limited", Message: "操作失败次数过多，请稍后再试", RetryAfter: retryAfter}
	}
	defer finishIP(false)

	if len(password) > 256 || len(code) > 64 {
		finishIP(true)
		return nil, &AuthError{Status: http.StatusBadRequest, Code: "invalid_mfa_request", Message: "密码或验证码长度超出限制"}
	}

	u := strings.ToLower(strings.TrimSpace(username))
	if u == "" {
		u = strings.ToLower(strings.TrimSpace(wcfg.AuthUser))
	}
	acctKey := "mfa:" + u
	finishAcct, acctAllowed, acctRetry := s.mfaAccountLimiter.TryBeginAttempt(acctKey)
	if !acctAllowed {
		return nil, &AuthError{Status: http.StatusTooManyRequests, Code: "rate_limited", Message: "操作失败次数过多，请稍后再试", RetryAfter: acctRetry}
	}
	defer finishAcct(false)

	releaseKDF, kdfErr := s.acquireKDF(ctx)
	if kdfErr != nil {
		return nil, kdfErr
	}
	credOK := security.VerifyCredentials(wcfg.AuthUser, wcfg.EffectivePasswordHash(), u, password)
	releaseKDF()
	if !credOK {
		finishIP(true)
		finishAcct(true)
		s.store.AddSystemEvent(ctx, "warn", "auth", "重置 MFA 恢复码密码校验失败", map[string]any{"user": u, "ip": ip})
		return nil, &AuthError{Status: http.StatusUnauthorized, Code: "invalid_password", Message: "当前管理员密码错误"}
	}
	if _, _, err := s.verifyUserMFACode(ctx, u, code, false); err != nil {
		finishIP(true)
		finishAcct(true)
		s.store.AddSystemEvent(ctx, "warn", "auth", "重置 MFA 恢复码动态验证码校验失败", map[string]any{"user": u, "ip": ip})
		return nil, err
	}
	plainCodes, hashes, err := security.GenerateRecoveryCodes(8)
	if err != nil {
		return nil, err
	}
	if err := s.store.UpdateAuthMFARecoveryHashes(ctx, u, hashes); err != nil {
		return nil, err
	}
	finishIP(false)
	finishAcct(false)
	s.limiter.Clear(ip)
	s.mfaAccountLimiter.Clear(acctKey)
	s.store.AddSystemEvent(ctx, "info", "auth", "已重新生成 8 枚 MFA 一次性恢复码（旧恢复码已作废）", map[string]any{"user": u})
	return plainCodes, nil
}

// DisableMFA removes TOTP 2FA after verifying admin password and either a valid TOTP code or recovery code.
func (s *Service) DisableMFA(ctx context.Context, r *http.Request, username, currentTokenHash, password, code string) error {
	wcfg := s.cfgMgr.Snapshot().Web
	if !wcfg.AuthEnabled() {
		return &AuthError{Status: http.StatusBadRequest, Code: "auth_disabled", Message: "未启用账号认证"}
	}
	ip := s.limiter.ClientIP(r)
	finishIP, allowed, retryAfter := s.limiter.TryBeginAttempt(ip)
	if !allowed {
		return &AuthError{Status: http.StatusTooManyRequests, Code: "rate_limited", Message: "操作失败次数过多，请稍后再试", RetryAfter: retryAfter}
	}
	defer finishIP(false)

	if len(password) > 256 || len(code) > 64 {
		finishIP(true)
		return &AuthError{Status: http.StatusBadRequest, Code: "invalid_mfa_request", Message: "密码或验证码长度超出限制"}
	}

	u := strings.ToLower(strings.TrimSpace(username))
	if u == "" {
		u = strings.ToLower(strings.TrimSpace(wcfg.AuthUser))
	}
	acctKey := "mfa:" + u
	finishAcct, acctAllowed, acctRetry := s.mfaAccountLimiter.TryBeginAttempt(acctKey)
	if !acctAllowed {
		return &AuthError{Status: http.StatusTooManyRequests, Code: "rate_limited", Message: "操作失败次数过多，请稍后再试", RetryAfter: acctRetry}
	}
	defer finishAcct(false)

	releaseKDF, kdfErr := s.acquireKDF(ctx)
	if kdfErr != nil {
		return kdfErr
	}
	credOK := security.VerifyCredentials(wcfg.AuthUser, wcfg.EffectivePasswordHash(), u, password)
	releaseKDF()
	if !credOK {
		finishIP(true)
		finishAcct(true)
		s.store.AddSystemEvent(ctx, "warn", "auth", "关闭 MFA 密码校验失败", map[string]any{"user": u, "ip": ip})
		return &AuthError{Status: http.StatusUnauthorized, Code: "invalid_password", Message: "当前管理员密码错误"}
	}
	if _, _, err := s.verifyUserMFACode(ctx, u, code, true); err != nil {
		finishIP(true)
		finishAcct(true)
		s.store.AddSystemEvent(ctx, "warn", "auth", "关闭 MFA 验证码校验失败", map[string]any{"user": u, "ip": ip})
		return err
	}
	if err := s.store.DeleteAuthMFA(ctx, u); err != nil {
		return err
	}
	s.invalidateMFACache()
	finishIP(false)
	finishAcct(false)
	s.limiter.Clear(ip)
	s.mfaAccountLimiter.Clear(acctKey)
	s.mfaMu.Lock()
	for k, ch := range s.challenges {
		if strings.EqualFold(ch.Username, u) {
			delete(s.challenges, k)
		}
	}
	s.mfaMu.Unlock()
	if currentTokenHash != "" {
		_ = s.store.RevokeOtherSessions(ctx, currentTokenHash)
		s.invalidateOtherSessionCache(currentTokenHash)
	}
	s.store.AddSystemEvent(ctx, "warn", "auth", "已关闭管理员双因素认证 (MFA)", map[string]any{"user": u})
	return nil
}

// Logout immediately revokes all session tokens carried on the request server-side!
func (s *Service) Logout(ctx context.Context, r *http.Request) {
	for _, raw := range extractAllTokens(r) {
		th := security.HashToken(raw)
		_ = s.store.RevokeSession(ctx, th)
		s.invalidateSessionCache(th)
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
	secure := security.IsSecureRequest(r, trustedProxies)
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
			cand := strings.TrimSpace(authHdr[7:])
			if len(cand) <= 256 {
				token = cand
			}
		}
	}
	if ck, err := r.Cookie(SessionCookieName); err == nil && strings.TrimSpace(ck.Value) != "" {
		hasHint = true
		if token == "" {
			cand := strings.TrimSpace(ck.Value)
			if len(cand) <= 256 {
				token = cand
			}
		}
	}
	return token, hasHint
}

func extractAllTokens(r *http.Request) []string {
	var out []string
	seen := map[string]bool{}
	add := func(cand string) {
		c := strings.TrimSpace(cand)
		if c != "" && len(c) <= 256 && !seen[c] {
			seen[c] = true
			out = append(out, c)
		}
	}
	if authHdr := strings.TrimSpace(r.Header.Get("Authorization")); len(authHdr) > 7 && strings.EqualFold(authHdr[:7], "Bearer ") {
		add(authHdr[7:])
	}
	if ck, err := r.Cookie(SessionCookieName); err == nil {
		add(ck.Value)
	}
	return out
}

func truncateStr(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen]
}
