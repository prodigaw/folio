package schwab

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/domain"
	"github.com/shopspring/decimal"
	"golang.org/x/sync/errgroup"
)

var (
	schwabClockOnce sync.Once
	schwabClock     *domain.MarketClock
)

func getSchwabMarketClock() *domain.MarketClock {
	schwabClockOnce.Do(func() {
		schwabClock = domain.NewMarketClock()
	})
	return schwabClock
}

func (c *Client) nowUTC() time.Time {
	if c != nil && c.nowFunc != nil {
		return c.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func parseSchwabEpochTime(raw any) (time.Time, bool) {
	d, ok := domain.ParseDecimal(raw)
	if !ok || d.LessThanOrEqual(domain.Zero) {
		return time.Time{}, false
	}
	n := d.IntPart()
	if n <= 0 {
		return time.Time{}, false
	}
	if n > 1e10 {
		return time.UnixMilli(n).UTC(), true
	}
	return time.Unix(n, 0).UTC(), true
}

// classifyExtendedSession determines whether Schwab's single extended-hours quote belongs
// to pre-market or post-market using extended.tradeTime/quoteTime first (discarding prints
// older than the latest regular session trade so yesterday's after-hours trade on illiquid
// stocks/ETFs never overrides today's 16:00 close), falling back to the current US market clock session.
func classifyExtendedSession(clock *domain.MarketClock, extSec, regSec, qSec map[string]any, now time.Time) string {
	var regTS time.Time
	hasRegTS := false
	for _, src := range []struct {
		m    map[string]any
		keys []string
	}{
		{regSec, []string{"regularMarketTradeTime"}},
		{qSec, []string{"tradeTime"}},
	} {
		if src.m == nil {
			continue
		}
		for _, k := range src.keys {
			if ts, ok := parseSchwabEpochTime(src.m[k]); ok {
				regTS = ts
				hasRegTS = true
				break
			}
		}
		if hasRegTS {
			break
		}
	}
	if extSec != nil {
		for _, k := range []string{"tradeTime", "quoteTime"} {
			if ts, ok := parseSchwabEpochTime(extSec[k]); ok {
				if hasRegTS && ts.Before(regTS) {
					// Stale extended-hours print from an earlier session; discard it.
					return ""
				}
				switch clock.MarketSession(ts) {
				case "pre":
					return "pre"
				case "post":
					return "post"
				}
			}
		}
	}
	switch clock.MarketSession(now) {
	case "pre":
		return "pre"
	case "post":
		return "post"
	default:
		return ""
	}
}

// GetMarketQuotes fetches real-time NBBO quotes, extended-hours quotes, 52W ranges,
// and shortability / HTB rates from Schwab Market Data API v1.
func (c *Client) GetMarketQuotes(ctx context.Context, symbols []string) (map[string]domain.Quote, error) {
	out := map[string]domain.Quote{}
	if len(symbols) == 0 {
		return out, nil
	}
	clean := make([]string, 0, len(symbols))
	seen := map[string]bool{}
	for _, s := range symbols {
		u := strings.ToUpper(strings.TrimSpace(s))
		if u != "" && !seen[u] {
			seen[u] = true
			clean = append(clean, u)
		}
	}

	var chunks [][]string
	for i := 0; i < len(clean); i += 50 {
		end := i + 50
		if end > len(clean) {
			end = len(clean)
		}
		chunks = append(chunks, clean[i:end])
	}
	if len(chunks) == 0 {
		return out, nil
	}

	type chunkRes struct {
		quotes map[string]domain.Quote
		err    error
	}
	results := make([]chunkRes, len(chunks))
	g := new(errgroup.Group)
	g.SetLimit(3)
	for idx, chunk := range chunks {
		idx, chunk := idx, chunk
		g.Go(func() error {
			q := url.Values{
				"symbols":    {strings.Join(chunk, ",")},
				"fields":     {"quote,fundamental,extended,reference,regular"},
				"indicative": {"false"},
			}
			b, _, err := c.doJSON(ctx, http.MethodGet, "/marketdata/v1/quotes", q, nil, true)
			if err != nil {
				results[idx].err = err
				return nil
			}
			var raw map[string]map[string]any
			if err := json.Unmarshal(b, &raw); err != nil {
				results[idx].err = err
				return nil
			}
			nowTime := c.nowUTC()
			nowISO := nowTime.Format(time.RFC3339)
			clock := getSchwabMarketClock()
			local := make(map[string]domain.Quote, len(raw))
			for symKey, item := range raw {
				sym := strings.ToUpper(symKey)
				qSec, _ := item["quote"].(map[string]any)
				extSec, _ := item["extended"].(map[string]any)
				regSec, _ := item["regular"].(map[string]any)
				refSec, _ := item["reference"].(map[string]any)
				fundSec, _ := item["fundamental"].(map[string]any)

				lastD := firstPresent(qSec, "lastPrice", "mark")
				if lastD.IsZero() {
					lastD = firstPresent(regSec, "regularMarketLastPrice")
				}
				prevD := firstPresent(qSec, "closePrice", "prevClose")
				netChgD := firstPresent(qSec, "netChange")
				if netChgD.IsZero() {
					netChgD = firstPresent(regSec, "regularMarketNetChange")
				}
				// On weekends/after EOD rollover, Schwab sets quote.closePrice == lastPrice on indices ($SPX/$NDX/$VIX)
				// while netChange still carries the last session's net move; recover true prevClose from lastPrice - netChange.
				if lastD.GreaterThan(domain.Zero) && (prevD.IsZero() || (lastD.Equal(prevD) && !netChgD.IsZero())) {
					if derived := lastD.Sub(netChgD); derived.GreaterThan(domain.Zero) {
						prevD = derived
					}
				}
				extLastD := firstPresent(extSec, "lastPrice", "mark")

				var lastPtr, prevPtr, extPtr *decimal.Decimal
				if lastD.GreaterThan(domain.Zero) {
					v := domain.Q6(lastD)
					lastPtr = &v
				}
				if prevD.GreaterThan(domain.Zero) {
					v := domain.Q6(prevD)
					prevPtr = &v
				}
				if extLastD.GreaterThan(domain.Zero) {
					v := domain.Q6(extLastD)
					extPtr = &v
				}

				metrics := map[string]any{}
				setOpt := func(k string, d decimal.Decimal) {
					if !d.IsZero() {
						metrics[k] = domain.Float64(d, 4)
					}
				}
				setOpt("open", firstPresent(qSec, "openPrice"))
				setOpt("high", firstPresent(qSec, "highPrice"))
				setOpt("low", firstPresent(qSec, "lowPrice"))
				setOpt("vol", firstPresent(qSec, "totalVolume"))
				setOpt("bid", firstPresent(qSec, "bidPrice"))
				setOpt("ask", firstPresent(qSec, "askPrice"))
				setOpt("bidv", firstPresent(qSec, "bidSize"))
				setOpt("askv", firstPresent(qSec, "askSize"))
				setOpt("w52h", firstPresent(qSec, "52WeekHigh"))
				setOpt("w52l", firstPresent(qSec, "52WeekLow"))
				setOpt("pe", firstPresent(fundSec, "peRatio"))
				setOpt("eps", firstPresent(fundSec, "eps"))
				setOpt("div", firstPresent(fundSec, "divAmount"))
				setOpt("divy", firstPresent(fundSec, "divYield"))
				if refSec != nil {
					if v, ok := refSec["isShortable"].(bool); ok {
						metrics["is_shortable"] = v
					}
					if v, ok := refSec["isHardToBorrow"].(bool); ok {
						metrics["is_htb"] = v
					}
					setOpt("htb_rate", firstPresent(refSec, "htbRate"))
				}

				var prePtr, postPtr *decimal.Decimal
				if extPtr != nil {
					switch classifyExtendedSession(clock, extSec, regSec, qSec, nowTime) {
					case "pre":
						prePtr = extPtr
					case "post":
						postPtr = extPtr
					}
				}

				local[sym] = domain.Quote{
					Symbol:    sym,
					LastPrice: lastPtr,
					PrevClose: prevPtr,
					PrePrice:  prePtr,
					PostPrice: postPtr,
					Source:    "schwab",
					AsOf:      nowISO,
					Name:      strField(refSec, "description"),
					Metrics:   metrics,
				}
			}
			results[idx].quotes = local
			return nil
		})
	}
	_ = g.Wait()

	var firstErr error
	for _, r := range results {
		if r.err != nil && firstErr == nil {
			firstErr = r.err
		}
		for k, v := range r.quotes {
			out[k] = v
		}
	}
	return out, firstErr
}

// GetPriceHistory pulls OHLCV bars from Schwab /marketdata/v1/pricehistory
// (mapped cleanly to Folio's ktype: 1=1m, 2=day, 3=week, 4=month, 5=year, 6=5m, 7=15m, 8=60m, 10=30m, 11=quarter).
// When num <= 0, all available history (from IPO / earliest Schwab candle) is returned.
// Optional endDate (YYYY-MM-DD) caps the returned window to that date.
func (c *Client) GetPriceHistory(ctx context.Context, symbol string, ktype, num int, extended bool, endDate ...string) ([]domain.KlineBar, error) {
	return c.getPriceHistoryRange(ctx, symbol, ktype, num, extended, time.Time{}, endDate...)
}

// GetPriceHistorySince pulls OHLCV bars starting from since (UTC) for incremental daily history refresh.
func (c *Client) GetPriceHistorySince(ctx context.Context, symbol string, ktype int, since time.Time, extended bool, endDate ...string) ([]domain.KlineBar, error) {
	return c.getPriceHistoryRange(ctx, symbol, ktype, 0, extended, since, endDate...)
}

func (c *Client) getPriceHistoryRange(ctx context.Context, symbol string, ktype, num int, extended bool, since time.Time, endDate ...string) ([]domain.KlineBar, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	var endCutoff int64
	var endDay time.Time
	endStr := ""
	if len(endDate) > 0 {
		endStr = strings.TrimSpace(endDate[0])
	}
	if endStr != "" {
		if parsed, err := time.Parse("2006-01-02", endStr); err == nil {
			endDay = parsed.UTC().Add(24*time.Hour - time.Second)
			endCutoff = endDay.Unix()
		}
	}

	buildBase := func() url.Values {
		q := url.Values{
			"symbol":                {sym},
			"needExtendedHoursData": {"false"},
		}
		if extended && (ktype == 1 || ktype == 6 || ktype == 7 || ktype == 8 || ktype == 10) {
			q.Set("needExtendedHoursData", "true")
		}
		return q
	}

	fetchCandles := func(q url.Values, barKType int) ([]domain.KlineBar, error) {
		b, _, err := c.doJSON(ctx, http.MethodGet, "/marketdata/v1/pricehistory", q, nil, true)
		if err != nil {
			return nil, err
		}
		var payload struct {
			Empty   bool `json:"empty"`
			Candles []struct {
				Open     float64 `json:"open"`
				High     float64 `json:"high"`
				Low      float64 `json:"low"`
				Close    float64 `json:"close"`
				Volume   float64 `json:"volume"`
				Datetime int64   `json:"datetime"`
			} `json:"candles"`
		}
		if err := json.Unmarshal(b, &payload); err != nil {
			return nil, err
		}
		bars := make([]domain.KlineBar, 0, len(payload.Candles))
		for _, cd := range payload.Candles {
			ts := cd.Datetime
			// Schwab datetime is epoch milliseconds; pre-2001 dates are < 1e12 ms (e.g. 1999 = 9.17e11 ms),
			// whereas epoch seconds won't exceed 1e10 until year 2286.
			if ts > 1e10 {
				ts /= 1000
			}
			if ts <= 0 || cd.Close <= 0 {
				continue
			}
			if endCutoff > 0 && ts > endCutoff {
				continue
			}
			bars = append(bars, domain.KlineBar{
				Time:   ts,
				Open:   cd.Open,
				High:   cd.High,
				Low:    cd.Low,
				Close:  cd.Close,
				Volume: cd.Volume,
			})
		}
		return normalizeSchwabBarsForKType(bars, barKType), nil
	}

	// Earliest positive epoch ms (1970-01-02 UTC) to request complete historical depth since IPO.
	const fullHistoryStartMs = "86400000"
	nowUTC := time.Now().UTC()
	endMs := strconv.FormatInt(nowUTC.Add(24*time.Hour).UnixMilli(), 10)
	if !endDay.IsZero() {
		endMs = strconv.FormatInt(endDay.UnixMilli(), 10)
	}

	fetchIntraday := func(freq string, lookbackDays int, fallbackPeriod string) ([]domain.KlineBar, error) {
		endAnchor := nowUTC.Add(15 * time.Minute)
		if !endDay.IsZero() {
			endAnchor = endDay
		}
		q := buildBase()
		q.Set("periodType", "day")
		q.Set("frequencyType", "minute")
		q.Set("frequency", freq)
		q.Set("startDate", strconv.FormatInt(endAnchor.AddDate(0, 0, -lookbackDays).UnixMilli(), 10))
		q.Set("endDate", strconv.FormatInt(endAnchor.UnixMilli(), 10))
		bars, err := fetchCandles(q, 1)
		if err != nil || len(bars) == 0 {
			q2 := buildBase()
			q2.Set("periodType", "day")
			q2.Set("period", fallbackPeriod)
			q2.Set("frequencyType", "minute")
			q2.Set("frequency", freq)
			if !endDay.IsZero() {
				q2.Set("endDate", endMs)
			}
			if bars2, err2 := fetchCandles(q2, 1); err2 == nil && len(bars2) > 0 {
				return bars2, nil
			} else if err == nil {
				err = err2
			}
		}
		return bars, err
	}

	var bars []domain.KlineBar
	var err error

	switch ktype {
	case 1: // 1m intraday (used for 1m K-line and Time-sharing / 分时图)
		bars, err = fetchIntraday("1", 5, "5")
		if err != nil {
			return nil, err
		}

	case 6: // 5m intraday
		bars, err = fetchIntraday("5", 10, "10")
		if err != nil {
			return nil, err
		}

	case 7: // 15m intraday
		bars, err = fetchIntraday("15", 10, "10")
		if err != nil {
			return nil, err
		}

	case 10: // 30m intraday
		bars, err = fetchIntraday("30", 10, "10")
		if err != nil {
			return nil, err
		}

	case 8: // 60m: Schwab minute API supports {1,5,10,15,30}; fetch 30m bars and aggregate into 60m
		bars, err = fetchIntraday("30", 14, "10")
		if err != nil {
			return nil, err
		}
		bars = aggregateBarsToHourly(bars)

	default: // 2=day, 3=week, 4=month, 11=quarter (from monthly), 5=year (from monthly)
		freqType := "daily"
		fetchKType := 2
		switch ktype {
		case 3:
			freqType = "weekly"
			fetchKType = 3
		case 4, 5, 11:
			freqType = "monthly"
			fetchKType = 4
		}

		startMs := fullHistoryStartMs
		if !since.IsZero() {
			startMs = strconv.FormatInt(since.UTC().UnixMilli(), 10)
		}

		// Attempt 1: explicit startDate + endDate without period (returns full IPO-to-date history or incremental tail)
		qFull := buildBase()
		qFull.Set("periodType", "year")
		qFull.Set("frequencyType", freqType)
		qFull.Set("frequency", "1")
		qFull.Set("startDate", startMs)
		qFull.Set("endDate", endMs)
		bars, err = fetchCandles(qFull, fetchKType)

		// Attempt 2: fallback to max 20-year period if Schwab rejects or returns empty for startDate range
		if (err != nil || len(bars) == 0) && since.IsZero() {
			q20 := buildBase()
			q20.Set("periodType", "year")
			q20.Set("period", "20")
			q20.Set("frequencyType", freqType)
			q20.Set("frequency", "1")
			if !endDay.IsZero() {
				q20.Set("endDate", endMs)
			}
			bars20, err20 := fetchCandles(q20, fetchKType)
			if err20 == nil && len(bars20) > 0 {
				bars, err = bars20, nil
			} else if err != nil {
				return nil, err
			} else if err20 != nil {
				return nil, err20
			}
		}
		if err != nil {
			return nil, err
		}

		if ktype == 11 {
			bars = aggregateBarsByQuarter(bars)
		} else if ktype == 5 {
			bars = aggregateBarsByYear(bars)
		}
	}

	if num > 0 && len(bars) > num {
		bars = bars[len(bars)-num:]
	}
	return bars, nil
}

// normalizeSchwabBars ensures timestamps are strictly ascending with exact-timestamp duplicates collapsed.
func normalizeSchwabBars(bars []domain.KlineBar) []domain.KlineBar {
	return normalizeSchwabBarsForKType(bars, 1)
}

// normalizeSchwabBarsForKType ensures timestamps are strictly ascending and collapses duplicate
// bars within the same calendar period (e.g. Schwab's 05:00 UTC preliminary EST bar vs 06:00 UTC settled CST bar).
func normalizeSchwabBarsForKType(bars []domain.KlineBar, ktype int) []domain.KlineBar {
	return domain.NormalizeKlineBars(bars, ktype)
}

// aggregateBarsToHourly combines sorted 30m bars into 60m OHLCV buckets.
func aggregateBarsToHourly(bars []domain.KlineBar) []domain.KlineBar {
	if len(bars) == 0 {
		return bars
	}
	out := make([]domain.KlineBar, 0, len(bars)/2+1)
	var cur domain.KlineBar
	var curBucket int64 = -1
	for _, b := range bars {
		bucket := (b.Time / 3600) * 3600
		if curBucket != bucket {
			if curBucket >= 0 {
				out = append(out, cur)
			}
			cur = b
			curBucket = bucket
			continue
		}
		if b.High > cur.High {
			cur.High = b.High
		}
		if b.Low < cur.Low {
			cur.Low = b.Low
		}
		cur.Close = b.Close
		cur.Volume += b.Volume
	}
	if curBucket >= 0 {
		out = append(out, cur)
	}
	return out
}

// aggregateBarsByQuarter combines sorted monthly bars into quarterly OHLCV candles (Q1-Q4).
func aggregateBarsByQuarter(bars []domain.KlineBar) []domain.KlineBar {
	if len(bars) == 0 {
		return bars
	}
	out := make([]domain.KlineBar, 0, len(bars)/3+1)
	var cur domain.KlineBar
	curKey := -1
	for _, b := range bars {
		t := time.Unix(b.Time, 0).UTC()
		key := t.Year()*4 + int(t.Month()-1)/3
		if curKey != key {
			if curKey >= 0 {
				out = append(out, cur)
			}
			cur = b
			curKey = key
			continue
		}
		if b.High > cur.High {
			cur.High = b.High
		}
		if b.Low < cur.Low {
			cur.Low = b.Low
		}
		cur.Close = b.Close
		cur.Volume += b.Volume
	}
	if curKey >= 0 {
		out = append(out, cur)
	}
	return out
}

// aggregateBarsByYear combines sorted monthly bars into yearly OHLCV candles.
func aggregateBarsByYear(bars []domain.KlineBar) []domain.KlineBar {
	if len(bars) == 0 {
		return bars
	}
	out := make([]domain.KlineBar, 0, len(bars)/12+1)
	var cur domain.KlineBar
	curYear := -1
	for _, b := range bars {
		yr := time.Unix(b.Time, 0).UTC().Year()
		if curYear != yr {
			if curYear >= 0 {
				out = append(out, cur)
			}
			cur = b
			curYear = yr
			continue
		}
		if b.High > cur.High {
			cur.High = b.High
		}
		if b.Low < cur.Low {
			cur.Low = b.Low
		}
		cur.Close = b.Close
		cur.Volume += b.Volume
	}
	if curYear >= 0 {
		out = append(out, cur)
	}
	return out
}

// GetInstrumentFundamentals fetches Beta, Margins, Current Ratio, ROE, EPS & Dividend growth from Schwab /marketdata/v1/instruments.
func (c *Client) GetInstrumentFundamentals(ctx context.Context, symbol string) (map[string]any, error) {
	q := url.Values{
		"symbol":     {strings.ToUpper(strings.TrimSpace(symbol))},
		"projection": {"fundamental"},
	}
	b, _, err := c.doJSON(ctx, http.MethodGet, "/marketdata/v1/instruments", q, nil, true)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Instruments []struct {
			Symbol      string         `json:"symbol"`
			Fundamental map[string]any `json:"fundamental"`
		} `json:"instruments"`
	}
	if err := json.Unmarshal(b, &payload); err != nil {
		return nil, err
	}
	if len(payload.Instruments) == 0 || payload.Instruments[0].Fundamental == nil {
		return map[string]any{}, nil
	}
	return payload.Instruments[0].Fundamental, nil
}

// SearchInstrumentsByDesc queries Schwab /marketdata/v1/instruments with projection=desc-search
// to resolve company names (e.g. from DIVIDEND_OR_INTEREST descriptions) into US equity/ETF tickers.
func (c *Client) SearchInstrumentsByDesc(ctx context.Context, query string) ([]domain.SearchResult, error) {
	trimmed := strings.TrimSpace(query)
	if trimmed == "" {
		return nil, nil
	}
	q := url.Values{
		"symbol":     {trimmed},
		"projection": {"desc-search"},
	}
	b, _, err := c.doJSON(ctx, http.MethodGet, "/marketdata/v1/instruments", q, nil, true)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Instruments []struct {
			Symbol      string `json:"symbol"`
			Description string `json:"description"`
			AssetType   string `json:"assetType"`
			Exchange    string `json:"exchange"`
		} `json:"instruments"`
	}
	if err := json.Unmarshal(b, &payload); err != nil {
		return nil, err
	}
	out := make([]domain.SearchResult, 0, len(payload.Instruments))
	for _, inst := range payload.Instruments {
		at := strings.ToUpper(strings.TrimSpace(inst.AssetType))
		if at == "OPTION" || at == "CURRENCY" || at == "CASH_EQUIVALENT" {
			continue
		}
		sym, vErr := domain.ValidateSymbol(inst.Symbol)
		if vErr != nil {
			continue
		}
		normAT := "EQUITY"
		if at == "ETF" || at == "COLLECTIVE_INVESTMENT" || domain.IsETFDescription(inst.Description) {
			normAT = "ETF"
		}
		out = append(out, domain.SearchResult{
			Symbol:    sym,
			Name:      strings.TrimSpace(inst.Description),
			AssetType: normAT,
			Exchange:  strings.TrimSpace(inst.Exchange),
			Source:    "schwab",
		})
	}
	return out, nil
}

// GetMarketMovers fetches S&P 500 market breadth movers from Schwab /marketdata/v1/movers/{index}.
func (c *Client) GetMarketMovers(ctx context.Context, index, direction string) ([]map[string]any, error) {
	if index == "" {
		index = "$SPX"
	}
	sortKey := "PERCENT_CHANGE_UP"
	if strings.EqualFold(direction, "down") {
		sortKey = "PERCENT_CHANGE_DOWN"
	}
	q := url.Values{"sort": {sortKey}, "frequency": {"0"}}
	b, _, err := c.doJSON(ctx, http.MethodGet, "/marketdata/v1/movers/"+url.PathEscape(index), q, nil, true)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Screeners []map[string]any `json:"screeners"`
	}
	if err := json.Unmarshal(b, &payload); err != nil {
		return nil, err
	}
	return payload.Screeners, nil
}

func firstPresent(m map[string]any, keys ...string) decimal.Decimal {
	if m == nil {
		return domain.Zero
	}
	for _, k := range keys {
		raw, exists := m[k]
		if !exists || raw == nil {
			continue
		}
		if d, ok := domain.ParseDecimal(raw); ok {
			return d
		}
	}
	return domain.Zero
}
