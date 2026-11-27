package ibkr

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"folio/internal/broker"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

const (
	DefaultMCPURL        = "https://api.ibkr.com/v1/api/mcp-public"
	DefaultOAuthScope    = "mcp.read mcp.write mcp.orders.stage"
	MCPPrimaryAccountID  = "ibkr:mcp:primary"
	MCPPrimaryAccountLbl = "IBKR-MCP"
	ibkrBrokerTokenKey   = "ibkr"
)

var (
	ErrMCPAuthRequired = errors.New("ibkr mcp authorization required")
)

// MCPTokenSet persists encrypted IBKR Remote MCP OAuth 2.1 tokens in SQLite.
type MCPTokenSet struct {
	ClientID        string `json:"client_id"`
	RedirectURI     string `json:"redirect_uri,omitempty"`
	AccessToken     string `json:"access_token"`
	RefreshToken    string `json:"refresh_token"`
	TokenType       string `json:"token_type"`
	Scope           string `json:"scope"`
	AccessExpiresAt int64  `json:"access_expires_at"`
	ObtainedAt      int64  `json:"obtained_at"`
	LastRefreshedAt int64  `json:"last_refreshed_at"`
	LastPingAt      int64  `json:"last_ping_at"`
	FlowType        string `json:"flow_type,omitempty"`
	RefreshCount    int64  `json:"refresh_count"`
	NeedsReauth     bool   `json:"needs_reauth,omitempty"`
	LastError       string `json:"last_error,omitempty"`
}

func (t MCPTokenSet) AccessValid(leewaySec int64) bool {
	return t.AccessToken != "" && time.Now().Unix()+leewaySec < t.AccessExpiresAt
}

func (t MCPTokenSet) HasRefresh() bool {
	return strings.TrimSpace(t.RefreshToken) != "" && strings.TrimSpace(t.ClientID) != "" && !t.NeedsReauth
}

func (t MCPTokenSet) Status() map[string]any {
	now := time.Now().Unix()
	accLeft := t.AccessExpiresAt - now
	if accLeft < 0 {
		accLeft = 0
	}
	var lastRefISO, lastPingISO string
	if t.LastRefreshedAt > 0 {
		lastRefISO = time.Unix(t.LastRefreshedAt, 0).UTC().Format(time.RFC3339)
	}
	if t.LastPingAt > 0 {
		lastPingISO = time.Unix(t.LastPingAt, 0).UTC().Format(time.RFC3339)
	}
	return map[string]any{
		"authorized":          t.RefreshToken != "" && !t.NeedsReauth,
		"access_valid":        t.AccessValid(30),
		"access_seconds_left": accLeft,
		"has_refresh_token":   t.RefreshToken != "",
		"scope":               t.Scope,
		"flow_type":           t.FlowType,
		"refresh_count":       t.RefreshCount,
		"last_refreshed_at":   lastRefISO,
		"last_ping_at":        lastPingISO,
		"needs_reauth":        t.RefreshToken == "" || t.NeedsReauth,
		"last_error":          t.LastError,
	}
}

type pendingMCPOAuth struct {
	ClientID     string
	RedirectURI  string
	CodeVerifier string
	Scope        string
	SessionID    string
	CreatedAt    time.Time
}

// StartOAuthResult carries the generated IBKR OAuth 2.1 authorization URL.
type StartOAuthResult struct {
	AuthURL     string `json:"auth_url"`
	State       string `json:"state"`
	RedirectURI string `json:"redirect_uri"`
	Scope       string `json:"scope"`
	MCPURL      string `json:"mcp_url"`
}

// IsMCPMode returns true when the adapter uses IBKR Remote MCP (OAuth 2.1) instead of local Client Portal Gateway.
func (c *Client) IsMCPMode() bool {
	mode := strings.ToLower(strings.TrimSpace(c.cfgMgr.Current().IBKR.Mode))
	return mode == "" || mode == "mcp"
}

func (c *Client) mcpURL() string {
	u := strings.TrimRight(strings.TrimSpace(c.cfgMgr.Current().IBKR.MCPURL), "/")
	if u == "" {
		return DefaultMCPURL
	}
	return u
}

func (c *Client) oauthOrigin() string {
	u, err := url.Parse(c.mcpURL())
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "https://api.ibkr.com"
	}
	return u.Scheme + "://" + u.Host
}

func (c *Client) oauthScope() string {
	s := strings.TrimSpace(c.cfgMgr.Current().IBKR.OAuthScope)
	if s == "" {
		return DefaultOAuthScope
	}
	return s
}

func (c *Client) LoadMCPTokens(ctx context.Context) (MCPTokenSet, error) {
	if c.store == nil || c.keys == nil {
		return MCPTokenSet{}, nil
	}
	enc, ok, err := c.store.LoadBrokerToken(ctx, ibkrBrokerTokenKey)
	if err != nil || !ok {
		return MCPTokenSet{}, err
	}
	plain, err := c.keys.Decrypt(enc.EncryptedBlob)
	if err != nil {
		return MCPTokenSet{}, fmt.Errorf("decrypt ibkr mcp tokens: %w", err)
	}
	var ts MCPTokenSet
	if err := json.Unmarshal(plain, &ts); err != nil {
		return MCPTokenSet{}, err
	}
	return ts, nil
}

func (c *Client) SaveMCPTokens(ctx context.Context, ts MCPTokenSet) error {
	if c.store == nil || c.keys == nil {
		return fmt.Errorf("ibkr token store not attached")
	}
	b, err := json.Marshal(ts)
	if err != nil {
		return err
	}
	enc, err := c.keys.Encrypt(b)
	if err != nil {
		return err
	}
	return c.store.SaveBrokerToken(ctx, sqlite.EncryptedBrokerToken{
		Broker:           ibkrBrokerTokenKey,
		EncryptedBlob:    enc,
		AccessExpiresAt:  ts.AccessExpiresAt,
		RefreshExpiresAt: 0,
	})
}

func (c *Client) DeleteMCPTokens(ctx context.Context) error {
	if c.store == nil {
		return nil
	}
	return c.store.DeleteBrokerToken(ctx, ibkrBrokerTokenKey)
}

func (c *Client) MCPTokenStatus(ctx context.Context) map[string]any {
	ts, _ := c.LoadMCPTokens(ctx)
	return ts.Status()
}

// StartMCPOAuth performs OAuth 2.1 Dynamic Client Registration (DCR) and returns a PKCE S256 authorization URL.
func (c *Client) StartMCPOAuth(ctx context.Context, redirectURI string) (StartOAuthResult, error) {
	return c.StartMCPOAuthWithSession(ctx, redirectURI, "")
}

// StartMCPOAuthWithSession binds the pending PKCE OAuth state to the initiating owner session ID when provided.
func (c *Client) StartMCPOAuthWithSession(ctx context.Context, redirectURI, sessionID string) (StartOAuthResult, error) {
	redir := strings.TrimSpace(redirectURI)
	if redir == "" {
		redir = strings.TrimSpace(c.cfgMgr.Current().IBKR.OAuthRedirectURI)
	}
	if redir == "" {
		return StartOAuthResult{}, fmt.Errorf("缺少 IBKR OAuth redirect_uri")
	}
	scope := c.oauthScope()

	clientID, err := c.registerOAuthClient(ctx, redir, scope)
	if err != nil {
		return StartOAuthResult{}, err
	}

	verifier, err := randomB64URL(32)
	if err != nil {
		return StartOAuthResult{}, err
	}
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	state, err := randomB64URL(18)
	if err != nil {
		return StartOAuthResult{}, err
	}

	c.oauthMu.Lock()
	c.prunePendingLocked()
	c.pendingOAuth[state] = pendingMCPOAuth{
		ClientID:     clientID,
		RedirectURI:  redir,
		CodeVerifier: verifier,
		Scope:        scope,
		SessionID:    strings.TrimSpace(sessionID),
		CreatedAt:    time.Now(),
	}
	c.oauthMu.Unlock()

	q := url.Values{
		"response_type":         {"code"},
		"client_id":             {clientID},
		"redirect_uri":          {redir},
		"scope":                 {scope},
		"state":                 {state},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
		"resource":              {c.mcpURL()},
	}
	authURL := c.oauthOrigin() + "/oauth2/authorize?" + q.Encode()
	return StartOAuthResult{
		AuthURL:     authURL,
		State:       state,
		RedirectURI: redir,
		Scope:       scope,
		MCPURL:      c.mcpURL(),
	}, nil
}

func (c *Client) prunePendingLocked() {
	cutoff := time.Now().Add(-15 * time.Minute)
	for k, v := range c.pendingOAuth {
		if v.CreatedAt.Before(cutoff) {
			delete(c.pendingOAuth, k)
		}
	}
	if len(c.pendingOAuth) > 16 {
		for k := range c.pendingOAuth {
			delete(c.pendingOAuth, k)
			if len(c.pendingOAuth) <= 16 {
				break
			}
		}
	}
}

func (c *Client) consumePendingOAuth(state, sessionID string) (pendingMCPOAuth, bool) {
	c.oauthMu.Lock()
	defer c.oauthMu.Unlock()
	c.prunePendingLocked()
	for k, v := range c.pendingOAuth {
		if subtle.ConstantTimeCompare([]byte(k), []byte(state)) == 1 {
			if v.SessionID != "" && subtle.ConstantTimeCompare([]byte(v.SessionID), []byte(strings.TrimSpace(sessionID))) != 1 {
				return pendingMCPOAuth{}, false
			}
			delete(c.pendingOAuth, k)
			return v, true
		}
	}
	return pendingMCPOAuth{}, false
}

func (c *Client) registerOAuthClient(ctx context.Context, redirectURI, scope string) (string, error) {
	bodyObj := map[string]any{
		"client_name":                "Folio Workstation",
		"redirect_uris":              []string{redirectURI},
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
		"token_endpoint_auth_method": "none",
		"scope":                      scope,
	}
	b, _ := json.Marshal(bodyObj)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.oauthOrigin()+"/oauth2/register", bytes.NewReader(b))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := c.httpClient().Do(req)
	if err != nil {
		return "", fmt.Errorf("IBKR OAuth 动态客户端注册失败: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		return "", fmt.Errorf("IBKR OAuth DCR HTTP %d: %s", resp.StatusCode, trimBody(raw, 240))
	}
	var out struct {
		ClientID string `json:"client_id"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || strings.TrimSpace(out.ClientID) == "" {
		return "", fmt.Errorf("IBKR OAuth DCR 返回缺少 client_id")
	}
	return strings.TrimSpace(out.ClientID), nil
}

// CompleteMCPOAuth validates CSRF state, exchanges the authorization code via PKCE, persists encrypted tokens, and verifies connectivity.
func (c *Client) CompleteMCPOAuth(ctx context.Context, code, state string) (MCPTokenSet, error) {
	return c.CompleteMCPOAuthWithSession(ctx, code, state, "")
}

// CompleteMCPOAuthWithSession validates CSRF state plus initiating owner session binding when present.
func (c *Client) CompleteMCPOAuthWithSession(ctx context.Context, code, state, sessionID string) (MCPTokenSet, error) {
	code = strings.TrimSpace(code)
	state = strings.TrimSpace(state)
	if code == "" || state == "" {
		return MCPTokenSet{}, fmt.Errorf("缺少授权码或状态参数")
	}
	pending, ok := c.consumePendingOAuth(state, sessionID)
	if !ok {
		return MCPTokenSet{}, fmt.Errorf("OAuth 状态无效或已过期，请重新发起连接")
	}

	c.tokenMu.Lock()
	ts, err := c.exchangeTokenLocked(ctx, url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {pending.RedirectURI},
		"client_id":     {pending.ClientID},
		"code_verifier": {pending.CodeVerifier},
		"resource":      {c.mcpURL()},
	}, MCPTokenSet{
		ClientID:    pending.ClientID,
		RedirectURI: pending.RedirectURI,
		Scope:       pending.Scope,
	})
	c.tokenMu.Unlock()
	if err != nil {
		return MCPTokenSet{}, err
	}

	// Verify live MCP session & detect flow_type immediately
	if ft, pErr := c.fetchFlowTypeMCP(ctx); pErr == nil && ft != "" {
		c.tokenMu.Lock()
		if latest, lErr := c.LoadMCPTokens(ctx); lErr == nil && latest.RefreshToken != "" {
			latest.FlowType = ft
			latest.LastPingAt = time.Now().Unix()
			latest.LastError = ""
			_ = c.SaveMCPTokens(ctx, latest)
			ts = latest
		}
		c.tokenMu.Unlock()
	}
	return ts, nil
}

// ImportMCPToken encrypts and persists an externally authorized OAuth token set, then immediately refreshes it to verify liveness.
func (c *Client) ImportMCPToken(ctx context.Context, ts MCPTokenSet, verifyRefresh bool) (MCPTokenSet, error) {
	if strings.TrimSpace(ts.ClientID) == "" || strings.TrimSpace(ts.RefreshToken) == "" {
		return MCPTokenSet{}, fmt.Errorf("导入的 IBKR MCP Token 缺少 client_id 或 refresh_token")
	}
	now := time.Now().Unix()
	if ts.TokenType == "" {
		ts.TokenType = "Bearer"
	}
	if ts.ObtainedAt == 0 {
		ts.ObtainedAt = now
	}
	ts.NeedsReauth = false
	ts.LastError = ""

	c.tokenMu.Lock()
	if err := c.SaveMCPTokens(ctx, ts); err != nil {
		c.tokenMu.Unlock()
		return MCPTokenSet{}, err
	}
	c.tokenMu.Unlock()

	if !verifyRefresh {
		return ts, nil
	}
	refreshed, err := c.RefreshMCP(ctx, "")
	if err != nil {
		return MCPTokenSet{}, err
	}
	if ft, pErr := c.fetchFlowTypeMCP(ctx); pErr == nil && ft != "" {
		c.tokenMu.Lock()
		if latest, lErr := c.LoadMCPTokens(ctx); lErr == nil && latest.RefreshToken != "" {
			latest.FlowType = ft
			latest.LastPingAt = time.Now().Unix()
			_ = c.SaveMCPTokens(ctx, latest)
			refreshed = latest
		}
		c.tokenMu.Unlock()
	}
	return refreshed, nil
}

// DisconnectMCP revokes stored OAuth tokens upstream (best-effort) and deletes local encrypted storage.
func (c *Client) DisconnectMCP(ctx context.Context) error {
	c.tokenMu.Lock()
	defer c.tokenMu.Unlock()

	cur, _ := c.LoadMCPTokens(ctx)
	if cur.RefreshToken != "" && cur.ClientID != "" {
		form := url.Values{
			"token":           {cur.RefreshToken},
			"token_type_hint": {"refresh_token"},
			"client_id":       {cur.ClientID},
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.oauthOrigin()+"/oauth2/api/v1/token/revoke", strings.NewReader(form.Encode()))
		if err == nil {
			req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
			if resp, rErr := c.httpClient().Do(req); rErr == nil {
				_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
				resp.Body.Close()
			}
		}
	}
	return c.DeleteMCPTokens(ctx)
}

func (c *Client) exchangeTokenLocked(ctx context.Context, form url.Values, base MCPTokenSet) (MCPTokenSet, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.oauthOrigin()+"/oauth2/api/v1/token", strings.NewReader(form.Encode()))
	if err != nil {
		return MCPTokenSet{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")

	resp, err := c.httpClient().Do(req)
	if err != nil {
		return MCPTokenSet{}, fmt.Errorf("IBKR OAuth Token 请求失败: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 256<<10))

	if resp.StatusCode != http.StatusOK {
		msg := trimBody(raw, 240)
		low := strings.ToLower(msg)
		if resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusUnauthorized {
			if strings.Contains(low, "invalid_grant") || strings.Contains(low, "unauthorized_client") || strings.Contains(low, "invalid_token") {
				if base.RefreshToken != "" {
					base.NeedsReauth = true
					base.LastError = fmt.Sprintf("HTTP %d: %s", resp.StatusCode, msg)
					saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
					_ = c.SaveMCPTokens(saveCtx, base)
					cancel()
				}
				return MCPTokenSet{}, fmt.Errorf("%w: IBKR 授权已失效 (%s)", ErrMCPAuthRequired, msg)
			}
		}
		return MCPTokenSet{}, fmt.Errorf("IBKR OAuth Token HTTP %d: %s", resp.StatusCode, msg)
	}

	var parsed struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		TokenType    string `json:"token_type"`
		Scope        string `json:"scope"`
		ExpiresIn    int64  `json:"expires_in"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || parsed.AccessToken == "" {
		return MCPTokenSet{}, fmt.Errorf("IBKR OAuth Token 响应解析失败")
	}
	now := time.Now().Unix()
	expIn := parsed.ExpiresIn
	if expIn <= 0 {
		expIn = 299
	}

	next := base
	next.AccessToken = parsed.AccessToken
	if parsed.RefreshToken != "" {
		next.RefreshToken = parsed.RefreshToken
	}
	if parsed.TokenType != "" {
		next.TokenType = parsed.TokenType
	} else if next.TokenType == "" {
		next.TokenType = "Bearer"
	}
	if parsed.Scope != "" {
		next.Scope = parsed.Scope
	}
	if next.ObtainedAt == 0 {
		next.ObtainedAt = now
	}
	next.AccessExpiresAt = now + expIn
	next.LastRefreshedAt = now
	next.RefreshCount++
	next.NeedsReauth = false
	next.LastError = ""

	var saveErr error
	for i := 0; i < 3; i++ {
		saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		saveErr = c.SaveMCPTokens(saveCtx, next)
		cancel()
		if saveErr == nil {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	if saveErr != nil {
		return MCPTokenSet{}, fmt.Errorf("保存加密 IBKR Token 失败: %w", saveErr)
	}
	return next, nil
}

// RefreshMCP rotates the single-use IBKR refresh token safely under mutex protection.
func (c *Client) RefreshMCP(ctx context.Context, expectedOldAccess string) (MCPTokenSet, error) {
	c.tokenMu.Lock()
	defer c.tokenMu.Unlock()

	cur, err := c.LoadMCPTokens(ctx)
	if err != nil {
		return MCPTokenSet{}, err
	}
	if expectedOldAccess != "" && cur.AccessToken != "" && cur.AccessToken != expectedOldAccess && cur.AccessValid(45) {
		return cur, nil
	}
	if !cur.HasRefresh() {
		return MCPTokenSet{}, fmt.Errorf("%w: 尚未授权或授权已过期，请在设置页点击连接 IBKR", ErrMCPAuthRequired)
	}
	return c.exchangeTokenLocked(ctx, url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {cur.RefreshToken},
		"client_id":     {cur.ClientID},
		"resource":      {c.mcpURL()},
	}, cur)
}

func (c *Client) EnsureMCPAccess(ctx context.Context) (string, error) {
	cur, err := c.LoadMCPTokens(ctx)
	if err != nil {
		return "", err
	}
	if cur.AccessValid(60) && !cur.NeedsReauth {
		return cur.AccessToken, nil
	}
	next, err := c.RefreshMCP(ctx, cur.AccessToken)
	if err != nil {
		return "", err
	}
	return next.AccessToken, nil
}

// KeepaliveMCP proactively rotates the 299s access token + single-use refresh token and periodically
// sends a lightweight read-only MCP ping so IBKR never drops the session due to inactivity.
func (c *Client) KeepaliveMCP(ctx context.Context, forcePing bool) (map[string]any, error) {
	cur, err := c.LoadMCPTokens(ctx)
	if err != nil {
		return nil, err
	}
	if cur.RefreshToken == "" || cur.NeedsReauth {
		return cur.Status(), nil
	}

	now := time.Now().Unix()
	// Proactively refresh if < 150s remaining (access_token TTL is 299s; worker runs every ~180s)
	if forcePing || !cur.AccessValid(150) {
		next, rErr := c.RefreshMCP(ctx, cur.AccessToken)
		if rErr != nil {
			c.recordKeepaliveFailure(ctx, rErr)
			return nil, rErr
		}
		cur = next
	}

	// Lightweight MCP activity ping every 15 minutes (or when forced) to keep the 7-day activity window alive
	if forcePing || now-cur.LastPingAt >= 900 {
		ft, pErr := c.fetchFlowTypeMCP(ctx)
		if pErr != nil {
			c.recordKeepaliveFailure(ctx, pErr)
			return nil, pErr
		}
		c.tokenMu.Lock()
		if latest, lErr := c.LoadMCPTokens(ctx); lErr == nil && latest.RefreshToken != "" {
			if ft != "" {
				latest.FlowType = ft
			}
			latest.LastPingAt = time.Now().Unix()
			latest.LastError = ""
			_ = c.SaveMCPTokens(ctx, latest)
			cur = latest
		}
		c.tokenMu.Unlock()
	}

	return cur.Status(), nil
}

func (c *Client) recordKeepaliveFailure(ctx context.Context, err error) {
	if err == nil || c.store == nil {
		return
	}
	c.eventMu.Lock()
	shouldEmit := time.Since(c.lastWarnAt) >= 30*time.Minute
	if shouldEmit {
		c.lastWarnAt = time.Now()
	}
	c.eventMu.Unlock()
	if shouldEmit {
		c.store.AddSystemEvent(ctx, "warn", "auth", "IBKR MCP 自动保活续期失败: "+err.Error(), map[string]any{"broker": "ibkr"})
	}
}

// callMCPTool invokes one IBKR Remote MCP tool with automatic 401 refresh-and-retry.
func (c *Client) callMCPTool(ctx context.Context, name string, args map[string]any) (json.RawMessage, error) {
	if !c.Enabled() {
		return nil, fmt.Errorf("IBKR 适配器未启用")
	}
	if args == nil {
		args = map[string]any{}
	}

	for attempt := 0; attempt < 2; attempt++ {
		token, err := c.EnsureMCPAccess(ctx)
		if err != nil {
			return nil, err
		}
		status, raw, err := c.doMCPRequest(ctx, token, map[string]any{
			"jsonrpc": "2.0",
			"id":      time.Now().UnixNano(),
			"method":  "tools/call",
			"params": map[string]any{
				"name":      name,
				"arguments": args,
			},
		})
		if err != nil {
			return nil, err
		}
		if status == http.StatusUnauthorized && attempt == 0 {
			if _, rErr := c.RefreshMCP(ctx, token); rErr != nil {
				return nil, rErr
			}
			continue
		}
		if status >= 400 {
			return nil, fmt.Errorf("IBKR MCP %s HTTP %d: %s", name, status, trimBody(raw, 240))
		}
		return extractMCPToolResult(raw, name)
	}
	return nil, fmt.Errorf("IBKR MCP %s 鉴权重试失败", name)
}

func (c *Client) doMCPRequest(ctx context.Context, accessToken string, rpcBody map[string]any) (int, []byte, error) {
	b, err := json.Marshal(rpcBody)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.mcpURL(), bytes.NewReader(b))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")

	resp, err := c.httpClient().Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("IBKR MCP 请求失败: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	return resp.StatusCode, raw, nil
}

func extractMCPToolResult(raw []byte, toolName string) (json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, fmt.Errorf("IBKR MCP %s 返回空响应", toolName)
	}
	// Handle SSE framing ("data: {...}") if returned by Streamable HTTP
	if !bytes.HasPrefix(trimmed, []byte("{")) {
		var lastData []byte
		for _, line := range bytes.Split(trimmed, []byte("\n")) {
			line = bytes.TrimSpace(line)
			if bytes.HasPrefix(line, []byte("data:")) {
				part := bytes.TrimSpace(bytes.TrimPrefix(line, []byte("data:")))
				if len(part) > 0 {
					lastData = part
				}
			}
		}
		if len(lastData) > 0 {
			trimmed = lastData
		}
	}

	var env struct {
		Error *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
		Result struct {
			IsError           bool            `json:"isError"`
			StructuredContent json.RawMessage `json:"structuredContent"`
			Content           []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(trimmed, &env); err != nil {
		return nil, fmt.Errorf("IBKR MCP %s 响应解析失败: %w", toolName, err)
	}
	if env.Error != nil {
		st := http.StatusBadGateway
		if env.Error.Code <= -32400 && env.Error.Code >= -32699 {
			st = http.StatusBadRequest
		}
		return nil, &APIError{Status: st, Message: fmt.Sprintf("IBKR MCP %s 错误(%d): %s", toolName, env.Error.Code, env.Error.Message)}
	}
	if env.Result.IsError {
		msg := "工具返回错误"
		if len(env.Result.Content) > 0 && env.Result.Content[0].Text != "" {
			msg = strings.TrimSpace(env.Result.Content[0].Text)
			var inner struct {
				Message string `json:"message"`
			}
			if json.Unmarshal([]byte(msg), &inner) == nil && strings.TrimSpace(inner.Message) != "" {
				msg = strings.TrimSpace(inner.Message)
			}
		}
		return nil, &APIError{Status: http.StatusBadRequest, Message: fmt.Sprintf("IBKR MCP %s: %s", toolName, msg)}
	}
	if len(env.Result.StructuredContent) > 0 && string(env.Result.StructuredContent) != "null" {
		return env.Result.StructuredContent, nil
	}
	if len(env.Result.Content) > 0 && strings.TrimSpace(env.Result.Content[0].Text) != "" {
		return json.RawMessage(strings.TrimSpace(env.Result.Content[0].Text)), nil
	}
	return json.RawMessage("{}"), nil
}

func (c *Client) fetchFlowTypeMCP(ctx context.Context) (string, error) {
	raw, err := c.callMCPTool(ctx, "get_flow_type", nil)
	if err != nil {
		return "", err
	}
	var out struct {
		FlowType string `json:"flow_type"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return "", err
	}
	return strings.TrimSpace(out.FlowType), nil
}

func (c *Client) fetchPortfolioMCP(ctx context.Context) (broker.PortfolioResult, error) {
	var res broker.PortfolioResult

	curFilter := map[string]bool{}
	for _, cur := range c.cfgMgr.Current().IBKR.Currencies {
		u := strings.ToUpper(strings.TrimSpace(cur))
		if u != "" {
			curFilter[u] = true
		}
	}
	usdOnly := len(curFilter) == 1 && curFilter["USD"]

	sumRaw, err := c.callMCPTool(ctx, "get_account_summary", nil)
	if err != nil {
		return res, err
	}
	var sum struct {
		Currency           string  `json:"currency"`
		NetLiquidation     float64 `json:"net_liquidation"`
		EquityWithLoan     float64 `json:"equity_with_loan_value"`
		BuyingPower        float64 `json:"buying_power"`
		GrossPositionValue float64 `json:"gross_position_value"`
		TotalCashValue     float64 `json:"total_cash_value"`
		AvailableFunds     float64 `json:"available_funds"`
		InitialMargin      float64 `json:"initial_margin"`
		MaintenanceMargin  float64 `json:"maintenance_margin"`
		ExcessLiquidity    float64 `json:"excess_liquidity"`
	}
	if err := json.Unmarshal(sumRaw, &sum); err != nil {
		return res, fmt.Errorf("解析 IBKR MCP 账户摘要失败: %w", err)
	}

	cashAmt := decimal.NewFromFloat(sum.TotalCashValue)
	nlvAmt := decimal.NewFromFloat(sum.NetLiquidation)
	bpAmt := decimal.NewFromFloat(sum.BuyingPower)
	baseCur := defaultCur(sum.Currency)

	if balRaw, bErr := c.callMCPTool(ctx, "get_account_balances", nil); bErr == nil {
		var bal struct {
			Balances []struct {
				Currency            string  `json:"currency"`
				CashBalance         float64 `json:"cash_balance"`
				SettledCash         float64 `json:"settled_cash"`
				NetLiquidationValue float64 `json:"net_liquidation_value"`
			} `json:"balances"`
		}
		if json.Unmarshal(balRaw, &bal) == nil {
			targetCur := "BASE"
			if usdOnly {
				targetCur = "USD"
			}
			for _, row := range bal.Balances {
				if strings.EqualFold(row.Currency, targetCur) {
					cashAmt = decimal.NewFromFloat(row.CashBalance)
					if row.NetLiquidationValue != 0 {
						nlvAmt = decimal.NewFromFloat(row.NetLiquidationValue)
					}
					break
				}
			}
		}
	}

	res.Accounts = []domain.Account{{
		ID:                  MCPPrimaryAccountID,
		Broker:              "ibkr",
		AccountNumberMasked: MCPPrimaryAccountLbl,
		DisplayName:         "IBKR MCP",
		Currency:            baseCur,
		IsActive:            true,
	}}
	res.Cash = []domain.CashBalance{{
		AccountID:        MCPPrimaryAccountID,
		Broker:           "ibkr",
		AccountLabel:     MCPPrimaryAccountLbl,
		Currency:         baseCur,
		Amount:           domain.Q2(cashAmt),
		BuyingPower:      domain.Q2(bpAmt),
		LiquidationValue: domain.Q2(nlvAmt),
		Source:           "ibkr-mcp",
	}}

	marginDebt := domain.Zero
	if cashAmt.IsNegative() {
		marginDebt = cashAmt.Abs()
	}
	acctType := "CASH"
	if sum.MaintenanceMargin > 0 || cashAmt.IsNegative() {
		acctType = "MARGIN"
	}
	res.Margins = []domain.MarginSnapshot{{
		AccountID:      MCPPrimaryAccountID,
		AccountLabel:   MCPPrimaryAccountLbl,
		Broker:         "ibkr",
		AccountType:    acctType,
		Equity:         domain.Float64(nlvAmt, 2),
		CashBalance:    domain.Float64(cashAmt, 2),
		BuyingPower:    domain.Float64(bpAmt, 2),
		StockBP:        domain.Float64(bpAmt, 2),
		MarginBalance:  domain.Float64(marginDebt, 2),
		MaintenanceReq: math.Round(sum.MaintenanceMargin*100) / 100,
		UpdatedAt:      time.Now().UTC().Format(time.RFC3339),
	}}

	posRaw, err := c.callMCPTool(ctx, "get_account_positions", nil)
	if err != nil {
		return res, err
	}
	var posResp struct {
		Positions []struct {
			ContractID          int64   `json:"contract_id"`
			ContractDescription string  `json:"contract_description"`
			Symbol              string  `json:"symbol"`
			Position            float64 `json:"position"`
			MarketPrice         float64 `json:"market_price"`
			MarketValue         float64 `json:"market_value"`
			Currency            string  `json:"currency"`
			AveragePrice        float64 `json:"average_price"`
			AssetClass          string  `json:"asset_class"`
		} `json:"positions"`
	}
	if err := json.Unmarshal(posRaw, &posResp); err != nil {
		return res, fmt.Errorf("解析 IBKR MCP 持仓失败: %w", err)
	}

	var skippedNonCur []string
	for _, p := range posResp.Positions {
		ac := strings.ToUpper(strings.TrimSpace(p.AssetClass))
		if ac != "" && ac != "STK" && ac != "ETF" && ac != "EQUITY" {
			continue
		}
		sym := strings.ToUpper(strings.TrimSpace(p.Symbol))
		if sym == "" {
			sym = strings.ToUpper(strings.TrimSpace(p.ContractDescription))
		}
		if sym == "" {
			continue
		}
		cur := defaultCur(p.Currency)
		if len(curFilter) > 0 && !curFilter[cur] {
			skippedNonCur = append(skippedNonCur, fmt.Sprintf("%s/%s", sym, cur))
			continue
		}
		qty := domain.Q4(decimal.NewFromFloat(p.Position))
		if qty.LessThanOrEqual(domain.Zero) {
			continue
		}
		avg := domain.Q4(decimal.NewFromFloat(p.AveragePrice))
		if avg.LessThanOrEqual(domain.Zero) && p.MarketPrice > 0 {
			avg = domain.Q4(decimal.NewFromFloat(p.MarketPrice))
		}
		if p.ContractID > 0 {
			c.conidMu.Lock()
			c.conids[sym] = p.ContractID
			c.conidMu.Unlock()
		}
		assetType := "EQUITY"
		if ac == "ETF" || strings.Contains(strings.ToUpper(p.ContractDescription), "ETF") {
			assetType = "ETF"
		}
		res.Positions = append(res.Positions, domain.AccountPosition{
			AccountID:    MCPPrimaryAccountID,
			Broker:       "ibkr",
			AccountLabel: MCPPrimaryAccountLbl,
			Symbol:       sym,
			AssetType:    assetType,
			Description:  p.ContractDescription,
			Quantity:     qty,
			AvgCost:      avg,
			Currency:     cur,
			Source:       "ibkr-mcp",
		})
	}
	if len(skippedNonCur) > 0 {
		res.Warnings = append(res.Warnings, fmt.Sprintf("IBKR MCP 已过滤 %d 只非目标币种持仓（%s）以保持美股净值口径一致", len(skippedNonCur), strings.Join(skippedNonCur, ", ")))
	}

	// Touch LastPingAt since we just performed live MCP calls
	c.tokenMu.Lock()
	if latest, lErr := c.LoadMCPTokens(ctx); lErr == nil && latest.RefreshToken != "" {
		latest.LastPingAt = time.Now().Unix()
		latest.LastError = ""
		saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		_ = c.SaveMCPTokens(saveCtx, latest)
		cancel()
	}
	c.tokenMu.Unlock()

	return res, nil
}

func (c *Client) fetchTransactionsMCP(ctx context.Context, accountID string) ([]domain.BrokerTransaction, error) {
	raw, err := c.callMCPTool(ctx, "get_account_trades", nil)
	if err != nil {
		return nil, err
	}
	var resp struct {
		Trades []map[string]any `json:"trades"`
	}
	if err := decodeJSONUseNumber(raw, &resp); err != nil {
		return nil, err
	}
	acctID := accountID
	if acctID == "" {
		acctID = MCPPrimaryAccountID
	}
	out := make([]domain.BrokerTransaction, 0, len(resp.Trades))
	for _, r := range resp.Trades {
		execID := strOr(r, "execution_id")
		if execID == "" {
			execID = strOr(r, "trade_id")
		}
		if execID == "" {
			continue
		}
		side := strings.ToUpper(strOr(r, "side"))
		if side == "B" || side == "BOT" {
			side = "BUY"
		} else if side == "S" || side == "SLD" {
			side = "SELL"
		}
		qty := domain.Float64(domain.D(r["size"]), 4)
		if qty == 0 {
			qty = domain.Float64(domain.D(r["quantity"]), 4)
		}
		px := domain.Float64(domain.D(r["price"]), 4)
		net := domain.Float64(domain.D(r["net_amount"]), 2)
		if net == 0 && qty > 0 && px > 0 {
			net = qty * px
			if side == "BUY" {
				net = -net
			}
		}
		fees := math.Abs(domain.Float64(domain.D(r["commission"]), 2))
		txTime := strOr(r, "trade_time")
		if txTime == "" {
			txTime = time.Now().UTC().Format(time.RFC3339)
		}
		td := txTime
		if len(td) >= 10 {
			td = td[:10]
		}
		out = append(out, domain.BrokerTransaction{
			TxID:         "ibkr-mcp:" + execID,
			Broker:       "ibkr",
			AccountID:    acctID,
			AccountLabel: MCPPrimaryAccountLbl,
			TxType:       "TRADE",
			SubType:      "IBKR_MCP_EXEC",
			Symbol:       strings.ToUpper(strOr(r, "symbol")),
			AssetType:    "EQUITY",
			Side:         side,
			Quantity:     qty,
			Price:        px,
			NetAmount:    math.Round(net*100) / 100,
			Fees:         math.Round(fees*100) / 100,
			Currency:     defaultCur(strOr(r, "currency")),
			OrderID:      strOr(r, "order_id"),
			TradeDate:    td,
			TxTime:       txTime,
			Description:  strOr(r, "company_name"),
		})
	}
	return out, nil
}

func (c *Client) listOrdersMCP(ctx context.Context, statusFilter string) ([]domain.TradeOrder, error) {
	isAutonomous := false
	if ts, err := c.LoadMCPTokens(ctx); err == nil && strings.EqualFold(ts.FlowType, "AUTONOMOUS") {
		isAutonomous = true
	}

	raw, err := c.callMCPTool(ctx, "get_account_orders", map[string]any{"show_completed": true})
	if err != nil {
		return nil, err
	}
	var resp struct {
		Orders []map[string]any `json:"orders"`
	}
	if err := decodeJSONUseNumber(raw, &resp); err != nil {
		return nil, err
	}
	wantStatus := strings.ToUpper(strings.TrimSpace(statusFilter))
	seen := map[string]bool{}
	out := make([]domain.TradeOrder, 0, len(resp.Orders))
	for _, r := range resp.Orders {
		oid := strOr(r, "order_id")
		if oid == "" {
			oid = strOr(r, "orderId")
		}
		if oid != "" {
			seen[oid] = true
		}
		st := mapIBKRStatus(strOr(r, "status"))
		if st == "" {
			st = mapIBKRStatus(strOr(r, "order_status"))
		}
		if wantStatus != "" && !strings.EqualFold(st, wantStatus) {
			continue
		}
		qty := domain.Float64(domain.D(r["size"]), 4)
		if qty == 0 {
			qty = domain.Float64(domain.D(r["totalSize"]), 4)
		}
		filled := domain.Float64(domain.D(r["filled_quantity"]), 4)
		if filled == 0 {
			filled = domain.Float64(domain.D(r["filledQuantity"]), 4)
		}
		rem := math.Max(0, qty-filled)
		var pPtr, spPtr *float64
		if p := domain.D(r["limit_price"]); p.GreaterThan(domain.Zero) {
			pPtr = domain.Float64Ptr(&p, 4)
		} else if p := domain.D(r["price"]); p.GreaterThan(domain.Zero) {
			pPtr = domain.Float64Ptr(&p, 4)
		}
		if sp := domain.D(r["stop_price"]); sp.GreaterThan(domain.Zero) {
			spPtr = domain.Float64Ptr(&sp, 4)
		}
		isAct := domain.IsOrderActive(st)
		sym := strings.ToUpper(strOr(r, "symbol"))
		if sym == "" {
			sym = strings.ToUpper(strOr(r, "ticker"))
		}
		out = append(out, domain.TradeOrder{
			OrderID:           oid,
			BrokerOrderID:     oid,
			Broker:            "ibkr",
			AccountID:         MCPPrimaryAccountID,
			Account:           MCPPrimaryAccountLbl,
			Symbol:            sym,
			AssetType:         "EQUITY",
			Side:              strings.ToUpper(strOr(r, "side")),
			OrderType:         mapIBKROrderTypeReverse(strOr(r, "order_type")),
			OrderMode:         "SHARES",
			Session:           "NORMAL",
			Duration:          mapIBKRTIFReverse(firstNonEmptyStr(strOr(r, "tif"), strOr(r, "time_in_force"))),
			Quantity:          qty,
			FilledQuantity:    filled,
			RemainingQuantity: rem,
			Price:             pPtr,
			StopPrice:         spPtr,
			Status:            st,
			StatusLabel:       domain.OrderStatusLabel(st),
			Mode:              "live",
			Editable:          isAct && isAutonomous,
			Cancelable:        isAct,
			EnteredTime:       strOr(r, "created_at"),
		})
	}

	// Also merge staged AI Order Instructions (used in REVIEW_AND_APPROVE mode)
	if instRaw, iErr := c.callMCPTool(ctx, "get_order_instructions", nil); iErr == nil {
		for _, inst := range parseOrderInstructionsMCP(instRaw) {
			if wantStatus != "" && !strings.EqualFold(inst.Status, wantStatus) {
				continue
			}
			if inst.OrderID != "" && seen[inst.OrderID] {
				continue
			}
			if inst.OrderID != "" {
				seen[inst.OrderID] = true
			}
			out = append(out, inst)
		}
	}
	return out, nil
}

func parseOrderInstructionsMCP(raw json.RawMessage) []domain.TradeOrder {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil
	}
	var rows []map[string]any
	if trimmed[0] == '[' {
		_ = decodeJSONUseNumber(trimmed, &rows)
	} else {
		var env map[string]any
		if decodeJSONUseNumber(trimmed, &env) == nil {
			for _, key := range []string{"order_instructions", "instructions", "results", "items", "data"} {
				if arr, ok := env[key].([]any); ok {
					for _, it := range arr {
						if m, ok := it.(map[string]any); ok {
							rows = append(rows, m)
						}
					}
					if len(rows) > 0 {
						break
					}
				}
			}
		}
	}

	out := make([]domain.TradeOrder, 0, len(rows))
	for _, r := range rows {
		id := strOr(r, "id")
		if id == "" {
			id = strOr(r, "instruction_id")
		}
		if id == "" {
			continue
		}
		sym := strings.ToUpper(strOr(r, "symbol"))
		if sym == "" {
			sym = strings.ToUpper(strOr(r, "ticker"))
		}
		if sym == "" {
			if ct, ok := r["contract"].(map[string]any); ok {
				sym = strings.ToUpper(strOr(ct, "symbol"))
			}
		}
		side := strings.ToUpper(strOr(r, "side"))
		ot := mapIBKROrderTypeReverse(strOr(r, "order_type"))
		tif := mapIBKRTIFReverse(firstNonEmptyStr(strOr(r, "time_in_force"), strOr(r, "tif")))
		qty := domain.Float64(domain.D(r["quantity"]), 4)
		if qty == 0 {
			qty = domain.Float64(domain.D(r["size"]), 4)
		}
		var pPtr *float64
		if p := domain.D(r["limit_price"]); p.GreaterThan(domain.Zero) {
			pPtr = domain.Float64Ptr(&p, 4)
		} else if p := domain.D(r["price"]); p.GreaterThan(domain.Zero) {
			pPtr = domain.Float64Ptr(&p, 4)
		}
		entered := firstNonEmptyStr(strOr(r, "created_at"), strOr(r, "createdAt"), strOr(r, "timestamp"), time.Now().UTC().Format(time.RFC3339))
		desc := "IBKR AI 委托草稿（需在 IBKR 客户端确认后生效）"
		if deepURL := strOr(r, "url"); deepURL != "" {
			desc = desc + " " + deepURL
		}
		out = append(out, domain.TradeOrder{
			OrderID:           id,
			BrokerOrderID:     id,
			Broker:            "ibkr",
			AccountID:         MCPPrimaryAccountID,
			Account:           MCPPrimaryAccountLbl,
			Symbol:            sym,
			AssetType:         "EQUITY",
			Side:              side,
			OrderType:         ot,
			OrderMode:         "SHARES",
			Session:           "NORMAL",
			Duration:          tif,
			Quantity:          qty,
			RemainingQuantity: qty,
			Price:             pPtr,
			Status:            "AWAITING_MANUAL_REVIEW",
			StatusLabel:       domain.OrderStatusLabel("AWAITING_MANUAL_REVIEW"),
			StatusDescription: desc,
			Mode:              "live",
			Editable:          false,
			Cancelable:        true,
			EnteredTime:       entered,
		})
	}
	return out
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

type mcpContractEntry struct {
	UnderlyingContractID any    `json:"underlying_contract_id"`
	ContractID           any    `json:"contract_id"`
	Symbol               string `json:"symbol"`
	Exchange             string `json:"exchange"`
	CountryCode          string `json:"country_code"`
	AssetClass           string `json:"asset_class"`
	Sections             []struct {
		SecurityType string `json:"security_type"`
	} `json:"sections"`
}

func (e mcpContractEntry) hasSTK() bool {
	if strings.EqualFold(e.AssetClass, "STK") || strings.EqualFold(e.AssetClass, "ETF") {
		return true
	}
	for _, sec := range e.Sections {
		if strings.EqualFold(sec.SecurityType, "STK") || strings.EqualFold(sec.SecurityType, "ETF") {
			return true
		}
	}
	return len(e.Sections) == 0 && e.AssetClass == ""
}

func (e mcpContractEntry) numericID() int64 {
	for _, cand := range []any{e.UnderlyingContractID, e.ContractID} {
		rawID := strings.TrimSpace(fmt.Sprint(cand))
		if rawID == "" || rawID == "<nil>" || rawID == "0" {
			continue
		}
		if idNum, err := strconv.ParseInt(rawID, 10, 64); err == nil && idNum > 0 {
			return idNum
		}
	}
	return 0
}

func (c *Client) resolveContractIDMCP(ctx context.Context, symbol string) (string, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	c.conidMu.RLock()
	if id, ok := c.conids[sym]; ok && id > 0 {
		c.conidMu.RUnlock()
		return strconv.FormatInt(id, 10), nil
	}
	c.conidMu.RUnlock()

	raw, err := c.callMCPTool(ctx, "search_contracts", map[string]any{"query": sym})
	if err != nil {
		return "", err
	}
	var resp struct {
		Results   []mcpContractEntry `json:"results"`
		Contracts []mcpContractEntry `json:"contracts"`
	}
	if err := decodeJSONUseNumber(raw, &resp); err != nil {
		return "", &APIError{Status: http.StatusBadRequest, Message: fmt.Sprintf("解析 IBKR MCP 合约搜索结果失败 (%s): %v", sym, err)}
	}
	entries := resp.Results
	if len(entries) == 0 {
		entries = resp.Contracts
	}
	if len(entries) == 0 {
		return "", &APIError{Status: http.StatusBadRequest, Message: fmt.Sprintf("未在 IBKR MCP 合约库找到标的 %s", sym)}
	}

	bestScore := -1
	var bestID int64
	for _, ct := range entries {
		id := ct.numericID()
		if id <= 0 {
			continue
		}
		score := 0
		if strings.EqualFold(strings.TrimSpace(ct.Symbol), sym) {
			score += 100
		}
		if ct.hasSTK() {
			score += 50
		}
		if strings.EqualFold(strings.TrimSpace(ct.CountryCode), "US") {
			score += 30
		}
		switch strings.ToUpper(strings.TrimSpace(ct.Exchange)) {
		case "NASDAQ", "NYSE", "ARCA", "AMEX", "BATS", "IEX":
			score += 10
		}
		if score > bestScore {
			bestScore = score
			bestID = id
		}
	}
	if bestID <= 0 {
		return "", &APIError{Status: http.StatusBadRequest, Message: fmt.Sprintf("IBKR MCP 返回无效合约 ID for %s", sym)}
	}
	c.conidMu.Lock()
	c.conids[sym] = bestID
	c.conidMu.Unlock()
	return strconv.FormatInt(bestID, 10), nil
}

func (c *Client) previewOrderMCP(ctx context.Context, spec domain.OrderSpec) (broker.BrokerPreview, error) {
	if spec.OrderMode == "DOLLARS" || math.Abs(spec.Quantity-math.Round(spec.Quantity)) > 1e-6 {
		return broker.BrokerPreview{
			Rejects: []string{"IBKR 远程 MCP 模式不支持碎股或按金额下单（官方规则仅允许整股）；如需自动碎股下单请切换至本地 Client Portal Gateway"},
		}, nil
	}
	ft, err := c.fetchFlowTypeMCP(ctx)
	if err != nil {
		return broker.BrokerPreview{}, err
	}
	if !strings.EqualFold(ft, "AUTONOMOUS") {
		if spec.OrderType != "MARKET" && spec.OrderType != "LIMIT" {
			return broker.BrokerPreview{
				Rejects: []string{"IBKR MCP 审核模式（REVIEW_AND_APPROVE）仅支持市价单（MARKET）与限价单（LIMIT），暂不支持止损类委托"},
			}, nil
		}
		if _, err := c.resolveContractIDMCP(ctx, spec.Symbol); err != nil {
			return broker.BrokerPreview{}, err
		}
		return broker.BrokerPreview{
			Warnings: []string{"当前 IBKR MCP 处于 REVIEW_AND_APPROVE 审核模式：提交后将在 IBKR 客户端生成 AI Instruction 草稿指令，需手动确认后才会成交"},
		}, nil
	}
	if spec.Duration == "GOOD_TILL_CANCEL" {
		return broker.BrokerPreview{
			Rejects: []string{"IBKR MCP 自动下单模式仅支持当日有效（DAY），暂不支持撤前有效（GTC）"},
		}, nil
	}
	conID, err := c.resolveContractIDMCP(ctx, spec.Symbol)
	if err != nil {
		return broker.BrokerPreview{}, err
	}
	args := map[string]any{
		"contract_id_ex":    conID,
		"side":              strings.ToUpper(spec.Side),
		"order_type":        strings.ToUpper(spec.OrderType),
		"tif":               "DAY",
		"size":              math.Round(spec.Quantity),
		"outside_rth":       spec.Session != "NORMAL",
		"is_position_close": spec.Side == "SELL",
	}
	if spec.Price != nil && (spec.OrderType == "LIMIT" || spec.OrderType == "STOP_LIMIT") {
		args["limit_price"] = *spec.Price
	}
	if spec.StopPrice != nil && (spec.OrderType == "STOP" || spec.OrderType == "STOP_LIMIT") {
		args["stop_price"] = *spec.StopPrice
	}
	raw, err := c.callMCPTool(ctx, "preview_order", args)
	if err != nil {
		return broker.BrokerPreview{}, err
	}
	var out struct {
		Commission any `json:"commission"`
		Warnings   []struct {
			Text string `json:"text"`
		} `json:"warnings"`
		Errors []struct {
			Text string `json:"text"`
		} `json:"errors"`
	}
	_ = json.Unmarshal(raw, &out)
	var prev broker.BrokerPreview
	if comm, ok := domain.ParseDecimal(out.Commission); ok {
		prev.EstimatedCommission = domain.Float64(comm.Abs(), 2)
	}
	for _, w := range out.Warnings {
		if w.Text != "" {
			prev.Warnings = append(prev.Warnings, w.Text)
		}
	}
	for _, e := range out.Errors {
		if e.Text != "" {
			prev.Rejects = append(prev.Rejects, e.Text)
		}
	}
	return prev, nil
}

func (c *Client) placeOrderMCP(ctx context.Context, spec domain.OrderSpec) (string, string, error) {
	if spec.OrderMode == "DOLLARS" || math.Abs(spec.Quantity-math.Round(spec.Quantity)) > 1e-6 {
		return "", "", &APIError{Status: http.StatusBadRequest, Message: "IBKR 远程 MCP 模式不支持碎股或按金额下单（官方规则仅允许整股）"}
	}
	conID, err := c.resolveContractIDMCP(ctx, spec.Symbol)
	if err != nil {
		return "", "", err
	}
	ft, err := c.fetchFlowTypeMCP(ctx)
	if err != nil {
		return "", "", err
	}
	if !strings.EqualFold(ft, "AUTONOMOUS") {
		if spec.OrderType != "MARKET" && spec.OrderType != "LIMIT" {
			return "", "", &APIError{Status: http.StatusBadRequest, Message: "IBKR MCP 审核模式（REVIEW_AND_APPROVE）仅支持市价单（MARKET）与限价单（LIMIT）"}
		}
		args := map[string]any{
			"contract_id_ex": conID,
			"side":           strings.ToUpper(spec.Side),
			"quantity":       math.Round(spec.Quantity),
			"order_type":     strings.ToUpper(spec.OrderType),
			"time_in_force":  "DAY",
		}
		if spec.Duration == "GOOD_TILL_CANCEL" {
			args["time_in_force"] = "GTC"
		}
		if spec.Price != nil && spec.OrderType == "LIMIT" {
			args["limit_price"] = *spec.Price
		}
		raw, err := c.callMCPTool(ctx, "create_order_instruction", args)
		if err != nil {
			return "", "", err
		}
		var out map[string]any
		_ = decodeJSONUseNumber(raw, &out)
		instID := firstNonEmptyStr(strOr(out, "id"), strOr(out, "instruction_id"))
		if instID == "" {
			if nested, ok := out["instruction"].(map[string]any); ok {
				instID = firstNonEmptyStr(strOr(nested, "id"), strOr(nested, "instruction_id"))
			}
		}
		if deepURL := strOr(out, "url"); deepURL != "" && c.store != nil {
			c.store.AddSystemEvent(ctx, "info", "trade", fmt.Sprintf("IBKR MCP 已生成待审核委托草稿 (%s %s %.0f 股)，请在 IBKR 确认: %s", spec.Side, spec.Symbol, spec.Quantity, deepURL), out)
		}
		return instID, "AWAITING_MANUAL_REVIEW", nil
	}

	if spec.Duration == "GOOD_TILL_CANCEL" {
		return "", "", &APIError{Status: http.StatusBadRequest, Message: "IBKR MCP 自动下单模式仅支持当日有效（DAY），暂不支持撤前有效（GTC）"}
	}
	args := map[string]any{
		"contract_id_ex":    conID,
		"side":              strings.ToUpper(spec.Side),
		"order_type":        strings.ToUpper(spec.OrderType),
		"tif":               "DAY",
		"size":              math.Round(spec.Quantity),
		"outside_rth":       spec.Session != "NORMAL",
		"is_position_close": spec.Side == "SELL",
	}
	if spec.Price != nil && (spec.OrderType == "LIMIT" || spec.OrderType == "STOP_LIMIT") {
		args["limit_price"] = *spec.Price
	}
	if spec.StopPrice != nil && (spec.OrderType == "STOP" || spec.OrderType == "STOP_LIMIT") {
		args["stop_price"] = *spec.StopPrice
	}
	raw, err := c.callMCPTool(ctx, "submit_order", args)
	if err != nil {
		return "", "", err
	}
	var out map[string]any
	_ = decodeJSONUseNumber(raw, &out)
	oid := strOr(out, "order_id")
	st := mapIBKRStatus(strOr(out, "order_status"))
	if st == "" {
		st = "ACCEPTED"
	}
	return oid, st, nil
}

func (c *Client) replaceOrderMCP(ctx context.Context, orderID string, spec domain.OrderSpec) (string, error) {
	if spec.OrderMode == "DOLLARS" || math.Abs(spec.Quantity-math.Round(spec.Quantity)) > 1e-6 {
		return "", &APIError{Status: http.StatusBadRequest, Message: "IBKR 远程 MCP 模式不支持碎股或按金额改单（仅允许整股）"}
	}
	ft, err := c.fetchFlowTypeMCP(ctx)
	if err != nil {
		return "", err
	}
	if !strings.EqualFold(ft, "AUTONOMOUS") {
		return "", &APIError{Status: http.StatusBadRequest, Message: "IBKR 远程 MCP 审核模式暂不支持原地改单，请撤销原委托草稿后重新提交"}
	}
	if spec.Duration == "GOOD_TILL_CANCEL" || spec.Duration == "GTC" {
		return "", &APIError{Status: http.StatusBadRequest, Message: "IBKR MCP 自动下单模式仅支持当日有效（DAY），暂不支持撤前有效（GTC）"}
	}
	conID, err := c.resolveContractIDMCP(ctx, spec.Symbol)
	if err != nil {
		return "", err
	}
	args := map[string]any{
		"order_id":          orderID,
		"contract_id_ex":    conID,
		"side":              strings.ToUpper(spec.Side),
		"order_type":        strings.ToUpper(spec.OrderType),
		"tif":               "DAY",
		"size":              math.Round(spec.Quantity),
		"outside_rth":       spec.Session != "NORMAL",
		"is_position_close": spec.Side == "SELL",
	}
	if spec.Price != nil && (spec.OrderType == "LIMIT" || spec.OrderType == "STOP_LIMIT") {
		args["limit_price"] = *spec.Price
	}
	if spec.StopPrice != nil && (spec.OrderType == "STOP" || spec.OrderType == "STOP_LIMIT") {
		args["stop_price"] = *spec.StopPrice
	}
	raw, err := c.callMCPTool(ctx, "modify_order", args)
	if err != nil {
		return "", err
	}
	var out map[string]any
	_ = decodeJSONUseNumber(raw, &out)
	if nid := strOr(out, "order_id"); nid != "" {
		return nid, nil
	}
	return orderID, nil
}

func (c *Client) cancelOrderMCP(ctx context.Context, orderID string) error {
	ft, err := c.fetchFlowTypeMCP(ctx)
	if err != nil {
		return err
	}
	if !strings.EqualFold(ft, "AUTONOMOUS") {
		_, delErr := c.callMCPTool(ctx, "delete_order_instruction", map[string]any{"id": orderID})
		if delErr == nil {
			return nil
		}
		// Fallback in case the user already converted an instruction into a live working order in IBKR
		if _, cancelErr := c.callMCPTool(ctx, "cancel_order", map[string]any{"order_id": orderID}); cancelErr == nil {
			return nil
		}
		return delErr
	}
	_, err = c.callMCPTool(ctx, "cancel_order", map[string]any{"order_id": orderID})
	return err
}

func randomB64URL(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func trimBody(raw []byte, maxLen int) string {
	s := strings.TrimSpace(string(raw))
	if len(s) > maxLen {
		return s[:maxLen]
	}
	return s
}
