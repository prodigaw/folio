package sqlite

import (
	"context"
	"database/sql"
	"strings"
	"time"

	"folio/internal/domain"
)

// ListWatchlistItems returns all tracked items for a (provider, group_name) pair.
func (s *Store) ListWatchlistItems(ctx context.Context, provider, groupName string) (map[string]domain.WatchlistItem, error) {
	if provider == "" {
		provider = "moomoo"
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT provider, group_name, symbol, added_by_system, present, last_action, last_action_at, last_error
		FROM watchlist_items
		WHERE provider = ? AND group_name = ?
	`, provider, groupName)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[string]domain.WatchlistItem{}
	for rows.Next() {
		var it domain.WatchlistItem
		var added, present int
		if err := rows.Scan(&it.Provider, &it.GroupName, &it.Symbol, &added, &present, &it.LastAction, &it.LastActionAt, &it.LastError); err != nil {
			return nil, err
		}
		it.AddedBySystem = added != 0
		it.Present = present != 0
		out[it.Symbol] = it
	}
	return out, rows.Err()
}

// WatchlistActionUpdate describes one watchlist item state transition for batch persistence.
type WatchlistActionUpdate struct {
	Symbol  string
	Action  string
	Present bool
	LastErr string
}

// RecordWatchlistActionsBatch atomically persists all watchlist transitions in a single SQLite transaction
// using SQL CASE sticky-ownership rules without N per-row transactions or SELECTs.
func (s *Store) RecordWatchlistActionsBatch(ctx context.Context, provider, groupName string, updates []WatchlistActionUpdate) error {
	if len(updates) == 0 {
		return nil
	}
	if provider == "" {
		provider = "moomoo"
	}
	now := time.Now().UTC().Format(time.RFC3339)

	return s.WithTx(ctx, func(tx *sql.Tx) error {
		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO watchlist_items
				(provider, group_name, symbol, added_by_system, present, last_action, last_action_at, last_error)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(provider, group_name, symbol) DO UPDATE SET
				added_by_system = CASE
					WHEN excluded.last_action = 'add' AND excluded.last_error = '' THEN 1
					WHEN excluded.last_action = 'remove' AND excluded.present = 0 THEN 0
					ELSE watchlist_items.added_by_system
				END,
				present = excluded.present,
				last_action = excluded.last_action,
				last_action_at = excluded.last_action_at,
				last_error = excluded.last_error
		`)
		if err != nil {
			return err
		}
		defer stmt.Close()
		for _, u := range updates {
			sym := strings.ToUpper(strings.TrimSpace(u.Symbol))
			if sym == "" {
				continue
			}
			presInt := 0
			if u.Present {
				presInt = 1
			}
			initAdded := 0
			if u.Action == "add" && u.LastErr == "" {
				initAdded = 1
			}
			if _, err := stmt.ExecContext(ctx, provider, groupName, sym, initAdded, presInt, u.Action, now, u.LastErr); err != nil {
				return err
			}
		}
		return nil
	})
}

// RecordWatchlistAction implements the sticky ownership state machine cleanly:
// - action == "add": sets added_by_system = 1, present = 1
// - action == "keep": PRESERVES existing added_by_system (never overwrites 1 -> 0, and manual stays 0!)
// - action == "remove": resets added_by_system = 0, present = 0 (so if user later manually re-adds in App, we never prune it!)
func (s *Store) RecordWatchlistAction(ctx context.Context, provider, groupName, symbol, action string, present bool, lastErr string) error {
	return s.RecordWatchlistActionsBatch(ctx, provider, groupName, []WatchlistActionUpdate{{
		Symbol:  symbol,
		Action:  action,
		Present: present,
		LastErr: lastErr,
	}})
}

// CountPresentWatchlist returns the count of present items in the active group.
func (s *Store) CountPresentWatchlist(ctx context.Context, provider, groupName string) int {
	if provider == "" {
		provider = "moomoo"
	}
	var n int
	_ = s.reader.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM watchlist_items WHERE provider = ? AND group_name = ? AND present = 1
	`, provider, groupName).Scan(&n)
	return n
}
