package sqlite

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

// AlertRuleRecord stores a user-configured real-time price/portfolio/margin alert rule.
type AlertRuleRecord struct {
	ID              string  `json:"id"`
	Symbol          string  `json:"symbol"`
	Kind            string  `json:"kind"` // PRICE_ABOVE | PRICE_BELOW | DAY_CHG_ABOVE | DAY_CHG_BELOW | DRAWDOWN_EXCEEDS | MARGIN_BUFFER_BELOW
	Threshold       float64 `json:"threshold"`
	Channel         string  `json:"channel"` // in_app | webhook | telegram | bark
	WebhookURL      string  `json:"webhook_url,omitempty"`
	Note            string  `json:"note,omitempty"`
	Enabled         bool    `json:"enabled"`
	CooldownSec     int     `json:"cooldown_sec"`
	LastTriggeredAt string  `json:"last_triggered_at,omitempty"`
	CreatedAt       string  `json:"created_at"`
	UpdatedAt       string  `json:"updated_at"`
}

// AlertEventRecord stores an audit log of a triggered alert notification.
type AlertEventRecord struct {
	ID             int64   `json:"id"`
	RuleID         string  `json:"rule_id"`
	Symbol         string  `json:"symbol"`
	Kind           string  `json:"kind"`
	Message        string  `json:"message"`
	TriggeredValue float64 `json:"triggered_value"`
	Delivered      bool    `json:"delivered"`
	Error          string  `json:"error,omitempty"`
	CreatedAt      string  `json:"created_at"`
}

// --- Cloud-Synced Workspace Layouts ---

func (s *Store) GetWorkspaceLayout(ctx context.Context, key string) (string, string, bool, error) {
	if strings.TrimSpace(key) == "" {
		key = "default"
	}
	var raw, upd string
	err := s.reader.QueryRowContext(ctx, `
		SELECT layout_json, updated_at FROM user_workspace_layouts WHERE layout_key = ?
	`, key).Scan(&raw, &upd)
	if err == sql.ErrNoRows {
		return "", "", false, nil
	}
	if err != nil {
		return "", "", false, err
	}
	return raw, upd, true, nil
}

func (s *Store) SaveWorkspaceLayout(ctx context.Context, key, layoutJSON string) (string, error) {
	if strings.TrimSpace(key) == "" {
		key = "default"
	}
	nowISO := time.Now().UTC().Format(time.RFC3339)
	err := s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO user_workspace_layouts (layout_key, layout_json, updated_at)
			VALUES (?, ?, ?)
			ON CONFLICT(layout_key) DO UPDATE SET
				layout_json = excluded.layout_json,
				updated_at = excluded.updated_at
		`, key, layoutJSON, nowISO)
		return err
	})
	return nowISO, err
}

// --- Alert Rules & History ---

func (s *Store) ListAlertRules(ctx context.Context) ([]AlertRuleRecord, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, symbol, kind, threshold, channel, webhook_url, note, enabled, cooldown_sec, last_triggered_at, created_at, updated_at
		FROM alert_rules ORDER BY created_at DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]AlertRuleRecord, 0)
	for rows.Next() {
		var r AlertRuleRecord
		var en int
		if err := rows.Scan(&r.ID, &r.Symbol, &r.Kind, &r.Threshold, &r.Channel, &r.WebhookURL, &r.Note, &en, &r.CooldownSec, &r.LastTriggeredAt, &r.CreatedAt, &r.UpdatedAt); err != nil {
			return nil, err
		}
		r.Enabled = en != 0
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) UpsertAlertRule(ctx context.Context, r AlertRuleRecord) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	if r.CreatedAt == "" {
		r.CreatedAt = nowISO
	}
	r.UpdatedAt = nowISO
	if r.CooldownSec <= 0 {
		r.CooldownSec = 1800
	}
	en := 0
	if r.Enabled {
		en = 1
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO alert_rules
				(id, symbol, kind, threshold, channel, webhook_url, note, enabled, cooldown_sec, last_triggered_at, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				symbol = excluded.symbol,
				kind = excluded.kind,
				threshold = excluded.threshold,
				channel = excluded.channel,
				webhook_url = excluded.webhook_url,
				note = excluded.note,
				enabled = excluded.enabled,
				cooldown_sec = excluded.cooldown_sec,
				updated_at = excluded.updated_at
		`, r.ID, strings.ToUpper(strings.TrimSpace(r.Symbol)), strings.ToUpper(strings.TrimSpace(r.Kind)),
			r.Threshold, r.Channel, r.WebhookURL, r.Note, en, r.CooldownSec, r.LastTriggeredAt, r.CreatedAt, r.UpdatedAt)
		return err
	})
}

func (s *Store) DeleteAlertRule(ctx context.Context, id string) error {
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM alert_rules WHERE id = ?`, id)
		return err
	})
}

func (s *Store) MarkAlertTriggered(ctx context.Context, ruleID, tsISO string) error {
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE alert_rules SET last_triggered_at = ?, updated_at = ? WHERE id = ?`, tsISO, tsISO, ruleID)
		return err
	})
}

// HasEnabledAlertRules reports quickly whether at least one alert rule is currently enabled.
func (s *Store) HasEnabledAlertRules(ctx context.Context) (bool, error) {
	var exists int
	err := s.reader.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM alert_rules WHERE enabled = 1)`).Scan(&exists)
	return exists != 0, err
}

func (s *Store) RecordAlertEvent(ctx context.Context, ev AlertEventRecord) error {
	_, err := s.RecordAlertEventReturningID(ctx, ev)
	return err
}

func (s *Store) RecordAlertEventReturningID(ctx context.Context, ev AlertEventRecord) (int64, error) {
	if ev.CreatedAt == "" {
		ev.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	deliv := 0
	if ev.Delivered {
		deliv = 1
	}
	var id int64
	err := s.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			INSERT INTO alert_events (rule_id, symbol, kind, message, triggered_value, delivered, error, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`, ev.RuleID, ev.Symbol, ev.Kind, ev.Message, ev.TriggeredValue, deliv, ev.Error, ev.CreatedAt)
		if err != nil {
			return err
		}
		if lastID, idErr := res.LastInsertId(); idErr == nil {
			id = lastID
		}
		return nil
	})
	return id, err
}

func (s *Store) UpdateAlertEventDelivery(ctx context.Context, id int64, delivered bool, errMsg string) error {
	if id <= 0 {
		return nil
	}
	deliv := 0
	if delivered {
		deliv = 1
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			UPDATE alert_events SET delivered = ?, error = ? WHERE id = ?
		`, deliv, errMsg, id)
		return err
	})
}

func (s *Store) ListAlertEvents(ctx context.Context, limit int) ([]AlertEventRecord, error) {
	if limit <= 0 || limit > 200 {
		limit = 40
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, rule_id, symbol, kind, message, triggered_value, delivered, error, created_at
		FROM alert_events ORDER BY id DESC LIMIT ?
	`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]AlertEventRecord, 0, limit)
	for rows.Next() {
		var ev AlertEventRecord
		var deliv int
		if err := rows.Scan(&ev.ID, &ev.RuleID, &ev.Symbol, &ev.Kind, &ev.Message, &ev.TriggeredValue, &deliv, &ev.Error, &ev.CreatedAt); err != nil {
			return nil, err
		}
		ev.Delivered = deliv != 0
		out = append(out, ev)
	}
	return out, rows.Err()
}

// --- Periodic Database Housekeeping (P1 Storage Hygiene) ---

type HousekeepingStats struct {
	ExpiredResearch int64 `json:"expired_research"`
	ExpiredInsights int64 `json:"expired_insights"`
	ExpiredSessions int64 `json:"expired_sessions"`
	OldAuditEvents  int64 `json:"old_audit_events"`
	StaleQuotes     int64 `json:"stale_quotes"`
}

func (s *Store) PurgeExpiredCaches(ctx context.Context) (HousekeepingStats, error) {
	now := time.Now().UTC()
	nowISO := now.Format(time.RFC3339)
	revokedCutoff := now.Add(-7 * 24 * time.Hour).Format(time.RFC3339)
	quoteCutoff := now.Add(-30 * 24 * time.Hour).Format(time.RFC3339)
	var st HousekeepingStats

	err := s.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `DELETE FROM research_cache WHERE expires_at <> '' AND expires_at < ?`, nowISO)
		if err != nil {
			return fmt.Errorf("purge research_cache: %w", err)
		}
		st.ExpiredResearch, _ = res.RowsAffected()

		res, err = tx.ExecContext(ctx, `DELETE FROM insight_cache WHERE expires_at <> '' AND expires_at < ?`, nowISO)
		if err != nil {
			return fmt.Errorf("purge insight_cache: %w", err)
		}
		st.ExpiredInsights, _ = res.RowsAffected()

		res, err = tx.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at < ?`, nowISO)
		if err != nil {
			return fmt.Errorf("purge expired sessions: %w", err)
		}
		nExp, _ := res.RowsAffected()
		res, err = tx.ExecContext(ctx, `DELETE FROM sessions WHERE revoked_at <> '' AND revoked_at < ?`, revokedCutoff)
		if err != nil {
			return fmt.Errorf("purge revoked sessions: %w", err)
		}
		nRev, _ := res.RowsAffected()
		st.ExpiredSessions = nExp + nRev

		res, err = tx.ExecContext(ctx, `
			DELETE FROM order_audit_events
			WHERE id < COALESCE((SELECT id FROM order_audit_events ORDER BY id DESC LIMIT 1 OFFSET 1999), 0)
		`)
		if err != nil {
			return fmt.Errorf("purge order_audit_events: %w", err)
		}
		st.OldAuditEvents, _ = res.RowsAffected()

		res, err = tx.ExecContext(ctx, `
			DELETE FROM quotes
			WHERE as_of <> '' AND as_of < ?
			  AND symbol NOT IN (SELECT DISTINCT symbol FROM account_positions)
			  AND symbol NOT IN ('SPY','QQQ','DIA','IWM','$SPX','$NDX','$VIX','^GSPC','^NDX','^VIX')
		`, quoteCutoff)
		if err != nil {
			return fmt.Errorf("purge stale quotes: %w", err)
		}
		st.StaleQuotes, _ = res.RowsAffected()

		// Periodic bounded-table pruning using primary-key threshold deletes (indexed O(log N) lookup).
		_, _ = tx.ExecContext(ctx, `
			DELETE FROM cash_ledger
			WHERE flow_type = 'snapshot'
			  AND id < COALESCE((SELECT id FROM cash_ledger WHERE flow_type = 'snapshot' ORDER BY id DESC LIMIT 1 OFFSET 499), 0)
		`)
		_, _ = tx.ExecContext(ctx, `
			DELETE FROM system_events
			WHERE id < COALESCE((SELECT id FROM system_events ORDER BY id DESC LIMIT 1 OFFSET 1999), 0)
		`)
		_, _ = tx.ExecContext(ctx, `
			DELETE FROM alert_events
			WHERE id < COALESCE((SELECT id FROM alert_events ORDER BY id DESC LIMIT 1 OFFSET 499), 0)
		`)
		_, _ = tx.ExecContext(ctx, `DELETE FROM seen_fills WHERE order_id NOT IN (SELECT order_id FROM seen_fills ORDER BY updated_at DESC LIMIT 2000)`)

		// Intraday equity snapshot 40-day retention pruning (moved out of 20s hot write path)
		cutoffIntraday := now.Unix() - 40*86400
		_, _ = tx.ExecContext(ctx, `DELETE FROM equity_snapshots WHERE granularity = 'intraday' AND ts < ?`, cutoffIntraday)

		// Evict oldest symbols from kline_daily_cache when exceeding 120 symbols (indexed on (symbol, updated_at DESC))
		const maxCachedKlineSymbols = 120
		if kRows, kErr := tx.QueryContext(ctx, `
			SELECT symbol
			FROM kline_daily_cache
			GROUP BY symbol
			ORDER BY MAX(updated_at) DESC
			LIMIT -1 OFFSET ?
		`, maxCachedKlineSymbols); kErr == nil {
			var staleSyms []string
			for kRows.Next() {
				var oldSym string
				if kRows.Scan(&oldSym) == nil && oldSym != "" {
					staleSyms = append(staleSyms, oldSym)
				}
			}
			rErr := kRows.Err()
			kRows.Close()
			if rErr == nil {
				for _, oldSym := range staleSyms {
					_, _ = tx.ExecContext(ctx, `DELETE FROM kline_daily_cache WHERE symbol = ?`, oldSym)
				}
			}
		}

		if _, err := tx.ExecContext(ctx, `PRAGMA optimize`); err != nil {
			return fmt.Errorf("pragma optimize: %w", err)
		}
		return nil
	})
	if err == nil && s.writer != nil && s.path != ":memory:" {
		if lockErr := s.lockWrite(ctx); lockErr == nil {
			_, _ = s.writer.ExecContext(ctx, `PRAGMA incremental_vacuum(200)`)
			s.unlockWrite()
		}
	}
	return st, err
}
