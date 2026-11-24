package moomoo

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// SearchQuoteItem represents a single US equity/ETF hit from moomoo /api/v1.0/quote/search-quote.
type SearchQuoteItem struct {
	Symbol    string
	Code      string
	Name      string
	CNName    string
	AssetType string
	Market    string
}

// SearchQuote queries moomoo's bilingual (Chinese/English/Ticker) fuzzy search endpoint
// and filters strictly to US Equities & ETFs (excluding options, warrants, futures, and non-US markets).
func (c *RestClient) SearchQuote(ctx context.Context, keyword string, pageSize int) ([]SearchQuoteItem, error) {
	kw := strings.TrimSpace(keyword)
	if kw == "" {
		return nil, nil
	}
	if pageSize <= 0 || pageSize > 50 {
		pageSize = 25
	}
	p, err := c.RequestJSON(ctx, http.MethodGet, "/api/v1.0/quote/search-quote", url.Values{
		"keyword":   {kw},
		"page_size": {strconv.Itoa(pageSize)},
	}, nil)
	if err != nil {
		return nil, err
	}
	dm := dataMap(p)
	var rawList []any
	for _, key := range []string{"items", "list", "security_list", "stock_list"} {
		if arr, ok := dm[key].([]any); ok && len(arr) > 0 {
			rawList = arr
			break
		}
	}
	out := make([]SearchQuoteItem, 0, len(rawList))
	seen := map[string]bool{}
	for _, raw := range rawList {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		code := strings.ToUpper(safeStr(m["code"]))
		market := strings.ToUpper(safeStr(m["market"]))
		if market == "" && strings.HasPrefix(code, "US.") {
			market = "US"
		}
		if market != "US" && !strings.HasPrefix(code, "US.") {
			continue
		}
		secType := strings.ToUpper(safeStr(m["sec_type"]))
		if secType == "" {
			secType = strings.ToUpper(safeStr(m["stock_type"]))
		}
		assetType := "EQUITY"
		switch secType {
		case "", "STOCK", "EQUITY", "DR", "ADR":
			assetType = "EQUITY"
		case "ETF", "TRUST":
			assetType = "ETF"
		default:
			// Filter out OPTION, WARRANT, FUTURE, IDX, PLATE, BOND, etc.
			continue
		}
		sym := strings.TrimPrefix(code, "US.")
		sym = strings.ReplaceAll(sym, "_", ".")
		if sym == "" || seen[sym] {
			continue
		}
		seen[sym] = true
		cn := safeStr(m["sc_name"])
		if cn == "" {
			cn = safeStr(m["tc_name"])
		}
		en := safeStr(m["name"])
		out = append(out, SearchQuoteItem{
			Symbol:    sym,
			Code:      code,
			Name:      en,
			CNName:    cn,
			AssetType: assetType,
			Market:    "US",
		})
	}
	return out, nil
}

// Pure Equity / ETF Research Endpoints (Zero Options Endpoints).

func (c *RestClient) OrderBook(ctx context.Context, code string, num int) (map[string]any, error) {
	if num <= 0 {
		num = 10
	}
	p, err := c.RequestJSON(ctx, http.MethodPost, "/api/v1.0/quote/order-book", nil, map[string]any{
		"code": code,
		"num":  num,
	})
	if err != nil {
		return nil, err
	}
	if dm := dataMap(p); len(dm) > 0 {
		if books, ok := dm["books"].([]any); ok && len(books) > 0 {
			if b0, ok := books[0].(map[string]any); ok {
				return b0, nil
			}
		}
		return dm, nil
	}
	if arr, ok := p["data"].([]any); ok && len(arr) > 0 {
		if first, ok := arr[0].(map[string]any); ok {
			if books, ok := first["books"].([]any); ok && len(books) > 0 {
				var bids, asks []any
				for _, br := range books {
					if bm, ok := br.(map[string]any); ok {
						if bl, ok := bm["bid_list"].([]any); ok && len(bl) > 0 {
							bids = append(bids, bl...)
						}
						if al, ok := bm["ask_list"].([]any); ok && len(al) > 0 {
							asks = append(asks, al...)
						}
					}
				}
				return map[string]any{"bid_list": bids, "ask_list": asks}, nil
			}
			return first, nil
		}
	}
	return map[string]any{}, nil
}

// FinancialStatements fetches 1=Income, 2=BalanceSheet, 3=CashFlow statements.
func (c *RestClient) FinancialStatements(ctx context.Context, code string, stmtType int) (map[string]any, error) {
	if stmtType < 1 || stmtType > 3 {
		stmtType = 1
	}
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/financials/statements", url.Values{
		"statement_type": {strconv.Itoa(stmtType)},
	})
}

func (c *RestClient) FinancialEstimates(ctx context.Context, code string) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/financials/estimate", nil)
}

func (c *RestClient) RevenueBreakdown(ctx context.Context, code string) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/financials/revenue-breakdown", nil)
}

func (c *RestClient) ShareholdersOverview(ctx context.Context, code string) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/shareholders/overview", nil)
}

func (c *RestClient) InstitutionalHolders(ctx context.Context, code string) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/shareholders/institutional", nil)
}

func (c *RestClient) HoldingChanges(ctx context.Context, code string) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/shareholders/holding-changes", nil)
}

func (c *RestClient) InsiderTrades(ctx context.Context, code string) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/shareholders/insider-trades", nil)
}

func (c *RestClient) ArkDynamic(ctx context.Context, code string) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/ark-stock-dynamic", nil)
}

func (c *RestClient) CapitalFlowIntraday(ctx context.Context, code string) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/capital-flow", nil)
}

func (c *RestClient) CapitalFlowHistory(ctx context.Context, code string) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/capital-flow/history", url.Values{
		"period_type": {"DAY"},
	})
}

func (c *RestClient) NewsBySecurity(ctx context.Context, code string, limit int) (map[string]any, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	return c.GetData(ctx, "/api/v1.0/news/by-security", url.Values{
		"code":  {code},
		"limit": {strconv.Itoa(limit)},
	})
}

func (c *RestClient) NewsSearch(ctx context.Context, keyword string, limit int) (map[string]any, error) {
	if limit <= 0 || limit > 30 {
		limit = 10
	}
	return c.GetData(ctx, "/api/v1.0/news/search", url.Values{
		"keyword": {keyword},
		"limit":   {strconv.Itoa(limit)},
	})
}

func (c *RestClient) IndustrialChain(ctx context.Context) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/industrial-chain/list", url.Values{
		"market": {"US"},
	})
}

func (c *RestClient) MacroFocus(ctx context.Context) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/macro/focus", url.Values{
		"region": {"US"},
	})
}

func (c *RestClient) KlineShape(ctx context.Context, code string) (map[string]any, error) {
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/kline-shape", nil)
}

func (c *RestClient) IndicatorBacktest(ctx context.Context, code string, indicatorID int) (map[string]any, error) {
	if indicatorID <= 0 {
		indicatorID = 1
	}
	return c.GetData(ctx, "/api/v1.0/quote/"+url.PathEscape(code)+"/indicator-backtest", url.Values{
		"indicator_id": {strconv.Itoa(indicatorID)},
	})
}
