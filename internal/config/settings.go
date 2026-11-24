package config

import (
	"fmt"
	"math"
	"strings"
	"time"
)

// IntBounds describes inclusive [Min, Max] constraints for integer runtime settings.
type IntBounds struct {
	Min int `json:"min"`
	Max int `json:"max"`
}

// HotSettings represents the 13 hot-reloadable runtime settings exposed in Settings.
type HotSettings struct {
	MoomooGroup         string `json:"group"`
	QuotesProvider      string `json:"quotes_provider"`
	DisplayTimezone     string `json:"display_timezone"`
	CostBasisMethod     string `json:"cost_basis_method"`
	PollSecondsMarket   int    `json:"poll_seconds_market"`
	PollSecondsOffhours int    `json:"poll_seconds_offhours"`
	OrdersPollSeconds   int    `json:"orders_poll_seconds"`
	QuoteSeconds        int    `json:"quote_seconds"`
	ReconcileSeconds    int    `json:"reconcile_seconds"`
	DebounceSeconds     int    `json:"debounce_seconds"`
	ManageMode          string `json:"manage_mode"`
	PruneScope          string `json:"prune_scope"`
	SyncDryRun          bool   `json:"sync_dry_run"`
}

// SettingsLimits provides authoritative bounds for both server validation and frontend UI inputs.
var SettingsLimits = map[string]IntBounds{
	"poll_seconds_market":   {Min: 10, Max: 3600},
	"poll_seconds_offhours": {Min: 30, Max: 7200},
	"orders_poll_seconds":   {Min: 10, Max: 600},
	"quote_seconds":         {Min: 5, Max: 1800},
	"reconcile_seconds":     {Min: 60, Max: 86400},
	"debounce_seconds":      {Min: 5, Max: 600},
}

var ValidQuoteProviders = []string{"auto", "moomoo", "schwab", "none"}
var ValidCostBasisMethods = []string{"hifo", "fifo", "avg"}
var ValidManageModes = []string{"mirror", "additive"}
var ValidPruneScopes = []string{"ours", "all"}

var CommonTimezones = []string{
	"Asia/Shanghai",
	"Asia/Hong_Kong",
	"Asia/Singapore",
	"Asia/Tokyo",
	"America/New_York",
	"America/Chicago",
	"America/Los_Angeles",
	"Europe/London",
	"UTC",
}

func ExtractHotSettings(cfg Config) HotSettings {
	return HotSettings{
		MoomooGroup:         cfg.Moomoo.Group,
		QuotesProvider:      cfg.Quotes.Provider,
		DisplayTimezone:     cfg.App.DisplayTimezone,
		CostBasisMethod:     cfg.Ledger.CostBasisMethod,
		PollSecondsMarket:   cfg.Schwab.PollSecondsMarket,
		PollSecondsOffhours: cfg.Schwab.PollSecondsOffhours,
		OrdersPollSeconds:   cfg.Schwab.OrdersPollSeconds,
		QuoteSeconds:        cfg.Moomoo.QuoteSeconds,
		ReconcileSeconds:    cfg.Sync.ReconcileSeconds,
		DebounceSeconds:     cfg.Sync.DebounceSeconds,
		ManageMode:          cfg.Moomoo.ManageMode,
		PruneScope:          cfg.Moomoo.PruneScope,
		SyncDryRun:          cfg.Sync.DryRun,
	}
}

func HotSettingsToMap(h HotSettings) map[string]any {
	return map[string]any{
		"group":                 h.MoomooGroup,
		"quotes_provider":       h.QuotesProvider,
		"display_timezone":      h.DisplayTimezone,
		"cost_basis_method":     h.CostBasisMethod,
		"poll_seconds_market":   h.PollSecondsMarket,
		"poll_seconds_offhours": h.PollSecondsOffhours,
		"orders_poll_seconds":   h.OrdersPollSeconds,
		"quote_seconds":         h.QuoteSeconds,
		"reconcile_seconds":     h.ReconcileSeconds,
		"debounce_seconds":      h.DebounceSeconds,
		"manage_mode":           h.ManageMode,
		"prune_scope":           h.PruneScope,
		"sync_dry_run":          h.SyncDryRun,
	}
}

// ValidateAndApplyOverrides performs two-phase atomic validation of candidate overrides
// before mutating a copy of base config. Returns the merged config and the validated diff map.
func ValidateAndApplyOverrides(base Config, existing map[string]any, patch map[string]any) (Config, map[string]any, error) {
	merged := cloneConfig(base)
	effective := HotSettingsToMap(ExtractHotSettings(base))

	// Gracefully migrate/ignore deprecated keys from pre-v4 SQLite runtime_settings rows
	for k, v := range existing {
		if k == "sina_fallback" {
			continue
		}
		if k == "quotes_provider" {
			if s, ok := v.(string); ok && strings.EqualFold(strings.TrimSpace(s), "sina") {
				v = "auto"
			}
		}
		effective[k] = v
	}

	// Strictly validate all keys in incoming user patch
	for k, v := range patch {
		effective[k] = v
	}

	// Phase 1: Validate every key strictly (rejects bool-as-int, unknown keys, out-of-range values).
	validated := make(map[string]any, len(effective))
	for k, v := range effective {
		switch k {
		case "group":
			s, ok := v.(string)
			if !ok {
				return base, nil, fmt.Errorf("自选分组名必须为字符串")
			}
			s = strings.TrimSpace(s)
			if s == "" || len([]rune(s)) > 32 {
				return base, nil, fmt.Errorf("自选分组名长度须在 1 至 32 个字符之间")
			}
			validated[k] = s
		case "quotes_provider":
			s, ok := v.(string)
			norm := strings.ToLower(strings.TrimSpace(s))
			if !ok || !containsStr(ValidQuoteProviders, norm) {
				return base, nil, fmt.Errorf("行情源仅支持 auto / moomoo / schwab / none")
			}
			validated[k] = norm
		case "cost_basis_method":
			s, ok := v.(string)
			norm := strings.ToLower(strings.TrimSpace(s))
			if !ok || !containsStr(ValidCostBasisMethods, norm) {
				return base, nil, fmt.Errorf("成本核算法仅支持 hifo / fifo / avg")
			}
			validated[k] = norm
		case "display_timezone":
			s, ok := v.(string)
			s = strings.TrimSpace(s)
			if !ok || s == "" {
				return base, nil, fmt.Errorf("展示时区不能为空")
			}
			if _, err := time.LoadLocation(s); err != nil {
				return base, nil, fmt.Errorf("无效的 IANA 时区：%s", s)
			}
			validated[k] = s
		case "manage_mode":
			s, ok := v.(string)
			norm := strings.ToLower(strings.TrimSpace(s))
			if !ok || !containsStr(ValidManageModes, norm) {
				return base, nil, fmt.Errorf("自选同步策略仅支持 mirror / additive")
			}
			validated[k] = norm
		case "prune_scope":
			s, ok := v.(string)
			norm := strings.ToLower(strings.TrimSpace(s))
			if !ok || !containsStr(ValidPruneScopes, norm) {
				return base, nil, fmt.Errorf("清理范围仅支持 ours / all")
			}
			validated[k] = norm
		case "sync_dry_run":
			b, ok := v.(bool)
			if !ok {
				return base, nil, fmt.Errorf("%s 必须为布尔值", k)
			}
			validated[k] = b
		case "poll_seconds_market", "poll_seconds_offhours", "orders_poll_seconds",
			"quote_seconds", "reconcile_seconds", "debounce_seconds":
			iv, ok := strictInt(v)
			if !ok {
				return base, nil, fmt.Errorf("%s 必须为整数", k)
			}
			bounds := SettingsLimits[k]
			if iv < bounds.Min || iv > bounds.Max {
				return base, nil, fmt.Errorf("%s 须在 %d 至 %d 秒之间", k, bounds.Min, bounds.Max)
			}
			validated[k] = iv
		default:
			return base, nil, fmt.Errorf("不支持通过界面修改配置项：%s", k)
		}
	}

	// Phase 2: Apply atomically onto merged copy & compute minimal diff against baseline.
	merged.Moomoo.Group = validated["group"].(string)
	merged.Quotes.Provider = validated["quotes_provider"].(string)
	merged.App.DisplayTimezone = validated["display_timezone"].(string)
	merged.Ledger.CostBasisMethod = validated["cost_basis_method"].(string)
	merged.Schwab.PollSecondsMarket = validated["poll_seconds_market"].(int)
	merged.Schwab.PollSecondsOffhours = validated["poll_seconds_offhours"].(int)
	merged.Schwab.OrdersPollSeconds = validated["orders_poll_seconds"].(int)
	merged.Moomoo.QuoteSeconds = validated["quote_seconds"].(int)
	merged.Sync.ReconcileSeconds = validated["reconcile_seconds"].(int)
	merged.Sync.DebounceSeconds = validated["debounce_seconds"].(int)
	merged.Moomoo.ManageMode = validated["manage_mode"].(string)
	merged.Moomoo.PruneScope = validated["prune_scope"].(string)
	merged.Sync.DryRun = validated["sync_dry_run"].(bool)

	baseMap := HotSettingsToMap(ExtractHotSettings(base))
	diff := map[string]any{}
	for k, val := range validated {
		if baseMap[k] != val {
			diff[k] = val
		}
	}
	return merged, diff, nil
}

func strictInt(v any) (int, bool) {
	switch n := v.(type) {
	case int:
		return n, true
	case int64:
		return int(n), true
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) || math.Trunc(n) != n {
			return 0, false
		}
		return int(n), true
	default:
		return 0, false
	}
}

func containsStr(list []string, target string) bool {
	for _, s := range list {
		if s == target {
			return true
		}
	}
	return false
}
