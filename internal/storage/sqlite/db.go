package sqlite

import (
	"context"
	"database/sql"
	_ "embed"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/shopspring/decimal"
	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var schemaSQL string

const CurrentSchemaVersion = 11

var memDBSeq atomic.Int64

// Store manages a normalized WAL SQLite database with concurrent read connections
// and a serialized writer handle (preventing SQLITE_BUSY under WAL without blocking reads!).
type Store struct {
	path        string
	writer      *sql.DB
	reader      *sql.DB
	writeSem    chan struct{}
	writeCount  atomic.Int64
	writeErrors atomic.Int64
	writeNanos  atomic.Int64
}

// Open opens (or creates) the SQLite database at dbPath and applies migrations.
func Open(dbPath string) (*Store, error) {
	if dbPath != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
			return nil, fmt.Errorf("create db directory: %w", err)
		}
	}

	writerDSN := dbPath
	readerDSN := dbPath
	if dbPath != ":memory:" {
		escaped := escapeSQLiteURIPath(dbPath)
		writerDSN = fmt.Sprintf(
			"file:%s?_auto_vacuum=2&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=busy_timeout(30000)&_pragma=foreign_keys(ON)&_pragma=cache_size(-8000)&_pragma=temp_store(MEMORY)&_pragma=mmap_size(67108864)&_txlock=immediate",
			escaped,
		)
		readerDSN = fmt.Sprintf(
			"file:%s?_pragma=busy_timeout(30000)&_pragma=foreign_keys(ON)&_pragma=query_only(ON)&_pragma=cache_size(-8000)&_pragma=temp_store(MEMORY)&_pragma=mmap_size(67108864)",
			escaped,
		)
	} else {
		memName := fmt.Sprintf("memdb_%d", memDBSeq.Add(1))
		writerDSN = "file:" + memName + "?mode=memory&cache=shared&_pragma=foreign_keys(ON)&_pragma=busy_timeout(30000)&_txlock=immediate"
		readerDSN = "file:" + memName + "?mode=memory&cache=shared&_pragma=foreign_keys(ON)&_pragma=busy_timeout(30000)"
	}

	writer, err := sql.Open("sqlite", writerDSN)
	if err != nil {
		return nil, fmt.Errorf("open writer sqlite: %w", err)
	}
	writer.SetMaxOpenConns(1)
	writer.SetMaxIdleConns(1)

	reader, err := sql.Open("sqlite", readerDSN)
	if err != nil {
		_ = writer.Close()
		return nil, fmt.Errorf("open reader sqlite: %w", err)
	}
	if dbPath == ":memory:" {
		reader.SetMaxOpenConns(1)
	} else {
		reader.SetMaxOpenConns(4)
		reader.SetMaxIdleConns(4)
	}

	s := &Store{
		path:     dbPath,
		writer:   writer,
		reader:   reader,
		writeSem: make(chan struct{}, 1),
	}
	if err := s.migrate(); err != nil {
		_ = s.Close()
		return nil, err
	}
	if dbPath != ":memory:" {
		restrictSQLiteFileModes(dbPath)
	}
	return s, nil
}

func escapeSQLiteURIPath(dbPath string) string {
	s := strings.ReplaceAll(dbPath, "\\", "/")
	s = strings.ReplaceAll(s, "%", "%25")
	s = strings.ReplaceAll(s, "?", "%3F")
	s = strings.ReplaceAll(s, "#", "%23")
	return s
}

func restrictSQLiteFileModes(dbPath string) {
	if dbPath == "" || dbPath == ":memory:" {
		return
	}
	for _, p := range []string{dbPath, dbPath + "-wal", dbPath + "-shm"} {
		_ = os.Chmod(p, 0o600)
	}
}

func (s *Store) Path() string {
	return s.path
}

// WriteMetrics returns cumulative SQLite write transaction statistics for telemetry.
func (s *Store) WriteMetrics() (count, errs, totalNanos int64) {
	return s.writeCount.Load(), s.writeErrors.Load(), s.writeNanos.Load()
}

func (s *Store) lockWrite(ctx context.Context) error {
	if ctx == nil {
		s.writeSem <- struct{}{}
		return nil
	}
	select {
	case s.writeSem <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Store) unlockWrite() {
	<-s.writeSem
}

func (s *Store) Close() error {
	var err1, err2 error
	if s.writer != nil {
		s.writeSem <- struct{}{}
		_, _ = s.writer.Exec("PRAGMA optimize")
		s.unlockWrite()
	}
	if s.reader != nil {
		err1 = s.reader.Close()
	}
	if s.writer != nil {
		err2 = s.writer.Close()
	}
	if err1 != nil {
		return err1
	}
	return err2
}

func (s *Store) migrate() error {
	s.writeSem <- struct{}{}
	defer s.unlockWrite()

	var curVersion int
	_ = s.writer.QueryRow("PRAGMA user_version").Scan(&curVersion)
	if curVersion == CurrentSchemaVersion {
		return nil
	}

	if curVersion < 8 {
		if err := s.prepareTradeOrdersUniqueIdempotencyIndex(); err != nil {
			return fmt.Errorf("prepare trade_orders unique idempotency index: %w", err)
		}
	}

	if _, err := s.writer.Exec(schemaSQL); err != nil {
		return fmt.Errorf("apply schema.sql: %w", err)
	}
	for _, dropStmt := range []string{
		`DROP INDEX IF EXISTS idx_watchlist_group`,
		`DROP INDEX IF EXISTS idx_sessions_token_hash`,
		`DROP INDEX IF EXISTS idx_system_events_id`,
		`DROP INDEX IF EXISTS idx_alert_events_created`,
	} {
		_, _ = s.writer.Exec(dropStmt)
	}

	// Idempotent column migrations for existing v1 databases upgrading to v2
	if curVersion < CurrentSchemaVersion {
		cols, err := s.tableColumns("trade_orders")
		if err != nil {
			return fmt.Errorf("inspect trade_orders columns: %w", err)
		}
		addCols := []struct {
			name string
			ddl  string
		}{
			{"broker", "ALTER TABLE trade_orders ADD COLUMN broker TEXT NOT NULL DEFAULT 'schwab'"},
			{"order_mode", "ALTER TABLE trade_orders ADD COLUMN order_mode TEXT NOT NULL DEFAULT 'SHARES'"},
			{"cash_amount", "ALTER TABLE trade_orders ADD COLUMN cash_amount TEXT"},
		}
		for _, c := range addCols {
			if !cols[c.name] {
				if _, err := s.writer.Exec(c.ddl); err != nil {
					return fmt.Errorf("alter trade_orders add %s: %w", c.name, err)
				}
			}
		}
	}

	if curVersion < 8 {
		if err := s.migrateScientificBrokerIDs(); err != nil {
			return fmt.Errorf("normalize broker transaction scientific IDs: %w", err)
		}
	}

	if curVersion < 7 {
		if err := s.deduplicateDailyKlineCache(); err != nil {
			return fmt.Errorf("deduplicate daily kline cache: %w", err)
		}
	}

	if _, err := s.writer.Exec(`DROP INDEX IF EXISTS idx_kline_daily_cache_sym_ts`); err != nil {
		return fmt.Errorf("drop redundant kline index: %w", err)
	}

	// v10: Existing databases created prior to auto_vacuum=INCREMENTAL ignore the PRAGMA until
	// a one-time VACUUM rewrites the freelist mode, enabling incremental_vacuum() during housekeeping.
	targetVersion := CurrentSchemaVersion
	if curVersion > 0 && curVersion < 10 && s.path != ":memory:" {
		var avMode int
		if err := s.writer.QueryRow(`PRAGMA auto_vacuum`).Scan(&avMode); err == nil && avMode != 2 {
			if _, avErr := s.writer.Exec(`PRAGMA auto_vacuum = INCREMENTAL`); avErr != nil {
				slog.Warn("sqlite auto_vacuum=INCREMENTAL failed; deferring v10 version stamp", "err", avErr)
				targetVersion = 9
			} else if _, vErr := s.writer.Exec(`VACUUM`); vErr != nil {
				slog.Warn("sqlite migration VACUUM failed; deferring v10 version stamp so next boot retries", "err", vErr)
				targetVersion = 9
			}
		}
	}

	if _, err := s.writer.Exec(fmt.Sprintf("PRAGMA user_version = %d", targetVersion)); err != nil {
		return fmt.Errorf("set user_version: %w", err)
	}
	return nil
}

// prepareTradeOrdersUniqueIdempotencyIndex clears older duplicate non-empty idempotency_key values
// (keeping the newest row's key) and drops the legacy non-unique idx_trade_orders_idem index so
// schema.sql can cleanly create the v8 partial UNIQUE index.
func (s *Store) prepareTradeOrdersUniqueIdempotencyIndex() error {
	var tableName string
	err := s.writer.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'trade_orders'`).Scan(&tableName)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	if _, err := s.writer.Exec(`
		UPDATE trade_orders
		SET idempotency_key = ''
		WHERE idempotency_key <> ''
		  AND rowid IN (
			SELECT rowid FROM (
				SELECT
					rowid,
					ROW_NUMBER() OVER (
						PARTITION BY idempotency_key
						ORDER BY updated_at DESC, entered_at DESC, rowid DESC
					) AS rn
				FROM trade_orders
				WHERE idempotency_key <> ''
			)
			WHERE rn > 1
		  )
	`); err != nil {
		return err
	}
	_, err = s.writer.Exec(`DROP INDEX IF EXISTS idx_trade_orders_idem`)
	return err
}

// migrateScientificBrokerIDs repairs legacy rows where 64-bit integer Schwab activityId / orderId
// values were formatted as float64 scientific notation (e.g. "schwab:1.37362789402e+11").
func (s *Store) migrateScientificBrokerIDs() error {
	rows, err := s.writer.Query(`
		SELECT tx_id, order_id
		FROM broker_transactions
		WHERE tx_id LIKE 'schwab:%e+%' OR tx_id LIKE 'schwab:%E+%'
		   OR order_id LIKE '%e+%' OR order_id LIKE '%E+%'
	`)
	if err != nil {
		return err
	}
	type pair struct {
		oldTxID    string
		newTxID    string
		oldOrderID string
		newOrderID string
	}
	var pending []pair
	for rows.Next() {
		var txID, orderID string
		if err := rows.Scan(&txID, &orderID); err != nil {
			rows.Close()
			return err
		}
		newTxID := txID
		if strings.HasPrefix(txID, "schwab:") {
			rawID := strings.TrimPrefix(txID, "schwab:")
			if norm := normalizeSciIntString(rawID); norm != rawID {
				newTxID = "schwab:" + norm
			}
		}
		newOrderID := normalizeSciIntString(orderID)
		if newTxID != txID || newOrderID != orderID {
			pending = append(pending, pair{
				oldTxID:    txID,
				newTxID:    newTxID,
				oldOrderID: orderID,
				newOrderID: newOrderID,
			})
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if len(pending) == 0 {
		return nil
	}

	tx, err := s.writer.Begin()
	if err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback()
		}
	}()
	for _, p := range pending {
		if p.newTxID != p.oldTxID {
			var exists int
			_ = tx.QueryRow(`SELECT COUNT(1) FROM broker_transactions WHERE tx_id = ?`, p.newTxID).Scan(&exists)
			if exists > 0 {
				if _, err := tx.Exec(`DELETE FROM broker_transactions WHERE tx_id = ?`, p.oldTxID); err != nil {
					return err
				}
				continue
			}
		}
		if _, err := tx.Exec(
			`UPDATE broker_transactions SET tx_id = ?, order_id = ? WHERE tx_id = ?`,
			p.newTxID, p.newOrderID, p.oldTxID,
		); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	committed = true
	return nil
}

// deduplicateDailyKlineCache removes duplicate same-day rows from kline_daily_cache caused by
// Schwab emitting both preliminary 05:00 UTC (EST midnight) and settled 06:00 UTC (CST midnight)
// timestamps for the same trading date, preserving the freshest / settled candle per (symbol, UTC day).
func (s *Store) deduplicateDailyKlineCache() error {
	_, err := s.writer.Exec(`
		DELETE FROM kline_daily_cache
		WHERE rowid IN (
			SELECT rowid FROM (
				SELECT
					rowid,
					ROW_NUMBER() OVER (
						PARTITION BY symbol, date(bar_ts, 'unixepoch')
						ORDER BY updated_at DESC, volume DESC, bar_ts DESC
					) AS rn
				FROM kline_daily_cache
			)
			WHERE rn > 1
		)
	`)
	return err
}

func normalizeSciIntString(s string) string {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" || !strings.ContainsAny(trimmed, "eE") {
		return s
	}
	d, err := decimal.NewFromString(trimmed)
	if err != nil || !d.IsInteger() || !d.IsPositive() {
		return s
	}
	return d.StringFixed(0)
}

func (s *Store) tableColumns(table string) (map[string]bool, error) {
	rows, err := s.writer.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var cid, notnull, pk int
		var name, ctype string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			return nil, err
		}
		out[strings.ToLower(name)] = true
	}
	return out, rows.Err()
}

// WithTx executes fn inside a serialized BEGIN IMMEDIATE transaction.
// Waiting for the writer lock respects ctx cancellation so stalled writes never pile up indefinitely.
func (s *Store) WithTx(ctx context.Context, fn func(tx *sql.Tx) error) error {
	if err := s.lockWrite(ctx); err != nil {
		return err
	}
	defer s.unlockWrite()

	started := time.Now()
	sqlTx, err := s.writer.BeginTx(ctx, nil)
	if err != nil {
		s.writeErrors.Add(1)
		return err
	}
	committed := false
	defer func() {
		if !committed {
			_ = sqlTx.Rollback()
		}
	}()
	if err := fn(sqlTx); err != nil {
		s.writeErrors.Add(1)
		s.writeNanos.Add(time.Since(started).Nanoseconds())
		return err
	}
	err = sqlTx.Commit()
	if err == nil {
		committed = true
	}
	s.writeCount.Add(1)
	if err != nil {
		s.writeErrors.Add(1)
	}
	s.writeNanos.Add(time.Since(started).Nanoseconds())
	return err
}

// CheckpointWAL truncates the SQLite WAL file during periodic housekeeping.
func (s *Store) CheckpointWAL(ctx context.Context) error {
	if s.writer == nil {
		return nil
	}
	if err := s.lockWrite(ctx); err != nil {
		return err
	}
	defer s.unlockWrite()
	_, err := s.writer.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`)
	restrictSQLiteFileModes(s.path)
	return err
}
