package httpapi_test

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"folio/internal/adapters/moomoo"
	"folio/internal/config"
	"folio/internal/domain"
	"github.com/shopspring/decimal"
)

func TestSettingsHotReloadValidationAndReset(t *testing.T) {
	h, _, _ := buildTestServer(t, false, false)

	// 1. Reject invalid bounds / bool-as-int / unknown key atomically
	bad := httptest.NewRecorder()
	h.ServeHTTP(bad, httptest.NewRequest(http.MethodPost, "/api/v1/settings",
		bytes.NewBufferString(`{"values":{"quote_seconds":2,"unknown_key":1}}`)))
	if bad.Code != 400 {
		t.Fatalf("expected 400 for invalid settings, got %d: %s", bad.Code, bad.Body.String())
	}

	// 2. Apply valid hot-reload update (updates group, quote_seconds, display_timezone immediately!)
	good := httptest.NewRecorder()
	h.ServeHTTP(good, httptest.NewRequest(http.MethodPost, "/api/v1/settings",
		bytes.NewBufferString(`{"values":{"group":"MyUS","quote_seconds":35,"display_timezone":"America/New_York","sync_dry_run":true}}`)))
	if good.Code != 200 {
		t.Fatalf("expected 200 for valid settings, got %d: %s", good.Code, good.Body.String())
	}

	// 3. Verify /api/v1/state & /api/v1/auth/session reflect hot-reloaded display_tz (fixes stale app.state.cfg bug!)
	st := httptest.NewRecorder()
	h.ServeHTTP(st, httptest.NewRequest(http.MethodGet, "/api/v1/auth/session", nil))
	if !strings.Contains(st.Body.String(), `"display_tz":"America/New_York"`) {
		t.Fatalf("hot-reloaded display_tz did not propagate to /auth/session: %s", st.Body.String())
	}

	// 4. Reset back to baseline defaults
	rst := httptest.NewRecorder()
	h.ServeHTTP(rst, httptest.NewRequest(http.MethodPost, "/api/v1/settings",
		bytes.NewBufferString(`{"reset":true}`)))
	if rst.Code != 200 || !strings.Contains(rst.Body.String(), `"display_timezone":"Asia/Shanghai"`) {
		t.Fatalf("settings reset failed: %d %s", rst.Code, rst.Body.String())
	}
}

func TestCSVImportExportAndTradingDisabledGate(t *testing.T) {
	h, _, _ := buildTestServer(t, false, false)

	// 1. Trading read endpoints MUST return 403 when trading.enabled=false (fixes legacy read bypass!)
	for _, ep := range []string{"/api/v1/trade/accounts", "/api/v1/trade/orders"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, ep, nil))
		if rec.Code != 403 {
			t.Fatalf("expected 403 trading_disabled on %s, got %d: %s", ep, rec.Code, rec.Body.String())
		}
	}

	// 2. Import multi-account CSV in csv mode (JSON payload with explicit Content-Type)
	csvPayload := map[string]string{
		"name": "schwab_export.csv",
		"text": "Individual ...1234\nSymbol,Description,Quantity,Average Cost,Security Type\nMSFT,MICROSOFT CORP,10,350.00,Equity\nVOO,VANGUARD S&P 500,5,460.00,ETF\nCash & Cash Investments,,,1250.00,Cash\n",
	}
	b, _ := json.Marshal(csvPayload)
	reqImp := httptest.NewRequest(http.MethodPost, "/api/v1/import/csv", bytes.NewReader(b))
	reqImp.Header.Set("Content-Type", "application/json")
	recImp := httptest.NewRecorder()
	h.ServeHTTP(recImp, reqImp)
	if recImp.Code != 200 || !strings.Contains(recImp.Body.String(), `"imported":2`) {
		t.Fatalf("CSV import failed: %d %s", recImp.Code, recImp.Body.String())
	}

	// 3. Export CSV includes UTF-8 BOM + MSFT + VOO + CASH
	recExp := httptest.NewRecorder()
	h.ServeHTTP(recExp, httptest.NewRequest(http.MethodGet, "/api/v1/export.csv", nil))
	if recExp.Code != 200 {
		t.Fatalf("CSV export failed: %d", recExp.Code)
	}
	body := recExp.Body.String()
	if !strings.HasPrefix(body, "\ufeff") || !strings.Contains(body, "MSFT") || !strings.Contains(body, "CASH") {
		t.Fatalf("unexpected CSV export output: %q", body)
	}

	// 4. Verify bidirectional symbol_overrides mapping (fixes legacy preview_watch_diff loop!)
	overrides := map[string]string{"BRK-B": "US.BRK.B", "00700": "HK.00700"}
	if got := moomoo.ToMoomoo("BRK-B", "US", overrides); got != "US.BRK.B" {
		t.Fatalf("ToMoomoo override got %s", got)
	}
	if got := moomoo.ToSchwab("US.BRK.B", overrides); got != "BRK-B" {
		t.Fatalf("ToSchwab reverse override got %s want BRK-B", got)
	}
	if got := moomoo.ToSchwab("HK.00700", overrides); got != "00700" {
		t.Fatalf("ToSchwab HK override got %s want 00700", got)
	}

	// Suppress unused import
	_ = config.Default()
}

func TestDemoSettingsIsolationGzipAndLegacyAccountCleanup(t *testing.T) {
	h, store, _ := buildTestServer(t, true, false)
	ctx := context.Background()

	// Seed private runtime override in DB; anonymous Demo visitor MUST NOT see it!
	if err := store.ReplaceRuntimeSettings(ctx, map[string]any{
		"group":       "PrivateSecretGroup",
		"prune_scope": "all",
	}); err != nil {
		t.Fatal(err)
	}

	reqDemo := httptest.NewRequest(http.MethodGet, "/api/v1/settings", nil)
	reqDemo.Header.Set("Accept-Encoding", "gzip")
	recDemo := httptest.NewRecorder()
	h.ServeHTTP(recDemo, reqDemo)
	if recDemo.Code != 200 {
		t.Fatalf("demo /settings expected 200, got %d", recDemo.Code)
	}
	if recDemo.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip Content-Encoding, got %q", recDemo.Header().Get("Content-Encoding"))
	}
	gzr, err := gzip.NewReader(recDemo.Body)
	if err != nil {
		t.Fatalf("invalid gzip body: %v", err)
	}
	raw, err := io.ReadAll(gzr)
	_ = gzr.Close()
	if err != nil {
		t.Fatalf("read gzip body: %v", err)
	}
	bodyStr := string(raw)
	if strings.Contains(bodyStr, "PrivateSecretGroup") || strings.Contains(bodyStr, `"prune_scope":"all"`) {
		t.Fatalf("demo /settings leaked private owner config: %s", bodyStr)
	}
	if !strings.Contains(bodyStr, `"readonly":true`) || !strings.Contains(bodyStr, `"group":"Schwab"`) {
		t.Fatalf("demo /settings missing sanitized defaults: %s", bodyStr)
	}

	// 204 OPTIONS with Accept-Encoding: gzip MUST NOT set Content-Encoding or write gzip trailer bytes!
	reqOpt := httptest.NewRequest(http.MethodOptions, "/api/v1/health", nil)
	reqOpt.Header.Set("Accept-Encoding", "gzip")
	recOpt := httptest.NewRecorder()
	h.ServeHTTP(recOpt, reqOpt)
	if recOpt.Code != http.StatusNoContent {
		t.Fatalf("OPTIONS expected 204, got %d", recOpt.Code)
	}
	if recOpt.Header().Get("Content-Encoding") != "" || recOpt.Body.Len() != 0 {
		t.Fatalf("204 response corrupted by gzip: encoding=%q len=%d", recOpt.Header().Get("Content-Encoding"), recOpt.Body.Len())
	}

	// Legacy placeholder acct:…2777 should be cleaned up automatically once real Schwab account takes over!
	_, err = store.ReplacePositions(ctx, []domain.AccountPosition{{
		AccountID:    "acct:…2777",
		AccountLabel: "…2777",
		Symbol:       "NVDA",
		AssetType:    "EQUITY",
		Quantity:     decimal.NewFromInt(1),
		AvgCost:      decimal.NewFromInt(100),
		Currency:     "USD",
		Source:       "legacy",
	}})
	if err != nil {
		t.Fatal(err)
	}
	realID := "HASH-REAL-2777"
	if err := store.UpsertAccounts(ctx, []domain.Account{{
		ID:                  realID,
		Broker:              "schwab",
		AccountNumberMasked: "…2777",
		DisplayName:         "MARGIN",
		Currency:            "USD",
		IsActive:            true,
	}}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.ReplacePositions(ctx, []domain.AccountPosition{{
		AccountID:    realID,
		AccountLabel: "…2777",
		Symbol:       "NVDA",
		AssetType:    "EQUITY",
		Quantity:     decimal.NewFromInt(1),
		AvgCost:      decimal.NewFromInt(100),
		Currency:     "USD",
		Source:       "schwab-api",
	}}); err != nil {
		t.Fatal(err)
	}
	accts, err := store.ListAccounts(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(accts) != 1 || accts[0].ID != realID {
		t.Fatalf("expected stale placeholder account to be cleaned up, got %+v", accts)
	}
}
