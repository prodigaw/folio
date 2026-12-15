package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"

	"gopkg.in/yaml.v3"
)

// Config represents the complete application configuration.
// All fields are read through Manager for thread-safe hot reloading.
type Config struct {
	App     AppConfig     `yaml:"app" json:"app"`
	Schwab  SchwabConfig  `yaml:"schwab" json:"schwab"`
	IBKR    IBKRConfig    `yaml:"ibkr" json:"ibkr"`
	Moomoo  MoomooConfig  `yaml:"moomoo" json:"moomoo"`
	Sync    SyncConfig    `yaml:"sync" json:"sync"`
	Quotes  QuotesConfig  `yaml:"quotes" json:"quotes"`
	Ledger  LedgerConfig  `yaml:"ledger" json:"ledger"`
	Trading TradingConfig `yaml:"trading" json:"trading"`
	Web     WebConfig     `yaml:"web" json:"web"`
	MCP     MCPConfig     `yaml:"mcp" json:"mcp"`
}

type AppConfig struct {
	Host            string   `yaml:"host" json:"host"`
	Port            int      `yaml:"port" json:"port"`
	LogLevel        string   `yaml:"log_level" json:"log_level"`
	DisplayTimezone string   `yaml:"display_timezone" json:"display_timezone"`
	MarketTimezone  string   `yaml:"market_timezone" json:"market_timezone"`
	DataDir         string   `yaml:"data_dir" json:"data_dir"`
	PublicURL       string   `yaml:"public_url" json:"public_url"`
	SecurityContact string   `yaml:"security_contact" json:"security_contact"`
	CORSOrigins     []string `yaml:"cors_origins" json:"cors_origins"`
	TrustedProxies  []string `yaml:"trusted_proxies" json:"trusted_proxies"`
}

type SchwabConfig struct {
	Enabled             bool     `yaml:"enabled" json:"enabled"`
	Mode                string   `yaml:"mode" json:"mode"` // api | csv
	BaseURL             string   `yaml:"base_url" json:"base_url"`
	ClientID            string   `yaml:"client_id" json:"-"`
	ClientSecret        string   `yaml:"client_secret" json:"-"`
	RedirectURI         string   `yaml:"redirect_uri" json:"redirect_uri"`
	Scope               string   `yaml:"scope" json:"scope"`
	AccountHashes       []string `yaml:"account_hashes" json:"account_hashes"`
	IncludeAssetTypes   []string `yaml:"include_asset_types" json:"include_asset_types"`
	ExcludeSymbols      []string `yaml:"exclude_symbols" json:"exclude_symbols"`
	VerifySSL           bool     `yaml:"verify_ssl" json:"verify_ssl"`
	Proxy               string   `yaml:"proxy" json:"-"`
	PollSecondsMarket   int      `yaml:"poll_seconds_market" json:"poll_seconds_market"`
	PollSecondsOffhours int      `yaml:"poll_seconds_offhours" json:"poll_seconds_offhours"`
	OrdersPollSeconds   int      `yaml:"orders_poll_seconds" json:"orders_poll_seconds"`
}

type IBKRConfig struct {
	Enabled             bool     `yaml:"enabled" json:"enabled"`
	Mode                string   `yaml:"mode" json:"mode"` // mcp | gateway
	BaseURL             string   `yaml:"base_url" json:"base_url"`
	MCPURL              string   `yaml:"mcp_url" json:"mcp_url"`
	OAuthRedirectURI    string   `yaml:"oauth_redirect_uri" json:"oauth_redirect_uri"`
	OAuthScope          string   `yaml:"oauth_scope" json:"oauth_scope"`
	Currencies          []string `yaml:"currencies" json:"currencies"`
	AccountIDs          []string `yaml:"account_ids" json:"account_ids"`
	VerifySSL           bool     `yaml:"verify_ssl" json:"verify_ssl"`
	PollSecondsMarket   int      `yaml:"poll_seconds_market" json:"poll_seconds_market"`
	PollSecondsOffhours int      `yaml:"poll_seconds_offhours" json:"poll_seconds_offhours"`
	KeepaliveSeconds    int      `yaml:"keepalive_seconds" json:"keepalive_seconds"`
	FractionalEnabled   bool     `yaml:"fractional_enabled" json:"fractional_enabled"`
	AutoConfirmWarnings bool     `yaml:"auto_confirm_warnings" json:"auto_confirm_warnings"`
	FlexToken           string   `yaml:"flex_token" json:"-"`
	FlexQueryID         string   `yaml:"flex_query_id" json:"flex_query_id"`
}

type MoomooConfig struct {
	Enabled         bool              `yaml:"enabled" json:"enabled"`
	Channel         string            `yaml:"channel" json:"channel"` // rest
	BaseURL         string            `yaml:"base_url" json:"base_url"`
	AppKeyID        string            `yaml:"appkey_id" json:"-"`
	AppKeyPEM       string            `yaml:"appkey_pem" json:"-"`
	Group           string            `yaml:"group" json:"group"`
	ManageMode      string            `yaml:"manage_mode" json:"manage_mode"` // mirror | additive
	PruneScope      string            `yaml:"prune_scope" json:"prune_scope"` // ours | all
	MarketPrefix    string            `yaml:"market_prefix" json:"market_prefix"`
	QuoteSeconds    int               `yaml:"quote_seconds" json:"quote_seconds"`
	SymbolOverrides map[string]string `yaml:"symbol_overrides" json:"symbol_overrides"`
}

type SyncConfig struct {
	ReconcileSeconds    int     `yaml:"reconcile_seconds" json:"reconcile_seconds"`
	DebounceSeconds     int     `yaml:"debounce_seconds" json:"debounce_seconds"`
	DryRun              bool    `yaml:"dry_run" json:"dry_run"`
	MinSnapshotCoverage float64 `yaml:"min_snapshot_coverage" json:"min_snapshot_coverage"`
}

type QuotesConfig struct {
	Provider string `yaml:"provider" json:"provider"` // auto | moomoo | schwab | none
}

type LedgerConfig struct {
	CostBasisMethod string `yaml:"cost_basis_method" json:"cost_basis_method"` // hifo | fifo | avg
}

type TradingConfig struct {
	Enabled          bool     `yaml:"enabled" json:"enabled"`
	DryRun           bool     `yaml:"dry_run" json:"dry_run"`
	RequirePreview   bool     `yaml:"require_preview" json:"require_preview"`
	MaxOrderNotional float64  `yaml:"max_order_notional" json:"max_order_notional"`
	AllowedAccounts  []string `yaml:"allowed_accounts" json:"allowed_accounts"`
}

type WebConfig struct {
	RefreshSeconds       int    `yaml:"refresh_seconds" json:"refresh_seconds"`
	AuthUser             string `yaml:"auth_user" json:"-"`
	AuthPasswordHash     string `yaml:"auth_password_hash" json:"-"`
	LegacyPasswordSHA256 string `yaml:"auth_password_sha256" json:"-"`
	AuthTTLDays          int    `yaml:"auth_ttl_days" json:"auth_ttl_days"`
	PublicDemo           bool   `yaml:"public_demo" json:"public_demo"`
	StaticDistDir        string `yaml:"static_dist_dir" json:"static_dist_dir"`
	DownloadsDir         string `yaml:"downloads_dir" json:"downloads_dir"`
}

// MCPConfig controls the built-in read-only Streamable HTTP MCP server (/mcp)
// for external AI assistants (such as Meta Muse) to inspect portfolio status.
type MCPConfig struct {
	Enabled       bool   `yaml:"enabled" json:"enabled"`
	ReadOnlyToken string `yaml:"readonly_token" json:"-"`
}

func Default() Config {
	return Config{
		App: AppConfig{
			Host:            "127.0.0.1",
			Port:            8787,
			LogLevel:        "INFO",
			DisplayTimezone: "Asia/Shanghai",
			MarketTimezone:  "America/New_York",
			DataDir:         "data",
			CORSOrigins:     []string{},
			TrustedProxies:  []string{"127.0.0.1", "::1"},
		},
		Schwab: SchwabConfig{
			Enabled:             true,
			Mode:                "csv",
			BaseURL:             "https://api.schwabapi.com",
			RedirectURI:         "https://127.0.0.1:8443/callback",
			Scope:               "readonly",
			AccountHashes:       []string{},
			IncludeAssetTypes:   []string{"EQUITY", "ETF", "COLLECTIVE_INVESTMENT", "MUTUAL_FUND", "FIXED_INCOME"},
			ExcludeSymbols:      []string{},
			VerifySSL:           true,
			PollSecondsMarket:   30,
			PollSecondsOffhours: 300,
			OrdersPollSeconds:   20,
		},
		IBKR: IBKRConfig{
			Enabled:             false,
			Mode:                "mcp",
			BaseURL:             "https://127.0.0.1:5000/v1/api",
			MCPURL:              "https://api.ibkr.com/v1/api/mcp-public",
			OAuthScope:          "mcp.read mcp.write mcp.orders.stage",
			Currencies:          []string{"USD"},
			AccountIDs:          []string{},
			VerifySSL:           true,
			PollSecondsMarket:   30,
			PollSecondsOffhours: 300,
			KeepaliveSeconds:    180,
			FractionalEnabled:   true,
			AutoConfirmWarnings: false,
		},
		Moomoo: MoomooConfig{
			Enabled:         false,
			Channel:         "rest",
			BaseURL:         "https://webapi.moomoo.com",
			Group:           "Schwab",
			ManageMode:      "mirror",
			PruneScope:      "ours",
			MarketPrefix:    "US",
			QuoteSeconds:    20,
			SymbolOverrides: map[string]string{},
		},
		Sync: SyncConfig{
			ReconcileSeconds:    600,
			DebounceSeconds:     45,
			DryRun:              false,
			MinSnapshotCoverage: 0.80,
		},
		Quotes: QuotesConfig{
			Provider: "auto",
		},
		Ledger: LedgerConfig{
			CostBasisMethod: "hifo",
		},
		Trading: TradingConfig{
			Enabled:          false,
			DryRun:           true,
			RequirePreview:   true,
			MaxOrderNotional: 25000,
			AllowedAccounts:  []string{},
		},
		Web: WebConfig{
			RefreshSeconds: 5,
			AuthTTLDays:    30,
			PublicDemo:     true,
			StaticDistDir:  "web/dist",
			DownloadsDir:   "data/downloads",
		},
	}
}

func (w WebConfig) EffectivePasswordHash() string {
	if s := strings.TrimSpace(w.AuthPasswordHash); s != "" {
		return s
	}
	return strings.TrimSpace(w.LegacyPasswordSHA256)
}

func (w WebConfig) AuthEnabled() bool {
	return strings.TrimSpace(w.AuthUser) != "" && w.EffectivePasswordHash() != ""
}

// Load resolves configuration with precedence: ENV > YAML file > Defaults.
func Load(path string, mockMode bool) (Config, error) {
	cfg := Default()
	resolvedPath := strings.TrimSpace(path)
	if resolvedPath == "" {
		if _, err := os.Stat("config.yaml"); err == nil {
			resolvedPath = "config.yaml"
		}
	}
	if resolvedPath != "" {
		raw, err := os.ReadFile(resolvedPath)
		if err != nil {
			return cfg, fmt.Errorf("read config %s: %w", resolvedPath, err)
		}
		if err := yaml.Unmarshal(raw, &cfg); err != nil {
			return cfg, fmt.Errorf("parse config %s: %w", resolvedPath, err)
		}
	}
	applyEnv(&cfg)
	normalize(&cfg, mockMode)
	return cfg, nil
}

func applyEnv(cfg *Config) {
	if v := envStr("APP_HOST"); v != "" {
		cfg.App.Host = v
	}
	if v, ok := envInt("APP_PORT"); ok {
		cfg.App.Port = v
	}
	if v := envStr("APP_LOG_LEVEL"); v != "" {
		cfg.App.LogLevel = v
	}
	if v := envStr("APP_DATA_DIR"); v != "" {
		cfg.App.DataDir = v
	}
	if v := envStr("APP_DISPLAY_TIMEZONE"); v != "" {
		cfg.App.DisplayTimezone = v
	}
	if v := envStr("APP_PUBLIC_URL"); v != "" {
		cfg.App.PublicURL = v
	}
	if v := envStr("APP_SECURITY_CONTACT"); v != "" {
		cfg.App.SecurityContact = v
	}
	if v := envStr("SCHWAB_MODE"); v != "" {
		cfg.Schwab.Mode = strings.ToLower(v)
	}
	if v := envStr("SCHWAB_CLIENT_ID"); v != "" {
		cfg.Schwab.ClientID = v
	}
	if v := envStr("SCHWAB_CLIENT_SECRET"); v != "" {
		cfg.Schwab.ClientSecret = v
	}
	if v := envStr("SCHWAB_REDIRECT_URI"); v != "" {
		cfg.Schwab.RedirectURI = v
	}
	if v := envStr("SCHWAB_PROXY"); v != "" {
		cfg.Schwab.Proxy = v
	}
	if v, ok := envBool("IBKR_ENABLED"); ok {
		cfg.IBKR.Enabled = v
	}
	if v := envStr("IBKR_MODE"); v != "" {
		cfg.IBKR.Mode = strings.ToLower(v)
	}
	if v := envStr("IBKR_BASE_URL"); v != "" {
		cfg.IBKR.BaseURL = v
	}
	if v := envStr("IBKR_MCP_URL"); v != "" {
		cfg.IBKR.MCPURL = v
	}
	if v := envStr("IBKR_OAUTH_REDIRECT_URI"); v != "" {
		cfg.IBKR.OAuthRedirectURI = v
	}
	if v := envStr("IBKR_OAUTH_SCOPE"); v != "" {
		cfg.IBKR.OAuthScope = v
	}
	if v, ok := envInt("IBKR_KEEPALIVE_SECONDS"); ok {
		cfg.IBKR.KeepaliveSeconds = v
	}
	if v := envStr("IBKR_ACCOUNT_IDS"); v != "" {
		parts := strings.Split(v, ",")
		ids := make([]string, 0, len(parts))
		for _, p := range parts {
			if s := strings.TrimSpace(p); s != "" {
				ids = append(ids, s)
			}
		}
		cfg.IBKR.AccountIDs = ids
	}
	if v, ok := envBool("IBKR_VERIFY_SSL"); ok {
		cfg.IBKR.VerifySSL = v
	}
	if v, ok := envBool("IBKR_FRACTIONAL_ENABLED"); ok {
		cfg.IBKR.FractionalEnabled = v
	}
	if v, ok := envBool("IBKR_AUTO_CONFIRM_WARNINGS"); ok {
		cfg.IBKR.AutoConfirmWarnings = v
	}
	if v := envStr("IBKR_FLEX_TOKEN"); v != "" {
		cfg.IBKR.FlexToken = v
	}
	if v := envStr("IBKR_FLEX_QUERY_ID"); v != "" {
		cfg.IBKR.FlexQueryID = v
	}
	if v := envStr("LEDGER_COST_BASIS_METHOD"); v != "" {
		cfg.Ledger.CostBasisMethod = strings.ToLower(v)
	}
	if v := envStr("MOOMOO_APPKEY_ID"); v != "" {
		cfg.Moomoo.AppKeyID = v
	}
	if v := envStr("MOOMOO_APPKEY_PEM"); v != "" {
		cfg.Moomoo.AppKeyPEM = v
	}
	if v, ok := envBool("MOOMOO_ENABLED"); ok {
		cfg.Moomoo.Enabled = v
	}
	if v := envStr("MOOMOO_GROUP"); v != "" {
		cfg.Moomoo.Group = v
	}
	if v, ok := envBool("TRADING_ENABLED"); ok {
		cfg.Trading.Enabled = v
	}
	if v, ok := envBool("TRADING_DRY_RUN"); ok {
		cfg.Trading.DryRun = v
	}
	if v, ok := envFloat("TRADING_MAX_ORDER_NOTIONAL"); ok {
		cfg.Trading.MaxOrderNotional = v
	}
	if v := envStr("WEB_AUTH_USER"); v != "" {
		cfg.Web.AuthUser = v
	}
	if v := envStr("WEB_AUTH_PASSWORD_HASH"); v != "" {
		cfg.Web.AuthPasswordHash = v
	} else if v := envStr("WEB_AUTH_PASSWORD_SHA256"); v != "" {
		cfg.Web.AuthPasswordHash = v
	}
	if v, ok := envInt("WEB_AUTH_TTL_DAYS"); ok {
		cfg.Web.AuthTTLDays = v
	}
	if v := envStr("WEB_STATIC_DIST_DIR"); v != "" {
		cfg.Web.StaticDistDir = v
	}
	if v, ok := envBool("MCP_ENABLED"); ok {
		cfg.MCP.Enabled = v
	}
	if v := envStr("MCP_READONLY_TOKEN"); v != "" {
		cfg.MCP.ReadOnlyToken = v
	}
}

func normalize(cfg *Config, mockMode bool) {
	cfg.App.PublicURL = strings.TrimRight(strings.TrimSpace(cfg.App.PublicURL), "/")
	cfg.App.SecurityContact = strings.TrimSpace(cfg.App.SecurityContact)
	cfg.Schwab.Mode = strings.ToLower(strings.TrimSpace(cfg.Schwab.Mode))
	if cfg.Schwab.Mode != "api" && cfg.Schwab.Mode != "csv" {
		cfg.Schwab.Mode = "csv"
	}
	if !cfg.Schwab.Enabled {
		cfg.Schwab.Mode = "csv"
	}
	if cfg.Schwab.PollSecondsMarket <= 0 {
		cfg.Schwab.PollSecondsMarket = 30
	}
	if cfg.Schwab.PollSecondsOffhours <= 0 {
		cfg.Schwab.PollSecondsOffhours = 300
	}
	if cfg.Schwab.OrdersPollSeconds <= 0 {
		cfg.Schwab.OrdersPollSeconds = 20
	}
	cfg.IBKR.Mode = strings.ToLower(strings.TrimSpace(cfg.IBKR.Mode))
	if cfg.IBKR.Mode != "mcp" && cfg.IBKR.Mode != "gateway" {
		cfg.IBKR.Mode = "mcp"
	}
	if strings.TrimSpace(cfg.IBKR.BaseURL) == "" {
		cfg.IBKR.BaseURL = "https://127.0.0.1:5000/v1/api"
	}
	if strings.TrimSpace(cfg.IBKR.MCPURL) == "" {
		cfg.IBKR.MCPURL = "https://api.ibkr.com/v1/api/mcp-public"
	}
	if strings.TrimSpace(cfg.IBKR.OAuthScope) == "" {
		cfg.IBKR.OAuthScope = "mcp.read mcp.write mcp.orders.stage"
	}
	if cfg.IBKR.KeepaliveSeconds <= 0 {
		cfg.IBKR.KeepaliveSeconds = 180
	}
	if cfg.IBKR.KeepaliveSeconds < 45 {
		cfg.IBKR.KeepaliveSeconds = 45
	}
	if cfg.IBKR.KeepaliveSeconds > 240 {
		cfg.IBKR.KeepaliveSeconds = 240
	}
	if cfg.IBKR.PollSecondsMarket <= 0 {
		cfg.IBKR.PollSecondsMarket = 30
	}
	if cfg.IBKR.PollSecondsOffhours <= 0 {
		cfg.IBKR.PollSecondsOffhours = 300
	}
	cfg.Moomoo.ManageMode = strings.ToLower(strings.TrimSpace(cfg.Moomoo.ManageMode))
	if cfg.Moomoo.ManageMode != "mirror" && cfg.Moomoo.ManageMode != "additive" {
		cfg.Moomoo.ManageMode = "mirror"
	}
	cfg.Moomoo.PruneScope = strings.ToLower(strings.TrimSpace(cfg.Moomoo.PruneScope))
	if cfg.Moomoo.PruneScope != "ours" && cfg.Moomoo.PruneScope != "all" {
		cfg.Moomoo.PruneScope = "ours"
	}
	if cfg.Moomoo.QuoteSeconds <= 0 {
		cfg.Moomoo.QuoteSeconds = 20
	}
	if cfg.Sync.ReconcileSeconds <= 0 {
		cfg.Sync.ReconcileSeconds = 600
	}
	if cfg.Sync.DebounceSeconds <= 0 {
		cfg.Sync.DebounceSeconds = 45
	}
	if cfg.Web.RefreshSeconds <= 0 {
		cfg.Web.RefreshSeconds = 5
	}
	cfg.Quotes.Provider = strings.ToLower(strings.TrimSpace(cfg.Quotes.Provider))
	switch cfg.Quotes.Provider {
	case "auto", "moomoo", "schwab", "none":
	default:
		cfg.Quotes.Provider = "auto"
	}
	cfg.Ledger.CostBasisMethod = strings.ToLower(strings.TrimSpace(cfg.Ledger.CostBasisMethod))
	switch cfg.Ledger.CostBasisMethod {
	case "hifo", "fifo", "avg":
	default:
		cfg.Ledger.CostBasisMethod = "hifo"
	}
	if cfg.Moomoo.SymbolOverrides == nil {
		cfg.Moomoo.SymbolOverrides = map[string]string{}
	}
	if cfg.Web.AuthTTLDays < 1 {
		cfg.Web.AuthTTLDays = 30
	}
	if cfg.Sync.MinSnapshotCoverage <= 0 || cfg.Sync.MinSnapshotCoverage > 1 {
		cfg.Sync.MinSnapshotCoverage = 0.80
	}
	cfg.MCP.ReadOnlyToken = strings.TrimSpace(cfg.MCP.ReadOnlyToken)
	if mockMode {
		cfg.App.DataDir = filepath.Join(cfg.App.DataDir, "mock")
	}
}

func envStr(key string) string {
	return strings.TrimSpace(os.Getenv(key))
}

func envInt(key string) (int, bool) {
	s := envStr(key)
	if s == "" {
		return 0, false
	}
	v, err := strconv.Atoi(s)
	return v, err == nil
}

func envFloat(key string) (float64, bool) {
	s := envStr(key)
	if s == "" {
		return 0, false
	}
	v, err := strconv.ParseFloat(s, 64)
	return v, err == nil
}

func envBool(key string) (bool, bool) {
	s := strings.ToLower(envStr(key))
	if s == "" {
		return false, false
	}
	switch s {
	case "1", "true", "yes", "on":
		return true, true
	case "0", "false", "no", "off":
		return false, true
	default:
		return false, false
	}
}

// Manager holds the baseline and live hot-reloaded configuration in a single SSOT.
type Manager struct {
	mu       sync.RWMutex
	baseline Config
	snap     atomic.Pointer[Config]
	mockMode bool
}

func NewManager(base Config, mockMode bool) *Manager {
	cloned := cloneConfig(base)
	m := &Manager{
		baseline: cloneConfig(base),
		mockMode: mockMode,
	}
	m.snap.Store(&cloned)
	return m
}

func (m *Manager) Baseline() Config {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return cloneConfig(m.baseline)
}

// Current returns a defensive deep copy of the live configuration.
func (m *Manager) Current() Config {
	return cloneConfig(*m.snap.Load())
}

// Snapshot returns an immutable read-only pointer to the live configuration with zero allocations.
// Callers MUST NOT mutate slices or maps inside the returned Config.
func (m *Manager) Snapshot() *Config {
	return m.snap.Load()
}

func (m *Manager) IsMock() bool {
	return m.mockMode
}

func (m *Manager) ReplaceCurrent(next Config) {
	cloned := cloneConfig(next)
	m.snap.Store(&cloned)
}

func cloneConfig(c Config) Config {
	out := c
	out.App.CORSOrigins = append([]string(nil), c.App.CORSOrigins...)
	out.App.TrustedProxies = append([]string(nil), c.App.TrustedProxies...)
	out.Schwab.AccountHashes = append([]string(nil), c.Schwab.AccountHashes...)
	out.Schwab.IncludeAssetTypes = append([]string(nil), c.Schwab.IncludeAssetTypes...)
	out.Schwab.ExcludeSymbols = append([]string(nil), c.Schwab.ExcludeSymbols...)
	out.IBKR.Currencies = append([]string(nil), c.IBKR.Currencies...)
	out.IBKR.AccountIDs = append([]string(nil), c.IBKR.AccountIDs...)
	out.Trading.AllowedAccounts = append([]string(nil), c.Trading.AllowedAccounts...)
	out.Moomoo.SymbolOverrides = make(map[string]string, len(c.Moomoo.SymbolOverrides))
	for k, v := range c.Moomoo.SymbolOverrides {
		out.Moomoo.SymbolOverrides[k] = v
	}
	return out
}
