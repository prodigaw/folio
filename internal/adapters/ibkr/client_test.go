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
