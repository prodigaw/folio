package schwab

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestListOrdersPreservesExact64BitOrderIDAndCancelNormalizes(t *testing.T) {
	var cancelPaths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/trader/v1/accounts/ACCTHASH123/orders":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`[
				{
					"orderId": 1008814696768,
					"orderType": "MARKET",
					"session": "NORMAL",
					"duration": "DAY",
					"quantity": 1,
					"filledQuantity": 0,
					"status": "PENDING_ACTIVATION",
					"enteredTime": "2026-11-26T12:09:14+0000",
					"orderLegCollection": [
						{
							"instruction": "BUY",
							"quantity": 1,
							"instrument": {
								"symbol": "FFAI",
								"assetType": "EQUITY"
							}
						}
					]
				},
				{
					"orderId": 9223372036854775807,
					"orderType": "LIMIT",
					"price": 12.34,
					"session": "NORMAL",
					"duration": "DAY",
					"quantity": 2,
					"filledQuantity": 0,
					"status": "WORKING",
					"enteredTime": "2026-11-26T12:10:00+0000",
					"orderLegCollection": [
						{
							"instruction": "BUY",
							"quantity": 2,
							"instrument": {
								"symbol": "NVDA",
								"assetType": "EQUITY"
							}
						}
					]
				}
			]`))
		case r.Method == http.MethodDelete:
			cancelPaths = append(cancelPaths, r.URL.Path)
			w.WriteHeader(http.StatusOK)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cli := newTestSchwabClient(t, srv.URL)
	orders, err := cli.ListOrders(context.Background(), "ACCTHASH123", 14, "")
	if err != nil {
		t.Fatalf("ListOrders failed: %v", err)
	}
	if len(orders) != 2 {
		t.Fatalf("expected 2 orders, got %d", len(orders))
	}
	if orders[0].OrderID != "1008814696768" || orders[0].BrokerOrderID != "1008814696768" {
		t.Fatalf("expected exact integer orderId 1008814696768, got %q / %q", orders[0].OrderID, orders[0].BrokerOrderID)
	}
	if orders[1].OrderID != "9223372036854775807" {
		t.Fatalf("expected exact int64 max orderId 9223372036854775807, got %q", orders[1].OrderID)
	}

	// Cancel with exact orderId and with legacy scientific-notation orderId
	if err := cli.CancelOrder(context.Background(), "ACCTHASH123", orders[0].OrderID); err != nil {
		t.Fatalf("CancelOrder exact failed: %v", err)
	}
	if err := cli.CancelOrder(context.Background(), "ACCTHASH123", "1.008814696768e+12"); err != nil {
		t.Fatalf("CancelOrder scientific fallback failed: %v", err)
	}
	if len(cancelPaths) != 2 {
		t.Fatalf("expected 2 cancel calls, got %d", len(cancelPaths))
	}
	wantPath := "/trader/v1/accounts/ACCTHASH123/orders/1008814696768"
	for i, got := range cancelPaths {
		if got != wantPath {
			t.Fatalf("cancel[%d] path = %q, want %q", i, got, wantPath)
		}
	}
}

func TestFetchTransactionsPreservesExactActivityAndOrderIDs(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/trader/v1/accounts/ACCTHASH123/transactions" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[
			{
				"activityId": 137362789402,
				"orderId": 1008805952530,
				"type": "TRADE",
				"subAccount": "MARGIN",
				"tradeDate": "2026-11-25T15:00:00+0000",
				"settlementDate": "2026-11-26T00:00:00+0000",
				"netAmount": -1.25,
				"transferItems": [
					{
						"amount": 0.01,
						"price": 125.0,
						"positionEffect": "OPENING",
						"instrument": {
							"symbol": "COHR",
							"assetType": "EQUITY"
						}
					}
				]
			}
		]`))
	}))
	defer srv.Close()

	cli := newTestSchwabClient(t, srv.URL)
	end := time.Date(2026, 11, 26, 0, 0, 0, 0, time.UTC)
	start := end.AddDate(0, 0, -5)
	txs, err := cli.FetchTransactions(context.Background(), "ACCTHASH123", start, end)
	if err != nil {
		t.Fatalf("FetchTransactions failed: %v", err)
	}
	if len(txs) != 1 {
		t.Fatalf("expected 1 tx, got %d", len(txs))
	}
	if txs[0].TxID != "schwab:137362789402" {
		t.Fatalf("expected tx_id schwab:137362789402, got %q", txs[0].TxID)
	}
	if txs[0].OrderID != "1008805952530" {
		t.Fatalf("expected order_id 1008805952530, got %q", txs[0].OrderID)
	}
}

func TestSearchInstrumentsByDesc(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/marketdata/v1/instruments" ||
			r.URL.Query().Get("projection") != "desc-search" ||
			r.URL.Query().Get("symbol") != "TEXAS INSTRUMENTS" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"instruments": [
				{"symbol": "TXN", "description": "TEXAS INSTRUMENTS INC", "assetType": "EQUITY", "exchange": "NASDAQ"},
				{"symbol": "TXN_OPT", "description": "Option", "assetType": "OPTION", "exchange": "OPRA"}
			]
		}`))
	}))
	defer srv.Close()

	cli := newTestSchwabClient(t, srv.URL)
	hits, err := cli.SearchInstrumentsByDesc(context.Background(), "TEXAS INSTRUMENTS")
	if err != nil {
		t.Fatalf("SearchInstrumentsByDesc failed: %v", err)
	}
	if len(hits) != 1 || hits[0].Symbol != "TXN" {
		t.Fatalf("expected single equity hit TXN, got %+v", hits)
	}
}

func TestValidateSchwabSocketURL(t *testing.T) {
	if err := validateSchwabSocketURL("wss://streamer-api.schwab.com/ws"); err != nil {
		t.Fatalf("expected official schwab wss URL to pass, got %v", err)
	}
	if err := validateSchwabSocketURL("wss://stream.schwabapi.com/ws"); err != nil {
		t.Fatalf("expected official schwabapi wss URL to pass, got %v", err)
	}
	bad := []string{
		"",
		"ws://streamer-api.schwab.com/ws",
		"https://streamer-api.schwab.com/ws",
		"wss://evil.example.com/ws",
		"wss://127.0.0.1:8443/ws",
		"wss://user:pass@streamer-api.schwab.com/ws",
	}
	for _, u := range bad {
		if err := validateSchwabSocketURL(u); err == nil {
			t.Fatalf("expected unsafe schwab socket URL %q to be rejected", u)
		}
	}
}

func TestNormalizeSchwabOrderExtractsEnteredAndFilledTimes(t *testing.T) {
	filled := NormalizeSchwabOrder(map[string]any{
		"orderId":        1008815000001,
		"orderType":      "LIMIT",
		"price":          150.0,
		"session":        "NORMAL",
		"duration":       "DAY",
		"quantity":       10,
		"filledQuantity": 10,
		"status":         "FILLED",
		"enteredTime":    "2026-12-22T14:30:05+0000",
		"closeTime":      "2026-12-22T14:35:10+0000",
		"orderLegCollection": []any{
			map[string]any{
				"instruction": "BUY",
				"quantity":    10,
				"instrument":  map[string]any{"symbol": "AAPL", "assetType": "EQUITY"},
			},
		},
		"orderActivityCollection": []any{
			map[string]any{
				"activityType": "EXECUTION",
				"executionLegs": []any{
					map[string]any{"quantity": 4, "price": 149.5, "time": "2026-12-22T14:31:00+0000"},
					map[string]any{"quantity": 6, "price": 150.0, "time": "2026-12-22T14:35:08+0000"},
				},
			},
		},
	}, "HASH1", "…1234")

	if filled.EnteredTime != "2026-12-22T14:30:05Z" {
		t.Fatalf("expected canonical EnteredTime 2026-12-22T14:30:05Z, got %q", filled.EnteredTime)
	}
	if filled.FilledTime != "2026-12-22T14:35:08Z" {
		t.Fatalf("expected latest execution leg FilledTime 2026-12-22T14:35:08Z, got %q", filled.FilledTime)
	}
	if filled.CloseTime != "2026-12-22T14:35:10Z" {
		t.Fatalf("expected canonical CloseTime 2026-12-22T14:35:10Z, got %q", filled.CloseTime)
	}
	if filled.AvgFillPrice == nil || *filled.AvgFillPrice != 149.8 {
		t.Fatalf("expected weighted AvgFillPrice 149.8, got %v", filled.AvgFillPrice)
	}

	canceled := NormalizeSchwabOrder(map[string]any{
		"orderId":        1008815000002,
		"orderType":      "LIMIT",
		"price":          140.0,
		"quantity":       5,
		"filledQuantity": 0,
		"status":         "CANCELED",
		"enteredTime":    "2026-12-22T14:30:05+0000",
		"closeTime":      "2026-12-22T14:40:00+0000",
		"orderLegCollection": []any{
			map[string]any{
				"instruction": "BUY",
				"quantity":    5,
				"instrument":  map[string]any{"symbol": "AAPL", "assetType": "EQUITY"},
			},
		},
	}, "HASH1", "…1234")

	if canceled.FilledTime != "" {
		t.Fatalf("expected empty FilledTime for CANCELED order, got %q", canceled.FilledTime)
	}
	if canceled.CloseTime != "2026-12-22T14:40:00Z" {
		t.Fatalf("expected CloseTime for CANCELED order, got %q", canceled.CloseTime)
	}
}
