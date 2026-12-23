package quotes

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/domain"
)

const (
	ownerKlineCacheMaxBytes  = 36 << 20 // 36 MiB (covers all ~40+ held daily + intraday series in RAM)
	demoKlineCacheMaxBytes   = 8 << 20  // 8 MiB
	maxKlineEntryBytes       = 2 << 20  // 2 MiB single entry cap
	maxKlineCacheEntries     = 512
	approxKlineBarBytes      = 72 // sizeof(domain.KlineBar) + slice overhead
	overnightFetchSubTimeout = 4 * time.Second
)

func mockBarCount(ktype, num int) int {
	if num > 0 {
		if num < 20 {
			return 20
		}
		if num > 20000 {
			return 20000
		}
		return num
	}
	switch ktype {
	case 1:
		return 390 // 1 full US regular session of 1m bars
	case 3:
		return 520 // ~10 years of weekly bars
	case 4:
		return 240 // 20 years of monthly bars
	case 11:
		return 80 // 20 years of quarterly bars
	case 5:
		return 25 // 25 years of yearly bars
	case 6, 7, 8, 10:
		return 370
	default:
		return 1500 // ~6 years of daily bars in mock/demo mode
	}
}

func isIntradayKType(ktype int) bool {
	return ktype == 1 || ktype == 6 || ktype == 7 || ktype == 8 || ktype == 10
}

func isLongHorizonKType(ktype int) bool {
	return domain.IsLongHorizonKType(ktype)
}

// SyntheticKlines returns deterministic synthetic OHLCV bars without hitting any external upstream API.
// Used for Visitor Demo symbols outside the curated DemoUniverse to protect owner API quotas.
func (s *Service) SyntheticKlines(symbol string, ktype, num int, endDate ...string) ([]domain.KlineBar, string, error) {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return nil, "", err
	}
	if _, ok := AllowedKTypes[ktype]; !ok {
		return nil, "", fmt.Errorf("不支持的 K 线周期 ktype=%d（支持 1=1分 / 2=日K / 3=周K / 4=月K / 11=季K / 5=年K / 6=5分 / 7=15分 / 10=30分 / 8=60分）", ktype)
	}
	reqNum := mockBarCount(ktype, num)
	endStr := ""
	if len(endDate) > 0 {
		endStr = strings.TrimSpace(endDate[0])
	}
	cacheKey := fmt.Sprintf("synth:%s:%d:%d:%s", sym, ktype, reqNum, endStr)
	s.klineMu.RLock()
	if hit, ok := s.demoKlineCache[cacheKey]; ok && time.Since(hit.fetchedAt) < 120*time.Second {
		hit.lastUsedUnix.Store(time.Now().UnixNano())
		cp := append([]domain.KlineBar(nil), hit.bars...)
		s.klineMu.RUnlock()
		return cp, hit.source, nil
	}
	s.klineMu.RUnlock()
	bars := GenerateMockKlines(sym, ktype, reqNum, endStr)
	s.putKlineCache(true, cacheKey, bars, "demo")
	return append([]domain.KlineBar(nil), bars...), "demo", nil
}

// Klines returns OHLCV bars with Schwab Market Data API primary (full historical depth + SQLite incremental daily cache) -> moomoo REST fallback.
// When num <= 0, returns all available historical bars without truncation.
func (s *Service) Klines(ctx context.Context, symbol string, ktype, num int, extended bool, isDemo bool, endDate ...string) ([]domain.KlineBar, string, error) {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return nil, "", err
	}
	if _, ok := AllowedKTypes[ktype]; !ok {
		return nil, "", fmt.Errorf("不支持的 K 线周期 ktype=%d（支持 1=1分 / 2=日K / 3=周K / 4=月K / 11=季K / 5=年K / 6=5分 / 7=15分 / 10=30分 / 8=60分）", ktype)
	}
	if num < 0 {
		num = 0
	}
	if num > 0 && num < 20 {
		num = 20
	}
	if num > 20000 {
		num = 20000
	}
	endStr := ""
	if len(endDate) > 0 {
		endStr = strings.TrimSpace(endDate[0])
	}

	cacheKey := fmt.Sprintf("%s:%d:%d:%v:%s", sym, ktype, num, extended, endStr)
	fullCacheKey := fmt.Sprintf("%s:%d:0:%v:%s", sym, ktype, extended, endStr)
	offMarket := false
	if s.clock != nil {
		sess := s.clock.EffectiveSession(time.Now())
		offMarket = sess == "closed" || sess == "holiday"
	}
	ttl := 15 * time.Second
	staleWindow := 5 * time.Minute
	if isLongHorizonKType(ktype) {
		ttl = 60 * time.Second
		staleWindow = 30 * time.Minute
	}
	if offMarket {
		if isLongHorizonKType(ktype) {
			ttl = 5 * time.Minute
			staleWindow = 4 * time.Hour
		} else {
			ttl = 2 * time.Minute
			staleWindow = 60 * time.Minute
		}
	}
	if isDemo {
		ttl *= 3
		staleWindow *= 2
	}
	if endStr != "" && endStr < s.nowETDate() {
		ttl = 10 * time.Minute
		staleWindow = 60 * time.Minute
	}

	s.klineMu.RLock()
	cache := s.authKlineCache
	if isDemo {
		cache = s.demoKlineCache
	}
	now := time.Now()
	nowNano := now.UnixNano()
	var staleBars []domain.KlineBar
	var staleSource string
	if hit, ok := cache[cacheKey]; ok {
		age := now.Sub(hit.fetchedAt)
		if age < ttl {
			hit.lastUsedUnix.Store(nowNano)
			barsCopy := append([]domain.KlineBar(nil), hit.bars...)
			s.klineMu.RUnlock()
			return barsCopy, hit.source, nil
		}
		if age < staleWindow && len(hit.bars) > 0 {
			hit.lastUsedUnix.Store(nowNano)
			staleBars = append([]domain.KlineBar(nil), hit.bars...)
			staleSource = hit.source
		}
	}
	// If requesting a recent slice (num > 0) and full history (num=0) is already warm, slice in O(1).
	if num > 0 {
		if fullHit, ok := cache[fullCacheKey]; ok {
			age := now.Sub(fullHit.fetchedAt)
			if age < ttl {
				fullHit.lastUsedUnix.Store(nowNano)
				sliced := fullHit.bars
				if len(sliced) > num {
					sliced = sliced[len(sliced)-num:]
				}
				barsCopy := append([]domain.KlineBar(nil), sliced...)
				s.klineMu.RUnlock()
				return barsCopy, fullHit.source, nil
			}
			if len(staleBars) == 0 && age < staleWindow && len(fullHit.bars) > 0 {
				fullHit.lastUsedUnix.Store(nowNano)
				sliced := fullHit.bars
				if len(sliced) > num {
					sliced = sliced[len(sliced)-num:]
				}
				staleBars = append([]domain.KlineBar(nil), sliced...)
				staleSource = fullHit.source
			}
		}
	}
	s.klineMu.RUnlock()

	if s.cfgMgr.IsMock() {
		bars := GenerateMockKlines(sym, ktype, mockBarCount(ktype, num), endStr)
		s.putKlineCache(isDemo, cacheKey, bars, "mock")
		return append([]domain.KlineBar(nil), bars...), "mock", nil
	}

	sfKey := fmt.Sprintf("%v:%s", isDemo, cacheKey)
	type sfRes struct {
		bars   []domain.KlineBar
		source string
	}

	runFetch := func(callCtx context.Context, reqNum int, bypassRAM bool) (any, error) {
		targetCacheKey := fmt.Sprintf("%s:%d:%d:%v:%s", sym, ktype, reqNum, extended, endStr)
		if !bypassRAM {
			s.klineMu.RLock()
			c := s.authKlineCache
			if isDemo {
				c = s.demoKlineCache
			}
			if hit, ok := c[targetCacheKey]; ok && time.Since(hit.fetchedAt) < ttl {
				hit.lastUsedUnix.Store(time.Now().UnixNano())
				barsCopy := append([]domain.KlineBar(nil), hit.bars...)
				s.klineMu.RUnlock()
				return sfRes{bars: barsCopy, source: hit.source}, nil
			}
			s.klineMu.RUnlock()
		}

		baseCtx := context.WithoutCancel(callCtx)
		if bypassRAM {
			// Background SWR passes bgCtx so Close() cancels in-flight upstream requests promptly.
			baseCtx = callCtx
		}
		fetchCtx, cancel := context.WithTimeout(baseCtx, 25*time.Second)
		defer cancel()

		cfg := s.cfgMgr.Current()

		// Load persisted SQLite daily history when eligible (ktype=2, live window, non-demo)
		var persistedDaily []domain.KlineBar
		var persistedSrc string
		if ktype == 2 && endStr == "" && !isDemo && s.store != nil {
			if cachedBars, cSrc, _, cErr := s.store.QueryDailyKlineCache(fetchCtx, sym); cErr == nil && len(cachedBars) >= 20 {
				persistedDaily = cachedBars
				persistedSrc = cSrc
			}
		}

		// Launch Moomoo overnight bar fetch CONCURRENTLY with Schwab pricehistory when extended intraday is requested.
		var ovBarsCh chan []domain.KlineBar
		if endStr == "" && isIntradayKType(ktype) && extended && s.moomooCli != nil && s.moomooCli.Enabled() {
			code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
			mmNum := reqNum
			if mmNum <= 0 || mmNum > 370 {
				mmNum = 370
			}
			ovBarsCh = make(chan []domain.KlineBar, 1)
			go func() {
				defer func() {
					if rec := recover(); rec != nil {
						slog.Error("overnight klines fetch panicked", "symbol", sym, "recover", rec)
						ovBarsCh <- nil
					}
				}()
				ovCtx, ovCancel := context.WithTimeout(fetchCtx, overnightFetchSubTimeout)
				defer ovCancel()
				ovBarsCh <- s.fetchMoomooOvernightBars(ovCtx, code, ktype, mmNum)
			}()
		}

		// 1) Schwab Market Data pricehistory (PRIMARY: supports complete IPO-to-date history)
		if s.schwabCli != nil && s.schwabCli.Enabled() {
			var bars []domain.KlineBar
			var err error
			usedIncremental := false

			// Fast path: incremental daily tail fetch against SQLite persisted full history
			if ktype == 2 && endStr == "" && !isDemo && len(persistedDaily) >= 20 && persistedSrc == "schwab" {
				lastCachedTS := persistedDaily[len(persistedDaily)-1].Time
				since := time.Unix(lastCachedTS, 0).UTC().AddDate(0, 0, -10)
				tailBars, tailErr := s.schwabCli.GetPriceHistorySince(fetchCtx, sym, 2, since, false)
				if tailErr == nil && len(tailBars) > 0 {
					if hasSplitAdjustmentDivergence(persistedDaily, tailBars) {
						// Corporate split / adjustment detected: fall through to full refresh and replace cache
						slog.Info("detected price adjustment divergence in daily kline cache, triggering full refresh", "symbol", sym)
					} else {
						bars = domain.MergeKlineBars(persistedDaily, tailBars, 2)
						usedIncremental = true
						if s.store != nil {
							_ = s.store.UpsertDailyKlineCache(fetchCtx, sym, tailBars, "schwab", false)
						}
					}
				}
			}

			if !usedIncremental {
				bars, err = s.schwabCli.GetPriceHistory(fetchCtx, sym, ktype, reqNum, extended, endStr)
				if err == nil && len(bars) > 0 && ktype == 2 && endStr == "" && !isDemo && reqNum == 0 && s.store != nil {
					// Full history fetch replaces the symbol's cached daily bars in one DELETE + bulk INSERT
					// instead of issuing thousands of per-bar same-day DELETE statements.
					_ = s.store.UpsertDailyKlineCache(fetchCtx, sym, bars, "schwab", true)
				}
			}

			if err == nil && len(bars) > 0 {
				src := "schwab"
				// Supplement live intraday candles from moomoo:
				// (a) When Schwab lags behind today's active session (pre/regular/post), merge moomoo pre/regular/post bars.
				// (b) When extended hours are enabled, Schwab omits US overnight (20:00-04:00 ET) candles, so merge
				//     moomoo cur-kline extended_time=2 overnight bars (fetched concurrently above).
				if endStr == "" && isIntradayKType(ktype) && s.moomooCli != nil && s.moomooCli.Enabled() {
					code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
					mmNum := reqNum
					if mmNum <= 0 || mmNum > 370 {
						mmNum = 370
					}
					if s.effectiveSessionNow() != "overnight" && s.intradayNeedsFreshnessFallback(bars, extended) {
						extMode := 0
						if extended {
							extMode = 1
						}
						if mmBars, mmErr := s.moomooCli.CurKlines(fetchCtx, code, ktype, mmNum, extMode); mmErr == nil && len(mmBars) > 0 {
							if mmBars[len(mmBars)-1].Time > bars[len(bars)-1].Time {
								bars = mergeKlineBars(bars, mmBars)
								src = "schwab+moomoo"
							}
						} else if mmBars, mmErr := s.moomooCli.Klines(fetchCtx, code, ktype, mmNum, s.nowETDate(), extended); mmErr == nil && len(mmBars) > 0 {
							if mmBars[len(mmBars)-1].Time > bars[len(bars)-1].Time {
								bars = mergeKlineBars(bars, mmBars)
								src = "schwab+moomoo"
							}
						}
					}
					if ovBarsCh != nil {
						if ovBars := <-ovBarsCh; len(ovBars) > 0 {
							bars = mergeKlineBars(bars, ovBars)
							src = "schwab+moomoo"
						}
						ovBarsCh = nil
					}
				}
				if endStr == "" && isLongHorizonKType(ktype) {
					bars = s.enrichLivePeriodBar(fetchCtx, sym, ktype, bars)
				}
				// When incremental SQLite history assembled the full series during a sliced Stage-1 request,
				// warm the full-history cache entry too so Stage-2 backfill serves from RAM in <1ms.
				if usedIncremental && reqNum > 0 {
					s.putKlineCache(isDemo, fullCacheKey, bars, src)
				}
				if reqNum > 0 && len(bars) > reqNum {
					bars = bars[len(bars)-reqNum:]
				}
				s.putKlineCache(isDemo, targetCacheKey, bars, src)
				if reqNum == 0 && num > 0 {
					sliced := bars
					if len(sliced) > num {
						sliced = sliced[len(sliced)-num:]
					}
					s.putKlineCache(isDemo, cacheKey, sliced, src)
				}
				if ktype == 2 && endStr == "" && !isDemo {
					s.evictDerivedKlineCache(sym)
				}
				return sfRes{bars: append([]domain.KlineBar(nil), bars...), source: src}, nil
			}
			if err != nil {
				slog.Warn("schwab klines failed, falling back to moomoo", "symbol", sym, "ktype", ktype, "err", err)
			}
		}

		// 2) Moomoo REST klines (FALLBACK; uses cur-kline + extended_time=2 overnight merge for live extended intraday)
		if s.moomooCli != nil && s.moomooCli.Enabled() {
			code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
			targetEnd := endStr
			if targetEnd == "" {
				targetEnd = s.nowETDate()
			}
			mmNum := reqNum
			if mmNum <= 0 || mmNum > 370 {
				mmNum = 370
			}
			var bars []domain.KlineBar
			var err error
			if endStr == "" && isIntradayKType(ktype) {
				extMode := 0
				if extended {
					extMode = 1
				}
				bars, err = s.moomooCli.CurKlines(fetchCtx, code, ktype, mmNum, extMode)
				if err != nil || len(bars) == 0 {
					bars, err = s.moomooCli.Klines(fetchCtx, code, ktype, mmNum, targetEnd, extended)
				}
			} else {
				bars, err = s.moomooCli.Klines(fetchCtx, code, ktype, mmNum, targetEnd, extended)
			}
			if err == nil && len(bars) == 0 && extended {
				// Defensive retry without extended_time in case upstream omits extended bars on weekend/holiday
				if regBars, regErr := s.moomooCli.Klines(fetchCtx, code, ktype, mmNum, targetEnd, false); regErr == nil && len(regBars) > 0 {
					bars = regBars
				}
			}
			if endStr == "" && isIntradayKType(ktype) && extended {
				var ovBars []domain.KlineBar
				if ovBarsCh != nil {
					ovBars = <-ovBarsCh
					ovBarsCh = nil
				} else {
					ovBars = s.fetchMoomooOvernightBars(fetchCtx, code, ktype, mmNum)
				}
				if len(ovBars) > 0 {
					bars = mergeKlineBars(bars, ovBars)
					err = nil
				}
			}
			if err == nil && len(bars) > 0 {
				// If we have deep persisted history, merge recent moomoo tail to preserve full depth
				src := "moomoo"
				if ktype == 2 && endStr == "" && len(persistedDaily) > len(bars) && !hasSplitAdjustmentDivergence(persistedDaily, bars) {
					bars = domain.MergeKlineBars(persistedDaily, bars, 2)
					src = "cache+moomoo"
				}
				if endStr == "" && isLongHorizonKType(ktype) {
					bars = s.enrichLivePeriodBar(fetchCtx, sym, ktype, bars)
				}
				if src == "cache+moomoo" && reqNum > 0 {
					s.putKlineCache(isDemo, fullCacheKey, bars, src)
				}
				if reqNum > 0 && len(bars) > reqNum {
					bars = bars[len(bars)-reqNum:]
				}
				s.putKlineCache(isDemo, targetCacheKey, bars, src)
				if reqNum == 0 && num > 0 {
					sliced := bars
					if len(sliced) > num {
						sliced = sliced[len(sliced)-num:]
					}
					s.putKlineCache(isDemo, cacheKey, sliced, src)
				}
				return sfRes{bars: append([]domain.KlineBar(nil), bars...), source: src}, nil
			}
			if err != nil {
				slog.Warn("moomoo klines fallback failed", "symbol", sym, "ktype", ktype, "err", err)
			} else {
				slog.Warn("moomoo klines fallback returned empty", "symbol", sym, "ktype", ktype, "end", targetEnd, "extended", extended)
			}
		}

		// 3) Offline / upstream-outage graceful fallback to persisted SQLite daily history
		if len(persistedDaily) > 0 {
			bars := s.enrichLivePeriodBar(fetchCtx, sym, ktype, persistedDaily)
			if reqNum > 0 && len(bars) > reqNum {
				bars = bars[len(bars)-reqNum:]
			}
			s.putKlineCache(isDemo, targetCacheKey, bars, "cache")
			return sfRes{bars: append([]domain.KlineBar(nil), bars...), source: "cache"}, nil
		}

		if isDemo {
			bars := GenerateMockKlines(sym, ktype, mockBarCount(ktype, reqNum), endStr)
			s.putKlineCache(true, targetCacheKey, bars, "demo")
			return sfRes{bars: append([]domain.KlineBar(nil), bars...), source: "demo"}, nil
		}
		return nil, fmt.Errorf("当前未启用嘉信或 moomoo 行情通道，无法获取历史 K 线")
	}

	// Stale-While-Revalidate: return warm stale RAM bars immediately (<1ms) while refreshing asynchronously
	// via singleflight so repeat K-line opens never block on upstream Schwab/Moomoo round trips.
	if len(staleBars) > 0 {
		if endStr == "" && isLongHorizonKType(ktype) {
			staleBars = s.enrichLivePeriodBar(ctx, sym, ktype, staleBars)
		}
		s.goBackground("kline-swr:"+sym, func(bgCtx context.Context) {
			_, _, _ = s.klineSF.Do(sfKey, func() (any, error) {
				return runFetch(bgCtx, num, true)
			})
		})
		return staleBars, staleSource, nil
	}

	// Fast local derivation for Weekly (3) / Monthly (4) / Quarterly (11) / Yearly (5) from warm
	// RAM or persisted SQLite daily history: eliminates 500-1500ms US Schwab roundtrips on period switches!
	if (ktype == 3 || ktype == 4 || ktype == 11 || ktype == 5) && endStr == "" && !isDemo {
		fullDailyKey := fmt.Sprintf("%s:2:0:false:", sym)
		var baseDaily []domain.KlineBar
		var baseSrc string
		var baseFetchedAt time.Time
		var needsDailyRefresh bool

		s.klineMu.RLock()
		if dHit, ok := s.authKlineCache[fullDailyKey]; ok && len(dHit.bars) >= 20 && dHit.source == "schwab" {
			dAge := now.Sub(dHit.fetchedAt)
			if dAge < staleWindow {
				dHit.lastUsedUnix.Store(nowNano)
				baseDaily = append([]domain.KlineBar(nil), dHit.bars...)
				baseSrc = dHit.source
				baseFetchedAt = dHit.fetchedAt
				needsDailyRefresh = dAge >= ttl
			}
		}
		s.klineMu.RUnlock()

		if len(baseDaily) == 0 && s.store != nil {
			if persistedBars, pSrc, latestUpd, pErr := s.store.QueryDailyKlineCache(ctx, sym); pErr == nil && len(persistedBars) >= 20 && pSrc == "schwab" && !latestUpd.IsZero() {
				lastBarAge := time.Since(time.Unix(persistedBars[len(persistedBars)-1].Time, 0))
				swrWindow := 24 * time.Hour
				if offMarket {
					swrWindow = 72 * time.Hour
				}
				if lastBarAge < 7*24*time.Hour && time.Since(latestUpd) < swrWindow {
					baseDaily = persistedBars
					baseSrc = pSrc
					baseFetchedAt = latestUpd
					needsDailyRefresh = time.Since(latestUpd) >= ttl
					// Warm full daily RAM cache with truthful latestUpd timestamp so repeat queries hit RAM
					// while background SWR still detects staleness and reconciles the Schwab incremental tail.
					s.putKlineCacheAt(false, fullDailyKey, persistedBars, pSrc, latestUpd)
				}
			}
		}

		if len(baseDaily) >= 20 {
			derivedFull := domain.AggregateDailyBarsToPeriod(baseDaily, ktype)
			if len(derivedFull) > 0 {
				derivedFull = s.enrichLivePeriodBar(ctx, sym, ktype, derivedFull)
				if baseSrc == "" {
					baseSrc = "schwab"
				}
				if baseFetchedAt.IsZero() {
					baseFetchedAt = now
				}
				s.putKlineCacheAt(false, fullCacheKey, derivedFull, baseSrc, baseFetchedAt)
				outBars := derivedFull
				if num > 0 && len(outBars) > num {
					outBars = outBars[len(outBars)-num:]
					s.putKlineCacheAt(false, cacheKey, outBars, baseSrc, baseFetchedAt)
				}
				if needsDailyRefresh {
					s.goBackground("kline-derived-daily-swr:"+sym, func(bgCtx context.Context) {
						_, _, _ = s.Klines(bgCtx, sym, 2, 0, false, false)
					})
				}
				return append([]domain.KlineBar(nil), outBars...), baseSrc, nil
			}
		}
	}

	// SQLite-backed Stale-While-Revalidate for Stage-1 sliced daily K-lines (ktype=2, num>0) when RAM cache is cold
	// (e.g., after server restart or cache eviction): uses reverse-index LIMIT query (~1ms vs 27ms full scan)
	// + live quote bar while reconciling the incremental Schwab tail & split-adjustment check asynchronously.
	if ktype == 2 && num > 0 && endStr == "" && !isDemo && s.store != nil {
		if persistedBars, pSrc, latestUpd, pErr := s.store.QueryRecentDailyKlineCache(ctx, sym, num); pErr == nil && len(persistedBars) >= 20 && pSrc == "schwab" && !latestUpd.IsZero() {
			lastBarAge := time.Since(time.Unix(persistedBars[len(persistedBars)-1].Time, 0))
			swrWindow := 24 * time.Hour
			if offMarket {
				swrWindow = 72 * time.Hour
			}
			if lastBarAge < 7*24*time.Hour && time.Since(latestUpd) < swrWindow {
				enriched := s.enrichLivePeriodBar(ctx, sym, ktype, persistedBars)
				outBars := enriched
				if len(outBars) > num {
					outBars = outBars[len(outBars)-num:]
				}
				s.putKlineCacheAt(false, cacheKey, outBars, pSrc, latestUpd)
				s.goBackground("kline-sqlite-swr:"+sym, func(bgCtx context.Context) {
					_, _, _ = s.klineSF.Do(fmt.Sprintf("%v:%s", false, fullCacheKey), func() (any, error) {
						return runFetch(bgCtx, 0, true)
					})
				})
				return append([]domain.KlineBar(nil), outBars...), pSrc, nil
			}
		}
	}

	ch := s.klineSF.DoChan(sfKey, func() (any, error) {
		parentCtx := s.bgCtx
		if parentCtx == nil {
			parentCtx = context.WithoutCancel(ctx)
		}
		sfCtx, cancel := context.WithTimeout(parentCtx, 25*time.Second)
		defer cancel()
		return runFetch(sfCtx, num, false)
	})
	select {
	case rslt := <-ch:
		if rslt.Err != nil {
			return nil, "", rslt.Err
		}
		res := rslt.Val.(sfRes)
		return append([]domain.KlineBar(nil), res.bars...), res.source, nil
	case <-ctx.Done():
		return nil, "", ctx.Err()
	}
}

// WarmHeldKlines proactively populates RAM & SQLite K-line caches for top held symbols
// (daily full history + extended intraday 1m) with bounded concurrency so opening any held stock's
// chart responds immediately from RAM.
func (s *Service) WarmHeldKlines(ctx context.Context, symbols []string) int {
	if s == nil || s.cfgMgr == nil || s.cfgMgr.IsMock() {
		return 0
	}
	uniq := uniqueUpper(symbols)
	if len(uniq) == 0 {
		return 0
	}
	const maxWarmSymbols = 48
	if len(uniq) > maxWarmSymbols {
		uniq = uniq[:maxWarmSymbols]
	}
	sess := s.effectiveSessionNow()
	offMarket := sess == "closed" || sess == "holiday"
	dailyFreshTTL := 4 * time.Minute
	intradayFreshTTL := 45 * time.Second
	bench5mFreshTTL := 2 * time.Minute
	maxIntradayWarmSymbols := 12
	if offMarket {
		dailyFreshTTL = 25 * time.Minute
		intradayFreshTTL = 20 * time.Minute
		bench5mFreshTTL = 20 * time.Minute
		maxIntradayWarmSymbols = 8
	}

	sem := make(chan struct{}, 3)
	var wg sync.WaitGroup
	var mu sync.Mutex
	warmed := 0

	// Keep SPY & QQQ extended 5m K-lines warm in RAM so 1D/1W bootstrap equity curve never blocks on upstream.
	for _, benchSym := range []string{"SPY", "QQQ"} {
		if ctx.Err() != nil {
			break
		}
		benchSym := benchSym
		benchKey := fmt.Sprintf("%s:6:0:true:", benchSym)
		if s.hasFreshKlineEntry(false, benchKey, bench5mFreshTTL) {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() {
				if rec := recover(); rec != nil {
					slog.Error("warm benchmark 5m klines panicked", "symbol", benchSym, "recover", rec)
				}
			}()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()
			itemCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			_, _, _ = s.Klines(itemCtx, benchSym, 6, 0, true, false)
		}()
	}

	for idx, sym := range uniq {
		if ctx.Err() != nil {
			break
		}
		sym := sym
		warmIntraday := idx < maxIntradayWarmSymbols
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() {
				if rec := recover(); rec != nil {
					slog.Error("warm held klines worker panicked", "symbol", sym, "recover", rec)
				}
			}()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()

			itemCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
			defer cancel()

			okAny := false
			dailyKey := fmt.Sprintf("%s:2:0:false:", sym)
			if s.hasFreshKlineEntry(false, dailyKey, dailyFreshTTL) {
				okAny = true
			} else if bars, _, err := s.Klines(itemCtx, sym, 2, 0, false, false); err == nil && len(bars) > 0 {
				okAny = true
			}
			if warmIntraday && itemCtx.Err() == nil {
				intradayKey := fmt.Sprintf("%s:1:0:true:", sym)
				if s.hasFreshKlineEntry(false, intradayKey, intradayFreshTTL) {
					okAny = true
				} else if bars, _, err := s.Klines(itemCtx, sym, 1, 0, true, false); err == nil && len(bars) > 0 {
					okAny = true
				}
			}
			if okAny {
				mu.Lock()
				warmed++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	return warmed
}

func (s *Service) hasFreshKlineEntry(isDemo bool, key string, maxAge time.Duration) bool {
	s.klineMu.RLock()
	defer s.klineMu.RUnlock()
	cache := s.authKlineCache
	if isDemo {
		cache = s.demoKlineCache
	}
	hit, ok := cache[key]
	return ok && len(hit.bars) > 0 && time.Since(hit.fetchedAt) < maxAge
}

// hasSplitAdjustmentDivergence detects when overlapping historical bars differ materially
// (>3% close delta on the same calendar date), indicating a stock split or dividend restatement.
func hasSplitAdjustmentDivergence(cached, tail []domain.KlineBar) bool {
	if len(cached) == 0 || len(tail) == 0 {
		return false
	}
	byDay := make(map[string]float64, 32)
	start := len(cached) - 30
	if start < 0 {
		start = 0
	}
	for _, b := range cached[start:] {
		if b.Close > 0 {
			byDay[time.Unix(b.Time, 0).UTC().Format("2006-01-02")] = b.Close
		}
	}
	// Skip the very latest bar in tail (which may still be forming intraday)
	checkLimit := len(tail)
	if checkLimit > 1 {
		checkLimit--
	}
	for i := 0; i < checkLimit; i++ {
		tb := tail[i]
		if tb.Close <= 0 {
			continue
		}
		day := time.Unix(tb.Time, 0).UTC().Format("2006-01-02")
		if oldClose, ok := byDay[day]; ok && oldClose > 0 {
			diffRatio := math.Abs(tb.Close-oldClose) / oldClose
			if diffRatio > 0.03 {
				return true
			}
		}
	}
	return false
}

func (s *Service) putKlineCache(isDemo bool, key string, bars []domain.KlineBar, source string) {
	s.putKlineCacheAt(isDemo, key, bars, source, time.Now())
}

// evictDerivedKlineCache drops cached Weekly/Monthly/Quarterly/Yearly derived entries for sym
// whenever fresh daily history lands so long-period charts never stay pinned to stale bars.
func (s *Service) evictDerivedKlineCache(sym string) {
	prefixes := []string{
		sym + ":3:",
		sym + ":4:",
		sym + ":5:",
		sym + ":11:",
	}
	s.klineMu.Lock()
	for k, ent := range s.authKlineCache {
		for _, p := range prefixes {
			if strings.HasPrefix(k, p) {
				s.authKlineBytes -= ent.byteSize
				delete(s.authKlineCache, k)
				break
			}
		}
	}
	if s.authKlineBytes < 0 {
		s.authKlineBytes = 0
	}
	s.klineMu.Unlock()
}

func (s *Service) putKlineCacheAt(isDemo bool, key string, bars []domain.KlineBar, source string, fetchedAt time.Time) {
	entryBytes := len(bars)*approxKlineBarBytes + len(key) + len(source) + 128
	if entryBytes > maxKlineEntryBytes {
		return
	}
	storedBars := append([]domain.KlineBar(nil), bars...)
	now := time.Now()
	if fetchedAt.IsZero() {
		fetchedAt = now
	}
	ent := &klineEntry{
		fetchedAt: fetchedAt,
		bars:      storedBars,
		source:    source,
		byteSize:  entryBytes,
	}
	ent.lastUsedUnix.Store(now.UnixNano())

	s.klineMu.Lock()
	defer s.klineMu.Unlock()
	cache := s.authKlineCache
	bytesPtr := &s.authKlineBytes
	maxBytes := ownerKlineCacheMaxBytes
	if isDemo {
		cache = s.demoKlineCache
		bytesPtr = &s.demoKlineBytes
		maxBytes = demoKlineCacheMaxBytes
	}
	if prev, ok := cache[key]; ok {
		*bytesPtr -= prev.byteSize
		if *bytesPtr < 0 {
			*bytesPtr = 0
		}
	}
	for len(cache) >= maxKlineCacheEntries || (*bytesPtr+entryBytes > maxBytes && len(cache) > 0) {
		var oldestKey string
		var oldestUsed int64
		for k, entry := range cache {
			u := entry.lastUsedUnix.Load()
			if oldestKey == "" || u < oldestUsed {
				oldestKey = k
				oldestUsed = u
			}
		}
		if oldestKey == "" {
			break
		}
		*bytesPtr -= cache[oldestKey].byteSize
		if *bytesPtr < 0 {
			*bytesPtr = 0
		}
		delete(cache, oldestKey)
	}
	cache[key] = ent
	*bytesPtr += entryBytes
}

// isOvernightBar returns true when a Unix timestamp (seconds) falls inside the US overnight
// trading window: 20:00-23:59 ET or 00:00-03:59 ET.
// Exactly 04:00 ET is excluded so Schwab's 04:00 pre-market open bar is never overwritten.
func (s *Service) isOvernightBar(ts int64) bool {
	if s.clock == nil || ts <= 0 {
		return false
	}
	et := s.clock.InET(time.Unix(ts, 0))
	mins := et.Hour()*60 + et.Minute()
	return mins >= 20*60 || mins < 4*60
}

// fetchMoomooOvernightBars retrieves live US overnight (20:00-04:00 ET) candles from moomoo
// using extended_time=2 (regular+overnight) and filters strictly to overnight timestamps so
// pre-market, regular, and post-market candles from Schwab remain untouched.
func (s *Service) fetchMoomooOvernightBars(ctx context.Context, code string, ktype, num int) []domain.KlineBar {
	if s.moomooCli == nil || !s.moomooCli.Enabled() {
		return nil
	}
	reqNum := num
	if reqNum <= 0 || reqNum > 370 {
		reqNum = 370
	}
	raw, err := s.moomooCli.CurKlines(ctx, code, ktype, reqNum, 2)
	if err != nil || len(raw) == 0 {
		return nil
	}
	// For 1m bars, an overnight session runs up to 8h (480m), exceeding cur-kline's 370-bar cap
	// after ~02:10 ET. Bridge the earlier 20:00-00:00 ET slice from history-kline when needed.
	if ktype == 1 && s.clock != nil {
		nowET := s.clock.NowET()
		if nowET.Hour() < 4 {
			overnightOpenET := time.Date(nowET.Year(), nowET.Month(), nowET.Day(), 20, 0, 0, 0, nowET.Location()).AddDate(0, 0, -1)
			if raw[0].Time > overnightOpenET.Add(5*time.Minute).Unix() {
				if hist, hErr := s.moomooCli.KlinesWithExtendedMode(ctx, code, 1, 260, nowET.Format("2006-01-02"), 2); hErr == nil && len(hist) > 0 {
					raw = mergeKlineBars(hist, raw)
				}
			}
		}
	}
	out := make([]domain.KlineBar, 0, len(raw))
	for _, b := range raw {
		if b.Close > 0 && s.isOvernightBar(b.Time) {
			out = append(out, b)
		}
	}
	return out
}

// intradayNeedsFreshnessFallback returns true when the US market is in an active session
// (pre / regular / post / overnight) but the primary K-line bars end strictly before the
// current session's start (e.g. stuck on prior close).
func (s *Service) intradayNeedsFreshnessFallback(bars []domain.KlineBar, extended bool) bool {
	if len(bars) == 0 || s.clock == nil {
		return false
	}
	now := time.Now()
	nowET := s.clock.InET(now)
	session := s.clock.EffectiveSession(now)
	lastTS := bars[len(bars)-1].Time

	switch session {
	case "overnight":
		if !extended {
			return false
		}
		overnightStartET := time.Date(nowET.Year(), nowET.Month(), nowET.Day(), 20, 0, 0, 0, nowET.Location())
		if nowET.Hour() < 4 {
			overnightStartET = overnightStartET.AddDate(0, 0, -1)
		}
		if nowET.After(overnightStartET.Add(5*time.Minute)) && lastTS < overnightStartET.Unix() {
			return true
		}
	case "regular", "post":
		trading, _ := s.clock.IsTradingDay(nowET)
		if !trading {
			return false
		}
		openET := time.Date(nowET.Year(), nowET.Month(), nowET.Day(), 9, 30, 0, 0, nowET.Location())
		if nowET.After(openET.Add(5*time.Minute)) && lastTS < openET.Unix() {
			return true
		}
	case "pre":
		trading, _ := s.clock.IsTradingDay(nowET)
		if !trading || !extended {
			return false
		}
		preET := time.Date(nowET.Year(), nowET.Month(), nowET.Day(), 4, 0, 0, 0, nowET.Location())
		if nowET.After(preET.Add(15*time.Minute)) && lastTS < preET.Unix() {
			return true
		}
	}
	return false
}

// mergeKlineBars merges supplemental intraday bars into base bars sorted ascending by timestamp,
// preferring newer supplemental bars on duplicate timestamps.
func mergeKlineBars(base, extra []domain.KlineBar) []domain.KlineBar {
	return domain.MergeKlineBars(base, extra, 1)
}

// enrichLivePeriodBar appends or updates the current in-progress daily/weekly/monthly/quarterly/yearly
// candle from the single-symbol live quote in SQLite during active regular/post sessions.
func (s *Service) enrichLivePeriodBar(ctx context.Context, sym string, ktype int, bars []domain.KlineBar) []domain.KlineBar {
	if s.store == nil || s.clock == nil || len(bars) == 0 {
		return bars
	}
	now := time.Now()
	session := s.clock.EffectiveSession(now)
	if session != "regular" && session != "post" {
		return bars
	}
	nowET := s.clock.InET(now)
	openET := time.Date(nowET.Year(), nowET.Month(), nowET.Day(), 9, 30, 0, 0, nowET.Location())
	if nowET.Before(openET) {
		return bars
	}
	q, ok, err := s.store.GetQuote(ctx, sym)
	if err != nil || !ok || q.LastPrice == nil || !q.LastPrice.GreaterThan(domain.Zero) {
		return bars
	}
	asOf, err := time.Parse(time.RFC3339, q.AsOf)
	if err != nil || asOf.Before(openET) {
		return bars
	}

	last := domain.Float64(*q.LastPrice, 4)
	open := metricFloat(q.Metrics, "open")
	high := metricFloat(q.Metrics, "high")
	low := metricFloat(q.Metrics, "low")
	vol := metricFloat(q.Metrics, "vol")

	if open <= 0 {
		open = last
	}
	if high <= 0 || high < math.Max(open, last) {
		high = math.Max(open, last)
	}
	if low <= 0 || low > math.Min(open, last) {
		low = math.Min(open, last)
	}

	return applyLiveQuoteToPeriodBars(bars, ktype, nowET, openET, open, high, low, last, vol, s.clock.InET)
}

func applyLiveQuoteToPeriodBars(
	bars []domain.KlineBar,
	ktype int,
	nowET, openET time.Time,
	open, high, low, last, vol float64,
	toET func(time.Time) time.Time,
) []domain.KlineBar {
	if len(bars) == 0 || last <= 0 {
		return bars
	}
	lastIdx := len(bars) - 1
	lastTime := time.Unix(bars[lastIdx].Time, 0)
	lastET := toET(lastTime)
	lastUTC := lastTime.UTC()

	todayET := nowET.Format("2006-01-02")
	sameBucket := false
	beforeCurrentBucket := false

	switch ktype {
	case 2: // daily
		lastDateET := lastET.Format("2006-01-02")
		lastDateUTC := lastUTC.Format("2006-01-02")
		sameBucket = lastDateET == todayET || lastDateUTC == todayET
		beforeCurrentBucket = lastDateET < todayET && lastDateUTC < todayET
	case 3: // weekly (ISO week in ET)
		cy, cw := nowET.ISOWeek()
		ly, lw := lastET.ISOWeek()
		sameBucket = cy == ly && cw == lw
		beforeCurrentBucket = ly < cy || (ly == cy && lw < cw)
	case 4: // monthly
		sameBucket = lastET.Year() == nowET.Year() && lastET.Month() == nowET.Month()
		beforeCurrentBucket = lastET.Year() < nowET.Year() || (lastET.Year() == nowET.Year() && lastET.Month() < nowET.Month())
	case 11: // quarterly
		cq := int(nowET.Month()-1) / 3
		lq := int(lastET.Month()-1) / 3
		sameBucket = lastET.Year() == nowET.Year() && lq == cq
		beforeCurrentBucket = lastET.Year() < nowET.Year() || (lastET.Year() == nowET.Year() && lq < cq)
	case 5: // yearly
		sameBucket = lastET.Year() == nowET.Year()
		beforeCurrentBucket = lastET.Year() < nowET.Year()
	default:
		return bars
	}

	if sameBucket {
		out := append([]domain.KlineBar(nil), bars...)
		out[lastIdx].Close = last
		if high > out[lastIdx].High {
			out[lastIdx].High = high
		}
		if low > 0 && (out[lastIdx].Low <= 0 || low < out[lastIdx].Low) {
			out[lastIdx].Low = low
		}
		if ktype == 2 && vol > out[lastIdx].Volume {
			out[lastIdx].Volume = vol
		}
		return out
	}
	if beforeCurrentBucket {
		out := append([]domain.KlineBar(nil), bars...)
		// Anchor at 09:30 ET (= 13:30/14:30 UTC = 21:30/22:30 Asia/Shanghai) so calendar dates align cleanly across ET/UTC/CST.
		out = append(out, domain.KlineBar{
			Time:   openET.Unix(),
			Open:   open,
			High:   high,
			Low:    low,
			Close:  last,
			Volume: vol,
		})
		return out
	}
	return bars
}

func metricFloat(m map[string]any, key string) float64 {
	if m == nil {
		return 0
	}
	d, ok := domain.ParseDecimal(m[key])
	if !ok {
		return 0
	}
	f, _ := d.Float64()
	return f
}
