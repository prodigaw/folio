package quotes

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"sort"
	"strings"
	"time"

	"folio/internal/domain"
	"github.com/shopspring/decimal"
)

// RefreshBenchmarks updates SPX/.NDX/VIX global pulse and caches SPY/QQQ daily bars in SQLite.
func (s *Service) RefreshBenchmarks(ctx context.Context) []PulseItem {
	if s.cfgMgr.IsMock() {
		pulse := GenerateMockPulse()
		s.mu.Lock()
		s.pulseCache = pulse
		s.pulseAt = time.Now()
		s.mu.Unlock()
		for _, sym := range []string{"SPY", "QQQ"} {
			if existing, _ := s.store.QueryBenchmarkBars(ctx, sym, "daily", time.Now().AddDate(-1, 0, -5).Format("2006-01-02")); len(existing) < 30 {
				_ = s.store.UpsertBenchmarkBars(ctx, GenerateMockBenchmarkBars(sym, 260))
			}
		}
		if s.hub != nil {
			s.hub.Broadcast("pulse", pulse)
		}
		return append([]PulseItem(nil), pulse...)
	}

	ch := s.benchSF.DoChan("benchmarks", func() (any, error) {
		parentCtx := s.bgCtx
		if parentCtx == nil {
			parentCtx = context.WithoutCancel(ctx)
		}
		bgCtx, cancel := context.WithTimeout(parentCtx, 30*time.Second)
		defer cancel()

		var pulse []PulseItem
		hasNDX := false
		if s.schwabCli != nil && s.schwabCli.Enabled() {
			if qs, err := s.schwabCli.GetMarketQuotes(bgCtx, []string{"$SPX", "$NDX", "$VIX"}); err == nil {
				specs := []struct{ reqSym, outSym, label string }{
					{"$SPX", "$SPX", "标普500"},
					{"$NDX", ".NDX", "纳指100"},
					{"$VIX", "$VIX", "VIX恐慌"},
				}
				for _, sp := range specs {
					if q, ok := qs[sp.reqSym]; ok {
						pricePtr := q.LastPrice
						if pricePtr == nil || !pricePtr.GreaterThan(domain.Zero) {
							pricePtr = q.PrevClose
						}
						if pricePtr == nil || !pricePtr.GreaterThan(domain.Zero) {
							continue
						}
						p := domain.Float64(*pricePtr, 2)
						prev := p
						if q.PrevClose != nil && q.PrevClose.GreaterThan(domain.Zero) {
							prev = domain.Float64(*q.PrevClose, 2)
						}
						chg := math.Round((p-prev)*100) / 100
						chgPct := 0.0
						if prev > 0 {
							chgPct = math.Round(((p/prev)-1)*10000) / 100
						}
						if sp.outSym == ".NDX" {
							hasNDX = true
						}
						pulse = append(pulse, PulseItem{
							Symbol: sp.outSym, Label: sp.label, Price: p, PrevClose: prev, Change: chg, ChangePct: chgPct, Source: "schwab",
						})
					}
				}
			} else {
				slog.Warn("schwab benchmark pulse failed", "err", err)
			}
		}

		// If Schwab returned pulse items without $NDX, supplement .NDX from moomoo US..NDX
		if len(pulse) > 0 && !hasNDX && s.moomooCli != nil && s.moomooCli.Enabled() {
			if snap, err := s.moomooCli.Snapshot(bgCtx, []string{"US..NDX"}); err == nil {
				if q, ok := snap["US..NDX"]; ok && q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
					p := domain.Float64(*q.LastPrice, 2)
					prev := p
					if q.PrevClose != nil && q.PrevClose.GreaterThan(domain.Zero) {
						prev = domain.Float64(*q.PrevClose, 2)
					}
					chg := math.Round((p-prev)*100) / 100
					chgPct := 0.0
					if prev > 0 {
						chgPct = math.Round(((p/prev)-1)*10000) / 100
					}
					ndxItem := PulseItem{
						Symbol: ".NDX", Label: "纳指100", Price: p, PrevClose: prev, Change: chg, ChangePct: chgPct, Source: "moomoo",
					}
					// Insert right after $SPX (index 1) so display order matches 标普500 / 纳指100 / VIX
					if len(pulse) >= 1 && pulse[0].Symbol == "$SPX" {
						pulse = append(pulse[:1], append([]PulseItem{ndxItem}, pulse[1:]...)...)
					} else {
						pulse = append(pulse, ndxItem)
					}
				} else {
					slog.Warn("moomoo .NDX pulse supplement missing US..NDX", "count", len(snap))
				}
			} else {
				slog.Warn("moomoo .NDX pulse supplement failed", "err", err)
			}
		}

		// Fallback pulse via moomoo snapshot if Schwab unavailable
		if len(pulse) == 0 && s.moomooCli != nil && s.moomooCli.Enabled() {
			if snap, err := s.moomooCli.Snapshot(bgCtx, []string{"US..SPX", "US..NDX"}); err == nil {
				for _, spec := range []struct{ code, sym, label string }{
					{"US..SPX", "$SPX", "标普500"},
					{"US..NDX", ".NDX", "纳指100"},
				} {
					if q, ok := snap[spec.code]; ok && q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
						p := domain.Float64(*q.LastPrice, 2)
						prev := p
						if q.PrevClose != nil && q.PrevClose.GreaterThan(domain.Zero) {
							prev = domain.Float64(*q.PrevClose, 2)
						}
						chg := math.Round((p-prev)*100) / 100
						chgPct := 0.0
						if prev > 0 {
							chgPct = math.Round(((p/prev)-1)*10000) / 100
						}
						pulse = append(pulse, PulseItem{
							Symbol: spec.sym, Label: spec.label, Price: p, PrevClose: prev, Change: chg, ChangePct: chgPct, Source: "moomoo",
						})
					}
				}
			} else {
				slog.Warn("moomoo benchmark pulse fallback failed", "err", err)
			}
		}

		// Cache SPY & QQQ daily benchmark bars (at most once per 4 hours unless empty)
		for _, sym := range []string{"SPY", "QQQ"} {
			existing, _ := s.store.QueryBenchmarkBars(bgCtx, sym, "daily", time.Now().AddDate(-1, 0, -5).Format("2006-01-02"))
			needRefresh := len(existing) < 20
			if !needRefresh && len(existing) > 0 {
				lastUpd := existing[len(existing)-1].UpdatedAt
				if t, err := time.Parse(time.RFC3339, lastUpd); err != nil || time.Since(t) > 4*time.Hour {
					needRefresh = true
				}
			}
			if needRefresh {
				var kbars []domain.KlineBar
				var err error
				if s.schwabCli != nil && s.schwabCli.Enabled() {
					kbars, err = s.schwabCli.GetPriceHistory(bgCtx, sym, 2, 260, false)
				}
				if (err != nil || len(kbars) == 0) && s.moomooCli != nil && s.moomooCli.Enabled() {
					kbars, err = s.moomooCli.Klines(bgCtx, "US."+sym, 2, 260, s.nowETDate(), false)
				}
				if err == nil && len(kbars) > 0 {
					bBars := make([]domain.BenchmarkBar, 0, len(kbars))
					for _, kb := range kbars {
						bBars = append(bBars, domain.BenchmarkBar{
							Symbol:      sym,
							Granularity: "daily",
							BarDate:     time.Unix(kb.Time, 0).UTC().Format("2006-01-02"),
							Timestamp:   kb.Time,
							Open:        kb.Open,
							High:        kb.High,
							Low:         kb.Low,
							Close:       kb.Close,
							Volume:      kb.Volume,
						})
					}
					_ = s.store.UpsertBenchmarkBars(bgCtx, bBars)
				}
			}
		}

		// Record live 5-minute intraday benchmark ticks for SPY & QQQ across ALL sessions
		// (pre-market, regular, post-market, and overnight!) so 1D/1W benchmark curves reflect real movement.
		if s.clock != nil {
			sess := s.clock.EffectiveSession(time.Now())
			if sess == "pre" || sess == "regular" || sess == "post" || sess == "overnight" {
				s.recordLiveBenchmarkETFIntraday(bgCtx, sess)
			}
		}

		if len(pulse) > 0 {
			summary := make([]string, 0, len(pulse))
			for _, it := range pulse {
				summary = append(summary, fmt.Sprintf("%s=%.2f(%s)", it.Symbol, it.Price, it.Source))
			}
			slog.Info("benchmarks pulse refreshed", "items", strings.Join(summary, ", "))
			s.mu.Lock()
			s.pulseCache = append([]PulseItem(nil), pulse...)
			s.pulseAt = time.Now()
			s.mu.Unlock()
			if s.hub != nil {
				s.hub.Broadcast("pulse", pulse)
			}
		}
		return pulse, nil
	})
	select {
	case rslt := <-ch:
		if res, ok := rslt.Val.([]PulseItem); ok {
			return append([]PulseItem(nil), res...)
		}
	case <-ctx.Done():
	}
	return nil
}

func (s *Service) GetPulse(ctx context.Context) []PulseItem {
	s.mu.RLock()
	cached := append([]PulseItem(nil), s.pulseCache...)
	age := time.Since(s.pulseAt)
	s.mu.RUnlock()
	if len(cached) > 0 && age < 60*time.Second {
		return cached
	}
	if s.cfgMgr.IsMock() {
		return s.RefreshBenchmarks(ctx)
	}
	if len(cached) > 0 {
		// Stale-While-Revalidate: return cached pulse immediately and refresh asynchronously via singleflight.
		s.goBackground("pulse-swr", func(parentCtx context.Context) {
			_, _, _ = s.benchSF.Do("pulse", func() (any, error) {
				bgCtx, cancel := context.WithTimeout(parentCtx, 8*time.Second)
				defer cancel()
				return s.RefreshBenchmarks(bgCtx), nil
			})
		})
		return cached
	}
	// Cold cache: wait via DoChan so RefreshBenchmarks' 30s WithoutCancel cannot defeat the 5s timeout (e.g. SSE handshake).
	fetchCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	resCh := s.benchSF.DoChan("pulse", func() (any, error) {
		parentCtx, done, ok := s.tryAcquireBG()
		if !ok {
			return nil, nil
		}
		defer done()
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("pulse refresh panicked", "recover", rec)
			}
		}()
		rCtx, rCancel := context.WithTimeout(parentCtx, 8*time.Second)
		defer rCancel()
		return s.RefreshBenchmarks(rCtx), nil
	})
	select {
	case res := <-resCh:
		if items, ok := res.Val.([]PulseItem); ok && len(items) > 0 {
			return append([]PulseItem(nil), items...)
		}
		return nil
	case <-fetchCtx.Done():
		return nil
	}
}

// pickStrictSessionPrice selects ONLY a true active-session trade price without falling back
// to a stale regular-session LastPrice during extended or overnight sessions.
// Used for benchmark intraday sampling so a transient missing NightPrice/PrePrice/PostPrice
// (or Schwab fallback during overnight) never injects Friday's/yesterday's regular close
// into the intraday timeline and causes a fake V-shaped cliff.
func pickStrictSessionPrice(q domain.Quote, session string) (*decimal.Decimal, string, bool) {
	prefix := "moomoo"
	if q.Source == "schwab" {
		prefix = "schwab"
	}
	switch session {
	case "pre":
		if q.PrePrice != nil && q.PrePrice.GreaterThan(domain.Zero) {
			return q.PrePrice, prefix + "·盘前", true
		}
		return nil, "", false
	case "post":
		if q.PostPrice != nil && q.PostPrice.GreaterThan(domain.Zero) {
			return q.PostPrice, prefix + "·盘后", true
		}
		return nil, "", false
	case "overnight":
		if q.NightPrice != nil && q.NightPrice.GreaterThan(domain.Zero) {
			return q.NightPrice, prefix + "·夜盘", true
		}
		return nil, "", false
	case "regular", "":
		if q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
			return q.LastPrice, prefix, true
		}
		return nil, "", false
	default:
		return nil, "", false
	}
}

func quoteMatchesStrictSession(q domain.Quote, session string) bool {
	if q.LastPrice == nil || !q.LastPrice.GreaterThan(domain.Zero) {
		return false
	}
	if q.Session != session {
		return false
	}
	switch session {
	case "overnight":
		return strings.Contains(q.Source, "夜盘")
	case "pre":
		return strings.Contains(q.Source, "盘前")
	case "post":
		return strings.Contains(q.Source, "盘后")
	case "regular":
		return q.Source == "moomoo" || q.Source == "schwab" || q.Source == "schwab-wss"
	default:
		return false
	}
}

// recordLiveBenchmarkETFIntraday samples live SPY & QQQ session prices (including overnight NightPrice,
// pre-market PrePrice, regular LastPrice, and after-hours PostPrice) at most once every 2 minutes
// and stores 5-minute intraday buckets in SQLite benchmark_bars.
func (s *Service) recordLiveBenchmarkETFIntraday(ctx context.Context, session string) {
	s.mu.RLock()
	skipDB := !s.benchRecordedAt.IsZero() && time.Since(s.benchRecordedAt) < 2*time.Minute
	// Also keep in-memory live SPY/QQQ quotes fresh (< 50s) on every 60s benchmark tick so
	// /api/v1/bootstrap never experiences a cold liveBenchmarkPrice miss.
	spyQ, hasSPY := s.benchLiveQuotes["SPY"]
	qqqQ, hasQQQ := s.benchLiveQuotes["QQQ"]
	s.mu.RUnlock()
	memFresh := false
	if hasSPY && hasQQQ && spyQ.Session == session && qqqQ.Session == session {
		if t1, e1 := time.Parse(time.RFC3339, spyQ.AsOf); e1 == nil && time.Since(t1) < 50*time.Second {
			if t2, e2 := time.Parse(time.RFC3339, qqqQ.AsOf); e2 == nil && time.Since(t2) < 50*time.Second {
				memFresh = true
			}
		}
	}
	if skipDB && memFresh {
		return
	}
	fetched := s.fetchLiveBenchmarkETFQuotes(ctx, session)
	if len(fetched) == 0 || skipDB {
		return
	}
	now := time.Now().UTC()
	bucketTS := (now.Unix() / 300) * 300
	barDate := time.Unix(bucketTS, 0).UTC().Format("2006-01-02T15:04:05Z")
	var bars []domain.BenchmarkBar
	for _, sym := range []string{"SPY", "QQQ"} {
		q, ok := fetched[sym]
		if !ok || q.LastPrice == nil || !q.LastPrice.GreaterThan(domain.Zero) {
			continue
		}
		p := domain.Float64(*q.LastPrice, 4)
		bars = append(bars, domain.BenchmarkBar{
			Symbol:      sym,
			Granularity: "intraday",
			BarDate:     barDate,
			Timestamp:   bucketTS,
			Open:        p,
			High:        p,
			Low:         p,
			Close:       p,
			Volume:      0,
		})
	}
	if len(bars) > 0 && s.store != nil {
		if err := s.store.UpsertBenchmarkBars(ctx, bars); err == nil {
			s.mu.Lock()
			s.benchRecordedAt = time.Now()
			s.mu.Unlock()
		}
	}
}

func (s *Service) fetchLiveBenchmarkETFQuotes(ctx context.Context, session string) map[string]domain.Quote {
	out := map[string]domain.Quote{}
	nowISO := time.Now().UTC().Format(time.RFC3339)
	// 1) Moomoo snapshot first (supports overnight NightPrice + PrePrice + PostPrice + LastPrice)
	if s.moomooCli != nil && s.moomooCli.Enabled() {
		if snap, err := s.moomooCli.Snapshot(ctx, []string{"US.SPY", "US.QQQ"}); err == nil {
			for _, sym := range []string{"SPY", "QQQ"} {
				if q, ok := snap["US."+sym]; ok {
					picked, srcLabel, valid := pickStrictSessionPrice(q, session)
					if valid && picked != nil && picked.GreaterThan(domain.Zero) {
						q.Symbol = sym
						q.LastPrice = picked
						q.Session = session
						q.Source = srcLabel
						q.AsOf = nowISO
						out[sym] = q
					}
				}
			}
		}
	}
	// 2) Schwab fallback for any missing ETF (skip during overnight — Schwab has no 24h overnight feed,
	//    and falling back to Friday/previous regular LastPrice would inject a stale price cliff)
	var missing []string
	if session != "overnight" {
		for _, sym := range []string{"SPY", "QQQ"} {
			if _, ok := out[sym]; !ok {
				missing = append(missing, sym)
			}
		}
	}
	if len(missing) > 0 && s.schwabCli != nil && s.schwabCli.Enabled() {
		if sq, err := s.schwabCli.GetMarketQuotes(ctx, missing); err == nil {
			for _, sym := range missing {
				if q, ok := sq[sym]; ok {
					picked, srcLabel, valid := pickStrictSessionPrice(q, session)
					if valid && picked != nil && picked.GreaterThan(domain.Zero) {
						q.Symbol = sym
						q.LastPrice = picked
						q.Session = session
						q.Source = srcLabel
						q.AsOf = nowISO
						out[sym] = q
					}
				}
			}
		}
	}
	if len(out) > 0 {
		s.mu.Lock()
		for k, v := range out {
			s.benchLiveQuotes[k] = v
		}
		s.mu.Unlock()
	}
	return out
}

func (s *Service) liveBenchmarkPrice(ctx context.Context, sym string) (float64, int64, bool) {
	u := strings.ToUpper(strings.TrimSpace(sym))
	if u == "" {
		return 0, 0, false
	}
	now := s.now()
	sess := "regular"
	if s.clock != nil {
		sess = s.clock.EffectiveSession(now)
	}
	if sess != "pre" && sess != "regular" && sess != "post" && sess != "overnight" {
		return 0, 0, false
	}
	s.mu.RLock()
	cachedQ, hasCached := s.benchLiveQuotes[u]
	s.mu.RUnlock()
	var stalePrice float64
	var staleTS int64
	if hasCached && cachedQ.Session == sess && cachedQ.LastPrice != nil && cachedQ.LastPrice.GreaterThan(domain.Zero) {
		if t, tErr := time.Parse(time.RFC3339, cachedQ.AsOf); tErr == nil {
			age := now.Sub(t)
			if age < 45*time.Second {
				return domain.Float64(*cachedQ.LastPrice, 4), t.UTC().Unix(), true
			}
			if age < 10*time.Minute {
				stalePrice = domain.Float64(*cachedQ.LastPrice, 4)
				staleTS = t.UTC().Unix()
			}
		}
	}
	// Stale-While-Revalidate: return warm same-session ETF quote immediately (<0.1ms) while refreshing
	// asynchronously so /api/v1/bootstrap never blocks on an upstream Moomoo/Schwab roundtrip.
	if stalePrice > 0 {
		if !s.cfgMgr.IsMock() {
			s.goBackground("live-etf-swr:"+sess, func(parentCtx context.Context) {
				_, _, _ = s.benchSF.Do("live-etf:"+sess, func() (any, error) {
					bgCtx, cancel := context.WithTimeout(parentCtx, 8*time.Second)
					defer cancel()
					return s.fetchLiveBenchmarkETFQuotes(bgCtx, sess), nil
				})
			})
		}
		return stalePrice, staleTS, true
	}
	// Check stored quotes first if user holds SPY/QQQ and it was updated within 3 minutes for the SAME active session
	if s.store != nil {
		if q, ok, err := s.store.GetQuote(ctx, u); err == nil && ok && quoteMatchesStrictSession(q, sess) {
			if t, tErr := time.Parse(time.RFC3339, q.AsOf); tErr == nil && time.Since(t) < 3*time.Minute {
				return domain.Float64(*q.LastPrice, 4), t.UTC().Unix(), true
			}
		}
	}
	if s.cfgMgr.IsMock() {
		return 0, 0, false
	}
	ch := s.benchSF.DoChan("live-etf:"+sess, func() (any, error) {
		fetchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 8*time.Second)
		defer cancel()
		return s.fetchLiveBenchmarkETFQuotes(fetchCtx, sess), nil
	})
	select {
	case res := <-ch:
		if fetched, ok := res.Val.(map[string]domain.Quote); ok {
			if q, ok := fetched[u]; ok && q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
				return domain.Float64(*q.LastPrice, 4), time.Now().UTC().Unix(), true
			}
		}
	case <-ctx.Done():
	}
	return 0, 0, false
}

// BenchmarkBarsForRange returns properly-granulated benchmark bars (SPY / QQQ) for any equity curve range:
//   - 1d / 1w: extended-hours 5-minute K-lines + recorded overnight/live intraday SQLite bars + live session tail
//   - 1m / 3m / 6m / ytd / 1y: SQLite daily bars + live today bar during active regular/post sessions
func (s *Service) BenchmarkBarsForRange(ctx context.Context, symbol, rangeKey string, rows []domain.EquitySnapshot) []domain.BenchmarkBar {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym == "" || len(rows) == 0 {
		return nil
	}
	isIntraday := rangeKey == "1d" || rangeKey == "1w"

	if s.cfgMgr.IsMock() {
		if isIntraday {
			return GenerateMockIntradayBenchmarkBars(sym, rangeKey, rows)
		}
		bars, _ := s.store.QueryBenchmarkBars(ctx, sym, "daily", rows[0].Day)
		if len(bars) < 2 {
			bars = GenerateMockBenchmarkBars(sym, 260)
		}
		return bars
	}

	if isIntraday {
		// Look back 4 days so Monday/post-holiday mornings retain Friday's persisted intraday close
		// even if upstream extended-hours 5m K-lines temporarily fail.
		sinceTS := rows[0].Timestamp - 4*24*3600
		if sinceTS < 0 {
			sinceTS = 0
		}
		byTS := map[int64]domain.BenchmarkBar{}

		// 1) Load persisted intraday benchmark ticks (includes overnight 夜盘 + pre/regular/post samples)
		if s.store != nil {
			if storedIntra, err := s.store.QueryBenchmarkBarsSinceTS(ctx, sym, "intraday", sinceTS); err == nil {
				for _, b := range storedIntra {
					if b.Timestamp > 0 && b.Close > 0 {
						b.Granularity = "intraday"
						byTS[b.Timestamp] = b
					}
				}
			}
		}

		// 2) Fetch extended-hours 5-minute K-lines (covers pre-market + regular + after-hours across ~10 days)
		if kbars, _, err := s.Klines(ctx, sym, 6, 0, true, false); err == nil && len(kbars) > 0 {
			for _, kb := range kbars {
				if kb.Time <= 0 || kb.Close <= 0 {
					continue
				}
				byTS[kb.Time] = domain.BenchmarkBar{
					Symbol:      sym,
					Granularity: "intraday",
					BarDate:     time.Unix(kb.Time, 0).UTC().Format("2006-01-02T15:04:05Z"),
					Timestamp:   kb.Time,
					Open:        kb.Open,
					High:        kb.High,
					Low:         kb.Low,
					Close:       kb.Close,
					Volume:      kb.Volume,
				}
			}
		}

		// 3) Append live session price ONLY during active sessions (pre/regular/post/overnight);
		//    never append a weekend/closed tick hours after Friday close.
		activeSess := ""
		if s.clock != nil {
			activeSess = s.clock.EffectiveSession(time.Now())
		}
		if activeSess == "" || activeSess == "pre" || activeSess == "regular" || activeSess == "post" || activeSess == "overnight" {
			if livePrice, liveTS, ok := s.liveBenchmarkPrice(ctx, sym); ok && livePrice > 0 {
				var maxTS int64
				for ts := range byTS {
					if ts > maxTS {
						maxTS = ts
					}
				}
				if liveTS > maxTS {
					byTS[liveTS] = domain.BenchmarkBar{
						Symbol:      sym,
						Granularity: "intraday",
						BarDate:     time.Unix(liveTS, 0).UTC().Format("2006-01-02T15:04:05Z"),
						Timestamp:   liveTS,
						Open:        livePrice,
						High:        livePrice,
						Low:         livePrice,
						Close:       livePrice,
					}
				}
			}
		}

		if len(byTS) >= 2 {
			merged := make([]domain.BenchmarkBar, 0, len(byTS))
			var earliestIntraTS int64
			for ts, b := range byTS {
				merged = append(merged, b)
				if earliestIntraTS == 0 || ts < earliestIntraTS {
					earliestIntraTS = ts
				}
			}
			// If rows start earlier than the earliest intraday bar, prepend earlier daily bars anchored at
			// their TRUE US market close timestamp (16:00 ET / 13:00 ET half-day) — NEVER at Schwab's
			// 06:00 UTC midnight-Chicago timestamp, which would inject end-of-day close 12h early and cause
			// a look-ahead square-wave jump!
			if s.store != nil && rows[0].Timestamp > 0 && rows[0].Timestamp < earliestIntraTS {
				sinceDay := time.Unix(rows[0].Timestamp, 0).UTC().AddDate(0, 0, -5).Format("2006-01-02")
				if dailyBars, err := s.store.QueryBenchmarkBars(ctx, sym, "daily", sinceDay); err == nil {
					for _, db := range dailyBars {
						if db.Close <= 0 {
							continue
						}
						closeTS := s.dailyBarCloseUnix(db.BarDate, db.Timestamp)
						if closeTS > 0 && closeTS < earliestIntraTS {
							db.Timestamp = closeTS
							merged = append(merged, db)
						}
					}
				}
			}
			sort.Slice(merged, func(i, j int) bool {
				return merged[i].Timestamp < merged[j].Timestamp
			})
			return merged
		}
	}

	// Daily ranges (1m / 3m / 6m / ytd / 1y) or fallback if intraday unavailable.
	// Query 5 days before rows[0].Day so display-timezone snapshots (e.g. Asia/Shanghai 08:00 BJ = prior US day)
	// and weekend/holiday starts always have the preceding US trading day close available.
	var dailyBars []domain.BenchmarkBar
	if s.store != nil {
		sinceDay := rows[0].Day
		if len(sinceDay) >= 10 {
			if parsed, pErr := time.Parse("2006-01-02", sinceDay[:10]); pErr == nil {
				sinceDay = parsed.AddDate(0, 0, -5).Format("2006-01-02")
			}
		}
		dailyBars, _ = s.store.QueryBenchmarkBars(ctx, sym, "daily", sinceDay)
		if len(dailyBars) < 2 {
			dailyBars, _ = s.store.QueryBenchmarkBars(ctx, sym, "daily", "")
		}
	}
	// During any active session (pre/regular/post/overnight), append or update the live daily benchmark bar
	// so daily ranges (1m/6m/ytd) stay synchronized with live portfolio NAV rather than lagging at Friday close.
	if s.clock != nil && len(dailyBars) > 0 {
		now := time.Now()
		sess := s.clock.EffectiveSession(now)
		if sess == "pre" || sess == "regular" || sess == "post" || sess == "overnight" {
			nowET := s.clock.InET(now)
			liveDay := nowET.Format("2006-01-02")
			if sess == "overnight" && nowET.Hour() >= 20 {
				liveDay = nowET.AddDate(0, 0, 1).Format("2006-01-02")
			}
			lastIdx := len(dailyBars) - 1
			if livePrice, liveTS, ok := s.liveBenchmarkPrice(ctx, sym); ok && livePrice > 0 {
				if dailyBars[lastIdx].BarDate == liveDay {
					dailyBars[lastIdx].Close = livePrice
					if livePrice > dailyBars[lastIdx].High {
						dailyBars[lastIdx].High = livePrice
					}
					if dailyBars[lastIdx].Low <= 0 || livePrice < dailyBars[lastIdx].Low {
						dailyBars[lastIdx].Low = livePrice
					}
				} else if dailyBars[lastIdx].BarDate < liveDay {
					barTS := liveTS
					if barTS <= 0 {
						barTS = now.UTC().Unix()
					}
					dailyBars = append(dailyBars, domain.BenchmarkBar{
						Symbol:      sym,
						Granularity: "daily",
						BarDate:     liveDay,
						Timestamp:   barTS,
						Open:        livePrice,
						High:        livePrice,
						Low:         livePrice,
						Close:       livePrice,
					})
				}
			}
		}
	}
	return dailyBars
}

// dailyBarCloseUnix maps a US daily bar date (YYYY-MM-DD) to its actual US Eastern market close Unix timestamp
// (13:00 ET on NYSE half-days, 16:00 ET on regular trading days) so daily bars never leak look-ahead closes
// into intraday timelines before the session actually closed.
func (s *Service) dailyBarCloseUnix(barDate string, fallbackTS int64) int64 {
	if len(barDate) < 10 {
		return fallbackTS
	}
	d, err := time.Parse("2006-01-02", barDate[:10])
	if err != nil {
		return fallbackTS
	}
	etLoc := s.clock.ETLocation()
	closeHour := 16
	if s.clock != nil {
		etMidnight := time.Date(d.Year(), d.Month(), d.Day(), 12, 0, 0, 0, etLoc)
		if _, closeMin := s.clock.IsTradingDay(etMidnight); closeMin > 0 && closeMin < 16*60 {
			closeHour = closeMin / 60
		}
	} else if domain.IsNYSEHalfDay(d.Year(), d.Month(), d.Day()) {
		closeHour = 13
	}
	return time.Date(d.Year(), d.Month(), d.Day(), closeHour, 0, 0, 0, etLoc).Unix()
}
