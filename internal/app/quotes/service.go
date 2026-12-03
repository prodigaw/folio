package quotes

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"log/slog"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/adapters/schwab"
	"folio/internal/app/stream"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
	"golang.org/x/sync/singleflight"
)

// AllowedKTypes strictly enforces the supported K-line interval whitelist.
var AllowedKTypes = map[int]string{
	1:  "1m",
	2:  "day",
	3:  "week",
	4:  "month",
	5:  "year",
	6:  "5m",
	7:  "15m",
	8:  "60m",
	10: "30m",
	11: "quarter",
}

type RefreshResult struct {
	Priced int      `json:"priced"`
	Total  int      `json:"total"`
	Source string   `json:"source"`
	Errors []string `json:"errors"`
	At     string   `json:"at"`
}

type PulseItem struct {
	Symbol    string  `json:"symbol"`
	Label     string  `json:"label"`
	Price     float64 `json:"price"`
	PrevClose float64 `json:"prev_close"`
	Change    float64 `json:"change"`
	ChangePct float64 `json:"change_pct"`
	Source    string  `json:"source"`
}

type klineEntry struct {
	fetchedAt time.Time
	bars      []domain.KlineBar
	source    string
}

type Service struct {
	cfgMgr    *config.Manager
	store     *sqlite.Store
	clock     *domain.MarketClock
	moomooCli *moomoo.RestClient
	schwabCli *schwab.Client
	hub       *stream.Hub

	mu              sync.RWMutex
	lastRefresh     RefreshResult
	pulseCache      []PulseItem
	pulseAt         time.Time
	benchLiveQuotes map[string]domain.Quote
	benchRecordedAt time.Time
	authKlineCache  map[string]klineEntry
	demoKlineCache  map[string]klineEntry
	klineSF         singleflight.Group
	benchSF         singleflight.Group
}

func NewService(
	cfgMgr *config.Manager,
	store *sqlite.Store,
	clock *domain.MarketClock,
	mm *moomoo.RestClient,
	sc *schwab.Client,
	hub *stream.Hub,
) *Service {
	return &Service{
		cfgMgr:          cfgMgr,
		store:           store,
		clock:           clock,
		moomooCli:       mm,
		schwabCli:       sc,
		hub:             hub,
		benchLiveQuotes: map[string]domain.Quote{},
		authKlineCache:  map[string]klineEntry{},
		demoKlineCache:  map[string]klineEntry{},
	}
}

// PickSessionPrice selects the most realistic execution price for the active market session.
func PickSessionPrice(q domain.Quote, session string) (*decimal.Decimal, string) {
	prefix := "moomoo"
	if q.Source == "schwab" {
		prefix = "schwab"
	}
	switch session {
	case "pre":
		if q.PrePrice != nil && q.PrePrice.GreaterThan(domain.Zero) {
			return q.PrePrice, prefix + "·盘前"
		}
	case "post":
		if q.PostPrice != nil && q.PostPrice.GreaterThan(domain.Zero) {
			return q.PostPrice, prefix + "·盘后"
		}
	case "overnight":
		if q.NightPrice != nil && q.NightPrice.GreaterThan(domain.Zero) {
			return q.NightPrice, prefix + "·夜盘"
		}
	}
	return q.LastPrice, prefix
}

// Refresh updates quotes in SQLite using moomoo REST -> Schwab Market Data API fallback chain.
func (s *Service) Refresh(ctx context.Context, symbols []string, isolatedProbe bool) RefreshResult {
	uniq := uniqueUpper(symbols)
	nowISO := time.Now().UTC().Format(time.RFC3339)
	if len(uniq) == 0 {
		return RefreshResult{Source: "none", At: nowISO}
	}

	if s.cfgMgr.IsMock() {
		mockQuotes := GenerateMockQuotes(uniq, s.clock.EffectiveSession(time.Now()))
		_ = s.store.UpsertQuotes(ctx, mockQuotes)
		res := RefreshResult{
			Priced: len(mockQuotes),
			Total:  len(uniq),
			Source: "mock",
			Errors: []string{},
			At:     nowISO,
		}
		if !isolatedProbe {
			s.setLastRefresh(res)
		}
		return res
	}

	cfg := s.cfgMgr.Current()
	provider := strings.ToLower(cfg.Quotes.Provider)
	session := s.clock.EffectiveSession(time.Now())
	fresh := map[string]bool{}
	sources := map[string]bool{}
	var errs []string
	var batch []domain.Quote

	// 1) Moomoo REST (primary: 105-field multi-session + multi-period momentum)
	if (provider == "auto" || provider == "moomoo") && s.moomooCli != nil && s.moomooCli.Enabled() {
		codeToSym := make(map[string]string, len(uniq))
		codes := make([]string, 0, len(uniq))
		for _, sym := range uniq {
			code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
			codeToSym[code] = sym
			codes = append(codes, code)
		}
		snap, err := s.moomooCli.Snapshot(ctx, codes)
		if err != nil {
			errs = append(errs, "moomoo行情: "+err.Error())
		}
		if len(snap) > 0 {
			for code, sym := range codeToSym {
				q, ok := snap[code]
				if !ok || q.LastPrice == nil {
					continue
				}
				picked, srcLabel := PickSessionPrice(q, session)
				q.Symbol = sym
				q.LastPrice = picked
				q.Session = session
				q.Source = srcLabel
				q.Error = ""
				batch = append(batch, q)
				fresh[sym] = true
				sources["moomoo"] = true
			}
		}
	}

	// 2) Schwab Market Data API fallback (or explicit provider=schwab; COALESCE preserves existing metrics_json!)
	var schwabTargets []string
	if provider == "schwab" {
		schwabTargets = uniq
	} else if provider == "auto" {
		for _, sym := range uniq {
			if !fresh[sym] {
				schwabTargets = append(schwabTargets, sym)
			}
		}
	}
	if len(schwabTargets) > 0 && s.schwabCli != nil && s.schwabCli.Enabled() {
		sq, err := s.schwabCli.GetMarketQuotes(ctx, schwabTargets)
		if err != nil {
			errs = append(errs, "嘉信行情: "+err.Error())
		}
		if len(sq) > 0 {
			for _, sym := range schwabTargets {
				q, ok := sq[sym]
				if !ok || q.LastPrice == nil {
					continue
				}
				picked, srcLabel := PickSessionPrice(q, session)
				q.Symbol = sym
				q.LastPrice = picked
				q.Session = session
				q.Source = srcLabel
				q.Error = ""
				batch = append(batch, q)
				fresh[sym] = true
				sources["schwab"] = true
			}
		}
	}

	if len(batch) > 0 {
		_ = s.store.UpsertQuotes(ctx, batch)
		if !isolatedProbe && s.hub != nil {
			ticks := make([]map[string]any, 0, len(batch))
			for _, q := range batch {
				if q.LastPrice != nil {
					ticks = append(ticks, map[string]any{
						"symbol":     q.Symbol,
						"last_price": domain.Float64(*q.LastPrice, 4),
						"source":     q.Source,
					})
				}
			}
			if len(ticks) > 0 {
				s.hub.Broadcast("quote_batch", ticks)
			}
		}
	}

	stored, _ := s.store.GetQuotes(ctx)
	priced := 0
	for _, sym := range uniq {
		if q, ok := stored[sym]; ok && q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
			priced++
		}
	}

	srcList := make([]string, 0, len(sources))
	for k := range sources {
		srcList = append(srcList, k)
	}
	srcStr := strings.Join(srcList, "+")
	if srcStr == "" {
		if priced > 0 {
			srcStr = "cache"
		} else {
			srcStr = "none"
		}
	}
	if len(errs) > 5 {
		errs = errs[:5]
	}
	res := RefreshResult{
		Priced: priced,
		Total:  len(uniq),
		Source: srcStr,
		Errors: errs,
		At:     nowISO,
	}
	if !isolatedProbe {
		s.setLastRefresh(res)
	}
	return res
}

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

	v, _, _ := s.benchSF.Do("benchmarks", func() (any, error) {
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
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
						if pricePtr == nil {
							pricePtr = q.PrevClose
						}
						if pricePtr == nil {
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
				if q, ok := snap["US..NDX"]; ok && q.LastPrice != nil {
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
					if q, ok := snap[spec.code]; ok && q.LastPrice != nil {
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
					kbars, err = s.moomooCli.Klines(bgCtx, "US."+sym, 2, 260, s.clock.NowET().Format("2006-01-02"), false)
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
	if res, ok := v.([]PulseItem); ok {
		return append([]PulseItem(nil), res...)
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
		go func() {
			_, _, _ = s.benchSF.Do("pulse", func() (any, error) {
				bgCtx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
				defer cancel()
				return s.RefreshBenchmarks(bgCtx), nil
			})
		}()
		return cached
	}
	// Cold cache: coalesce concurrent callers via singleflight with bounded timeout.
	v, _, _ := s.benchSF.Do("pulse", func() (any, error) {
		fetchCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		return s.RefreshBenchmarks(fetchCtx), nil
	})
	if items, ok := v.([]PulseItem); ok && len(items) > 0 {
		return items
	}
	return nil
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
	tooFresh := !s.benchRecordedAt.IsZero() && time.Since(s.benchRecordedAt) < 2*time.Minute
	s.mu.RUnlock()
	if tooFresh {
		return
	}
	fetched := s.fetchLiveBenchmarkETFQuotes(ctx, session)
	if len(fetched) == 0 {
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
	sess := "regular"
	if s.clock != nil {
		sess = s.clock.EffectiveSession(time.Now())
	}
	if sess != "pre" && sess != "regular" && sess != "post" && sess != "overnight" {
		return 0, 0, false
	}
	s.mu.RLock()
	cachedQ, hasCached := s.benchLiveQuotes[u]
	s.mu.RUnlock()
	if hasCached && cachedQ.Session == sess && cachedQ.LastPrice != nil && cachedQ.LastPrice.GreaterThan(domain.Zero) {
		if t, tErr := time.Parse(time.RFC3339, cachedQ.AsOf); tErr == nil && time.Since(t) < 45*time.Second {
			return domain.Float64(*cachedQ.LastPrice, 4), t.UTC().Unix(), true
		}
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
	fetchCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	fetched := s.fetchLiveBenchmarkETFQuotes(fetchCtx, sess)
	if q, ok := fetched[u]; ok && q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
		return domain.Float64(*q.LastPrice, 4), time.Now().UTC().Unix(), true
	}
	if hasCached && cachedQ.Session == sess && cachedQ.LastPrice != nil && cachedQ.LastPrice.GreaterThan(domain.Zero) {
		if t, tErr := time.Parse(time.RFC3339, cachedQ.AsOf); tErr == nil && time.Since(t) < 5*time.Minute {
			return domain.Float64(*cachedQ.LastPrice, 4), t.UTC().Unix(), true
		}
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
	etLoc, locErr := time.LoadLocation("America/New_York")
	if locErr != nil {
		etLoc = time.FixedZone("America/New_York", -5*3600)
	}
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

func (s *Service) LastRefreshStatus(ctx context.Context) map[string]any {
	s.mu.RLock()
	lr := s.lastRefresh
	s.mu.RUnlock()

	positions, _ := s.store.GetAccountPositions(ctx)
	quotes, _ := s.store.GetQuotes(ctx)
	syms := map[string]bool{}
	for _, p := range positions {
		syms[p.Symbol] = true
	}
	priced := 0
	for sym := range syms {
		if q, ok := quotes[sym]; ok && q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
			priced++
		}
	}
	return map[string]any{
		"provider":    s.cfgMgr.Current().Quotes.Provider,
		"last_source": lr.Source,
		"last_at":     lr.At,
		"priced":      priced,
		"total":       len(syms),
		"errors":      lr.Errors,
	}
}

func (s *Service) setLastRefresh(r RefreshResult) {
	s.mu.Lock()
	s.lastRefresh = r
	s.mu.Unlock()
}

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
	return ktype == 2 || ktype == 3 || ktype == 4 || ktype == 5 || ktype == 11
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
	s.mu.RLock()
	if hit, ok := s.demoKlineCache[cacheKey]; ok && time.Since(hit.fetchedAt) < 120*time.Second {
		s.mu.RUnlock()
		return hit.bars, hit.source, nil
	}
	s.mu.RUnlock()
	bars := GenerateMockKlines(sym, ktype, reqNum, endStr)
	s.putKlineCache(true, cacheKey, bars, "demo")
	return bars, "demo", nil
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
	staleWindow := 3 * time.Minute
	if isLongHorizonKType(ktype) {
		ttl = 60 * time.Second
		staleWindow = 15 * time.Minute
	}
	if offMarket {
		if isLongHorizonKType(ktype) {
			ttl = 5 * time.Minute
			staleWindow = 30 * time.Minute
		} else {
			ttl = 2 * time.Minute
			staleWindow = 10 * time.Minute
		}
	}
	if isDemo {
		ttl *= 3
		staleWindow *= 2
	}
	if endStr != "" && endStr < s.clock.NowET().Format("2006-01-02") {
		ttl = 10 * time.Minute
		staleWindow = 60 * time.Minute
	}

	s.mu.RLock()
	cache := s.authKlineCache
	if isDemo {
		cache = s.demoKlineCache
	}
	var staleBars []domain.KlineBar
	var staleSource string
	if hit, ok := cache[cacheKey]; ok {
		age := time.Since(hit.fetchedAt)
		if age < ttl {
			barsCopy := append([]domain.KlineBar(nil), hit.bars...)
			s.mu.RUnlock()
			return barsCopy, hit.source, nil
		}
		if age < staleWindow && len(hit.bars) > 0 {
			staleBars = append([]domain.KlineBar(nil), hit.bars...)
			staleSource = hit.source
		}
	}
	// If requesting a recent slice (num > 0) and full history (num=0) is already warm, slice in O(1).
	if num > 0 {
		if fullHit, ok := cache[fullCacheKey]; ok {
			age := time.Since(fullHit.fetchedAt)
			if age < ttl {
				sliced := fullHit.bars
				if len(sliced) > num {
					sliced = sliced[len(sliced)-num:]
				}
				barsCopy := append([]domain.KlineBar(nil), sliced...)
				s.mu.RUnlock()
				return barsCopy, fullHit.source, nil
			}
			if len(staleBars) == 0 && age < staleWindow && len(fullHit.bars) > 0 {
				sliced := fullHit.bars
				if len(sliced) > num {
					sliced = sliced[len(sliced)-num:]
				}
				staleBars = append([]domain.KlineBar(nil), sliced...)
				staleSource = fullHit.source
			}
		}
	}
	s.mu.RUnlock()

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

	runFetch := func(callCtx context.Context, bypassRAM bool) (any, error) {
		if !bypassRAM {
			s.mu.RLock()
			c := s.authKlineCache
			if isDemo {
				c = s.demoKlineCache
			}
			if hit, ok := c[cacheKey]; ok && time.Since(hit.fetchedAt) < ttl {
				barsCopy := append([]domain.KlineBar(nil), hit.bars...)
				s.mu.RUnlock()
				return sfRes{bars: barsCopy, source: hit.source}, nil
			}
			s.mu.RUnlock()
		}

		fetchCtx, cancel := context.WithTimeout(context.WithoutCancel(callCtx), 25*time.Second)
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
			mmNum := num
			if mmNum <= 0 || mmNum > 370 {
				mmNum = 370
			}
			ovBarsCh = make(chan []domain.KlineBar, 1)
			go func() {
				ovBarsCh <- s.fetchMoomooOvernightBars(fetchCtx, code, ktype, mmNum)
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
						bars = mergeKlineBars(persistedDaily, tailBars)
						usedIncremental = true
						if s.store != nil {
							_ = s.store.UpsertDailyKlineCache(fetchCtx, sym, tailBars, "schwab", false)
						}
					}
				}
			}

			if !usedIncremental {
				bars, err = s.schwabCli.GetPriceHistory(fetchCtx, sym, ktype, num, extended, endStr)
				if err == nil && len(bars) > 0 && ktype == 2 && endStr == "" && !isDemo && num == 0 && s.store != nil {
					_ = s.store.UpsertDailyKlineCache(fetchCtx, sym, bars, "schwab", len(persistedDaily) > 0)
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
					mmNum := num
					if mmNum <= 0 || mmNum > 370 {
						mmNum = 370
					}
					if s.clock.EffectiveSession(time.Now()) != "overnight" && s.intradayNeedsFreshnessFallback(bars, extended) {
						extMode := 0
						if extended {
							extMode = 1
						}
						if mmBars, mmErr := s.moomooCli.CurKlines(fetchCtx, code, ktype, mmNum, extMode); mmErr == nil && len(mmBars) > 0 {
							if mmBars[len(mmBars)-1].Time > bars[len(bars)-1].Time {
								bars = mergeKlineBars(bars, mmBars)
								src = "schwab+moomoo"
							}
						} else if mmBars, mmErr := s.moomooCli.Klines(fetchCtx, code, ktype, mmNum, s.clock.NowET().Format("2006-01-02"), extended); mmErr == nil && len(mmBars) > 0 {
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
				if usedIncremental && num > 0 {
					s.putKlineCache(isDemo, fullCacheKey, bars, src)
				}
				if num > 0 && len(bars) > num {
					bars = bars[len(bars)-num:]
				}
				s.putKlineCache(isDemo, cacheKey, bars, src)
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
				targetEnd = s.clock.NowET().Format("2006-01-02")
			}
			mmNum := num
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
					bars = mergeKlineBars(persistedDaily, bars)
					src = "cache+moomoo"
				}
				if endStr == "" && isLongHorizonKType(ktype) {
					bars = s.enrichLivePeriodBar(fetchCtx, sym, ktype, bars)
				}
				if src == "cache+moomoo" && num > 0 {
					s.putKlineCache(isDemo, fullCacheKey, bars, src)
				}
				if num > 0 && len(bars) > num {
					bars = bars[len(bars)-num:]
				}
				s.putKlineCache(isDemo, cacheKey, bars, src)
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
			if num > 0 && len(bars) > num {
				bars = bars[len(bars)-num:]
			}
			s.putKlineCache(isDemo, cacheKey, bars, "cache")
			return sfRes{bars: append([]domain.KlineBar(nil), bars...), source: "cache"}, nil
		}

		if isDemo {
			bars := GenerateMockKlines(sym, ktype, mockBarCount(ktype, num), endStr)
			s.putKlineCache(true, cacheKey, bars, "demo")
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
		go func() {
			_, _, _ = s.klineSF.Do(sfKey, func() (any, error) {
				return runFetch(context.Background(), true)
			})
		}()
		return staleBars, staleSource, nil
	}

	// SQLite-backed Stale-While-Revalidate for Stage-1 sliced daily K-lines (ktype=2, num>0) when RAM cache is cold
	// (e.g., after server restart or cache eviction): serve persisted recent history + live quote bar in <5ms
	// while reconciling the incremental Schwab tail & split-adjustment check asynchronously in the background.
	if ktype == 2 && num > 0 && endStr == "" && !isDemo && s.store != nil {
		if persistedBars, pSrc, latestUpd, pErr := s.store.QueryDailyKlineCache(ctx, sym); pErr == nil && len(persistedBars) >= 20 && pSrc == "schwab" && !latestUpd.IsZero() {
			lastBarAge := time.Since(time.Unix(persistedBars[len(persistedBars)-1].Time, 0))
			swrWindow := 30 * time.Minute
			if offMarket {
				swrWindow = 24 * time.Hour
			}
			if lastBarAge < 5*24*time.Hour && time.Since(latestUpd) < swrWindow {
				enriched := s.enrichLivePeriodBar(ctx, sym, ktype, persistedBars)
				outBars := enriched
				if len(outBars) > num {
					outBars = outBars[len(outBars)-num:]
				}
				s.putKlineCache(false, cacheKey, outBars, pSrc)
				go func() {
					_, _, _ = s.klineSF.Do(fmt.Sprintf("%v:%s", false, fullCacheKey), func() (any, error) {
						return runFetch(context.Background(), true)
					})
				}()
				return append([]domain.KlineBar(nil), outBars...), pSrc, nil
			}
		}
	}

	v, sfErr, _ := s.klineSF.Do(sfKey, func() (any, error) {
		return runFetch(ctx, false)
	})
	if sfErr != nil {
		return nil, "", sfErr
	}
	res := v.(sfRes)
	return append([]domain.KlineBar(nil), res.bars...), res.source, nil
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
	const maxWarmSymbols = 12
	if len(uniq) > maxWarmSymbols {
		uniq = uniq[:maxWarmSymbols]
	}

	sem := make(chan struct{}, 2)
	var wg sync.WaitGroup
	var mu sync.Mutex
	warmed := 0

	for _, sym := range uniq {
		if ctx.Err() != nil {
			break
		}
		sym := sym
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()

			itemCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
			defer cancel()

			okAny := false
			if bars, _, err := s.Klines(itemCtx, sym, 2, 0, false, false); err == nil && len(bars) > 0 {
				okAny = true
			}
			if itemCtx.Err() == nil {
				if bars, _, err := s.Klines(itemCtx, sym, 1, 0, true, false); err == nil && len(bars) > 0 {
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
	storedBars := append([]domain.KlineBar(nil), bars...)
	s.mu.Lock()
	defer s.mu.Unlock()
	cache := s.authKlineCache
	if isDemo {
		cache = s.demoKlineCache
	}
	for len(cache) >= 256 {
		var oldestKey string
		var oldestAt time.Time
		for k, entry := range cache {
			if oldestKey == "" || entry.fetchedAt.Before(oldestAt) {
				oldestKey = k
				oldestAt = entry.fetchedAt
			}
		}
		if oldestKey == "" {
			break
		}
		delete(cache, oldestKey)
	}
	cache[key] = klineEntry{fetchedAt: time.Now(), bars: storedBars, source: source}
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

// mergeKlineBars merges supplemental bars into base bars sorted ascending by timestamp,
// preferring newer supplemental bars on duplicate timestamps.
func mergeKlineBars(base, extra []domain.KlineBar) []domain.KlineBar {
	combined := make([]domain.KlineBar, 0, len(base)+len(extra))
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

// BaseMockPrices defines realistic reference prices, beta, and multi-period baseline for US mega-caps & ETFs.
var BaseMockPrices = map[string]struct {
	Price  float64
	CNName string
	Name   string
	PE     float64
	PB     float64
	Div    float64
	MCap   float64
	W52H   float64
	W52L   float64
	Beta   float64
}{
	"NVDA":  {142.80, "英伟达", "NVIDIA CORP", 52.4, 48.2, 0.04, 3.51e12, 153.13, 86.62, 1.68},
	"AAPL":  {234.50, "苹果", "APPLE INC", 34.8, 52.1, 1.00, 3.56e12, 241.80, 164.08, 1.18},
	"MSFT":  {438.20, "微软", "MICROSOFT CORP", 36.1, 12.4, 3.32, 3.26e12, 468.35, 366.50, 0.96},
	"GOOGL": {182.60, "谷歌-A", "ALPHABET INC CL A", 24.2, 7.1, 0.80, 2.24e12, 193.31, 130.67, 1.05},
	"AMZN":  {210.40, "亚马逊", "AMAZON.COM INC", 44.5, 8.9, 0.00, 2.21e12, 218.90, 144.05, 1.19},
	"META":  {592.30, "Meta Platforms", "META PLATFORMS INC", 27.9, 9.2, 2.00, 1.49e12, 612.00, 390.42, 1.24},
	"VOO":   {548.90, "标普500ETF-Vanguard", "VANGUARD S&P 500 ETF", 25.1, 4.6, 6.84, 5.60e11, 558.40, 442.10, 1.00},
	"SCHD":  {84.65, "美国红利股ETF-Schwab", "SCHWAB US DIVIDEND EQUITY ETF", 16.8, 3.2, 2.98, 6.50e10, 87.20, 73.15, 0.78},
	"QQQ":   {514.20, "纳指100ETF-Invesco", "INVESCO QQQ TRUST", 32.4, 7.8, 2.92, 3.12e11, 524.80, 405.30, 1.16},
	"SPY":   {598.40, "标普500ETF-SPDR", "SPDR S&P 500 ETF TRUST", 25.2, 4.7, 6.96, 6.10e11, 608.00, 480.00, 1.00},
	"BRK.B": {468.40, "伯克希尔-B", "BERKSHIRE HATHAWAY CL B", 21.5, 1.6, 0.00, 1.01e12, 484.82, 356.10, 0.85},
	"TSLA":  {342.10, "特斯拉", "TESLA INC", 88.2, 15.6, 0.00, 1.09e12, 358.64, 138.80, 2.15},
	"AVGO":  {178.90, "博通", "BROADCOM INC", 39.6, 12.1, 2.36, 8.36e11, 186.42, 118.20, 1.38},
	"LLY":   {812.50, "礼来", "ELI LILLY & CO", 62.3, 54.0, 5.20, 7.72e11, 972.53, 610.00, 0.54},
	"JPM":   {242.80, "摩根大通", "JPMORGAN CHASE & CO", 13.4, 2.1, 5.00, 6.84e11, 249.60, 165.40, 1.08},
	"COST":  {945.60, "好市多", "COSTCO WHOLESALE CORP", 54.2, 17.8, 4.64, 4.19e11, 965.00, 610.00, 0.79},
	"PLTR":  {64.20, "Palantir", "PALANTIR TECHNOLOGIES", 160.0, 28.4, 0.00, 1.46e11, 66.00, 16.00, 2.40},
	"HD":    {408.20, "家得宝", "HOME DEPOT INC", 26.8, 120.0, 9.00, 4.05e11, 421.56, 323.77, 0.97},
	"ABBV":  {184.30, "艾伯维", "ABBVIE INC", 16.5, 38.2, 6.56, 3.25e11, 207.32, 153.58, 0.62},
	"PEP":   {164.70, "百事可乐", "PEPSICO INC", 20.1, 11.8, 5.42, 2.26e11, 183.41, 158.03, 0.52},
	"KO":    {64.80, "可口可乐", "COCA-COLA CO", 22.8, 10.4, 1.94, 2.79e11, 73.53, 57.93, 0.58},
	"CVX":   {158.90, "雪佛龙", "CHEVRON CORP", 14.9, 1.8, 6.52, 2.86e11, 167.11, 135.37, 0.91},
	"TXN":   {204.50, "德州仪器", "TEXAS INSTRUMENTS INC", 36.2, 10.7, 5.44, 1.86e11, 220.39, 158.11, 1.02},
	"VZ":    {42.90, "威瑞森", "VERIZON COMMUNICATIONS", 9.4, 1.9, 2.71, 1.81e11, 45.36, 37.59, 0.41},
	"CSCO":  {58.60, "思科", "CISCO SYSTEMS INC", 16.2, 5.1, 1.60, 2.34e11, 59.88, 44.50, 0.82},
	"LMT":   {542.30, "洛克希德马丁", "LOCKHEED MARTIN CORP", 19.8, 18.5, 13.20, 1.29e11, 618.95, 413.92, 0.49},
}

func GenerateMockPulse() []PulseItem {
	qs := GenerateMockQuotes([]string{"SPY", "QQQ"}, "regular")
	tMin := float64(time.Now().Unix()) / 60.0
	var out []PulseItem
	for _, q := range qs {
		p := domain.Float64(*q.LastPrice, 2)
		prev := domain.Float64(*q.PrevClose, 2)
		if q.Symbol == "SPY" {
			spx := math.Round(p*10.02*100) / 100
			spxPrev := math.Round(prev*10.02*100) / 100
			out = append(out, PulseItem{
				Symbol: "$SPX", Label: "标普500", Price: spx, PrevClose: spxPrev,
				Change:    math.Round((spx-spxPrev)*100) / 100,
				ChangePct: math.Round(((spx/spxPrev)-1)*10000) / 100,
				Source:    "mock",
			})
		}
		if q.Symbol == "QQQ" {
			ndx := math.Round(p*41.05*100) / 100
			ndxPrev := math.Round(prev*41.05*100) / 100
			out = append(out, PulseItem{
				Symbol: ".NDX", Label: "纳指100", Price: ndx, PrevClose: ndxPrev,
				Change:    math.Round((ndx-ndxPrev)*100) / 100,
				ChangePct: math.Round(((ndx/ndxPrev)-1)*10000) / 100,
				Source:    "mock",
			})
		}
	}
	vixPrev := 15.80
	vix := math.Round((vixPrev+math.Sin(tMin*0.05)*0.65)*100) / 100
	out = append(out, PulseItem{
		Symbol: "$VIX", Label: "VIX恐慌", Price: vix, PrevClose: vixPrev,
		Change:    math.Round((vix-vixPrev)*100) / 100,
		ChangePct: math.Round(((vix/vixPrev)-1)*10000) / 100,
		Source:    "mock",
	})
	return out
}

func GenerateMockBenchmarkBars(symbol string, num int) []domain.BenchmarkBar {
	kbars := GenerateMockKlines(symbol, 2, num)
	out := make([]domain.BenchmarkBar, 0, len(kbars))
	nowISO := time.Now().UTC().Format(time.RFC3339)
	for _, kb := range kbars {
		out = append(out, domain.BenchmarkBar{
			Symbol:      strings.ToUpper(symbol),
			Granularity: "daily",
			BarDate:     time.Unix(kb.Time, 0).UTC().Format("2006-01-02"),
			Timestamp:   kb.Time,
			Open:        kb.Open,
			High:        kb.High,
			Low:         kb.Low,
			Close:       kb.Close,
			Volume:      kb.Volume,
			UpdatedAt:   nowISO,
		})
	}
	return out
}

// GenerateMockIntradayBenchmarkBars builds realistic intraday benchmark bars aligned to the timestamp span of rows.
func GenerateMockIntradayBenchmarkBars(symbol, rangeKey string, rows []domain.EquitySnapshot) []domain.BenchmarkBar {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	ktype := 6 // 5m
	num := 180
	if rangeKey == "1w" {
		ktype = 8 // 60m (~7 days)
		num = 192
	}
	if len(rows) >= 2 && rows[0].Timestamp > 0 && rows[len(rows)-1].Timestamp > rows[0].Timestamp {
		spanSec := rows[len(rows)-1].Timestamp - rows[0].Timestamp
		stepSec := int64(300)
		if ktype == 8 {
			stepSec = 3600
		}
		needed := int(spanSec/stepSec) + 12
		if needed > num {
			num = needed
		}
		if num > 600 {
			num = 600
		}
	}
	kbars := GenerateMockKlines(sym, ktype, num)
	out := make([]domain.BenchmarkBar, 0, len(kbars))
	nowISO := time.Now().UTC().Format(time.RFC3339)
	for _, kb := range kbars {
		out = append(out, domain.BenchmarkBar{
			Symbol:      sym,
			Granularity: "intraday",
			BarDate:     time.Unix(kb.Time, 0).UTC().Format("2006-01-02T15:04:05Z"),
			Timestamp:   kb.Time,
			Open:        kb.Open,
			High:        kb.High,
			Low:         kb.Low,
			Close:       kb.Close,
			Volume:      kb.Volume,
			UpdatedAt:   nowISO,
		})
	}
	return out
}

// GenerateMockQuotes creates realistic deterministic-plus-sinusoidal quotes with multi-period momentum & NBBO.
func GenerateMockQuotes(symbols []string, session string) []domain.Quote {
	now := time.Now()
	nowISO := now.UTC().Format(time.RFC3339)
	tMin := float64(now.Unix()) / 60.0
	out := make([]domain.Quote, 0, len(symbols))

	for _, sym := range symbols {
		u := strings.ToUpper(sym)
		seed := deterministicSeed(u)
		base := 100.0 + float64(seed%260)
		cnName, name := "", u
		pe, pb, div, mcap, w52h, w52l, beta := 22.0, 4.5, 1.2, 1.2e11, base*1.25, base*0.76, 1.05
		if info, ok := BaseMockPrices[u]; ok {
			base = info.Price
			cnName = info.CNName
			name = info.Name
			pe, pb, div, mcap, w52h, w52l, beta = info.PE, info.PB, info.Div, info.MCap, info.W52H, info.W52L, info.Beta
		}

		phase := float64(seed%360) * math.Pi / 180.0
		dayDeltaPct := math.Sin(phase+tMin*0.04)*0.022 + math.Cos(phase*1.7)*0.009
		prev := math.Round(base*100) / 100
		last := math.Round(prev*(1+dayDeltaPct)*100) / 100
		pre := math.Round(last*(1+math.Sin(phase+1)*0.004)*100) / 100
		post := math.Round(last*(1+math.Cos(phase+2)*0.005)*100) / 100
		night := math.Round(last*(1+math.Sin(phase+3)*0.003)*100) / 100

		lastD := decimal.NewFromFloat(last)
		prevD := decimal.NewFromFloat(prev)
		preD := decimal.NewFromFloat(pre)
		postD := decimal.NewFromFloat(post)
		nightD := decimal.NewFromFloat(night)

		divy := 0.0
		if last > 0 && div > 0 {
			divy = math.Round((div/last)*10000) / 100
		}

		c5d := math.Round(last/(1+math.Sin(phase*1.2)*0.045)*100) / 100
		c20d := math.Round(last/(1+0.025+math.Cos(phase*0.8)*0.065)*100) / 100
		c60d := math.Round(last/(1+0.075+math.Sin(phase*0.5)*0.095)*100) / 100
		cytd := math.Round(last/(1+0.18+math.Cos(phase*0.3)*0.16)*100) / 100
		c250d := math.Round(last/(1+0.24+math.Sin(phase*0.2)*0.22)*100) / 100

		out = append(out, domain.Quote{
			Symbol:     u,
			LastPrice:  &lastD,
			PrevClose:  &prevD,
			PrePrice:   &preD,
			PostPrice:  &postD,
			NightPrice: &nightD,
			Session:    session,
			Source:     "mock",
			AsOf:       nowISO,
			Name:       name,
			CNName:     cnName,
			Metrics: map[string]any{
				"open":         math.Round(prev*(1+dayDeltaPct*0.35)*100) / 100,
				"high":         math.Round(math.Max(last, prev)*1.012*100) / 100,
				"low":          math.Round(math.Min(last, prev)*0.988*100) / 100,
				"bid":          math.Round((last-0.02)*100) / 100,
				"ask":          math.Round((last+0.02)*100) / 100,
				"bidv":         float64(400 + (seed % 1200)),
				"askv":         float64(300 + (seed % 1000)),
				"vol":          float64(1_200_000 + (seed % 18_000_000)),
				"amp":          math.Round((math.Abs(dayDeltaPct)*100+1.15)*100) / 100,
				"pe":           pe,
				"pb":           pb,
				"eps":          math.Round((last/math.Max(pe, 1))*100) / 100,
				"div":          div,
				"divy":         divy,
				"mcap":         mcap,
				"w52h":         w52h,
				"w52l":         w52l,
				"beta":         beta,
				"is_shortable": true,
				"is_htb":       false,
				"htb_rate":     0.25,
				"pre_chg":      math.Round(((pre/prev)-1)*10000) / 100,
				"post_chg":     math.Round(((post/last)-1)*10000) / 100,
				"night_chg":    math.Round(((night/last)-1)*10000) / 100,
				"c5d":          c5d,
				"c20d":         c20d,
				"c60d":         c60d,
				"cytd":         cytd,
				"c250d":        c250d,
				"chg_5d":       math.Round(((last/c5d)-1)*10000) / 100,
				"chg_20d":      math.Round(((last/c20d)-1)*10000) / 100,
				"chg_60d":      math.Round(((last/c60d)-1)*10000) / 100,
				"chg_ytd":      math.Round(((last/cytd)-1)*10000) / 100,
				"chg_1y":       math.Round(((last/c250d)-1)*10000) / 100,
			},
		})
	}
	return out
}

// GenerateMockKlines builds realistic deterministic OHLCV series ending near current mock price.
// Optional endDate (YYYY-MM-DD) anchors the last bar on or right before that date.
func GenerateMockKlines(symbol string, ktype, num int, endDate ...string) []domain.KlineBar {
	u := strings.ToUpper(symbol)
	seed := deterministicSeed(u)
	target := 120.0 + float64(seed%220)
	if info, ok := BaseMockPrices[u]; ok {
		target = info.Price
	}

	step := 24 * time.Hour
	volScale := 0.017
	switch ktype {
	case 1:
		step = time.Minute
		volScale = 0.0012
	case 3:
		step = 7 * 24 * time.Hour
		volScale = 0.032
	case 4:
		step = 30 * 24 * time.Hour
		volScale = 0.055
	case 11:
		step = 90 * 24 * time.Hour
		volScale = 0.085
	case 5:
		step = 365 * 24 * time.Hour
		volScale = 0.15
	case 8:
		step = time.Hour
		volScale = 0.0065
	case 10:
		step = 30 * time.Minute
		volScale = 0.0048
	case 7:
		step = 15 * time.Minute
		volScale = 0.0036
	case 6:
		step = 5 * time.Minute
		volScale = 0.0025
	}

	anchor := time.Now().UTC().Truncate(time.Minute)
	if len(endDate) > 0 && strings.TrimSpace(endDate[0]) != "" {
		if parsed, err := time.Parse("2006-01-02", strings.TrimSpace(endDate[0])); err == nil {
			anchor = parsed.UTC().Add(16 * time.Hour)
		}
	}

	// Build timestamps backwards from anchor so the final bar never overshoots endDate.
	times := make([]int64, num)
	curT := anchor
	for i := num - 1; i >= 0; i-- {
		if ktype == 2 {
			for curT.Weekday() == time.Saturday || curT.Weekday() == time.Sunday {
				curT = curT.Add(-24 * time.Hour)
			}
		}
		times[i] = curT.Unix()
		switch ktype {
		case 4:
			curT = curT.AddDate(0, -1, 0)
		case 11:
			curT = curT.AddDate(0, -3, 0)
		case 5:
			curT = curT.AddDate(-1, 0, 0)
		default:
			curT = curT.Add(-step)
		}
	}

	rawCloses := make([]float64, num)
	cur := 100.0
	for i := 0; i < num; i++ {
		h := hashInt(seed, uint64(i))
		drift := 0.00045
		shock := ((float64(h%2001) / 1000.0) - 1.0) * volScale
		cur = cur * (1 + drift + shock)
		if cur < 10 {
			cur = 10
		}
		rawCloses[i] = cur
	}
	scale := target / rawCloses[num-1]

	bars := make([]domain.KlineBar, 0, num)
	prevClose := rawCloses[0] * scale
	for i := 0; i < num; i++ {
		c := math.Round(rawCloses[i]*scale*100) / 100
		o := math.Round(prevClose*100) / 100
		h := hashInt(seed+99, uint64(i))
		wickUp := (float64(h%90) / 10000.0) + 0.002
		wickDn := (float64((h/97)%90) / 10000.0) + 0.002
		hi := math.Round(math.Max(o, c)*(1+wickUp)*100) / 100
		lo := math.Round(math.Min(o, c)*(1-wickDn)*100) / 100
		vol := float64(800_000 + (h % 9_500_000))
		bars = append(bars, domain.KlineBar{
			Time:   times[i],
			Open:   o,
			High:   hi,
			Low:    lo,
			Close:  c,
			Volume: vol,
		})
		prevClose = c
	}
	return bars
}

func deterministicSeed(s string) uint64 {
	sum := sha256.Sum256([]byte("folio-seed:" + s))
	return binary.BigEndian.Uint64(sum[:8])
}

func hashInt(seed, idx uint64) uint64 {
	var buf [16]byte
	binary.BigEndian.PutUint64(buf[:8], seed)
	binary.BigEndian.PutUint64(buf[8:], idx)
	sum := sha256.Sum256(buf[:])
	return binary.BigEndian.Uint64(sum[:8])
}

func uniqueUpper(in []string) []string {
	seen := make(map[string]bool, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		u := strings.ToUpper(strings.TrimSpace(s))
		if u != "" && !seen[u] {
			seen[u] = true
			out = append(out, u)
		}
	}
	return out
}
