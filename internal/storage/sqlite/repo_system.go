package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"folio/internal/domain"
)

// SessionRecord represents a revocable server-side session.
type SessionRecord struct {
	ID        string
	TokenHash string
	Username  string
	UserAgent string
	IPAddr    string
	CreatedAt time.Time
	ExpiresAt time.Time
	RevokedAt string
}

func (s *Store) CreateSession(ctx context.Context, rec SessionRecord) error {
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO sessions (id, token_hash, username, user_agent, ip_addr, created_at, expires_at, revoked_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, '')
		`, rec.ID, rec.TokenHash, rec.Username, rec.UserAgent, rec.IPAddr,
			rec.CreatedAt.UTC().Format(time.RFC3339),
			rec.ExpiresAt.UTC().Format(time.RFC3339))
		if err != nil {
			return err
		}
		// Clean up expired sessions automatically
		nowISO := time.Now().UTC().Format(time.RFC3339)
		_, _ = tx.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at < ?`, nowISO)
		return nil
	})
}

func (s *Store) FindActiveSession(ctx context.Context, tokenHash string) (SessionRecord, bool, error) {
	var rec SessionRecord
	var createdS, expiresS string
	err := s.reader.QueryRowContext(ctx, `
		SELECT id, token_hash, username, user_agent, ip_addr, created_at, expires_at, revoked_at
		FROM sessions WHERE token_hash = ?
	`, tokenHash).Scan(&rec.ID, &rec.TokenHash, &rec.Username, &rec.UserAgent, &rec.IPAddr, &createdS, &expiresS, &rec.RevokedAt)
	if err == sql.ErrNoRows {
		return SessionRecord{}, false, nil
	}
	if err != nil {
		return SessionRecord{}, false, err
	}
	rec.CreatedAt, _ = time.Parse(time.RFC3339, createdS)
	rec.ExpiresAt, _ = time.Parse(time.RFC3339, expiresS)
	if rec.RevokedAt != "" || time.Now().UTC().After(rec.ExpiresAt) {
		return SessionRecord{}, false, nil
	}
	return rec, true, nil
}

func (s *Store) RevokeSession(ctx context.Context, tokenHash string) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE sessions SET revoked_at = ? WHERE token_hash = ?`, nowISO, tokenHash)
		return err
	})
}

func (s *Store) RevokeAllSessions(ctx context.Context) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE sessions SET revoked_at = ? WHERE revoked_at = ''`, nowISO)
		return err
	})
}

// Runtime settings overrides (clean dedicated table, no KV junk drawer).
func (s *Store) GetRuntimeSettings(ctx context.Context) (map[string]any, error) {
	rows, err := s.reader.QueryContext(ctx, `SELECT key, value_json FROM runtime_settings`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]any{}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		var parsed any
		if json.Unmarshal([]byte(v), &parsed) == nil {
			out[k] = parsed
		}
	}
	return out, rows.Err()
}

func (s *Store) ReplaceRuntimeSettings(ctx context.Context, overrides map[string]any) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_settings`); err != nil {
			return err
		}
		for k, v := range overrides {
			b, err := json.Marshal(v)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO runtime_settings (key, value_json, updated_at) VALUES (?, ?, ?)
			`, k, string(b), nowISO); err != nil {
				return err
			}
		}
		return nil
	})
}

// System audit events (bounded at 2,000 rows).
func (s *Store) AddSystemEvent(ctx context.Context, level, category, message string, payload map[string]any) {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	pb := "{}"
	if len(payload) > 0 {
		if b, err := json.Marshal(payload); err == nil {
			pb = string(b)
		}
	}
	_ = s.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO system_events (ts, level, category, message, payload_json)
			VALUES (?, ?, ?, ?, ?)
		`, nowISO, level, category, message, pb); err != nil {
			return err
		}
		_, _ = tx.ExecContext(ctx, `
			DELETE FROM system_events WHERE id NOT IN (SELECT id FROM system_events ORDER BY id DESC LIMIT 2000)
		`)
		return nil
	})
}

func (s *Store) ListSystemEvents(ctx context.Context, limit int) ([]domain.SystemEvent, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, ts, level, category, message, payload_json
		FROM system_events ORDER BY id DESC LIMIT ?
	`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]domain.SystemEvent, 0, limit)
	for rows.Next() {
		var e domain.SystemEvent
		var pb string
		if err := rows.Scan(&e.ID, &e.Timestamp, &e.Level, &e.Category, &e.Message, &pb); err != nil {
			return nil, err
		}
		if pb != "" && pb != "{}" {
			_ = json.Unmarshal([]byte(pb), &e.Payload)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// Insight persistent cache
func (s *Store) SaveInsightCache(ctx context.Context, key string, payload any, ttl time.Duration) error {
	now := time.Now().UTC()
	b, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	exp := ""
	if ttl > 0 {
		exp = now.Add(ttl).Format(time.RFC3339)
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO insight_cache (cache_key, payload_json, updated_at, expires_at)
			VALUES (?, ?, ?, ?)
			ON CONFLICT(cache_key) DO UPDATE SET
				payload_json = excluded.payload_json,
				updated_at = excluded.updated_at,
				expires_at = excluded.expires_at
		`, key, string(b), now.Format(time.RFC3339), exp)
		return err
	})
}

func (s *Store) LoadInsightCache(ctx context.Context, key string) (raw []byte, updatedAt time.Time, expired bool, ok bool) {
	var body, updS, expS string
	err := s.reader.QueryRowContext(ctx, `
		SELECT payload_json, updated_at, expires_at FROM insight_cache WHERE cache_key = ?
	`, key).Scan(&body, &updS, &expS)
	if err != nil {
		return nil, time.Time{}, true, false
	}
	upd, _ := time.Parse(time.RFC3339, updS)
	if expS != "" {
		if exp, err := time.Parse(time.RFC3339, expS); err == nil && time.Now().UTC().After(exp) {
			return []byte(body), upd, true, true
		}
	}
	return []byte(body), upd, false, true
}

// Encrypted broker token storage (protects single-use Schwab refresh_token across processes!)
type EncryptedBrokerToken struct {
	Broker           string
	EncryptedBlob    []byte
	AccessExpiresAt  int64
	RefreshExpiresAt int64
	UpdatedAt        string
}

func (s *Store) SaveBrokerToken(ctx context.Context, tok EncryptedBrokerToken) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO broker_tokens (broker, encrypted_blob, access_expires_at, refresh_expires_at, updated_at)
			VALUES (?, ?, ?, ?, ?)
			ON CONFLICT(broker) DO UPDATE SET
				encrypted_blob = excluded.encrypted_blob,
				access_expires_at = excluded.access_expires_at,
				refresh_expires_at = excluded.refresh_expires_at,
				updated_at = excluded.updated_at
		`, tok.Broker, tok.EncryptedBlob, tok.AccessExpiresAt, tok.RefreshExpiresAt, nowISO)
		return err
	})
}

func (s *Store) LoadBrokerToken(ctx context.Context, broker string) (EncryptedBrokerToken, bool, error) {
	var tok EncryptedBrokerToken
	err := s.reader.QueryRowContext(ctx, `
		SELECT broker, encrypted_blob, access_expires_at, refresh_expires_at, updated_at
		FROM broker_tokens WHERE broker = ?
	`, broker).Scan(&tok.Broker, &tok.EncryptedBlob, &tok.AccessExpiresAt, &tok.RefreshExpiresAt, &tok.UpdatedAt)
	if err == sql.ErrNoRows {
		return EncryptedBrokerToken{}, false, nil
	}
	if err != nil {
		return EncryptedBrokerToken{}, false, err
	}
	return tok, true, nil
}

func (s *Store) DeleteBrokerToken(ctx context.Context, broker string) error {
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM broker_tokens WHERE broker = ?`, broker)
		return err
	})
}
