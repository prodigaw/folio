package sqlite

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"strconv"
	"time"

	"folio/internal/domain"
)

// RecordEquitySnapshots persists both the 10-minute intraday bucket (40d retention)
// and the display-timezone daily snapshot (450d retention).
func (s *Store) RecordEquitySnapshots(ctx context.Context, snap domain.EquitySnapshot) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	bucketTS := (snap.Timestamp / 600) * 600
	intradayKey := strconv.FormatInt(bucketTS, 10)
	dailyKey := snap.Day
	if dailyKey == "" {
		dailyKey = time.Unix(snap.Timestamp, 0).UTC().Format("2006-01-02")
	}

	return s.WithTx(ctx, func(tx *sql.Tx) error {
		upsertSQL := `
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
				net_cash_flow = excluded.net_cash_flow,
				updated_at = excluded.updated_at
		`
		mv := fmt.Sprintf("%.2f", snap.MarketValue)
		cb := fmt.Sprintf("%.2f", snap.CostBasis)
		pl := fmt.Sprintf("%.2f", snap.UnrealizedPL)
		dc := fmt.Sprintf("%.2f", snap.DayChange)
		cash := fmt.Sprintf("%.2f", snap.Cash)
		tot := fmt.Sprintf("%.2f", snap.Total)
		cf := fmt.Sprintf("%.2f", snap.NetCashFlow)

		if _, err := tx.ExecContext(ctx, upsertSQL,
			"intraday", intradayKey, dailyKey, bucketTS, mv, cb, pl, dc, cash, tot,
			snap.PricedCount, snap.TotalCount, snap.CoverageRatio, cf, nowISO,
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, upsertSQL,
			"daily", dailyKey, dailyKey, snap.Timestamp, mv, cb, pl, dc, cash, tot,
			snap.PricedCount, snap.TotalCount, snap.CoverageRatio, cf, nowISO,
		); err != nil {
			return err
		}

		// Retention pruning: intraday 40 days, daily 450 days
		cutoffIntraday := snap.Timestamp - 40*86400
		_, _ = tx.ExecContext(ctx, `DELETE FROM equity_snapshots WHERE granularity = 'intraday' AND ts < ?`, cutoffIntraday)
		cutoffDay := time.Unix(snap.Timestamp, 0).UTC().AddDate(0, 0, -450).Format("2006-01-02")
		_, _ = tx.ExecContext(ctx, `DELETE FROM equity_snapshots WHERE granularity = 'daily' AND day < ?`, cutoffDay)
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

// QueryEquityCurve returns snapshots by calendar date/time window (NOT broken row-count slicing!).
func (s *Store) QueryEquityCurve(ctx context.Context, rangeKey string, daysFallback int) ([]domain.EquitySnapshot, error) {
	now := time.Now().UTC()
	var gran string
	var sinceTS int64
	var sinceDay string

	switch rangeKey {
	case "1d":
		gran = "intraday"
		sinceTS = now.Add(-36 * time.Hour).Unix()
	case "1w":
		gran = "intraday"
		sinceTS = now.AddDate(0, 0, -7).Unix()
		sinceDay = now.AddDate(0, 0, -7).Format("2006-01-02")
	case "1m":
		gran = "daily"
		sinceDay = now.AddDate(0, 0, -31).Format("2006-01-02")
	case "3m":
		gran = "daily"
		sinceDay = now.AddDate(0, -3, 0).Format("2006-01-02")
	case "6m":
		gran = "daily"
		sinceDay = now.AddDate(0, -6, 0).Format("2006-01-02")
	case "ytd":
		gran = "daily"
		sinceDay = fmt.Sprintf("%04d-01-01", now.Year())
	case "1y":
		gran = "daily"
		sinceDay = now.AddDate(-1, 0, 0).Format("2006-01-02")
	default:
		gran = "daily"
		if daysFallback <= 0 {
			daysFallback = 120
		}
		sinceDay = now.AddDate(0, 0, -daysFallback).Format("2006-01-02")
	}

	out, err := s.querySnapshotsWindow(ctx, gran, sinceTS, sinceDay)
	if err != nil {
		return nil, err
	}

	// For 1d: if market was closed >36h (weekend/holiday) or the 36h window contains only dead-flat
	// closed-market snapshots, load recent intraday history to recover the latest active trading session.
	if rangeKey == "1d" {
		if len(out) < 2 || !hasSnapshotMovement(out) {
			if recent, err := s.queryLatestIntradaySnapshots(ctx, 480); err == nil && len(recent) >= 2 {
				if active := sliceLatestActiveTradingWindow(recent, 28*3600); len(active) >= 2 {
					out = active
				} else if len(out) < 2 {
					out = recent
					if len(out) > 48 {
						out = out[len(out)-48:]
					}
				}
			} else if len(out) < 2 {
				if dailyFallback, err := s.querySnapshotsWindow(ctx, "daily", 0, now.AddDate(0, 0, -10).Format("2006-01-02")); err == nil && len(dailyFallback) >= 2 {
					out = dailyFallback
				}
			}
		}
		out = trimIntraday1DPlateaus(out)
	}

	// For 1w: downsample 10-minute intraday snapshots into 30-minute (1800s) buckets
	// while keeping 1d at native 10-minute resolution. Compress long weekend/closed flat runs
	// so closed hours don't swallow the weekly trajectory.
	if rangeKey == "1w" {
		rawIntraday := out
		out = downsampleIntradaySnapshots(rawIntraday, 1800)
		out = compressIntradayFlatRuns(out)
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
		r.MarketValue = domain.Float64(domain.D(mvS), 2)
		r.CostBasis = domain.Float64(domain.D(cbS), 2)
		r.UnrealizedPL = domain.Float64(domain.D(plS), 2)
		r.DayChange = domain.Float64(domain.D(dcS), 2)
		r.Cash = domain.Float64(domain.D(cashS), 2)
		r.Total = domain.Float64(domain.D(totS), 2)
		r.NetCashFlow = domain.Float64(domain.D(cfS), 2)
		if r.Total <= 0 && (r.MarketValue > 0 || r.Cash != 0) {
			r.Total = domain.Float64(domain.D(r.MarketValue+r.Cash), 2)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// downsampleIntradaySnapshots aggregates sorted intraday snapshots into coarser fixed-second buckets
// (e.g. 1800s = 30 minutes for the 1w equity curve), taking the closing snapshot values of each bucket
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

func sameSnapshotState(anchor, cand domain.EquitySnapshot) bool {
	return math.Abs(anchor.Total-cand.Total) < 0.005 &&
		math.Abs(anchor.MarketValue-cand.MarketValue) < 0.005 &&
		math.Abs(anchor.Cash-cand.Cash) < 0.005 &&
		cand.NetCashFlow == 0
}

func hasSnapshotMovement(rows []domain.EquitySnapshot) bool {
	if len(rows) < 2 {
		return false
	}
	first := rows[0]
	for i := 1; i < len(rows); i++ {
		if !sameSnapshotState(first, rows[i]) {
			return true
		}
	}
	return false
}

// sliceLatestActiveTradingWindow finds the most recent moving intraday snapshot and returns
// up to windowSec of history ending there, preventing weekend/holiday flatlines from pushing
// the last active session out of the 1d view.
func sliceLatestActiveTradingWindow(rows []domain.EquitySnapshot, windowSec int64) []domain.EquitySnapshot {
	if len(rows) < 2 {
		return nil
	}
	lastMoveIdx := -1
	for i := len(rows) - 1; i >= 1; i-- {
		if !sameSnapshotState(rows[i-1], rows[i]) {
			lastMoveIdx = i
			break
		}
	}
	if lastMoveIdx < 1 {
		return nil
	}
	cutoffTS := rows[lastMoveIdx].Timestamp - windowSec
	startIdx := 0
	for startIdx < lastMoveIdx && rows[startIdx].Timestamp < cutoffTS {
		startIdx++
	}
	return rows[startIdx : lastMoveIdx+1]
}

// trimIntraday1DPlateaus trims dead-flat closed-market plateaus (>=3 consecutive identical snapshots)
// from the head and tail of a 1d intraday curve while preserving boundary anchor points right before
// movement begins and right when the session closes.
func trimIntraday1DPlateaus(rows []domain.EquitySnapshot) []domain.EquitySnapshot {
	if len(rows) < 4 || !hasSnapshotMovement(rows) {
		return rows
	}
	end := len(rows) - 1
	for end > 0 && rows[end].Granularity == "intraday" && rows[end-1].Granularity == "intraday" && sameSnapshotState(rows[end-1], rows[end]) {
		end--
	}
	if (len(rows)-1)-end < 2 {
		end = len(rows) - 1
	}

	start := 0
	for start < end && rows[start].Granularity == "intraday" && rows[start+1].Granularity == "intraday" && sameSnapshotState(rows[start], rows[start+1]) {
		start++
	}
	if start < 2 {
		start = 0
	}

	if end-start+1 < 2 {
		return rows
	}
	return rows[start : end+1]
}

// compressIntradayFlatRuns collapses long weekend/holiday closed plateaus (>=4 identical 30m intraday buckets)
// in 1w curves so 48h of flat weekend rows do not dominate the 7-day chart.
func compressIntradayFlatRuns(rows []domain.EquitySnapshot) []domain.EquitySnapshot {
	if len(rows) < 5 || !hasSnapshotMovement(rows) {
		return rows
	}
	out := make([]domain.EquitySnapshot, 0, len(rows))
	i := 0
	for i < len(rows) {
		if rows[i].Granularity != "intraday" {
			out = append(out, rows[i])
			i++
			continue
		}
		j := i + 1
		for j < len(rows) && rows[j].Granularity == "intraday" && sameSnapshotState(rows[i], rows[j]) {
			j++
		}
		runLen := j - i
		if runLen >= 4 {
			out = append(out, rows[i])
			// Keep the closing boundary only for interior runs; drop dead trailing weekend flatline
			if j < len(rows) {
				out = append(out, rows[j-1])
			}
		} else {
			out = append(out, rows[i:j]...)
		}
		i = j
	}
	if len(out) < 2 {
		return rows
	}
	return out
}
