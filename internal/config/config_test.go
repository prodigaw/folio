package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadYAMLAndEnvPrecedenceAndNormalize(t *testing.T) {
	dir := t.TempDir()
	cfgFile := filepath.Join(dir, "config.yaml")
	yamlBody := `
app:
  host: "0.0.0.0"
  port: 9090
  data_dir: "custom_data"
  public_url: "https://yaml.folio.test/"
  security_contact: "mailto:yaml@folio.test"
schwab:
  enabled: true
  mode: "INVALID"
ibkr:
  keepalive_seconds: 10
quotes:
  provider: "sina"
ledger:
  cost_basis_method: "unknown"
sync:
  min_snapshot_coverage: 1.5
`
	if err := os.WriteFile(cfgFile, []byte(yamlBody), 0o600); err != nil {
		t.Fatalf("write config.yaml: %v", err)
	}

	t.Setenv("APP_PORT", "8899")
	t.Setenv("APP_PUBLIC_URL", "https://env.folio.test/")
	t.Setenv("APP_SECURITY_CONTACT", "sec@env.test")
	t.Setenv("LEDGER_COST_BASIS_METHOD", "FIFO")
	t.Setenv("TRADING_ENABLED", "true")

	cfg, err := Load(cfgFile, true)
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if cfg.App.Host != "0.0.0.0" || cfg.App.Port != 8899 {
		t.Fatalf("expected host=0.0.0.0 port=8899, got %s:%d", cfg.App.Host, cfg.App.Port)
	}
	if cfg.App.PublicURL != "https://env.folio.test" {
		t.Fatalf("expected normalized env PublicURL without trailing slash, got %q", cfg.App.PublicURL)
	}
	if cfg.App.SecurityContact != "sec@env.test" {
		t.Fatalf("expected env SecurityContact, got %q", cfg.App.SecurityContact)
	}
	if !strings.HasSuffix(cfg.App.DataDir, filepath.Join("custom_data", "mock")) {
		t.Fatalf("expected mockMode data_dir suffix custom_data/mock, got %q", cfg.App.DataDir)
	}
	if cfg.Schwab.Mode != "csv" {
		t.Fatalf("invalid schwab mode should normalize to csv, got %q", cfg.Schwab.Mode)
	}
	if cfg.IBKR.KeepaliveSeconds != 45 {
		t.Fatalf("low IBKR keepalive should clamp to 45, got %d", cfg.IBKR.KeepaliveSeconds)
	}
	if cfg.Quotes.Provider != "auto" {
		t.Fatalf("legacy sina provider should normalize to auto, got %q", cfg.Quotes.Provider)
	}
	if cfg.Ledger.CostBasisMethod != "fifo" {
		t.Fatalf("expected env cost_basis_method=fifo, got %q", cfg.Ledger.CostBasisMethod)
	}
	if cfg.Sync.MinSnapshotCoverage != 0.80 {
		t.Fatalf("out-of-range min_snapshot_coverage should default to 0.80, got %v", cfg.Sync.MinSnapshotCoverage)
	}
	if !cfg.Trading.Enabled {
		t.Fatal("expected TRADING_ENABLED=true")
	}
}

func TestValidateAndApplyOverridesAndManagerIsolation(t *testing.T) {
	base := Default()

	// Valid patch + legacy migration (sina_fallback ignored, sina -> auto)
	existing := map[string]any{
		"sina_fallback":   true,
		"quotes_provider": "sina",
	}
	patch := map[string]any{
		"group":               "CoreUS",
		"cost_basis_method":   "fifo",
		"poll_seconds_market": float64(45), // JSON unmarshals numbers as float64
		"display_timezone":    "America/New_York",
		"sync_dry_run":        true,
	}
	merged, diff, err := ValidateAndApplyOverrides(base, existing, patch)
	if err != nil {
		t.Fatalf("expected valid overrides, got err: %v", err)
	}
	if merged.Moomoo.Group != "CoreUS" || merged.Ledger.CostBasisMethod != "fifo" ||
		merged.Schwab.PollSecondsMarket != 45 || merged.App.DisplayTimezone != "America/New_York" ||
		!merged.Sync.DryRun || merged.Quotes.Provider != "auto" {
		t.Fatalf("unexpected merged config: %+v", merged)
	}
	if len(diff) != 5 {
		t.Fatalf("expected 5 changed keys in diff, got %v", diff)
	}

	// Reject invalid patches atomically
	invalidPatches := []map[string]any{
		{"unknown_key": 1},
		{"poll_seconds_market": 5},     // below Min=10
		{"poll_seconds_market": 12.5},  // non-integer float
		{"poll_seconds_market": true},  // bool as int
		{"display_timezone": "Mars/X"}, // invalid IANA timezone
		{"quotes_provider": "sina"},    // explicitly forbidden in new patch
		{"cost_basis_method": "lifo"},  // unsupported
		{"group": ""},                  // empty group name
	}
	for _, bad := range invalidPatches {
		if _, _, err := ValidateAndApplyOverrides(base, nil, bad); err == nil {
			t.Fatalf("expected validation error for patch %v", bad)
		}
	}

	// Manager clone isolation: mutating returned slices/maps must not affect stored config
	mgr := NewManager(merged, false)
	cur := mgr.Current()
	cur.App.TrustedProxies = append(cur.App.TrustedProxies, "10.0.0.1")
	cur.Moomoo.SymbolOverrides["TEST"] = "US.TEST"
	again := mgr.Current()
	if len(again.App.TrustedProxies) != len(merged.App.TrustedProxies) {
		t.Fatal("mutating Current().App.TrustedProxies leaked into Manager")
	}
	if _, leaked := again.Moomoo.SymbolOverrides["TEST"]; leaked {
		t.Fatal("mutating Current().Moomoo.SymbolOverrides leaked into Manager")
	}
}
