package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"folio/internal/adapters/ibkr"
	"folio/internal/adapters/moomoo"
	"folio/internal/adapters/schwab"
	"folio/internal/app/auth"
	"folio/internal/app/demo"
	"folio/internal/app/insights"
	"folio/internal/app/ledger"
	"folio/internal/app/quotes"
	"folio/internal/app/scheduler"
	"folio/internal/app/stream"
	syncengine "folio/internal/app/sync"
	"folio/internal/app/trading"
	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/httpapi"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

func buildTestServer(t *testing.T, withAuth bool, mockMode bool) (http.Handler, *sqlite.Store, *syncengine.Engine) {
	return buildTestServerWithOptions(t, withAuth, mockMode, true)
}

func buildTestServerWithOptions(t *testing.T, withAuth bool, mockMode bool, publicDemo bool) (http.Handler, *sqlite.Store, *syncengine.Engine) {
	t.Helper()
	cfg := config.Default()
	cfg.Web.PublicDemo = publicDemo
	if withAuth {
		h, err := security.HashPassword("test-pass-123")
		if err != nil {
			t.Fatal(err)
		}
		cfg.Web.AuthUser = "owner"
		cfg.Web.AuthPasswordHash = h
	}
	cfgMgr := config.NewManager(cfg, mockMode)
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	clock := domain.NewMarketClock()
	keys := security.NewEphemeralKeyRing()
	schwabCli := schwab.NewClient(cfgMgr, store, keys)
	ibkrCli := ibkr.NewClient(cfgMgr)
	moomooCli := moomoo.NewRestClient(cfgMgr)
	registry := broker.NewRegistry(schwabCli, ibkrCli)
	hub := stream.NewHub()

	authSvc := auth.NewService(cfgMgr, store)
	demoSvc := demo.NewService(cfgMgr, clock, moomooCli)
	quoteSvc := quotes.NewService(cfgMgr, store, clock, moomooCli, schwabCli, hub)
	insightSv := insights.NewService(cfgMgr, store, clock, moomooCli, schwabCli)
	ledgerSvc := ledger.NewService(cfgMgr, store, clock, registry)
	engine := syncengine.NewEngine(cfgMgr, store, clock, registry, schwabCli, moomooCli, quoteSvc, insightSv, ledgerSvc, hub)
	tradeSvc := trading.NewService(cfgMgr, store, registry, schwabCli, quoteSvc, engine, ledgerSvc, hub)
	sched := scheduler.New(cfgMgr, store, clock, engine, insightSv, ledgerSvc, quoteSvc, schwabCli, nil)

	if mockMode {
		engine.FullSync(context.Background(), "test")
	}

	srv := httpapi.NewServer(cfgMgr, store, clock, registry, authSvc, demoSvc, quoteSvc, insightSv, ledgerSvc, hub, engine, tradeSvc, sched, schwabCli)
	return srv.Handler(), store, engine
}

func TestAuthDemoExpiredHintAndSessionRevocation(t *testing.T) {
	h, _, _ := buildTestServer(t, true, true)

	// 1. Anonymous visitor with NO cookie/header enters Demo mode seamlessly
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/state", nil))
	if rec.Code != 200 {
		t.Fatalf("demo /api/v1/state expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	// Security headers MUST be present even on all responses
	if rec.Header().Get("Content-Security-Policy") == "" {
		t.Fatal("missing CSP header")
	}
	var env map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &env)
	data := env["data"].(map[string]any)
	if data["is_demo"] != true {
		t.Fatalf("expected is_demo=true, got %v", data["is_demo"])
	}
	// Demo MUST block write operations
	recW := httptest.NewRecorder()
	h.ServeHTTP(recW, httptest.NewRequest(http.MethodPost, "/api/v1/sync", bytes.NewBufferString(`{"what":"full"}`)))
	if recW.Code != 401 {
		t.Fatalf("demo POST /sync expected 401, got %d", recW.Code)
	}
	if recW.Header().Get("Content-Security-Policy") == "" {
		t.Fatal("401 response missing CSP header (middleware order bug)")
	}

	// 2. Expired / forged cookie MUST return 401 session_expired, NEVER degrade to Demo!
	reqExp := httptest.NewRequest(http.MethodGet, "/api/v1/state", nil)
	reqExp.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "forged-expired-token"})
	recExp := httptest.NewRecorder()
	h.ServeHTTP(recExp, reqExp)
	if recExp.Code != 401 {
		t.Fatalf("expired hint must return 401, got %d", recExp.Code)
	}

	// 3. Health check when unauthenticated MUST NOT leak live position counts
	recH := httptest.NewRecorder()
	h.ServeHTTP(recH, httptest.NewRequest(http.MethodGet, "/api/v1/health", nil))
	if bytes.Contains(recH.Body.Bytes(), []byte("positions")) {
		t.Fatalf("unauthenticated /health leaked live stats: %s", recH.Body.String())
	}

	// 4. Login -> access owner endpoint -> Logout -> session IMMEDIATELY revoked server-side!
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewBufferString(`{"username":"owner","password":"test-pass-123"}`))
	loginRec := httptest.NewRecorder()
	h.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != 200 {
		t.Fatalf("login expected 200, got %d: %s", loginRec.Code, loginRec.Body.String())
	}
	cookies := loginRec.Result().Cookies()
	if len(cookies) == 0 {
		t.Fatal("expected HttpOnly session cookie")
	}
	sessCookie := cookies[0]

	meReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	meReq.AddCookie(sessCookie)
	meRec := httptest.NewRecorder()
	h.ServeHTTP(meRec, meReq)
	if meRec.Code != 200 {
		t.Fatalf("authenticated /auth/me expected 200, got %d", meRec.Code)
	}

	// Cookie-authenticated POST without Origin/Referer/Sec-Fetch-Site/X-Requested-With MUST be blocked (403)
	csrfReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	csrfReq.AddCookie(sessCookie)
	csrfRec := httptest.NewRecorder()
	h.ServeHTTP(csrfRec, csrfReq)
	if csrfRec.Code != http.StatusForbidden {
		t.Fatalf("cookie-authenticated POST without CSRF headers expected 403, got %d", csrfRec.Code)
	}

	// Logout revokes token in DB
	logoutReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	logoutReq.Header.Set("X-Requested-With", "Folio")
	logoutReq.AddCookie(sessCookie)
	logoutRec := httptest.NewRecorder()
	h.ServeHTTP(logoutRec, logoutReq)
	if logoutRec.Code != 200 {
		t.Fatalf("logout expected 200, got %d", logoutRec.Code)
	}

	// Reusing the logged-out cookie MUST fail with 401!
	replayReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	replayReq.AddCookie(sessCookie)
	replayRec := httptest.NewRecorder()
	h.ServeHTTP(replayRec, replayReq)
	if replayRec.Code != 401 {
		t.Fatalf("revoked session cookie should be rejected with 401, got %d", replayRec.Code)
	}
}

func TestMockTradingPreviewIdempotencyAndOversellProtection(t *testing.T) {
	h, _, _ := buildTestServer(t, false, true)

	// 1. Fetch accounts
	recA := httptest.NewRecorder()
	h.ServeHTTP(recA, httptest.NewRequest(http.MethodGet, "/api/v1/trade/accounts", nil))
	if recA.Code != 200 {
		t.Fatalf("trade accounts expected 200, got %d: %s", recA.Code, recA.Body.String())
	}
	var envA struct {
		OK   bool `json:"ok"`
		Data struct {
			Accounts []domain.TradeAccount `json:"accounts"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recA.Body.Bytes(), &envA)
	if len(envA.Data.Accounts) < 2 {
		t.Fatalf("expected 2 mock accounts, got %d", len(envA.Data.Accounts))
	}
	acct := envA.Data.Accounts[0]

	// 2. Preview a valid LIMIT buy order
	prevBody := map[string]any{
		"account_hash": acct.AccountHash,
		"symbol":       "AAPL",
		"side":         "BUY",
		"quantity":     2,
		"order_type":   "LIMIT",
		"session":      "NORMAL",
		"duration":     "DAY",
		"price":        200.0,
	}
	pb, _ := json.Marshal(prevBody)
	recP := httptest.NewRecorder()
	h.ServeHTTP(recP, httptest.NewRequest(http.MethodPost, "/api/v1/trade/preview", bytes.NewReader(pb)))
	if recP.Code != 200 {
		t.Fatalf("trade preview expected 200, got %d: %s", recP.Code, recP.Body.String())
	}
	var envP struct {
		Data struct {
			PreviewToken string `json:"preview_token"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recP.Body.Bytes(), &envP)
	if envP.Data.PreviewToken == "" {
		t.Fatal("missing preview_token")
	}

	// 3. Submit order with idempotency_key
	prevBody["preview_token"] = envP.Data.PreviewToken
	prevBody["idempotency_key"] = "idem-test-order-0001"
	sb, _ := json.Marshal(prevBody)
	recO := httptest.NewRecorder()
	h.ServeHTTP(recO, httptest.NewRequest(http.MethodPost, "/api/v1/trade/orders", bytes.NewReader(sb)))
	if recO.Code != 201 {
		t.Fatalf("trade submit expected 201, got %d: %s", recO.Code, recO.Body.String())
	}

	// 4. Replaying SAME idempotency_key with SAME params returns duplicate=true
	recDup := httptest.NewRecorder()
	h.ServeHTTP(recDup, httptest.NewRequest(http.MethodPost, "/api/v1/trade/orders", bytes.NewReader(sb)))
	if recDup.Code != 201 || !bytes.Contains(recDup.Body.Bytes(), []byte(`"duplicate":true`)) {
		t.Fatalf("expected idempotent replay duplicate=true, got %d: %s", recDup.Code, recDup.Body.String())
	}

	// 5. Replaying SAME idempotency_key with CHANGED quantity MUST be rejected with 409 idempotency_mismatch!
	prevBody["quantity"] = 5
	sbChanged, _ := json.Marshal(prevBody)
	recMis := httptest.NewRecorder()
	h.ServeHTTP(recMis, httptest.NewRequest(http.MethodPost, "/api/v1/trade/orders", bytes.NewReader(sbChanged)))
	if recMis.Code != 409 {
		t.Fatalf("expected 409 idempotency_mismatch, got %d: %s", recMis.Code, recMis.Body.String())
	}

	// 5b. Cancel the active MOCK order and verify CANCELED status!
	var envO struct {
		Data struct {
			Order domain.TradeOrder `json:"order"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recO.Body.Bytes(), &envO)
	recCanc := httptest.NewRecorder()
	h.ServeHTTP(recCanc, httptest.NewRequest(http.MethodDelete, "/api/v1/trade/orders/"+envO.Data.Order.OrderID+"?account_hash="+acct.AccountHash, nil))
	if recCanc.Code != 200 || !bytes.Contains(recCanc.Body.Bytes(), []byte(`"status":"CANCELED"`)) {
		t.Fatalf("cancel order failed: %d %s", recCanc.Code, recCanc.Body.String())
	}

	// 6. Equity curve MUST compute metrics even for 1m range with benchmark, and include cash in total_nav across all ranges!
	for _, rg := range []string{"1d", "1w", "1m", "3m", "6m", "ytd", "1y"} {
		recC := httptest.NewRecorder()
		h.ServeHTTP(recC, httptest.NewRequest(http.MethodGet, "/api/v1/equity-curve?range="+rg, nil))
		if recC.Code != 200 {
			t.Fatalf("%s equity-curve expected 200, got %d: %s", rg, recC.Code, recC.Body.String())
		}
		var envC struct {
			Data struct {
				Rows    []domain.EquitySnapshot `json:"rows"`
				Metrics *domain.EquityMetrics   `json:"metrics"`
			} `json:"data"`
		}
		if err := json.Unmarshal(recC.Body.Bytes(), &envC); err != nil {
			t.Fatalf("%s equity-curve unmarshal error: %v", rg, err)
		}
		if len(envC.Data.Rows) < 2 || envC.Data.Metrics == nil {
			t.Fatalf("%s equity-curve expected >=2 rows and non-nil metrics, got rows=%d metrics=%v", rg, len(envC.Data.Rows), envC.Data.Metrics)
		}
		lastSnap := envC.Data.Rows[len(envC.Data.Rows)-1]
		if lastSnap.Cash <= 0 || lastSnap.Total < lastSnap.MarketValue+lastSnap.Cash-0.05 {
			t.Fatalf("%s equity-curve tail snapshot must include cash in total: mv=%.2f cash=%.2f total=%.2f", rg, lastSnap.MarketValue, lastSnap.Cash, lastSnap.Total)
		}
		if envC.Data.Metrics.BenchmarkSymbol != "SPY" || envC.Data.Metrics.AlphaPct == nil {
			t.Fatalf("%s equity-curve expected default SPY benchmark alpha metrics, got %+v", rg, envC.Data.Metrics)
		}
		if rg == "1w" {
			for i := 1; i < len(envC.Data.Rows); i++ {
				prev, cur := envC.Data.Rows[i-1], envC.Data.Rows[i]
				if prev.Granularity == "intraday" && cur.Granularity == "intraday" {
					if cur.Timestamp%3600 != 0 || cur.Timestamp-prev.Timestamp < 3600 {
						t.Fatalf("1w intraday points must be 1-hour aligned (>=3600s apart), got prev=%d cur=%d", prev.Timestamp, cur.Timestamp)
					}
				}
			}
		}
		if rg == "1d" {
			has10m := false
			for i := 1; i < len(envC.Data.Rows); i++ {
				prev, cur := envC.Data.Rows[i-1], envC.Data.Rows[i]
				if prev.Granularity == "intraday" && cur.Granularity == "intraday" && cur.Timestamp-prev.Timestamp == 600 {
					has10m = true
				}
			}
			if !has10m {
				t.Fatalf("1d equity-curve expected 10-minute (600s) intraday intervals")
			}
		}
	}
}

func TestWorkstationV4BrokersFractionalLedgerResearchAndSSE(t *testing.T) {
	h, _, _ := buildTestServer(t, false, true)

	// 1. Legacy /api/v1/unusual MUST be removed (404)
	recUn := httptest.NewRecorder()
	h.ServeHTTP(recUn, httptest.NewRequest(http.MethodGet, "/api/v1/unusual", nil))
	if recUn.Code != 404 {
		t.Fatalf("expected legacy /api/v1/unusual to return 404, got %d", recUn.Code)
	}

	// 2. Multi-broker capability gating: Schwab rejects fractional, IBKR accepts fractional + dollars
	recA := httptest.NewRecorder()
	h.ServeHTTP(recA, httptest.NewRequest(http.MethodGet, "/api/v1/trade/accounts", nil))
	var envA struct {
		Data struct {
			Accounts []domain.TradeAccount `json:"accounts"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recA.Body.Bytes(), &envA)
	var schwabAcct, ibkrAcct domain.TradeAccount
	for _, a := range envA.Data.Accounts {
		if a.Broker == "schwab" {
			schwabAcct = a
		} else if a.Broker == "ibkr" {
			ibkrAcct = a
		}
	}
	if schwabAcct.AccountHash == "" || ibkrAcct.AccountHash == "" {
		t.Fatalf("expected both schwab and ibkr mock accounts, got %+v", envA.Data.Accounts)
	}
	if schwabAcct.Capabilities.FractionalShares || !ibkrAcct.Capabilities.FractionalShares {
		t.Fatalf("unexpected capabilities: schwab=%+v ibkr=%+v", schwabAcct.Capabilities, ibkrAcct.Capabilities)
	}

	// Schwab rejects fractional 0.5 shares
	badSchwab, _ := json.Marshal(map[string]any{
		"account_hash": schwabAcct.AccountHash,
		"symbol":       "AAPL",
		"side":         "BUY",
		"order_mode":   "SHARES",
		"quantity":     0.5,
		"order_type":   "LIMIT",
		"price":        200.0,
	})
	recBadS := httptest.NewRecorder()
	h.ServeHTTP(recBadS, httptest.NewRequest(http.MethodPost, "/api/v1/trade/preview", bytes.NewReader(badSchwab)))
	if recBadS.Code != 400 {
		t.Fatalf("schwab fractional order must fail 400, got %d: %s", recBadS.Code, recBadS.Body.String())
	}

	// IBKR accepts fractional 0.25 MARKET buy and records fill in ledger
	goodIBKR, _ := json.Marshal(map[string]any{
		"account_hash": ibkrAcct.AccountHash,
		"symbol":       "NVDA",
		"side":         "BUY",
		"order_mode":   "SHARES",
		"quantity":     0.25,
		"order_type":   "MARKET",
		"session":      "NORMAL",
		"duration":     "DAY",
	})
	recPI := httptest.NewRecorder()
	h.ServeHTTP(recPI, httptest.NewRequest(http.MethodPost, "/api/v1/trade/preview", bytes.NewReader(goodIBKR)))
	if recPI.Code != 200 {
		t.Fatalf("ibkr fractional preview expected 200, got %d: %s", recPI.Code, recPI.Body.String())
	}
	var prevRes struct {
		Data struct {
			PreviewToken    string  `json:"preview_token"`
			EstimatedShares float64 `json:"estimated_shares"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recPI.Body.Bytes(), &prevRes)
	subIBKR, _ := json.Marshal(map[string]any{
		"account_hash":    ibkrAcct.AccountHash,
		"symbol":          "NVDA",
		"side":            "BUY",
		"order_mode":      "SHARES",
		"quantity":        0.25,
		"order_type":      "MARKET",
		"session":         "NORMAL",
		"duration":        "DAY",
		"preview_token":   prevRes.Data.PreviewToken,
		"idempotency_key": "idem-ibkr-frac-0001",
	})
	recSI := httptest.NewRecorder()
	h.ServeHTTP(recSI, httptest.NewRequest(http.MethodPost, "/api/v1/trade/orders", bytes.NewReader(subIBKR)))
	if recSI.Code != 201 || !strings.Contains(recSI.Body.String(), `"status":"FILLED"`) {
		t.Fatalf("ibkr fractional MARKET buy failed: %d %s", recSI.Code, recSI.Body.String())
	}

	// 3. IBKR SELL preview includes HIFO tax-lot matching impact
	sellIBKR, _ := json.Marshal(map[string]any{
		"account_hash": ibkrAcct.AccountHash,
		"symbol":       "NVDA",
		"side":         "SELL",
		"order_mode":   "SHARES",
		"quantity":     2.5,
		"order_type":   "LIMIT",
		"price":        150.0,
	})
	recSellP := httptest.NewRecorder()
	h.ServeHTTP(recSellP, httptest.NewRequest(http.MethodPost, "/api/v1/trade/preview", bytes.NewReader(sellIBKR)))
	if recSellP.Code != 200 || !strings.Contains(recSellP.Body.String(), `"hifo_preview"`) {
		t.Fatalf("ibkr SELL preview expected hifo_preview, got %d: %s", recSellP.Code, recSellP.Body.String())
	}

	// 4. Verify Ledger, Research, Radar, Watchlist, Pulse endpoints
	endpoints := []string{
		"/api/v1/benchmarks/pulse",
		"/api/v1/ledger/summary?method=hifo",
		"/api/v1/ledger/tax-lots?method=hifo",
		"/api/v1/ledger/transactions",
		"/api/v1/ledger/dividends",
		"/api/v1/research/NVDA/overview",
		"/api/v1/research/NVDA/financials",
		"/api/v1/research/NVDA/smart-money",
		"/api/v1/research/NVDA/signals",
		"/api/v1/research/NVDA/order-book",
		"/api/v1/research/NVDA/news",
		"/api/v1/research/NVDA/executions",
		"/api/v1/radar/feed",
		"/api/v1/watchlist/us",
	}
	for _, ep := range endpoints {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, ep, nil))
		if rec.Code != 200 {
			t.Fatalf("endpoint %s returned %d: %s", ep, rec.Code, rec.Body.String())
		}
	}

	// 5. SSE /api/v1/stream bypasses gzip even when Accept-Encoding: gzip is sent!
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Millisecond)
	defer cancel()
	reqSSE := httptest.NewRequest(http.MethodGet, "/api/v1/stream", nil).WithContext(ctx)
	reqSSE.Header.Set("Accept-Encoding", "gzip")
	recSSE := httptest.NewRecorder()
	h.ServeHTTP(recSSE, reqSSE)
	if recSSE.Header().Get("Content-Encoding") == "gzip" {
		t.Fatalf("SSE stream MUST bypass gzip compression")
	}
	if !strings.Contains(recSSE.Header().Get("Content-Type"), "text/event-stream") {
		t.Fatalf("unexpected SSE content-type: %s", recSSE.Header().Get("Content-Type"))
	}
	if !strings.Contains(recSSE.Body.String(), "event: pulse") {
		t.Fatalf("expected initial pulse SSE event, got: %s", recSSE.Body.String())
	}
}

func TestChineseAndFuzzySymbolSearch(t *testing.T) {
	h, _, _ := buildTestServer(t, true, true)

	checkTop := func(q, wantSym string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/search?q="+url.QueryEscape(q)+"&limit=8", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != 200 {
			t.Fatalf("search %q status=%d body=%s", q, rec.Code, rec.Body.String())
		}
		var env struct {
			OK   bool `json:"ok"`
			Data struct {
				Items []domain.SearchResult `json:"items"`
			} `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil || !env.OK {
			t.Fatalf("bad search envelope for %q: %s", q, rec.Body.String())
		}
		if len(env.Data.Items) == 0 {
			t.Fatalf("search %q returned 0 items", q)
		}
		if env.Data.Items[0].Symbol != wantSym {
			t.Fatalf("search %q top=%s (%s), want %s", q, env.Data.Items[0].Symbol, env.Data.Items[0].CNName, wantSym)
		}
	}

	checkTop("爱奇艺", "IQ")
	checkTop("aiqiyi", "IQ")
	checkTop("aqy", "IQ")
	checkTop("爱艺", "IQ")
	checkTop("nvida", "NVDA")
	checkTop("b站", "BILI")
	checkTop("英伟达", "NVDA")
}

func TestSecurityHardeningDemoIsolationSSRFAndPathTraversal(t *testing.T) {
	h, _, _ := buildTestServer(t, true, false)

	// 1. Demo mode klines for non-DemoUniverse ticker must return synthetic "demo" bars without external API dependency
	recK := httptest.NewRecorder()
	h.ServeHTTP(recK, httptest.NewRequest(http.MethodGet, "/api/v1/klines?symbol=ZZZZ&ktype=2&num=30", nil))
	if recK.Code != 200 || !strings.Contains(recK.Body.String(), `"source":"demo"`) {
		t.Fatalf("demo non-universe klines should return synthetic demo bars, got %d: %s", recK.Code, recK.Body.String())
	}

	// 2. Path traversal & dotfile access on /static/download/ must NEVER serve files (404 or cleaned redirect)
	for _, badPath := range []string{
		"/static/download/..%2fconfig.yaml",
		"/static/download/%2e%2e/%2e%2e/go.mod",
		"/static/download/.env",
	} {
		recP := httptest.NewRecorder()
		h.ServeHTTP(recP, httptest.NewRequest(http.MethodGet, badPath, nil))
		if recP.Code == 200 || strings.Contains(recP.Body.String(), "module folio") {
			t.Fatalf("path traversal %s leaked response: code=%d body=%s", badPath, recP.Code, recP.Body.String())
		}
	}
	// Go ServeMux redirects raw /../ paths before handler; verify neither direct nor redirected serves go.mod
	recTrav := httptest.NewRecorder()
	h.ServeHTTP(recTrav, httptest.NewRequest(http.MethodGet, "/static/download/../../go.mod", nil))
	if recTrav.Code == 200 || strings.Contains(recTrav.Body.String(), "module folio") {
		t.Fatalf("raw path traversal leaked go.mod: code=%d", recTrav.Code)
	}

	// 3. Hardened CSP headers must include object-src 'none' and frame-src 'none'
	recCSP := httptest.NewRecorder()
	h.ServeHTTP(recCSP, httptest.NewRequest(http.MethodGet, "/api/v1/health", nil))
	csp := recCSP.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "object-src 'none'") || !strings.Contains(csp, "frame-src 'none'") {
		t.Fatalf("CSP missing strict object-src/frame-src: %s", csp)
	}

	// 4. Alert webhook SSRF attempt (authenticated owner) must be rejected with 400
	hOwner, _, _ := buildTestServer(t, false, true)
	ssrfAlert := `{"symbol":"NVDA","kind":"PRICE_ABOVE","threshold":100,"channel":"webhook","webhook_url":"http://169.254.169.254/latest/meta-data/","enabled":true}`
	recSSRF := httptest.NewRecorder()
	hOwner.ServeHTTP(recSSRF, httptest.NewRequest(http.MethodPost, "/api/v1/alerts", bytes.NewBufferString(ssrfAlert)))
	if recSSRF.Code != 400 {
		t.Fatalf("SSRF webhook alert expected 400, got %d: %s", recSSRF.Code, recSSRF.Body.String())
	}
}

func TestKlinesEndDateParameterValidationAndAnchoring(t *testing.T) {
	h, _, _ := buildTestServer(t, true, false)

	// Valid historical end date anchors returned bars on or before 2025-12-31
	recOK := httptest.NewRecorder()
	h.ServeHTTP(recOK, httptest.NewRequest(http.MethodGet, "/api/v1/klines?symbol=NVDA&ktype=2&num=40&end=2025-12-31", nil))
	if recOK.Code != 200 {
		t.Fatalf("expected 200 for valid klines end date, got %d: %s", recOK.Code, recOK.Body.String())
	}
	var env struct {
		OK   bool `json:"ok"`
		Data struct {
			Bars []struct {
				T int64 `json:"t"`
			} `json:"bars"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recOK.Body.Bytes(), &env); err != nil || !env.OK || len(env.Data.Bars) != 40 {
		t.Fatalf("expected 40 bars anchored at end=2025-12-31, got ok=%v len=%d err=%v", env.OK, len(env.Data.Bars), err)
	}
	cutoff := int64(1767225599) // 2025-12-31T23:59:59Z
	lastT := env.Data.Bars[len(env.Data.Bars)-1].T
	if lastT > cutoff {
		t.Fatalf("expected last bar timestamp <= %d (2025-12-31), got %d", cutoff, lastT)
	}

	// Malformed end date returns 400 invalid_end_date
	recBad := httptest.NewRecorder()
	h.ServeHTTP(recBad, httptest.NewRequest(http.MethodGet, "/api/v1/klines?symbol=NVDA&ktype=2&end=2025-99-99", nil))
	if recBad.Code != 400 || !strings.Contains(recBad.Body.String(), "invalid_end_date") {
		t.Fatalf("expected 400 invalid_end_date, got %d: %s", recBad.Code, recBad.Body.String())
	}

	// Full history mode (all=1 / omitted num) returns multi-year series (> 370 bars) and supports monthly ktype=4
	recAll := httptest.NewRecorder()
	h.ServeHTTP(recAll, httptest.NewRequest(http.MethodGet, "/api/v1/klines?symbol=NVDA&ktype=2&all=1", nil))
	if recAll.Code != 200 {
		t.Fatalf("expected 200 for all=1 klines, got %d: %s", recAll.Code, recAll.Body.String())
	}
	var envAll struct {
		OK   bool `json:"ok"`
		Data struct {
			Bars []struct {
				T int64 `json:"t"`
			} `json:"bars"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recAll.Body.Bytes(), &envAll); err != nil || !envAll.OK || len(envAll.Data.Bars) <= 370 {
		t.Fatalf("expected > 370 full-history daily bars for all=1, got ok=%v len=%d err=%v", envAll.OK, len(envAll.Data.Bars), err)
	}

	for _, kt := range []string{"4", "11", "5"} {
		recPer := httptest.NewRecorder()
		h.ServeHTTP(recPer, httptest.NewRequest(http.MethodGet, "/api/v1/klines?symbol=NVDA&ktype="+kt+"&all=1", nil))
		if recPer.Code != 200 {
			t.Fatalf("expected 200 for ktype=%s, got %d: %s", kt, recPer.Code, recPer.Body.String())
		}
	}

	// Malformed start date returns 400 invalid_start_date
	recBadStart := httptest.NewRecorder()
	h.ServeHTTP(recBadStart, httptest.NewRequest(http.MethodGet, "/api/v1/klines?symbol=NVDA&ktype=2&start=bad-date", nil))
	if recBadStart.Code != 400 || !strings.Contains(recBadStart.Body.String(), "invalid_start_date") {
		t.Fatalf("expected 400 invalid_start_date, got %d: %s", recBadStart.Code, recBadStart.Body.String())
	}
}

func TestSchwabWebOAuthStartCompleteAndKeepalive(t *testing.T) {
	schwabSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/oauth/token" {
			_ = r.ParseForm()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"access_token":  "schwab-access-new",
				"refresh_token": "schwab-refresh-new",
				"expires_in":    1800,
				"scope":         "api",
				"token_type":    "Bearer",
			})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{})
	}))
	defer schwabSrv.Close()

	cfg := config.Default()
	cfg.Schwab.Enabled = true
	cfg.Schwab.Mode = "api"
	cfg.Schwab.BaseURL = schwabSrv.URL
	cfg.Schwab.ClientID = "test-client"
	cfg.Schwab.ClientSecret = "test-secret"
	cfg.Schwab.RedirectURI = "https://127.0.0.1:8443/callback"
	cfgMgr := config.NewManager(cfg, false)
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	clock := domain.NewMarketClock()
	keys := security.NewEphemeralKeyRing()
	schwabCli := schwab.NewClient(cfgMgr, store, keys)
	ibkrCli := ibkr.NewClient(cfgMgr)
	moomooCli := moomoo.NewRestClient(cfgMgr)
	registry := broker.NewRegistry(schwabCli, ibkrCli)
	hub := stream.NewHub()
	authSvc := auth.NewService(cfgMgr, store)
	demoSvc := demo.NewService(cfgMgr, clock, moomooCli)
	quoteSvc := quotes.NewService(cfgMgr, store, clock, moomooCli, schwabCli, hub)
	insightSv := insights.NewService(cfgMgr, store, clock, moomooCli, schwabCli)
	ledgerSvc := ledger.NewService(cfgMgr, store, clock, registry)
	engine := syncengine.NewEngine(cfgMgr, store, clock, registry, schwabCli, moomooCli, quoteSvc, insightSv, ledgerSvc, hub)
	tradeSvc := trading.NewService(cfgMgr, store, registry, schwabCli, quoteSvc, engine, ledgerSvc, hub)
	srv := httpapi.NewServer(cfgMgr, store, clock, registry, authSvc, demoSvc, quoteSvc, insightSv, ledgerSvc, hub, engine, tradeSvc, nil, schwabCli)
	h := srv.Handler()

	// 1. Start OAuth flow -> returns auth_url, CSRF state, and is_loopback_callback=true
	recStart := httptest.NewRecorder()
	h.ServeHTTP(recStart, httptest.NewRequest(http.MethodPost, "/api/v1/schwab/oauth/start", nil))
	if recStart.Code != 200 {
		t.Fatalf("schwab oauth start expected 200, got %d: %s", recStart.Code, recStart.Body.String())
	}
	var startEnv struct {
		OK   bool `json:"ok"`
		Data struct {
			AuthURL            string `json:"auth_url"`
			State              string `json:"state"`
			RedirectURI        string `json:"redirect_uri"`
			IsLoopbackCallback bool   `json:"is_loopback_callback"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recStart.Body.Bytes(), &startEnv); err != nil || !startEnv.OK {
		t.Fatalf("parse start response: %v body=%s", err, recStart.Body.String())
	}
	if !startEnv.Data.IsLoopbackCallback || startEnv.Data.State == "" || !strings.Contains(startEnv.Data.AuthURL, "state="+startEnv.Data.State) {
		t.Fatalf("unexpected start payload: %+v", startEnv.Data)
	}

	// 2. Reject mismatched state cleanly
	badBody, _ := json.Marshal(map[string]string{
		"callback_input": "https://127.0.0.1:8443/callback?code=AUTH123&state=wrong-state",
		"state":          startEnv.Data.State,
	})
	recBad := httptest.NewRecorder()
	h.ServeHTTP(recBad, httptest.NewRequest(http.MethodPost, "/api/v1/schwab/oauth/complete", bytes.NewReader(badBody)))
	if recBad.Code != 400 || !strings.Contains(recBad.Body.String(), "state_mismatch") {
		t.Fatalf("expected 400 state_mismatch, got %d: %s", recBad.Code, recBad.Body.String())
	}

	// 3. Complete OAuth with full pasted loopback callback URL -> exchanges code & persists encrypted tokens
	okBody, _ := json.Marshal(map[string]string{
		"callback_input": "https://127.0.0.1:8443/callback?code=AUTH123&session=abc&state=" + startEnv.Data.State,
		"state":          startEnv.Data.State,
	})
	recComplete := httptest.NewRecorder()
	h.ServeHTTP(recComplete, httptest.NewRequest(http.MethodPost, "/api/v1/schwab/oauth/complete", bytes.NewReader(okBody)))
	if recComplete.Code != 200 || !strings.Contains(recComplete.Body.String(), `"refresh_valid":true`) {
		t.Fatalf("schwab oauth complete expected 200 with refresh_valid=true, got %d: %s", recComplete.Code, recComplete.Body.String())
	}

	// 4. Manual keepalive succeeds with persisted token
	recKA := httptest.NewRecorder()
	h.ServeHTTP(recKA, httptest.NewRequest(http.MethodPost, "/api/v1/schwab/keepalive", nil))
	if recKA.Code != 200 || !strings.Contains(recKA.Body.String(), `"access_valid":true`) {
		t.Fatalf("schwab keepalive expected 200 with access_valid=true, got %d: %s", recKA.Code, recKA.Body.String())
	}
}

func TestBootstrapAndETagConditionalCaching(t *testing.T) {
	h, _, _ := buildTestServer(t, true, true)

	// 1. Demo visitor bootstrap coalesces session + state + workspace_layout + default 1M equity_curve in 1 RTT
	recBoot := httptest.NewRecorder()
	h.ServeHTTP(recBoot, httptest.NewRequest(http.MethodGet, "/api/v1/bootstrap?slim=1&curve_range=1m&curve_benchmark=SPY", nil))
	if recBoot.Code != 200 {
		t.Fatalf("bootstrap expected 200, got %d: %s", recBoot.Code, recBoot.Body.String())
	}
	if cc := recBoot.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Fatalf("bootstrap must remain no-store, got %q", cc)
	}
	var bootEnv struct {
		OK   bool `json:"ok"`
		Data struct {
			Session         map[string]any `json:"session"`
			State           map[string]any `json:"state"`
			WorkspaceLayout map[string]any `json:"workspace_layout"`
			EquityCurve     struct {
				Range     string `json:"range"`
				Benchmark string `json:"benchmark"`
				Rows      []any  `json:"rows"`
			} `json:"equity_curve"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recBoot.Body.Bytes(), &bootEnv); err != nil || !bootEnv.OK {
		t.Fatalf("unmarshal bootstrap failed: %v", err)
	}
	if bootEnv.Data.Session["mode"] != "demo" || bootEnv.Data.State == nil || bootEnv.Data.WorkspaceLayout == nil {
		t.Fatalf("unexpected demo bootstrap payload: %+v", bootEnv.Data)
	}
	if bootEnv.Data.EquityCurve.Range != "1m" || bootEnv.Data.EquityCurve.Benchmark != "SPY" || len(bootEnv.Data.EquityCurve.Rows) < 2 {
		t.Fatalf("expected bundled 1m SPY equity_curve in bootstrap, got %+v", bootEnv.Data.EquityCurve)
	}

	// 2. Expired cookie on bootstrap MUST NOT leak demo state
	reqExp := httptest.NewRequest(http.MethodGet, "/api/v1/bootstrap", nil)
	reqExp.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "expired-token"})
	recExp := httptest.NewRecorder()
	h.ServeHTTP(recExp, reqExp)
	if recExp.Code != 200 {
		t.Fatalf("expired bootstrap expected 200 session status, got %d", recExp.Code)
	}
	var expEnv struct {
		Data struct {
			Session map[string]any `json:"session"`
			State   map[string]any `json:"state"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recExp.Body.Bytes(), &expEnv)
	if expEnv.Data.Session["mode"] != "expired" || expEnv.Data.State != nil {
		t.Fatalf("expired bootstrap must return mode=expired and state=nil, got %+v", expEnv.Data)
	}

	// 3. Cacheable read endpoint emits private ETag and returns 304 Not Modified on matching If-None-Match
	rec1 := httptest.NewRecorder()
	h.ServeHTTP(rec1, httptest.NewRequest(http.MethodGet, "/api/v1/equity-curve?range=1m", nil))
	if rec1.Code != 200 {
		t.Fatalf("equity-curve expected 200, got %d", rec1.Code)
	}
	etag := rec1.Header().Get("ETag")
	if etag == "" {
		t.Fatal("expected ETag on /api/v1/equity-curve")
	}
	if cc := rec1.Header().Get("Cache-Control"); cc != "private, no-cache" {
		t.Fatalf("expected Cache-Control: private, no-cache, got %q", cc)
	}

	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/equity-curve?range=1m", nil)
	req2.Header.Set("If-None-Match", etag)
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified on matching ETag, got %d", rec2.Code)
	}
	if rec2.Body.Len() != 0 {
		t.Fatalf("expected 0-byte body on 304, got %d bytes", rec2.Body.Len())
	}
}

func TestUnificationContracts(t *testing.T) {
	h, _, _ := buildTestServer(t, true, true)

	// 1. Demo /api/v1/state exposes complete status.trading and status.moomoo fields
	recState := httptest.NewRecorder()
	h.ServeHTTP(recState, httptest.NewRequest(http.MethodGet, "/api/v1/state", nil))
	if recState.Code != http.StatusOK {
		t.Fatalf("demo /api/v1/state expected 200, got %d", recState.Code)
	}
	var stateEnv struct {
		OK   bool `json:"ok"`
		Data struct {
			Status struct {
				Moomoo  map[string]any `json:"moomoo"`
				Trading map[string]any `json:"trading"`
			} `json:"status"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recState.Body.Bytes(), &stateEnv); err != nil {
		t.Fatalf("unmarshal state failed: %v", err)
	}
	for _, key := range []string{"manage_mode", "prune_scope"} {
		if _, ok := stateEnv.Data.Status.Moomoo[key]; !ok {
			t.Fatalf("demo status.moomoo missing field %q: %+v", key, stateEnv.Data.Status.Moomoo)
		}
	}
	for _, key := range []string{"live", "dry_run", "mock", "require_preview", "max_order_notional"} {
		if _, ok := stateEnv.Data.Status.Trading[key]; !ok {
			t.Fatalf("demo status.trading missing field %q: %+v", key, stateEnv.Data.Status.Trading)
		}
	}

	// 2. Invalid equity-curve range normalizes to "1m"
	recInvalid := httptest.NewRecorder()
	h.ServeHTTP(recInvalid, httptest.NewRequest(http.MethodGet, "/api/v1/equity-curve?range=INVALID_RANGE", nil))
	if recInvalid.Code != http.StatusOK {
		t.Fatalf("expected 200 on invalid equity-curve range, got %d", recInvalid.Code)
	}
	var curveEnv struct {
		Data struct {
			Range string `json:"range"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recInvalid.Body.Bytes(), &curveEnv); err != nil {
		t.Fatalf("unmarshal equity-curve failed: %v", err)
	}
	if curveEnv.Data.Range != "1m" {
		t.Fatalf("expected normalized range=1m, got %q", curveEnv.Data.Range)
	}

	// 3. refresh=1 writes back to respCache so subsequent request hits cache + supports multi-value/weak If-None-Match
	recRefresh := httptest.NewRecorder()
	h.ServeHTTP(recRefresh, httptest.NewRequest(http.MethodGet, "/api/v1/equity-curve?range=3m&refresh=1", nil))
	if recRefresh.Code != http.StatusOK {
		t.Fatalf("expected 200 on refresh=1, got %d", recRefresh.Code)
	}
	recWarm := httptest.NewRecorder()
	h.ServeHTTP(recWarm, httptest.NewRequest(http.MethodGet, "/api/v1/equity-curve?range=3m", nil))
	if recWarm.Code != http.StatusOK {
		t.Fatalf("expected 200 on warm cache hit, got %d", recWarm.Code)
	}
	etag := recWarm.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected ETag header from warm respCache populated by refresh=1")
	}

	strongTag := strings.TrimPrefix(etag, "W/")
	reqCond := httptest.NewRequest(http.MethodGet, "/api/v1/equity-curve?range=3m", nil)
	reqCond.Header.Set("If-None-Match", `"unrelated-tag", `+strongTag)
	recCond := httptest.NewRecorder()
	h.ServeHTTP(recCond, reqCond)
	if recCond.Code != http.StatusNotModified {
		t.Fatalf("expected 304 on weak/multi-value If-None-Match, got %d", recCond.Code)
	}
}
