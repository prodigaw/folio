package security

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"net/url"
	"strings"
	"time"
)

const (
	TOTPPeriodSeconds = 30
	TOTPDigits        = 6
)

var (
	base32NoPad   = base32.StdEncoding.WithPadding(base32.NoPadding)
	recoveryChars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" // excludes ambiguous 0/O/1/I
)

// GenerateTOTPSecret creates a 160-bit cryptographically random secret encoded in Base32 (RFC 4648, no padding).
func GenerateTOTPSecret() (string, error) {
	buf := make([]byte, 20)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate totp secret: %w", err)
	}
	return base32NoPad.EncodeToString(buf), nil
}

// BuildOTPAuthURI builds a standard otpauth://totp/ URI compatible with Google Authenticator,
// Apple Passwords, 1Password, Bitwarden, and Authy.
func BuildOTPAuthURI(issuer, account, secret string) string {
	iss := strings.TrimSpace(issuer)
	if iss == "" {
		iss = "Folio Workstation"
	}
	acc := strings.TrimSpace(account)
	if acc == "" {
		acc = "admin"
	}
	label := url.PathEscape(iss) + ":" + url.PathEscape(acc)
	q := url.Values{}
	q.Set("secret", strings.ToUpper(strings.TrimSpace(secret)))
	q.Set("issuer", iss)
	q.Set("algorithm", "SHA1")
	q.Set("digits", "6")
	q.Set("period", "30")
	return "otpauth://totp/" + label + "?" + q.Encode()
}

// TOTPCodeForStep computes the 6-digit RFC 6238 / RFC 4226 TOTP code for a given 30s counter step.
func TOTPCodeForStep(secret string, step int64) (string, error) {
	clean := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secret), " ", ""))
	key, err := base32NoPad.DecodeString(strings.TrimRight(clean, "="))
	if err != nil {
		return "", fmt.Errorf("invalid totp secret: %w", err)
	}
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(step))
	mac := hmac.New(sha1.New, key)
	_, _ = mac.Write(msg[:])
	sum := mac.Sum(nil)

	offset := sum[len(sum)-1] & 0x0f
	binCode := (uint32(sum[offset]&0x7f) << 24) |
		(uint32(sum[offset+1]) << 16) |
		(uint32(sum[offset+2]) << 8) |
		uint32(sum[offset+3])
	otp := binCode % 1_000_000
	return fmt.Sprintf("%06d", otp), nil
}

// TOTPCode computes the 6-digit TOTP code at the specified timestamp.
func TOTPCode(secret string, at time.Time) (string, error) {
	return TOTPCodeForStep(secret, at.UTC().Unix()/TOTPPeriodSeconds)
}

// VerifyTOTP checks a 6-digit user-supplied TOTP code against now +/- skewSteps using constant-time comparison.
// Returns the matched time step (for single-use replay prevention) and true on success.
func VerifyTOTP(secret, rawCode string, now time.Time, skewSteps int) (int64, bool) {
	code := normalizeDigits(rawCode)
	if len(code) != TOTPDigits {
		return 0, false
	}
	if skewSteps < 0 {
		skewSteps = 0
	}
	curStep := now.UTC().Unix() / TOTPPeriodSeconds
	var matchedStep int64
	matched := false
	for delta := -skewSteps; delta <= skewSteps; delta++ {
		step := curStep + int64(delta)
		if step < 0 {
			continue
		}
		expected, err := TOTPCodeForStep(secret, step)
		if err != nil {
			return 0, false
		}
		if subtle.ConstantTimeCompare([]byte(code), []byte(expected)) == 1 {
			matchedStep = step
			matched = true
		}
	}
	return matchedStep, matched
}

// GenerateRecoveryCodes generates count 12-char one-time backup codes (XXXX-XXXX-XXXX) and salted hashes.
func GenerateRecoveryCodes(count int) (plain []string, hashes []string, err error) {
	if count <= 0 {
		count = 8
	}
	plain = make([]string, 0, count)
	hashes = make([]string, 0, count)
	buf := make([]byte, 12)
	nChars := byte(len(recoveryChars))
	for i := 0; i < count; i++ {
		if _, err = rand.Read(buf); err != nil {
			return nil, nil, fmt.Errorf("generate recovery code: %w", err)
		}
		var sb strings.Builder
		sb.Grow(14)
		for j, b := range buf {
			if j == 4 || j == 8 {
				sb.WriteByte('-')
			}
			sb.WriteByte(recoveryChars[int(b%nChars)])
		}
		code := sb.String()
		salt, err := RandomTokenHex(8)
		if err != nil {
			return nil, nil, fmt.Errorf("generate recovery code salt: %w", err)
		}
		norm := normalizeRecoveryCode(code)
		plain = append(plain, code)
		hashes = append(hashes, "v2$"+salt+"$"+HashToken(salt+":"+norm))
	}
	return plain, hashes, nil
}

// VerifyAndConsumeRecoveryCode verifies rawInput against stored recovery hashes (v2 salted or legacy 8-char SHA-256)
// in constant time and returns the remaining unused hashes if a match is found.
func VerifyAndConsumeRecoveryCode(hashes []string, rawInput string) ([]string, bool) {
	norm := normalizeRecoveryCode(rawInput)
	if len(norm) != 8 && len(norm) != 12 {
		return hashes, false
	}
	legacyCand := []byte(HashToken(norm))
	matchIdx := -1
	for i, h := range hashes {
		if strings.HasPrefix(h, "v2$") {
			parts := strings.Split(h, "$")
			if len(parts) == 3 {
				cand := []byte(HashToken(parts[1] + ":" + norm))
				if subtle.ConstantTimeCompare(cand, []byte(parts[2])) == 1 {
					matchIdx = i
				}
			}
			continue
		}
		if len(norm) == 8 && subtle.ConstantTimeCompare(legacyCand, []byte(h)) == 1 {
			matchIdx = i
		}
	}
	if matchIdx < 0 {
		return hashes, false
	}
	rem := make([]string, 0, len(hashes)-1)
	rem = append(rem, hashes[:matchIdx]...)
	rem = append(rem, hashes[matchIdx+1:]...)
	return rem, true
}

func normalizeDigits(s string) string {
	var sb strings.Builder
	sb.Grow(len(s))
	for _, r := range s {
		if r >= '0' && r <= '9' {
			sb.WriteRune(r)
		} else if r == ' ' || r == '-' {
			continue
		} else {
			return ""
		}
	}
	return sb.String()
}

func normalizeRecoveryCode(s string) string {
	up := strings.ToUpper(strings.TrimSpace(s))
	up = strings.ReplaceAll(up, "-", "")
	up = strings.ReplaceAll(up, " ", "")
	return up
}
