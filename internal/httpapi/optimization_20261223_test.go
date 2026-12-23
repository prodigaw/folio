package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestDemoPortfolioSummaryAndSlimPortfolioRaceFree(t *testing.T) {
	h, _ := buildAuditTestServer(t, true, "folio-ro-opt-token-123456", t.TempDir())

	// Fire concurrent /bootstrap (slim=1) and /state?slim=0 requests under -race.
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			req := httptest.NewRequest(http.MethodGet, "/api/v1/bootstrap?slim=1&curve_range=1m&curve_benchmark=SPY", nil)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Errorf("bootstrap status=%d", rec.Code)
			}
		}()
		go func() {
			defer wg.Done()
			req := httptest.NewRequest(http.MethodGet, "/api/v1/state?slim=0", nil)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Errorf("state status=%d", rec.Code)
			}
		}()
	}
	wg.Wait()

	// Verify non-slim /state still retains full ETF holdings (not stripped by earlier slim=1 /bootstrap!)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/state?slim=0", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"holdings"`) {
		t.Fatalf("expected non-slim demo /state to preserve ETF holdings after /bootstrap?slim=1")
	}
}

func TestRespCacheDoesNotPoisonOnCanceledRefreshRequest(t *testing.T) {
	h, _ := buildAuditTestServer(t, true, "folio-ro-opt-token-123456", t.TempDir())

	// 1. Send a pre-canceled ?refresh=1 request to /api/v1/research/NVDA/overview
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	reqCanceled := httptest.NewRequest(http.MethodGet, "/api/v1/research/NVDA/overview?refresh=1", nil).WithContext(canceledCtx)
	recCanceled := httptest.NewRecorder()
	h.ServeHTTP(recCanceled, reqCanceled)

	// 2. Follow-up normal request must NOT receive a poisoned "source":"canceled" cached response
	reqOK := httptest.NewRequest(http.MethodGet, "/api/v1/research/NVDA/overview", nil)
	recOK := httptest.NewRecorder()
	h.ServeHTTP(recOK, reqOK)
	if recOK.Code != http.StatusOK {
		t.Fatalf("expected 200 after canceled refresh, got %d: %s", recOK.Code, recOK.Body.String())
	}
	if strings.Contains(recOK.Body.String(), `"source":"canceled"`) {
		t.Fatalf("response cache was poisoned by canceled refresh request: %s", recOK.Body.String())
	}
}

func TestAIResearchAndMarkdownCachingAndMCPTaxDefaults(t *testing.T) {
	const tok = "folio-ro-opt-token-654321"
	h, _ := buildAuditTestServer(t, true, tok, t.TempDir())

	// 1. Cached Markdown AI snapshot & summary
	for _, path := range []string{"/api/ai/v1/snapshot?format=markdown", "/api/ai/v1/summary?format=markdown"} {
		for attempt := 0; attempt < 2; attempt++ {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.Header.Set("Authorization", "Bearer "+tok)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("%s attempt=%d status=%d body=%s", path, attempt, rec.Code, rec.Body.String())
			}
			if !strings.Contains(rec.Header().Get("Content-Type"), "text/markdown") {
				t.Fatalf("%s expected text/markdown, got %q", path, rec.Header().Get("Content-Type"))
			}
			if rec.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("%s expected no-store, got %q", path, rec.Header().Get("Cache-Control"))
			}
		}
	}

	// 2. Cached /api/ai/v1/research/{symbol} + invalid symbol returns 400
	reqBad := httptest.NewRequest(http.MethodGet, "/api/ai/v1/research/INVALID$$$", nil)
	reqBad.Header.Set("Authorization", "Bearer "+tok)
	recBad := httptest.NewRecorder()
	h.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid research symbol, got %d", recBad.Code)
	}

	reqRes := httptest.NewRequest(http.MethodGet, "/api/ai/v1/research/NVDA", nil)
	reqRes.Header.Set("Authorization", "Bearer "+tok)
	recRes := httptest.NewRecorder()
	h.ServeHTTP(recRes, reqRes)
	if recRes.Code != http.StatusOK {
		t.Fatalf("expected 200 for /api/ai/v1/research/NVDA, got %d: %s", recRes.Code, recRes.Body.String())
	}

	// 3. MCP get_tax_lots_and_wash_sale defaults to CN NRA 20/20 and recomputes filtered symbol totals
	callMCP := func(body string) map[string]any {
		req := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewBufferString(body))
		req.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("mcp status=%d body=%s", rec.Code, rec.Body.String())
		}
		var env struct {
			Result struct {
				StructuredContent map[string]any `json:"structuredContent"`
			} `json:"result"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
			t.Fatalf("decode mcp response: %v", err)
		}
		return env.Result.StructuredContent
	}

	fullRes := callMCP(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_tax_lots_and_wash_sale","arguments":{"method":"hifo"}}}`)
	harvest, _ := fullRes["tax_harvest"].(map[string]any)
	if harvest == nil || harvest["short_term_rate_pct"] != float64(20) || harvest["long_term_rate_pct"] != float64(20) {
		t.Fatalf("expected MCP tax_harvest defaults 20/20, got %+v", harvest)
	}

	// Filtering for a symbol with 0 harvest candidates must zero out totals (not leak portfolio-wide totals)
	filtRes := callMCP(`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_tax_lots_and_wash_sale","arguments":{"method":"hifo","symbol":"ZZZZ"}}}`)
	filtHarvest, _ := filtRes["tax_harvest"].(map[string]any)
	if filtHarvest == nil || filtHarvest["candidate_count"] != float64(0) || filtHarvest["total_est_savings"] != float64(0) || filtHarvest["total_harvest_loss"] != float64(0) {
		t.Fatalf("expected zeroed totals when symbol filter matches 0 candidates, got %+v", filtHarvest)
	}
}
