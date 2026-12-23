package demo

import (
	"context"
	"log/slog"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/app/quotes"
	"folio/internal/config"
	"folio/internal/domain"
	"github.com/shopspring/decimal"
)

// DemoUniverse restricts Visitor Demo live Moomoo quote & kline overlays to 26 known US symbols.
var DemoUniverse = map[string]bool{
	"NVDA": true, "AAPL": true, "MSFT": true, "GOOGL": true, "AMZN": true,
	"META": true, "VOO": true, "SCHD": true, "BRK.B": true, "AVGO": true,
	"LLY": true, "TSLA": true, "JPM": true, "COST": true, "PLTR": true,
	"HD": true, "ABBV": true, "PEP": true, "KO": true, "CVX": true,
	"TXN": true, "VZ": true, "CSCO": true, "LMT": true, "QQQ": true, "SPY": true,
}

type Service struct {
	cfgMgr    *config.Manager
	clock     *domain.MarketClock
	moomooCli *moomoo.RestClient

	mu           sync.Mutex
	quoteCache   map[string]domain.Quote
	quoteCacheAt time.Time
	failUntil    time.Time
	refreshing   bool
	pfCache      domain.PortfolioSummary
	pfCacheQuote time.Time
	pfCacheDay   string
	pfCacheValid bool

	bgMu     sync.Mutex
	bgClosed bool
	bgCtx    context.Context
	bgCancel context.CancelFunc
	bgWG     sync.WaitGroup
}

func NewService(cfgMgr *config.Manager, clock *domain.MarketClock, mm *moomoo.RestClient) *Service {
	bgCtx, bgCancel := context.WithCancel(context.Background())
	return &Service{
		cfgMgr:     cfgMgr,
		clock:      clock,
		moomooCli:  mm,
		quoteCache: map[string]domain.Quote{},
		bgCtx:      bgCtx,
		bgCancel:   bgCancel,
	}
}

// Close cancels and waits for all detached background quote refresh goroutines.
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

// BasePositions returns multi-broker (Schwab whole-share + IBKR fractional) US holdings.
func BasePositions() []domain.AccountPosition {
	now := time.Now().UTC()
	return []domain.AccountPosition{
		{AccountID: "demo:schwab:4402", Broker: "schwab", AccountLabel: "Schwab · …4402", Symbol: "NVDA", AssetType: "EQUITY", Description: "NVIDIA CORP", Quantity: decimal.NewFromFloat(180), AvgCost: decimal.NewFromFloat(86.20), Currency: "USD", Source: "demo", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "demo:ibkr:8801", Broker: "ibkr", AccountLabel: "IBKR · U***8801", Symbol: "NVDA", AssetType: "EQUITY", Description: "NVIDIA CORP", Quantity: decimal.NewFromFloat(60.7500), AvgCost: decimal.NewFromFloat(118.20), Currency: "USD", Source: "demo", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "demo:schwab:4402", Broker: "schwab", AccountLabel: "Schwab · …4402", Symbol: "VOO", AssetType: "ETF", Description: "VANGUARD S&P 500 ETF", Quantity: decimal.NewFromFloat(45), AvgCost: decimal.NewFromFloat(448.60), Currency: "USD", Source: "demo", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "demo:ibkr:8801", Broker: "ibkr", AccountLabel: "IBKR · U***8801", Symbol: "VOO", AssetType: "ETF", Description: "VANGUARD S&P 500 ETF", Quantity: decimal.NewFromFloat(20.3800), AvgCost: decimal.NewFromFloat(492.10), Currency: "USD", Source: "demo", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "demo:schwab:4402", Broker: "schwab", AccountLabel: "Schwab · …4402", Symbol: "AAPL", AssetType: "EQUITY", Description: "APPLE INC", Quantity: decimal.NewFromFloat(85), AvgCost: decimal.NewFromFloat(176.40), Currency: "USD", Source: "demo", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "demo:schwab:4402", Broker: "schwab", AccountLabel: "Schwab · …4402", Symbol: "MSFT", AssetType: "EQUITY", Description: "MICROSOFT CORP", Quantity: decimal.NewFromFloat(40), AvgCost: decimal.NewFromFloat(362.80), Currency: "USD", Source: "demo", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "demo:ibkr:8801", Broker: "ibkr", AccountLabel: "IBKR · U***8801", Symbol: "SCHD", AssetType: "ETF", Description: "SCHWAB US DIVIDEND EQUITY ETF", Quantity: decimal.NewFromFloat(190.4000), AvgCost: decimal.NewFromFloat(38.50), Currency: "USD", Source: "demo", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "demo:schwab:4402", Broker: "schwab", AccountLabel: "Schwab · …4402", Symbol: "GOOGL", AssetType: "EQUITY", Description: "ALPHABET INC CL A", Quantity: decimal.NewFromFloat(75), AvgCost: decimal.NewFromFloat(142.30), Currency: "USD", Source: "demo", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "demo:ibkr:8801", Broker: "ibkr", AccountLabel: "IBKR · U***8801", Symbol: "AMZN", AssetType: "EQUITY", Description: "AMAZON.COM INC", Quantity: decimal.NewFromFloat(52.6250), AvgCost: decimal.NewFromFloat(158.90), Currency: "USD", Source: "demo", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "demo:ibkr:8801", Broker: "ibkr", AccountLabel: "IBKR · U***8801", Symbol: "META", AssetType: "EQUITY", Description: "META PLATFORMS INC", Quantity: decimal.NewFromFloat(18.2500), AvgCost: decimal.NewFromFloat(412.00), Currency: "USD", Source: "demo", PositionChangedAt: now, LastVerifiedAt: now},
		{AccountID: "demo:ibkr:8801", Broker: "ibkr", AccountLabel: "IBKR · U***8801", Symbol: "AVGO", AssetType: "EQUITY", Description: "BROADCOM INC", Quantity: decimal.NewFromFloat(24.1500), AvgCost: decimal.NewFromFloat(149.20), Currency: "USD", Source: "demo", PositionChangedAt: now, LastVerifiedAt: now},
	}
}

// BaseCash returns realistic multi-broker cash balances.
func BaseCash() domain.CashSummary {
	return domain.CashSummary{
		Total:     15420.50,
		ByAccount: map[string]float64{"Schwab · …4402": 9420.50, "IBKR · U***8801": 6000.00},
		Source:    "demo",
		AsOf:      time.Now().UTC().Format(time.RFC3339),
		Stale:     false,
	}
}

func BaseAccountDetails() []domain.AccountSummary {
	return []domain.AccountSummary{
		{
			AccountID:        "demo:schwab:4402",
			Broker:           "schwab",
			BrokerLabel:      "Charles Schwab",
			AccountLabel:     "Schwab · …4402",
			DisplayName:      "MARGIN",
			Cash:             9420.50,
			BuyingPower:      68500.00,
			LiquidationValue: 109420.50,
			Capabilities:     domain.BrokerCapabilitiesFor("schwab"),
		},
		{
			AccountID:        "demo:ibkr:8801",
			Broker:           "ibkr",
			BrokerLabel:      "Interactive Brokers",
			AccountLabel:     "IBKR · U***8801",
			DisplayName:      "MARGIN (碎股启用)",
			Cash:             6000.00,
			BuyingPower:      34000.00,
			LiquidationValue: 64200.00,
			Capabilities:     domain.BrokerCapabilitiesFor("ibkr"),
		},
	}
}

func BaseMarginSnapshots() []domain.MarginSnapshot {
	now := time.Now().UTC().Format(time.RFC3339)
	return []domain.MarginSnapshot{
		{
			AccountID: "demo:schwab:4402", AccountLabel: "Schwab · …4402", Broker: "schwab", AccountType: "MARGIN",
			IsDayTrader: false, Equity: 109420.50, CashBalance: 9420.50, BuyingPower: 68500.00,
			StockBP: 68500.00, DayTradingBP: 0, MarginBalance: 0, MaintenanceReq: 27355.12,
			MaintenanceCall: 0, RegTCall: 0, IsInCall: false, SMA: 34250.00, AccruedInterest: 0,
			MarginUsagePct: 0, CushionPct: 75.00, UpdatedAt: now,
		},
		{
			AccountID: "demo:ibkr:8801", AccountLabel: "IBKR · U***8801", Broker: "ibkr", AccountType: "MARGIN",
			IsDayTrader: false, Equity: 64200.00, CashBalance: 6000.00, BuyingPower: 34000.00,
			StockBP: 34000.00, DayTradingBP: 0, MarginBalance: 2400.00, MaintenanceReq: 16650.00,
			MaintenanceCall: 0, RegTCall: 0, IsInCall: false, SMA: 17000.00, AccruedInterest: 14.25,
			MarginUsagePct: 3.74, CushionPct: 74.07, UpdatedAt: now,
		},
	}
}

// BaseFundamentals returns rich fundamentals including 4-quarter dividends, GICS sectors,
// and real VOO/SCHD top holdings & sector distributions.
func BaseFundamentals(nowET time.Time) map[string]domain.FundamentalData {
	makeDivs := func(qPs float64, daysUntilNext int) ([]domain.DividendRecord, float64, int, string, string, float64, float64) {
		if qPs <= 0 {
			return nil, 0, 0, "", "", 0, 0
		}
		var recs []domain.DividendRecord
		if daysUntilNext > 0 {
			ex := nowET.AddDate(0, 0, daysUntilNext)
			recs = append(recs, domain.DividendRecord{
				ExDate:   ex.Format("2006-01-02"),
				PayDate:  ex.AddDate(0, 0, 14).Format("2006-01-02"),
				PerShare: qPs,
				Currency: "USD",
			})
		}
		for q := 1; q <= 4; q++ {
			ex := nowET.AddDate(0, -3*q, 12)
			recs = append(recs, domain.DividendRecord{
				ExDate:   ex.Format("2006-01-02"),
				PayDate:  ex.AddDate(0, 0, 14).Format("2006-01-02"),
				PerShare: qPs,
				Currency: "USD",
			})
		}
		return domain.ComputeDividendSummary(recs, nowET)
	}

	build := func(sym, sec, ind string, plates []string, qPs float64, nextDays int) domain.FundamentalData {
		hist, ttm, cnt, lastEx, nextEx, nextPs, estNext := makeDivs(qPs, nextDays)
		var splits []domain.SplitRecord
		switch sym {
		case "NVDA":
			splits = []domain.SplitRecord{{ExDate: "2024-06-10", Rate: "10:1", Type: "拆股"}}
		case "AVGO":
			splits = []domain.SplitRecord{{ExDate: "2024-07-15", Rate: "10:1", Type: "拆股"}}
		}
		return domain.FundamentalData{
			Symbol:          sym,
			Sector:          sec,
			Industry:        ind,
			Plates:          plates,
			DivPsTTM:        ttm,
			DivCount:        cnt,
			DivHistory:      hist,
			LastEx:          lastEx,
			NextEx:          nextEx,
			NextPs:          nextPs,
			EstimatedNextPs: estNext,
			Splits:          splits,
			Buybacks: []domain.BuybackRecord{
				{Date: nowET.AddDate(0, -1, 0).Format("2006-01-02"), Amount: 8500000000, Shares: 62000000, Currency: "USD"},
				{Date: nowET.AddDate(0, -4, 0).Format("2006-01-02"), Amount: 7200000000, Shares: 54000000, Currency: "USD"},
			},
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		}
	}

	out := map[string]domain.FundamentalData{
		"NVDA":  build("NVDA", "Technology", "Semiconductors", []string{"AI 算力", "GPU", "数据中心", "费城半导体"}, 0.01, 18),
		"AAPL":  build("AAPL", "Technology", "Consumer Electronics", []string{"消费电子", "AI 终端", "标普500权重"}, 0.25, 24),
		"MSFT":  build("MSFT", "Technology", "Software - Infrastructure", []string{"云计算", "人工智能", "企业软件"}, 0.83, 11),
		"GOOGL": build("GOOGL", "Communication Services", "Internet Content & Information", []string{"数字广告", "人工智能", "云计算"}, 0.20, 31),
		"AMZN":  build("AMZN", "Consumer Cyclical", "Internet Retail", []string{"电商", "AWS 云计算", "AI 基础设施"}, 0, 0),
		"META":  build("META", "Communication Services", "Internet Content & Information", []string{"社交媒体", "数字广告", "开源大模型"}, 0.50, 19),
		"AVGO":  build("AVGO", "Technology", "Semiconductors", []string{"AI 芯片", "定制ASIC", "网络交换"}, 0.59, 14),
		"VOO":   build("VOO", "Other", "Index ETF", []string{"标普500", "大盘核心", "低费率ETF"}, 1.71, 9),
		"SCHD":  build("SCHD", "Other", "Dividend ETF", []string{"高股息", "价值红利", "防御配置"}, 0.26, 6),
		"BRK.B": build("BRK.B", "Financial Services", "Insurance - Diversified", []string{"价值投资"}, 0, 0),
		"LLY":   build("LLY", "Healthcare", "Drug Manufacturers", []string{"创新药"}, 1.30, 0),
		"TSLA":  build("TSLA", "Consumer Cyclical", "Electric Vehicles", []string{"新能源汽车"}, 0, 0),
		"JPM":   build("JPM", "Financial Services", "Banks - Diversified", []string{"大型银行"}, 1.25, 0),
		"COST":  build("COST", "Consumer Defensive", "Discount Stores", []string{"仓储会员", "防御消费"}, 1.16, 0),
		"PLTR":  build("PLTR", "Technology", "Software - Infrastructure", []string{"企业AI", "国防数据"}, 0, 0),
		"HD":    build("HD", "Consumer Cyclical", "Home Improvement Retail", []string{"家居零售"}, 2.25, 0),
		"ABBV":  build("ABBV", "Healthcare", "Drug Manufacturers", []string{"生物医药"}, 1.64, 0),
		"PEP":   build("PEP", "Consumer Defensive", "Beverages - Non-Alcoholic", []string{"必选消费"}, 1.355, 0),
		"KO":    build("KO", "Consumer Defensive", "Beverages - Non-Alcoholic", []string{"必选消费"}, 0.485, 0),
		"CVX":   build("CVX", "Energy", "Oil & Gas Integrated", []string{"传统能源"}, 1.63, 0),
		"TXN":   build("TXN", "Technology", "Semiconductors", []string{"模拟芯片"}, 1.36, 0),
		"VZ":    build("VZ", "Communication Services", "Telecom Services", []string{"电信运营商"}, 0.6775, 0),
		"CSCO":  build("CSCO", "Technology", "Communication Equipment", []string{"网络设备"}, 0.40, 0),
		"LMT":   build("LMT", "Industrials", "Aerospace & Defense", []string{"航空航天"}, 3.30, 0),
	}

	voo := out["VOO"]
	voo.Style = "Large Blend"
	voo.StyleCode = 11
	voo.StyleSize = "大盘"
	voo.StyleTone = "均衡"
	voo.HoldingsSource = "sec_nport"
	voo.HoldingsAsOf = "2026-09-30"
	voo.Holdings = []domain.ETFHolding{
		{Code: "AAPL", Name: "Apple Inc", Pct: 7.12},
		{Code: "NVDA", Name: "NVIDIA Corp", Pct: 6.84},
		{Code: "MSFT", Name: "Microsoft Corp", Pct: 6.45},
		{Code: "AMZN", Name: "Amazon.com Inc", Pct: 3.88},
		{Code: "META", Name: "Meta Platforms Inc", Pct: 2.56},
		{Code: "GOOGL", Name: "Alphabet Inc Cl A", Pct: 2.12},
		{Code: "BRK.B", Name: "Berkshire Hathaway Cl B", Pct: 1.74},
		{Code: "AVGO", Name: "Broadcom Inc", Pct: 1.68},
		{Code: "LLY", Name: "Eli Lilly & Co", Pct: 1.48},
		{Code: "TSLA", Name: "Tesla Inc", Pct: 1.44},
		{Code: "JPM", Name: "JPMorgan Chase & Co", Pct: 1.32},
	}
	voo.ETFDist = map[string][]domain.SectorDistItem{
		"SECTORS": {
			{Name: "Technology", Pct: 31.8},
			{Name: "Financial Services", Pct: 13.4},
			{Name: "Healthcare", Pct: 11.6},
			{Name: "Consumer Cyclical", Pct: 10.3},
			{Name: "Communication Services", Pct: 9.1},
			{Name: "Industrials", Pct: 8.5},
			{Name: "Consumer Defensive", Pct: 5.9},
			{Name: "Energy", Pct: 3.5},
			{Name: "Utilities", Pct: 2.4},
			{Name: "Real Estate", Pct: 2.2},
			{Name: "Basic Materials", Pct: 1.3},
		},
	}
	out["VOO"] = voo

	schd := out["SCHD"]
	schd.Style = "Large Value"
	schd.StyleCode = 10
	schd.StyleSize = "大盘"
	schd.StyleTone = "价值"
	schd.HoldingsSource = "sec_nport"
	schd.HoldingsAsOf = "2026-09-30"
	schd.Holdings = []domain.ETFHolding{
		{Code: "HD", Name: "Home Depot Inc", Pct: 4.52},
		{Code: "ABBV", Name: "AbbVie Inc", Pct: 4.38},
		{Code: "CVX", Name: "Chevron Corp", Pct: 4.21},
		{Code: "CSCO", Name: "Cisco Systems Inc", Pct: 4.16},
		{Code: "TXN", Name: "Texas Instruments Inc", Pct: 4.08},
		{Code: "PEP", Name: "PepsiCo Inc", Pct: 4.02},
		{Code: "KO", Name: "Coca-Cola Co", Pct: 3.96},
		{Code: "VZ", Name: "Verizon Communications", Pct: 3.92},
		{Code: "LMT", Name: "Lockheed Martin Corp", Pct: 3.84},
		{Code: "JPM", Name: "JPMorgan Chase & Co", Pct: 3.65},
	}
	schd.ETFDist = map[string][]domain.SectorDistItem{
		"SECTORS": {
			{Name: "Financial Services", Pct: 17.8},
			{Name: "Healthcare", Pct: 16.4},
			{Name: "Consumer Defensive", Pct: 14.2},
			{Name: "Industrials", Pct: 13.6},
			{Name: "Energy", Pct: 12.1},
			{Name: "Technology", Pct: 10.5},
			{Name: "Consumer Cyclical", Pct: 9.2},
			{Name: "Communication Services", Pct: 4.8},
			{Name: "Basic Materials", Pct: 1.4},
		},
	}
	out["SCHD"] = schd
	return out
}

const demoQuoteCacheTTL = 30 * time.Second

// Warmup asynchronously primes live demo quotes on startup so the very first visitor hits hot memory cache.
func (s *Service) Warmup(ctx context.Context) {
	if s == nil || s.cfgMgr.IsMock() || s.moomooCli == nil || !s.moomooCli.Enabled() {
		return
	}
	s.triggerBackgroundRefresh(ctx)
}

func (s *Service) buildMockQuotes() ([]string, string, map[string]domain.Quote) {
	syms := make([]string, 0, len(DemoUniverse))
	for k := range DemoUniverse {
		syms = append(syms, k)
	}
	sort.Strings(syms)
	session := s.clock.EffectiveSession(time.Now())
	out := map[string]domain.Quote{}
	for _, q := range quotes.GenerateMockQuotes(syms, session) {
		q.Source = "demo"
		out[q.Symbol] = q
	}
	return syms, session, out
}

func (s *Service) triggerBackgroundRefresh(parentCtx context.Context) {
	if s.cfgMgr.IsMock() || s.moomooCli == nil || !s.moomooCli.Enabled() {
		return
	}
	if parentCtx != nil && parentCtx.Err() != nil {
		return
	}
	s.bgMu.Lock()
	if s.bgClosed {
		s.bgMu.Unlock()
		return
	}
	baseCtx := s.bgCtx
	if baseCtx == nil {
		baseCtx = context.Background()
	}
	s.mu.Lock()
	if s.refreshing || time.Now().Before(s.failUntil) {
		s.mu.Unlock()
		s.bgMu.Unlock()
		return
	}
	s.refreshing = true
	s.mu.Unlock()
	s.bgWG.Add(1)
	s.bgMu.Unlock()

	go func() {
		defer s.bgWG.Done()
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("demo quote refresh panicked", "panic", rec)
			}
			s.mu.Lock()
			s.refreshing = false
			s.mu.Unlock()
		}()
		fetchCtx, cancel := context.WithTimeout(baseCtx, 8*time.Second)
		defer cancel()

		syms, session, out := s.buildMockQuotes()
		cfg := s.cfgMgr.Current()
		codes := make([]string, 0, len(syms))
		codeToSym := make(map[string]string, len(syms))
		for _, sym := range syms {
			code := moomoo.ToMoomoo(sym, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides)
			codes = append(codes, code)
			codeToSym[code] = sym
		}
		snap, err := s.moomooCli.Snapshot(fetchCtx, codes)
		if err != nil {
			s.mu.Lock()
			s.failUntil = time.Now().Add(120 * time.Second)
			if len(s.quoteCache) == 0 {
				s.quoteCache = copyQuoteMap(out)
				s.quoteCacheAt = time.Now()
			}
			s.mu.Unlock()
			return
		}
		for code, sym := range codeToSym {
			if liveQ, ok := snap[code]; ok && liveQ.LastPrice != nil && liveQ.LastPrice.GreaterThan(domain.Zero) {
				picked, srcLabel := quotes.PickSessionPrice(liveQ, session)
				if picked == nil || !picked.GreaterThan(domain.Zero) {
					continue
				}
				liveQ.Symbol = sym
				liveQ.LastPrice = picked
				liveQ.Session = session
				liveQ.Source = srcLabel
				out[sym] = liveQ
			}
		}
		s.mu.Lock()
		s.quoteCache = copyQuoteMap(out)
		s.quoteCacheAt = time.Now()
		s.mu.Unlock()
	}()
}

// GetQuotes returns live Moomoo quotes for DemoUniverse or deterministic mock quotes
// using non-blocking Stale-While-Revalidate so visitor requests NEVER stall on upstream REST latency.
func (s *Service) GetQuotes(ctx context.Context) map[string]domain.Quote {
	s.mu.Lock()
	hasCached := len(s.quoteCache) > 0
	isFresh := hasCached && time.Since(s.quoteCacheAt) < demoQuoteCacheTTL
	if isFresh {
		cp := copyQuoteMap(s.quoteCache)
		s.mu.Unlock()
		return cp
	}
	if hasCached {
		cp := copyQuoteMap(s.quoteCache)
		s.mu.Unlock()
		s.triggerBackgroundRefresh(context.Background())
		return cp
	}
	s.mu.Unlock()

	_, _, out := s.buildMockQuotes()
	s.mu.Lock()
	if len(s.quoteCache) == 0 {
		s.quoteCache = copyQuoteMap(out)
		// Mark slightly stale so a background live refresh immediately populates real quotes
		s.quoteCacheAt = time.Now().Add(-demoQuoteCacheTTL)
	} else {
		out = copyQuoteMap(s.quoteCache)
	}
	s.mu.Unlock()

	s.triggerBackgroundRefresh(context.Background())
	return out
}

// BuildDemoMarginSnapshots dynamically derives per-account equity, maintenance requirement,
// buying power, and cushion from the live/demo PortfolioSummary so cross-module totals reconcile to the exact cent.
func BuildDemoMarginSnapshots(pf domain.PortfolioSummary) []domain.MarginSnapshot {
	now := time.Now().UTC().Format(time.RFC3339)
	mvByAcct := map[string]float64{}
	for _, p := range pf.Positions {
		for _, l := range p.Lots {
			if l.MarketValue != nil {
				mvByAcct[l.AccountID] += *l.MarketValue
			}
		}
	}

	makeSnap := func(acctID, acctLabel, broker string, cash, marginBal, accruedInt float64) domain.MarginSnapshot {
		mv := math.Round(mvByAcct[acctID]*100) / 100
		equity := math.Round((mv+cash)*100) / 100
		maintReq := math.Round(mv*0.25*100) / 100
		excess := math.Max(0, equity-maintReq)
		bp := math.Round(math.Max(cash, excess*0.65)*100) / 100
		sma := math.Round(bp*0.5*100) / 100
		cushion := 0.0
		marginUsage := 0.0
		if equity > 0 {
			cushion = math.Round(((equity-maintReq)/equity)*10000) / 100
			marginUsage = math.Round((marginBal/equity)*10000) / 100
		}
		return domain.MarginSnapshot{
			AccountID:       acctID,
			AccountLabel:    acctLabel,
			Broker:          broker,
			AccountType:     "MARGIN",
			IsDayTrader:     false,
			Equity:          equity,
			CashBalance:     cash,
			BuyingPower:     bp,
			StockBP:         bp,
			DayTradingBP:    0,
			MarginBalance:   marginBal,
			MaintenanceReq:  maintReq,
			MaintenanceCall: 0,
			RegTCall:        0,
			IsInCall:        false,
			SMA:             sma,
			AccruedInterest: accruedInt,
			MarginUsagePct:  marginUsage,
			CushionPct:      cushion,
			UpdatedAt:       now,
		}
	}

	return []domain.MarginSnapshot{
		makeSnap("demo:schwab:4402", "Schwab · …4402", "schwab", 9420.50, 0, 0),
		makeSnap("demo:ibkr:8801", "IBKR · U***8801", "ibkr", 6000.00, 0, 14.25),
	}
}

// MarginSnapshots builds dynamically reconciled demo margin snapshots for current demo quotes.
func (s *Service) MarginSnapshots(ctx context.Context) []domain.MarginSnapshot {
	return BuildDemoMarginSnapshots(s.PortfolioSummary(ctx))
}

// PortfolioSummary builds Visitor Demo portfolio using the EXACT same domain serializer as Live.
func (s *Service) PortfolioSummary(ctx context.Context) domain.PortfolioSummary {
	qMap := s.GetQuotes(ctx)
	nowET := s.clock.NowET()
	dayKey := nowET.Format("2006-01-02")

	s.mu.Lock()
	qAt := s.quoteCacheAt
	if s.pfCacheValid && s.pfCacheDay == dayKey && s.pfCacheQuote.Equal(qAt) && !qAt.IsZero() {
		cached := cloneDemoPortfolioSummary(s.pfCache)
		s.mu.Unlock()
		return cached
	}
	s.mu.Unlock()

	fMap := BaseFundamentals(nowET)
	pf := domain.BuildPortfolioSummary(BasePositions(), qMap, fMap, BaseCash())
	snaps := BuildDemoMarginSnapshots(pf)
	snapByID := map[string]domain.MarginSnapshot{}
	for _, m := range snaps {
		snapByID[m.AccountID] = m
	}
	details := BaseAccountDetails()
	for i := range details {
		if m, ok := snapByID[details[i].AccountID]; ok {
			details[i].LiquidationValue = m.Equity
			details[i].BuyingPower = m.BuyingPower
		}
	}
	pf.AccountDetails = details
	// Populate HifoNextCost from BaseTransactions
	rep := domain.ComputeTaxLots(BaseTransactions(time.Now().UTC()), "hifo")
	nextCostBySym := map[string]float64{}
	for _, lot := range rep.OpenLots {
		if _, ok := nextCostBySym[lot.Symbol]; !ok {
			nextCostBySym[lot.Symbol] = lot.UnitCost
		}
	}
	for i := range pf.Positions {
		if c, ok := nextCostBySym[pf.Positions[i].Symbol]; ok {
			v := c
			pf.Positions[i].HifoNextCost = &v
		}
	}
	if !qAt.IsZero() {
		s.mu.Lock()
		if s.quoteCacheAt.Equal(qAt) {
			s.pfCache = cloneDemoPortfolioSummary(pf)
			s.pfCacheQuote = qAt
			s.pfCacheDay = dayKey
			s.pfCacheValid = true
		}
		s.mu.Unlock()
	}
	return pf
}

func cloneDemoPortfolioSummary(pf domain.PortfolioSummary) domain.PortfolioSummary {
	out := pf
	if pf.Positions != nil {
		out.Positions = make([]domain.AggregatedPosition, len(pf.Positions))
		copy(out.Positions, pf.Positions)
	}
	if pf.Accounts != nil {
		out.Accounts = make([]string, len(pf.Accounts))
		copy(out.Accounts, pf.Accounts)
	}
	if pf.AccountDetails != nil {
		out.AccountDetails = make([]domain.AccountSummary, len(pf.AccountDetails))
		copy(out.AccountDetails, pf.AccountDetails)
	}
	return out
}

// EquityCurve generates a realistic historical curve anchored at today's demo TotalAssets
// with optional SPY/QQQ benchmark alignment.
func (s *Service) EquityCurve(ctx context.Context, rangeKey, benchmarkSym string) ([]domain.EquitySnapshot, *domain.EquityMetrics) {
	pf := s.PortfolioSummary(ctx)
	rows := BuildSyntheticCurve(rangeKey, pf.MarketValue, pf.CostBasis, pf.Cash, s.clock.NowET())
	var benchBars []domain.BenchmarkBar
	if benchmarkSym == "SPY" || benchmarkSym == "QQQ" {
		if rangeKey == "1d" || rangeKey == "1w" {
			benchBars = quotes.GenerateMockIntradayBenchmarkBars(benchmarkSym, rangeKey, rows)
		} else {
			benchDays := 260
			if rangeKey == "all" {
				benchDays = 400
			}
			benchBars = quotes.GenerateMockBenchmarkBars(benchmarkSym, benchDays)
		}
	}
	metrics := domain.ComputeEquityMetricsWithBenchmark(rangeKey, rows, benchmarkSym, benchBars)
	return rows, metrics
}

func BuildSyntheticCurve(rangeKey string, curMV, curCost, curCash float64, nowET time.Time) []domain.EquitySnapshot {
	if curMV <= 0 {
		curMV = 120000
	}
	if curCost <= 0 {
		curCost = curMV * 0.82
	}

	now := time.Now().UTC()
	var count int
	var step time.Duration
	gran := "daily"

	switch rangeKey {
	case "1d":
		gran = "intraday"
		count = 145
		step = 10 * time.Minute
	case "1w":
		gran = "intraday"
		count = 169
		step = time.Hour
	case "1m":
		count = 30
		step = 24 * time.Hour
	case "3m":
		count = 65
		step = 24 * time.Hour
	case "6m":
		count = 130
		step = 24 * time.Hour
	case "ytd":
		jan1 := time.Date(now.Year(), time.January, 1, 0, 0, 0, 0, time.UTC)
		days := int(now.Sub(jan1).Hours()/24) + 1
		if days < 15 {
			days = 30
		}
		count = days
		step = 24 * time.Hour
	case "1y":
		count = 252
		step = 24 * time.Hour
	case "all":
		count = 365
		step = 24 * time.Hour
	default:
		count = 90
		step = 24 * time.Hour
	}

	factors := make([]float64, count)
	v := 1.0
	for i := 0; i < count; i++ {
		t := float64(i)
		wave := math.Sin(t*0.18)*0.008 + math.Cos(t*0.07)*0.006 + 0.0011
		if rangeKey == "1d" {
			wave = math.Sin(t*0.11)*0.0008 + math.Cos(t*0.23)*0.0004 + 0.00005
		} else if rangeKey == "1w" {
			wave = math.Sin(t*0.09)*0.0012 + math.Cos(t*0.26)*0.0007 + 0.00012
		}
		v *= (1.0 + wave)
		factors[i] = v
	}
	norm := curMV / factors[count-1]

	rows := make([]domain.EquitySnapshot, 0, count)
	anchor := now.Truncate(24 * time.Hour)
	if gran == "intraday" {
		anchor = now.Truncate(step)
	}
	start := anchor.Add(-time.Duration(count-1) * step)
	prevMV := factors[0] * norm

	for i := 0; i < count; i++ {
		ptTime := start.Add(time.Duration(i) * step)
		mv := math.Round(factors[i]*norm*100) / 100
		if i == count-1 {
			mv = curMV
		}
		dc := math.Round((mv-prevMV)*100) / 100
		tot := math.Round((mv+curCash)*100) / 100
		day := ptTime.Format("2006-01-02")
		key := day
		if gran == "intraday" {
			key = strconv.FormatInt(ptTime.Unix(), 10)
		}
		rows = append(rows, domain.EquitySnapshot{
			Granularity:   gran,
			BucketKey:     key,
			Day:           day,
			Timestamp:     ptTime.Unix(),
			MarketValue:   mv,
			CostBasis:     curCost,
			UnrealizedPL:  math.Round((mv-curCost)*100) / 100,
			DayChange:     dc,
			Cash:          curCash,
			Total:         tot,
			PricedCount:   9,
			TotalCount:    9,
			CoverageRatio: 1.0,
		})
		prevMV = mv
	}
	return rows
}

func (s *Service) XRay(ctx context.Context, accountFilter string) domain.XRayReport {
	pf := s.PortfolioSummary(ctx)
	return domain.ComputeXRay(pf, BaseFundamentals(s.clock.NowET()), accountFilter)
}

func (s *Service) SymbolAllowedInDemo(symbol string) bool {
	return DemoUniverse[strings.ToUpper(strings.TrimSpace(symbol))]
}

func copyQuoteMap(in map[string]domain.Quote) map[string]domain.Quote {
	out := make(map[string]domain.Quote, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}
