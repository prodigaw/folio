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

func isStrictlyNormalizedLongHorizon(bars []KlineBar, ktype int) bool {
	if len(bars) <= 1 {
		return true
	}
	prevTime := bars[0].Time
	prevBucket := KlinePeriodBucket(prevTime, ktype)
	for i := 1; i < len(bars); i++ {
		t := bars[i].Time
		if t < prevTime {
			return false
		}
		b := KlinePeriodBucket(t, ktype)
		if b <= prevBucket {
			return false
		}
		prevTime = t
		prevBucket = b
	}
	return true
}

// MergeKlineBars merges supplemental extra bars into base bars sorted ascending by timestamp.
// For intraday intervals, exact timestamps deduplicate with extra winning.
// For long-horizon intervals (daily/weekly/monthly/quarterly/yearly), bars in the same calendar
// period bucket deduplicate with extra ALWAYS winning over base (even when timestamp offsets differ,
// such as Schwab 05:00 UTC intraday vs 06:00 UTC settled, or Schwab vs Moomoo daily anchors).
func MergeKlineBars(base, extra []KlineBar, ktype int) []KlineBar {
	if len(extra) == 0 {
		if IsLongHorizonKType(ktype) && isStrictlyNormalizedLongHorizon(base, ktype) {
			return append([]KlineBar(nil), base...)
		}
		return NormalizeKlineBars(base, ktype)
	}
	if len(base) == 0 {
		return NormalizeKlineBars(extra, ktype)
	}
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

	var normBase []KlineBar
	if isStrictlyNormalizedLongHorizon(base, ktype) {
		normBase = base
	} else {
		normBase = NormalizeKlineBars(base, ktype)
	}
	normExtra := NormalizeKlineBars(extra, ktype)
	if len(normExtra) == 0 {
		return append([]KlineBar(nil), normBase...)
	}

	// Fast tail-merge path: binary-search the earliest overlapping period bucket in normBase
	// so thousands of immutable historical bars are copied directly without map/sort overhead.
	minExtraBucket := KlinePeriodBucket(normExtra[0].Time, ktype)
	cut := sort.Search(len(normBase), func(i int) bool {
		return KlinePeriodBucket(normBase[i].Time, ktype) >= minExtraBucket
	})

	tailBase := normBase[cut:]
	byBucket := make(map[int64]KlineBar, len(tailBase)+len(normExtra))
	for _, b := range tailBase {
		byBucket[KlinePeriodBucket(b.Time, ktype)] = b
	}
	for _, b := range normExtra {
		byBucket[KlinePeriodBucket(b.Time, ktype)] = b
	}
	mergedTail := make([]KlineBar, 0, len(byBucket))
	for _, b := range byBucket {
		mergedTail = append(mergedTail, b)
	}
	sort.Slice(mergedTail, func(i, j int) bool {
		return mergedTail[i].Time < mergedTail[j].Time
	})

	out := make([]KlineBar, 0, cut+len(mergedTail))
	out = append(out, normBase[:cut]...)
	out = append(out, mergedTail...)
	return out
}

// AggregateDailyBarsToPeriod derives exact weekly (3), monthly (4), quarterly (11), or yearly (5)
// OHLCV bars from sorted daily bars in O(N) time without any upstream network roundtrip.
// Each bucket preserves the first trading day's timestamp & Open, period High/Low, last trading day's
// Close, and summed Volume.
func AggregateDailyBarsToPeriod(daily []KlineBar, ktype int) []KlineBar {
	if len(daily) == 0 {
		return nil
	}
	switch ktype {
	case 3, 4, 11, 5:
	default:
		return append([]KlineBar(nil), daily...)
	}
	norm := daily
	if !isStrictlyNormalizedLongHorizon(daily, 2) {
		norm = NormalizeKlineBars(daily, 2)
	}
	estCap := len(norm)/5 + 1
	switch ktype {
	case 4:
		estCap = len(norm)/21 + 1
	case 11:
		estCap = len(norm)/63 + 1
	case 5:
		estCap = len(norm)/252 + 1
	}
	out := make([]KlineBar, 0, estCap)
	var curBucket int64
	hasCur := false
	for _, b := range norm {
		if b.Time <= 0 || b.Close <= 0 {
			continue
		}
		bucket := KlinePeriodBucket(b.Time, ktype)
		if !hasCur || bucket != curBucket {
			out = append(out, b)
			curBucket = bucket
			hasCur = true
			continue
		}
		last := &out[len(out)-1]
		if b.High > last.High {
			last.High = b.High
		}
		if b.Low > 0 && (last.Low <= 0 || b.Low < last.Low) {
			last.Low = b.Low
		}
		last.Close = b.Close
		last.Volume += b.Volume
	}
	return out
}
