package quotes

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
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
	fetchedAt    time.Time
	lastUsedUnix atomic.Int64
	bars         []domain.KlineBar
	source       string
	byteSize     int
}

type Service struct {
	cfgMgr    *config.Manager
	store     *sqlite.Store
	clock     *domain.MarketClock
	moomooCli *moomoo.RestClient
	schwabCli *schwab.Client
	hub       *stream.Hub

	mu              sync.RWMutex
	nowFunc         func() time.Time
	lastRefresh     RefreshResult
	pulseCache      []PulseItem
	pulseAt         time.Time
	benchLiveQuotes map[string]domain.Quote
	benchRecordedAt time.Time

	klineMu        sync.RWMutex
	authKlineCache map[string]*klineEntry
	demoKlineCache map[string]*klineEntry
	authKlineBytes int
	demoKlineBytes int
	klineSF        singleflight.Group
	benchSF        singleflight.Group

	bgMu     sync.Mutex
	bgClosed bool
	bgCtx    context.Context
	bgCancel context.CancelFunc
	bgWG     sync.WaitGroup
}

func NewService(
	cfgMgr *config.Manager,
	store *sqlite.Store,
	clock *domain.MarketClock,
	mm *moomoo.RestClient,
	sc *schwab.Client,
	hub *stream.Hub,
) *Service {
	bgCtx, bgCancel := context.WithCancel(context.Background())
	return &Service{
		cfgMgr:          cfgMgr,
		store:           store,
		clock:           clock,
		moomooCli:       mm,
		schwabCli:       sc,
		hub:             hub,
		benchLiveQuotes: map[string]domain.Quote{},
		authKlineCache:  map[string]*klineEntry{},
		demoKlineCache:  map[string]*klineEntry{},
		bgCtx:           bgCtx,
		bgCancel:        bgCancel,
	}
}

func (s *Service) now() time.Time {
	if s != nil && s.nowFunc != nil {
		return s.nowFunc()
	}
	return time.Now()
}

// Close cancels and waits for all detached SWR background refresh goroutines.
func (s *Service) Close() {
	if s == nil {
		return
	}
	s.bgMu.Lock()
	s.bgClosed = true
	cancel := s.bgCancel
	s.bgMu.Unlock()
	if cancel != nil {
		cancel()
	}
	s.bgWG.Wait()
}

func (s *Service) tryAcquireBG() (context.Context, func(), bool) {
	if s == nil {
		return nil, nil, false
	}
	s.bgMu.Lock()
	if s.bgClosed {
		s.bgMu.Unlock()
		return nil, nil, false
	}
	ctx := s.bgCtx
	if ctx == nil {
		ctx = context.Background()
	}
	s.bgWG.Add(1)
	s.bgMu.Unlock()
	return ctx, s.bgWG.Done, true
}

func (s *Service) goBackground(name string, fn func(context.Context)) {
	if s == nil || fn == nil {
		return
	}
	ctx, done, ok := s.tryAcquireBG()
	if !ok {
		return
	}
	go func() {
		defer done()
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("quotes background task panicked", "task", name, "recover", rec)
			}
		}()
		fn(ctx)
	}()
}

func (s *Service) effectiveSessionNow() string {
	if s != nil && s.clock != nil {
		return s.clock.EffectiveSession(time.Now())
	}
	return "regular"
}

func (s *Service) nowETDate() string {
	if s != nil && s.clock != nil {
		return s.clock.NowET().Format("2006-01-02")
	}
	return time.Now().UTC().Format("2006-01-02")
}

// PickSessionPrice selects the most realistic execution price for the active market session.
// During overnight, closed, and holiday sessions, quotes fall back through the most recent
// extended-hours price (NightPrice -> PostPrice -> LastPrice) so transitioning out of
// post-market at 20:00 ET keeps the off-market flat line continuous without snapping back
// to the 16:00 ET regular close.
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
		if q.PostPrice != nil && q.PostPrice.GreaterThan(domain.Zero) {
			return q.PostPrice, prefix + "·盘后"
		}
	case "closed", "holiday":
		if q.PostPrice != nil && q.PostPrice.GreaterThan(domain.Zero) {
			return q.PostPrice, prefix + "·盘后"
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
		mockQuotes := GenerateMockQuotes(uniq, s.effectiveSessionNow())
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
	session := s.effectiveSessionNow()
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
				if !ok || q.LastPrice == nil || !q.LastPrice.GreaterThan(domain.Zero) {
					continue
				}
				picked, srcLabel := PickSessionPrice(q, session)
				if picked == nil || !picked.GreaterThan(domain.Zero) {
					continue
				}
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
				if !ok || q.LastPrice == nil || !q.LastPrice.GreaterThan(domain.Zero) {
					continue
				}
				picked, srcLabel := PickSessionPrice(q, session)
				if picked == nil || !picked.GreaterThan(domain.Zero) {
					continue
				}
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

	stored, _ := s.store.GetQuotesBySymbols(ctx, uniq, false)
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

func (s *Service) LastRefreshStatus(ctx context.Context) map[string]any {
	s.mu.RLock()
	lr := s.lastRefresh
	s.mu.RUnlock()

	priced, total, _ := s.store.CountPricedHeldSymbols(ctx)
	return map[string]any{
		"provider":    s.cfgMgr.Snapshot().Quotes.Provider,
		"last_source": lr.Source,
		"last_at":     lr.At,
		"priced":      priced,
		"total":       total,
		"errors":      lr.Errors,
	}
}

func (s *Service) setLastRefresh(r RefreshResult) {
	s.mu.Lock()
	s.lastRefresh = r
	s.mu.Unlock()
}
