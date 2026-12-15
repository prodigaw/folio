package ibkr

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"folio/internal/storage/sqlite"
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
	s := strings.TrimSpace(c.cfgMgr.Snapshot().IBKR.OAuthScope)
	if s == "" {
		return DefaultOAuthScope
	}
	return s
}

const ibkrTokenCacheTTL = 15 * time.Second

func (c *Client) loadMCPTokensUncached(ctx context.Context) (MCPTokenSet, error) {
	if c.store == nil || c.keys == nil {
		return MCPTokenSet{}, nil
	}
	c.tokCacheMu.RLock()
	gen := c.tokCacheGen
	c.tokCacheMu.RUnlock()
	enc, ok, err := c.store.LoadBrokerToken(ctx, ibkrBrokerTokenKey)
	if err != nil || !ok {
		if err == nil && !ok {
			c.tokCacheMu.Lock()
			if c.tokCacheGen == gen {
				c.tokCache = MCPTokenSet{}
				c.tokCacheSet = true
				c.tokCacheAt = time.Now()
			}
			c.tokCacheMu.Unlock()
		}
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
	c.tokCacheMu.Lock()
	if c.tokCacheGen == gen {
		c.tokCache = ts
		c.tokCacheSet = true
		c.tokCacheAt = time.Now()
	}
	c.tokCacheMu.Unlock()
	return ts, nil
}

func (c *Client) LoadMCPTokens(ctx context.Context) (MCPTokenSet, error) {
	if c.store == nil || c.keys == nil {
		return MCPTokenSet{}, nil
	}
	c.tokCacheMu.RLock()
	if c.tokCacheSet && time.Since(c.tokCacheAt) < ibkrTokenCacheTTL {
		ts := c.tokCache
		c.tokCacheMu.RUnlock()
		return ts, nil
	}
	c.tokCacheMu.RUnlock()
	return c.loadMCPTokensUncached(ctx)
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
	if err := c.store.SaveBrokerToken(ctx, sqlite.EncryptedBrokerToken{
		Broker:           ibkrBrokerTokenKey,
		EncryptedBlob:    enc,
		AccessExpiresAt:  ts.AccessExpiresAt,
		RefreshExpiresAt: 0,
	}); err != nil {
		return err
	}
	c.tokCacheMu.Lock()
	c.tokCacheGen++
	c.tokCache = ts
	c.tokCacheSet = true
	c.tokCacheAt = time.Now()
	c.tokCacheMu.Unlock()
	return nil
}

func (c *Client) DeleteMCPTokens(ctx context.Context) error {
	c.tokCacheMu.Lock()
	c.tokCacheGen++
	c.tokCache = MCPTokenSet{}
	c.tokCacheSet = false
	c.tokCacheAt = time.Time{}
	c.tokCacheMu.Unlock()
	c.flowMu.Lock()
	c.flowTypeCache = ""
	c.flowTypeAt = time.Time{}
	c.flowMu.Unlock()
	if c.store == nil {
		return nil
	}
	return c.store.DeleteBrokerToken(ctx, ibkrBrokerTokenKey)
}
