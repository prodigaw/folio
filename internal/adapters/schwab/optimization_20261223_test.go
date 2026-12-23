package schwab

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/config"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

func TestAccountNumbersCachingAndAutoRefreshOnUnknownAccount(t *testing.T) {
	var acctNumCalls atomic.Int32
	var returnSecondAccount atomic.Bool

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/trader/v1/accounts/accountNumbers":
			acctNumCalls.Add(1)
			if returnSecondAccount.Load() {
				_, _ = w.Write([]byte(`[{"accountNumber":"11112222","hashValue":"HASH1"},{"accountNumber":"33334444","hashValue":"HASH2"}]`))
				return
			}
			_, _ = w.Write([]byte(`[{"accountNumber":"11112222","hashValue":"HASH1"}]`))
		case "/trader/v1/accounts":
			if returnSecondAccount.Load() {
				_, _ = w.Write([]byte(`[
					{"securitiesAccount":{"accountNumber":"11112222","type":"MARGIN","currentBalances":{"cashBalance":1000,"buyingPower":2000,"liquidationValue":1000},"positions":[]}},
					{"securitiesAccount":{"accountNumber":"33334444","type":"CASH","currentBalances":{"cashBalance":500,"buyingPower":500,"liquidationValue":500},"positions":[]}}
				]`))
				return
			}
			_, _ = w.Write([]byte(`[
				{"securitiesAccount":{"accountNumber":"11112222","type":"MARGIN","currentBalances":{"cashBalance":1000,"buyingPower":2000,"liquidationValue":1000},"positions":[]}}
			]`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	cfg := config.Default()
	cfg.Schwab.Enabled = true
	cfg.Schwab.Mode = "api"
	cfg.Schwab.BaseURL = ts.URL
	cfgMgr := config.NewManager(cfg, false)
	keys := security.NewEphemeralKeyRing()
	cli := NewClient(cfgMgr, store, keys)
	cli.SetRetryBaseDelay(time.Millisecond)
	if err := cli.SaveTokens(context.Background(), TokenSet{
		AccessToken:      "valid-access-token",
		RefreshToken:     "valid-refresh-token",
		AccessExpiresAt:  time.Now().Add(time.Hour).Unix(),
		RefreshExpiresAt: time.Now().Add(24 * time.Hour).Unix(),
	}); err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()
	res1, err := cli.FetchPortfolio(ctx)
	if err != nil || len(res1.Accounts) != 1 {
		t.Fatalf("first FetchPortfolio failed: accts=%d err=%v", len(res1.Accounts), err)
	}
	res2, err := cli.FetchPortfolio(ctx)
	if err != nil || len(res2.Accounts) != 1 {
		t.Fatalf("second FetchPortfolio failed: accts=%d err=%v", len(res2.Accounts), err)
	}
	if got := acctNumCalls.Load(); got != 1 {
		t.Fatalf("expected /accountNumbers to be cached across polls (1 call), got %d", got)
	}

	// If a new account appears in /accounts, cached /accountNumbers refreshes automatically once
	returnSecondAccount.Store(true)
	res3, err := cli.FetchPortfolio(ctx)
	if err != nil || len(res3.Accounts) != 2 {
		t.Fatalf("expected auto-refresh to discover 2nd account, got accts=%d err=%v", len(res3.Accounts), err)
	}
	if got := acctNumCalls.Load(); got != 2 {
		t.Fatalf("expected 2 total /accountNumbers calls after new account discovery, got %d", got)
	}
}

func TestNormalizeSchwabTx_ADRWithholdingVsADRFee(t *testing.T) {
	// Foreign dividend withholding on an ADR security must be tagged WITHHOLDING (NOT ADR_FEE)
	whtRaw := map[string]any{
		"activityId":  "90001",
		"type":        "FOREIGN_TAX",
		"subAccount":  "CASH",
		"time":        "2026-06-15T14:00:00Z",
		"tradeDate":   "2026-06-15",
		"netAmount":   -21.00,
		"description": "TAIWAN SEMICONDUCTOR MFG CO SPONSORED ADR FOREIGN TAX WITHHELD",
		"transferItems": []any{
			map[string]any{
				"instrument": map[string]any{"assetType": "EQUITY", "symbol": "TSM"},
			},
		},
	}
	whtTx, ok := normalizeSchwabTx(whtRaw, "h1", "…1234")
	if !ok {
		t.Fatal("expected withholding tx to normalize")
	}
	if whtTx.TxType != "TAX" || whtTx.SubType[:12] != "WITHHOLDING|" {
		t.Fatalf("expected WITHHOLDING subtype for ADR foreign tax, got type=%q sub=%q", whtTx.TxType, whtTx.SubType)
	}

	// Actual ADR pass-through custody fee must be tagged ADR_FEE
	feeRaw := map[string]any{
		"activityId":  "90002",
		"type":        "TAX",
		"subAccount":  "CASH",
		"time":        "2026-06-16T14:00:00Z",
		"tradeDate":   "2026-06-16",
		"netAmount":   -1.50,
		"description": "TSM ADR PASS-THROUGH FEE",
		"transferItems": []any{
			map[string]any{
				"instrument": map[string]any{"assetType": "EQUITY", "symbol": "TSM"},
			},
		},
	}
	feeTx, ok := normalizeSchwabTx(feeRaw, "h1", "…1234")
	if !ok {
		t.Fatal("expected ADR fee tx to normalize")
	}
	if feeTx.TxType != "TAX" || feeTx.SubType[:8] != "ADR_FEE|" {
		t.Fatalf("expected ADR_FEE subtype for ADR pass-through fee, got type=%q sub=%q", feeTx.TxType, feeTx.SubType)
	}
}
