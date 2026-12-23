package ibkr

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

const (
	defaultFlexBaseURL = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService"
	ibkrFlexTokenKey   = "ibkr_flex"
)

type flexStoredCredentials struct {
	Token     string `json:"token"`
	QueryID   string `json:"query_id"`
	UpdatedAt string `json:"updated_at"`
}

// transientFlexErrorCodes matches IBKR Flex Web Service retryable status codes
// (statement still generating, rate-limited, or temporarily unavailable).
var transientFlexErrorCodes = map[string]bool{
	"1001": true,
	"1004": true,
	"1005": true,
	"1006": true,
	"1007": true,
	"1008": true,
	"1009": true,
	"1010": true,
	"1011": true,
	"1012": true,
	"1018": true,
	"1019": true,
	"1020": true,
	"1021": true,
}

type flexSendResponse struct {
	XMLName       xml.Name `xml:"FlexStatementResponse"`
	Status        string   `xml:"Status"`
	ReferenceCode string   `xml:"ReferenceCode"`
	URL           string   `xml:"Url"`
	ErrorCode     string   `xml:"ErrorCode"`
	ErrorMessage  string   `xml:"ErrorMessage"`
}

type flexQueryResponse struct {
	XMLName        xml.Name         `xml:"FlexQueryResponse"`
	FlexStatements []flexStatements `xml:"FlexStatements"`
}

type flexStatements struct {
	Statements []flexStatement `xml:"FlexStatement"`
}

type flexStatement struct {
	AccountID        string                `xml:"accountId,attr"`
	Trades           []flexTrade           `xml:"Trades>Trade"`
	CashTransactions []flexCashTransaction `xml:"CashTransactions>CashTransaction"`
	CorporateActions []flexCorporateAction `xml:"CorporateActions>CorporateAction"`
}

type flexTrade struct {
	AccountID        string `xml:"accountId,attr"`
	AssetCategory    string `xml:"assetCategory,attr"`
	Symbol           string `xml:"symbol,attr"`
	Description      string `xml:"description,attr"`
	Currency         string `xml:"currency,attr"`
	BuySell          string `xml:"buySell,attr"`
	Quantity         string `xml:"quantity,attr"`
	TradePrice       string `xml:"tradePrice,attr"`
	Proceeds         string `xml:"proceeds,attr"`
	NetCash          string `xml:"netCash,attr"`
	IBCommission     string `xml:"ibCommission,attr"`
	Taxes            string `xml:"taxes,attr"`
	TradeDate        string `xml:"tradeDate,attr"`
	SettleDateTarget string `xml:"settleDateTarget,attr"`
	DateTime         string `xml:"dateTime,attr"`
	TradeID          string `xml:"tradeID,attr"`
	IBExecID         string `xml:"ibExecID,attr"`
	IBOrderID        string `xml:"ibOrderID,attr"`
	TransactionType  string `xml:"transactionType,attr"`
	LevelOfDetail    string `xml:"levelOfDetail,attr"`
}

type flexCashTransaction struct {
	AccountID     string `xml:"accountId,attr"`
	AssetCategory string `xml:"assetCategory,attr"`
	Symbol        string `xml:"symbol,attr"`
	Description   string `xml:"description,attr"`
	Currency      string `xml:"currency,attr"`
	Type          string `xml:"type,attr"`
	Amount        string `xml:"amount,attr"`
	DateTime      string `xml:"dateTime,attr"`
	ReportDate    string `xml:"reportDate,attr"`
	SettleDate    string `xml:"settleDate,attr"`
	TransactionID string `xml:"transactionID,attr"`
	ActionID      string `xml:"actionID,attr"`
}

type flexCorporateAction struct {
	AccountID     string `xml:"accountId,attr"`
	AssetCategory string `xml:"assetCategory,attr"`
	Symbol        string `xml:"symbol,attr"`
	Description   string `xml:"description,attr"`
	Currency      string `xml:"currency,attr"`
	Type          string `xml:"type,attr"`
	Quantity      string `xml:"quantity,attr"`
	DateTime      string `xml:"dateTime,attr"`
	ReportDate    string `xml:"reportDate,attr"`
	ActionID      string `xml:"actionID,attr"`
}

const ibkrFlexCacheTTL = 30 * time.Second

func (c *Client) invalidateFlexCache() {
	c.flexCacheMu.Lock()
	c.flexCacheGen++
	c.flexCache = flexCredCacheEntry{}
	c.flexCacheSet = false
	c.flexCacheAt = time.Time{}
	c.flexCacheMu.Unlock()
}

func (c *Client) resolveFlexCredentials(ctx context.Context) (token, queryID, source, updatedAt string) {
	c.flexCacheMu.RLock()
	gen := c.flexCacheGen
	if c.flexCacheSet && time.Since(c.flexCacheAt) < ibkrFlexCacheTTL {
		ent := c.flexCache
		c.flexCacheMu.RUnlock()
		return ent.token, ent.queryID, ent.source, ent.updatedAt
	}
	c.flexCacheMu.RUnlock()

	var resolved flexCredCacheEntry
	if c.store != nil && c.keys != nil {
		if row, ok, err := c.store.LoadBrokerToken(ctx, ibkrFlexTokenKey); err == nil && ok && len(row.EncryptedBlob) > 0 {
			if plain, decErr := c.keys.Decrypt(row.EncryptedBlob); decErr == nil {
				var creds flexStoredCredentials
				if json.Unmarshal(plain, &creds) == nil {
					t := strings.TrimSpace(creds.Token)
					q := strings.TrimSpace(creds.QueryID)
					if t != "" && q != "" {
						upd := strings.TrimSpace(creds.UpdatedAt)
						if upd == "" {
							upd = row.UpdatedAt
						}
						resolved = flexCredCacheEntry{token: t, queryID: q, source: "web", updatedAt: upd}
					}
				}
			}
		}
	}
	if resolved.token == "" {
		ic := c.cfgMgr.Snapshot().IBKR
		t := strings.TrimSpace(ic.FlexToken)
		q := strings.TrimSpace(ic.FlexQueryID)
		if t != "" && q != "" {
			resolved = flexCredCacheEntry{token: t, queryID: q, source: "config"}
		}
	}
	c.flexCacheMu.Lock()
	if c.flexCacheGen == gen {
		c.flexCache = resolved
		c.flexCacheSet = true
		c.flexCacheAt = time.Now()
	}
	c.flexCacheMu.Unlock()
	return resolved.token, resolved.queryID, resolved.source, resolved.updatedAt
}

func validateFlexCredentialInputs(token, queryID string) error {
	if len(token) > 256 || strings.ContainsAny(token, " \t\r\n") {
		return fmt.Errorf("IBKR Flex Token 格式无效或长度超限")
	}
	if len(queryID) > 64 || strings.ContainsAny(queryID, " \t\r\n") {
		return fmt.Errorf("IBKR Flex Query ID 格式无效或长度超限")
	}
	return nil
}

// validateFlexStatementURL verifies that the XML-supplied GetStatement URL stays on the
// same origin as baseURL (or an official HTTPS *.interactivebrokers.com host when using IBKR),
// preventing SSRF and Flex token exfiltration to untrusted hosts.
func validateFlexStatementURL(baseURL, candidate string) (string, error) {
	baseU, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || baseU.Host == "" {
		return "", fmt.Errorf("invalid flex base URL")
	}
	cand := strings.TrimRight(strings.TrimSpace(candidate), "/")
	if cand == "" {
		return strings.TrimRight(baseURL, "/") + "/GetStatement", nil
	}
	if len(cand) > 512 || strings.ContainsAny(cand, " \t\r\n") {
		return "", fmt.Errorf("untrusted flex statement URL")
	}
	u, err := url.Parse(cand)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("untrusted flex statement URL")
	}
	if !strings.EqualFold(u.Scheme, baseU.Scheme) {
		return "", fmt.Errorf("flex statement URL scheme mismatch")
	}
	if strings.EqualFold(baseU.Scheme, "https") && !strings.EqualFold(u.Scheme, "https") {
		return "", fmt.Errorf("flex statement URL must use https")
	}
	baseHost := strings.ToLower(baseU.Hostname())
	candHost := strings.ToLower(u.Hostname())
	isOfficialBase := baseHost == "interactivebrokers.com" || strings.HasSuffix(baseHost, ".interactivebrokers.com")
	isOfficialCand := candHost == "interactivebrokers.com" || strings.HasSuffix(candHost, ".interactivebrokers.com")
	if !strings.EqualFold(u.Host, baseU.Host) {
		if !(isOfficialBase && isOfficialCand && strings.EqualFold(u.Scheme, "https") && u.Port() == "") {
			return "", fmt.Errorf("flex statement URL host %q rejected", u.Hostname())
		}
	}
	lowPath := strings.ToLower(u.Path)
	if !strings.HasSuffix(lowPath, "/getstatement") && !strings.HasSuffix(lowPath, ".getstatement") {
		u.Path = strings.TrimRight(u.Path, "/") + "/GetStatement"
	}
	return u.String(), nil
}

func sanitizeFlexRequestErr(err error) error {
	if err == nil {
		return nil
	}
	var uErr *url.Error
	if errors.As(err, &uErr) && uErr.Err != nil {
		return fmt.Errorf("%s failed: %v", uErr.Op, uErr.Err)
	}
	return errors.New("network request failed")
}

// SaveFlexCredentials encrypts (AES-256-GCM) and persists IBKR Flex credentials in SQLite broker_tokens.
// If token is empty but a web-saved token already exists, it preserves the existing token while updating queryID.
func (c *Client) SaveFlexCredentials(ctx context.Context, token, queryID string) error {
	if c.store == nil || c.keys == nil {
		return fmt.Errorf("加密令牌存储未初始化")
	}
	t := strings.TrimSpace(token)
	q := strings.TrimSpace(queryID)
	if q == "" {
		return fmt.Errorf("请填写 IBKR Flex Query ID")
	}
	if t == "" {
		existingTok, _, _, _ := c.resolveFlexCredentials(ctx)
		t = existingTok
	}
	if t == "" {
		return fmt.Errorf("请填写 IBKR Flex Token")
	}
	if err := validateFlexCredentialInputs(t, q); err != nil {
		return err
	}
	payload := flexStoredCredentials{
		Token:     t,
		QueryID:   q,
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	enc, err := c.keys.Encrypt(raw)
	if err != nil {
		return fmt.Errorf("加密 Flex 凭证失败: %w", err)
	}
	if err := c.store.SaveBrokerToken(ctx, sqlite.EncryptedBrokerToken{
		Broker:        ibkrFlexTokenKey,
		EncryptedBlob: enc,
	}); err != nil {
		return err
	}
	c.invalidateFlexCache()
	return nil
}

// ClearFlexCredentials removes web-configured IBKR Flex credentials from encrypted SQLite storage.
func (c *Client) ClearFlexCredentials(ctx context.Context) error {
	c.invalidateFlexCache()
	if c.store == nil {
		return nil
	}
	return c.store.DeleteBrokerToken(ctx, ibkrFlexTokenKey)
}

// FlexStatus returns safe UI metadata for IBKR Flex configuration (never returns the raw token).
func (c *Client) FlexStatus(ctx context.Context) map[string]any {
	tok, qid, src, upd := c.resolveFlexCredentials(ctx)
	masked := ""
	if len(tok) >= 4 {
		masked = "••••" + tok[len(tok)-4:]
	} else if tok != "" {
		masked = "••••"
	}
	return map[string]any{
		"configured":   tok != "" && qid != "",
		"source":       src,
		"query_id":     qid,
		"token_masked": masked,
		"updated_at":   upd,
	}
}

// TestFlexCredentials verifies connectivity and returns normalized transaction counts without mutating DB state.
func (c *Client) TestFlexCredentials(ctx context.Context, token, queryID string) (map[string]any, error) {
	t := strings.TrimSpace(token)
	q := strings.TrimSpace(queryID)
	if t == "" || q == "" {
		savedTok, savedQ, _, _ := c.resolveFlexCredentials(ctx)
		if t == "" {
			t = savedTok
		}
		if q == "" {
			q = savedQ
		}
	}
	if t == "" || q == "" {
		return nil, fmt.Errorf("请填写 Flex Token 和 Flex Query ID")
	}
	if err := validateFlexCredentialInputs(t, q); err != nil {
		return nil, err
	}
	txs, err := c.fetchFlexTransactionsFromBase(ctx, defaultFlexBaseURL, t, q, "", 400*time.Millisecond)
	if err != nil {
		return nil, err
	}
	trades, divs, splits, other := 0, 0, 0, 0
	for _, tx := range txs {
		switch tx.TxType {
		case "TRADE":
			trades++
		case "DIVIDEND":
			divs++
		case "SPLIT":
			splits++
		default:
			other++
		}
	}
	return map[string]any{
		"ok":        true,
		"total":     len(txs),
		"trades":    trades,
		"dividends": divs,
		"splits":    splits,
		"other":     other,
	}, nil
}

// FlexConfigured reports whether IBKR Flex Web Service token & query ID are set (via Web DB or config/env).
func (c *Client) FlexConfigured() bool {
	tok, qid, _, _ := c.resolveFlexCredentials(context.Background())
	return tok != "" && qid != ""
}

// FetchFlexTransactions pulls full historical US equity/ETF trades, cash dividends,
// withholding taxes, deposits/withdrawals, interest, and stock splits from IBKR Flex Web Service.
func (c *Client) FetchFlexTransactions(ctx context.Context, accountID string) ([]domain.BrokerTransaction, error) {
	token, queryID, _, _ := c.resolveFlexCredentials(ctx)
	if token == "" || queryID == "" {
		return nil, nil
	}
	return c.fetchFlexTransactionsFromBase(ctx, defaultFlexBaseURL, token, queryID, accountID, 400*time.Millisecond)
}

func (c *Client) fetchFlexTransactionsFromBase(
	ctx context.Context,
	baseURL string,
	token string,
	queryID string,
	accountID string,
	retryDelay time.Duration,
) ([]domain.BrokerTransaction, error) {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = defaultFlexBaseURL
	}
	sendURL := fmt.Sprintf("%s/SendRequest?t=%s&q=%s&v=3", baseURL, url.QueryEscape(token), url.QueryEscape(queryID))
	rawSend, err := c.doFlexGet(ctx, sendURL)
	if err != nil {
		return nil, fmt.Errorf("IBKR Flex SendRequest: %w", err)
	}
	var sendResp flexSendResponse
	if err := xml.Unmarshal(rawSend, &sendResp); err != nil {
		return nil, fmt.Errorf("IBKR Flex SendRequest XML 解析失败: %w", err)
	}
	if !strings.EqualFold(strings.TrimSpace(sendResp.Status), "Success") || strings.TrimSpace(sendResp.ReferenceCode) == "" {
		return nil, fmt.Errorf("IBKR Flex SendRequest 失败 [%s]: %s", strings.TrimSpace(sendResp.ErrorCode), strings.TrimSpace(sendResp.ErrorMessage))
	}

	getBase, err := validateFlexStatementURL(baseURL, sendResp.URL)
	if err != nil {
		return nil, fmt.Errorf("IBKR Flex GetStatement URL 校验失败: %w", err)
	}
	getURL := fmt.Sprintf("%s?t=%s&q=%s&v=3", getBase, url.QueryEscape(token), url.QueryEscape(sendResp.ReferenceCode))

	var statementXML []byte
	const maxAttempts = 6
	for attempt := 0; attempt < maxAttempts; attempt++ {
		if attempt > 0 && retryDelay > 0 {
			wait := retryDelay * time.Duration(attempt)
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(wait):
			}
		}
		body, err := c.doFlexGet(ctx, getURL)
		if err != nil {
			if attempt == maxAttempts-1 {
				return nil, fmt.Errorf("IBKR Flex GetStatement: %w", err)
			}
			continue
		}
		// Check if response is still a FlexStatementResponse status/retry envelope.
		var statusEnv flexSendResponse
		if xml.Unmarshal(body, &statusEnv) == nil && statusEnv.XMLName.Local == "FlexStatementResponse" {
			code := strings.TrimSpace(statusEnv.ErrorCode)
			if transientFlexErrorCodes[code] && attempt < maxAttempts-1 {
				continue
			}
			return nil, fmt.Errorf("IBKR Flex GetStatement 失败 [%s]: %s", code, strings.TrimSpace(statusEnv.ErrorMessage))
		}
		statementXML = body
		break
	}
	if len(statementXML) == 0 {
		return nil, fmt.Errorf("IBKR Flex GetStatement 未返回有效 XML")
	}

	currencies := c.cfgMgr.Current().IBKR.Currencies
	return ParseFlexStatementXML(statementXML, accountID, currencies)
}

func (c *Client) doFlexGet(ctx context.Context, targetURL string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, errors.New("invalid flex request URL")
	}
	req.Header.Set("User-Agent", "FolioWorkstation/4.0")
	req.Header.Set("Accept", "application/xml, text/xml, */*")
	resp, err := c.secureHTTPClient().Do(req)
	if err != nil {
		return nil, sanitizeFlexRequestErr(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		return nil, fmt.Errorf("HTTP %d: unexpected redirect rejected", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		msg := strings.TrimSpace(string(body))
		if len(msg) > 200 {
			msg = msg[:200]
		}
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, msg)
	}
	return body, nil
}

// ParseFlexStatementXML normalizes an IBKR Flex Query XML document into Folio BrokerTransactions.
// Strictly enforces pure US equity/ETF scope (skips OPT/FOP/FUT/CASH FX trades) and honors optional
// accountID / currency filters.
func ParseFlexStatementXML(raw []byte, accountFilter string, allowedCurrencies []string) ([]domain.BrokerTransaction, error) {
	var doc flexQueryResponse
	if err := xml.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("解析 IBKR Flex XML 失败: %w", err)
	}
	acctFilter := strings.TrimSpace(accountFilter)
	curAllowed := map[string]bool{}
	for _, cur := range allowedCurrencies {
		if u := strings.ToUpper(strings.TrimSpace(cur)); u != "" {
			curAllowed[u] = true
		}
	}
	currencyOK := func(cur string) bool {
		if len(curAllowed) == 0 {
			return true
		}
		u := strings.ToUpper(strings.TrimSpace(cur))
		if u == "" {
			u = "USD"
		}
		return curAllowed[u]
	}

	out := make([]domain.BrokerTransaction, 0)
	seen := map[string]bool{}
	push := func(tx domain.BrokerTransaction) {
		if tx.TxID == "" || seen[tx.TxID] {
			return
		}
		seen[tx.TxID] = true
		out = append(out, tx)
	}

	for _, group := range doc.FlexStatements {
		for _, stmt := range group.Statements {
			stmtAcct := strings.TrimSpace(stmt.AccountID)

			// 1. Trades (US equities & ETFs only; skip options/futures/forex)
			// Pre-scan EXECUTION rows per (account, ibOrderID) so ORDER summary rows are skipped when granular fills exist.
			execOrders := map[string]bool{}
			for _, tr := range stmt.Trades {
				if !strings.EqualFold(strings.TrimSpace(tr.LevelOfDetail), "EXECUTION") {
					continue
				}
				oid := strings.TrimSpace(tr.IBOrderID)
				if oid == "" || parseFlexFloat(tr.Quantity) == 0 {
					continue
				}
				acct := strings.TrimSpace(tr.AccountID)
				if acct == "" {
					acct = stmtAcct
				}
				execOrders[strings.ToUpper(acct)+"|"+oid] = true
			}
			for _, tr := range stmt.Trades {
				lvl := strings.ToUpper(strings.TrimSpace(tr.LevelOfDetail))
				if lvl != "" && lvl != "EXECUTION" && lvl != "ORDER" {
					continue
				}
				cat := strings.ToUpper(strings.TrimSpace(tr.AssetCategory))
				if cat != "" && cat != "STK" && cat != "ETF" && cat != "EQUITY" && cat != "FUND" {
					continue
				}
				acct := strings.TrimSpace(tr.AccountID)
				if acct == "" {
					acct = stmtAcct
				}
				if lvl == "ORDER" {
					if oid := strings.TrimSpace(tr.IBOrderID); oid != "" && execOrders[strings.ToUpper(acct)+"|"+oid] {
						continue
					}
				}
				if acctFilter != "" && acct != "" && !strings.EqualFold(acct, acctFilter) {
					continue
				}
				if !currencyOK(tr.Currency) {
					continue
				}
				sym := strings.ToUpper(strings.TrimSpace(tr.Symbol))
				if sym == "" {
					continue
				}
				qty := math.Abs(parseFlexFloat(tr.Quantity))
				if qty <= 0 {
					continue
				}
				px := math.Abs(parseFlexFloat(tr.TradePrice))
				side := strings.ToUpper(strings.TrimSpace(tr.BuySell))
				switch side {
				case "BUY", "B", "BOT":
					side = "BUY"
				case "SELL", "S", "SLD":
					side = "SELL"
				default:
					if parseFlexFloat(tr.Quantity) < 0 {
						side = "SELL"
					} else {
						side = "BUY"
					}
				}
				fees := math.Abs(parseFlexFloat(tr.IBCommission)) + math.Abs(parseFlexFloat(tr.Taxes))
				net := parseFlexFloat(tr.NetCash)
				if net == 0 {
					proc := parseFlexFloat(tr.Proceeds)
					if proc != 0 {
						net = proc - fees
					} else if px > 0 {
						net = qty * px
						if side == "BUY" {
							net = -(net + fees)
						} else {
							net = net - fees
						}
					}
				}
				td, txTime := parseFlexDateTime(tr.DateTime, tr.TradeDate)
				settle, _ := parseFlexDateTime("", tr.SettleDateTarget)
				idKey := strings.TrimSpace(tr.IBExecID)
				if idKey == "" {
					idKey = strings.TrimSpace(tr.TradeID)
				}
				if idKey == "" {
					idKey = flexDeterministicHash("trade", acct, sym, side, tr.DateTime, tr.Quantity, tr.TradePrice)
				}
				assetType := "EQUITY"
				if cat == "ETF" || domain.IsETFDescription(tr.Description) {
					assetType = "ETF"
				}
				push(domain.BrokerTransaction{
					TxID:           "ibkr-flex:trade:" + idKey,
					Broker:         "ibkr",
					AccountID:      acct,
					AccountLabel:   maskIBKR(acct),
					TxType:         "TRADE",
					SubType:        defaultFlexSubType(tr.TransactionType, "FLEX_EXEC"),
					Symbol:         sym,
					AssetType:      assetType,
					Side:           side,
					Quantity:       round4(qty),
					Price:          round4(px),
					NetAmount:      round2(net),
					Fees:           round2(fees),
					Currency:       defaultCur(tr.Currency),
					OrderID:        strings.TrimSpace(tr.IBOrderID),
					TradeDate:      td,
					SettlementDate: settle,
					TxTime:         txTime,
					Description:    strings.TrimSpace(tr.Description),
				})
			}

			// 2. Cash Transactions (Dividends, Withholding Tax, Deposits/Withdrawals, Interest)
			for _, ct := range stmt.CashTransactions {
				acct := strings.TrimSpace(ct.AccountID)
				if acct == "" {
					acct = stmtAcct
				}
				if acctFilter != "" && acct != "" && !strings.EqualFold(acct, acctFilter) {
					continue
				}
				if !currencyOK(ct.Currency) {
					continue
				}
				amt := parseFlexFloat(ct.Amount)
				if amt == 0 {
					continue
				}
				txType, subType := classifyFlexCashType(ct.Type, amt, ct.Description)
				if txType == "" {
					continue
				}
				sym := strings.ToUpper(strings.TrimSpace(ct.Symbol))
				td, txTime := parseFlexDateTime(ct.DateTime, ct.ReportDate)
				settle, _ := parseFlexDateTime("", ct.SettleDate)
				idKey := strings.TrimSpace(ct.TransactionID)
				if idKey == "" {
					idKey = strings.TrimSpace(ct.ActionID)
				}
				if idKey == "" {
					idKey = flexDeterministicHash("cash", acct, sym, ct.Type, ct.DateTime, ct.ReportDate, ct.Amount, ct.Description)
				}
				push(domain.BrokerTransaction{
					TxID:           "ibkr-flex:cash:" + idKey,
					Broker:         "ibkr",
					AccountID:      acct,
					AccountLabel:   maskIBKR(acct),
					TxType:         txType,
					SubType:        subType,
					Symbol:         sym,
					AssetType:      "EQUITY",
					NetAmount:      round2(amt),
					Currency:       defaultCur(ct.Currency),
					TradeDate:      td,
					SettlementDate: settle,
					TxTime:         txTime,
					Description:    strings.TrimSpace(ct.Description),
				})
			}

			// 3. Corporate Actions (Stock Splits)
			for _, ca := range stmt.CorporateActions {
				cat := strings.ToUpper(strings.TrimSpace(ca.AssetCategory))
				if cat != "" && cat != "STK" && cat != "ETF" && cat != "EQUITY" {
					continue
				}
				acct := strings.TrimSpace(ca.AccountID)
				if acct == "" {
					acct = stmtAcct
				}
				if acctFilter != "" && acct != "" && !strings.EqualFold(acct, acctFilter) {
					continue
				}
				tUpper := strings.ToUpper(strings.TrimSpace(ca.Type))
				if tUpper != "FS" && tUpper != "RS" && !strings.Contains(tUpper, "SPLIT") {
					continue
				}
				sym := strings.ToUpper(strings.TrimSpace(ca.Symbol))
				qty := parseFlexFloat(ca.Quantity)
				if sym == "" || qty == 0 {
					continue
				}
				td, txTime := parseFlexDateTime(ca.DateTime, ca.ReportDate)
				idKey := strings.TrimSpace(ca.ActionID)
				if idKey == "" {
					idKey = flexDeterministicHash("corp", acct, sym, ca.Type, ca.DateTime, ca.ReportDate, ca.Quantity)
				}
				splitSubType := tUpper
				if !strings.Contains(splitSubType, "SPLIT_DELTA") {
					splitSubType = tUpper + "_SPLIT_DELTA"
				}
				push(domain.BrokerTransaction{
					TxID:         "ibkr-flex:corp:" + idKey,
					Broker:       "ibkr",
					AccountID:    acct,
					AccountLabel: maskIBKR(acct),
					TxType:       "SPLIT",
					SubType:      splitSubType,
					Symbol:       sym,
					AssetType:    "EQUITY",
					Quantity:     round4(qty),
					Currency:     defaultCur(ca.Currency),
					TradeDate:    td,
					TxTime:       txTime,
					Description:  strings.TrimSpace(ca.Description),
				})
			}
		}
	}

	return out, nil
}

func classifyFlexCashType(rawType string, amt float64, desc ...string) (string, string) {
	t := strings.ToUpper(strings.TrimSpace(rawType))
	d := ""
	if len(desc) > 0 {
		d = strings.ToLower(strings.TrimSpace(desc[0]))
	}
	switch {
	case strings.Contains(t, "WITHHOLDING") || strings.Contains(t, "TAX"):
		return "DIVIDEND", "WITHHOLDING_TAX"
	case strings.Contains(t, "DIVIDEND") || strings.Contains(t, "PAYMENT IN LIEU"):
		return "DIVIDEND", "CASH_DIVIDEND"
	case strings.Contains(t, "DEPOSIT"):
		if amt < 0 {
			return "WITHDRAWAL", "FLEX_WITHDRAWAL"
		}
		return "DEPOSIT", "FLEX_DEPOSIT"
	case strings.Contains(t, "WITHDRAW"):
		return "WITHDRAWAL", "FLEX_WITHDRAWAL"
	case strings.Contains(t, "INTEREST"):
		return "INTEREST", "MARGIN_INTEREST"
	case strings.Contains(t, "FEE"):
		if strings.Contains(d, "adr") || strings.Contains(d, "custody") || strings.Contains(d, "pass-through") || strings.Contains(d, "depositary") {
			return "TAX", "ADR_FEE"
		}
		return "JOURNAL", "BROKER_FEE"
	default:
		return "", ""
	}
}

func parseFlexFloat(raw string) float64 {
	s := strings.TrimSpace(strings.ReplaceAll(raw, ",", ""))
	if s == "" {
		return 0
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return v
}

var (
	flexETLocOnce sync.Once
	flexETLoc     *time.Location
)

func getFlexETLocation() *time.Location {
	flexETLocOnce.Do(func() {
		loc, err := time.LoadLocation("America/New_York")
		if err != nil {
			loc = time.FixedZone("America/New_York", -5*3600)
		}
		flexETLoc = loc
	})
	return flexETLoc
}

// parseFlexDateTime parses IBKR Flex date/time formats such as:
// "20260315;143022", "2026-03-15;14:30:22", "20260315", "2026-03-15", or RFC3339.
// TradeDate is extracted in America/New_York BEFORE converting TxTime to UTC so after-hours
// ET executions (e.g. 19:30 EST) do not shift to the next calendar day.
// Returns ("", "") on empty/invalid inputs instead of fabricating time.Now().
func parseFlexDateTime(dateTimeStr, dateFallback string) (string, string) {
	etLoc := getFlexETLocation()
	tryParse := func(raw string) (time.Time, bool) {
		s := strings.TrimSpace(raw)
		if s == "" {
			return time.Time{}, false
		}
		// Normalize semicolon separator used by IBKR Flex XML
		s = strings.ReplaceAll(s, ";", " ")
		layouts := []string{
			time.RFC3339,
			"20060102 150405",
			"2006-01-02 15:04:05",
			"20060102 15:04:05",
			"2006-01-02 150405",
			"20060102",
			"2006-01-02",
		}
		for _, layout := range layouts {
			if layout == time.RFC3339 {
				if t, err := time.Parse(layout, s); err == nil {
					return t.In(etLoc), true
				}
				continue
			}
			if t, err := time.ParseInLocation(layout, s, etLoc); err == nil {
				return t, true
			}
		}
		return time.Time{}, false
	}

	if t, ok := tryParse(dateTimeStr); ok {
		return t.In(etLoc).Format("2006-01-02"), t.UTC().Format(time.RFC3339)
	}
	if t, ok := tryParse(dateFallback); ok {
		return t.In(etLoc).Format("2006-01-02"), t.UTC().Format(time.RFC3339)
	}
	return "", ""
}

func flexDeterministicHash(parts ...string) string {
	h := sha256.Sum256([]byte(strings.Join(parts, "|")))
	return hex.EncodeToString(h[:8])
}

func defaultFlexSubType(v, fallback string) string {
	s := strings.TrimSpace(v)
	if s == "" {
		return fallback
	}
	return strings.ToUpper(s)
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func round4(v float64) float64 {
	return math.Round(v*10000) / 10000
}
