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
		"/api/v1/lab/tax-harvest?st_rate=-1",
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

func TestAuditFixesHIFORebalanceSellerThetaAndDemoReconciliation(t *testing.T) {
	// 1. Cross-account HIFO sell routing sells highest-cost account (IBKR) first, and HOLD preserves true holding account
	pf := domain.PortfolioSummary{
		TotalAssets: 100000,
		MarketValue: 90000,
		Cash:        10000,
		AccountDetails: []domain.AccountSummary{
			{AccountID: "schwab:1", Broker: "schwab", AccountLabel: "Schwab · …4402", Cash: 6000, Capabilities: domain.BrokerCapabilitiesFor("schwab")},
			{AccountID: "ibkr:1", Broker: "ibkr", AccountLabel: "IBKR · U***8801", Cash: 4000, Capabilities: domain.BrokerCapabilitiesFor("ibkr")},
		},
		Positions: []domain.AggregatedPosition{
			{
				Symbol:      "VOO",
				Quantity:    65.38,
				LastPrice:   float64Ptr(600),
				MarketValue: float64Ptr(39228),
				Lots: []domain.PositionLot{
					{AccountID: "schwab:1", Broker: "schwab", Account: "Schwab · …4402", Quantity: 45, AvgCost: 448.60, CostBasis: 20187, MarketValue: float64Ptr(27000)},
					{AccountID: "ibkr:1", Broker: "ibkr", Account: "IBKR · U***8801", Quantity: 20.38, AvgCost: 492.10, CostBasis: 10029, MarketValue: float64Ptr(12228)},
				},
			},
			{
				Symbol:      "MSFT",
				Quantity:    40,
				LastPrice:   float64Ptr(400),
				MarketValue: float64Ptr(16000),
				Lots: []domain.PositionLot{
					{AccountID: "schwab:1", Broker: "schwab", Account: "Schwab · …4402", Quantity: 40, AvgCost: 362.80, CostBasis: 14512, MarketValue: float64Ptr(16000)},
				},
			},
		},
	}
	plan := domain.ComputeRebalanceWithLots(pf, nil, domain.RebalanceRequest{
		Targets: []domain.RebalanceTarget{
			{Symbol: "VOO", TargetWeight: 10},
			{Symbol: "MSFT", TargetWeight: 16},
		},
		DriftThreshold: 1.0,
		PreferIBKRFrac: true,
	})
	var vooSells []domain.RebalanceAction
	var msftHold *domain.RebalanceAction
	for i := range plan.Actions {
		a := plan.Actions[i]
		if a.Symbol == "VOO" && a.Action == "SELL" {
			vooSells = append(vooSells, a)
		}
		if a.Symbol == "MSFT" {
			msftHold = &plan.Actions[i]
		}
	}
	if len(vooSells) != 2 {
		t.Fatalf("expected VOO cross-account HIFO sell split into 2 legs (IBKR first, Schwab second), got %+v", vooSells)
	}
	foundIBKRFirst := false
	for _, leg := range vooSells {
		if leg.Broker == "ibkr" && leg.SuggestedShares == 20.38 {
			foundIBKRFirst = true
		}
	}
	if !foundIBKRFirst {
		t.Fatalf("expected IBKR high-cost lot (20.38 sh) to be exhausted first, got %+v", vooSells)
	}
	if msftHold == nil || msftHold.Action != "HOLD" || msftHold.Broker != "schwab" {
		t.Fatalf("expected Schwab-only MSFT HOLD to stay attributed to schwab, got %+v", msftHold)
	}

	// 2. Covered Call & CSP Seller Theta must be positive, and incremental_max_profit separated from cost-basis max_profit
	cc := domain.EstimateOptionOverlay(domain.OptionOverlayRequest{
		Symbol: "VOO", Strategy: "COVERED_CALL", SpotPrice: 658.87, Strike: 705, DTEDays: 30, IVPct: 20, Contracts: 1, CostBasis: 462.13,
	})
	if cc.ThetaPerDay <= 0 || cc.ThetaTotalPerDay <= 0 {
		t.Fatalf("expected positive seller Theta for Covered Call, got per_day=%.4f total=%.2f", cc.ThetaPerDay, cc.ThetaTotalPerDay)
	}
	if cc.IncrementalMaxProfit >= cc.MaxProfit {
		t.Fatalf("expected incremental_max_profit (%.2f) < cost-basis max_profit (%.2f)", cc.IncrementalMaxProfit, cc.MaxProfit)
	}

	// 3. Demo state margin snapshots reconcile exactly with portfolio.total_assets, Schwab holds whole shares, security.txt returns 200
	h, _, _ := buildTestServerWithOptions(t, true, true, true)
	recState := httptest.NewRecorder()
	h.ServeHTTP(recState, httptest.NewRequest(http.MethodGet, "/api/v1/state", nil))
	if recState.Code != 200 {
		t.Fatalf("demo state failed: %d", recState.Code)
	}
	var stateEnv struct {
		Data struct {
			Portfolio struct {
				TotalAssets float64 `json:"total_assets"`
				Positions   []struct {
					Symbol string `json:"symbol"`
					Lots   []struct {
						Broker   string  `json:"broker"`
						Quantity float64 `json:"quantity"`
					} `json:"lots"`
				} `json:"positions"`
			} `json:"portfolio"`
			MarginSnapshots []struct {
				Equity float64 `json:"equity"`
			} `json:"margin_snapshots"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recState.Body.Bytes(), &stateEnv); err != nil {
		t.Fatal(err)
	}
	marginSum := 0.0
	for _, m := range stateEnv.Data.MarginSnapshots {
		marginSum += m.Equity
	}
	diff := marginSum - stateEnv.Data.Portfolio.TotalAssets
	if diff < -0.05 || diff > 0.05 {
		t.Fatalf("demo margin equity sum %.2f != total_assets %.2f", marginSum, stateEnv.Data.Portfolio.TotalAssets)
	}
	for _, p := range stateEnv.Data.Portfolio.Positions {
		for _, l := range p.Lots {
			if l.Broker == "schwab" && l.Quantity != float64(int64(l.Quantity)) {
				t.Fatalf("expected whole shares in Schwab demo account, got %s qty=%.4f", p.Symbol, l.Quantity)
			}
		}
	}

	// 4. Account-scoped lab endpoint responds to ?account= filter
	recAll := httptest.NewRecorder()
	h.ServeHTTP(recAll, httptest.NewRequest(http.MethodGet, "/api/v1/lab/stress-test", nil))
	recSchwab := httptest.NewRecorder()
	h.ServeHTTP(recSchwab, httptest.NewRequest(http.MethodGet, "/api/v1/lab/stress-test?account=demo:schwab:4402", nil))
	if recAll.Code != 200 || recSchwab.Code != 200 || recAll.Body.String() == recSchwab.Body.String() {
		t.Fatalf("expected account-scoped stress-test to differ from ALL portfolio")
	}

	// 5. /.well-known/security.txt returns 200
	recSec := httptest.NewRecorder()
	h.ServeHTTP(recSec, httptest.NewRequest(http.MethodGet, "/.well-known/security.txt", nil))
	if recSec.Code != 200 || !strings.Contains(recSec.Body.String(), "Contact:") {
		t.Fatalf("expected 200 security.txt, got %d %s", recSec.Code, recSec.Body.String())
	}
}

func float64Ptr(v float64) *float64 { return &v }
