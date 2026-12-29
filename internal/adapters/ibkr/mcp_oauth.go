package ibkr

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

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

	var clientID string
	if existing, loadErr := c.LoadMCPTokens(ctx); loadErr == nil {
		cid := strings.TrimSpace(existing.ClientID)
		savedRedir := strings.TrimSpace(existing.RedirectURI)
		if cid != "" && (savedRedir == "" || savedRedir == redir) {
			clientID = cid
		}
	}
	if clientID == "" {
		var err error
		clientID, err = c.registerOAuthClient(ctx, redir, scope)
		if err != nil {
			return StartOAuthResult{}, err
		}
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

	resp, err := c.secureHTTPClient().Do(req)
	if err != nil {
		return "", fmt.Errorf("IBKR OAuth 动态客户端注册失败: %w", err)
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
	if readErr != nil {
		return "", fmt.Errorf("IBKR OAuth DCR 读取响应失败: %w", readErr)
	}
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
	}, false)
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

// ImportMCPToken encrypts and persists an externally authorized OAuth token set.
// When verifyRefresh is true, the candidate refresh_token is verified and rotated upstream BEFORE
// overwriting any existing working token in SQLite.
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

	if !verifyRefresh {
		c.tokenMu.Lock()
		err := c.SaveMCPTokens(ctx, ts)
		c.tokenMu.Unlock()
		if err != nil {
			return MCPTokenSet{}, err
		}
		return ts, nil
	}

	c.tokenMu.Lock()
	refreshed, err := c.exchangeTokenLocked(ctx, url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {ts.RefreshToken},
		"client_id":     {ts.ClientID},
		"resource":      {c.mcpURL()},
	}, ts, false)
	c.tokenMu.Unlock()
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
			if resp, rErr := c.secureHTTPClient().Do(req); rErr == nil {
				_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
				resp.Body.Close()
			}
		}
	}
	return c.DeleteMCPTokens(ctx)
}

func (c *Client) exchangeTokenLocked(ctx context.Context, form url.Values, base MCPTokenSet, persistFailure bool) (MCPTokenSet, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.oauthOrigin()+"/oauth2/api/v1/token", strings.NewReader(form.Encode()))
	if err != nil {
		return MCPTokenSet{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")

	resp, err := c.secureHTTPClient().Do(req)
	if err != nil {
		return MCPTokenSet{}, fmt.Errorf("IBKR OAuth Token 请求失败: %w", err)
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
	if readErr != nil {
		return MCPTokenSet{}, fmt.Errorf("IBKR OAuth Token 读取响应失败: %w", readErr)
	}

	if resp.StatusCode != http.StatusOK {
		msg := trimBody(raw, 240)
		low := strings.ToLower(msg)
		if resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusUnauthorized {
			if strings.Contains(low, "invalid_grant") || strings.Contains(low, "unauthorized_client") || strings.Contains(low, "invalid_token") {
				if persistFailure && base.RefreshToken != "" {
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

	cur, err := c.loadMCPTokensUncached(ctx)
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
	}, cur, true)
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
