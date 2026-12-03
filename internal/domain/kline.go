package domain

import (
	"sort"
	"time"
)

// IsLongHorizonKType reports whether ktype represents a calendar-period K-line
// (daily, weekly, monthly, quarterly, or yearly) rather than an intraday interval.
func IsLongHorizonKType(ktype int) bool {
	return ktype == 2 || ktype == 3 || ktype == 4 || ktype == 5 || ktype == 11
}

// KlinePeriodBucket maps a Unix timestamp (seconds) into its canonical UTC calendar bucket key
// for long-horizon K-lines so dual-anchored upstream bars for the same trading period
// (e.g. Schwab's 05:00 UTC preliminary EST bar and 06:00 UTC settled CST bar on the same day)
// collapse cleanly into a single candle. For intraday intervals, returns ts unchanged.
func KlinePeriodBucket(ts int64, ktype int) int64 {
	if ts <= 0 || !IsLongHorizonKType(ktype) {
		return ts
	}
	t := time.Unix(ts, 0).UTC()
	y, m, d := t.Date()
	switch ktype {
	case 2: // daily (UTC calendar day)
		return int64(y)*10000 + int64(m)*100 + int64(d)
	case 3: // weekly (UTC ISO week)
		iy, iw := t.ISOWeek()
		return int64(iy)*100 + int64(iw)
	case 4: // monthly (UTC year-month)
		return int64(y)*100 + int64(m)
	case 11: // quarterly (UTC year-quarter)
		return int64(y)*10 + int64(m-1)/3 + 1
	case 5: // yearly (UTC year)
		return int64(y)
	default:
		return ts
	}
}

// UTCDayBounds returns the inclusive start and exclusive end Unix timestamps (seconds)
// for the UTC calendar day containing ts.
func UTCDayBounds(ts int64) (int64, int64) {
	t := time.Unix(ts, 0).UTC()
	start := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC).Unix()
	return start, start + 86400
}

// NormalizeKlineBars returns bars sorted ascending by timestamp with duplicate bars in the
// same period bucket collapsed, keeping the later bar (e.g. settled 06:00 UTC over preliminary 05:00 UTC).
func NormalizeKlineBars(bars []KlineBar, ktype int) []KlineBar {
	if len(bars) <= 1 {
		return append([]KlineBar(nil), bars...)
	}
	out := append([]KlineBar(nil), bars...)
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Time < out[j].Time
	})
	if !IsLongHorizonKType(ktype) {
		dedup := out[:0]
		for _, b := range out {
			if len(dedup) > 0 && dedup[len(dedup)-1].Time == b.Time {
				dedup[len(dedup)-1] = b
			} else {
				dedup = append(dedup, b)
			}
		}
		return dedup
	}

	dedup := out[:0]
	var prevBucket int64
	for _, b := range out {
		bucket := KlinePeriodBucket(b.Time, ktype)
		if len(dedup) > 0 && prevBucket == bucket {
			dedup[len(dedup)-1] = b
		} else {
			dedup = append(dedup, b)
			prevBucket = bucket
		}
	}
	return dedup
}

// MergeKlineBars merges supplemental extra bars into base bars sorted ascending by timestamp.
// For intraday intervals, exact timestamps deduplicate with extra winning.
// For long-horizon intervals (daily/weekly/monthly/quarterly/yearly), bars in the same calendar
// period bucket deduplicate with extra ALWAYS winning over base (even when timestamp offsets differ,
// such as Schwab 05:00 UTC intraday vs 06:00 UTC settled, or Schwab vs Moomoo daily anchors).
func MergeKlineBars(base, extra []KlineBar, ktype int) []KlineBar {
	if !IsLongHorizonKType(ktype) {
		combined := make([]KlineBar, 0, len(base)+len(extra))
		combined = append(combined, base...)
		combined = append(combined, extra...)
		sort.SliceStable(combined, func(i, j int) bool {
			return combined[i].Time < combined[j].Time
		})
		out := combined[:0]
		for _, b := range combined {
			if len(out) > 0 && out[len(out)-1].Time == b.Time {
				out[len(out)-1] = b
			} else {
				out = append(out, b)
			}
		}
		return out
	}

	normBase := NormalizeKlineBars(base, ktype)
	normExtra := NormalizeKlineBars(extra, ktype)
	byBucket := make(map[int64]KlineBar, len(normBase)+len(normExtra))
	for _, b := range normBase {
		byBucket[KlinePeriodBucket(b.Time, ktype)] = b
	}
	for _, b := range normExtra {
		byBucket[KlinePeriodBucket(b.Time, ktype)] = b
	}
	out := make([]KlineBar, 0, len(byBucket))
	for _, b := range byBucket {
		out = append(out, b)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Time < out[j].Time
	})
	return out
}
