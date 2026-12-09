package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"folio/internal/domain"
)

// LegacyMigrationReport summarizes a read-only non-destructive import from an old state.db.
type LegacyMigrationReport struct {
	PositionsImported    int  `json:"positions_imported"`
	QuotesImported       int  `json:"quotes_imported"`
	WatchlistImported    int  `json:"watchlist_imported"`
	SnapshotsImported    int  `json:"snapshots_imported"`
	FundamentalsImported int  `json:"fundamentals_imported"`
	CashImported         bool `json:"cash_imported"`
}

// MigrateFromLegacySQLite opens an old-project state.db strictly in READ-ONLY mode (?mode=ro)
// and imports confirmed business data into the normalized new schema:
// - Splits legacy concatenated "+" positions using their `lots` JSON into normalized per-(account_id, symbol) rows!
// - Preserves precious `watch_state.added_by_us` ownership flags!
// - Migrates quotes (including extra metrics), fundamentals, daily & intraday snapshots, and cash!
func (s *Store) MigrateFromLegacySQLite(ctx context.Context, legacyDBPath string) (LegacyMigrationReport, error) {
	var rep LegacyMigrationReport
	dsn := fmt.Sprintf("file:%s?mode=ro", escapeSQLiteURIPath(legacyDBPath))
	oldDB, err := sql.Open("sqlite", dsn)
	if err != nil {
		return rep, fmt.Errorf("open legacy db read-only: %w", err)
	}
	defer oldDB.Close()
	if err := oldDB.PingContext(ctx); err != nil {
		return rep, fmt.Errorf("ping legacy db: %w", err)
	}

	isMissingTable := func(qErr error) bool {
		return qErr != nil && strings.Contains(strings.ToLower(qErr.Error()), "no such table")
	}

	// 1. Positions (split lots JSON into normalized account_positions!)
	posRows, err := oldDB.QueryContext(ctx, `
		SELECT COALESCE(account, ''), COALESCE(symbol, ''), COALESCE(asset_type, ''), COALESCE(description, ''),
		       COALESCE(quantity, '0'), COALESCE(avg_cost, '0'), COALESCE(currency, 'USD'), COALESCE(source, ''),
		       COALESCE(as_of, ''), COALESCE(lots, '')
		FROM positions
	`)
	if err != nil && !isMissingTable(err) {
		return rep, fmt.Errorf("query legacy positions: %w", err)
	}
	if err == nil {
		defer posRows.Close()
		var incoming []domain.AccountPosition
		for posRows.Next() {
			var acct, sym, at, desc, qtyS, costS, cur, src, asOf, lotsS string
			if err := posRows.Scan(&acct, &sym, &at, &desc, &qtyS, &costS, &cur, &src, &asOf, &lotsS); err != nil {
				continue
			}
			var lots []struct {
				Account string `json:"account"`
				Qty     any    `json:"quantity"`
				AvgCost any    `json:"avg_cost"`
			}
			if lotsS != "" && json.Unmarshal([]byte(lotsS), &lots) == nil && len(lots) > 0 {
				for _, l := range lots {
					a := strings.TrimSpace(l.Account)
					if a == "" {
						a = acct
					}
					incoming = append(incoming, domain.AccountPosition{
						AccountID:    "acct:" + a,
						AccountLabel: a,
						Symbol:       strings.ToUpper(sym),
						AssetType:    at,
						Description:  desc,
						Quantity:     domain.D(l.Qty),
						AvgCost:      domain.D(l.AvgCost),
						Currency:     cur,
						Source:       src,
					})
				}
			} else {
				incoming = append(incoming, domain.AccountPosition{
					AccountID:    "acct:" + acct,
					AccountLabel: acct,
					Symbol:       strings.ToUpper(sym),
					AssetType:    at,
					Description:  desc,
					Quantity:     domain.D(qtyS),
					AvgCost:      domain.D(costS),
					Currency:     cur,
					Source:       src,
				})
			}
		}
		if err := posRows.Err(); err != nil {
			return rep, fmt.Errorf("iterate legacy positions: %w", err)
		}
		posRows.Close()
		if len(incoming) > 0 {
			if _, err := s.ReplacePositions(ctx, incoming); err != nil {
				return rep, fmt.Errorf("migrate positions: %w", err)
			}
			rep.PositionsImported = len(incoming)
		}
	}

	// 2. Quotes
	qRows, err := oldDB.QueryContext(ctx, `SELECT COALESCE(symbol, ''), last, prev_close, COALESCE(source, ''), COALESCE(as_of, ''), COALESCE(error, ''), extra FROM quotes`)
	if err != nil && !isMissingTable(err) {
		return rep, fmt.Errorf("query legacy quotes: %w", err)
	}
	if err == nil {
		defer qRows.Close()
		var qs []domain.Quote
		for qRows.Next() {
			var sym, src, asOf, qErr string
			var lastS, prevS, extraS sql.NullString
			if err := qRows.Scan(&sym, &lastS, &prevS, &src, &asOf, &qErr, &extraS); err != nil {
				continue
			}
			q := domain.Quote{
				Symbol:    strings.ToUpper(sym),
				LastPrice: parseNullDec(lastS),
				PrevClose: parseNullDec(prevS),
				Source:    src,
				AsOf:      asOf,
				Error:     qErr,
			}
			if extraS.Valid && extraS.String != "" {
				_ = json.Unmarshal([]byte(extraS.String), &q.Metrics)
			}
			qs = append(qs, q)
		}
		if err := qRows.Err(); err != nil {
			return rep, fmt.Errorf("iterate legacy quotes: %w", err)
		}
		qRows.Close()
		if err := s.UpsertQuotes(ctx, qs); err != nil {
			return rep, fmt.Errorf("migrate quotes: %w", err)
		}
		rep.QuotesImported = len(qs)
	}

	// 3. Watchlist ownership state (preserves added_by_us!)
	wRows, err := oldDB.QueryContext(ctx, `
		SELECT COALESCE(symbol, ''), COALESCE(group_name, ''), COALESCE(added_by_us, 0), COALESCE(present, 0),
		       COALESCE(last_action, ''), COALESCE(last_action_at, ''), COALESCE(last_error, '')
		FROM watch_state
	`)
	if err != nil && !isMissingTable(err) {
		return rep, fmt.Errorf("query legacy watch_state: %w", err)
	}
	if err == nil {
		defer wRows.Close()
		for wRows.Next() {
			var sym, grp, act, actAt, wErr string
			var added, pres int
			if err := wRows.Scan(&sym, &grp, &added, &pres, &act, &actAt, &wErr); err != nil {
				continue
			}
			if grp == "" {
				grp = "Schwab"
			}
			if added != 0 && wErr != "" {
				if err := s.RecordWatchlistAction(ctx, "moomoo", grp, sym, "add", pres != 0, ""); err != nil {
					return rep, fmt.Errorf("migrate watchlist %s: %w", sym, err)
				}
				if err := s.RecordWatchlistAction(ctx, "moomoo", grp, sym, "keep", pres != 0, wErr); err != nil {
					return rep, fmt.Errorf("migrate watchlist %s err: %w", sym, err)
				}
			} else {
				action := "keep"
				if added != 0 {
					action = "add"
				} else if pres == 0 {
					action = "remove"
				}
				if err := s.RecordWatchlistAction(ctx, "moomoo", grp, sym, action, pres != 0, wErr); err != nil {
					return rep, fmt.Errorf("migrate watchlist %s: %w", sym, err)
				}
			}
			rep.WatchlistImported++
		}
		if err := wRows.Err(); err != nil {
			return rep, fmt.Errorf("iterate legacy watch_state: %w", err)
		}
		wRows.Close()
	}

	// 4. Daily & intraday snapshots
	var snaps []domain.EquitySnapshot
	dRows, err := oldDB.QueryContext(ctx, `SELECT COALESCE(day, ''), COALESCE(market_value, '0'), COALESCE(cost_basis, '0'), COALESCE(unrealized_pl, '0'), COALESCE(day_change, '0'), COALESCE(cash, '0'), COALESCE(total, '0') FROM snapshots`)
	if err != nil && !isMissingTable(err) {
		return rep, fmt.Errorf("query legacy snapshots: %w", err)
	}
	if err == nil {
		defer dRows.Close()
		for dRows.Next() {
			var day, mv, cb, pl, dc, cash, tot string
			if err := dRows.Scan(&day, &mv, &cb, &pl, &dc, &cash, &tot); err != nil {
				continue
			}
			t, _ := time.Parse("2006-01-02", day)
			mvF := domain.Float64(domain.D(mv), 2)
			cashF := domain.Float64(domain.D(cash), 2)
			totF := domain.Float64(domain.D(tot), 2)
			if totF == 0 {
				totF = mvF + cashF
			}
			snaps = append(snaps, domain.EquitySnapshot{
				Granularity:   "daily",
				BucketKey:     day,
				Day:           day,
				Timestamp:     t.Unix(),
				MarketValue:   mvF,
				CostBasis:     domain.Float64(domain.D(cb), 2),
				UnrealizedPL:  domain.Float64(domain.D(pl), 2),
				DayChange:     domain.Float64(domain.D(dc), 2),
				Cash:          cashF,
				Total:         totF,
				CoverageRatio: 1.0,
			})
		}
		if err := dRows.Err(); err != nil {
			return rep, fmt.Errorf("iterate legacy snapshots: %w", err)
		}
		dRows.Close()
	}
	iRows, err := oldDB.QueryContext(ctx, `SELECT ts, COALESCE(market_value, '0'), COALESCE(cost_basis, '0'), COALESCE(unrealized_pl, '0'), COALESCE(day_change, '0'), COALESCE(cash, '0'), COALESCE(total, '0') FROM snapshots_intraday`)
	if err != nil && !isMissingTable(err) {
		return rep, fmt.Errorf("query legacy intraday snapshots: %w", err)
	}
	if err == nil {
		defer iRows.Close()
		for iRows.Next() {
			var ts int64
			var mv, cb, pl, dc, cash, tot string
			if err := iRows.Scan(&ts, &mv, &cb, &pl, &dc, &cash, &tot); err != nil {
				continue
			}
			mvF := domain.Float64(domain.D(mv), 2)
			cashF := domain.Float64(domain.D(cash), 2)
			totF := domain.Float64(domain.D(tot), 2)
			if totF == 0 {
				totF = mvF + cashF
			}
			snaps = append(snaps, domain.EquitySnapshot{
				Granularity:   "intraday",
				BucketKey:     fmt.Sprintf("%d", ts),
				Day:           time.Unix(ts, 0).UTC().Format("2006-01-02"),
				Timestamp:     ts,
				MarketValue:   mvF,
				CostBasis:     domain.Float64(domain.D(cb), 2),
				UnrealizedPL:  domain.Float64(domain.D(pl), 2),
				DayChange:     domain.Float64(domain.D(dc), 2),
				Cash:          cashF,
				Total:         totF,
				CoverageRatio: 1.0,
			})
		}
		if err := iRows.Err(); err != nil {
			return rep, fmt.Errorf("iterate legacy intraday snapshots: %w", err)
		}
		iRows.Close()
	}
	if len(snaps) > 0 {
		if err := s.BulkInsertSnapshots(ctx, snaps); err != nil {
			return rep, fmt.Errorf("migrate snapshots: %w", err)
		}
		rep.SnapshotsImported = len(snaps)
	}

	// 5. Fundamentals (dividends, sectors, plates, ETF top-holdings & sector distributions, style box, splits, buybacks)
	fRows, err := oldDB.QueryContext(ctx, `SELECT COALESCE(symbol, ''), COALESCE(data, '{}'), COALESCE(updated_at, '') FROM fundamentals`)
	if err != nil && !isMissingTable(err) {
		return rep, fmt.Errorf("query legacy fundamentals: %w", err)
	}
	if err == nil {
		defer fRows.Close()
		var fItems []domain.FundamentalData
		for fRows.Next() {
			var sym, dataS, updAt string
			if err := fRows.Scan(&sym, &dataS, &updAt); err != nil {
				continue
			}
			var raw map[string]any
			if json.Unmarshal([]byte(dataS), &raw) != nil {
				continue
			}
			fd := domain.FundamentalData{
				Symbol:    strings.ToUpper(sym),
				Sector:    strFromMap(raw, "sector"),
				Industry:  strFromMap(raw, "industry"),
				DivPsTTM:  domain.Float64(domain.D(raw["div_ps_ttm"]), 4),
				DivCount:  int(domain.Float64(domain.D(raw["div_count"]), 0)),
				LastEx:    strFromMap(raw, "last_ex"),
				NextEx:    strFromMap(raw, "next_ex"),
				NextPs:    domain.Float64(domain.D(raw["next_ps"]), 4),
				Style:     strFromMap(raw, "style"),
				StyleCode: int(domain.Float64(domain.D(raw["style_code"]), 0)),
				StyleSize: strFromMap(raw, "style_size"),
				StyleTone: strFromMap(raw, "style_tone"),
				UpdatedAt: updAt,
			}
			if fd.NextPs > 0 {
				fd.EstimatedNextPs = fd.NextPs
			} else if fd.DivPsTTM > 0 {
				cnt := fd.DivCount
				if cnt <= 0 || cnt > 12 {
					cnt = 4
				}
				fd.EstimatedNextPs = domain.Float64(domain.Q4(domain.D(fd.DivPsTTM).Div(domain.D(cnt))), 4)
			}
			remarshalField(raw["plates"], &fd.Plates)
			remarshalField(raw["div_history"], &fd.DivHistory)
			remarshalField(raw["holdings"], &fd.Holdings)
			remarshalField(raw["etf_dist"], &fd.ETFDist)
			remarshalField(raw["splits"], &fd.Splits)
			remarshalField(raw["buybacks"], &fd.Buybacks)
			fItems = append(fItems, fd)
		}
		if err := fRows.Err(); err != nil {
			return rep, fmt.Errorf("iterate legacy fundamentals: %w", err)
		}
		fRows.Close()
		if len(fItems) > 0 {
			if err := s.UpsertFundamentals(ctx, fItems); err != nil {
				return rep, fmt.Errorf("migrate fundamentals: %w", err)
			}
			rep.FundamentalsImported = len(fItems)
		}
	}

	// 6. Trading calendar cache if present
	var calJSON string
	if err := oldDB.QueryRowContext(ctx, `SELECT value FROM kv WHERE key = 'trading_calendar'`).Scan(&calJSON); err == nil && calJSON != "" {
		var oldCal struct {
			Rows   []domain.TradingDayInfo `json:"rows"`
			Source string                  `json:"source"`
		}
		if json.Unmarshal([]byte(calJSON), &oldCal) == nil && len(oldCal.Rows) > 0 {
			_ = s.SaveTradingCalendar(ctx, "US", oldCal.Rows, oldCal.Source)
		}
	}

	// 7. Cash balance from kv["csv_cash"]
	var cashJSON string
	if err := oldDB.QueryRowContext(ctx, `SELECT value FROM kv WHERE key = 'csv_cash'`).Scan(&cashJSON); err == nil && cashJSON != "" {
		var oldCash struct {
			Total     float64            `json:"total"`
			ByAccount map[string]float64 `json:"by_account"`
			Source    string             `json:"source"`
		}
		if json.Unmarshal([]byte(cashJSON), &oldCash) == nil {
			var balances []domain.CashBalance
			for acct, amt := range oldCash.ByAccount {
				balances = append(balances, domain.CashBalance{
					AccountID:    "acct:" + acct,
					AccountLabel: acct,
					Currency:     "USD",
					Amount:       domain.D(amt),
					Source:       oldCash.Source,
				})
			}
			if len(balances) == 0 && oldCash.Total != 0 {
				balances = append(balances, domain.CashBalance{
					AccountID:    "acct:CSV",
					AccountLabel: "CSV",
					Currency:     "USD",
					Amount:       domain.D(oldCash.Total),
					Source:       oldCash.Source,
				})
			}
			if len(balances) > 0 {
				_ = s.SaveCashBalances(ctx, balances, "legacy-migration")
				rep.CashImported = true
			}
		}
	}

	// 8. Runtime settings overrides (settings_override + moomoo_group_override)
	var overridesMap = map[string]any{}
	var soJSON string
	if err := oldDB.QueryRowContext(ctx, `SELECT value FROM kv WHERE key = 'settings_override'`).Scan(&soJSON); err == nil && soJSON != "" {
		_ = json.Unmarshal([]byte(soJSON), &overridesMap)
	}
	var grpJSON string
	if err := oldDB.QueryRowContext(ctx, `SELECT value FROM kv WHERE key = 'moomoo_group_override'`).Scan(&grpJSON); err == nil && grpJSON != "" {
		var g string
		if json.Unmarshal([]byte(grpJSON), &g) == nil && strings.TrimSpace(g) != "" {
			overridesMap["group"] = strings.TrimSpace(g)
		}
	}
	if len(overridesMap) > 0 {
		_ = s.ReplaceRuntimeSettings(ctx, overridesMap)
	}

	return rep, nil
}

func strFromMap(m map[string]any, key string) string {
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	s := strings.TrimSpace(fmt.Sprint(v))
	if s == "<nil>" {
		return ""
	}
	return s
}

func remarshalField(src any, dst any) {
	if src == nil {
		return
	}
	if b, err := json.Marshal(src); err == nil {
		_ = json.Unmarshal(b, dst)
	}
}
