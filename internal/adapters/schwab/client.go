package schwab

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/netx"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

const DefaultAPIBase = "https://api.schwabapi.com"

var (
	ErrAuthRequired = errors.New("schwab authorization required")
)

type APIError struct {
	Status     int
	Message    string
	RetryAfter time.Duration
}

func (e *APIError) Error() string {
	return fmt.Sprintf("Schwab API HTTP %d: %s", e.Status, e.Message)
}

// TokenSet holds Schwab OAuth2 access (30m) and rolling single-use refresh (7d) tokens.
type TokenSet struct {
	AccessToken      string `json:"access_token"`
	RefreshToken     string `json:"refresh_token"`
	AccessExpiresAt  int64  `json:"access_expires_at"`
	RefreshExpiresAt int64  `json:"refresh_expires_at"`
	Scope            string `json:"scope"`
	TokenType        string `json:"token_type"`
	ObtainedAt       int64  `json:"obtained_at"`
}

func (t TokenSet) AccessValid(leewaySec int64) bool {
	return t.AccessToken != "" && time.Now().Unix()+leewaySec < t.AccessExpiresAt
}

func (t TokenSet) RefreshValid() bool {
	return t.RefreshToken != "" && time.Now().Unix() < t.RefreshExpiresAt
}

func (t TokenSet) Status() map[string]any {
	now := time.Now().Unix()
	accLeft := max64(0, t.AccessExpiresAt-now)
	refLeft := max64(0, t.RefreshExpiresAt-now)
	return map[string]any{
		"authorized":           t.RefreshToken != "",
		"access_valid":         t.AccessValid(60),
		"refresh_valid":        t.RefreshValid(),
		"access_seconds_left":  accLeft,
		"refresh_seconds_left": refLeft,
		"refresh_days_left":    math.Round(float64(refLeft)/86400*10) / 10,
		"expiring_soon":        t.RefreshToken != "" && refLeft < 2*86400,
		"needs_reauth":         t.RefreshToken == "" || refLeft <= 0,
	}
}

// RateLimiter enforces Schwab's 120 req/min limit (buffered at 110 req/60s).
type RateLimiter struct {
	mu       sync.Mutex
	maxCalls int
	period   time.Duration
	calls    []time.Time
}

func NewRateLimiter(maxCalls int, period time.Duration) *RateLimiter {
	return &RateLimiter{maxCalls: maxCalls, period: period}
}

func (r *RateLimiter) Wait(ctx context.Context) error {
	for {
		r.mu.Lock()
		now := time.Now()
		cutoff := now.Add(-r.period)
		pruned := r.calls[:0]
		for _, t := range r.calls {
			if t.After(cutoff) {
				pruned = append(pruned, t)
			}
		}
		r.calls = pruned
		if len(r.calls) < r.maxCalls {
			r.calls = append(r.calls, now)
			r.mu.Unlock()
			return nil
		}
		wait := r.period - now.Sub(r.calls[0]) + 50*time.Millisecond
		r.mu.Unlock()

		if wait > 5*time.Second {
			wait = 5 * time.Second
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
}

// StreamerInfo holds Schwab Trader WSS connection & login metadata from /trader/v1/userPreference.
type StreamerInfo struct {
	SocketURL  string `json:"streamerSocketUrl"`
	CustomerID string `json:"schwabClientCustomerId"`
	CorrelID   string `json:"schwabClientCorrelId"`
	Channel    string `json:"schwabClientChannel"`
	FunctionID string `json:"schwabClientFunctionId"`
}

// Client implements Charles Schwab Trader & Market Data API v1 + broker.Adapter.
type Client struct {
	cfgMgr           *config.Manager
	store            *sqlite.Store
	keys             *security.KeyRing
	limiter          *RateLimiter
	tokenMu          sync.Mutex
	httpMu           sync.Mutex
	httpCli          *http.Client
	httpCliBaseURL   string
	httpCliVerifySSL bool
	httpCliProxy     string
	retryBaseDelay   time.Duration
	nowFunc          func() time.Time

	tokCacheMu  sync.RWMutex
	tokCache    TokenSet
	tokCacheSet bool
	tokCacheAt  time.Time
	tokCacheGen uint64

	acctNumMu    sync.RWMutex
	acctNumCache map[string]string
	acctNumAt    time.Time
}

const schwabAcctNumCacheTTL = 6 * time.Hour

var _ broker.Adapter = (*Client)(nil)

func NewClient(cfgMgr *config.Manager, store *sqlite.Store, keys *security.KeyRing) *Client {
	return &Client{
		cfgMgr:         cfgMgr,
		store:          store,
		keys:           keys,
		limiter:        NewRateLimiter(110, 60*time.Second),
		retryBaseDelay: time.Second,
	}
}

// SetRetryBaseDelay overrides the base exponential backoff delay used between retries (primarily for tests).
func (c *Client) SetRetryBaseDelay(d time.Duration) {
	if d <= 0 {
		d = time.Millisecond
	}
	c.retryBaseDelay = d
}

func (c *Client) retryDelay(attempt int) time.Duration {
	base := c.retryBaseDelay
	if base <= 0 {
		base = time.Second
	}
	return time.Duration(minInt(1<<attempt, 8)) * base
}

func (c *Client) ID() string    { return "schwab" }
func (c *Client) Label() string { return "Charles Schwab" }
func (c *Client) Enabled() bool {
	sc := c.cfgMgr.Snapshot().Schwab
	return sc.Enabled && strings.EqualFold(sc.Mode, "api")
}
func (c *Client) Capabilities() domain.BrokerCapabilities {
	return domain.BrokerCapabilitiesFor("schwab")
}

func (c *Client) Status(ctx context.Context) map[string]any {
	sc := c.cfgMgr.Snapshot().Schwab
	out := map[string]any{
		"broker":       "schwab",
		"label":        "Charles Schwab",
		"enabled":      c.Enabled(),
		"mode":         sc.Mode,
		"capabilities": c.Capabilities(),
	}
	if strings.EqualFold(sc.Mode, "api") {
		out["token"] = c.TokenStatus(ctx)
	}
	return out
}

func allowInsecureTLSForURL(rawURL string, verifySSL bool) bool {
	if verifySSL {
		return false
	}
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err == nil {
		h := strings.ToLower(u.Hostname())
		if h == "localhost" || h == "127.0.0.1" || h == "::1" {
			return true
		}
		if ip := net.ParseIP(h); ip != nil && ip.IsLoopback() {
			return true
		}
	}
	slog.Warn("ignoring schwab.verify_ssl=false for non-loopback endpoint", "url", rawURL)
	return false
}

func (c *Client) httpClient() *http.Client {
	scfg := c.cfgMgr.Snapshot().Schwab
	base := c.baseURL()
	verify := scfg.VerifySSL
	proxyStr := strings.TrimSpace(scfg.Proxy)

	c.httpMu.Lock()
	defer c.httpMu.Unlock()
	if c.httpCli != nil && c.httpCliBaseURL == base && c.httpCliVerifySSL == verify && c.httpCliProxy == proxyStr {
		return c.httpCli
	}
	skipVerify := allowInsecureTLSForURL(base, verify)
	var proxyFunc func(*http.Request) (*url.URL, error)
	if proxyStr != "" {
		if pu, err := url.Parse(proxyStr); err == nil {
			proxyFunc = http.ProxyURL(pu)
		}
	}
	tr := netx.NewTransport(&tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: skipVerify,
	}, proxyFunc)
	if c.httpCli != nil {
		c.httpCli.CloseIdleConnections()
	}
	c.httpCli = &http.Client{
		Transport: tr,
		Timeout:   25 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	c.httpCliBaseURL = base
	c.httpCliVerifySSL = verify
	c.httpCliProxy = proxyStr
	return c.httpCli
}

func (c *Client) baseURL() string {
	b := strings.TrimRight(strings.TrimSpace(c.cfgMgr.Snapshot().Schwab.BaseURL), "/")
	if b == "" {
		return DefaultAPIBase
	}
	return b
}

func (c *Client) BuildAuthURL(state string) string {
	scfg := c.cfgMgr.Snapshot().Schwab
	if state == "" {
		state = "folio-oauth"
	}
	scope := scfg.Scope
	if scope == "" {
		scope = "api"
	}
	q := url.Values{
		"response_type": {"code"},
		"client_id":     {scfg.ClientID},
		"redirect_uri":  {scfg.RedirectURI},
		"scope":         {scope},
		"state":         {state},
	}
	return c.baseURL() + "/v1/oauth/authorize?" + q.Encode()
}

const schwabTokenCacheTTL = 15 * time.Second

func (c *Client) loadTokensUncached(ctx context.Context) (TokenSet, error) {
	c.tokCacheMu.RLock()
	gen := c.tokCacheGen
	c.tokCacheMu.RUnlock()
	enc, ok, err := c.store.LoadBrokerToken(ctx, "schwab")
	if err != nil || !ok {
		if err == nil && !ok {
			c.tokCacheMu.Lock()
			if c.tokCacheGen == gen {
				c.tokCache = TokenSet{}
				c.tokCacheSet = true
				c.tokCacheAt = time.Now()
			}
			c.tokCacheMu.Unlock()
		}
		return TokenSet{}, err
	}
	plain, err := c.keys.Decrypt(enc.EncryptedBlob)
	if err != nil {
		return TokenSet{}, fmt.Errorf("decrypt schwab tokens: %w", err)
	}
	var ts TokenSet
	if err := json.Unmarshal(plain, &ts); err != nil {
		return TokenSet{}, err
	}
	c.tokCacheMu.Lock()
	if c.tokCacheGen == gen {
		c.tokCache = ts
		c.tokCacheSet = true
		c.tokCacheAt = time.Now()
	}
	c.tokCacheMu.Unlock()
	return ts, nil
}

func (c *Client) LoadTokens(ctx context.Context) (TokenSet, error) {
	c.tokCacheMu.RLock()
	if c.tokCacheSet && time.Since(c.tokCacheAt) < schwabTokenCacheTTL {
		ts := c.tokCache
		c.tokCacheMu.RUnlock()
		return ts, nil
	}
	c.tokCacheMu.RUnlock()
	return c.loadTokensUncached(ctx)
}

func (c *Client) SaveTokens(ctx context.Context, ts TokenSet) error {
	b, err := json.Marshal(ts)
	if err != nil {
		return err
	}
	enc, err := c.keys.Encrypt(b)
	if err != nil {
		return err
	}
	if err := c.store.SaveBrokerToken(ctx, sqlite.EncryptedBrokerToken{
		Broker:           "schwab",
		EncryptedBlob:    enc,
		AccessExpiresAt:  ts.AccessExpiresAt,
		RefreshExpiresAt: ts.RefreshExpiresAt,
	}); err != nil {
		return err
	}
	c.tokCacheMu.Lock()
	c.tokCacheGen++
	c.tokCache = ts
	c.tokCacheSet = true
	c.tokCacheAt = time.Now()
	c.tokCacheMu.Unlock()
	c.invalidateAccountNumbersCache()
	return nil
}

func (c *Client) invalidateAccountNumbersCache() {
	c.acctNumMu.Lock()
	c.acctNumCache = nil
	c.acctNumAt = time.Time{}
	c.acctNumMu.Unlock()
}

func (c *Client) TokenStatus(ctx context.Context) map[string]any {
	ts, _ := c.LoadTokens(ctx)
	return ts.Status()
}

func (c *Client) ExchangeCode(ctx context.Context, code string) (TokenSet, error) {
	code = strings.TrimSpace(code)
	if code == "" {
		return TokenSet{}, fmt.Errorf("%w: 授权码为空", ErrAuthRequired)
	}
	c.tokenMu.Lock()
	defer c.tokenMu.Unlock()
	return c.tokenRequest(ctx, url.Values{
		"grant_type":   {"authorization_code"},
		"code":         {code},
		"redirect_uri": {c.cfgMgr.Current().Schwab.RedirectURI},
	})
}

func (c *Client) Refresh(ctx context.Context, expectedOldAccess string) (TokenSet, error) {
	c.tokenMu.Lock()
	defer c.tokenMu.Unlock()

	cur, err := c.loadTokensUncached(ctx)
	if err != nil {
		return TokenSet{}, err
	}
	if expectedOldAccess != "" && cur.AccessToken != "" && cur.AccessToken != expectedOldAccess && cur.AccessValid(30) {
		return cur, nil
	}
	if !cur.RefreshValid() {
		return TokenSet{}, fmt.Errorf("%w: refresh_token 不存在或已过 7 天有效期，请重新执行 folio auth", ErrAuthRequired)
	}
	return c.tokenRequest(ctx, url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {cur.RefreshToken},
	})
}

func (c *Client) EnsureAccess(ctx context.Context) (string, error) {
	cur, err := c.LoadTokens(ctx)
	if err != nil {
		return "", err
	}
	if cur.AccessValid(90) {
		return cur.AccessToken, nil
	}
	c.tokenMu.Lock()
	defer c.tokenMu.Unlock()
	cur, err = c.loadTokensUncached(ctx)
	if err != nil {
		return "", err
	}
	if cur.AccessValid(90) {
		return cur.AccessToken, nil
	}
	if !cur.RefreshValid() {
		return "", fmt.Errorf("%w: 嘉信授权已失效，请重新授权", ErrAuthRequired)
	}
	next, err := c.tokenRequest(ctx, url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {cur.RefreshToken},
	})
	if err != nil {
		return "", err
	}
	return next.AccessToken, nil
}

func (c *Client) Keepalive(ctx context.Context) (map[string]any, error) {
	ts, err := c.Refresh(ctx, "")
	if err != nil {
		return nil, err
	}
	return ts.Status(), nil
}

func (c *Client) tokenRequest(ctx context.Context, form url.Values) (TokenSet, error) {
	scfg := c.cfgMgr.Current().Schwab
	if scfg.ClientID == "" || scfg.ClientSecret == "" {
		return TokenSet{}, fmt.Errorf("%w: 未配置 schwab.client_id 或 client_secret", ErrAuthRequired)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL()+"/v1/oauth/token", strings.NewReader(form.Encode()))
	if err != nil {
		return TokenSet{}, err
	}
	basic := base64.StdEncoding.EncodeToString([]byte(scfg.ClientID + ":" + scfg.ClientSecret))
	req.Header.Set("Authorization", "Basic "+basic)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	resp, err := c.httpClient().Do(req)
	if err != nil {
		return TokenSet{}, &APIError{Status: 502, Message: err.Error()}
	}
	defer resp.Body.Close()
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if readErr != nil {
		return TokenSet{}, &APIError{Status: 502, Message: fmt.Sprintf("读取 Schwab 令牌响应失败: %v", readErr)}
	}

	if resp.StatusCode >= 400 {
		if (resp.StatusCode == 400 || resp.StatusCode == 401) && strings.Contains(strings.ToLower(string(body)), "invalid_grant") {
			// Immediately mark stored token expired so doctor & Settings accurately show needs_reauth instead of stale "7 days left".
			if old, loadErr := c.LoadTokens(ctx); loadErr == nil && old.RefreshToken != "" {
				old.AccessExpiresAt = 0
				old.RefreshExpiresAt = time.Now().Unix() - 1
				saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
				_ = c.SaveTokens(saveCtx, old)
				cancel()
			}
			return TokenSet{}, fmt.Errorf("%w: invalid_grant，请重新登录嘉信授权", ErrAuthRequired)
		}
		return TokenSet{}, &APIError{Status: resp.StatusCode, Message: extractErrorText(body, resp.StatusCode)}
	}
	var payload struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int64  `json:"expires_in"`
		Scope        string `json:"scope"`
		TokenType    string `json:"token_type"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return TokenSet{}, &APIError{Status: resp.StatusCode, Message: "令牌响应非合法 JSON"}
	}
	now := time.Now().Unix()
	old, _ := c.LoadTokens(ctx)
	ref := payload.RefreshToken
	isAuthCode := form.Get("grant_type") == "authorization_code"
	// Schwab enforces a hard 7-day absolute TTL from the initial authorization_code login even though
	// refresh_token responses echo/rotate a refresh_token string. Preserve original RefreshExpiresAt on refreshes!
	refExpAt := old.RefreshExpiresAt
	if isAuthCode || refExpAt <= 0 {
		refExpAt = now + 7*86400
	}
	if ref == "" {
		ref = old.RefreshToken
	}
	if ref == "" {
		return TokenSet{}, fmt.Errorf("%w: 授权响应缺少 refresh_token", ErrAuthRequired)
	}
	expIn := payload.ExpiresIn
	if expIn <= 0 {
		expIn = 1800
	}
	next := TokenSet{
		AccessToken:      payload.AccessToken,
		RefreshToken:     ref,
		AccessExpiresAt:  now + expIn,
		RefreshExpiresAt: refExpAt,
		Scope:            payload.Scope,
		TokenType:        payload.TokenType,
		ObtainedAt:       now,
	}
	// Persist single-use rotated refresh token with detached timeout context so caller cancel cannot destroy it.
	var saveErr error
	for i := 0; i < 3; i++ {
		saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		saveErr = c.SaveTokens(saveCtx, next)
		cancel()
		if saveErr == nil {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	if saveErr != nil {
		return TokenSet{}, saveErr
	}
	return next, nil
}

func (c *Client) doJSON(ctx context.Context, method, path string, query url.Values, bodyObj any, allowRetry bool) ([]byte, http.Header, error) {
	fullURL := c.baseURL() + path
	if len(query) > 0 {
		fullURL += "?" + query.Encode()
	}
	var bodyBytes []byte
	if bodyObj != nil {
		b, err := json.Marshal(bodyObj)
		if err != nil {
			return nil, nil, err
		}
		bodyBytes = b
	}

	maxRetries := 1
	if allowRetry {
		maxRetries = 3
	}

	var lastErr error
	refreshed401 := false
	for attempt := 0; attempt <= maxRetries; attempt++ {
		if err := c.limiter.Wait(ctx); err != nil {
			return nil, nil, err
		}
		tok, err := c.EnsureAccess(ctx)
		if err != nil {
			return nil, nil, err
		}
		var reader io.Reader
		if len(bodyBytes) > 0 {
			reader = bytes.NewReader(bodyBytes)
		}
		req, err := http.NewRequestWithContext(ctx, method, fullURL, reader)
		if err != nil {
			return nil, nil, err
		}
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Accept", "application/json")
		if len(bodyBytes) > 0 {
			req.Header.Set("Content-Type", "application/json")
		}

		resp, err := c.httpClient().Do(req)
		if err != nil {
			lastErr = &APIError{Status: 502, Message: err.Error()}
			if allowRetry && attempt < maxRetries {
				sleepCtx(ctx, c.retryDelay(attempt))
				continue
			}
			return nil, nil, lastErr
		}
		respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		resp.Body.Close()
		if readErr != nil {
			lastErr = &APIError{Status: 502, Message: fmt.Sprintf("读取 Schwab 响应失败: %v", readErr)}
			if allowRetry && attempt < maxRetries {
				sleepCtx(ctx, c.retryDelay(attempt))
				continue
			}
			return nil, nil, lastErr
		}

		if resp.StatusCode == 401 {
			if !refreshed401 {
				refreshed401 = true
				if _, rErr := c.Refresh(ctx, tok); rErr != nil {
					return nil, nil, rErr
				}
				continue
			}
			return nil, nil, fmt.Errorf("%w: Schwab 返回 401", ErrAuthRequired)
		}
		if resp.StatusCode == 429 {
			ra := parseRetryAfter(resp.Header.Get("Retry-After"), c.retryDelay(attempt))
			if allowRetry && attempt < maxRetries {
				sleepCtx(ctx, ra)
				continue
			}
			return nil, nil, &APIError{Status: 429, Message: "触发 Schwab 限流（429）", RetryAfter: ra}
		}
		if resp.StatusCode >= 500 && resp.StatusCode < 600 && allowRetry && attempt < maxRetries {
			sleepCtx(ctx, c.retryDelay(attempt))
			continue
		}
		if resp.StatusCode >= 400 {
			return nil, resp.Header, &APIError{
				Status:  resp.StatusCode,
				Message: extractErrorText(respBody, resp.StatusCode),
			}
		}
		return respBody, resp.Header, nil
	}
	return nil, nil, lastErr
}

// GetUserPreference returns Schwab Streamer WSS endpoint and client identifiers.
func (c *Client) GetUserPreference(ctx context.Context) (StreamerInfo, error) {
	b, _, err := c.doJSON(ctx, http.MethodGet, "/trader/v1/userPreference", nil, nil, true)
	if err != nil {
		return StreamerInfo{}, err
	}
	var payload struct {
		StreamerInfo []StreamerInfo `json:"streamerInfo"`
	}
	if err := json.Unmarshal(b, &payload); err != nil {
		return StreamerInfo{}, err
	}
	if len(payload.StreamerInfo) == 0 || strings.TrimSpace(payload.StreamerInfo[0].SocketURL) == "" {
		return StreamerInfo{}, fmt.Errorf("schwab userPreference 未返回 streamerSocketUrl")
	}
	return payload.StreamerInfo[0], nil
}

// GetAccountNumbers fetches plaintext accountNumber -> encrypted hashValue mapping.
// Results are cached in memory for 6 hours (accountNumber->hashValue mappings are static)
// to eliminate redundant API round-trips on every 30s poll and live order submit.
func (c *Client) GetAccountNumbers(ctx context.Context) (map[string]string, error) {
	out, _, err := c.getAccountNumbersCached(ctx, false)
	return out, err
}

func (c *Client) getAccountNumbersCached(ctx context.Context, forceRefresh bool) (map[string]string, bool, error) {
	nowFn := c.nowFunc
	if nowFn == nil {
		nowFn = time.Now
	}
	if !forceRefresh {
		c.acctNumMu.RLock()
		if len(c.acctNumCache) > 0 && nowFn().Sub(c.acctNumAt) < schwabAcctNumCacheTTL {
			out := make(map[string]string, len(c.acctNumCache))
			for k, v := range c.acctNumCache {
				out[k] = v
			}
			c.acctNumMu.RUnlock()
			return out, true, nil
		}
		c.acctNumMu.RUnlock()
	}
	b, _, err := c.doJSON(ctx, http.MethodGet, "/trader/v1/accounts/accountNumbers", nil, nil, true)
	if err != nil {
		return nil, false, err
	}
	var rows []struct {
		AccountNumber string `json:"accountNumber"`
		HashValue     string `json:"hashValue"`
	}
	if err := json.Unmarshal(b, &rows); err != nil {
		return nil, false, err
	}
	out := make(map[string]string, len(rows))
	for _, r := range rows {
		if r.AccountNumber != "" && r.HashValue != "" {
			out[r.AccountNumber] = r.HashValue
		}
	}
	if len(out) > 0 {
		copied := make(map[string]string, len(out))
		for k, v := range out {
			copied[k] = v
		}
		c.acctNumMu.Lock()
		c.acctNumCache = copied
		c.acctNumAt = nowFn()
		c.acctNumMu.Unlock()
	}
	return out, false, nil
}

// FetchPortfolio implements broker.Adapter and extracts accounts, fractional positions,
// cash balances, and full margin snapshots across initial/current/projected balances.
func (c *Client) FetchPortfolio(ctx context.Context) (broker.PortfolioResult, error) {
	hashByNo, fromCache, err := c.getAccountNumbersCached(ctx, false)
	if err != nil {
		return broker.PortfolioResult{}, fmt.Errorf("获取 Schwab 账户哈希映射失败: %w", err)
	}
	b, _, err := c.doJSON(ctx, http.MethodGet, "/trader/v1/accounts", url.Values{"fields": {"positions"}}, nil, true)
	if err != nil {
		return broker.PortfolioResult{}, err
	}
	var rawAccounts []map[string]any
	if err := decodeJSONUseNumber(b, &rawAccounts); err != nil {
		return broker.PortfolioResult{}, err
	}
	if fromCache {
		for _, item := range rawAccounts {
			sec, _ := item["securitiesAccount"].(map[string]any)
			if sec == nil {
				sec = item
			}
			if acctNo := strField(sec, "accountNumber"); acctNo != "" && hashByNo[acctNo] == "" {
				if fresh, _, rErr := c.getAccountNumbersCached(ctx, true); rErr == nil {
					hashByNo = fresh
				}
				break
			}
		}
	}

	scfg := c.cfgMgr.Current().Schwab
	include := map[string]bool{}
	for _, t := range scfg.IncludeAssetTypes {
		include[strings.ToUpper(strings.TrimSpace(t))] = true
	}
	exclude := map[string]bool{}
	for _, s := range scfg.ExcludeSymbols {
		exclude[strings.ToUpper(strings.TrimSpace(s))] = true
	}

	var res broker.PortfolioResult

	for _, item := range rawAccounts {
		sec, _ := item["securitiesAccount"].(map[string]any)
		if sec == nil {
			sec = item
		}
		acctNo := strField(sec, "accountNumber")
		hashVal := hashByNo[acctNo]
		masked := MaskAccount(acctNo)
		if hashVal == "" {
			res.Warnings = append(res.Warnings, fmt.Sprintf("Schwab 账户 %s 缺少加密 hashValue 映射，已跳过", masked))
			continue
		}
		if len(scfg.AccountHashes) > 0 && !AccountMatchesFilter(acctNo, hashVal, masked, scfg.AccountHashes) {
			continue
		}
		acctType := strings.ToUpper(strField(sec, "type"))
		if acctType == "" {
			acctType = "MARGIN"
		}

		res.Accounts = append(res.Accounts, domain.Account{
			ID:                  hashVal,
			Broker:              "schwab",
			AccountNumberMasked: masked,
			DisplayName:         acctType,
			Currency:            "USD",
			IsActive:            true,
		})

		curBal, _ := sec["currentBalances"].(map[string]any)
		initBal, _ := sec["initialBalances"].(map[string]any)
		projBal, _ := sec["projectedBalances"].(map[string]any)
		balMap := curBal
		if balMap == nil {
			balMap = initBal
		}

		cashAmt := firstPresentDecimal(balMap, "cashBalance", "cashAvailableForTrading", "availableFunds")
		bpAmt := firstPresentDecimal(balMap, "buyingPower", "buyingPowerNonMarginableTrade", "availableFunds", "cashAvailableForTrading")
		liqAmt := firstPresentDecimal(balMap, "liquidationValue", "equity")
		res.Cash = append(res.Cash, domain.CashBalance{
			AccountID:        hashVal,
			Broker:           "schwab",
			AccountLabel:     masked,
			Currency:         "USD",
			Amount:           domain.Q2(cashAmt),
			BuyingPower:      domain.Q2(bpAmt),
			LiquidationValue: domain.Q2(liqAmt),
			Source:           "schwab-api",
		})

		// Extract rich margin & risk snapshot across initial/current/projected
		eqD := firstPresentDecimal(curBal, "equity", "liquidationValue")
		if eqD.IsZero() {
			eqD = firstPresentDecimal(initBal, "equity", "liquidationValue")
		}
		marginBalD := firstPresentDecimal(curBal, "marginBalance")
		if marginBalD.IsZero() {
			marginBalD = firstPresentDecimal(initBal, "marginBalance")
		}
		mReqD := firstPresentDecimal(curBal, "maintenanceRequirement", "margin")
		if mReqD.IsZero() {
			mReqD = firstPresentDecimal(initBal, "maintenanceRequirement")
		}
		mCallD := firstPresentDecimal(curBal, "maintenanceCall", "marginCall")
		regTD := firstPresentDecimal(curBal, "regTCall")
		sbpD := firstPresentDecimal(curBal, "stockBuyingPower")
		dtbpD := firstPresentDecimal(curBal, "dayTradingBuyingPower", "intradayBuyingPowerAmount")
		if dtbpD.IsZero() {
			dtbpD = firstPresentDecimal(projBal, "dayTradingBuyingPower")
		}
		smaD := firstPresentDecimal(curBal, "sma")
		if smaD.IsZero() {
			smaD = firstPresentDecimal(initBal, "sma")
		}
		accruedD := firstPresentDecimal(initBal, "accruedInterest")
		if accruedD.IsZero() {
			accruedD = firstPresentDecimal(curBal, "accruedInterest")
		}
		isPDT, _ := sec["isDayTrader"].(bool)
		isInCall := false
		if v, ok := curBal["isInCall"].(bool); ok {
			isInCall = v
		} else if !mCallD.IsZero() || !regTD.IsZero() {
			isInCall = true
		}

		res.Margins = append(res.Margins, domain.MarginSnapshot{
			AccountID:       hashVal,
			AccountLabel:    masked,
			Broker:          "schwab",
			AccountType:     acctType,
			IsDayTrader:     isPDT,
			Equity:          domain.Float64(eqD, 2),
			CashBalance:     domain.Float64(cashAmt, 2),
			BuyingPower:     domain.Float64(bpAmt, 2),
			StockBP:         domain.Float64(sbpD, 2),
			DayTradingBP:    domain.Float64(dtbpD, 2),
			MarginBalance:   domain.Float64(marginBalD.Abs(), 2),
			MaintenanceReq:  domain.Float64(mReqD, 2),
			MaintenanceCall: domain.Float64(mCallD, 2),
			RegTCall:        domain.Float64(regTD, 2),
			IsInCall:        isInCall,
			SMA:             domain.Float64(smaD, 2),
			AccruedInterest: domain.Float64(accruedD, 2),
			UpdatedAt:       time.Now().UTC().Format(time.RFC3339),
		})

		rawPositions, _ := sec["positions"].([]any)
		for _, rp := range rawPositions {
			pm, _ := rp.(map[string]any)
			if pm == nil {
				continue
			}
			inst, _ := pm["instrument"].(map[string]any)
			sym := strings.ToUpper(strField(inst, "symbol"))
			if sym == "" || exclude[sym] {
				continue
			}
			at := strings.ToUpper(strField(inst, "assetType"))
			if at == "" {
				at = strings.ToUpper(strField(pm, "assetType"))
			}
			// Strictly US spot equities/ETFs — unconditionally skip OPTION positions even when IncludeAssetTypes is empty
			if at == "OPTION" || at == "OPTIONS" || at == "FUTURE_OPTION" || strField(inst, "putCall") != "" {
				continue
			}
			if strings.ToUpper(strField(inst, "type")) == "EXCHANGE_TRADED_FUND" ||
				(at == "COLLECTIVE_INVESTMENT" && domain.IsETFDescription(strField(inst, "description"))) {
				at = "ETF"
			}
			if at == "" {
				at = "EQUITY"
			}
			if len(include) > 0 && !include[at] {
				continue
			}

			longQ := domain.D(pm["longQuantity"])
			shortQ := domain.D(pm["shortQuantity"])
			qty := domain.Q4(longQ.Sub(shortQ))
			if qty.IsZero() {
				continue
			}
			if qty.IsNegative() {
				res.Warnings = append(res.Warnings, fmt.Sprintf("%s 为空头持仓（%s），已跳过", sym, qty.String()))
				continue
			}

			avg := domain.D(pm["taxLotAverageLongPrice"])
			if avg.IsZero() {
				avg = domain.D(pm["averagePrice"])
			}
			if avg.IsZero() {
				avg = domain.D(pm["averageLongPrice"])
			}
			avg = domain.Q4(avg)
			if avg.IsZero() {
				res.Warnings = append(res.Warnings, fmt.Sprintf("%s 缺少平均成本价，按 0 处理", sym))
			}

			cur := strings.ToUpper(strField(inst, "currency"))
			if cur == "" {
				cur = "USD"
			}
			res.Positions = append(res.Positions, domain.AccountPosition{
				AccountID:    hashVal,
				Broker:       "schwab",
				AccountLabel: masked,
				Symbol:       sym,
				AssetType:    at,
				Description:  strField(inst, "description"),
				Quantity:     qty,
				AvgCost:      avg,
				Currency:     cur,
				Source:       "schwab-api",
			})
		}
	}

	return res, nil
}

// GetOrders fetches raw orders across accounts (or one specific account_hash).
func (c *Client) GetOrders(ctx context.Context, accountHash string, daysBack int, status string) ([]map[string]any, error) {
	if daysBack <= 0 {
		daysBack = 14
	}
	now := time.Now().UTC()
	q := url.Values{
		"fromEnteredTime": {now.AddDate(0, 0, -daysBack).Format("2006-01-02T15:04:05.000Z")},
		"toEnteredTime":   {now.Format("2006-01-02T15:04:05.000Z")},
		"maxResults":      {"100"},
	}
	if status != "" {
		q.Set("status", status)
	}
	path := "/trader/v1/orders"
	if accountHash != "" {
		path = "/trader/v1/accounts/" + url.PathEscape(accountHash) + "/orders"
	}
	b, _, err := c.doJSON(ctx, http.MethodGet, path, q, nil, true)
	if err != nil {
		return nil, err
	}
	var rows []map[string]any
	if err := decodeJSONUseNumber(b, &rows); err != nil {
		return nil, err
	}
	return rows, nil
}

// ListOrders implements broker.Adapter returning normalized TradeOrder records (excluding option legs).
func (c *Client) ListOrders(ctx context.Context, accountID string, daysBack int, status string) ([]domain.TradeOrder, error) {
	rawOrders, err := c.GetOrders(ctx, accountID, daysBack, status)
	if err != nil {
		return nil, err
	}
	label := MaskAccount(accountID)
	out := make([]domain.TradeOrder, 0, len(rawOrders))
	for _, raw := range rawOrders {
		ord := NormalizeSchwabOrder(raw, accountID, label)
		if ord.AssetType == "OPTION" || ord.Symbol == "" {
			continue
		}
		out = append(out, ord)
	}
	return out, nil
}

func (c *Client) PreviewRawOrder(ctx context.Context, accountHash string, payload map[string]any) (map[string]any, error) {
	path := "/trader/v1/accounts/" + url.PathEscape(accountHash) + "/previewOrder"
	b, _, err := c.doJSON(ctx, http.MethodPost, path, nil, payload, false)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	_ = decodeJSONUseNumber(b, &out)
	return out, nil
}

func validateSchwabWholeOrder(spec domain.OrderSpec) error {
	if spec.OrderMode == "DOLLARS" || spec.Quantity < 1 || math.Abs(spec.Quantity-math.Round(spec.Quantity)) > 1e-6 {
		return &APIError{Status: http.StatusBadRequest, Message: "Schwab 实盘仅支持 >=1 的整股委托，不支持碎股或按金额下单"}
	}
	return nil
}

func (c *Client) PreviewOrder(ctx context.Context, accountID string, spec domain.OrderSpec) (broker.BrokerPreview, error) {
	if err := validateSchwabWholeOrder(spec); err != nil {
		return broker.BrokerPreview{Rejects: []string{err.Error()}}, nil
	}
	payload := BuildOrderPayload(spec)
	rawPrev, err := c.PreviewRawOrder(ctx, accountID, payload)
	if err != nil {
		return broker.BrokerPreview{}, err
	}
	var prev broker.BrokerPreview
	if ob, ok := rawPrev["orderBalance"].(map[string]any); ok {
		prev.EstimatedCommission = domain.Float64(domain.D(ob["projectedCommission"]), 2)
	}
	if v, ok := rawPrev["orderValidationResult"].(map[string]any); ok {
		prev.Warnings = collectMsgStrings(v["warns"])
		prev.Rejects = collectMsgStrings(v["rejects"])
	}
	return prev, nil
}

func (c *Client) PlaceRawOrder(ctx context.Context, accountHash string, payload map[string]any) (string, error) {
	path := "/trader/v1/accounts/" + url.PathEscape(accountHash) + "/orders"
	b, hdr, err := c.doJSON(ctx, http.MethodPost, path, nil, payload, false)
	if err != nil {
		return "", err
	}
	oid := orderIDFromLocation(hdr.Get("Location"))
	if oid == "" {
		var m map[string]any
		if decodeJSONUseNumber(b, &m) == nil {
			oid = strField(m, "orderId")
		}
	}
	return oid, nil
}

func (c *Client) PlaceOrder(ctx context.Context, accountID string, spec domain.OrderSpec) (string, string, error) {
	if err := validateSchwabWholeOrder(spec); err != nil {
		return "", "", err
	}
	oid, err := c.PlaceRawOrder(ctx, accountID, BuildOrderPayload(spec))
	if err != nil {
		return "", "", err
	}
	return oid, "ACCEPTED", nil
}

func (c *Client) ReplaceRawOrder(ctx context.Context, accountHash, orderID string, payload map[string]any) (string, error) {
	orderID = normalizeSchwabOrderID(orderID)
	path := fmt.Sprintf("/trader/v1/accounts/%s/orders/%s", url.PathEscape(accountHash), url.PathEscape(orderID))
	_, hdr, err := c.doJSON(ctx, http.MethodPut, path, nil, payload, false)
	if err != nil {
		return "", err
	}
	newID := orderIDFromLocation(hdr.Get("Location"))
	if newID == "" {
		newID = orderID
	}
	return newID, nil
}

func (c *Client) ReplaceOrder(ctx context.Context, accountID, orderID string, spec domain.OrderSpec) (string, error) {
	if err := validateSchwabWholeOrder(spec); err != nil {
		return "", err
	}
	return c.ReplaceRawOrder(ctx, accountID, orderID, BuildOrderPayload(spec))
}

func (c *Client) CancelOrder(ctx context.Context, accountHash, orderID string) error {
	orderID = normalizeSchwabOrderID(orderID)
	path := fmt.Sprintf("/trader/v1/accounts/%s/orders/%s", url.PathEscape(accountHash), url.PathEscape(orderID))
	_, _, err := c.doJSON(ctx, http.MethodDelete, path, nil, nil, false)
	return err
}

// BuildOrderPayload converts validated OrderSpec into Schwab Trader API v1 whole-share JSON format.
func BuildOrderPayload(spec domain.OrderSpec) map[string]any {
	wholeQty := int(math.Round(spec.Quantity))
	if wholeQty < 1 {
		wholeQty = 1
	}
	p := map[string]any{
		"orderStrategyType":        "SINGLE",
		"complexOrderStrategyType": "NONE",
		"orderType":                spec.OrderType,
		"session":                  spec.Session,
		"duration":                 spec.Duration,
		"orderLegCollection": []map[string]any{
			{
				"instruction": spec.Side,
				"quantity":    wholeQty,
				"instrument": map[string]any{
					"symbol":    spec.Symbol,
					"assetType": "EQUITY",
				},
			},
		},
	}
	if spec.Price != nil {
		p["price"] = domain.FmtPrice(domain.D(*spec.Price))
	}
	if spec.StopPrice != nil {
		p["stopPrice"] = domain.FmtPrice(domain.D(*spec.StopPrice))
	}
	return p
}

// NormalizeSchwabOrder converts a raw Schwab Trader API v1 order JSON object into domain.TradeOrder.
func NormalizeSchwabOrder(raw map[string]any, acctHash, acctLabel string) domain.TradeOrder {
	if acctHash == "" {
		if rawAcct := strField(raw, "accountNumber"); rawAcct != "" {
			acctHash = rawAcct
		}
	}
	if acctLabel == "" && acctHash != "" {
		acctLabel = MaskAccount(acctHash)
	}
	legs, _ := raw["orderLegCollection"].([]any)
	var firstLeg, inst map[string]any
	hasOptionLeg := false
	for i, legRaw := range legs {
		lm, _ := legRaw.(map[string]any)
		if lm == nil {
			continue
		}
		li, _ := lm["instrument"].(map[string]any)
		if i == 0 {
			firstLeg = lm
			inst = li
		}
		legAT := strings.ToUpper(strField(li, "assetType"))
		legType := strings.ToUpper(strField(lm, "orderLegType"))
		if legAT == "OPTION" || legAT == "OPTIONS" || legAT == "FUTURE_OPTION" || legType == "OPTION" || strField(li, "putCall") != "" {
			hasOptionLeg = true
		}
	}
	sym := strings.ToUpper(strField(inst, "symbol"))
	at := strings.ToUpper(strField(inst, "assetType"))
	if hasOptionLeg {
		at = "OPTION"
	} else if at == "" {
		at = "EQUITY"
	}
	side := strings.ToUpper(strField(firstLeg, "instruction"))
	qty := domain.Float64(domain.D(raw["quantity"]), 4)
	if qty == 0 && firstLeg != nil {
		qty = domain.Float64(domain.D(firstLeg["quantity"]), 4)
	}
	filled := domain.Float64(domain.D(raw["filledQuantity"]), 4)
	rem := math.Max(0, qty-filled)
	status := strings.ToUpper(strField(raw, "status"))
	if status == "" {
		status = "UNKNOWN"
	}
	ot := strings.ToUpper(strField(raw, "orderType"))
	isAct := domain.IsOrderActive(status)

	var pPtr, spPtr, avgFillPtr *float64
	if d, ok := domain.ParseDecimal(raw["price"]); ok && d.GreaterThan(domain.Zero) {
		pPtr = domain.Float64Ptr(&d, 4)
	}
	if d, ok := domain.ParseDecimal(raw["stopPrice"]); ok && d.GreaterThan(domain.Zero) {
		spPtr = domain.Float64Ptr(&d, 4)
	}

	enteredTime := normalizeSchwabOrderTime(strField(raw, "enteredTime"))
	closeTime := normalizeSchwabOrderTime(strField(raw, "closeTime"))
	filledTime, execAvgPrice := extractSchwabOrderExecution(raw)
	if execAvgPrice != nil {
		avgFillPtr = execAvgPrice
	}
	if filledTime == "" && (status == "FILLED" || filled > 0) && closeTime != "" {
		filledTime = closeTime
	}

	return domain.TradeOrder{
		OrderID:           strField(raw, "orderId"),
		BrokerOrderID:     strField(raw, "orderId"),
		Broker:            "schwab",
		AccountID:         acctHash,
		Account:           acctLabel,
		Symbol:            sym,
		AssetType:         at,
		Side:              side,
		OrderType:         ot,
		OrderMode:         "SHARES",
		Session:           strings.ToUpper(strField(raw, "session")),
		Duration:          strings.ToUpper(strField(raw, "duration")),
		Quantity:          qty,
		FilledQuantity:    filled,
		RemainingQuantity: rem,
		Price:             pPtr,
		StopPrice:         spPtr,
		AvgFillPrice:      avgFillPtr,
		Status:            status,
		StatusLabel:       domain.OrderStatusLabel(status),
		StatusDescription: strField(raw, "statusDescription"),
		Mode:              "live",
		Simulated:         false,
		Editable:          isAct && len(legs) <= 1,
		Cancelable:        isAct,
		EnteredTime:       enteredTime,
		FilledTime:        filledTime,
		CloseTime:         closeTime,
	}
}

func normalizeSchwabOrderTime(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	for _, layout := range []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02T15:04:05.999999999-0700",
		"2006-01-02T15:04:05-0700",
		"2006-01-02T15:04:05",
		"2006-01-02 15:04:05",
	} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC().Format(time.RFC3339)
		}
	}
	return s
}

func extractSchwabOrderExecution(raw map[string]any) (string, *float64) {
	activities, ok := raw["orderActivityCollection"].([]any)
	if !ok || len(activities) == 0 {
		return "", nil
	}
	var latestTime time.Time
	var latestStr string
	var qtySum, notionalSum float64

	for _, actRaw := range activities {
		act, ok := actRaw.(map[string]any)
		if !ok {
			continue
		}
		actType := strings.ToUpper(strField(act, "activityType"))
		if actType != "" && actType != "EXECUTION" {
			continue
		}
		legs, _ := act["executionLegs"].([]any)
		for _, legRaw := range legs {
			leg, ok := legRaw.(map[string]any)
			if !ok {
				continue
			}
			if tsRaw := normalizeSchwabOrderTime(strField(leg, "time")); tsRaw != "" {
				if parsed, err := time.Parse(time.RFC3339, tsRaw); err == nil {
					if latestStr == "" || parsed.After(latestTime) {
						latestTime = parsed
						latestStr = tsRaw
					}
				} else if latestStr == "" {
					latestStr = tsRaw
				}
			}
			lQty := domain.Float64(domain.D(leg["quantity"]), 4)
			lPx := domain.Float64(domain.D(leg["price"]), 4)
			if lQty > 0 && lPx > 0 {
				qtySum += lQty
				notionalSum += lQty * lPx
			}
		}
	}

	var avgPtr *float64
	if qtySum > 0 && notionalSum > 0 {
		avg := math.Round((notionalSum/qtySum)*10000) / 10000
		avgPtr = &avg
	}
	return latestStr, avgPtr
}

func MaskAccount(num string) string {
	s := strings.TrimSpace(num)
	if len(s) > 4 {
		return "…" + s[len(s)-4:]
	}
	return s
}

func AccountMatchesFilter(acctNo, hashVal, masked string, filters []string) bool {
	if len(filters) == 0 {
		return true
	}
	for _, f := range filters {
		ft := strings.TrimSpace(f)
		if ft == "" {
			continue
		}
		if strings.EqualFold(ft, hashVal) || strings.EqualFold(ft, acctNo) || strings.EqualFold(ft, masked) {
			return true
		}
		clean := strings.TrimLeft(ft, "….")
		if clean != "" && strings.HasSuffix(acctNo, clean) {
			return true
		}
	}
	return false
}

func firstPresentDecimal(m map[string]any, keys ...string) decimal.Decimal {
	if m == nil {
		return domain.Zero
	}
	for _, k := range keys {
		raw, exists := m[k]
		if !exists || raw == nil {
			continue
		}
		if d, ok := domain.ParseDecimal(raw); ok {
			return d
		}
	}
	return domain.Zero
}

func collectMsgStrings(raw any) []string {
	list, _ := raw.([]any)
	var out []string
	for _, it := range list {
		if m, ok := it.(map[string]any); ok {
			for _, k := range []string{"message", "activityMessage", "code"} {
				if s := strField(m, k); s != "" {
					out = append(out, s)
					break
				}
			}
		} else if s := strings.TrimSpace(fmt.Sprint(it)); s != "" && s != "<nil>" {
			out = append(out, s)
		}
	}
	return out
}

func decodeJSONUseNumber(b []byte, dst any) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	return dec.Decode(dst)
}

func normalizeSchwabOrderID(orderID string) string {
	s := strings.TrimSpace(orderID)
	if s == "" {
		return ""
	}
	// Defensive fallback for any cached client sending scientific notation (e.g. "1.008814696768e+12").
	if strings.ContainsAny(s, "eE") {
		if d, err := decimal.NewFromString(s); err == nil && d.IsInteger() && d.IsPositive() {
			return d.StringFixed(0)
		}
	}
	return s
}

func strField(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	switch x := v.(type) {
	case string:
		return strings.TrimSpace(x)
	case json.Number:
		return strings.TrimSpace(x.String())
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return ""
		}
		if math.Trunc(x) == x {
			return strconv.FormatFloat(x, 'f', 0, 64)
		}
		return strconv.FormatFloat(x, 'f', -1, 64)
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case uint64:
		return strconv.FormatUint(x, 10)
	}
	s := strings.TrimSpace(fmt.Sprint(v))
	if s == "<nil>" {
		return ""
	}
	return s
}

func orderIDFromLocation(loc string) string {
	loc = strings.TrimRight(strings.TrimSpace(loc), "/")
	if loc == "" {
		return ""
	}
	idx := strings.LastIndex(loc, "/")
	tail := loc
	if idx >= 0 {
		tail = loc[idx+1:]
	}
	if q := strings.Index(tail, "?"); q >= 0 {
		tail = tail[:q]
	}
	return strings.TrimSpace(tail)
}

func extractErrorText(body []byte, status int) string {
	var m map[string]any
	if json.Unmarshal(body, &m) == nil {
		var parts []string
		for _, k := range []string{"message", "error_description", "error"} {
			if s := strField(m, k); s != "" {
				parts = append(parts, s)
			}
		}
		if errs, ok := m["errors"].([]any); ok {
			for i, e := range errs {
				if i >= 3 {
					break
				}
				if em, ok := e.(map[string]any); ok {
					for _, k := range []string{"detail", "title", "message"} {
						if s := strField(em, k); s != "" {
							parts = append(parts, s)
							break
						}
					}
				}
			}
		}
		if len(parts) > 0 {
			return strings.Join(parts, "；")
		}
	}
	s := strings.TrimSpace(string(body))
	if len(s) > 240 {
		s = s[:240]
	}
	if s == "" {
		return fmt.Sprintf("HTTP %d", status)
	}
	return s
}

func parseRetryAfter(val string, fallback time.Duration) time.Duration {
	if secs, err := strconv.ParseFloat(strings.TrimSpace(val), 64); err == nil && secs > 0 {
		if secs > 30 {
			secs = 30
		}
		return time.Duration(secs * float64(time.Second))
	}
	if fallback <= 0 {
		return 500 * time.Millisecond
	}
	if fallback > 30*time.Second {
		return 30 * time.Second
	}
	return fallback
}

func sleepCtx(ctx context.Context, d time.Duration) {
	select {
	case <-ctx.Done():
	case <-time.After(d):
	}
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func max64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}
