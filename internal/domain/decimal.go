package domain

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"

	"github.com/shopspring/decimal"
)

var (
	Zero    = decimal.Zero
	Hundred = decimal.NewFromInt(100)
)

// ParseDecimal cleans financial formatting (currency symbols, commas, NBSP,
// Unicode minus, accounting parentheses "(123.45)" -> "-123.45") and rejects NaN/Inf.
func ParseDecimal(raw any) (decimal.Decimal, bool) {
	if raw == nil {
		return Zero, false
	}
	switch v := raw.(type) {
	case decimal.Decimal:
		return v, true
	case int:
		return decimal.NewFromInt(int64(v)), true
	case int64:
		return decimal.NewFromInt(v), true
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return Zero, false
		}
		return decimal.NewFromFloat(v), true
	case json.Number:
		return parseDecimalString(string(v))
	case string:
		return parseDecimalString(v)
	default:
		return parseDecimalString(fmt.Sprint(v))
	}
}

func isPlainASCIINumber(s string) bool {
	if len(s) == 0 {
		return false
	}
	hasDigit := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= '0' && c <= '9' {
			hasDigit = true
			continue
		}
		switch c {
		case '.', '+', '-', 'e', 'E':
		default:
			return false
		}
	}
	return hasDigit
}

func parseDecimalString(s string) (decimal.Decimal, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return Zero, false
	}
	// Fast zero-cleaning path for normalized ASCII decimal strings (SQLite rows, JSON numbers).
	if isPlainASCIINumber(s) {
		d, err := decimal.NewFromString(s)
		if err != nil {
			return Zero, false
		}
		return d, true
	}
	if s == "--" || s == "-" || strings.EqualFold(s, "n/a") || strings.EqualFold(s, "nan") || strings.EqualFold(s, "null") {
		return Zero, false
	}
	// Strip NBSP and BOM
	s = strings.ReplaceAll(s, "\u00a0", "")
	s = strings.ReplaceAll(s, "\ufeff", "")
	s = strings.ReplaceAll(s, " ", "")
	// Replace Unicode minus signs
	s = strings.ReplaceAll(s, "−", "-")
	s = strings.ReplaceAll(s, "–", "-")

	negative := false
	if strings.HasPrefix(s, "(") && strings.HasSuffix(s, ")") && len(s) > 2 {
		negative = true
		s = s[1 : len(s)-1]
	}

	// Remove currency prefixes (multi-character first) and percent / commas
	for _, sym := range []string{"US$", "HK$", "CN¥", "RMB", "$", "¥", "€", "£", ","} {
		s = strings.ReplaceAll(s, sym, "")
	}
	s = strings.TrimSuffix(s, "%")

	low := strings.ToLower(s)
	if low == "" || strings.Contains(low, "nan") || strings.Contains(low, "inf") {
		return Zero, false
	}

	d, err := decimal.NewFromString(s)
	if err != nil {
		return Zero, false
	}
	if negative && d.GreaterThan(Zero) {
		d = d.Neg()
	}
	return d, true
}

// D parses a financial value and returns Zero on invalid input.
func D(raw any) decimal.Decimal {
	d, ok := ParseDecimal(raw)
	if !ok {
		return Zero
	}
	return d
}

// Q2 rounds half-up to 2 decimal places (currency amounts).
func Q2(d decimal.Decimal) decimal.Decimal {
	return d.Round(2)
}

// Q4 rounds half-up to 4 decimal places (shares, avg cost).
func Q4(d decimal.Decimal) decimal.Decimal {
	return d.Round(4)
}

// Q6 rounds half-up to 6 decimal places (sub-dollar quotes without truncation).
func Q6(d decimal.Decimal) decimal.Decimal {
	return d.Round(6)
}

// FmtQty formats share quantity up to 4 decimals without trailing zeros or "-0".
func FmtQty(d decimal.Decimal) string {
	r := Q4(d)
	if r.IsZero() {
		return "0"
	}
	s := r.StringFixed(4)
	s = strings.TrimRight(s, "0")
	s = strings.TrimRight(s, ".")
	if s == "-0" || s == "" {
		return "0"
	}
	return s
}

// FmtPrice formats a price respecting US tick precision (>= $1 -> 2dp, < $1 -> 4dp).
func FmtPrice(d decimal.Decimal) string {
	if d.Abs().GreaterThanOrEqual(decimal.NewFromInt(1)) {
		return d.Round(2).StringFixed(2)
	}
	return d.Round(4).StringFixed(4)
}

// Float64Ptr converts a *decimal.Decimal to *float64 with given decimal places.
func Float64Ptr(d *decimal.Decimal, places int32) *float64 {
	if d == nil {
		return nil
	}
	f, _ := d.Round(places).Float64()
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return nil
	}
	return &f
}

// Float64 converts a decimal.Decimal to float64 rounded to given places.
func Float64(d decimal.Decimal, places int32) float64 {
	f, _ := d.Round(places).Float64()
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0
	}
	return f
}
