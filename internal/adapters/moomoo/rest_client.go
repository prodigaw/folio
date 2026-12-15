package moomoo

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/netx"
	"github.com/shopspring/decimal"
)

const DefaultBaseURL = "https://webapi.moomoo.com"

type Error struct {
	Status  int
	RetCode int
	Message string
	Fatal   bool
}

func (e *Error) Error() string {
	return e.Message
}

// RestClient speaks moomoo OpenAPI REST with native Go Ed25519 signing
// plus a bounded concurrency semaphore to prevent 439 rate limiting on 1GB VPS.
type RestClient struct {
	cfgMgr          *config.Manager
	httpCli         *http.Client
	keyMu           sync.Mutex
	privKey         ed25519.PrivateKey
	loadedPath      string
	loadedModTime   time.Time
	keyCheckedAt    time.Time
	modMu           sync.Mutex
	lastModify      time.Time
	resSem          chan struct{}
	resSpaceMu      sync.Mutex
	lastResAt       time.Time
	retryBaseDelay  time.Duration
	researchSpacing time.Duration
}

func NewRestClient(cfgMgr *config.Manager) *RestClient {
	return &RestClient{
		cfgMgr: cfgMgr,
		httpCli: &http.Client{
			Timeout: 25 * time.Second,
			Transport: netx.NewTransport(&tls.Config{
				MinVersion: tls.VersionTLS12,
			}, nil),
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
		resSem:          make(chan struct{}, 2),
		retryBaseDelay:  time.Second,
		researchSpacing: 280 * time.Millisecond,
	}
}

// SetTimings overrides retry backoff base delay and research request spacing (primarily for tests).
func (c *RestClient) SetTimings(retryBase, researchSpacing time.Duration) {
	if retryBase > 0 {
		c.retryBaseDelay = retryBase
	}
	if researchSpacing >= 0 {
		c.researchSpacing = researchSpacing
	}
}

func (c *RestClient) retryWait(msPerAttempt, attempt int) time.Duration {
	base := c.retryBaseDelay
	if base <= 0 {
		base = time.Second
	}
	if base == time.Second {
		return time.Duration((attempt+1)*msPerAttempt) * time.Millisecond
	}
	return time.Duration(attempt+1) * base
}

func (c *RestClient) Enabled() bool {
	mc := c.cfgMgr.Snapshot().Moomoo
	return mc.Enabled && strings.TrimSpace(mc.AppKeyID) != "" && strings.TrimSpace(mc.AppKeyPEM) != ""
}

func (c *RestClient) baseURL() (string, error) {
	base := strings.TrimRight(strings.TrimSpace(c.cfgMgr.Snapshot().Moomoo.BaseURL), "/")
	if base == "" {
		base = DefaultBaseURL
	}
	u, err := url.Parse(base)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return "", &Error{Message: "moomoo.base_url 格式无效", Fatal: true}
	}
	host := strings.ToLower(u.Hostname())
	if u.Scheme == "http" && host != "127.0.0.1" && host != "localhost" && host != "::1" {
		return "", &Error{Message: "moomoo.base_url 非本机地址必须使用 https://", Fatal: true}
	}
	return base, nil
}

func (c *RestClient) privateKey() (ed25519.PrivateKey, error) {
	pemPath := strings.TrimSpace(c.cfgMgr.Snapshot().Moomoo.AppKeyPEM)
	if pemPath == "" {
		return nil, &Error{Message: "未配置 moomoo.appkey_pem", Fatal: true}
	}
	now := time.Now()
	c.keyMu.Lock()
	defer c.keyMu.Unlock()
	if c.privKey != nil && c.loadedPath == pemPath && now.Sub(c.keyCheckedAt) < 30*time.Second {
		return c.privKey, nil
	}
	st, statErr := os.Stat(pemPath)
	if c.privKey != nil && c.loadedPath == pemPath && statErr == nil && st.ModTime().Equal(c.loadedModTime) {
		c.keyCheckedAt = now
		return c.privKey, nil
	}
	raw, err := os.ReadFile(pemPath)
	if err != nil {
		return nil, &Error{Message: "AppKey 私钥无法读取", Fatal: true}
	}
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, &Error{Message: "AppKey 私钥 PEM 格式无效", Fatal: true}
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, &Error{Message: "AppKey 私钥解析失败（需 PKCS8 Ed25519）", Fatal: true}
	}
	ed, ok := parsed.(ed25519.PrivateKey)
	if !ok {
		return nil, &Error{Message: "AppKey 私钥必须是 Ed25519 格式", Fatal: true}
	}
	c.privKey = ed
	c.loadedPath = pemPath
	c.keyCheckedAt = now
	if statErr == nil {
		c.loadedModTime = st.ModTime()
	}
	return ed, nil
}

// RequestJSON performs an Ed25519-signed request with retry backoff on 429/439/502/503/504 and ret=-11.
func (c *RestClient) RequestJSON(ctx context.Context, method, path string, params url.Values, body any) (map[string]any, error) {
	mc := c.cfgMgr.Snapshot().Moomoo
	appKey := strings.TrimSpace(mc.AppKeyID)
	if appKey == "" {
		return nil, &Error{Message: "未配置 moomoo.appkey_id", Fatal: true}
	}
	base, err := c.baseURL()
	if err != nil {
		return nil, err
	}
	priv, err := c.privateKey()
	if err != nil {
		return nil, err
	}

	method = strings.ToUpper(method)
	queryStr := ""
	if len(params) > 0 {
		queryStr = params.Encode()
	}
	var rawBody []byte
	bodyHash := ""
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rawBody = b
		sum := sha256.Sum256(rawBody)
		bodyHash = hex.EncodeToString(sum[:])
	}
	fullURL := base + path
	if queryStr != "" {
		fullURL += "?" + queryStr
	}

	const maxRetries = 2
	for attempt := 0; attempt <= maxRetries; attempt++ {
		ts := strconv.FormatInt(time.Now().UnixMilli(), 10)
		nonceBytes := make([]byte, 8)
		_, _ = rand.Read(nonceBytes)
		nonce := hex.EncodeToString(nonceBytes)

		signingStr := strings.Join([]string{ts, method, path, queryStr, bodyHash}, "\n")
		sig := base64.StdEncoding.EncodeToString(ed25519.Sign(priv, []byte(signingStr)))

		var bodyReader io.Reader
		if len(rawBody) > 0 {
			bodyReader = bytes.NewReader(rawBody)
		}
		req, err := http.NewRequestWithContext(ctx, method, fullURL, bodyReader)
		if err != nil {
			return nil, err
		}
		req.Header.Set("X-Api-Key", appKey)
		req.Header.Set("X-Timestamp", ts)
		req.Header.Set("X-Nonce", nonce)
		req.Header.Set("Authorization", sig)
		if len(rawBody) > 0 {
			req.Header.Set("Content-Type", "application/json")
		}

		resp, err := c.httpCli.Do(req)
		if err != nil {
			if attempt < maxRetries {
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(c.retryWait(1200, attempt)):
					continue
				}
			}
			return nil, &Error{Message: fmt.Sprintf("moomoo 请求失败 %s: %v", path, err), Fatal: true}
		}
		respBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		resp.Body.Close()
		if readErr != nil {
			if attempt < maxRetries {
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(c.retryWait(1200, attempt)):
					continue
				}
			}
			return nil, &Error{Message: fmt.Sprintf("moomoo 读取响应失败 %s: %v", path, readErr), Fatal: true}
		}

		if resp.StatusCode >= 400 {
			if (resp.StatusCode == 429 || resp.StatusCode == 439 || resp.StatusCode == 502 || resp.StatusCode == 503 || resp.StatusCode == 504) && attempt < maxRetries {
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(c.retryWait(2500, attempt)):
					continue
				}
			}
			fatal := resp.StatusCode == 401 || resp.StatusCode == 403 || resp.StatusCode == 429 || resp.StatusCode == 439 || resp.StatusCode >= 500
			detail := string(respBytes)
			if len(detail) > 200 {
				detail = detail[:200]
			}
			return nil, &Error{Status: resp.StatusCode, Message: fmt.Sprintf("HTTP %d %s: %s", resp.StatusCode, path, detail), Fatal: fatal}
		}

		var payload map[string]any
		if err := json.Unmarshal(respBytes, &payload); err != nil {
			return nil, &Error{Message: fmt.Sprintf("moomoo 响应非 JSON %s", path)}
		}
		rawRet, hasRet := payload["ret_code"]
		if !hasRet || rawRet == nil {
			return nil, &Error{Message: fmt.Sprintf("moomoo 响应缺少 ret_code (%s)", path)}
		}
		retDec, ok := domain.ParseDecimal(rawRet)
		if !ok {
			return nil, &Error{Message: fmt.Sprintf("moomoo 响应 ret_code 无效 (%v) (%s)", rawRet, path)}
		}
		retCode := int(retDec.IntPart())
		if retCode == 0 {
			return payload, nil
		}
		if retCode == -11 && attempt < maxRetries {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(c.retryWait(2000, attempt)):
				continue
			}
		}
		fatal := retCode == -11 || retCode == -12009 || retCode == -12006
		return nil, &Error{
			RetCode: retCode,
			Message: fmt.Sprintf("ret=%d %v (%s)", retCode, payload["ret_msg"], path),
			Fatal:   fatal,
		}
	}
	return nil, &Error{Message: "moomoo 请求重试耗尽"}
}

func dataMap(payload map[string]any) map[string]any {
	if payload == nil {
		return map[string]any{}
	}
	if d, ok := payload["data"].(map[string]any); ok {
		return d
	}
	return map[string]any{}
}

// ListGroups returns user's moomoo watchlist custom group names.
func (c *RestClient) ListGroups(ctx context.Context) ([]string, error) {
	p, err := c.RequestJSON(ctx, http.MethodGet, "/api/v1.0/quote/user-security-group", nil, nil)
	if err != nil {
		return nil, err
	}
	raw, _ := dataMap(p)["group_list"].([]any)
	out := make([]string, 0, len(raw))
	for _, it := range raw {
		if m, ok := it.(map[string]any); ok {
			if name := strings.TrimSpace(fmt.Sprint(m["group_name"])); name != "" && name != "<nil>" {
				out = append(out, name)
			}
		} else if s := strings.TrimSpace(fmt.Sprint(it)); s != "" {
			out = append(out, s)
		}
	}
	return out, nil
}

// GetGroupMembers returns normalized moomoo codes currently inside groupName.
func (c *RestClient) GetGroupMembers(ctx context.Context, groupName string) ([]string, error) {
	p, err := c.RequestJSON(ctx, http.MethodGet, "/api/v1.0/quote/user-security", url.Values{"group_name": {groupName}}, nil)
	if err != nil {
		return nil, err
	}
	prefix := strings.ToUpper(strings.TrimSpace(c.cfgMgr.Current().Moomoo.MarketPrefix))
	if prefix == "" {
		prefix = "US"
	}
	raw, _ := dataMap(p)["security_list"].([]any)
	seen := map[string]bool{}
	out := make([]string, 0, len(raw))
	for _, it := range raw {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		code := strings.ToUpper(strings.TrimSpace(fmt.Sprint(m["code"])))
		if code == "" || code == "<NIL>" {
			continue
		}
		hasKnownPrefix := false
		if head, tail, ok := strings.Cut(code, "."); ok && tail != "" {
			if _, isKnown := domain.MarketPrefixes[head]; isKnown || head == prefix {
				hasKnownPrefix = true
			}
		}
		if !hasKnownPrefix {
			code = prefix + "." + code
		}
		if !seen[code] {
			seen[code] = true
			out = append(out, code)
		}
	}
	return out, nil
}

// GetUSGroupMembers returns strictly US.* watchlist codes inside groupName (filtering out HK/CN/etc.).
func (c *RestClient) GetUSGroupMembers(ctx context.Context, groupName string) ([]string, error) {
	all, err := c.GetGroupMembers(ctx, groupName)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(all))
	for _, code := range all {
		if strings.HasPrefix(code, "US.") {
			out = append(out, code)
		}
	}
	return out, nil
}

func (c *RestClient) throttleModify(ctx context.Context) error {
	c.modMu.Lock()
	now := time.Now()
	slotAt := now
	if next := c.lastModify.Add(time.Second); next.After(now) {
		slotAt = next
	}
	c.lastModify = slotAt
	wait := slotAt.Sub(now)
	c.modMu.Unlock()
	if wait > 0 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
	return nil
}

// ModifyWatchlist executes batched ADD / MOVE_OUT (200/batch, 1s throttle).
func (c *RestClient) ModifyWatchlist(ctx context.Context, op, groupName string, codes []string) (failed []string, fatalErr error) {
	const batchSize = 200
	for i := 0; i < len(codes); i += batchSize {
		end := i + batchSize
		if end > len(codes) {
			end = len(codes)
		}
		chunk := codes[i:end]
		if err := c.throttleModify(ctx); err != nil {
			return append(failed, codes[i:]...), err
		}
		body := map[string]any{"op": op, "code_list": chunk}
		if op != "DEL" {
			body["group_name"] = groupName
		}
		_, err := c.RequestJSON(ctx, http.MethodPost, "/api/v1.0/quote/modify-user-security", nil, body)
		if err == nil {
			continue
		}
		if mErr, ok := err.(*Error); ok && mErr.Fatal {
			return append(failed, codes[i:]...), mErr
		}
		for j, single := range chunk {
			if tErr := c.throttleModify(ctx); tErr != nil {
				failed = append(failed, chunk[j:]...)
				return append(failed, codes[end:]...), tErr
			}
			sb := map[string]any{"op": op, "code_list": []string{single}}
			if op != "DEL" {
				sb["group_name"] = groupName
			}
			_, sErr := c.RequestJSON(ctx, http.MethodPost, "/api/v1.0/quote/modify-user-security", nil, sb)
			if sErr != nil {
				if mErr, ok := sErr.(*Error); ok && mErr.Fatal {
					failed = append(failed, chunk[j:]...)
					return append(failed, codes[end:]...), mErr
				}
				failed = append(failed, single)
			}
		}
	}
	return failed, nil
}

// Snapshot fetches quotes in chunks of 400 preserving up to 6 decimals, 32 valuation/extended fields,
// AND multi-period historical closing prices & momentum percentages (zero extra API calls!).
func (c *RestClient) Snapshot(ctx context.Context, codes []string) (map[string]domain.Quote, error) {
	out := map[string]domain.Quote{}
	uniq := uniqueCodes(codes)
	for i := 0; i < len(uniq); i += 400 {
		end := i + 400
		if end > len(uniq) {
			end = len(uniq)
		}
		p, err := c.RequestJSON(ctx, http.MethodPost, "/api/v1.0/quote/snapshot", nil, map[string]any{"code_list": uniq[i:end]})
		if err != nil {
			return out, err
		}
		list, _ := dataMap(p)["snapshot_list"].([]any)
		for _, raw := range list {
			item, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			code := strings.ToUpper(strings.TrimSpace(fmt.Sprint(item["code"])))
			if code == "" || code == "<NIL>" {
				continue
			}
			metrics := map[string]any{}
			putOpt := func(dst, src string, signed bool) {
				if v, ok := optNum(item[src], signed); ok {
					metrics[dst] = v
				}
			}
			putFirst := func(dst string, signed bool, srcs ...string) {
				for _, src := range srcs {
					if v, ok := optNum(item[src], signed); ok {
						metrics[dst] = v
						return
					}
				}
			}
			putOpt("open", "open_price", false)
			putOpt("high", "high_price", false)
			putOpt("low", "low_price", false)
			putOpt("avg", "avg_price", false)
			putOpt("vol", "volume", false)
			putOpt("turnover", "turnover", false)
			putOpt("amp", "amplitude", false)
			putOpt("vr", "volume_ratio", false)
			putOpt("tr", "turnover_rate", false)
			if v, ok := optNum(item["pe_ttm_ratio"], true); ok {
				metrics["pe"] = v
			} else if v, ok := optNum(item["pe_ratio"], true); ok {
				metrics["pe"] = v
			}
			putOpt("pe_static", "pe_ratio", true)
			putOpt("pb", "pb_ratio", true)
			putOpt("eps", "earning_per_share", true)
			putOpt("div", "dividend_ttm", false)
			putOpt("divy", "dividend_ratio_ttm", false)
			putOpt("mcap", "total_market_val", false)
			putOpt("cmcap", "circular_market_val", false)
			putOpt("w52h", "highest52weeks_price", false)
			putOpt("w52l", "lowest52weeks_price", false)
			putOpt("bid", "bid_price", false)
			putOpt("ask", "ask_price", false)
			putOpt("bidv", "bid_vol", false)
			putOpt("askv", "ask_vol", false)
			putOpt("lot", "lot_size", false)
			putOpt("pre_chg", "pre_change_rate", true)
			putOpt("post_chg", "after_change_rate", true)
			putOpt("night_chg", "overnight_change_rate", true)
			putOpt("pre_vol", "pre_volume", false)
			putOpt("post_vol", "after_volume", false)
			putOpt("night_vol", "overnight_volume", false)
			putOpt("aum", "trust_aum", false)
			putOpt("premium", "trust_premium", true)
			if secType := strings.ToUpper(safeStr(item["sec_type"])); secType != "" {
				metrics["sec_type"] = secType
			} else if secType := strings.ToUpper(safeStr(item["stock_type"])); secType != "" {
				metrics["sec_type"] = secType
			}

			// Multi-period historical closes embedded in moomoo 105-field snapshot response
			putFirst("c5d", false, "close_price_5day", "close_5day", "day5_close_price")
			putFirst("c10d", false, "close_price_10day", "close_10day")
			putFirst("c20d", false, "close_price_20day", "close_20day")
			putFirst("c60d", false, "close_price_60day", "close_60day")
			putFirst("c120d", false, "close_price_120day", "close_120day")
			putFirst("c250d", false, "close_price_250day", "close_250day")
			putFirst("cytd", false, "close_price_this_year", "close_price_year", "year_close_price")
			putFirst("c3y", false, "close_price_3year")

			lastP := optPrice(item["last_price"])
			if lastP != nil && lastP.GreaterThan(domain.Zero) {
				lf, _ := lastP.Float64()
				for _, pair := range [][2]string{
					{"c5d", "chg_5d"},
					{"c20d", "chg_20d"},
					{"c60d", "chg_60d"},
					{"cytd", "chg_ytd"},
					{"c250d", "chg_1y"},
				} {
					if ref, ok := metrics[pair[0]].(float64); ok && ref > 0 {
						metrics[pair[1]] = math.Round(((lf/ref)-1.0)*10000) / 100
					}
				}
			}

			out[code] = domain.Quote{
				Symbol:     code,
				LastPrice:  lastP,
				PrevClose:  optPrice(item["prev_close_price"]),
				PrePrice:   optPrice(item["pre_price"]),
				PostPrice:  optPrice(item["after_price"]),
				NightPrice: optPrice(item["overnight_price"]),
				Name:       safeStr(item["name"]),
				CNName:     safeStr(item["sc_name"]),
				AsOf:       time.Now().UTC().Format(time.RFC3339),
				Metrics:    metrics,
			}
		}
	}
	return out, nil
}

// Klines fetches OHLCV bars for allowed ktypes via history-kline.
// extended=true requests pre+regular+post (extended_time=1).
func (c *RestClient) Klines(ctx context.Context, code string, ktype, num int, endDate string, extended bool) ([]domain.KlineBar, error) {
	extMode := 0
	if extended {
		extMode = 1
	}
	return c.KlinesWithExtendedMode(ctx, code, ktype, num, endDate, extMode)
}

// KlinesWithExtendedMode fetches historical OHLCV bars with explicit moomoo extended_time mode:
// 0 = regular hours only (09:30-16:00 ET),
// 1 = pre + regular + post (04:00-20:00 ET),
// 2 = regular + overnight (20:00-04:00 ET).
func (c *RestClient) KlinesWithExtendedMode(ctx context.Context, code string, ktype, num int, endDate string, extendedMode int) ([]domain.KlineBar, error) {
	if num <= 0 || num > 370 {
		num = 370
	} else if num < 20 {
		num = 20
	}
	params := url.Values{
		"ktype":  {strconv.Itoa(ktype)},
		"num":    {strconv.Itoa(num)},
		"autype": {"1"},
		"end":    {endDate},
	}
	if extendedMode == 1 || extendedMode == 2 {
		params.Set("extended_time", strconv.Itoa(extendedMode))
	}
	p, err := c.RequestJSON(ctx, http.MethodGet, "/api/v1.0/quote/"+url.PathEscape(code)+"/history-kline", params, nil)
	if err != nil {
		return nil, err
	}
	return parseMoomooKlineList(p, ktype), nil
}

// CurKlines fetches the latest live OHLCV bars via /cur-kline with explicit extended_time mode
// (0 = regular, 1 = pre+regular+post, 2 = regular+overnight). Unlike history-kline, cur-kline
// always returns up-to-the-minute live candles including the active US overnight session.
func (c *RestClient) CurKlines(ctx context.Context, code string, ktype, num int, extendedMode int) ([]domain.KlineBar, error) {
	if num <= 0 || num > 370 {
		num = 370
	} else if num < 20 {
		num = 20
	}
	params := url.Values{
		"ktype":  {strconv.Itoa(ktype)},
		"num":    {strconv.Itoa(num)},
		"autype": {"1"},
	}
	if extendedMode == 1 || extendedMode == 2 {
		params.Set("extended_time", strconv.Itoa(extendedMode))
	}
	p, err := c.RequestJSON(ctx, http.MethodGet, "/api/v1.0/quote/"+url.PathEscape(code)+"/cur-kline", params, nil)
	if err != nil {
		return nil, err
	}
	return parseMoomooKlineList(p, ktype), nil
}

func parseMoomooKlineList(p map[string]any, ktype int) []domain.KlineBar {
	dm := dataMap(p)
	var list []any
	for _, key := range []string{"kline_list", "list", "items"} {
		if arr, ok := dm[key].([]any); ok && len(arr) > 0 {
			list = arr
			break
		}
	}
	bars := make([]domain.KlineBar, 0, len(list))
	for _, raw := range list {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		ts := parseKlineTime(m["time_key"], m["timestamp"], m["date"])
		closePx := firstFloat(m, "close_price", "close")
		if ts <= 0 || closePx <= 0 {
			continue
		}
		openPx := firstFloat(m, "open_price", "open")
		if openPx <= 0 {
			openPx = closePx
		}
		highPx := firstFloat(m, "high_price", "high")
		if highPx <= 0 {
			highPx = math.Max(openPx, closePx)
		}
		lowPx := firstFloat(m, "low_price", "low")
		if lowPx <= 0 {
			lowPx = math.Min(openPx, closePx)
		}
		bars = append(bars, domain.KlineBar{
			Time:   ts,
			Open:   openPx,
			High:   highPx,
			Low:    lowPx,
			Close:  closePx,
			Volume: toFloat(m["volume"]),
		})
	}
	return domain.NormalizeKlineBars(bars, ktype)
}

func firstFloat(m map[string]any, keys ...string) float64 {
	for _, k := range keys {
		if v, exists := m[k]; exists && v != nil {
			if f := toFloat(v); f > 0 {
				return f
			}
		}
	}
	return 0
}

func (c *RestClient) TradingDays(ctx context.Context, market, start, end string) ([]domain.TradingDayInfo, error) {
	if market == "" {
		market = "US"
	}
	p, err := c.RequestJSON(ctx, http.MethodGet, "/api/v1.0/quote/trading-days", url.Values{
		"market": {market}, "start": {start}, "end": {end},
	}, nil)
	if err != nil {
		return nil, err
	}
	list, _ := dataMap(p)["trading_days"].([]any)
	out := make([]domain.TradingDayInfo, 0, len(list))
	for _, raw := range list {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		d := safeStr(m["time"])
		if len(d) < 10 {
			continue
		}
		out = append(out, domain.TradingDayInfo{
			Date:         d[:10],
			DayType:      strings.ToUpper(safeStr(m["trade_date_type"])),
			TradeSeconds: int(toFloat(m["trade_second"])),
		})
	}
	return out, nil
}

// GetData executes a rate-limited GET against moomoo OpenAPI.
func (c *RestClient) GetData(ctx context.Context, path string, params url.Values) (map[string]any, error) {
	if err := c.acquireResearchSlot(ctx); err != nil {
		return nil, err
	}
	defer c.releaseResearchSlot()
	p, err := c.RequestJSON(ctx, http.MethodGet, path, params, nil)
	if err != nil {
		return nil, err
	}
	return dataMap(p), nil
}

func (c *RestClient) acquireResearchSlot(ctx context.Context) error {
	select {
	case c.resSem <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	c.resSpaceMu.Lock()
	now := time.Now()
	slotAt := now
	if c.researchSpacing > 0 {
		if next := c.lastResAt.Add(c.researchSpacing); next.After(now) {
			slotAt = next
		}
	}
	c.lastResAt = slotAt
	wait := slotAt.Sub(now)
	c.resSpaceMu.Unlock()
	if wait > 0 {
		select {
		case <-ctx.Done():
			<-c.resSem
			return ctx.Err()
		case <-time.After(wait):
		}
	}
	return nil
}

func (c *RestClient) releaseResearchSlot() {
	select {
	case <-c.resSem:
	default:
	}
}

func optPrice(raw any) *decimal.Decimal {
	d, ok := domain.ParseDecimal(raw)
	if !ok || d.LessThanOrEqual(domain.Zero) {
		return nil
	}
	r := domain.Q6(d)
	return &r
}

func optNum(raw any, signed bool) (float64, bool) {
	d, ok := domain.ParseDecimal(raw)
	if !ok {
		return 0, false
	}
	if !signed && d.IsZero() {
		return 0, false
	}
	f, _ := d.Float64()
	return f, true
}

func toFloat(raw any) float64 {
	d, ok := domain.ParseDecimal(raw)
	if !ok {
		return 0
	}
	f, _ := d.Float64()
	return f
}

func safeStr(raw any) string {
	if raw == nil {
		return ""
	}
	return strings.TrimSpace(fmt.Sprint(raw))
}

var (
	nyLocOnce sync.Once
	nyLoc     = time.UTC
)

func getNYLocation() *time.Location {
	nyLocOnce.Do(func() {
		if loc, err := time.LoadLocation("America/New_York"); err == nil {
			nyLoc = loc
		}
	})
	return nyLoc
}

func parseCompactDateTimeString(s string) (int64, bool) {
	if len(s) == 14 && (strings.HasPrefix(s, "19") || strings.HasPrefix(s, "20")) {
		if t, err := time.ParseInLocation("20060102150405", s, getNYLocation()); err == nil {
			return t.Unix(), true
		}
	}
	if len(s) == 8 && (strings.HasPrefix(s, "19") || strings.HasPrefix(s, "20")) {
		if t, err := time.ParseInLocation("20060102", s, time.UTC); err == nil {
			return t.Unix(), true
		}
	}
	return 0, false
}

func parseKlineTime(timeKey, tsRaw any, dateRaw ...any) int64 {
	parseEpoch := func(v any) int64 {
		if s, ok := v.(string); ok {
			s = strings.TrimSpace(s)
			if ts, matched := parseCompactDateTimeString(s); matched {
				return ts
			}
		}
		d, ok := domain.ParseDecimal(v)
		if !ok {
			return 0
		}
		n := d.IntPart()
		if n < 1e8 {
			return 0
		}
		if n >= 1e13 {
			// Guard against 14-digit YYYYMMDDHHMMSS values (or invalid oversized integers) being treated as epoch ms.
			if n >= 19000101000000 && n <= 21991231235959 {
				if ts, matched := parseCompactDateTimeString(strconv.FormatInt(n, 10)); matched {
					return ts
				}
			}
			return 0
		}
		// Epoch seconds won't exceed 1e10 until year 2286; values > 1e10 are epoch milliseconds.
		if n > 1e10 {
			return n / 1000
		}
		return n
	}
	if ts := parseEpoch(tsRaw); ts > 0 {
		return ts
	}
	s := safeStr(timeKey)
	if s != "" {
		if ts, matched := parseCompactDateTimeString(s); matched {
			return ts
		}
		if t, err := time.Parse(time.RFC3339, s); err == nil {
			return t.Unix()
		}
		if t, err := time.ParseInLocation("2006-01-02 15:04:05", s, getNYLocation()); err == nil {
			return t.Unix()
		}
		if t, err := time.ParseInLocation("2006-01-02 15:04", s, getNYLocation()); err == nil {
			return t.Unix()
		}
		if t, err := time.ParseInLocation("2006-01-02", s, time.UTC); err == nil {
			return t.Unix()
		}
	}
	if ts := parseEpoch(timeKey); ts > 0 {
		return ts
	}
	if len(dateRaw) > 0 {
		ds := safeStr(dateRaw[0])
		if ts, matched := parseCompactDateTimeString(ds); matched {
			return ts
		}
		if t, err := time.ParseInLocation("2006-01-02", ds, time.UTC); err == nil {
			return t.Unix()
		}
	}
	return 0
}

func uniqueCodes(in []string) []string {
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
