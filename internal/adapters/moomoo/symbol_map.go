package moomoo

import (
	"strings"

	"folio/internal/domain"
)

// ToMoomoo converts a Schwab symbol (e.g. BRK-B or BRK.B) to a moomoo code (US.BRK.B),
// honoring explicit symbol_overrides first.
func ToMoomoo(symbol, marketPrefix string, overrides map[string]string) string {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym == "" {
		return ""
	}
	for k, v := range overrides {
		if strings.EqualFold(strings.TrimSpace(k), sym) && strings.TrimSpace(v) != "" {
			return strings.ToUpper(strings.TrimSpace(v))
		}
	}
	if head, tail, ok := strings.Cut(sym, "."); ok {
		if _, isPrefix := domain.MarketPrefixes[head]; isPrefix && tail != "" {
			return sym
		}
	}
	prefix := strings.ToUpper(strings.TrimSpace(marketPrefix))
	if prefix == "" {
		prefix = "US"
	}
	// Schwab sometimes formats share classes with "-" (BRK-B) or "/" (BRK/B) whereas moomoo uses "." (US.BRK.B)
	norm := strings.ReplaceAll(strings.ReplaceAll(sym, "-", "."), "/", ".")
	return prefix + "." + norm
}

// ToSchwab maps a moomoo code back to a Schwab symbol, honoring reverse symbol_overrides!
// Fixes the legacy bug where `preview_watch_diff` omitted overrides and caused infinite add/remove loops!
func ToSchwab(moomooCode string, overrides map[string]string) string {
	code := strings.ToUpper(strings.TrimSpace(moomooCode))
	if code == "" {
		return ""
	}
	for k, v := range overrides {
		if strings.EqualFold(strings.TrimSpace(v), code) && strings.TrimSpace(k) != "" {
			return strings.ToUpper(strings.TrimSpace(k))
		}
	}
	return domain.PlainCode(code)
}
