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

// RecordWatchlistAction implements the sticky ownership state machine cleanly:
// - action == "add": sets added_by_system = 1, present = 1
// - action == "keep": PRESERVES existing added_by_system (never overwrites 1 -> 0, and manual stays 0!)
// - action == "remove": resets added_by_system = 0, present = 0 (so if user later manually re-adds in App, we never prune it!)
func (s *Store) RecordWatchlistAction(ctx context.Context, provider, groupName, symbol, action string, present bool, lastErr string) error {
	if provider == "" {
		provider = "moomoo"
	}
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	now := time.Now().UTC().Format(time.RFC3339)
	presInt := 0
	if present {
		presInt = 1
	}

	return s.WithTx(ctx, func(tx *sql.Tx) error {
		var existingAdded int
		err := tx.QueryRowContext(ctx, `
			SELECT added_by_system FROM watchlist_items
			WHERE provider = ? AND group_name = ? AND symbol = ?
		`, provider, groupName, sym).Scan(&existingAdded)
		if err != nil && err != sql.ErrNoRows {
			return err
		}

		nextAdded := existingAdded
		switch action {
		case "add":
			if lastErr == "" {
				nextAdded = 1
			}
		case "remove":
			if !present {
				nextAdded = 0
			}
		case "keep":
			// Preserve sticky ownership!
		}

		_, err = tx.ExecContext(ctx, `
			INSERT INTO watchlist_items
				(provider, group_name, symbol, added_by_system, present, last_action, last_action_at, last_error)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(provider, group_name, symbol) DO UPDATE SET
				added_by_system = excluded.added_by_system,
				present = excluded.present,
				last_action = excluded.last_action,
				last_action_at = excluded.last_action_at,
				last_error = excluded.last_error
		`, provider, groupName, sym, nextAdded, presInt, action, now, lastErr)
		return err
	})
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
