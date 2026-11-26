package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"folio/internal/app/stream"
	"folio/internal/domain"
)

func TestP1ToP4BackendLabAlertsMetricsWorkspaceAndSSEIsolation(t *testing.T) {
	h, store, _ := buildTestServer(t, false, true)

	// 1. P3 Telemetry: /api/v1/metrics JSON & Prometheus formats
	recM := httptest.NewRecorder()
	h.ServeHTTP(recM, httptest.NewRequest(http.MethodGet, "/api/v1/metrics", nil))
	if recM.Code != 200 || !strings.Contains(recM.Body.String(), `"portfolio_hit_rate_pct"`) {
		t.Fatalf("metrics JSON failed: %d %s", recM.Code, recM.Body.String())
	}
	recProm := httptest.NewRecorder()
	h.ServeHTTP(recProm, httptest.NewRequest(http.MethodGet, "/api/v1/metrics?format=prometheus", nil))
	if recProm.Code != 200 || !strings.Contains(recProm.Body.String(), "folio_http_requests_total") {
		t.Fatalf("metrics prometheus failed: %d %s", recProm.Code, recProm.Body.String())
	}

	// 2. P2 Cloud-Synced Workspace Layout round-trip
	layoutBody := `{"layout":{"version":4,"activePreset":"balanced","pages":{"cockpit":[]}}}`
	recSave := httptest.NewRecorder()
	h.ServeHTTP(recSave, httptest.NewRequest(http.MethodPut, "/api/v1/workspace/layout", bytes.NewBufferString(layoutBody)))
	if recSave.Code != 200 {
		t.Fatalf("workspace layout save failed: %d %s", recSave.Code, recSave.Body.String())
	}
	recGet := httptest.NewRecorder()
	h.ServeHTTP(recGet, httptest.NewRequest(http.MethodGet, "/api/v1/workspace/layout", nil))
	if recGet.Code != 200 || !strings.Contains(recGet.Body.String(), `"synced":true`) {
		t.Fatalf("workspace layout get failed: %d %s", recGet.Code, recGet.Body.String())
	}

	// 3. P4 Strategy & Risk Lab endpoints
	for _, ep := range []string{
		"/api/v1/lab/tax-harvest?st_rate=35&lt_rate=15",
		"/api/v1/lab/stress-test",
		"/api/v1/lab/briefing",
		"/api/v1/share/card?range=1m",
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, ep, nil))
		if rec.Code != 200 {
			t.Fatalf("lab endpoint %s failed: %d %s", ep, rec.Code, rec.Body.String())
		}
	}

	// Verify Share Card never exposes absolute dollar amounts
	recCard := httptest.NewRecorder()
	h.ServeHTTP(recCard, httptest.NewRequest(http.MethodGet, "/api/v1/share/card?range=1m", nil))
	if strings.Contains(recCard.Body.String(), `"total_assets"`) || strings.Contains(recCard.Body.String(), `"market_value"`) {
		t.Fatalf("share card leaked dollar field: %s", recCard.Body.String())
	}

	// Rebalance POST respecting Schwab whole-share vs IBKR fractional
	rebalReq := `{"targets":[{"symbol":"NVDA","target_weight":25},{"symbol":"VOO","target_weight":40},{"symbol":"AAPL","target_weight":20}],"extra_cash":5000,"drift_threshold":1,"prefer_ibkr_fractional":true}`
	recReb := httptest.NewRecorder()
	h.ServeHTTP(recReb, httptest.NewRequest(http.MethodPost, "/api/v1/lab/rebalance", bytes.NewBufferString(rebalReq)))
	if recReb.Code != 200 || !strings.Contains(recReb.Body.String(), `"projected_total"`) {
		t.Fatalf("rebalance failed: %d %s", recReb.Code, recReb.Body.String())
	}

	// Option Overlay Black-Scholes estimator (with optional cost_basis)
	optReq := `{"symbol":"NVDA","strategy":"COVERED_CALL","spot_price":140,"strike":150,"dte_days":30,"iv_pct":48,"contracts":2,"cost_basis":125}`
	recOpt := httptest.NewRecorder()
	h.ServeHTTP(recOpt, httptest.NewRequest(http.MethodPost, "/api/v1/lab/option-overlay", bytes.NewBufferString(optReq)))
	if recOpt.Code != 200 || !strings.Contains(recOpt.Body.String(), `"annualized_yield_pct"`) ||
		!strings.Contains(recOpt.Body.String(), `"theta_total_per_day"`) ||
		!strings.Contains(recOpt.Body.String(), `"cost_basis_breakeven"`) ||
		!strings.Contains(recOpt.Body.String(), `"max_profit"`) {
		t.Fatalf("option overlay failed: %d %s", recOpt.Code, recOpt.Body.String())
	}

	// Strict validation checks: invalid tax rates, rebalance weights > 100, and invalid option params return 400
	for _, badURL := range []string{
		"/api/v1/lab/tax-harvest?st_rate=abc",
		"/api/v1/lab/tax-harvest?st_rate=9",
		"/api/v1/lab/tax-harvest?st_rate=56",
		"/api/v1/lab/tax-harvest?lt_rate=-1",
		"/api/v1/lab/tax-harvest?lt_rate=36",
	} {
		recBad := httptest.NewRecorder()
		h.ServeHTTP(recBad, httptest.NewRequest(http.MethodGet, badURL, nil))
		if recBad.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for %s, got %d %s", badURL, recBad.Code, recBad.Body.String())
		}
	}
	// lt_rate=0 is a valid 0% long-term capital gains bracket
	recZeroLT := httptest.NewRecorder()
	h.ServeHTTP(recZeroLT, httptest.NewRequest(http.MethodGet, "/api/v1/lab/tax-harvest?st_rate=35&lt_rate=0", nil))
	if recZeroLT.Code != http.StatusOK || !strings.Contains(recZeroLT.Body.String(), `"long_term_rate_pct":0`) {
		t.Fatalf("expected lt_rate=0 to succeed, got %d %s", recZeroLT.Code, recZeroLT.Body.String())
	}

	recBadReb := httptest.NewRecorder()
	h.ServeHTTP(recBadReb, httptest.NewRequest(http.MethodPost, "/api/v1/lab/rebalance", bytes.NewBufferString(`{"targets":[{"symbol":"NVDA","target_weight":60},{"symbol":"VOO","target_weight":50}],"extra_cash":0}`)))
	if recBadReb.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for weights > 100, got %d %s", recBadReb.Code, recBadReb.Body.String())
	}

	recBadOpt := httptest.NewRecorder()
	h.ServeHTTP(recBadOpt, httptest.NewRequest(http.MethodPost, "/api/v1/lab/option-overlay", bytes.NewBufferString(`{"symbol":"NVDA","strategy":"COVERED_CALL","spot_price":0,"strike":150,"dte_days":30,"iv_pct":35,"contracts":1}`)))
	if recBadOpt.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for spot_price=0, got %d %s", recBadOpt.Code, recBadOpt.Body.String())
	}

	// Missing static asset under /assets/ MUST return 404 with Cache-Control: no-store (never 200 HTML + immutable)
	recMissingAsset := httptest.NewRecorder()
	h.ServeHTTP(recMissingAsset, httptest.NewRequest(http.MethodGet, "/assets/nonexistent-chunk.js", nil))
	if recMissingAsset.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing /assets/*.js, got %d", recMissingAsset.Code)
	}
	if cc := recMissingAsset.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Fatalf("expected no-store on missing asset 404, got Cache-Control=%q", cc)
	}
	if rob := recMissingAsset.Header().Get("X-Robots-Tag"); !strings.Contains(rob, "noindex") {
		t.Fatalf("expected X-Robots-Tag noindex header, got %q", rob)
	}

	// 4. P4 Multi-Channel Alert Rules CRUD + Evaluation
	alertReq := `{"symbol":"NVDA","kind":"PRICE_ABOVE","threshold":1,"channel":"in_app","note":"test trigger","enabled":true,"cooldown_sec":60}`
	recAC := httptest.NewRecorder()
	h.ServeHTTP(recAC, httptest.NewRequest(http.MethodPost, "/api/v1/alerts", bytes.NewBufferString(alertReq)))
	if recAC.Code != 201 {
		t.Fatalf("create alert failed: %d %s", recAC.Code, recAC.Body.String())
	}
	var created struct {
		Data struct {
			Rule struct {
				ID string `json:"id"`
			} `json:"rule"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recAC.Body.Bytes(), &created)
	if created.Data.Rule.ID == "" {
		t.Fatalf("missing created alert rule ID")
	}

	recEv := httptest.NewRecorder()
	h.ServeHTTP(recEv, httptest.NewRequest(http.MethodPost, "/api/v1/alerts/evaluate", nil))
	if recEv.Code != 200 || !strings.Contains(recEv.Body.String(), `"count":1`) {
		t.Fatalf("alert evaluate expected 1 trigger, got %d %s", recEv.Code, recEv.Body.String())
	}

	recDel := httptest.NewRecorder()
	h.ServeHTTP(recDel, httptest.NewRequest(http.MethodDelete, "/api/v1/alerts/"+created.Data.Rule.ID, nil))
	if recDel.Code != 200 {
		t.Fatalf("delete alert failed: %d %s", recDel.Code, recDel.Body.String())
	}

	// 5. P1 Housekeeping: PurgeExpiredCaches runs cleanly
	if _, err := store.PurgeExpiredCaches(context.Background()); err != nil {
		t.Fatalf("PurgeExpiredCaches error: %v", err)
	}
}

func TestSSEOwnerDemoIsolationAndReverseSplit(t *testing.T) {
	// 1. Stream Hub strictly isolates owner events from demo subscribers
	hub := stream.NewHub()
	ownerCh, unsubOwner := hub.Subscribe(false)
	defer unsubOwner()
	demoCh, unsubDemo := hub.Subscribe(true)
	defer unsubDemo()

	hub.Broadcast("quote_tick", map[string]any{"symbol": "SECRET", "last_price": 123.45})
	hub.Broadcast("quote_batch", []map[string]any{{"symbol": "SECRET", "last_price": 123.45}})
	hub.Broadcast("pulse", []map[string]any{{"symbol": "SPY", "price": 580}})

	select {
	case evt := <-demoCh:
		if evt.Type != "pulse" {
			t.Fatalf("demo subscriber received private event %q!", evt.Type)
		}
	case <-time.After(100 * time.Millisecond):
		t.Fatal("demo subscriber did not receive public pulse")
	}

	gotOwner := 0
	for i := 0; i < 3; i++ {
		select {
		case <-ownerCh:
			gotOwner++
		case <-time.After(100 * time.Millisecond):
		}
	}
	if gotOwner != 3 {
		t.Fatalf("owner expected 3 events, got %d", gotOwner)
	}

	// 2. Reverse split (1-for-10 -> ratio=0.1) adjusts quantity down and unit cost up 10x!
	rep := domain.ComputeTaxLots([]domain.BrokerTransaction{
		{TxID: "1", AccountID: "a1", Broker: "schwab", TxType: "TRADE", Side: "BUY", Symbol: "XYZ", Quantity: 100, Price: 2.0, TxTime: "2026-01-01T10:00:00Z"},
		{TxID: "2", AccountID: "a1", Broker: "schwab", TxType: "SPLIT", Symbol: "XYZ", Quantity: 0.1, TxTime: "2026-02-01T10:00:00Z"},
	}, "hifo")
	if len(rep.OpenLots) != 1 || rep.OpenLots[0].Quantity != 10 || rep.OpenLots[0].UnitCost != 20 {
		t.Fatalf("reverse split failed: %+v", rep.OpenLots)
	}
}

func TestPublicDemoDisabledBlocksStateAndExportCSV(t *testing.T) {
	h, _, _ := buildTestServerWithOptions(t, true, true, false)
	for _, ep := range []string{"/api/v1/state", "/api/v1/export.csv", "/api/v1/lab/tax-harvest", "/api/v1/stream"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, ep, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 when public_demo=false on %s, got %d %s", ep, rec.Code, rec.Body.String())
		}
	}
}
