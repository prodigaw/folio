package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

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

func buildMCPTestServer(t *testing.T, enabled bool, token string) http.Handler {
	t.Helper()
	cfg := config.Default()
	cfg.Web.PublicDemo = true
	h, err := security.HashPassword("test-pass-123")
	if err != nil {
		t.Fatal(err)
	}
	cfg.Web.AuthUser = "owner"
	cfg.Web.AuthPasswordHash = h
	cfg.MCP.Enabled = enabled
	cfg.MCP.ReadOnlyToken = token

	cfgMgr := config.NewManager(cfg, true)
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

	engine.FullSync(context.Background(), "test-mcp")

	srv := httpapi.NewServer(cfgMgr, store, clock, registry, authSvc, demoSvc, quoteSvc, insightSv, ledgerSvc, hub, engine, tradeSvc, sched, schwabCli)
	return srv.Handler()
}

func TestMCPEndpointAuthAndReadOnlyTools(t *testing.T) {
	// 1. Disabled MCP returns 404
	hDisabled := buildMCPTestServer(t, false, "secret-token")
	recDis := httptest.NewRecorder()
	reqDis := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"initialize"}`))
	reqDis.Header.Set("Authorization", "Bearer secret-token")
	hDisabled.ServeHTTP(recDis, reqDis)
	if recDis.Code != http.StatusNotFound {
		t.Fatalf("disabled /mcp expected 404, got %d: %s", recDis.Code, recDis.Body.String())
	}

	const validToken = "folio-ro-token-9f8e7d6c5b4a"
	h := buildMCPTestServer(t, true, validToken)

	// 2. Missing or wrong token returns 401
	for _, hdr := range []string{"", "Bearer wrong-token"} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
		if hdr != "" {
			req.Header.Set("Authorization", hdr)
		}
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("unauthorized /mcp (%q) expected 401, got %d", hdr, rec.Code)
		}
	}

	// 3. MCP read-only token MUST NOT work on owner write endpoints
	recWrite := httptest.NewRecorder()
	reqWrite := httptest.NewRequest(http.MethodPost, "/api/v1/sync", bytes.NewBufferString(`{"what":"full"}`))
	reqWrite.Header.Set("Authorization", "Bearer "+validToken)
	h.ServeHTTP(recWrite, reqWrite)
	if recWrite.Code != http.StatusUnauthorized {
		t.Fatalf("MCP token must be rejected by /api/v1/sync with 401, got %d", recWrite.Code)
	}

	callMCP := func(body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewBufferString(body))
		req.Header.Set("Authorization", "Bearer "+validToken)
		req.Header.Set("Content-Type", "application/json")
		h.ServeHTTP(rec, req)
		return rec
	}

	// 4. initialize
	recInit := callMCP(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}`)
	if recInit.Code != http.StatusOK {
		t.Fatalf("initialize expected 200, got %d: %s", recInit.Code, recInit.Body.String())
	}
	var initResp struct {
		Result struct {
			ProtocolVersion string `json:"protocolVersion"`
			ServerInfo      struct {
				Name string `json:"name"`
			} `json:"serverInfo"`
		} `json:"result"`
	}
	if err := json.Unmarshal(recInit.Body.Bytes(), &initResp); err != nil {
		t.Fatalf("unmarshal initialize: %v", err)
	}
	if initResp.Result.ProtocolVersion != "2025-03-26" || initResp.Result.ServerInfo.Name != "folio-workstation" {
		t.Fatalf("unexpected initialize result: %+v", initResp.Result)
	}

	// 5. notifications/initialized -> 202 Accepted
	recNotif := callMCP(`{"jsonrpc":"2.0","method":"notifications/initialized"}`)
	if recNotif.Code != http.StatusAccepted {
		t.Fatalf("notification expected 202, got %d", recNotif.Code)
	}

	// 6. tools/list
	recList := callMCP(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)
	if recList.Code != http.StatusOK {
		t.Fatalf("tools/list expected 200, got %d", recList.Code)
	}
	var listResp struct {
		Result struct {
			Tools []struct {
				Name string `json:"name"`
			} `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(recList.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("unmarshal tools/list: %v", err)
	}
	if len(listResp.Result.Tools) != 8 {
		t.Fatalf("expected 8 tools, got %d", len(listResp.Result.Tools))
	}

	// 7. tools/call -> all 8 read-only tools (including full portfolio snapshot with all holdings)
	toolCalls := []string{
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_full_portfolio_snapshot","arguments":{"include_tax_lots":true}}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"get_today_asset_summary","arguments":{}}}`,
		`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"get_holdings","arguments":{"sort_by":"day_change","include_tax_lots":true}}}`,
		`{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"get_daily_briefing","arguments":{}}}`,
		`{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"get_portfolio_xray","arguments":{}}}`,
		`{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"get_symbol_research","arguments":{"symbol":"NVDA"}}}`,
		`{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"get_tax_lots_and_wash_sale","arguments":{"method":"hifo"}}}`,
		`{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"get_dividends_and_ledger","arguments":{"days":180,"limit":20}}}`,
	}
	for _, tc := range toolCalls {
		rec := callMCP(tc)
		if rec.Code != http.StatusOK {
			t.Fatalf("tool call %s expected 200, got %d: %s", tc, rec.Code, rec.Body.String())
		}
		var resp struct {
			Error  any `json:"error"`
			Result struct {
				IsError bool `json:"isError"`
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"result"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal tool call: %v", err)
		}
		if resp.Error != nil || resp.Result.IsError || len(resp.Result.Content) == 0 || resp.Result.Content[0].Text == "" {
			t.Fatalf("tool call failed: %s -> %s", tc, rec.Body.String())
		}
	}

	// 8. GET /mcp -> 405, DELETE /mcp -> 204
	recGet := httptest.NewRecorder()
	reqGet := httptest.NewRequest(http.MethodGet, "/mcp", nil)
	reqGet.Header.Set("Authorization", "Bearer "+validToken)
	h.ServeHTTP(recGet, reqGet)
	if recGet.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET /mcp expected 405, got %d", recGet.Code)
	}

	recDel := httptest.NewRecorder()
	reqDel := httptest.NewRequest(http.MethodDelete, "/mcp", nil)
	reqDel.Header.Set("Authorization", "Bearer "+validToken)
	h.ServeHTTP(recDel, reqDel)
	if recDel.Code != http.StatusNoContent {
		t.Fatalf("DELETE /mcp expected 204, got %d", recDel.Code)
	}

	// 9. Oversized JSON-RPC batch (>16) must be rejected with 400
	batch := make([]map[string]any, 20)
	for i := range batch {
		batch[i] = map[string]any{"jsonrpc": "2.0", "id": i + 1, "method": "ping"}
	}
	batchRaw, _ := json.Marshal(batch)
	recBatch := callMCP(string(batchRaw))
	if recBatch.Code != http.StatusBadRequest {
		t.Fatalf("oversized MCP batch expected 400, got %d: %s", recBatch.Code, recBatch.Body.String())
	}

	// 10. Repeated invalid MCP Bearer attempts trigger 429 rate limiting
	hRL := buildMCPTestServer(t, true, validToken)
	for i := 0; i < 10; i++ {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
		req.RemoteAddr = "198.51.100.42:50000"
		req.Header.Set("Authorization", "Bearer wrong-token")
		hRL.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d expected 401, got %d", i+1, rec.Code)
		}
	}
	rec429 := httptest.NewRecorder()
	req429 := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	req429.RemoteAddr = "198.51.100.42:50000"
	req429.Header.Set("Authorization", "Bearer wrong-token")
	hRL.ServeHTTP(rec429, req429)
	if rec429.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 after 10 invalid MCP attempts, got %d: %s", rec429.Code, rec429.Body.String())
	}

	// 11. Protocol version negotiation falls back to default for unsupported version; notifications without id return 202.
	recProto := callMCP(`{"jsonrpc":"2.0","id":21,"method":"initialize","params":{"protocolVersion":"9999-99-99"}}`)
	if recProto.Code != http.StatusOK || !strings.Contains(recProto.Body.String(), `"protocolVersion":"2025-03-26"`) {
		t.Fatalf("expected unsupported protocolVersion to negotiate to 2025-03-26, got %d %s", recProto.Code, recProto.Body.String())
	}
	recSilent := callMCP(`{"jsonrpc":"2.0","method":"tools/list"}`)
	if recSilent.Code != http.StatusAccepted || recSilent.Body.Len() != 0 {
		t.Fatalf("notification without id must return 202 empty body, got %d %q", recSilent.Code, recSilent.Body.String())
	}

	// 12. Explicit 0% tax rate (e.g. NRA US capital gains) is accepted; out-of-range rate is rejected cleanly.
	recZeroTax := callMCP(`{"jsonrpc":"2.0","id":22,"method":"tools/call","params":{"name":"get_tax_lots_and_wash_sale","arguments":{"short_term_rate_pct":0,"long_term_rate_pct":0}}}`)
	if recZeroTax.Code != http.StatusOK || !strings.Contains(recZeroTax.Body.String(), `"isError":false`) {
		t.Fatalf("expected 0%% tax rates to succeed, got %d %s", recZeroTax.Code, recZeroTax.Body.String())
	}
	recBadTax := callMCP(`{"jsonrpc":"2.0","id":23,"method":"tools/call","params":{"name":"get_tax_lots_and_wash_sale","arguments":{"short_term_rate_pct":99}}}`)
	if recBadTax.Code != http.StatusOK || !strings.Contains(recBadTax.Body.String(), `"isError":true`) {
		t.Fatalf("expected out-of-range short_term_rate_pct=99 to return isError=true, got %d %s", recBadTax.Code, recBadTax.Body.String())
	}

	// 13. Oversized JSON request body on authenticated endpoints returns 413 Payload Too Large.
	cookie := loginOwnerCookie(t, h)
	recBig := httptest.NewRecorder()
	bigBody := `{"name":"` + strings.Repeat("a", 20*1024) + `"}`
	reqBig := httptest.NewRequest(http.MethodPost, "/api/v1/ai/tokens", bytes.NewBufferString(bigBody))
	reqBig.Header.Set("Content-Type", "application/json")
	reqBig.Header.Set("X-Requested-With", "Folio")
	reqBig.AddCookie(cookie)
	h.ServeHTTP(recBig, reqBig)
	if recBig.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized POST /api/v1/ai/tokens expected 413, got %d: %s", recBig.Code, recBig.Body.String())
	}
}
