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
	"strings"
	"sync"
	"sync/atomic"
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
			"ret_code": 0,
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
	sc.SetRetryBaseDelay(time.Millisecond)
	if err := sc.SaveTokens(context.Background(), schwab.TokenSet{
		AccessToken:      "tok",
		RefreshToken:     "ref",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: time.Now().Add(7 * 24 * time.Hour).Unix(),
	}); err != nil {
		t.Fatalf("save tokens: %v", err)
	}
	mm := moomoo.NewRestClient(cfgMgr)
	mm.SetTimings(time.Millisecond, 0)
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

func TestDailyKlineSQLiteIncrementalCacheAndSplitFallback(t *testing.T) {
	var seenStartDates []string
	splitFactor := 1.0
	base := time.Date(2024, 1, 2, 14, 30, 0, 0, time.UTC)

	schwabSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/marketdata/v1/pricehistory" {
			http.NotFound(w, r)
			return
		}
		q := r.URL.Query()
		startDate := q.Get("startDate")
		seenStartDates = append(seenStartDates, startDate)
		w.Header().Set("Content-Type", "application/json")

		// Full history request (1970-01-02 = 86400000ms): return 40 bars
		if startDate == "86400000" {
			candles := make([]map[string]any, 0, 40)
			for i := 0; i < 40; i++ {
				px := (100.0 + float64(i)) * splitFactor
				candles = append(candles, map[string]any{
					"datetime": base.AddDate(0, 0, i).UnixMilli(),
					"open":     px, "high": px + 1, "low": px - 1, "close": px, "volume": 100000,
				})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"empty": false, "candles": candles})
			return
		}

		// Incremental tail request: return bars 35..41 (with 2 brand new days)
		candles := make([]map[string]any, 0, 7)
		for i := 35; i < 42; i++ {
			px := (100.0 + float64(i)) * splitFactor
			candles = append(candles, map[string]any{
				"datetime": base.AddDate(0, 0, i).UnixMilli(),
				"open":     px, "high": px + 1, "low": px - 1, "close": px, "volume": 120000,
			})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"empty": false, "candles": candles})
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
	_ = sc.SaveTokens(context.Background(), schwab.TokenSet{
		AccessToken: "tok", RefreshToken: "ref",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: time.Now().Add(7 * 24 * time.Hour).Unix(),
	})

	svc := NewService(cfgMgr, store, domain.NewMarketClock(), nil, sc, nil)

	// 1. First fetch: cold cache -> full history fetch (40 bars) & persisted in SQLite
	bars1, src1, err := svc.Klines(context.Background(), "MSFT", 2, 0, false, false)
	if err != nil || src1 != "schwab" || len(bars1) != 40 {
		t.Fatalf("first fetch unexpected: len=%d src=%q err=%v", len(bars1), src1, err)
	}
	if len(seenStartDates) != 1 || seenStartDates[0] != "86400000" {
		t.Fatalf("expected initial full history startDate=86400000, got %v", seenStartDates)
	}

	// 2. Simulate restart (new Service sharing same SQLite store): must fetch incremental tail only & merge to 42 bars
	svc2 := NewService(cfgMgr, store, domain.NewMarketClock(), nil, sc, nil)
	bars2, src2, err := svc2.Klines(context.Background(), "MSFT", 2, 0, false, false)
	if err != nil || src2 != "schwab" || len(bars2) != 42 {
		t.Fatalf("incremental fetch unexpected: len=%d src=%q err=%v", len(bars2), src2, err)
	}
	if len(seenStartDates) != 2 || seenStartDates[1] == "86400000" {
		t.Fatalf("expected second fetch to use incremental startDate, got %v", seenStartDates)
	}

	// 3. Simulate a 2-for-1 split adjustment on upstream -> divergence detected -> automatic full refresh
	splitFactor = 0.5
	svc3 := NewService(cfgMgr, store, domain.NewMarketClock(), nil, sc, nil)
	bars3, _, err := svc3.Klines(context.Background(), "MSFT", 2, 0, false, false)
	if err != nil || len(bars3) != 40 || bars3[0].Close != 50.0 {
		t.Fatalf("expected split divergence to trigger full refresh with adjusted close 50.0, got len=%d first=%+v err=%v", len(bars3), bars3[0], err)
	}
	if len(seenStartDates) != 4 || seenStartDates[3] != "86400000" {
		t.Fatalf("expected split divergence to issue full startDate=86400000 after tail check, got %v", seenStartDates)
	}
}

func TestApplyLiveQuoteToPeriodBarsUpdatesWeeklyAndMonthly(t *testing.T) {
	clock := domain.NewMarketClock()
	loc := clock.InET(time.Now()).Location()
	// Wednesday 2026-11-25 11:00 ET
	nowET := time.Date(2026, 11, 25, 11, 0, 0, 0, loc)
	openET := time.Date(2026, 11, 25, 9, 30, 0, 0, loc)

	// Weekly bar from Monday 2026-11-23 (same ISO week) -> updated in place
	monET := time.Date(2026, 11, 23, 9, 30, 0, 0, loc)
	wBars := []domain.KlineBar{
		{Time: monET.Unix(), Open: 100, High: 105, Low: 99, Close: 103, Volume: 10000},
	}
	gotW := applyLiveQuoteToPeriodBars(wBars, 3, nowET, openET, 104, 110, 102, 109, 5000, clock.InET)
	if len(gotW) != 1 || gotW[0].Close != 109 || gotW[0].High != 110 || gotW[0].Low != 99 {
		t.Fatalf("expected weekly live bar updated in place, got %+v", gotW)
	}

	// Monthly bar from October 2026 (previous month) -> appends new November bar
	octET := time.Date(2026, 10, 30, 9, 30, 0, 0, loc)
	mBars := []domain.KlineBar{
		{Time: octET.Unix(), Open: 90, High: 100, Low: 88, Close: 98, Volume: 50000},
	}
	gotM := applyLiveQuoteToPeriodBars(mBars, 4, nowET, openET, 104, 110, 102, 109, 5000, clock.InET)
	if len(gotM) != 2 || gotM[1].Close != 109 || gotM[1].Time != openET.Unix() {
		t.Fatalf("expected new monthly bar appended, got %+v", gotM)
	}
}

func TestBenchmarkBarsAvoidsSameDayDailyLookAheadAndParsesMoomooNumericTimeKey(t *testing.T) {
	// 1) Schwab fails (invalid_grant) & Moomoo returns numeric epoch-ms time_key bars!
	schwabSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/marketdata/v1/quotes" {
			// Weekend quote where closePrice == lastPrice but netChange carries Friday's real move!
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"$SPX": map[string]any{"quote": map[string]any{"lastPrice": 7297.49, "closePrice": 7297.49, "netChange": 107.49}},
				"$NDX": map[string]any{"quote": map[string]any{"lastPrice": 26726.39, "closePrice": 26726.39, "netChange": 426.39}},
				"$VIX": map[string]any{"quote": map[string]any{"lastPrice": 23.81, "closePrice": 23.81, "netChange": -1.19}},
			})
			return
		}
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
	}))
	defer schwabSrv.Close()

	// Friday 2026-11-27 16:55 UTC (= 2026-11-28 00:55 CST) & 17:00 UTC (= 01:00 CST)
	intraTS1 := time.Date(2026, 11, 27, 16, 55, 0, 0, time.UTC).Unix()
	intraTS2 := time.Date(2026, 11, 27, 17, 0, 0, 0, time.UTC).Unix()
	moomooSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.Path, "history-kline") {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret_code": 0,
				"data": map[string]any{
					"kline_list": []map[string]any{
						{"time_key": intraTS1 * 1000, "open": 646.0, "high": 647.0, "low": 645.5, "close": 646.79, "volume": 10000},
						{"time_key": intraTS2 * 1000, "open": 646.79, "high": 647.5, "low": 646.0, "close": 647.20, "volume": 12000},
					},
				},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ret_code": 0, "data": map[string]any{}})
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
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	keys := security.NewEphemeralKeyRing()
	sc := schwab.NewClient(cfgMgr, store, keys)
	origRefExp := time.Now().Add(3 * 24 * time.Hour).Unix()
	if err := sc.SaveTokens(context.Background(), schwab.TokenSet{
		AccessToken:      "tok",
		RefreshToken:     "ref",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: origRefExp,
	}); err != nil {
		t.Fatal(err)
	}

	// Seed Schwab daily benchmark bars with 06:00 UTC (= 14:00 CST) midnight-Chicago timestamps!
	// 2026-11-27 daily bar has close=650.99 stamped at 2026-11-27 06:00 UTC (BEFORE intraTS1!).
	if err := store.UpsertBenchmarkBars(context.Background(), []domain.BenchmarkBar{
		{Symbol: "QQQ", Granularity: "daily", BarDate: "2026-11-25", Timestamp: time.Date(2026, 11, 25, 6, 0, 0, 0, time.UTC).Unix(), Close: 633.93},
		{Symbol: "QQQ", Granularity: "daily", BarDate: "2026-11-27", Timestamp: time.Date(2026, 11, 27, 6, 0, 0, 0, time.UTC).Unix(), Close: 650.99},
	}); err != nil {
		t.Fatal(err)
	}

	svc := NewService(cfgMgr, store, domain.NewMarketClock(), moomoo.NewRestClient(cfgMgr), sc, nil)

	// Verify weekend pulse recovers real non-zero change from Schwab netChange when closePrice == lastPrice
	pulse := svc.RefreshBenchmarks(context.Background())
	if len(pulse) != 3 || pulse[0].ChangePct <= 0 || pulse[1].ChangePct <= 0 || pulse[2].ChangePct >= 0 {
		t.Fatalf("expected non-zero weekend pulse changes from netChange fallback, got %+v", pulse)
	}

	// Verify Moomoo fallback parses numeric epoch-ms time_key AND BenchmarkBarsForRange does NOT inject
	// 2026-11-27's daily close (650.99) prematurely at 06:00 UTC before intraday bars!
	rows := []domain.EquitySnapshot{
		{Granularity: "intraday", Day: "2026-11-27", Timestamp: time.Date(2026, 11, 27, 1, 0, 0, 0, time.UTC).Unix(), Total: 123.86},
		{Granularity: "intraday", Day: "2026-11-28", Timestamp: intraTS2, Total: 127.14},
	}
	bars := svc.BenchmarkBarsForRange(context.Background(), "QQQ", "1d", rows)
	if len(bars) != 3 {
		t.Fatalf("expected 3 bars (2026-11-25 close + 2 moomoo intraday bars, NO premature 2026-11-27 daily close), got %d: %+v", len(bars), bars)
	}
	if bars[0].BarDate != "2026-11-25" || bars[0].Close != 633.93 {
		t.Fatalf("expected 2026-11-25 anchor first, got %+v", bars[0])
	}
	// 2026-11-25 regular close = 16:00 EST = 21:00 UTC
	wantAnchorTS := time.Date(2026, 11, 25, 21, 0, 0, 0, time.UTC).Unix()
	if bars[0].Timestamp != wantAnchorTS {
		t.Fatalf("expected 2026-11-25 daily anchor at 21:00 UTC (16:00 EST), got %d want %d", bars[0].Timestamp, wantAnchorTS)
	}
	for _, b := range bars {
		if b.BarDate == "2026-11-27" && b.Granularity == "daily" {
			t.Fatalf("must NOT inject 2026-11-27 daily close (650.99) ahead of 2026-11-27 intraday bars: %+v", bars)
		}
	}
}

func TestRecordLiveBenchmarkETFIntradaySkipsStaleRegularCloseDuringOvernight(t *testing.T) {
	schwabCalls := 0
	schwabSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		schwabCalls++
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"SPY": map[string]any{"quote": map[string]any{"lastPrice": 728.32, "closePrice": 728.32}},
			"QQQ": map[string]any{"quote": map[string]any{"lastPrice": 650.99, "closePrice": 650.99}},
		})
	}))
	defer schwabSrv.Close()

	moomooSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.Path, "snapshot") {
			// Exact production failure mode: QQQ has live overnight_price, while SPY transiently returns
			// overnight_price=0 and Friday's regular close last_price=728.32.
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret_code": 0,
				"data": map[string]any{
					"snapshot_list": []map[string]any{
						{"code": "US.SPY", "last_price": 728.32, "after_price": 731.27, "overnight_price": 0, "pre_price": 0},
						{"code": "US.QQQ", "last_price": 650.99, "after_price": 650.55, "overnight_price": 656.17, "pre_price": 0},
					},
				},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ret_code": 0, "data": map[string]any{}})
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
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	keys := security.NewEphemeralKeyRing()
	sc := schwab.NewClient(cfgMgr, store, keys)
	sc.SetRetryBaseDelay(time.Millisecond)
	if err := sc.SaveTokens(context.Background(), schwab.TokenSet{
		AccessToken: "tok", RefreshToken: "ref",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: time.Now().Add(3 * 24 * time.Hour).Unix(),
	}); err != nil {
		t.Fatal(err)
	}

	mm := moomoo.NewRestClient(cfgMgr)
	mm.SetTimings(time.Millisecond, 0)
	svc := NewService(cfgMgr, store, domain.NewMarketClock(), mm, sc, nil)
	svc.recordLiveBenchmarkETFIntraday(context.Background(), "overnight")

	if schwabCalls != 0 {
		t.Fatalf("expected Schwab NOT to be called during overnight session, got %d calls", schwabCalls)
	}
	spyBars, err := store.QueryBenchmarkBarsSinceTS(context.Background(), "SPY", "intraday", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(spyBars) != 0 {
		t.Fatalf("expected SPY with missing overnight_price NOT to persist stale regular close 728.32, got %+v", spyBars)
	}
	qqqBars, err := store.QueryBenchmarkBarsSinceTS(context.Background(), "QQQ", "intraday", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(qqqBars) != 1 || qqqBars[0].Close != 656.17 {
		t.Fatalf("expected QQQ overnight_price=656.17 to persist, got %+v", qqqBars)
	}

	// Pre-market with pre_price=0 must also skip persisting stale last_price
	svc.benchRecordedAt = time.Time{}
	svc.recordLiveBenchmarkETFIntraday(context.Background(), "pre")
	spyBarsPre, _ := store.QueryBenchmarkBarsSinceTS(context.Background(), "SPY", "intraday", 0)
	if len(spyBarsPre) != 0 {
		t.Fatalf("expected SPY with missing pre_price NOT to persist stale regular close, got %+v", spyBarsPre)
	}

	// Stored quote matching must reject COALESCE-carried stale night_price when source lacks 夜盘
	p732 := domain.D(732.0)
	p728 := domain.D(728.32)
	if quoteMatchesStrictSession(domain.Quote{LastPrice: &p728, NightPrice: &p732, Session: "overnight", Source: "moomoo"}, "overnight") {
		t.Fatalf("expected stored overnight quote with fallback source=moomoo to be rejected")
	}
	if !quoteMatchesStrictSession(domain.Quote{LastPrice: &p732, NightPrice: &p732, Session: "overnight", Source: "moomoo·夜盘"}, "overnight") {
		t.Fatalf("expected stored overnight quote with source=moomoo·夜盘 to be accepted")
	}
}

func TestKlinesExtendedIntradayMergesMoomooOvernightBars(t *testing.T) {
	etLoc, err := time.LoadLocation("America/New_York")
	if err != nil {
		etLoc = time.FixedZone("America/New_York", -5*3600)
	}
	friPre := time.Date(2026, 11, 27, 4, 0, 0, 0, etLoc)
	friReg := time.Date(2026, 11, 27, 10, 0, 0, 0, etLoc)
	friPost := time.Date(2026, 11, 27, 16, 55, 0, 0, etLoc)
	sunOvernight := time.Date(2026, 11, 29, 20, 5, 0, 0, etLoc)
	monOvernight := time.Date(2026, 11, 30, 2, 30, 0, 0, etLoc)

	var schwabFail atomic.Bool
	schwabSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if schwabFail.Load() {
			http.Error(w, "schwab down", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		candles := []map[string]any{
			{"datetime": friReg.UnixMilli(), "open": 149.0, "high": 150.0, "low": 148.5, "close": 149.5, "volume": 100000},
		}
		if r.URL.Query().Get("needExtendedHoursData") == "true" {
			candles = []map[string]any{
				{"datetime": friPre.UnixMilli(), "open": 148.0, "high": 148.5, "low": 147.8, "close": 148.2, "volume": 20000},
				{"datetime": friReg.UnixMilli(), "open": 149.0, "high": 150.0, "low": 148.5, "close": 149.5, "volume": 100000},
				{"datetime": friPost.UnixMilli(), "open": 149.6, "high": 149.9, "low": 149.5, "close": 149.8, "volume": 15000},
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"empty": false, "candles": candles})
	}))
	defer schwabSrv.Close()

	var seenMu sync.Mutex
	var seenCurExtModes []string
	moomooSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		extMode := r.URL.Query().Get("extended_time")
		if strings.HasSuffix(r.URL.Path, "/cur-kline") {
			seenMu.Lock()
			seenCurExtModes = append(seenCurExtModes, extMode)
			seenMu.Unlock()
			if extMode == "2" {
				// Moomoo extended_time=2 returns regular + overnight + 04:00 boundary (and zero-close guard check)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"ret_code": 0,
					"data": map[string]any{
						"kline_list": []map[string]any{
							{"time_key": friPre.UnixMilli(), "open_price": 999.0, "high_price": 999.0, "low_price": 999.0, "close_price": 999.0, "volume": 1},
							{"time_key": friReg.UnixMilli(), "open_price": 888.0, "high_price": 888.0, "low_price": 888.0, "close_price": 888.0, "volume": 1},
							{"time_key": sunOvernight.UnixMilli(), "open_price": 150.0, "high_price": 150.8, "low_price": 149.9, "close_price": 150.5, "volume": 12000},
							{"time_key": monOvernight.UnixMilli(), "open_price": 151.6, "high_price": 151.8, "low_price": 151.5, "close_price": 151.71, "volume": 27000},
						},
					},
				})
				return
			}
			if extMode == "0" || extMode == "" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"ret_code": 0,
					"data": map[string]any{
						"kline_list": []map[string]any{
							{"time_key": friReg.UnixMilli(), "open_price": 149.0, "high_price": 150.0, "low_price": 148.5, "close_price": 149.5, "volume": 100000},
						},
					},
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret_code": 0,
				"data": map[string]any{
					"kline_list": []map[string]any{
						{"time_key": friPre.UnixMilli(), "open_price": 148.0, "high_price": 148.5, "low_price": 147.8, "close_price": 148.2, "volume": 20000},
						{"time_key": friPost.UnixMilli(), "open_price": 149.6, "high_price": 149.9, "low_price": 149.5, "close_price": 149.8, "volume": 15000},
					},
				},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ret_code": 0, "data": map[string]any{"kline_list": []any{}}})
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
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	keys := security.NewEphemeralKeyRing()
	sc := schwab.NewClient(cfgMgr, store, keys)
	sc.SetRetryBaseDelay(time.Millisecond)
	if err := sc.SaveTokens(context.Background(), schwab.TokenSet{
		AccessToken: "tok", RefreshToken: "ref",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: time.Now().Add(3 * 24 * time.Hour).Unix(),
	}); err != nil {
		t.Fatal(err)
	}

	mm := moomoo.NewRestClient(cfgMgr)
	mm.SetTimings(time.Millisecond, 0)
	svc := NewService(cfgMgr, store, domain.NewMarketClock(), mm, sc, nil)

	// 1. Extended 5m intraday (primary Schwab + moomoo overnight merge):
	//    must preserve Schwab's 04:00/10:00/16:55 bars untouched AND append Sunday 20:05 + Monday 02:30 overnight bars.
	bars, src, err := svc.Klines(context.Background(), "NVDA", 6, 0, true, false)
	if err != nil {
		t.Fatalf("extended 5m klines failed: %v", err)
	}
	if src != "schwab+moomoo" {
		t.Fatalf("expected source schwab+moomoo, got %q", src)
	}
	if len(bars) != 5 {
		t.Fatalf("expected 5 merged bars (pre+reg+post+2 overnight), got %d: %+v", len(bars), bars)
	}
	if bars[0].Close != 148.2 || bars[1].Close != 149.5 {
		t.Fatalf("expected Schwab 04:00 & 10:00 bars NOT overwritten by moomoo ext=2, got %+v", bars[:2])
	}
	if bars[3].Time != sunOvernight.Unix() || bars[4].Time != monOvernight.Unix() || bars[4].Close != 151.71 {
		t.Fatalf("expected overnight bars appended cleanly, got %+v", bars[3:])
	}

	// 2. Non-extended 5m intraday: must NOT include overnight bars
	regBars, _, err := svc.Klines(context.Background(), "NVDA", 6, 0, false, false)
	if err != nil {
		t.Fatalf("regular 5m klines failed: %v", err)
	}
	if len(regBars) != 1 || regBars[0].Time != friReg.Unix() {
		t.Fatalf("expected regular-only 5m bar without overnight, got %+v", regBars)
	}

	// 3. Moomoo-only fallback (Schwab down) with extended=true: must merge ext=1 (pre+post) + ext=2 (overnight)
	schwabFail.Store(true)
	fbBars, fbSrc, err := svc.Klines(context.Background(), "AAPL", 6, 0, true, false)
	if err != nil {
		t.Fatalf("moomoo fallback extended 5m failed: %v", err)
	}
	if fbSrc != "moomoo" || len(fbBars) != 4 || fbBars[3].Time != monOvernight.Unix() {
		t.Fatalf("expected moomoo fallback to merge pre+post+overnight (4 bars), got src=%q bars=%+v", fbSrc, fbBars)
	}
	seenMu.Lock()
	_ = len(seenCurExtModes)
	seenMu.Unlock()
}

func TestDailyKlineIncrementalMergeReplacesPreliminaryESTWithSettledCSTBar(t *testing.T) {
	ctx := context.Background()
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	// Seed 21 historical bars ending with a preliminary 05:00 UTC Dec 1 candle
	base := time.Date(2026, 11, 2, 6, 0, 0, 0, time.UTC)
	seed := make([]domain.KlineBar, 0, 21)
	for i := 0; i < 20; i++ {
		seed = append(seed, domain.KlineBar{
			Time: base.AddDate(0, 0, i).Unix(), Open: 280, High: 285, Low: 278, Close: 282, Volume: 20_000_000,
		})
	}
	dec1EST := time.Date(2026, 12, 1, 5, 0, 0, 0, time.UTC)
	dec1CST := time.Date(2026, 12, 1, 6, 0, 0, 0, time.UTC)
	dec2EST := time.Date(2026, 12, 2, 5, 0, 0, 0, time.UTC)
	dec2CST := time.Date(2026, 12, 2, 6, 0, 0, 0, time.UTC)
	seed = append(seed, domain.KlineBar{
		Time: dec1EST.Unix(), Open: 291.77, High: 298.15, Low: 291.25, Close: 295.00, Volume: 30_496_154,
	})
	if err := store.UpsertDailyKlineCache(ctx, "GOOG", seed, "schwab", false); err != nil {
		t.Fatal(err)
	}

	schwabSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"empty": false,
			"candles": []map[string]any{
				{"datetime": dec1CST.UnixMilli(), "open": 291.77, "high": 298.15, "low": 291.25, "close": 296.60, "volume": 30_750_530},
				{"datetime": dec2EST.UnixMilli(), "open": 295.32, "high": 296.38, "low": 287.55, "close": 288.49, "volume": 20_889_101},
				{"datetime": dec2CST.UnixMilli(), "open": 295.32, "high": 296.38, "low": 287.55, "close": 288.49, "volume": 21_050_862},
			},
		})
	}))
	defer schwabSrv.Close()

	cfg := config.Default()
	cfg.Schwab.Enabled = true
	cfg.Schwab.Mode = "api"
	cfg.Schwab.BaseURL = schwabSrv.URL
	cfgMgr := config.NewManager(cfg, false)
	keys := security.NewEphemeralKeyRing()
	sc := schwab.NewClient(cfgMgr, store, keys)
	_ = sc.SaveTokens(ctx, schwab.TokenSet{
		AccessToken: "tok", RefreshToken: "ref",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: time.Now().Add(7 * 24 * time.Hour).Unix(),
	})

	svc := NewService(cfgMgr, store, domain.NewMarketClock(), nil, sc, nil)
	bars, src, err := svc.Klines(ctx, "GOOG", 2, 0, false, false)
	if err != nil {
		t.Fatalf("Klines failed: %v", err)
	}
	if src != "schwab" || len(bars) != 22 {
		t.Fatalf("expected 22 deduplicated daily bars (20 hist + Dec 1 + Dec 2), got len=%d src=%q", len(bars), src)
	}
	lastTwo := bars[len(bars)-2:]
	if lastTwo[0].Time != dec1CST.Unix() || lastTwo[0].Close != 296.60 || lastTwo[0].Volume != 30_750_530 {
		t.Fatalf("expected settled Dec 1 bar to replace preliminary EST bar, got %+v", lastTwo[0])
	}
	if lastTwo[1].Time != dec2CST.Unix() || lastTwo[1].Volume != 21_050_862 {
		t.Fatalf("expected settled Dec 2 bar only, got %+v", lastTwo[1])
	}

	persisted, _, _, err := store.QueryDailyKlineCache(ctx, "GOOG")
	if err != nil || len(persisted) != 22 {
		t.Fatalf("expected SQLite kline_daily_cache to contain 22 unique-day rows, got len=%d err=%v", len(persisted), err)
	}
}

func TestPickSessionPricePreservesPostMarketContinuityAcrossClose(t *testing.T) {
	reg := domain.D(100.00)
	pre := domain.D(99.50)
	post := domain.D(101.80)
	night := domain.D(102.40)

	qFull := domain.Quote{
		Source:     "moomoo",
		LastPrice:  &reg,
		PrePrice:   &pre,
		PostPrice:  &post,
		NightPrice: &night,
	}
	qNoNight := domain.Quote{
		Source:    "moomoo",
		LastPrice: &reg,
		PostPrice: &post,
	}
	qRegularOnly := domain.Quote{
		Source:    "moomoo",
		LastPrice: &reg,
	}

	// Regular session uses regular LastPrice
	if px, src := PickSessionPrice(qFull, "regular"); px == nil || !px.Equal(reg) || src != "moomoo" {
		t.Fatalf("regular session: got px=%v src=%q", px, src)
	}
	// Post-market uses PostPrice
	if px, src := PickSessionPrice(qFull, "post"); px == nil || !px.Equal(post) || src != "moomoo·盘后" {
		t.Fatalf("post session: got px=%v src=%q", px, src)
	}
	// Overnight prefers NightPrice, then falls back to PostPrice (no snap-back to 16:00 ET regular close)
	if px, src := PickSessionPrice(qFull, "overnight"); px == nil || !px.Equal(night) || src != "moomoo·夜盘" {
		t.Fatalf("overnight with night_price: got px=%v src=%q", px, src)
	}
	if px, src := PickSessionPrice(qNoNight, "overnight"); px == nil || !px.Equal(post) || src != "moomoo·盘后" {
		t.Fatalf("overnight without night_price should fall back to post_price: got px=%v src=%q", px, src)
	}
	// Closed and holiday keep PostPrice when available so the off-market flat line stays seamless
	if px, src := PickSessionPrice(qFull, "closed"); px == nil || !px.Equal(post) || src != "moomoo·盘后" {
		t.Fatalf("closed session should keep PostPrice: got px=%v src=%q", px, src)
	}
	if px, src := PickSessionPrice(qFull, "holiday"); px == nil || !px.Equal(post) || src != "moomoo·盘后" {
		t.Fatalf("holiday session should keep PostPrice: got px=%v src=%q", px, src)
	}
	// Symbols without extended-hours price still fall back cleanly to LastPrice
	if px, src := PickSessionPrice(qRegularOnly, "closed"); px == nil || !px.Equal(reg) || src != "moomoo" {
		t.Fatalf("closed session without PostPrice should fall back to LastPrice: got px=%v src=%q", px, src)
	}
}

func TestKlinesDerivesWeeklyMonthlyQuarterlyYearlyFromDailyCacheWithoutUpstream(t *testing.T) {
	ctx := context.Background()
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("sqlite open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	// Seed 40 recent daily trading bars spanning multiple ISO weeks & 2 calendar months.
	now := time.Now().UTC().Truncate(24 * time.Hour)
	seed := make([]domain.KlineBar, 0, 40)
	for i := 39; i >= 0; i-- {
		day := now.AddDate(0, 0, -i).Add(6 * time.Hour)
		px := 100.0 + float64(40-i)
		seed = append(seed, domain.KlineBar{
			Time:   day.Unix(),
			Open:   px - 0.5,
			High:   px + 1.5,
			Low:    px - 1.5,
			Close:  px,
			Volume: 1_000_000,
		})
	}
	if err := store.UpsertDailyKlineCache(ctx, "NVDA", seed, "schwab", true); err != nil {
		t.Fatalf("seed daily kline cache: %v", err)
	}

	// Verify reverse-index LIMIT query returns exact recent tail in ascending order.
	recent, rSrc, _, rErr := store.QueryRecentDailyKlineCache(ctx, "NVDA", 12)
	if rErr != nil || rSrc != "schwab" || len(recent) != 12 {
		t.Fatalf("QueryRecentDailyKlineCache failed: len=%d src=%q err=%v", len(recent), rSrc, rErr)
	}
	if recent[0].Time != seed[28].Time || recent[11].Time != seed[39].Time {
		t.Fatalf("QueryRecentDailyKlineCache bounds mismatch: got [%d..%d] want [%d..%d]", recent[0].Time, recent[11].Time, seed[28].Time, seed[39].Time)
	}

	var schwabCalls atomic.Int32
	schwabSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		schwabCalls.Add(1)
		http.Error(w, "should not be called synchronously", http.StatusServiceUnavailable)
	}))
	defer schwabSrv.Close()

	cfg := config.Default()
	cfg.Schwab.Enabled = true
	cfg.Schwab.Mode = "api"
	cfg.Schwab.BaseURL = schwabSrv.URL
	cfgMgr := config.NewManager(cfg, false)
	keys := security.NewEphemeralKeyRing()
	sc := schwab.NewClient(cfgMgr, store, keys)
	sc.SetRetryBaseDelay(time.Millisecond)
	_ = sc.SaveTokens(ctx, schwab.TokenSet{
		AccessToken:      "tok",
		RefreshToken:     "ref",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: time.Now().Add(7 * 24 * time.Hour).Unix(),
	})
	svc := NewService(cfgMgr, store, domain.NewMarketClock(), nil, sc, nil)
	t.Cleanup(svc.Close)

	// Stage-1 daily (num=25) -> instant SQLite SWR hit (0 sync upstream calls)
	dayBars, daySrc, err := svc.Klines(ctx, "NVDA", 2, 25, false, false)
	if err != nil || daySrc != "schwab" || len(dayBars) != 25 {
		t.Fatalf("daily Stage-1 SQLite SWR failed: len=%d src=%q err=%v", len(dayBars), daySrc, err)
	}
	// Weekly (3), Monthly (4), Quarterly (11), Yearly (5) -> all derived instantaneously from daily cache!
	for _, kt := range []int{3, 4, 11, 5} {
		bars, src, kErr := svc.Klines(ctx, "NVDA", kt, 0, false, false)
		if kErr != nil || src != "schwab" || len(bars) == 0 {
			t.Fatalf("derived ktype=%d failed: len=%d src=%q err=%v", kt, len(bars), src, kErr)
		}
		if bars[len(bars)-1].Close != seed[len(seed)-1].Close {
			t.Fatalf("derived ktype=%d last close=%.2f, want %.2f", kt, bars[len(bars)-1].Close, seed[len(seed)-1].Close)
		}
	}
}

func TestLiveBenchmarkPriceUsesSWRWithoutBlockingBootstrap(t *testing.T) {
	ctx := context.Background()
	cfg := config.Default()
	cfg.Schwab.Enabled = false
	cfg.Moomoo.Enabled = false
	cfgMgr := config.NewManager(cfg, false)
	clock := domain.NewMarketClock()
	svc := NewService(cfgMgr, nil, clock, nil, nil, nil)
	t.Cleanup(svc.Close)

	// Deterministic Wednesday 11:00 ET regular session (never skips on weekends/holidays)
	nyLoc := domain.LoadTimezoneCached("America/New_York")
	fixedNow := time.Date(2026, 6, 17, 11, 0, 0, 0, nyLoc)
	svc.nowFunc = func() time.Time { return fixedNow }

	sess := clock.EffectiveSession(fixedNow)
	if sess != "regular" {
		t.Fatalf("expected regular session at %v, got %q", fixedNow, sess)
	}
	stalePx := domain.D(601.25)
	staleAt := fixedNow.UTC().Add(-2 * time.Minute)
	svc.mu.Lock()
	svc.benchLiveQuotes["SPY"] = domain.Quote{
		Symbol:    "SPY",
		LastPrice: &stalePx,
		Session:   sess,
		AsOf:      staleAt.Format(time.RFC3339),
	}
	svc.mu.Unlock()

	px, ts, ok := svc.liveBenchmarkPrice(ctx, "SPY")
	if !ok || px != 601.25 || ts != staleAt.Truncate(time.Second).Unix() {
		t.Fatalf("expected immediate SWR hit for stale SPY quote, got px=%.2f ts=%d ok=%v", px, ts, ok)
	}
}
