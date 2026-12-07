package alerts

import (
	"context"
	"errors"
	"math"
	"net/url"
	"strings"
	"testing"

	"folio/internal/app/metrics"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

func TestMarginBufferBelowTriggersOnZeroNegativeAndCall(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	svc := NewService(st, nil, metrics.New())

	cases := []struct {
		name   string
		ruleID string
		margin domain.MarginSnapshot
	}{
		{
			name:   "zero cushion triggers when maintenance req positive",
			ruleID: "alt_zero",
			margin: domain.MarginSnapshot{
				AccountID:      "schwab-1",
				AccountLabel:   "…4402",
				Broker:         "schwab",
				MaintenanceReq: 1000,
				CushionPct:     0,
			},
		},
		{
			name:   "negative cushion triggers when maintenance req positive",
			ruleID: "alt_neg",
			margin: domain.MarginSnapshot{
				AccountID:      "schwab-1",
				AccountLabel:   "…4402",
				Broker:         "schwab",
				MaintenanceReq: 1000,
				CushionPct:     -5.0,
			},
		},
		{
			name:   "is_in_call triggers even when cushion exceeds threshold",
			ruleID: "alt_call",
			margin: domain.MarginSnapshot{
				AccountID:      "schwab-1",
				AccountLabel:   "…4402",
				Broker:         "schwab",
				MaintenanceReq: 1000,
				CushionPct:     50.0,
				IsInCall:       true,
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := st.UpsertAlertRule(ctx, sqlite.AlertRuleRecord{
				ID:          tc.ruleID,
				Kind:        "MARGIN_BUFFER_BELOW",
				Threshold:   20,
				Channel:     "in_app",
				Enabled:     true,
				CooldownSec: 1800,
			}); err != nil {
				t.Fatal(err)
			}
			defer func() { _ = svc.DeleteRule(ctx, tc.ruleID) }()

			events, err := svc.Evaluate(ctx, domain.PortfolioSummary{}, nil, []domain.MarginSnapshot{tc.margin})
			if err != nil {
				t.Fatal(err)
			}
			if len(events) != 1 {
				t.Fatalf("expected 1 alert event, got %d (%+v)", len(events), events)
			}
			if !strings.Contains(events[0].Message, "…4402") {
				t.Fatalf("expected masked account label in alert message, got %q", events[0].Message)
			}
		})
	}
}

func TestWebhookMaskingAndSanitizeErr(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	svc := NewService(st, nil, metrics.New())
	rawURL := "https://api.telegram.org/bot123456:SUPERSECRET/sendMessage"

	// Without KeyRing attached, persisting a non-empty webhook URL must fail closed (no plaintext storage).
	if _, err := svc.SaveRule(ctx, sqlite.AlertRuleRecord{
		Symbol:      "NVDA",
		Kind:        "PRICE_ABOVE",
		Threshold:   200,
		Channel:     "telegram",
		WebhookURL:  rawURL,
		Enabled:     true,
		CooldownSec: 1800,
	}); err == nil {
		t.Fatalf("expected SaveRule to reject plaintext webhook persistence when KeyRing is nil")
	}

	svc.AttachKeyRing(security.NewEphemeralKeyRing())

	saved, err := svc.SaveRule(ctx, sqlite.AlertRuleRecord{
		Symbol:      "NVDA",
		Kind:        "PRICE_ABOVE",
		Threshold:   200,
		Channel:     "telegram",
		WebhookURL:  rawURL,
		Enabled:     true,
		CooldownSec: 1800,
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(saved.WebhookURL, "SUPERSECRET") || saved.WebhookURL != "https://api.telegram.org/••••" {
		t.Fatalf("expected masked webhook URL on SaveRule, got %q", saved.WebhookURL)
	}

	rules, err := svc.ListRules(ctx, false)
	if err != nil || len(rules) != 1 {
		t.Fatalf("ListRules failed: rules=%+v err=%v", rules, err)
	}
	if strings.Contains(rules[0].WebhookURL, "SUPERSECRET") || rules[0].WebhookURL != "https://api.telegram.org/••••" {
		t.Fatalf("expected masked webhook URL on ListRules, got %q", rules[0].WebhookURL)
	}

	// Updating threshold with the masked URL returned to UI must preserve the raw URL in SQLite.
	updated, err := svc.SaveRule(ctx, sqlite.AlertRuleRecord{
		ID:          saved.ID,
		Symbol:      "NVDA",
		Kind:        "PRICE_ABOVE",
		Threshold:   220,
		Channel:     "telegram",
		WebhookURL:  rules[0].WebhookURL,
		Enabled:     true,
		CooldownSec: 1800,
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated.WebhookURL != "https://api.telegram.org/••••" {
		t.Fatalf("expected masked URL after round-trip update, got %q", updated.WebhookURL)
	}

	stored, err := st.ListAlertRules(ctx)
	if err != nil || len(stored) != 1 {
		t.Fatalf("store.ListAlertRules failed: %v", err)
	}
	if strings.Contains(stored[0].WebhookURL, "SUPERSECRET") || !strings.HasPrefix(stored[0].WebhookURL, webhookEncPrefix) {
		t.Fatalf("expected encrypted webhook URL in SQLite, got %q", stored[0].WebhookURL)
	}
	dec, err := svc.decryptWebhookURL(stored[0].WebhookURL)
	if err != nil || dec != rawURL {
		t.Fatalf("expected round-trip decrypted webhook URL %q, got %q (err=%v)", rawURL, dec, err)
	}

	sanitized := sanitizeWebhookErr(&url.Error{
		Op:  "Post",
		URL: rawURL,
		Err: errors.New("dial tcp timeout"),
	})
	if strings.Contains(sanitized, "SUPERSECRET") || !strings.Contains(sanitized, "dial tcp timeout") {
		t.Fatalf("sanitizeWebhookErr leaked secret or dropped cause: %q", sanitized)
	}
}

func TestWebhookEncryptionAtRestAndValidation(t *testing.T) {
	ctx := context.Background()
	st, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	svc := NewService(st, nil, metrics.New())
	svc.AttachKeyRing(security.NewEphemeralKeyRing())

	rawURL := "https://api.telegram.org/bot999:TOP_SECRET_BOT_KEY/sendMessage"
	saved, err := svc.SaveRule(ctx, sqlite.AlertRuleRecord{
		Symbol:      "AAPL",
		Kind:        "PRICE_BELOW",
		Threshold:   180,
		Channel:     "telegram",
		WebhookURL:  rawURL,
		Enabled:     true,
		CooldownSec: 600,
	})
	if err != nil {
		t.Fatalf("SaveRule failed: %v", err)
	}
	if saved.WebhookURL != "https://api.telegram.org/••••" {
		t.Fatalf("expected masked URL returned, got %q", saved.WebhookURL)
	}

	// Verify SQLite row stores AES-256-GCM ciphertext, NOT plaintext secret!
	rawRows, err := st.ListAlertRules(ctx)
	if err != nil || len(rawRows) != 1 {
		t.Fatalf("ListAlertRules failed: %v", err)
	}
	if !strings.HasPrefix(rawRows[0].WebhookURL, webhookEncPrefix) || strings.Contains(rawRows[0].WebhookURL, "TOP_SECRET_BOT_KEY") {
		t.Fatalf("webhook URL was not encrypted at rest in SQLite: %q", rawRows[0].WebhookURL)
	}

	// Verify round-trip masked update preserves encrypted secret and decrypts identically.
	if _, err := svc.SaveRule(ctx, sqlite.AlertRuleRecord{
		ID:          saved.ID,
		Symbol:      "AAPL",
		Kind:        "PRICE_BELOW",
		Threshold:   175,
		Channel:     "telegram",
		WebhookURL:  "https://api.telegram.org/••••",
		Enabled:     true,
		CooldownSec: 600,
	}); err != nil {
		t.Fatalf("SaveRule masked update failed: %v", err)
	}
	rawRows2, _ := st.ListAlertRules(ctx)
	dec, err := svc.decryptWebhookURL(rawRows2[0].WebhookURL)
	if err != nil || dec != rawURL {
		t.Fatalf("decryptWebhookURL mismatch: got %q err=%v", dec, err)
	}

	// Verify NaN threshold and invalid symbol are rejected.
	if _, err := svc.SaveRule(ctx, sqlite.AlertRuleRecord{
		Symbol:    "AAPL",
		Kind:      "PRICE_ABOVE",
		Threshold: math.NaN(),
		Channel:   "in_app",
	}); err == nil {
		t.Fatal("expected NaN threshold to be rejected")
	}
	if _, err := svc.SaveRule(ctx, sqlite.AlertRuleRecord{
		Symbol:    "INVALID SYMBOL!!",
		Kind:      "PRICE_ABOVE",
		Threshold: 100,
		Channel:   "in_app",
	}); err == nil {
		t.Fatal("expected invalid symbol to be rejected")
	}
}
