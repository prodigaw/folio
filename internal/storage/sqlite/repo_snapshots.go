package sqlite

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"folio/internal/domain"
)

func parseFastFloat(s string, scale float64) float64 {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" || trimmed == "0" || trimmed == "0.00" || trimmed == "0.0000" {
		return 0
	}
	if v, err := strconv.ParseFloat(trimmed, 64); err == nil && !math.IsNaN(v) && !math.IsInf(v, 0) {
		return math.Round(v*scale) / scale
	}
	places := int32(2)
	if scale >= 10000 {
		places = 4
	}
	return domain.Float64(domain.D(trimmed), places)
}

func parseFastFloat2(s string) float64 { return parseFastFloat(s, 100) }
func parseFastFloat4(s string) float64 { return parseFastFloat(s, 10000) }

// RecordEquitySnapshots persists both the 10-minute intraday bucket (40d retention)
// and the display-timezone daily snapshot (full multi-year retention for range=all).
// snap.NetCashFlow is treated as an incremental per-bucket external cashflow delta.
func (s *Store) RecordEquitySnapshots(ctx context.Context, snap domain.EquitySnapshot) error {
	return s.recordEquitySnapshotsInternal(ctx, snap, nil)
}

// RecordEquitySnapshotWithDailyCashFlow atomically computes the incremental bucket delta from
// the authoritative full-day external cashflow total so intraday buckets never duplicate daily
// cashflow across multiple 10-minute intervals while keeping daily and intraday totals in sync.
func (s *Store) RecordEquitySnapshotWithDailyCashFlow(ctx context.Context, snap domain.EquitySnapshot, dailyTotalCashFlow float64) error {
	return s.recordEquitySnapshotsInternal(ctx, snap, &dailyTotalCashFlow)
}

func (s *Store) recordEquitySnapshotsInternal(ctx context.Context, snap domain.EquitySnapshot, dailyTotalCF *float64) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	bucketTS := (snap.Timestamp / 600) * 600
	intradayKey := strconv.FormatInt(bucketTS, 10)
	dailyKey := snap.Day
	if dailyKey == "" {
		dailyKey = time.Unix(snap.Timestamp, 0).UTC().Format("2006-01-02")
	}

	return s.WithTx(ctx, func(tx *sql.Tx) error {
		bucketCF := snap.NetCashFlow
		dailyCFVal := snap.NetCashFlow
		setDailyExact := false

		if dailyTotalCF != nil {
			var prevDailyCFS string
			var prevDailyCF float64
			if err := tx.QueryRowContext(ctx, `
				SELECT net_cash_flow FROM equity_snapshots
				WHERE granularity = 'daily' AND bucket_key = ?
			`, dailyKey).Scan(&prevDailyCFS); err == nil {
				prevDailyCF = domain.Float64(domain.D(prevDailyCFS), 2)
			}
			dailyCFVal = domain.Float64(domain.D(*dailyTotalCF), 2)
			bucketCF = domain.Float64(domain.D(dailyCFVal-prevDailyCF), 2)
			setDailyExact = true
		}

		intradayUpsertSQL := `
			INSERT INTO equity_snapshots
				(granularity, bucket_key, day, ts, market_value, cost_basis, unrealized_pl,
				 day_change, cash_total, total_nav, priced_count, total_count, coverage_ratio, net_cash_flow, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(granularity, bucket_key) DO UPDATE SET
				day = excluded.day,
				ts = excluded.ts,
				market_value = excluded.market_value,
				cost_basis = excluded.cost_basis,
				unrealized_pl = excluded.unrealized_pl,
				day_change = excluded.day_change,
				cash_total = excluded.cash_total,
				total_nav = excluded.total_nav,
				priced_count = excluded.priced_count,
				total_count = excluded.total_count,
				coverage_ratio = excluded.coverage_ratio,
				net_cash_flow = printf('%.2f', CAST(equity_snapshots.net_cash_flow AS REAL) + CAST(excluded.net_cash_flow AS REAL)),
				updated_at = excluded.updated_at
		`
		dailyNetFlowExpr := `printf('%.2f', CAST(equity_snapshots.net_cash_flow AS REAL) + CAST(excluded.net_cash_flow AS REAL))`
		if setDailyExact {
			dailyNetFlowExpr = `excluded.net_cash_flow`
		}
		dailyUpsertSQL := fmt.Sprintf(`
			INSERT INTO equity_snapshots
				(granularity, bucket_key, day, ts, market_value, cost_basis, unrealized_pl,
				 day_change, cash_total, total_nav, priced_count, total_count, coverage_ratio, net_cash_flow, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(granularity, bucket_key) DO UPDATE SET
				day = excluded.day,
				ts = excluded.ts,
				market_value = excluded.market_value,
				cost_basis = excluded.cost_basis,
				unrealized_pl = excluded.unrealized_pl,
				day_change = excluded.day_change,
				cash_total = excluded.cash_total,
				total_nav = excluded.total_nav,
				priced_count = excluded.priced_count,
				total_count = excluded.total_count,
				coverage_ratio = excluded.coverage_ratio,
				net_cash_flow = %s,
				updated_at = excluded.updated_at
		`, dailyNetFlowExpr)

		mv := fmt.Sprintf("%.2f", snap.MarketValue)
		cb := fmt.Sprintf("%.2f", snap.CostBasis)
		pl := fmt.Sprintf("%.2f", snap.UnrealizedPL)
		dc := fmt.Sprintf("%.2f", snap.DayChange)
		cash := fmt.Sprintf("%.2f", snap.Cash)
		tot := fmt.Sprintf("%.2f", snap.Total)
		bCFStr := fmt.Sprintf("%.2f", bucketCF)
		dCFStr := fmt.Sprintf("%.2f", dailyCFVal)

		if _, err := tx.ExecContext(ctx, intradayUpsertSQL,
			"intraday", intradayKey, dailyKey, bucketTS, mv, cb, pl, dc, cash, tot,
			snap.PricedCount, snap.TotalCount, snap.CoverageRatio, bCFStr, nowISO,
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, dailyUpsertSQL,
			"daily", dailyKey, dailyKey, snap.Timestamp, mv, cb, pl, dc, cash, tot,
			snap.PricedCount, snap.TotalCount, snap.CoverageRatio, dCFStr, nowISO,
		); err != nil {
			return err
		}
		// Intraday 40-day retention pruning runs during periodic PurgeExpiredCaches housekeeping
		// instead of every 20-second snapshot write.
		return nil
	})
}

// BulkInsertSnapshots inserts historical snapshots (used for --mock seeding and legacy DB migration).
func (s *Store) BulkInsertSnapshots(ctx context.Context, rows []domain.EquitySnapshot) error {
	if len(rows) == 0 {
		return nil
	}
	nowISO := time.Now().UTC().Format(time.RFC3339)
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO equity_snapshots
				(granularity, bucket_key, day, ts, market_value, cost_basis, unrealized_pl,
				 day_change, cash_total, total_nav, priced_count, total_count, coverage_ratio, net_cash_flow, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(granularity, bucket_key) DO UPDATE SET
				market_value = excluded.market_value,
				cost_basis = excluded.cost_basis,
				unrealized_pl = excluded.unrealized_pl,
				day_change = excluded.day_change,
				cash_total = excluded.cash_total,
				total_nav = excluded.total_nav,
				coverage_ratio = excluded.coverage_ratio,
				updated_at = excluded.updated_at
		`)
		if err != nil {
			return err
		}
		defer stmt.Close()
		for _, snap := range rows {
			gran := snap.Granularity
			if gran == "" {
				gran = "daily"
			}
			key := snap.BucketKey
			if key == "" {
				if gran == "intraday" {
					key = strconv.FormatInt(snap.Timestamp, 10)
				} else {
					key = snap.Day
				}
			}
			cov := snap.CoverageRatio
			if cov <= 0 {
				cov = 1.0
			}
			if _, err := stmt.ExecContext(ctx,
				gran, key, snap.Day, snap.Timestamp,
				fmt.Sprintf("%.2f", snap.MarketValue),
				fmt.Sprintf("%.2f", snap.CostBasis),
				fmt.Sprintf("%.2f", snap.UnrealizedPL),
				fmt.Sprintf("%.2f", snap.DayChange),
				fmt.Sprintf("%.2f", snap.Cash),
				fmt.Sprintf("%.2f", snap.Total),
				snap.PricedCount, snap.TotalCount, cov,
				fmt.Sprintf("%.2f", snap.NetCashFlow), nowISO,
			); err != nil {
				return err
			}
		}
		return nil
	})
}

// QueryEquityCurve returns snapshots by calendar date/time window in UTC.
func (s *Store) QueryEquityCurve(ctx context.Context, rangeKey string, daysFallback int) ([]domain.EquitySnapshot, error) {
	return s.QueryEquityCurveInTZ(ctx, rangeKey, daysFallback, time.UTC)
}

// QueryEquityCurveInTZ returns snapshots by calendar date/time window anchored to loc
// (e.g. DisplayTimezone Asia/Shanghai) so ytd/1m windows match written snapshot days.
func (s *Store) QueryEquityCurveInTZ(ctx context.Context, rangeKey string, daysFallback int, loc *time.Location) ([]domain.EquitySnapshot, error) {
	if loc == nil {
		loc = time.UTC
	}
	nowUTC := time.Now().UTC()
	nowLocal := nowUTC.In(loc)
	var gran string
	var sinceTS int64
	var sinceDay string

	switch rangeKey {
	case "1d":
		gran = "intraday"
		sinceTS = nowUTC.Add(-24 * time.Hour).Unix()
	case "1w":
		gran = "intraday"
		sinceTS = nowUTC.AddDate(0, 0, -7).Unix()
		sinceDay = nowLocal.AddDate(0, 0, -7).Format("2006-01-02")
	case "1m":
		gran = "daily"
		sinceDay = nowLocal.AddDate(0, 0, -31).Format("2006-01-02")
	case "3m":
		gran = "daily"
		sinceDay = nowLocal.AddDate(0, -3, 0).Format("2006-01-02")
	case "6m":
		gran = "daily"
		sinceDay = nowLocal.AddDate(0, -6, 0).Format("2006-01-02")
	case "ytd":
		gran = "daily"
		sinceDay = fmt.Sprintf("%04d-01-01", nowLocal.Year())
	case "1y":
		gran = "daily"
		sinceDay = nowLocal.AddDate(-1, 0, 0).Format("2006-01-02")
	case "all":
		gran = "daily"
		sinceDay = ""
	default:
		gran = "daily"
		if daysFallback <= 0 {
			daysFallback = 120
		}
		sinceDay = nowLocal.AddDate(0, 0, -daysFallback).Format("2006-01-02")
	}

	out, err := s.querySnapshotsWindow(ctx, gran, sinceTS, sinceDay)
	if err != nil {
		return nil, err
	}

	// For 1d: if fewer than 2 snapshots exist within the last 24h (e.g. fresh start/outage), load the most recent 48 intraday snapshots
	if rangeKey == "1d" && len(out) < 2 {
		if recent, err := s.queryLatestIntradaySnapshots(ctx, 48); err == nil && len(recent) >= 2 {
			out = recent
		} else if dailyFallback, err := s.querySnapshotsWindow(ctx, "daily", 0, nowUTC.AddDate(0, 0, -10).Format("2006-01-02")); err == nil && len(dailyFallback) >= 2 {
			out = dailyFallback
		}
	}

	// For 1w: downsample 10-minute intraday snapshots into 1-hour (3600s) buckets
	// while keeping 1d at native 10-minute resolution. If intraday snapshots only cover
	// recent 1-3 days (e.g. fresh service start or mock seed), prepend daily snapshots
	// from earlier in the 7-day window so the curve spans the full week.
	if rangeKey == "1w" {
		rawIntraday := out
		out = downsampleIntradaySnapshots(rawIntraday, 3600)
		distinctDays := countDistinctDays(out)
		if distinctDays < 4 {
			dailyRows, dErr := s.querySnapshotsWindow(ctx, "daily", 0, sinceDay)
			if dErr == nil && len(dailyRows) > 0 {
				out = mergeDailyAndIntraday(dailyRows, out)
			}
		}
		if len(out) < 2 && len(rawIntraday) >= 2 {
			out = rawIntraday
		}
	}

	// For daily ranges (1m/3m/6m/ytd/1y): if daily snapshots have <2 points on a fresh install, fall back to intraday
	if gran == "daily" && len(out) < 2 {
		if recent, err := s.queryLatestIntradaySnapshots(ctx, 96); err == nil && len(recent) >= 2 {
			out = recent
		}
	}

	return normalizeSnapshotCashSeries(out), nil
}

func (s *Store) querySnapshotsWindow(ctx context.Context, gran string, sinceTS int64, sinceDay string) ([]domain.EquitySnapshot, error) {
	var rows *sql.Rows
	var err error
	if gran == "intraday" {
		rows, err = s.reader.QueryContext(ctx, `
			SELECT granularity, bucket_key, day, ts, market_value, cost_basis, unrealized_pl,
			       day_change, cash_total, total_nav, priced_count, total_count, coverage_ratio, net_cash_flow
			FROM equity_snapshots
			WHERE granularity = 'intraday' AND ts >= ?
			ORDER BY ts ASC
		`, sinceTS)
	} else if sinceDay == "" {
		rows, err = s.reader.QueryContext(ctx, `
			SELECT granularity, bucket_key, day, ts, market_value, cost_basis, unrealized_pl,
			       day_change, cash_total, total_nav, priced_count, total_count, coverage_ratio, net_cash_flow
			FROM equity_snapshots
			WHERE granularity = 'daily'
			ORDER BY day ASC
		`)
	} else {
		rows, err = s.reader.QueryContext(ctx, `
			SELECT granularity, bucket_key, day, ts, market_value, cost_basis, unrealized_pl,
			       day_change, cash_total, total_nav, priced_count, total_count, coverage_ratio, net_cash_flow
			FROM equity_snapshots
			WHERE granularity = 'daily' AND day >= ?
			ORDER BY day ASC
		`, sinceDay)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanEquitySnapshotRows(rows)
}

func (s *Store) queryLatestIntradaySnapshots(ctx context.Context, limit int) ([]domain.EquitySnapshot, error) {
	if limit <= 0 {
		limit = 48
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT granularity, bucket_key, day, ts, market_value, cost_basis, unrealized_pl,
		       day_change, cash_total, total_nav, priced_count, total_count, coverage_ratio, net_cash_flow
		FROM equity_snapshots
		WHERE granularity = 'intraday'
		ORDER BY ts DESC
		LIMIT ?
	`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	desc, err := scanEquitySnapshotRows(rows)
	if err != nil {
		return nil, err
	}
	for i, j := 0, len(desc)-1; i < j; i, j = i+1, j-1 {
		desc[i], desc[j] = desc[j], desc[i]
	}
	return desc, nil
}

func scanEquitySnapshotRows(rows *sql.Rows) ([]domain.EquitySnapshot, error) {
	out := make([]domain.EquitySnapshot, 0)
	for rows.Next() {
		var r domain.EquitySnapshot
		var mvS, cbS, plS, dcS, cashS, totS, cfS string
		if err := rows.Scan(
			&r.Granularity, &r.BucketKey, &r.Day, &r.Timestamp,
			&mvS, &cbS, &plS, &dcS, &cashS, &totS,
			&r.PricedCount, &r.TotalCount, &r.CoverageRatio, &cfS,
		); err != nil {
			return nil, err
		}
		r.MarketValue = parseFastFloat2(mvS)
		r.CostBasis = parseFastFloat2(cbS)
		r.UnrealizedPL = parseFastFloat2(plS)
		r.DayChange = parseFastFloat2(dcS)
		r.Cash = parseFastFloat2(cashS)
		r.Total = parseFastFloat2(totS)
		r.NetCashFlow = parseFastFloat2(cfS)
		if r.Total <= 0 && (r.MarketValue > 0 || r.Cash != 0) {
			r.Total = math.Round((r.MarketValue+r.Cash)*100) / 100
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// downsampleIntradaySnapshots aggregates sorted intraday snapshots into coarser fixed-second buckets
// (e.g. 3600s = 1 hour for the 1w equity curve), taking the closing snapshot values of each bucket
// and summing additive NetCashFlow within the bucket.
func downsampleIntradaySnapshots(rows []domain.EquitySnapshot, bucketSeconds int64) []domain.EquitySnapshot {
	if bucketSeconds <= 0 || len(rows) == 0 {
		return rows
	}
	out := make([]domain.EquitySnapshot, 0, len(rows))
	for _, r := range rows {
		if r.Granularity != "intraday" || r.Timestamp <= 0 {
			out = append(out, r)
			continue
		}
		bucketTS := (r.Timestamp / bucketSeconds) * bucketSeconds
		bucketKey := strconv.FormatInt(bucketTS, 10)
		if n := len(out); n > 0 && out[n-1].Granularity == "intraday" && out[n-1].Timestamp == bucketTS {
			sumCF := domain.Float64(domain.D(out[n-1].NetCashFlow+r.NetCashFlow), 2)
			cur := r
			cur.Timestamp = bucketTS
			cur.BucketKey = bucketKey
			cur.NetCashFlow = sumCF
			out[n-1] = cur
		} else {
			cur := r
			cur.Timestamp = bucketTS
			cur.BucketKey = bucketKey
			out = append(out, cur)
		}
	}
	return out
}

func countDistinctDays(rows []domain.EquitySnapshot) int {
	seen := make(map[string]struct{}, len(rows))
	for _, r := range rows {
		if r.Day != "" {
			seen[r.Day] = struct{}{}
		}
	}
	return len(seen)
}

func mergeDailyAndIntraday(dailyRows, intradayRows []domain.EquitySnapshot) []domain.EquitySnapshot {
	if len(intradayRows) == 0 {
		return dailyRows
	}
	firstIntraDay := intradayRows[0].Day
	merged := make([]domain.EquitySnapshot, 0, len(dailyRows)+len(intradayRows))
	for _, d := range dailyRows {
		if firstIntraDay == "" || d.Day < firstIntraDay {
			merged = append(merged, d)
		}
	}
	merged = append(merged, intradayRows...)
	if len(merged) < 2 && len(dailyRows) >= 2 {
		return dailyRows
	}
	return merged
}

// normalizeSnapshotCashSeries repairs legacy pre-v3 snapshot rows where cash_total defaulted to 0
// before cash tracking was enabled, preventing a synthetic vertical jump in total_nav.
func normalizeSnapshotCashSeries(rows []domain.EquitySnapshot) []domain.EquitySnapshot {
	if len(rows) < 2 {
		return rows
	}
	const legacyPreV3Cutoff = "2026-01-01"
	firstCashIdx := -1
	var firstCashVal float64
	for i, r := range rows {
		if r.Cash != 0 {
			firstCashIdx = i
			firstCashVal = r.Cash
			break
		}
	}
	if firstCashIdx > 0 && rows[firstCashIdx].NetCashFlow == 0 {
		for i := 0; i < firstCashIdx; i++ {
			if rows[i].Day != "" && rows[i].Day < legacyPreV3Cutoff && rows[i].Cash == 0 && rows[i].NetCashFlow == 0 && rows[i].MarketValue > 0 {
				diff := rows[i].Total - rows[i].MarketValue
				if diff > -0.05 && diff < 0.05 {
					rows[i].Cash = firstCashVal
					rows[i].Total = domain.Float64(domain.D(rows[i].MarketValue+firstCashVal), 2)
				}
			}
		}
	}
	return rows
}

// LatestDailySnapshot returns the most recent daily snapshot if any.
func (s *Store) LatestDailySnapshot(ctx context.Context) (domain.EquitySnapshot, bool, error) {
	var r domain.EquitySnapshot
	var mvS, cbS, plS, dcS, cashS, totS, cfS string
	err := s.reader.QueryRowContext(ctx, `
		SELECT granularity, bucket_key, day, ts, market_value, cost_basis, unrealized_pl,
		       day_change, cash_total, total_nav, priced_count, total_count, coverage_ratio, net_cash_flow
		FROM equity_snapshots WHERE granularity = 'daily' ORDER BY day DESC LIMIT 1
	`).Scan(
		&r.Granularity, &r.BucketKey, &r.Day, &r.Timestamp,
		&mvS, &cbS, &plS, &dcS, &cashS, &totS,
		&r.PricedCount, &r.TotalCount, &r.CoverageRatio, &cfS,
	)
	if err == sql.ErrNoRows {
		return domain.EquitySnapshot{}, false, nil
	}
	if err != nil {
		return domain.EquitySnapshot{}, false, err
	}
	r.MarketValue = domain.Float64(domain.D(mvS), 2)
	r.CostBasis = domain.Float64(domain.D(cbS), 2)
	r.UnrealizedPL = domain.Float64(domain.D(plS), 2)
	r.DayChange = domain.Float64(domain.D(dcS), 2)
	r.Cash = domain.Float64(domain.D(cashS), 2)
	r.Total = domain.Float64(domain.D(totS), 2)
	r.NetCashFlow = domain.Float64(domain.D(cfS), 2)
	return r, true, nil
}

// LatestIntradaySnapshot returns the most recent intraday snapshot if any.
func (s *Store) LatestIntradaySnapshot(ctx context.Context) (domain.EquitySnapshot, bool, error) {
	rows, err := s.queryLatestIntradaySnapshots(ctx, 1)
	if err != nil || len(rows) == 0 {
		return domain.EquitySnapshot{}, false, err
	}
	return rows[0], true, nil
}
