package ibkr

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

func TestIBKRMCP_OAuth_Keepalive_And_PortfolioSync(t *testing.T) {
	var refreshCalls atomic.Int32
	var flowCalls atomic.Int32
	var revoked atomic.Bool

	var mu sync.Mutex
	currentRefresh := "rt-initial-1"
	currentAccess := "at-initial-1"
	force401Once := true

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/oauth2/register":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"client_id":                  "dcr-client-123",
				"token_endpoint_auth_method": "none",
				"scope":                      "mcp.read mcp.write mcp.orders.stage",
			})
			return

		case "/oauth2/api/v1/token":
			_ = r.ParseForm()
			gt := r.Form.Get("grant_type")
			w.Header().Set("Content-Type", "application/json")
			if gt == "authorization_code" {
				if r.Form.Get("code") != "auth-code-ok" || r.Form.Get("code_verifier") == "" {
					http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
					return
				}
				mu.Lock()
				resp := map[string]any{
					"access_token":  currentAccess,
					"refresh_token": currentRefresh,
					"token_type":    "Bearer",
					"scope":         "mcp.read mcp.write mcp.orders.stage",
					"expires_in":    299,
				}
				mu.Unlock()
				_ = json.NewEncoder(w).Encode(resp)
				return
			}
			if gt == "refresh_token" {
				n := refreshCalls.Add(1)
				mu.Lock()
				gotRT := r.Form.Get("refresh_token")
				if gotRT != currentRefresh {
					mu.Unlock()
					http.Error(w, `{"error":"invalid_grant","error_description":"reused single-use refresh token"}`, http.StatusBadRequest)
					return
				}
				currentRefresh = "rt-rot-" + string(rune('0'+n))
				currentAccess = "at-rot-" + string(rune('0'+n))
				resp := map[string]any{
					"access_token":  currentAccess,
					"refresh_token": currentRefresh,
					"token_type":    "Bearer",
					"scope":         "mcp.read mcp.write mcp.orders.stage",
					"expires_in":    299,
				}
				mu.Unlock()
				_ = json.NewEncoder(w).Encode(resp)
				return
			}
			http.Error(w, "unsupported grant", http.StatusBadRequest)
			return

		case "/oauth2/api/v1/token/revoke":
			revoked.Store(true)
			w.WriteHeader(http.StatusOK)
			return

		case "/v1/api/mcp-public":
			mu.Lock()
			wantAuth := "Bearer " + currentAccess
			should401 := force401Once && r.Header.Get("Authorization") == "Bearer at-initial-1"
			if should401 {
				force401Once = false
			}
			mu.Unlock()
			if should401 || r.Header.Get("Authorization") != wantAuth {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"expired"}`))
				return
			}
			var rpc struct {
				ID     any `json:"id"`
				Params struct {
					Name      string         `json:"name"`
					Arguments map[string]any `json:"arguments"`
				} `json:"params"`
			}
			_ = json.NewDecoder(r.Body).Decode(&rpc)

			var structured any
			switch rpc.Params.Name {
			case "get_flow_type":
				flowCalls.Add(1)
				structured = map[string]any{"flow_type": "REVIEW_AND_APPROVE"}
			case "get_account_summary":
				structured = map[string]any{
					"currency":             "USD",
					"net_liquidation":      3.99,
					"buying_power":         0.61,
					"total_cash_value":     0.61,
					"gross_position_value": 3.37,
				}
			case "get_account_balances":
				structured = map[string]any{
					"balances": []map[string]any{
						{"currency": "BASE", "cash_balance": 0.61, "net_liquidation_value": 3.99},
						{"currency": "USD", "cash_balance": 0.61, "net_liquidation_value": 3.58},
						{"currency": "GBP", "cash_balance": 0.0, "net_liquidation_value": 0.31},
					},
				}
			case "get_account_positions":
				structured = map[string]any{
					"positions": []map[string]any{
						{"contract_id": 136155102, "contract_description": "VOO", "position": 0.0017, "market_price": 662.23, "currency": "USD", "average_price": 716.65, "asset_class": "STK"},
						{"contract_id": 320227571, "contract_description": "QQQ", "position": 0.0013, "market_price": 636.60, "currency": "USD", "average_price": 727.38, "asset_class": "STK"},
						{"contract_id": 909083, "contract_description": "HSBA", "position": 0.01, "market_price": 12.16, "currency": "GBP", "average_price": 114.05, "asset_class": "STK"},
					},
				}
			case "get_account_trades":
				structured = map[string]any{
					"trades": []map[string]any{
						{"execution_id": "ex-1", "symbol": "VOO", "side": "BUY", "size": 0.0017, "price": 716.65, "commission": 0.01, "currency": "USD", "trade_time": "2026-11-20T15:00:00Z"},
					},
				}
			case "get_account_orders":
				structured = map[string]any{"orders": []map[string]any{}}
			case "get_order_instructions":
				structured = map[string]any{
					"order_instructions": []map[string]any{
						{"id": "inst-999", "symbol": "FFAI", "side": "BUY", "order_type": "LIMIT", "quantity": 1, "limit_price": 0.05, "time_in_force": "DAY"},
					},
				}
			case "search_contracts":
				q, _ := rpc.Params.Arguments["query"].(string)
				if q == "FFAI" {
					structured = map[string]any{
						"results": []map[string]any{
							{"underlying_contract_id": 999999, "exchange": "MEXI", "symbol": "FFAI", "country_code": "MX", "sections": []map[string]any{{"security_type": "STK"}}},
							{"underlying_contract_id": 904230892, "exchange": "NASDAQ", "symbol": "FFAI", "country_code": "US", "sections": []map[string]any{{"security_type": "STK"}}},
						},
					}
				} else {
					structured = map[string]any{
						"results": []map[string]any{
							{"underlying_contract_id": 136155102, "exchange": "ARCA", "symbol": "VOO", "country_code": "US", "sections": []map[string]any{{"security_type": "STK"}}},
						},
					}
				}
			case "create_order_instruction":
				structured = map[string]any{
					"id":  "inst-999",
					"url": "https://portal.interactivebrokers.com/ai-instructions/inst-999",
				}
			case "delete_order_instruction":
				if rpc.Params.Arguments["id"] != "inst-999" {
					w.Header().Set("Content-Type", "application/json")
					_ = json.NewEncoder(w).Encode(map[string]any{
						"jsonrpc": "2.0",
						"id":      rpc.ID,
						"result": map[string]any{
							"isError": true,
							"content": []map[string]any{{"type": "text", "text": `{"message":"required property 'id' not found"}`}},
						},
					})
					return
				}
				structured = map[string]any{"deleted": true}
			default:
				structured = map[string]any{}
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      rpc.ID,
				"result": map[string]any{
					"isError":           false,
					"structuredContent": structured,
				},
			})
			return
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	dir := t.TempDir()
	store, err := sqlite.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	keys, err := security.LoadOrCreateKeyRing(dir)
	if err != nil {
		t.Fatalf("keyring: %v", err)
	}

	cfg := config.Default()
	cfg.IBKR.Enabled = true
	cfg.IBKR.Mode = "mcp"
	cfg.IBKR.MCPURL = srv.URL + "/v1/api/mcp-public"
	cfg.IBKR.Currencies = []string{"USD"}
	cfgMgr := config.NewManager(cfg, false)

	cli := NewClient(cfgMgr)
	cli.AttachTokenStore(store, keys)

	ctx := context.Background()

	// 1. Start OAuth (DCR + PKCE)
	start, err := cli.StartMCPOAuth(ctx, "https://folio.example.com/api/v1/ibkr/oauth/callback")
	if err != nil {
		t.Fatalf("StartMCPOAuth: %v", err)
	}
	u, err := url.Parse(start.AuthURL)
	if err != nil {
		t.Fatalf("parse auth url: %v", err)
	}
	if u.Query().Get("code_challenge_method") != "S256" || u.Query().Get("client_id") != "dcr-client-123" {
		t.Fatalf("unexpected authorize query: %s", start.AuthURL)
	}

	// 2. Complete OAuth -> persists encrypted token & fetches flow_type (which triggers 401 -> single refresh rotation!)
	tok, err := cli.CompleteMCPOAuth(ctx, "auth-code-ok", start.State)
	if err != nil {
		t.Fatalf("CompleteMCPOAuth: %v", err)
	}
	if tok.FlowType != "REVIEW_AND_APPROVE" {
		t.Fatalf("expected REVIEW_AND_APPROVE, got %q", tok.FlowType)
	}
	if refreshCalls.Load() != 1 {
		t.Fatalf("expected 1 refresh on initial 401 retry, got %d", refreshCalls.Load())
	}

	// 3. FetchPortfolio -> USD fractional positions synced, GBP position filtered with warning
	pf, err := cli.FetchPortfolio(ctx)
	if err != nil {
		t.Fatalf("FetchPortfolio: %v", err)
	}
	if len(pf.Accounts) != 1 || pf.Accounts[0].ID != MCPPrimaryAccountID {
		t.Fatalf("unexpected accounts: %+v", pf.Accounts)
	}
	if len(pf.Positions) != 2 {
		t.Fatalf("expected 2 USD positions (VOO, QQQ), got %d: %+v", len(pf.Positions), pf.Positions)
	}
	if pf.Positions[0].Quantity.String() != "0.0017" {
		t.Fatalf("expected fractional VOO qty 0.0017, got %s", pf.Positions[0].Quantity.String())
	}
	if len(pf.Warnings) == 0 || !strings.Contains(pf.Warnings[0], "HSBA/GBP") {
		t.Fatalf("expected GBP filter warning, got %+v", pf.Warnings)
	}
	if pf.Cash[0].Amount.StringFixed(2) != "0.61" || pf.Cash[0].LiquidationValue.StringFixed(2) != "3.58" {
		t.Fatalf("unexpected cash balance: %+v", pf.Cash[0])
	}

	// 4. FetchTransactions
	txs, err := cli.FetchTransactions(ctx, MCPPrimaryAccountID, time.Now().Add(-24*time.Hour), time.Now())
	if err != nil || len(txs) != 1 || txs[0].Symbol != "VOO" {
		t.Fatalf("unexpected transactions: err=%v txs=%+v", err, txs)
	}

	// 5. Proactive Keepalive rotates single-use refresh_token & pings MCP
	beforeRef := refreshCalls.Load()
	beforeFlow := flowCalls.Load()
	if _, err := cli.KeepaliveMCP(ctx, true); err != nil {
		t.Fatalf("KeepaliveMCP: %v", err)
	}
	if refreshCalls.Load() != beforeRef+1 || flowCalls.Load() != beforeFlow+1 {
		t.Fatalf("expected keepalive refresh+ping, got ref=%d flow=%d", refreshCalls.Load(), flowCalls.Load())
	}

	// 6. Re-authorization reuses existing registered client_id for matching redirect_uri without hitting DCR again
	reauth, err := cli.StartMCPOAuth(ctx, "https://folio.example.com/api/v1/ibkr/oauth/callback")
	if err != nil {
		t.Fatalf("StartMCPOAuth reuse: %v", err)
	}
	ru, err := url.Parse(reauth.AuthURL)
	if err != nil || ru.Query().Get("client_id") != "dcr-client-123" {
		t.Fatalf("expected reused client_id dcr-client-123, got %s", reauth.AuthURL)
	}

	// 7. Order guard: MCP rejects fractional & STOP orders cleanly, resolves US results[] schema, lists & deletes instructions via id
	prevFrac, err := cli.PreviewOrder(ctx, MCPPrimaryAccountID, domain.OrderSpec{
		Symbol: "VOO", Side: "BUY", OrderType: "MARKET", OrderMode: "SHARES", Quantity: 0.25,
	})
	if err != nil || len(prevFrac.Rejects) == 0 {
		t.Fatalf("expected fractional reject in MCP mode, got err=%v prev=%+v", err, prevFrac)
	}
	stopPx := 0.15
	prevStop, err := cli.PreviewOrder(ctx, MCPPrimaryAccountID, domain.OrderSpec{
		Symbol: "FFAI", Side: "BUY", OrderType: "STOP", OrderMode: "SHARES", Quantity: 1, StopPrice: &stopPx,
	})
	if err != nil || len(prevStop.Rejects) == 0 {
		t.Fatalf("expected STOP reject in REVIEW_AND_APPROVE mode, got err=%v prev=%+v", err, prevStop)
	}
	limPx := 0.05
	prevFFAI, err := cli.PreviewOrder(ctx, MCPPrimaryAccountID, domain.OrderSpec{
		Symbol: "FFAI", Side: "BUY", OrderType: "LIMIT", OrderMode: "SHARES", Quantity: 1, Price: &limPx,
	})
	if err != nil || len(prevFFAI.Rejects) > 0 {
		t.Fatalf("expected FFAI LIMIT preview to resolve US contract and pass, got err=%v prev=%+v", err, prevFFAI)
	}
	instID, st, err := cli.PlaceOrder(ctx, MCPPrimaryAccountID, domain.OrderSpec{
		Symbol: "FFAI", Side: "BUY", OrderType: "LIMIT", OrderMode: "SHARES", Quantity: 1, Price: &limPx,
	})
	if err != nil || instID != "inst-999" || st != "AWAITING_MANUAL_REVIEW" {
		t.Fatalf("unexpected PlaceOrder result: id=%q st=%q err=%v", instID, st, err)
	}
	orders, err := cli.ListOrders(ctx, MCPPrimaryAccountID, 14, "")
	if err != nil || len(orders) != 1 || orders[0].OrderID != "inst-999" || orders[0].Editable || !orders[0].Cancelable {
		t.Fatalf("expected ListOrders to include non-editable cancelable instruction inst-999, got err=%v orders=%+v", err, orders)
	}
	if _, repErr := cli.ReplaceOrder(ctx, MCPPrimaryAccountID, "inst-999", domain.OrderSpec{
		Symbol: "FFAI", Side: "BUY", OrderType: "LIMIT", OrderMode: "SHARES", Quantity: 1, Price: &limPx,
	}); repErr == nil {
		t.Fatalf("expected ReplaceOrder to fail cleanly in REVIEW_AND_APPROVE mode")
	}
	if err := cli.CancelOrder(ctx, MCPPrimaryAccountID, "inst-999"); err != nil {
		t.Fatalf("CancelOrder instruction failed: %v", err)
	}

	// 7. Disconnect revokes token and clears SQLite
	if err := cli.DisconnectMCP(ctx); err != nil {
		t.Fatalf("DisconnectMCP: %v", err)
	}
	if !revoked.Load() {
		t.Fatalf("expected upstream revoke call")
	}
	after, _ := cli.LoadMCPTokens(ctx)
	if after.RefreshToken != "" {
		t.Fatalf("expected token deleted from sqlite")
	}
}
