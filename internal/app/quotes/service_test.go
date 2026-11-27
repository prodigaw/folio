package quotes

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/adapters/schwab"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

func writeTempEd25519Key(t *testing.T, dir string) string {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("gen ed25519: %v", err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatalf("marshal pkcs8: %v", err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
	p := filepath.Join(dir, "moomoo.pem")
	if err := os.WriteFile(p, pemBytes, 0o600); err != nil {
		t.Fatalf("write pem: %v", err)
	}
	return p
}

func TestKlinesUsesSchwabPrimaryAndFallsBackToMoomoo(t *testing.T) {
	schwabShouldFail := false
	schwabCalls := 0
	moomooCalls := 0

	schwabSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		schwabCalls++
		if schwabShouldFail {
			http.Error(w, "schwab temporary outage", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		base := time.Date(1999, 1, 22, 16, 0, 0, 0, time.UTC)
		candles := make([]map[string]any, 0, 450)
		for i := 0; i < 450; i++ {
			candles = append(candles, map[string]any{
				"datetime": base.AddDate(0, 0, i).UnixMilli(),
				"open":     1.0, "high": 1.2, "low": 0.9, "close": 1.1, "volume": 100000,
			})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"empty": false, "candles": candles})
	}))
	defer schwabSrv.Close()

	moomooSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		moomooCalls++
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{
				"kline_list": []map[string]any{
					{"timestamp": int64(1700000000), "open": 100, "high": 102, "low": 99, "close": 101, "volume": 50000},
					{"timestamp": int64(1700086400), "open": 101, "high": 103, "low": 100, "close": 102, "volume": 60000},
				},
			},
		})
	}))
	defer moomooSrv.Close()

	dir := t.TempDir()
	pemPath := writeTempEd25519Key(t, dir)

	cfg := config.Default()
	cfg.Schwab.Enabled = true
	cfg.Schwab.Mode = "api"
	cfg.Schwab.BaseURL = schwabSrv.URL
	cfg.Moomoo.Enabled = true
	cfg.Moomoo.BaseURL = moomooSrv.URL
	cfg.Moomoo.AppKeyID = "test-app-key"
	cfg.Moomoo.AppKeyPEM = pemPath

	cfgMgr := config.NewManager(cfg, false)
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("sqlite open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	keys := security.NewEphemeralKeyRing()

	sc := schwab.NewClient(cfgMgr, store, keys)
	if err := sc.SaveTokens(context.Background(), schwab.TokenSet{
		AccessToken:      "tok",
		RefreshToken:     "ref",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: time.Now().Add(7 * 24 * time.Hour).Unix(),
	}); err != nil {
		t.Fatalf("save tokens: %v", err)
	}
	mm := moomoo.NewRestClient(cfgMgr)
	svc := NewService(cfgMgr, store, domain.NewMarketClock(), mm, sc, nil)

	// 1. Primary path: Schwab succeeds -> returns full 450 bars without calling moomoo
	bars, src, err := svc.Klines(context.Background(), "NVDA", 2, 0, false, false)
	if err != nil {
		t.Fatalf("Klines primary failed: %v", err)
	}
	if src != "schwab" || len(bars) != 450 {
		t.Fatalf("expected schwab primary with 450 bars, got src=%q len=%d", src, len(bars))
	}
	if moomooCalls != 0 {
		t.Fatalf("expected moomoo not called when schwab succeeds, got %d calls", moomooCalls)
	}

	// 2. Fallback path: Schwab fails -> seamlessly falls back to moomoo
	schwabShouldFail = true
	barsFb, srcFb, err := svc.Klines(context.Background(), "AAPL", 2, 0, false, false)
	if err != nil {
		t.Fatalf("Klines fallback failed: %v", err)
	}
	if srcFb != "moomoo" || len(barsFb) != 2 {
		t.Fatalf("expected moomoo fallback with 2 bars, got src=%q len=%d", srcFb, len(barsFb))
	}
	if schwabCalls < 2 || moomooCalls != 1 {
		t.Fatalf("expected schwab attempted then moomoo called once, got schwab=%d moomoo=%d", schwabCalls, moomooCalls)
	}
}

func TestMockPulseUsesNDXIndexScale(t *testing.T) {
	items := GenerateMockPulse()
	found := false
	for _, it := range items {
		if it.Symbol == "SPY" || it.Symbol == "QQQ" {
			t.Fatalf("did not expect ETF %q in GenerateMockPulse, got %+v", it.Symbol, items)
		}
		if it.Label == "纳指100" {
			found = true
			if it.Symbol != ".NDX" {
				t.Fatalf("expected 纳指100 symbol to be .NDX, got %q", it.Symbol)
			}
			if it.Price < 10000 {
				t.Fatalf("expected .NDX index-level price > 10000, got %.2f", it.Price)
			}
		}
	}
	if !found {
		t.Fatalf("expected 纳指100 item in GenerateMockPulse, got %+v", items)
	}
}

func TestRefreshBenchmarksExcludesSPYAndUsesNDX(t *testing.T) {
	schwabIncludeNDX := true
	schwabSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/marketdata/v1/quotes" {
			resp := map[string]any{
				"$SPX": map[string]any{"quote": map[string]any{"lastPrice": 6000.5, "closePrice": 5980.0}},
				"$VIX": map[string]any{"quote": map[string]any{"lastPrice": 15.2, "closePrice": 15.8}},
			}
			if schwabIncludeNDX {
				resp["$NDX"] = map[string]any{"quote": map[string]any{"lastPrice": 21500.25, "closePrice": 21300.0}}
			}
			_ = json.NewEncoder(w).Encode(resp)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"empty": true, "candles": []any{}})
	}))
	defer schwabSrv.Close()

	moomooSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ret_code": 0,
			"data": map[string]any{
				"snapshot_list": []map[string]any{
					{"code": "US..NDX", "last_price": 21610.5, "prev_close_price": 21400.0},
				},
			},
		})
	}))
	defer moomooSrv.Close()

	dir := t.TempDir()
	pemPath := writeTempEd25519Key(t, dir)
	cfg := config.Default()
	cfg.Schwab.Enabled = true
	cfg.Schwab.Mode = "api"
	cfg.Schwab.BaseURL = schwabSrv.URL
	cfg.Moomoo.Enabled = true
	cfg.Moomoo.BaseURL = moomooSrv.URL
	cfg.Moomoo.AppKeyID = "test-app-key"
	cfg.Moomoo.AppKeyPEM = pemPath

	cfgMgr := config.NewManager(cfg, false)
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("sqlite open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	keys := security.NewEphemeralKeyRing()
	sc := schwab.NewClient(cfgMgr, store, keys)
	if err := sc.SaveTokens(context.Background(), schwab.TokenSet{
		AccessToken: "tok", RefreshToken: "ref",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: time.Now().Add(7 * 24 * time.Hour).Unix(),
	}); err != nil {
		t.Fatalf("save tokens: %v", err)
	}
	svc := NewService(cfgMgr, store, domain.NewMarketClock(), moomoo.NewRestClient(cfgMgr), sc, nil)

	// 1. Schwab returns $SPX, $NDX, $VIX -> pulse contains exactly 3 indices (no SPY)
	items := svc.RefreshBenchmarks(context.Background())
	if len(items) != 3 || items[0].Symbol != "$SPX" || items[1].Symbol != ".NDX" || items[2].Symbol != "$VIX" {
		t.Fatalf("expected [$SPX, .NDX, $VIX], got %+v", items)
	}

	// 2. Schwab omits $NDX -> supplemented from moomoo US..NDX right after $SPX (still no SPY)
	schwabIncludeNDX = false
	items2 := svc.RefreshBenchmarks(context.Background())
	if len(items2) != 3 || items2[0].Symbol != "$SPX" || items2[1].Symbol != ".NDX" || items2[1].Source != "moomoo" || items2[2].Symbol != "$VIX" {
		t.Fatalf("expected moomoo-supplemented [$SPX, .NDX, $VIX], got %+v", items2)
	}
}

func TestMergeKlineBarsAppendsNewerIntradayCandles(t *testing.T) {
	base := []domain.KlineBar{
		{Time: 1700000000, Open: 100, High: 101, Low: 99, Close: 100.5, Volume: 1000},
		{Time: 1700000300, Open: 100.5, High: 102, Low: 100, Close: 101.5, Volume: 2000},
	}
	extra := []domain.KlineBar{
		{Time: 1700000300, Open: 100.5, High: 102.2, Low: 100, Close: 101.8, Volume: 2200},
		{Time: 1700000600, Open: 101.8, High: 103, Low: 101.5, Close: 102.5, Volume: 3000},
	}
	merged := mergeKlineBars(base, extra)
	if len(merged) != 3 {
		t.Fatalf("expected 3 deduplicated bars, got %d: %+v", len(merged), merged)
	}
	if merged[1].Close != 101.8 || merged[2].Time != 1700000600 || merged[2].Close != 102.5 {
		t.Fatalf("unexpected merged bars: %+v", merged)
	}
}

func TestBenchmarkBarsForRangeIntradayMergesExtendedAndOvernightTicks(t *testing.T) {
	nowTS := time.Now().UTC().Truncate(5 * time.Minute).Unix()
	schwabSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/marketdata/v1/pricehistory" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"empty": false,
				"candles": []map[string]any{
					{"datetime": (nowTS - 1200) * 1000, "open": 500, "high": 501, "low": 499, "close": 500.5, "volume": 10000},
					{"datetime": (nowTS - 600) * 1000, "open": 500.5, "high": 502, "low": 500, "close": 501.5, "volume": 12000},
				},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{})
	}))
	defer schwabSrv.Close()

	cfg := config.Default()
	cfg.Schwab.Enabled = true
	cfg.Schwab.Mode = "api"
	cfg.Schwab.BaseURL = schwabSrv.URL
	cfgMgr := config.NewManager(cfg, false)
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("sqlite open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	keys := security.NewEphemeralKeyRing()
	sc := schwab.NewClient(cfgMgr, store, keys)
	if err := sc.SaveTokens(context.Background(), schwab.TokenSet{
		AccessToken: "tok", RefreshToken: "ref",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: time.Now().Add(7 * 24 * time.Hour).Unix(),
	}); err != nil {
		t.Fatalf("save tokens: %v", err)
	}
	// Seed a recorded overnight/live SQLite intraday tick
	if err := store.UpsertBenchmarkBars(context.Background(), []domain.BenchmarkBar{
		{Symbol: "QQQ", Granularity: "intraday", BarDate: time.Unix(nowTS-300, 0).UTC().Format("2006-01-02T15:04:05Z"), Timestamp: nowTS - 300, Open: 503, High: 503, Low: 503, Close: 503.0},
	}); err != nil {
		t.Fatalf("upsert intraday bar: %v", err)
	}

	svc := NewService(cfgMgr, store, domain.NewMarketClock(), moomoo.NewRestClient(cfgMgr), sc, nil)
	rows := []domain.EquitySnapshot{
		{Granularity: "intraday", Day: time.Unix(nowTS-1200, 0).UTC().Format("2006-01-02"), Timestamp: nowTS - 1200, Total: 100},
		{Granularity: "intraday", Day: time.Unix(nowTS-300, 0).UTC().Format("2006-01-02"), Timestamp: nowTS - 300, Total: 101},
	}
	bars := svc.BenchmarkBarsForRange(context.Background(), "QQQ", "1d", rows)
	if len(bars) < 3 {
		t.Fatalf("expected >= 3 merged intraday benchmark bars (extended 5m + overnight SQLite), got %d: %+v", len(bars), bars)
	}
	if bars[0].Close != 500.5 || bars[1].Close != 501.5 || bars[2].Close != 503.0 {
		t.Fatalf("unexpected merged intraday benchmark bar closes: %+v", bars)
	}
}
