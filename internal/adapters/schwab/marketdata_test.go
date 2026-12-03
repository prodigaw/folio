package schwab

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

func newTestSchwabClient(t *testing.T, baseURL string) *Client {
	t.Helper()
	cfg := config.Default()
	cfg.Schwab.Enabled = true
	cfg.Schwab.Mode = "api"
	cfg.Schwab.BaseURL = baseURL
	cfg.Schwab.ClientID = "test-cid"
	cfg.Schwab.ClientSecret = "test-secret"
	cfgMgr := config.NewManager(cfg, false)
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	keys := security.NewEphemeralKeyRing()
	cli := NewClient(cfgMgr, store, keys)
	if err := cli.SaveTokens(context.Background(), TokenSet{
		AccessToken:      "test-access-token",
		RefreshToken:     "test-refresh-token",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: time.Now().Add(7 * 24 * time.Hour).Unix(),
	}); err != nil {
		t.Fatalf("save tokens: %v", err)
	}
	return cli
}

func TestGetPriceHistoryFullHistoryAndHourlyAggregation(t *testing.T) {
	var seenQueries []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/marketdata/v1/pricehistory" {
			http.NotFound(w, r)
			return
		}
		q := r.URL.Query()
		seenQueries = append(seenQueries, r.URL.RawQuery)
		w.Header().Set("Content-Type", "application/json")

		// Simulate 60m request arriving as 30m Schwab minute candles
		if q.Get("frequencyType") == "minute" && q.Get("frequency") == "30" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"empty": false,
				"candles": []map[string]any{
					{"datetime": int64(1700002800) * 1000, "open": 100, "high": 105, "low": 99, "close": 103, "volume": 1000},  // 22:00? bucket
					{"datetime": int64(1700004600) * 1000, "open": 103, "high": 108, "low": 101, "close": 106, "volume": 1500}, // +30m same hour
					{"datetime": int64(1700006400) * 1000, "open": 106, "high": 110, "low": 104, "close": 109, "volume": 2000}, // next hour
				},
			})
			return
		}

		// Simulate full history daily candles spanning 2000-01-03 .. 2002-xx (500 bars > old 370 cap)
		if q.Get("frequencyType") == "daily" && q.Get("startDate") != "" && q.Get("period") == "" {
			base := time.Date(2000, 1, 3, 16, 0, 0, 0, time.UTC)
			candles := make([]map[string]any, 0, 500)
			for i := 0; i < 500; i++ {
				ts := base.AddDate(0, 0, i).UnixMilli()
				candles = append(candles, map[string]any{
					"datetime": ts,
					"open":     10.0 + float64(i)*0.1,
					"high":     11.0 + float64(i)*0.1,
					"low":      9.5 + float64(i)*0.1,
					"close":    10.5 + float64(i)*0.1,
					"volume":   500000,
				})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"empty": false, "candles": candles})
			return
		}

		// Simulate monthly candles (1st of each month, matching Schwab's real monthly bar convention)
		if q.Get("frequencyType") == "monthly" {
			base := time.Date(2000, 1, 1, 6, 0, 0, 0, time.UTC)
			candles := make([]map[string]any, 0, 300)
			for i := 0; i < 300; i++ {
				ts := base.AddDate(0, i, 0).UnixMilli()
				candles = append(candles, map[string]any{
					"datetime": ts,
					"open":     5.0,
					"high":     6.0,
					"low":      4.5,
					"close":    5.5,
					"volume":   1000000,
				})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"empty": false, "candles": candles})
			return
		}

		http.Error(w, "unexpected query", http.StatusBadRequest)
	}))
	defer srv.Close()

	cli := newTestSchwabClient(t, srv.URL)

	// 1. Full daily history (num=0) must return all 500 bars starting in 2000 without 370 truncation
	bars, err := cli.GetPriceHistory(context.Background(), "NVDA", 2, 0, false)
	if err != nil {
		t.Fatalf("GetPriceHistory daily full failed: %v", err)
	}
	if len(bars) != 500 {
		t.Fatalf("expected 500 full-history daily bars, got %d", len(bars))
	}
	if time.Unix(bars[0].Time, 0).UTC().Year() != 2000 {
		t.Fatalf("expected earliest bar in year 2000, got %s", time.Unix(bars[0].Time, 0).UTC().Format("2006-01-02"))
	}

	// 2. Monthly ktype=4 returns all 300 bars; quarterly ktype=11 & yearly ktype=5 aggregate accurately
	mBars, err := cli.GetPriceHistory(context.Background(), "NVDA", 4, 0, false)
	if err != nil || len(mBars) != 300 {
		t.Fatalf("expected 300 monthly bars, got len=%d err=%v", len(mBars), err)
	}
	qBars, err := cli.GetPriceHistory(context.Background(), "NVDA", 11, 0, false)
	if err != nil || len(qBars) != 100 {
		t.Fatalf("expected 100 quarterly bars from 300 months, got len=%d err=%v", len(qBars), err)
	}
	if qBars[0].Volume != 3000000 {
		t.Fatalf("expected quarterly volume 3000000, got %.0f", qBars[0].Volume)
	}
	yBars, err := cli.GetPriceHistory(context.Background(), "NVDA", 5, 0, false)
	if err != nil || len(yBars) != 25 {
		t.Fatalf("expected 25 yearly bars from 300 months, got len=%d err=%v", len(yBars), err)
	}
	if yBars[0].Volume != 12000000 {
		t.Fatalf("expected yearly volume 12000000, got %.0f", yBars[0].Volume)
	}

	// 3. 60m (ktype=8) requests 30m candles and aggregates them cleanly into 60m bars
	hBars, err := cli.GetPriceHistory(context.Background(), "NVDA", 8, 0, true)
	if err != nil {
		t.Fatalf("GetPriceHistory 60m failed: %v", err)
	}
	if len(hBars) != 2 {
		t.Fatalf("expected 2 aggregated hourly bars from 3 30m bars, got %d", len(hBars))
	}
	if hBars[0].Open != 100 || hBars[0].High != 108 || hBars[0].Low != 99 || hBars[0].Close != 106 || hBars[0].Volume != 2500 {
		t.Fatalf("unexpected aggregated 60m bar[0]: %+v", hBars[0])
	}
}

func TestNormalizeSchwabBarsSortsAndDeduplicates(t *testing.T) {
	raw := []domain.KlineBar{
		{Time: 300, Close: 3},
		{Time: 100, Close: 1},
		{Time: 200, Close: 2},
		{Time: 200, Close: 2.5},
	}
	got := normalizeSchwabBars(raw)
	if len(got) != 3 || got[0].Time != 100 || got[1].Time != 200 || got[1].Close != 2.5 || got[2].Time != 300 {
		t.Fatalf("unexpected normalized bars: %+v", got)
	}
}

func TestGetPriceHistoryIntradayOmitsPeriodForLiveTodayCandles(t *testing.T) {
	var seen5mQueries []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/marketdata/v1/pricehistory" {
			http.NotFound(w, r)
			return
		}
		q := r.URL.Query()
		if q.Get("frequencyType") == "minute" && q.Get("frequency") == "5" {
			seen5mQueries = append(seen5mQueries, r.URL.RawQuery)
			if q.Get("period") != "" {
				t.Errorf("expected first 5m live query to omit period param, got %q", r.URL.RawQuery)
			}
			if q.Get("startDate") == "" || q.Get("endDate") == "" {
				t.Errorf("expected first 5m live query to set explicit startDate & endDate, got %q", r.URL.RawQuery)
			}
			nowSec := time.Now().UTC().Unix()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"empty": false,
				"candles": []map[string]any{
					{"datetime": (nowSec - 600) * 1000, "open": 270.0, "high": 271.5, "low": 269.5, "close": 271.0, "volume": 120000},
					{"datetime": (nowSec - 300) * 1000, "open": 271.0, "high": 272.5, "low": 270.8, "close": 272.14, "volume": 150000},
				},
			})
			return
		}
		http.Error(w, "unexpected query", http.StatusBadRequest)
	}))
	defer srv.Close()

	cli := newTestSchwabClient(t, srv.URL)
	bars, err := cli.GetPriceHistory(context.Background(), "GOOG", 6, 0, true)
	if err != nil {
		t.Fatalf("GetPriceHistory 5m failed: %v", err)
	}
	if len(bars) != 2 || bars[1].Close != 272.14 {
		t.Fatalf("expected 2 live 5m bars ending at 272.14, got %+v", bars)
	}
	if len(seen5mQueries) != 1 {
		t.Fatalf("expected single direct startDate+endDate query, got %d", len(seen5mQueries))
	}
}

func TestGetPriceHistoryDeduplicatesDualTimestampDailyAndMonthlyCandles(t *testing.T) {
	dec1EST := time.Date(2026, 12, 1, 5, 0, 0, 0, time.UTC).UnixMilli()
	dec1CST := time.Date(2026, 12, 1, 6, 0, 0, 0, time.UTC).UnixMilli()
	dec2EST := time.Date(2026, 12, 2, 5, 0, 0, 0, time.UTC).UnixMilli()
	dec2CST := time.Date(2026, 12, 2, 6, 0, 0, 0, time.UTC).UnixMilli()
	nov1CST := time.Date(2026, 11, 1, 6, 0, 0, 0, time.UTC).UnixMilli()
	oct1CDT := time.Date(2026, 10, 1, 5, 0, 0, 0, time.UTC).UnixMilli()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		q := r.URL.Query()
		if q.Get("frequencyType") == "daily" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"empty": false,
				"candles": []map[string]any{
					{"datetime": dec1EST, "open": 157.035, "high": 159.98, "low": 155.57, "close": 156.795, "volume": 233018996},
					{"datetime": dec1CST, "open": 157.035, "high": 159.98, "low": 155.57, "close": 156.67, "volume": 235478822},
					{"datetime": dec2EST, "open": 156.5, "high": 158.0, "low": 155.0, "close": 157.1, "volume": 190000000},
					{"datetime": dec2CST, "open": 156.5, "high": 158.0, "low": 155.0, "close": 157.25, "volume": 192500000},
				},
			})
			return
		}
		if q.Get("frequencyType") == "monthly" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"empty": false,
				"candles": []map[string]any{
					{"datetime": oct1CDT, "open": 140, "high": 150, "low": 135, "close": 148, "volume": 1000},
					{"datetime": nov1CST, "open": 148, "high": 155, "low": 145, "close": 152, "volume": 2000},
					{"datetime": dec1EST, "open": 152, "high": 160, "low": 150, "close": 156, "volume": 2900},
					{"datetime": dec1CST, "open": 152, "high": 160, "low": 150, "close": 157, "volume": 3000},
				},
			})
			return
		}
		http.Error(w, "unexpected query", http.StatusBadRequest)
	}))
	defer srv.Close()

	cli := newTestSchwabClient(t, srv.URL)

	daily, err := cli.GetPriceHistory(context.Background(), "NVDA", 2, 0, false)
	if err != nil {
		t.Fatalf("daily GetPriceHistory failed: %v", err)
	}
	if len(daily) != 2 {
		t.Fatalf("expected 2 deduplicated daily bars (Dec 1 & Dec 2), got %d: %+v", len(daily), daily)
	}
	if daily[0].Time != dec1CST/1000 || daily[0].Close != 156.67 || daily[0].Volume != 235478822 {
		t.Fatalf("expected settled 06:00 UTC Dec 1 bar, got %+v", daily[0])
	}
	if daily[1].Time != dec2CST/1000 || daily[1].Close != 157.25 || daily[1].Volume != 192500000 {
		t.Fatalf("expected settled 06:00 UTC Dec 2 bar, got %+v", daily[1])
	}

	monthly, err := cli.GetPriceHistory(context.Background(), "NVDA", 4, 0, false)
	if err != nil {
		t.Fatalf("monthly GetPriceHistory failed: %v", err)
	}
	if len(monthly) != 3 || monthly[2].Close != 157 || monthly[2].Volume != 3000 {
		t.Fatalf("expected 3 deduplicated monthly bars, got %+v", monthly)
	}

	quarterly, err := cli.GetPriceHistory(context.Background(), "NVDA", 11, 0, false)
	if err != nil {
		t.Fatalf("quarterly GetPriceHistory failed: %v", err)
	}
	if len(quarterly) != 1 || quarterly[0].Volume != 6000 {
		t.Fatalf("expected single Q4 bar with non-doubled volume 6000, got %+v", quarterly)
	}
}
