package schwab

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"

	"folio/internal/domain"
	"github.com/shopspring/decimal"
)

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

	for i := 0; i < len(clean); i += 50 {
		end := i + 50
		if end > len(clean) {
			end = len(clean)
		}
		chunk := clean[i:end]
		q := url.Values{
			"symbols":    {strings.Join(chunk, ",")},
			"fields":     {"quote,fundamental,extended,reference,regular"},
			"indicative": {"false"},
		}
		b, _, err := c.doJSON(ctx, http.MethodGet, "/marketdata/v1/quotes", q, nil, true)
		if err != nil {
			return out, err
		}
		var raw map[string]map[string]any
		if err := json.Unmarshal(b, &raw); err != nil {
			return out, err
		}
		nowISO := time.Now().UTC().Format(time.RFC3339)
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

			out[sym] = domain.Quote{
				Symbol:     sym,
				LastPrice:  lastPtr,
				PrevClose:  prevPtr,
				PrePrice:   extPtr,
				PostPrice:  extPtr,
				Source:     "schwab",
				AsOf:       nowISO,
				Name:       strField(refSec, "description"),
				Metrics:    metrics,
			}
		}
	}
	return out, nil
}

// GetPriceHistory pulls OHLCV bars from Schwab /marketdata/v1/pricehistory
// (mapped cleanly to Folio's ktype: 2=day, 3=week, 6=5m, 8=60m).
func (c *Client) GetPriceHistory(ctx context.Context, symbol string, ktype, num int, extended bool) ([]domain.KlineBar, error) {
	q := url.Values{
		"symbol":                {strings.ToUpper(strings.TrimSpace(symbol))},
		"needExtendedHoursData": {"false"},
	}
	if extended {
		q.Set("needExtendedHoursData", "true")
	}
	switch ktype {
	case 3: // week
		q.Set("periodType", "year")
		q.Set("period", "5")
		q.Set("frequencyType", "weekly")
		q.Set("frequency", "1")
	case 8: // 60m
		q.Set("periodType", "day")
		q.Set("period", "10")
		q.Set("frequencyType", "minute")
		q.Set("frequency", "60")
	case 6: // 5m
		q.Set("periodType", "day")
		q.Set("period", "5")
		q.Set("frequencyType", "minute")
		q.Set("frequency", "5")
	default: // day
		q.Set("periodType", "year")
		q.Set("period", "2")
		q.Set("frequencyType", "daily")
		q.Set("frequency", "1")
	}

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
		if ts > 1e12 {
			ts /= 1000
		}
		if ts <= 0 || cd.Close <= 0 {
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
	if num > 0 && len(bars) > num {
		bars = bars[len(bars)-num:]
	}
	return bars, nil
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
