package ibkr

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

// APIError carries an HTTP status code from IBKR Gateway or Remote MCP so callers
// can distinguish client/business rejections (4xx) from upstream outages (5xx).
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string { return e.Message }

// Client implements Interactive Brokers broker.Adapter supporting both:
// - mode="mcp": Official IBKR Remote MCP (OAuth 2.1 DCR + PKCE + rotating refresh keepalive, zero local gateway)
// - mode="gateway": Legacy local Client Portal Web API (/v1/api) with fractional & cashQty order support.
type Client struct {
	cfgMgr       *config.Manager
	store        *sqlite.Store
	keys         *security.KeyRing
	tokenMu      sync.Mutex
	oauthMu      sync.Mutex
	pendingOAuth map[string]pendingMCPOAuth
	eventMu      sync.Mutex
	lastWarnAt   time.Time
	httpMu       sync.Mutex
	httpCli      *http.Client
	conidMu      sync.RWMutex
	conids       map[string]int64
}

var _ broker.Adapter = (*Client)(nil)

func NewClient(cfgMgr *config.Manager) *Client {
	return &Client{
		cfgMgr:       cfgMgr,
		pendingOAuth: map[string]pendingMCPOAuth{},
		conids:       map[string]int64{},
	}
}

func (c *Client) AttachTokenStore(store *sqlite.Store, keys *security.KeyRing) {
	c.store = store
	c.keys = keys
}

func (c *Client) ID() string    { return "ibkr" }
func (c *Client) Label() string { return "Interactive Brokers" }
func (c *Client) Enabled() bool {
	return c.cfgMgr.Current().IBKR.Enabled
}
func (c *Client) Capabilities() domain.BrokerCapabilities {
	caps := domain.BrokerCapabilitiesFor("ibkr")
	if c.IsMCPMode() {
		caps.FractionalShares = false
		caps.DollarOrders = false
		caps.Note = "盈透远程 MCP（免本地网关，OAuth 2.1 自动续期）：实时同步多币种碎股持仓与资金；MCP 下单仅支持整股"
		return caps
	}
	frac := c.cfgMgr.Current().IBKR.FractionalEnabled
	caps.FractionalShares = frac
	caps.DollarOrders = frac
	return caps
}

func (c *Client) Status(ctx context.Context) map[string]any {
	ic := c.cfgMgr.Current().IBKR
	mode := strings.ToLower(strings.TrimSpace(ic.Mode))
	if mode == "" {
		mode = "mcp"
	}
	out := map[string]any{
		"broker":            "ibkr",
		"label":             "Interactive Brokers",
		"enabled":           ic.Enabled,
		"mode":              mode,
		"mcp_url":           c.mcpURL(),
		"base_url":          ic.BaseURL,
		"keepalive_seconds": ic.KeepaliveSeconds,
		"currencies":        ic.Currencies,
		"capabilities":      c.Capabilities(),
	}
	if !ic.Enabled {
		out["connected"] = false
		out["note"] = "尚未启用（可在 config.yaml 配置 ibkr.enabled: true 接入 IBKR MCP 或本地网关）"
		return out
	}
	if c.IsMCPMode() {
		ts, _ := c.LoadMCPTokens(ctx)
		tokStat := ts.Status()
		out["token"] = tokStat
		out["connected"] = ts.HasRefresh()
		out["authorized"] = ts.HasRefresh()
		out["flow_type"] = ts.FlowType
		if !ts.HasRefresh() {
			if ts.LastError != "" {
				out["error"] = ts.LastError
			} else {
				out["note"] = "等待 OAuth 授权登录（在设置页点击「连接 IBKR」即可免网关接入）"
			}
		}
		return out
	}
	auth, err := c.AuthStatus(ctx)
	if err != nil {
		out["connected"] = false
		out["error"] = err.Error()
		return out
	}
	out["connected"] = auth.Authenticated
	out["competing"] = auth.Competing
	return out
}

func (c *Client) httpClient() *http.Client {
	c.httpMu.Lock()
	defer c.httpMu.Unlock()
	if c.httpCli != nil {
		return c.httpCli
	}
	ic := c.cfgMgr.Current().IBKR
	insecure := !ic.VerifySSL && !c.IsMCPMode()
	c.httpCli = &http.Client{
		Timeout: 25 * time.Second,
		Transport: &http.Transport{
			Proxy:           http.ProxyFromEnvironment,
			TLSClientConfig: &tls.Config{InsecureSkipVerify: insecure},
		},
	}
	return c.httpCli
}

func (c *Client) baseURL() string {
	b := strings.TrimRight(strings.TrimSpace(c.cfgMgr.Current().IBKR.BaseURL), "/")
	if b == "" {
		return "https://127.0.0.1:5000/v1/api"
	}
	return b
}

func (c *Client) doJSON(ctx context.Context, method, path string, bodyObj any) ([]byte, error) {
	if !c.Enabled() {
		return nil, fmt.Errorf("IBKR 适配器未启用")
	}
	var reader io.Reader
	if bodyObj != nil {
		b, err := json.Marshal(bodyObj)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL()+path, reader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if bodyObj != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return nil, fmt.Errorf("IBKR Gateway 请求失败: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode >= 400 {
		msg := strings.TrimSpace(string(body))
		if len(msg) > 200 {
			msg = msg[:200]
		}
		return nil, fmt.Errorf("IBKR HTTP %d: %s", resp.StatusCode, msg)
	}
	return body, nil
}

type AuthState struct {
	Authenticated bool `json:"authenticated"`
	Connected     bool `json:"connected"`
	Competing     bool `json:"competing"`
}

func (c *Client) AuthStatus(ctx context.Context) (AuthState, error) {
	b, err := c.doJSON(ctx, http.MethodPost, "/iserver/auth/status", nil)
	if err != nil {
		return AuthState{}, err
	}
	var out AuthState
	_ = json.Unmarshal(b, &out)
	return out, nil
}

func (c *Client) Tickle(ctx context.Context) error {
	if !c.Enabled() {
		return nil
	}
	if c.IsMCPMode() {
		_, err := c.KeepaliveMCP(ctx, false)
		return err
	}
	_, err := c.doJSON(ctx, http.MethodPost, "/tickle", nil)
	return err
}

func (c *Client) FetchPortfolio(ctx context.Context) (broker.PortfolioResult, error) {
	if c.IsMCPMode() {
		return c.fetchPortfolioMCP(ctx)
	}
	var res broker.PortfolioResult
	b, err := c.doJSON(ctx, http.MethodGet, "/portfolio/accounts", nil)
	if err != nil {
		return res, err
	}
	var accts []struct {
		ID           string `json:"id"`
		AccountID    string `json:"accountId"`
		AccountTitle string `json:"accountTitle"`
		Type         string `json:"type"`
		Currency     string `json:"currency"`
	}
	if err := json.Unmarshal(b, &accts); err != nil {
		return res, err
	}
	filter := c.cfgMgr.Current().IBKR.AccountIDs
	allowed := map[string]bool{}
	for _, f := range filter {
		allowed[strings.ToUpper(strings.TrimSpace(f))] = true
	}

	for _, a := range accts {
		id := a.AccountID
		if id == "" {
			id = a.ID
		}
		if id == "" {
			continue
		}
		if len(allowed) > 0 && !allowed[strings.ToUpper(id)] {
			continue
		}
		masked := maskIBKR(id)
		acctType := strings.ToUpper(a.Type)
		if acctType == "" {
			acctType = "MARGIN"
		}
		res.Accounts = append(res.Accounts, domain.Account{
			ID:                  id,
			Broker:              "ibkr",
			AccountNumberMasked: masked,
			DisplayName:         acctType,
			Currency:            defaultCur(a.Currency),
			IsActive:            true,
		})

		// Summary -> Cash + Margin snapshot
		if sb, err := c.doJSON(ctx, http.MethodGet, "/portfolio/"+url.PathEscape(id)+"/summary", nil); err == nil {
			var sum map[string]map[string]any
			if json.Unmarshal(sb, &sum) == nil {
				cashD := summaryAmt(sum, "totalcashvalue")
				bpD := summaryAmt(sum, "buyingpower")
				nlvD := summaryAmt(sum, "netliquidation")
				maintD := summaryAmt(sum, "maintmarginreq")
				smaD := summaryAmt(sum, "sma")

				res.Cash = append(res.Cash, domain.CashBalance{
					AccountID:        id,
					Broker:           "ibkr",
					AccountLabel:     masked,
					Currency:         "USD",
					Amount:           domain.Q2(cashD),
					BuyingPower:      domain.Q2(bpD),
					LiquidationValue: domain.Q2(nlvD),
					Source:           "ibkr-api",
				})
				marginDebt := domain.Zero
				if cashD.IsNegative() {
					marginDebt = cashD.Abs()
				}
				res.Margins = append(res.Margins, domain.MarginSnapshot{
					AccountID:      id,
					AccountLabel:   masked,
					Broker:         "ibkr",
					AccountType:    acctType,
					Equity:         domain.Float64(nlvD, 2),
					CashBalance:    domain.Float64(cashD, 2),
					BuyingPower:    domain.Float64(bpD, 2),
					StockBP:        domain.Float64(bpD, 2),
					MarginBalance:  domain.Float64(marginDebt, 2),
					MaintenanceReq: domain.Float64(maintD, 2),
					SMA:            domain.Float64(smaD, 2),
					UpdatedAt:      time.Now().UTC().Format(time.RFC3339),
				})
			}
		}

		// Positions (supports fractional share quantities!)
		if pb, err := c.doJSON(ctx, http.MethodGet, "/portfolio/"+url.PathEscape(id)+"/positions/0", nil); err == nil {
			var posRows []map[string]any
			if json.Unmarshal(pb, &posRows) == nil {
				for _, p := range posRows {
					at := strings.ToUpper(strOr(p, "assetClass"))
					if at != "" && at != "STK" && at != "ETF" && at != "EQUITY" {
						continue
					}
					sym := strings.ToUpper(strOr(p, "ticker"))
					if sym == "" {
						sym = strings.ToUpper(strOr(p, "contractDesc"))
					}
					if sym == "" {
						continue
					}
					qty := domain.Q4(domain.D(p["position"]))
					if qty.LessThanOrEqual(domain.Zero) {
						continue
					}
					avg := domain.Q4(domain.D(p["avgCost"]))
					if avg.IsZero() {
						avg = domain.Q4(domain.D(p["avgPrice"]))
					}
					normType := "EQUITY"
					desc := strOr(p, "name")
					if strings.Contains(strings.ToUpper(desc), "ETF") {
						normType = "ETF"
					}
					res.Positions = append(res.Positions, domain.AccountPosition{
						AccountID:    id,
						Broker:       "ibkr",
						AccountLabel: masked,
						Symbol:       sym,
						AssetType:    normType,
						Description:  desc,
						Quantity:     qty,
						AvgCost:      avg,
						Currency:     defaultCur(strOr(p, "currency")),
						Source:       "ibkr-api",
					})
				}
			}
		}
	}
	return res, nil
}

func (c *Client) FetchTransactions(ctx context.Context, accountID string, start, end time.Time) ([]domain.BrokerTransaction, error) {
	if c.IsMCPMode() {
		return c.fetchTransactionsMCP(ctx, accountID)
	}
	b, err := c.doJSON(ctx, http.MethodGet, "/iserver/account/trades", nil)
	if err != nil {
		return nil, err
	}
	var rows []map[string]any
	if err := decodeJSONUseNumber(b, &rows); err != nil {
		return nil, err
	}
	label := maskIBKR(accountID)
	out := make([]domain.BrokerTransaction, 0, len(rows))
	for _, r := range rows {
		acct := strOr(r, "account")
		if accountID != "" && acct != "" && acct != accountID {
			continue
		}
		execID := strOr(r, "execution_id")
		if execID == "" {
			continue
		}
		side := strings.ToUpper(strOr(r, "side"))
		if side == "B" || side == "BOT" {
			side = "BUY"
		} else if side == "S" || side == "SLD" {
			side = "SELL"
		}
		qty := domain.Float64(domain.D(r["size"]), 4)
		px := domain.Float64(domain.D(r["price"]), 4)
		net := domain.Float64(domain.D(r["net_amount"]), 2)
		if net == 0 && qty > 0 && px > 0 {
			net = qty * px
			if side == "BUY" {
				net = -net
			}
		}
		fees := math.Abs(domain.Float64(domain.D(r["commission"]), 2))
		txTime := strOr(r, "trade_time")
		if txTime == "" {
			txTime = time.Now().UTC().Format(time.RFC3339)
		}
		td := txTime
		if len(td) >= 10 {
			td = td[:10]
		}
		out = append(out, domain.BrokerTransaction{
			TxID:         "ibkr:" + execID,
			Broker:       "ibkr",
			AccountID:    accountID,
			AccountLabel: label,
			TxType:       "TRADE",
			SubType:      "IBKR_EXEC",
			Symbol:       strings.ToUpper(strOr(r, "symbol")),
			AssetType:    "EQUITY",
			Side:         side,
			Quantity:     qty,
			Price:        px,
			NetAmount:    math.Round(net*100) / 100,
			Fees:         math.Round(fees*100) / 100,
			Currency:     "USD",
			OrderID:      strOr(r, "order_ref"),
			TradeDate:    td,
			TxTime:       txTime,
			Description:  strOr(r, "company_name"),
		})
	}
	return out, nil
}

func (c *Client) ListOrders(ctx context.Context, accountID string, daysBack int, status string) ([]domain.TradeOrder, error) {
	if c.IsMCPMode() {
		return c.listOrdersMCP(ctx)
	}
	b, err := c.doJSON(ctx, http.MethodGet, "/iserver/account/orders", nil)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Orders []map[string]any `json:"orders"`
	}
	if err := decodeJSONUseNumber(b, &payload); err != nil {
		return nil, err
	}
	label := maskIBKR(accountID)
	out := make([]domain.TradeOrder, 0, len(payload.Orders))
	for _, r := range payload.Orders {
		acct := strOr(r, "acct")
		if accountID != "" && acct != "" && acct != accountID {
			continue
		}
		st := mapIBKRStatus(strOr(r, "status"))
		qty := domain.Float64(domain.D(r["totalSize"]), 4)
		filled := domain.Float64(domain.D(r["filledQuantity"]), 4)
		rem := math.Max(0, qty-filled)
		var pPtr *float64
		if p := domain.D(r["price"]); p.GreaterThan(domain.Zero) {
			pPtr = domain.Float64Ptr(&p, 4)
		}
		isAct := domain.IsOrderActive(st)
		out = append(out, domain.TradeOrder{
			OrderID:           strOr(r, "orderId"),
			BrokerOrderID:     strOr(r, "orderId"),
			Broker:            "ibkr",
			AccountID:         acct,
			Account:           label,
			Symbol:            strings.ToUpper(strOr(r, "ticker")),
			AssetType:         "EQUITY",
			Side:              strings.ToUpper(strOr(r, "side")),
			OrderType:         mapIBKROrderTypeReverse(strOr(r, "orderType")),
			OrderMode:         "SHARES",
			Session:           "NORMAL",
			Duration:          mapIBKRTIFReverse(strOr(r, "timeInForce")),
			Quantity:          qty,
			FilledQuantity:    filled,
			RemainingQuantity: rem,
			Price:             pPtr,
			Status:            st,
			StatusLabel:       domain.OrderStatusLabel(st),
			Mode:              "live",
			Editable:          isAct,
			Cancelable:        isAct,
			EnteredTime:       strOr(r, "lastExecutionTime"),
		})
	}
	return out, nil
}

func (c *Client) resolveConid(ctx context.Context, symbol string) (int64, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	c.conidMu.RLock()
	if id, ok := c.conids[sym]; ok {
		c.conidMu.RUnlock()
		return id, nil
	}
	c.conidMu.RUnlock()

	b, err := c.doJSON(ctx, http.MethodPost, "/iserver/secdef/search", map[string]any{
		"symbol":  sym,
		"secType": "STK",
	})
	if err != nil {
		return 0, err
	}
	var rows []struct {
		Conid    any    `json:"conid"`
		Symbol   string `json:"symbol"`
		Exchange string `json:"companyHeader"`
	}
	if err := json.Unmarshal(b, &rows); err != nil || len(rows) == 0 {
		return 0, fmt.Errorf("未在 IBKR 合约库找到美股标的 %s", sym)
	}
	id, _ := strconv.ParseInt(fmt.Sprint(rows[0].Conid), 10, 64)
	if id <= 0 {
		return 0, fmt.Errorf("IBKR 返回无效 conid for %s", sym)
	}
	c.conidMu.Lock()
	c.conids[sym] = id
	c.conidMu.Unlock()
	return id, nil
}

func (c *Client) buildIBKROrderBody(ctx context.Context, acctID string, spec domain.OrderSpec) (map[string]any, error) {
	conid, err := c.resolveConid(ctx, spec.Symbol)
	if err != nil {
		return nil, err
	}
	ot := "LMT"
	switch spec.OrderType {
	case "MARKET":
		ot = "MKT"
	case "STOP":
		ot = "STP"
	case "STOP_LIMIT":
		ot = "STP LMT"
	}
	tif := "DAY"
	if spec.Duration == "GOOD_TILL_CANCEL" {
		tif = "GTC"
	}
	ord := map[string]any{
		"acctId":     acctID,
		"conid":      conid,
		"orderType":  ot,
		"side":       spec.Side,
		"tif":        tif,
		"outsideRTH": spec.Session != "NORMAL",
	}
	if spec.OrderMode == "DOLLARS" && spec.CashAmount != nil {
		ord["cashQty"] = *spec.CashAmount
	} else {
		ord["quantity"] = spec.Quantity
	}
	if spec.Price != nil {
		ord["price"] = *spec.Price
	}
	if spec.StopPrice != nil {
		ord["auxPrice"] = *spec.StopPrice
	}
	return ord, nil
}

func (c *Client) PreviewOrder(ctx context.Context, accountID string, spec domain.OrderSpec) (broker.BrokerPreview, error) {
	if c.IsMCPMode() {
		return c.previewOrderMCP(ctx, spec)
	}
	ord, err := c.buildIBKROrderBody(ctx, accountID, spec)
	if err != nil {
		return broker.BrokerPreview{}, err
	}
	b, err := c.doJSON(ctx, http.MethodPost, "/iserver/account/"+url.PathEscape(accountID)+"/order/whatif", map[string]any{
		"orders": []map[string]any{ord},
	})
	if err != nil {
		return broker.BrokerPreview{}, err
	}
	var out struct {
		Amount struct {
			Commission string `json:"commission"`
		} `json:"amount"`
		Error string `json:"error"`
	}
	_ = json.Unmarshal(b, &out)
	var prev broker.BrokerPreview
	if out.Error != "" {
		prev.Rejects = []string{out.Error}
	}
	if comm, ok := domain.ParseDecimal(out.Amount.Commission); ok {
		prev.EstimatedCommission = domain.Float64(comm.Abs(), 2)
	}
	return prev, nil
}

func (c *Client) PlaceOrder(ctx context.Context, accountID string, spec domain.OrderSpec) (string, string, error) {
	if c.IsMCPMode() {
		return c.placeOrderMCP(ctx, spec)
	}
	ord, err := c.buildIBKROrderBody(ctx, accountID, spec)
	if err != nil {
		return "", "", err
	}
	b, err := c.doJSON(ctx, http.MethodPost, "/iserver/account/"+url.PathEscape(accountID)+"/orders", map[string]any{
		"orders": []map[string]any{ord},
	})
	if err != nil {
		return "", "", err
	}
	var replies []map[string]any
	if err := decodeJSONUseNumber(b, &replies); err == nil && len(replies) > 0 {
		if oid := strOr(replies[0], "order_id"); oid != "" {
			return oid, mapIBKRStatus(strOr(replies[0], "order_status")), nil
		}
		if replyID := strOr(replies[0], "id"); replyID != "" && c.cfgMgr.Current().IBKR.AutoConfirmWarnings {
			rb, rErr := c.doJSON(ctx, http.MethodPost, "/iserver/reply/"+url.PathEscape(replyID), map[string]any{"confirmed": true})
			if rErr == nil {
				var confirmed []map[string]any
				if decodeJSONUseNumber(rb, &confirmed) == nil && len(confirmed) > 0 {
					return strOr(confirmed[0], "order_id"), "ACCEPTED", nil
				}
			}
		}
	}
	return "", "ACCEPTED", nil
}

func (c *Client) ReplaceOrder(ctx context.Context, accountID, orderID string, spec domain.OrderSpec) (string, error) {
	if c.IsMCPMode() {
		return c.replaceOrderMCP(ctx, orderID, spec)
	}
	ord, err := c.buildIBKROrderBody(ctx, accountID, spec)
	if err != nil {
		return "", err
	}
	b, err := c.doJSON(ctx, http.MethodPost, "/iserver/account/"+url.PathEscape(accountID)+"/order/"+url.PathEscape(orderID), ord)
	if err != nil {
		return "", err
	}
	var replies []map[string]any
	if decodeJSONUseNumber(b, &replies) == nil && len(replies) > 0 {
		if nid := strOr(replies[0], "order_id"); nid != "" {
			return nid, nil
		}
	}
	return orderID, nil
}

func (c *Client) CancelOrder(ctx context.Context, accountID, orderID string) error {
	if c.IsMCPMode() {
		return c.cancelOrderMCP(ctx, orderID)
	}
	_, err := c.doJSON(ctx, http.MethodDelete, "/iserver/account/"+url.PathEscape(accountID)+"/order/"+url.PathEscape(orderID), nil)
	return err
}

func maskIBKR(id string) string {
	s := strings.TrimSpace(id)
	if len(s) <= 4 {
		return s
	}
	return s[:1] + "***" + s[len(s)-4:]
}

func defaultCur(s string) string {
	u := strings.ToUpper(strings.TrimSpace(s))
	if u == "" {
		return "USD"
	}
	return u
}

func summaryAmt(sum map[string]map[string]any, key string) decimal.Decimal {
	sec, ok := sum[key]
	if !ok || sec == nil {
		return domain.Zero
	}
	d, ok := domain.ParseDecimal(sec["amount"])
	if !ok {
		return domain.Zero
	}
	return d
}

func decodeJSONUseNumber(b []byte, dst any) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	return dec.Decode(dst)
}

func strOr(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	switch x := v.(type) {
	case string:
		return strings.TrimSpace(x)
	case json.Number:
		return strings.TrimSpace(x.String())
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return ""
		}
		if math.Trunc(x) == x {
			return strconv.FormatFloat(x, 'f', 0, 64)
		}
		return strconv.FormatFloat(x, 'f', -1, 64)
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case uint64:
		return strconv.FormatUint(x, 10)
	}
	s := strings.TrimSpace(fmt.Sprint(v))
	if s == "<nil>" {
		return ""
	}
	return s
}

func mapIBKRStatus(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "submitted":
		return "WORKING"
	case "presubmitted":
		return "ACCEPTED"
	case "filled":
		return "FILLED"
	case "cancelled", "canceled":
		return "CANCELED"
	case "inactive":
		return "REJECTED"
	default:
		return strings.ToUpper(strings.TrimSpace(s))
	}
}

func mapIBKROrderTypeReverse(s string) string {
	switch strings.ToUpper(strings.TrimSpace(s)) {
	case "MKT":
		return "MARKET"
	case "LMT":
		return "LIMIT"
	case "STP":
		return "STOP"
	case "STP LMT":
		return "STOP_LIMIT"
	default:
		return "LIMIT"
	}
}

func mapIBKRTIFReverse(s string) string {
	if strings.EqualFold(s, "GTC") {
		return "GOOD_TILL_CANCEL"
	}
	return "DAY"
}
