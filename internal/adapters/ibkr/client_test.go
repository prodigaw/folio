package ibkr

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"folio/internal/config"
	"folio/internal/domain"
)

func TestResolveConidLargeIntAndPlaceOrderConfirm(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/iserver/secdef/search":
			_, _ = w.Write([]byte(`[
				{
					"conid": 2655980,
					"symbol": "AAPL",
					"companyHeader": "APPLE INC - NASDAQ",
					"sections": [{"secType": "STK", "exchange": "NASDAQ"}]
				}
			]`))
		case r.Method == http.MethodPost && r.URL.Path == "/iserver/account/U1234567/orders":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{
					"id":      "reply-confirm-1",
					"message": []string{"Order exceeds 3% price warning threshold"},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := config.Default()
	cfg.IBKR.Enabled = true
	cfg.IBKR.Mode = "gateway"
	cfg.IBKR.BaseURL = srv.URL
	cfg.IBKR.AutoConfirmWarnings = false
	cli := NewClient(config.NewManager(cfg, false))

	ctx := context.Background()
	conid, err := cli.resolveConid(ctx, "AAPL")
	if err != nil {
		t.Fatalf("resolveConid failed: %v", err)
	}
	if conid != 2655980 {
		t.Fatalf("expected conid 2655980, got %d", conid)
	}

	limitPx := 215.0
	oid, status, err := cli.PlaceOrder(ctx, "U1234567", domain.OrderSpec{
		AccountHash: "U1234567",
		Symbol:      "AAPL",
		Side:        "BUY",
		OrderMode:   "SHARES",
		Quantity:    1,
		OrderType:   "LIMIT",
		Session:     "NORMAL",
		Duration:    "DAY",
		Price:       &limitPx,
	})
	if err == nil {
		t.Fatalf("expected error on unconfirmed order warning, got oid=%q status=%q", oid, status)
	}
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Status != http.StatusPreconditionRequired {
		t.Fatalf("expected *APIError HTTP 428, got %T (%v)", err, err)
	}
	if oid != "" || status != "" {
		t.Fatalf("expected empty oid/status on rejection, got oid=%q status=%q", oid, status)
	}

	for _, tc := range []struct{ in, want string }{
		{"MKT", "MARKET"},
		{"MARKET", "MARKET"},
		{"LMT", "LIMIT"},
		{"LIMIT", "LIMIT"},
		{"STP", "STOP"},
		{"STOP", "STOP"},
		{"STP LMT", "STOP_LIMIT"},
		{"STOP_LIMIT", "STOP_LIMIT"},
	} {
		if got := mapIBKROrderTypeReverse(tc.in); got != tc.want {
			t.Fatalf("mapIBKROrderTypeReverse(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	for _, tc := range []struct{ in, want string }{
		{"GTC", "GOOD_TILL_CANCEL"},
		{"GOOD_TILL_CANCEL", "GOOD_TILL_CANCEL"},
		{"DAY", "DAY"},
	} {
		if got := mapIBKRTIFReverse(tc.in); got != tc.want {
			t.Fatalf("mapIBKRTIFReverse(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestFetchPortfolioFailsOnLaterPageErrorAndReplaceOrderConfirmLoop(t *testing.T) {
	var confirmHits int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/portfolio/accounts":
			_, _ = w.Write([]byte(`[{"accountId":"U1234567","type":"INDIVIDUAL"}]`))
		case r.Method == http.MethodGet && r.URL.Path == "/portfolio/U1234567/summary":
			_, _ = w.Write([]byte(`{"netliquidation":{"amount":10000},"totalcashvalue":{"amount":2000},"buyingpower":{"amount":5000}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/portfolio/U1234567/positions/0":
			_, _ = w.Write([]byte(`[{"ticker":"AAPL","assetClass":"STK","position":10,"avgCost":150,"mktPrice":200,"mktValue":2000}]`))
		case r.Method == http.MethodGet && r.URL.Path == "/portfolio/U1234567/positions/1":
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":"gateway timeout"}`))
		case r.Method == http.MethodPost && r.URL.Path == "/iserver/secdef/search":
			_, _ = w.Write([]byte(`[{"conid":2655980,"symbol":"AAPL","sections":[{"secType":"STK","exchange":"NASDAQ"}]}]`))
		case r.Method == http.MethodPost && r.URL.Path == "/iserver/account/U1234567/order/ORD-1":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "rep-warn-1", "message": []string{"Price deviates from last trade"}},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/iserver/reply/rep-warn-1":
			confirmHits++
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"order_id": "ORD-2", "order_status": "Submitted"},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := config.Default()
	cfg.IBKR.Enabled = true
	cfg.IBKR.Mode = "gateway"
	cfg.IBKR.BaseURL = srv.URL
	cfg.IBKR.AutoConfirmWarnings = false
	cfgMgr := config.NewManager(cfg, false)
	cli := NewClient(cfgMgr)

	// 1. FetchPortfolio must return error when page >= 1 fails (no silent position truncation)
	if _, err := cli.FetchPortfolio(context.Background()); err == nil {
		t.Fatalf("expected FetchPortfolio error when page 1 fails")
	}

	limitPx := 210.0
	spec := domain.OrderSpec{
		AccountHash: "U1234567",
		Symbol:      "AAPL",
		Side:        "BUY",
		OrderMode:   "SHARES",
		Quantity:    2,
		OrderType:   "LIMIT",
		Session:     "NORMAL",
		Duration:    "DAY",
		Price:       &limitPx,
	}

	// 2. ReplaceOrder without AutoConfirmWarnings returns HTTP 428 instead of fake success
	if nid, err := cli.ReplaceOrder(context.Background(), "U1234567", "ORD-1", spec); err == nil {
		t.Fatalf("expected 428 confirmation error on ReplaceOrder, got nid=%q", nid)
	} else {
		var apiErr *APIError
		if !errors.As(err, &apiErr) || apiErr.Status != http.StatusPreconditionRequired {
			t.Fatalf("expected *APIError 428, got %T (%v)", err, err)
		}
	}

	// 3. ReplaceOrder with AutoConfirmWarnings calls /iserver/reply/{id} and returns confirmed order_id
	cfg2 := cfg
	cfg2.IBKR.AutoConfirmWarnings = true
	cfgMgr.ReplaceCurrent(cfg2)
	nid, err := cli.ReplaceOrder(context.Background(), "U1234567", "ORD-1", spec)
	if err != nil {
		t.Fatalf("expected confirmed ReplaceOrder success, got err=%v", err)
	}
	if nid != "ORD-2" || confirmHits != 1 {
		t.Fatalf("expected nid=ORD-2 and 1 confirm call, got nid=%q confirmHits=%d", nid, confirmHits)
	}
}
