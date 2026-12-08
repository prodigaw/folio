package httpapi_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func loginOwnerCookie(t *testing.T, h http.Handler) *http.Cookie {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewBufferString(`{"username":"owner","password":"test-pass-123"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Requested-With", "Folio")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("owner login failed: %d %s", rec.Code, rec.Body.String())
	}
	for _, c := range rec.Result().Cookies() {
		if c.Name == "folio_session" {
			return c
		}
	}
	t.Fatalf("missing folio_session cookie after login")
	return nil
}

func TestAIPublicDiscoveryDocs(t *testing.T) {
	h := buildMCPTestServer(t, false, "")

	// 1. /llms.txt is publicly readable without credentials and advertises MCP + REST + OpenAPI
	recLLMs := httptest.NewRecorder()
	reqLLMs := httptest.NewRequest(http.MethodGet, "https://folio.example.com/llms.txt", nil)
	h.ServeHTTP(recLLMs, reqLLMs)
	if recLLMs.Code != http.StatusOK {
		t.Fatalf("GET /llms.txt expected 200, got %d", recLLMs.Code)
	}
	llmsBody := recLLMs.Body.String()
	for _, want := range []string{
		"https://folio.example.com/mcp",
		"https://folio.example.com/api/ai/v1/openapi.json",
		"/api/ai/v1/snapshot",
		"/api/ai/v1/holdings",
		"get_full_portfolio_snapshot",
	} {
		if !strings.Contains(llmsBody, want) {
			t.Fatalf("/llms.txt missing %q", want)
		}
	}

	// 2. /api/ai/v1/openapi.json returns valid OpenAPI 3.1.0 spec with BearerAuth and all 8 endpoints
	// Even behind Cloudflare Flexible SSL (X-Forwarded-Proto: http + CF-Visitor: {"scheme":"https"}),
	// the advertised public server URL MUST use https://
	recOAI := httptest.NewRecorder()
	reqOAI := httptest.NewRequest(http.MethodGet, "http://folio.example.com/api/ai/v1/openapi.json", nil)
	reqOAI.RemoteAddr = "127.0.0.1:54321"
	reqOAI.Header.Set("X-Forwarded-Proto", "http")
	reqOAI.Header.Set("CF-Visitor", `{"scheme":"https"}`)
	h.ServeHTTP(recOAI, reqOAI)
	if recOAI.Code != http.StatusOK {
		t.Fatalf("GET /api/ai/v1/openapi.json expected 200, got %d", recOAI.Code)
	}
	var spec struct {
		OpenAPI string                    `json:"openapi"`
		Servers []struct{ URL string }    `json:"servers"`
		Paths   map[string]map[string]any `json:"paths"`
	}
	if err := json.Unmarshal(recOAI.Body.Bytes(), &spec); err != nil {
		t.Fatalf("unmarshal openapi: %v", err)
	}
	if spec.OpenAPI != "3.1.0" || len(spec.Servers) == 0 || spec.Servers[0].URL != "https://folio.example.com" {
		t.Fatalf("unexpected openapi header: %+v", spec)
	}
	if len(spec.Paths) != 8 {
		t.Fatalf("expected 8 AI REST paths in OpenAPI, got %d", len(spec.Paths))
	}

	// 3. /api/ai/v1/catalog returns structured metadata
	recCat := httptest.NewRecorder()
	reqCat := httptest.NewRequest(http.MethodGet, "https://folio.example.com/api/ai/v1/catalog", nil)
	h.ServeHTTP(recCat, reqCat)
	if recCat.Code != http.StatusOK {
		t.Fatalf("GET /api/ai/v1/catalog expected 200, got %d", recCat.Code)
	}
}

func TestAITokenLifecycleRESTAndMCPIsolation(t *testing.T) {
	// Start with static config MCP disabled — DB-created token must dynamically enable both /mcp and /api/ai/v1/*
	h := buildMCPTestServer(t, false, "")

	// Before any token exists, /api/ai/v1/snapshot and /mcp return 404
	recOff := httptest.NewRecorder()
	h.ServeHTTP(recOff, httptest.NewRequest(http.MethodGet, "/api/ai/v1/snapshot", nil))
	if recOff.Code != http.StatusNotFound {
		t.Fatalf("disabled /api/ai/v1/snapshot expected 404, got %d", recOff.Code)
	}

	// Demo visitor can view AI overview & run demo playground, but CANNOT create tokens
	recDemoOv := httptest.NewRecorder()
	h.ServeHTTP(recDemoOv, httptest.NewRequest(http.MethodGet, "/api/v1/ai/overview", nil))
	if recDemoOv.Code != http.StatusOK {
		t.Fatalf("demo /api/v1/ai/overview expected 200, got %d", recDemoOv.Code)
	}
	var demoOv struct {
		OK   bool `json:"ok"`
		Data struct {
			IsDemo bool  `json:"is_demo"`
			Tokens []any `json:"tokens"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recDemoOv.Body.Bytes(), &demoOv)
	if !demoOv.OK || !demoOv.Data.IsDemo || len(demoOv.Data.Tokens) != 0 {
		t.Fatalf("unexpected demo overview: %+v", demoOv)
	}

	recDemoCreate := httptest.NewRecorder()
	reqDemoCreate := httptest.NewRequest(http.MethodPost, "/api/v1/ai/tokens", bytes.NewBufferString(`{"name":"demo-try"}`))
	reqDemoCreate.Header.Set("Content-Type", "application/json")
	reqDemoCreate.Header.Set("X-Requested-With", "Folio")
	h.ServeHTTP(recDemoCreate, reqDemoCreate)
	if recDemoCreate.Code != http.StatusUnauthorized {
		t.Fatalf("demo token creation must fail with 401, got %d", recDemoCreate.Code)
	}

	// Owner creates a revocable read-only AI token
	cookie := loginOwnerCookie(t, h)
	recCreate := httptest.NewRecorder()
	reqCreate := httptest.NewRequest(http.MethodPost, "/api/v1/ai/tokens", bytes.NewBufferString(`{"name":"Claude Desktop","expires_days":90}`))
	reqCreate.Header.Set("Content-Type", "application/json")
	reqCreate.Header.Set("X-Requested-With", "Folio")
	reqCreate.AddCookie(cookie)
	h.ServeHTTP(recCreate, reqCreate)
	if recCreate.Code != http.StatusCreated {
		t.Fatalf("create AI token expected 201, got %d: %s", recCreate.Code, recCreate.Body.String())
	}
	var created struct {
		OK   bool `json:"ok"`
		Data struct {
			Plaintext string `json:"plaintext_token"`
			Token     struct {
				ID          string `json:"id"`
				Name        string `json:"name"`
				TokenPrefix string `json:"token_prefix"`
				Active      bool   `json:"active"`
			} `json:"token"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recCreate.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal created token: %v", err)
	}
	if !strings.HasPrefix(created.Data.Plaintext, "flk_ro_") || !created.Data.Token.Active {
		t.Fatalf("unexpected created token: %+v", created.Data)
	}
	token := created.Data.Plaintext
	tokenID := created.Data.Token.ID

	// AI read-only token MUST be rejected by owner write endpoints
	recWrite := httptest.NewRecorder()
	reqWrite := httptest.NewRequest(http.MethodPost, "/api/v1/sync", bytes.NewBufferString(`{"what":"full"}`))
	reqWrite.Header.Set("Authorization", "Bearer "+token)
	h.ServeHTTP(recWrite, reqWrite)
	if recWrite.Code != http.StatusUnauthorized {
		t.Fatalf("AI read-only token must NOT access /api/v1/sync, got %d", recWrite.Code)
	}

	// Same token unlocks POST /mcp (Streamable HTTP MCP)
	recMCP := httptest.NewRecorder()
	reqMCP := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	reqMCP.Header.Set("Authorization", "Bearer "+token)
	h.ServeHTTP(recMCP, reqMCP)
	if recMCP.Code != http.StatusOK {
		t.Fatalf("DB AI token on /mcp expected 200, got %d: %s", recMCP.Code, recMCP.Body.String())
	}

	// All 8 read-only REST endpoints work with the DB token
	restEndpoints := []string{
		"/api/ai/v1/snapshot?include_tax_lots=1",
		"/api/ai/v1/summary",
		"/api/ai/v1/holdings?sort_by=weight&limit=20",
		"/api/ai/v1/briefing",
		"/api/ai/v1/xray",
		"/api/ai/v1/research/NVDA",
		"/api/ai/v1/tax-lots?method=hifo",
		"/api/ai/v1/dividends?days=90&limit=10",
	}
	for _, ep := range restEndpoints {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, ep, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s expected 200, got %d: %s", ep, rec.Code, rec.Body.String())
		}
		var env struct {
			OK   bool `json:"ok"`
			Data any  `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil || !env.OK || env.Data == nil {
			t.Fatalf("GET %s invalid envelope: %s", ep, rec.Body.String())
		}
	}

	// Markdown format works on /api/ai/v1/snapshot?format=markdown
	recMD := httptest.NewRecorder()
	reqMD := httptest.NewRequest(http.MethodGet, "/api/ai/v1/snapshot?format=markdown", nil)
	reqMD.Header.Set("Authorization", "Bearer "+token)
	h.ServeHTTP(recMD, reqMD)
	if recMD.Code != http.StatusOK || !strings.Contains(recMD.Header().Get("Content-Type"), "text/markdown") || !strings.Contains(recMD.Body.String(), "总资产") {
		t.Fatalf("markdown snapshot unexpected response: code=%d ct=%q body=%s", recMD.Code, recMD.Header().Get("Content-Type"), recMD.Body.String())
	}

	// Owner Playground & Markdown Snapshot work
	recPlay := httptest.NewRecorder()
	reqPlay := httptest.NewRequest(http.MethodPost, "/api/v1/ai/playground", bytes.NewBufferString(`{"tool":"get_today_asset_summary","args":{}}`))
	reqPlay.Header.Set("Content-Type", "application/json")
	reqPlay.Header.Set("X-Requested-With", "Folio")
	reqPlay.AddCookie(cookie)
	h.ServeHTTP(recPlay, reqPlay)
	if recPlay.Code != http.StatusOK {
		t.Fatalf("playground expected 200, got %d: %s", recPlay.Code, recPlay.Body.String())
	}

	recSnapMD := httptest.NewRecorder()
	reqSnapMD := httptest.NewRequest(http.MethodGet, "/api/v1/ai/markdown-snapshot", nil)
	reqSnapMD.AddCookie(cookie)
	h.ServeHTTP(recSnapMD, reqSnapMD)
	if recSnapMD.Code != http.StatusOK || !strings.Contains(recSnapMD.Body.String(), "全部持仓明细") {
		t.Fatalf("markdown-snapshot unexpected: %d %s", recSnapMD.Code, recSnapMD.Body.String())
	}

	// Revoke token -> immediately invalidates /api/ai/v1/snapshot and /mcp
	recRev := httptest.NewRecorder()
	reqRev := httptest.NewRequest(http.MethodDelete, "/api/v1/ai/tokens/"+tokenID, nil)
	reqRev.Header.Set("X-Requested-With", "Folio")
	reqRev.AddCookie(cookie)
	h.ServeHTTP(recRev, reqRev)
	if recRev.Code != http.StatusOK {
		t.Fatalf("revoke token expected 200, got %d: %s", recRev.Code, recRev.Body.String())
	}

	recAfter := httptest.NewRecorder()
	reqAfter := httptest.NewRequest(http.MethodGet, "/api/ai/v1/snapshot", nil)
	reqAfter.Header.Set("Authorization", "Bearer "+token)
	h.ServeHTTP(recAfter, reqAfter)
	if recAfter.Code != http.StatusNotFound && recAfter.Code != http.StatusUnauthorized {
		t.Fatalf("revoked token must be rejected (404/401), got %d", recAfter.Code)
	}
}

func TestAIMarkdownRendersPointerFloatMetrics(t *testing.T) {
	h := buildMCPTestServer(t, false, "")

	// Demo visitor hits /api/v1/ai/markdown-snapshot (demo portfolio has non-zero unrealized P&L & day change %)
	recSnap := httptest.NewRecorder()
	h.ServeHTTP(recSnap, httptest.NewRequest(http.MethodGet, "/api/v1/ai/markdown-snapshot", nil))
	if recSnap.Code != http.StatusOK {
		t.Fatalf("demo markdown-snapshot expected 200, got %d: %s", recSnap.Code, recSnap.Body.String())
	}
	var snapResp struct {
		OK   bool `json:"ok"`
		Data struct {
			Markdown string `json:"markdown"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recSnap.Body.Bytes(), &snapResp); err != nil || !snapResp.OK {
		t.Fatalf("invalid markdown-snapshot response: %s", recSnap.Body.String())
	}
	if strings.Contains(snapResp.Data.Markdown, "**累计浮盈亏**: $0.00 (0.00%)") {
		t.Fatalf("snapshot markdown failed to dereference *float64 unrealized_pl/pct:\n%s", snapResp.Data.Markdown)
	}
	if !strings.Contains(snapResp.Data.Markdown, "**累计浮盈亏**: +$") && !strings.Contains(snapResp.Data.Markdown, "**累计浮盈亏**: -$") {
		t.Fatalf("snapshot markdown missing signed unrealized_pl:\n%s", snapResp.Data.Markdown)
	}

	// Demo visitor hits /api/v1/ai/playground with get_today_asset_summary
	recPlay := httptest.NewRecorder()
	reqPlay := httptest.NewRequest(http.MethodPost, "/api/v1/ai/playground", bytes.NewBufferString(`{"tool":"get_today_asset_summary","args":{}}`))
	reqPlay.Header.Set("Content-Type", "application/json")
	reqPlay.Header.Set("X-Requested-With", "Folio")
	h.ServeHTTP(recPlay, reqPlay)
	if recPlay.Code != http.StatusOK {
		t.Fatalf("demo playground expected 200, got %d: %s", recPlay.Code, recPlay.Body.String())
	}
	var playResp struct {
		OK   bool `json:"ok"`
		Data struct {
			Markdown string `json:"markdown"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recPlay.Body.Bytes(), &playResp); err != nil || !playResp.OK {
		t.Fatalf("invalid playground response: %s", recPlay.Body.String())
	}
	if strings.Contains(playResp.Data.Markdown, "**累计浮盈亏**: $0.00 (0.00%)") {
		t.Fatalf("summary markdown failed to dereference *float64 unrealized_pl/pct:\n%s", playResp.Data.Markdown)
	}
	if !strings.Contains(playResp.Data.Markdown, "**累计浮盈亏**: +$") && !strings.Contains(playResp.Data.Markdown, "**累计浮盈亏**: -$") {
		t.Fatalf("summary markdown missing signed unrealized_pl:\n%s", playResp.Data.Markdown)
	}
}
