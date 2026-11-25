package sqlite

import (
	"context"
	"database/sql"
	_ "embed"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var schemaSQL string

const CurrentSchemaVersion = 3

// Store manages a normalized WAL SQLite database with concurrent read connections
// and a serialized writer handle (preventing SQLITE_BUSY under WAL without blocking reads!).
type Store struct {
	path        string
	writer      *sql.DB
	reader      *sql.DB
	writeMu     sync.Mutex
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
		slashed := filepath.ToSlash(dbPath)
		writerDSN = fmt.Sprintf(
			"file:%s?_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=busy_timeout(30000)&_pragma=foreign_keys(ON)&_pragma=cache_size(-16000)&_pragma=temp_store(MEMORY)&_pragma=mmap_size(67108864)&_txlock=immediate",
			slashed,
		)
		readerDSN = fmt.Sprintf(
			"file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(30000)&_pragma=foreign_keys(ON)&_pragma=query_only(ON)&_pragma=cache_size(-16000)&_pragma=temp_store(MEMORY)&_pragma=mmap_size(67108864)",
			slashed,
		)
	} else {
		writerDSN = "file::memory:?cache=shared&_pragma=foreign_keys(ON)&_pragma=busy_timeout(30000)&_txlock=immediate"
		readerDSN = "file::memory:?cache=shared&_pragma=foreign_keys(ON)&_pragma=busy_timeout(30000)"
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
		path:   dbPath,
		writer: writer,
		reader: reader,
	}
	if err := s.migrate(); err != nil {
		_ = s.Close()
		return nil, err
	}
	if dbPath != ":memory:" {
		_ = os.Chmod(dbPath, 0o600)
	}
	return s, nil
}

func (s *Store) Path() string {
	return s.path
}

// WriteMetrics returns cumulative SQLite write transaction statistics for telemetry.
func (s *Store) WriteMetrics() (count, errs, totalNanos int64) {
	return s.writeCount.Load(), s.writeErrors.Load(), s.writeNanos.Load()
}

func (s *Store) Close() error {
	var err1, err2 error
	if s.writer != nil {
		s.writeMu.Lock()
		_, _ = s.writer.Exec("PRAGMA optimize")
		s.writeMu.Unlock()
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
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	if _, err := s.writer.Exec(schemaSQL); err != nil {
		return fmt.Errorf("apply schema.sql: %w", err)
	}

	// Idempotent column migrations for existing v1 databases upgrading to v2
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

	if _, err := s.writer.Exec(fmt.Sprintf("PRAGMA user_version = %d", CurrentSchemaVersion)); err != nil {
		return fmt.Errorf("set user_version: %w", err)
	}
	return nil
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
func (s *Store) WithTx(ctx context.Context, fn func(tx *sql.Tx) error) error {
	started := time.Now()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	sqlTx, err := s.writer.BeginTx(ctx, nil)
	if err != nil {
		s.writeErrors.Add(1)
		return err
	}
	if err := fn(sqlTx); err != nil {
		_ = sqlTx.Rollback()
		s.writeErrors.Add(1)
		s.writeNanos.Add(time.Since(started).Nanoseconds())
		return err
	}
	err = sqlTx.Commit()
	s.writeCount.Add(1)
	if err != nil {
		s.writeErrors.Add(1)
	}
	s.writeNanos.Add(time.Since(started).Nanoseconds())
	return err
}
