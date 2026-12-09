package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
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

func (s *Store) RevokeOtherSessions(ctx context.Context, keepTokenHash string) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE sessions SET revoked_at = ? WHERE revoked_at = '' AND token_hash != ?`, nowISO, keepTokenHash)
		return err
	})
}

// AuthMFARecord stores encrypted TOTP secret and hashed recovery codes per owner account.
type AuthMFARecord struct {
	Username       string
	Method         string
	Enabled        bool
	SecretEnc      []byte
	RecoveryHashes []string
	LastUsedStep   int64
	CreatedAt      string
	UpdatedAt      string
}

func (s *Store) GetAuthMFA(ctx context.Context, username string) (AuthMFARecord, bool, error) {
	var rec AuthMFARecord
	var enabledInt int
	var recoveryJSON string
	err := s.reader.QueryRowContext(ctx, `
		SELECT username, method, enabled, secret_enc, recovery_hashes_json, last_used_step, created_at, updated_at
		FROM auth_mfa WHERE LOWER(username) = LOWER(?)
	`, strings.TrimSpace(username)).Scan(&rec.Username, &rec.Method, &enabledInt, &rec.SecretEnc, &recoveryJSON, &rec.LastUsedStep, &rec.CreatedAt, &rec.UpdatedAt)
	if err == sql.ErrNoRows {
		return AuthMFARecord{}, false, nil
	}
	if err != nil {
		return AuthMFARecord{}, false, err
	}
	rec.Enabled = enabledInt != 0
	if recoveryJSON != "" {
		_ = json.Unmarshal([]byte(recoveryJSON), &rec.RecoveryHashes)
	}
	return rec, true, nil
}

func (s *Store) UpsertAuthMFA(ctx context.Context, rec AuthMFARecord) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	normUser := strings.ToLower(strings.TrimSpace(rec.Username))
	if normUser == "" {
		normUser = strings.TrimSpace(rec.Username)
	}
	if rec.Method == "" {
		rec.Method = "totp"
	}
	if rec.CreatedAt == "" {
		rec.CreatedAt = nowISO
	}
	rec.UpdatedAt = nowISO
	hashes := rec.RecoveryHashes
	if hashes == nil {
		hashes = []string{}
	}
	hb, err := json.Marshal(hashes)
	if err != nil {
		return err
	}
	enabledInt := 0
	if rec.Enabled {
		enabledInt = 1
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM auth_mfa WHERE LOWER(username) = LOWER(?) AND username <> ?`, normUser, normUser); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO auth_mfa (username, method, enabled, secret_enc, recovery_hashes_json, last_used_step, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(username) DO UPDATE SET
				method = excluded.method,
				enabled = excluded.enabled,
				secret_enc = excluded.secret_enc,
				recovery_hashes_json = excluded.recovery_hashes_json,
				last_used_step = excluded.last_used_step,
				updated_at = excluded.updated_at
		`, normUser, rec.Method, enabledInt, rec.SecretEnc, string(hb), rec.LastUsedStep, rec.CreatedAt, rec.UpdatedAt)
		return err
	})
}

// ConsumeAuthMFAStep atomically claims a TOTP step if and only if step > last_used_step (replay protection).
func (s *Store) ConsumeAuthMFAStep(ctx context.Context, username string, step int64) (bool, error) {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	var claimed bool
	err := s.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			UPDATE auth_mfa
			SET last_used_step = ?, updated_at = ?
			WHERE LOWER(username) = LOWER(?) AND enabled = 1 AND last_used_step < ?
		`, step, nowISO, strings.TrimSpace(username), step)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		claimed = n > 0
		return nil
	})
	return claimed, err
}

// ConsumeAuthMFARecoveryCode atomically verifies and removes one recovery code inside a single writer transaction.
func (s *Store) ConsumeAuthMFARecoveryCode(ctx context.Context, username, rawCode string, verify func([]string, string) ([]string, bool)) (bool, int, error) {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	var used bool
	var remCount int
	err := s.WithTx(ctx, func(tx *sql.Tx) error {
		var enabledInt int
		var recoveryJSON string
		err := tx.QueryRowContext(ctx, `
			SELECT enabled, recovery_hashes_json
			FROM auth_mfa WHERE LOWER(username) = LOWER(?)
		`, strings.TrimSpace(username)).Scan(&enabledInt, &recoveryJSON)
		if err == sql.ErrNoRows || enabledInt == 0 {
			return nil
		}
		if err != nil {
			return err
		}
		var hashes []string
		if recoveryJSON != "" {
			_ = json.Unmarshal([]byte(recoveryJSON), &hashes)
		}
		remCount = len(hashes)
		if len(hashes) == 0 {
			return nil
		}
		rem, ok := verify(hashes, rawCode)
		if !ok {
			return nil
		}
		if rem == nil {
			rem = []string{}
		}
		hb, err := json.Marshal(rem)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE auth_mfa SET recovery_hashes_json = ?, updated_at = ?
			WHERE LOWER(username) = LOWER(?)
		`, string(hb), nowISO, strings.TrimSpace(username)); err != nil {
			return err
		}
		used = true
		remCount = len(rem)
		return nil
	})
	return used, remCount, err
}

func (s *Store) UpdateAuthMFARecoveryHashes(ctx context.Context, username string, hashes []string) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	if hashes == nil {
		hashes = []string{}
	}
	hb, err := json.Marshal(hashes)
	if err != nil {
		return err
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE auth_mfa SET recovery_hashes_json = ?, updated_at = ? WHERE LOWER(username) = LOWER(?)`, string(hb), nowISO, strings.TrimSpace(username))
		return err
	})
}

func (s *Store) DeleteAuthMFA(ctx context.Context, username string) error {
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM auth_mfa WHERE LOWER(username) = LOWER(?)`, strings.TrimSpace(username))
		return err
	})
}

// Runtime settings overrides (clean dedicated table, no KV junk drawer).
func (s *Store) GetRuntimeSettings(ctx context.Context) (map[string]any, error) {
	rows, err := s.reader.QueryContext(ctx, `SELECT key, value_json FROM runtime_settings WHERE key NOT LIKE '\_%' ESCAPE '\'`)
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
		if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_settings WHERE key NOT LIKE '\_%' ESCAPE '\'`); err != nil {
			return err
		}
		for k, v := range overrides {
			if strings.HasPrefix(k, "_") {
				continue
			}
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

func (s *Store) GetSystemMeta(ctx context.Context, key string) (string, bool, error) {
	metaKey := "_" + strings.TrimPrefix(strings.TrimSpace(key), "_")
	var v string
	err := s.reader.QueryRowContext(ctx, `SELECT value_json FROM runtime_settings WHERE key = ?`, metaKey).Scan(&v)
	if err == sql.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	var str string
	if json.Unmarshal([]byte(v), &str) == nil {
		return str, true, nil
	}
	return v, true, nil
}

func (s *Store) SetSystemMeta(ctx context.Context, key, val string) error {
	metaKey := "_" + strings.TrimPrefix(strings.TrimSpace(key), "_")
	nowISO := time.Now().UTC().Format(time.RFC3339)
	b, err := json.Marshal(val)
	if err != nil {
		return err
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO runtime_settings (key, value_json, updated_at) VALUES (?, ?, ?)
			ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
		`, metaKey, string(b), nowISO)
		return err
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
		exp, err := time.Parse(time.RFC3339, expS)
		if err != nil || time.Now().UTC().After(exp) {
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

// AITokenRecord represents a revocable read-only Bearer token for external AI clients (MCP & /api/ai/v1/*).
// Plaintext tokens are never persisted; only SHA-256 hex hashes and display prefixes are stored.
type AITokenRecord struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	TokenPrefix string `json:"token_prefix"`
	TokenHash   string `json:"-"`
	Scopes      string `json:"scopes"`
	CreatedAt   string `json:"created_at"`
	LastUsedAt  string `json:"last_used_at,omitempty"`
	ExpiresAt   string `json:"expires_at,omitempty"`
	RevokedAt   string `json:"revoked_at,omitempty"`
	Expired     bool   `json:"expired"`
	Active      bool   `json:"active"`
}

func hydrateAITokenStatus(rec *AITokenRecord, now time.Time) {
	if rec.RevokedAt != "" {
		rec.Active = false
		return
	}
	if rec.ExpiresAt != "" {
		exp, err := time.Parse(time.RFC3339, rec.ExpiresAt)
		if err != nil || now.After(exp) {
			rec.Expired = true
			rec.Active = false
			return
		}
	}
	rec.Active = true
}

func (s *Store) CreateAIToken(ctx context.Context, rec AITokenRecord) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	if rec.CreatedAt == "" {
		rec.CreatedAt = nowISO
	}
	if rec.Scopes == "" {
		rec.Scopes = "readonly"
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO ai_tokens (id, name, token_prefix, token_hash, scopes, created_at, last_used_at, expires_at, revoked_at)
			VALUES (?, ?, ?, ?, ?, ?, '', ?, '')
		`, rec.ID, rec.Name, rec.TokenPrefix, rec.TokenHash, rec.Scopes, rec.CreatedAt, rec.ExpiresAt)
		return err
	})
}

func (s *Store) ListAITokens(ctx context.Context) ([]AITokenRecord, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, name, token_prefix, token_hash, scopes, created_at, last_used_at, expires_at, revoked_at
		FROM ai_tokens
		ORDER BY CASE WHEN revoked_at = '' THEN 0 ELSE 1 END, created_at DESC
		LIMIT 100
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := time.Now().UTC()
	out := make([]AITokenRecord, 0)
	for rows.Next() {
		var rec AITokenRecord
		if err := rows.Scan(&rec.ID, &rec.Name, &rec.TokenPrefix, &rec.TokenHash, &rec.Scopes, &rec.CreatedAt, &rec.LastUsedAt, &rec.ExpiresAt, &rec.RevokedAt); err != nil {
			return nil, err
		}
		hydrateAITokenStatus(&rec, now)
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *Store) CountActiveAITokens(ctx context.Context) (int, error) {
	rows, err := s.reader.QueryContext(ctx, `SELECT expires_at FROM ai_tokens WHERE revoked_at = ''`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	now := time.Now().UTC()
	count := 0
	for rows.Next() {
		var expS string
		if err := rows.Scan(&expS); err != nil {
			return 0, err
		}
		if expS != "" {
			exp, err := time.Parse(time.RFC3339, expS)
			if err != nil || now.After(exp) {
				continue
			}
		}
		count++
	}
	return count, rows.Err()
}

func (s *Store) FindActiveAITokenByHash(ctx context.Context, tokenHash string) (AITokenRecord, bool, error) {
	var rec AITokenRecord
	err := s.reader.QueryRowContext(ctx, `
		SELECT id, name, token_prefix, token_hash, scopes, created_at, last_used_at, expires_at, revoked_at
		FROM ai_tokens WHERE token_hash = ?
	`, tokenHash).Scan(&rec.ID, &rec.Name, &rec.TokenPrefix, &rec.TokenHash, &rec.Scopes, &rec.CreatedAt, &rec.LastUsedAt, &rec.ExpiresAt, &rec.RevokedAt)
	if err == sql.ErrNoRows {
		return AITokenRecord{}, false, nil
	}
	if err != nil {
		return AITokenRecord{}, false, err
	}
	hydrateAITokenStatus(&rec, time.Now().UTC())
	if !rec.Active {
		return AITokenRecord{}, false, nil
	}
	return rec, true, nil
}

func (s *Store) TouchAITokenLastUsed(ctx context.Context, id string) {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	_ = s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE ai_tokens SET last_used_at = ? WHERE id = ? AND revoked_at = ''`, nowISO, id)
		return err
	})
}

func (s *Store) RevokeAIToken(ctx context.Context, id string) (bool, error) {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	var changed bool
	err := s.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE ai_tokens SET revoked_at = ? WHERE id = ? AND revoked_at = ''`, nowISO, strings.TrimSpace(id))
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		changed = n > 0
		return nil
	})
	return changed, err
}
