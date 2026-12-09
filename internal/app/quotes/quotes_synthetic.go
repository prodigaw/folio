package quotes

import (
	"crypto/sha256"
	"encoding/binary"
	"math"
	"strings"
	"time"

	"folio/internal/domain"
	"github.com/shopspring/decimal"
)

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
	if num <= 0 {
		return []domain.KlineBar{}
	}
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
