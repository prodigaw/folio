package lab

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"folio/internal/app/demo"
	"folio/internal/app/ledger"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func newTestLabService(t *testing.T) *Service {
	t.Helper()
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	cfg := config.Default()
	cfgMgr := config.NewManager(cfg, true)
	clock := domain.NewMarketClock()
	demoSvc := demo.NewService(cfgMgr, clock, nil)
	t.Cleanup(func() { demoSvc.Close() })
	ledgerSvc := ledger.NewService(cfgMgr, store, clock, nil)
	return NewService(store, clock, demoSvc, nil, ledgerSvc)
}

func TestLabDemoBriefingAndRebalance(t *testing.T) {
	ctx := context.Background()
	svc := newTestLabService(t)

	brief, err := svc.Briefing(ctx, false, "ALL", true)
	if err != nil {
		t.Fatalf("Briefing demo failed: %v", err)
	}
	if brief.AIProvider != "deterministic-engine" || len(brief.Sections) != 3 {
		t.Fatalf("unexpected briefing payload: provider=%q sections=%d", brief.AIProvider, len(brief.Sections))
	}

	// Account-scoped stress test & rebalance should succeed cleanly for Demo Schwab account.
	stress, err := svc.StressTest(ctx, "demo:schwab:4402", true)
	if err != nil {
		t.Fatalf("StressTest demo failed: %v", err)
	}
	if len(stress.Scenarios) == 0 {
		t.Fatalf("expected non-empty stress test scenarios")
	}

	plan, err := svc.Rebalance(ctx, domain.RebalanceRequest{
		Account:        "ALL",
		ExtraCash:      1000,
		DriftThreshold: 1.0,
		Targets: []domain.RebalanceTarget{
			{Symbol: "NVDA", TargetWeight: 50},
			{Symbol: "VOO", TargetWeight: 40},
		},
	}, true)
	if err != nil {
		t.Fatalf("Rebalance demo failed: %v", err)
	}
	if plan.ProjectedTotal <= 0 || len(plan.Actions) < 2 {
		t.Fatalf("unexpected rebalance plan: %+v", plan)
	}
}

func TestTryOptionalLLMBlocksSSRFAndRedactsDollars(t *testing.T) {
	ctx := context.Background()
	svc := newTestLabService(t)

	// 1. SSRF private/loopback URL must be blocked BEFORE any outbound HTTP request.
	called := false
	svc.httpCli = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			called = true
			return &http.Response{
				StatusCode: 200,
				Body:       io.NopCloser(strings.NewReader(`{"choices":[{"message":{"content":"ok"}}]}`)),
				Header:     make(http.Header),
			}, nil
		}),
	}
	t.Setenv("AI_API_KEY", "sk-test-secret")
	t.Setenv("AI_BASE_URL", "http://127.0.0.1:8080/v1")

	narr, prov := svc.tryOptionalLLM(ctx, "组合诊断", map[string]any{"nav": 250000.0})
	if narr != "" || prov != "" || called {
		t.Fatalf("expected SSRF private URL blocked without HTTP call; called=%v narr=%q", called, narr)
	}

	// 2. Public HTTPS URL passes SSRF check and strips all dollar-denominated fields from payload.
	var sentBody string
	svc.httpCli = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			b, _ := io.ReadAll(r.Body)
			sentBody = string(b)
			return &http.Response{
				StatusCode: 200,
				Body:       io.NopCloser(strings.NewReader(`{"choices":[{"message":{"content":"结构稳健"}}]}`)),
				Header:     make(http.Header),
			}, nil
		}),
	}
	t.Setenv("AI_BASE_URL", "https://api.openai.com/v1")

	mcpCtx := map[string]any{
		"nav":             987654.32,
		"est_tax_savings": 12345.67,
		"market_value":    888888.00,
		"cash":            98766.32,
		"portfolio_beta":  1.18,
		"stress_scenarios": []domain.StressScenario{{
			ID:              "crash",
			Name:            "Market Crash",
			MarketShockPct:  -20,
			PortfolioImpact: -23.5,
			ImpactDollar:    -231999.0,
			ProjectedNAV:    755655.0,
			WorstSymbol:     "NVDA",
		}},
	}
	narr2, prov2 := svc.tryOptionalLLM(ctx, "组合诊断", mcpCtx)
	if narr2 != "结构稳健" || prov2 == "" {
		t.Fatalf("expected mocked LLM narrative, got narr=%q prov=%q", narr2, prov2)
	}
	for _, forbidden := range []string{"987654", "12345.67", "888888", "231999", "755655", "est_tax_savings", "impact_dollar", "projected_nav"} {
		if strings.Contains(sentBody, forbidden) {
			t.Fatalf("sensitive monetary field %q leaked in LLM prompt: %s", forbidden, sentBody)
		}
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(sentBody), &parsed); err != nil {
		t.Fatalf("expected valid JSON body, err=%v", err)
	}
}
