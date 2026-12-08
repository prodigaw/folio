package insights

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
	"testing"
	"time"

	"folio/internal/adapters/moomoo"
	"folio/internal/adapters/schwab"
	"folio/internal/adapters/sec"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

func writeTestEd25519Key(t *testing.T, dir string) string {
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

func TestNonHeldSymbolDetailFetchesFreshQuoteReplacesStaleAndLoadsOnDemandFundamentals(t *testing.T) {
	muPrice := 112.50
	sndkPrice := 148.20
	snapshotCalls := 0
	dividendCalls := 0
	splitCalls := 0
	etfHoldingsCalls := 0

	moomooSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api/v1.0/quote/snapshot":
			snapshotCalls++
			var body struct {
				CodeList []string `json:"code_list"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			snaps := make([]map[string]any, 0, len(body.CodeList))
			for _, code := range body.CodeList {
				switch code {
				case "US.MU":
					snaps = append(snaps, map[string]any{
						"code":                 "US.MU",
						"name":                 "Micron Technology",
						"sc_name":              "美光科技",
						"sec_type":             "STOCK",
						"last_price":           muPrice,
						"prev_close_price":     108.00,
						"open_price":           109.50,
						"high_price":           113.20,
						"low_price":            108.80,
						"volume":               24500000,
						"turnover":             2750000000,
						"total_market_val":     125000000000.0,
						"highest52weeks_price": 157.54,
						"lowest52weeks_price":  84.12,
						"close_price_5day":     102.00,
						"bid_price":            112.48,
						"ask_price":            112.52,
						"bid_vol":              300,
						"ask_vol":              400,
					})
				case "US.SNDK":
					snaps = append(snaps, map[string]any{
						"code":                 "US.SNDK",
						"name":                 "SanDisk Corporation",
						"sc_name":              "闪迪",
						"sec_type":             "STOCK",
						"last_price":           sndkPrice,
						"prev_close_price":     140.00,
						"open_price":           141.00,
						"high_price":           149.00,
						"low_price":            140.50,
						"volume":               9200000,
						"total_market_val":     21500000000.0,
						"highest52weeks_price": 160.00,
						"lowest52weeks_price":  45.00,
					})
				case "US.SOXX":
					snaps = append(snaps, map[string]any{
						"code":             "US.SOXX",
						"name":             "iShares Semiconductor ETF",
						"sc_name":          "费城半导体ETF",
						"sec_type":         "ETF",
						"last_price":       235.40,
						"prev_close_price": 230.00,
						"trust_aum":        14500000000.0,
					})
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret_code": 0,
				"data":     map[string]any{"snapshot_list": snaps},
			})
			return

		case strings.HasSuffix(r.URL.Path, "/owner-plate"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret_code": 0,
				"data": map[string]any{
					"sectors": []map[string]any{
						{"plate_type": "INDUSTRY", "plate_name": "Semiconductors"},
						{"plate_type": "CONCEPT", "plate_sc_name": "存储芯片"},
					},
				},
			})
			return

		case strings.HasSuffix(r.URL.Path, "/corporate-actions/dividends"):
			dividendCalls++
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret_code": 0,
				"data": map[string]any{
					"dividend_list": []map[string]any{
						{"ex_date": "2026-10-01", "dividend_payable_date": "2026-10-18", "dividend_per_share": 0.115, "currency": "USD"},
					},
				},
			})
			return

		case strings.HasSuffix(r.URL.Path, "/corporate-actions/splits"):
			splitCalls++
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret_code": 0,
				"data": map[string]any{
					"split_list": []map[string]any{
						{"ex_date_str": "2020-05-01", "rate": "2:1", "reform_type": "SPLIT"},
					},
				},
			})
			return

		case strings.HasSuffix(r.URL.Path, "/etf/top-holdings"):
			etfHoldingsCalls++
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret_code": 0,
				"data": map[string]any{
					"items": []map[string]any{
						{"code": "US.NVDA", "holding_name": "NVIDIA", "holding_rate": 8.6},
						{"code": "US.AVGO", "holding_name": "Broadcom", "holding_rate": 8.1},
					},
				},
			})
			return

		case strings.HasSuffix(r.URL.Path, "/company/profile"):
			// Simulate empty company profile (e.g. newly spun-off SNDK) so fallback profile is exercised
			_ = json.NewEncoder(w).Encode(map[string]any{"ret_code": 0, "data": map[string]any{"items": []any{}}})
			return

		default:
			_ = json.NewEncoder(w).Encode(map[string]any{"ret_code": 0, "data": map[string]any{}})
			return
		}
	}))
	defer moomooSrv.Close()

	// Schwab instruments fundamental returns marketCap in MILLIONS (e.g. 125000 = $125B)
	schwabSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/marketdata/v1/instruments" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"instruments": []map[string]any{
					{
						"symbol": r.URL.Query().Get("symbol"),
						"fundamental": map[string]any{
							"marketCap":      125000.0, // millions!
							"beta":           1.32,
							"returnOnEquity": 18.4,
						},
					},
				},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{})
	}))
	defer schwabSrv.Close()

	dir := t.TempDir()
	pemPath := writeTestEd25519Key(t, dir)

	cfg := config.Default()
	cfg.Moomoo.Enabled = true
	cfg.Moomoo.BaseURL = moomooSrv.URL
	cfg.Moomoo.AppKeyID = "test-key"
	cfg.Moomoo.AppKeyPEM = pemPath
	cfg.Schwab.Enabled = true
	cfg.Schwab.Mode = "api"
	cfg.Schwab.BaseURL = schwabSrv.URL
	cfg.Schwab.ClientID = "cid"
	cfg.Schwab.ClientSecret = "csec"

	cfgMgr := config.NewManager(cfg, false)
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	keys := security.NewEphemeralKeyRing()
	sc := schwab.NewClient(cfgMgr, store, keys)
	sc.SetRetryBaseDelay(time.Millisecond)
	if err := sc.SaveTokens(context.Background(), schwab.TokenSet{
		AccessToken: "tok", RefreshToken: "ref",
		AccessExpiresAt:  time.Now().Add(20 * time.Minute).Unix(),
		RefreshExpiresAt: time.Now().Add(7 * 24 * time.Hour).Unix(),
	}); err != nil {
		t.Fatalf("save tokens: %v", err)
	}

	// Seed a STALE 3-day-old quote for SNDK (like after selling a former holding)
	staleLast := decimal.NewFromFloat(92.445)
	stalePrev := decimal.NewFromFloat(79.24)
	_ = store.UpsertQuotes(context.Background(), []domain.Quote{
		{
			Symbol:    "SNDK",
			LastPrice: &staleLast,
			PrevClose: &stalePrev,
			Source:    "schwab-wss",
			AsOf:      time.Now().UTC().Add(-72 * time.Hour).Format(time.RFC3339),
			Name:      "SanDisk",
			CNName:    "闪迪",
		},
	})

	mm := moomoo.NewRestClient(cfgMgr)
	mm.SetTimings(time.Millisecond, 0)
	svc := NewService(cfgMgr, store, domain.NewMarketClock(), mm, sc)
	svc.SetSECClient(nil) // keep offline unit test deterministic without hitting sec.gov

	// 1. Non-held MU (absent from SQLite): fetches live price, metrics, dividends, splits, profile fallback
	muDetail, err := svc.SymbolDetail(context.Background(), "MU", false, false, nil)
	if err != nil {
		t.Fatalf("SymbolDetail(MU) failed: %v", err)
	}
	muQuote := muDetail["quote"].(map[string]any)
	if lp, ok := muQuote["last"].(*float64); !ok || lp == nil || *lp != 112.50 {
		t.Fatalf("expected live MU price 112.50, got %#v", muQuote["last"])
	}
	if muQuote["cn_name"] != "美光科技" {
		t.Fatalf("expected MU cn_name 美光科技, got %#v", muQuote["cn_name"])
	}
	muFund := muDetail["fund"].(map[string]any)
	if muFund["mcap"] != 125000000000.0 {
		t.Fatalf("expected MU mcap 125B, got %#v", muFund["mcap"])
	}
	if _, hasMv := muFund["mv"]; hasMv {
		t.Fatalf("expected Schwab millions marketCap not to override Moomoo mcap, got mv=%#v", muFund["mv"])
	}
	if muFund["beta"] != 1.32 {
		t.Fatalf("expected Schwab beta 1.32 merged into fund, got %#v", muFund["beta"])
	}
	if dividendCalls == 0 || splitCalls == 0 {
		t.Fatalf("expected on-demand dividends & splits fetched for non-held MU, got div=%d split=%d", dividendCalls, splitCalls)
	}
	if prof, ok := muDetail["profile"].(map[string]any); !ok || prof["name"] != "Micron Technology" {
		t.Fatalf("expected fallback profile with name Micron Technology, got %#v", muDetail["profile"])
	}

	// 2. Non-held SNDK with STALE 3-day-old SQLite quote: MUST fetch fresh 148.20 instead of stale 92.445!
	sndkDetail, err := svc.SymbolDetail(context.Background(), "SNDK", false, false, nil)
	if err != nil {
		t.Fatalf("SymbolDetail(SNDK) failed: %v", err)
	}
	sndkQuote := sndkDetail["quote"].(map[string]any)
	if lp, ok := sndkQuote["last"].(*float64); !ok || lp == nil || *lp != 148.20 {
		t.Fatalf("expected stale SNDK price 92.445 replaced by live 148.20, got %#v", sndkQuote["last"])
	}

	// 3. Cached research hit STILL overlays fresh live quote when price updates (force=false after quote TTL expiry)
	muPrice = 115.75
	svc.mu.Lock()
	delete(svc.liveQuoteCache, "MU")
	svc.mu.Unlock()
	// Make SQLite quote appear older than dbTTL so resolveLiveQuote fetches live while detailCache stays warm
	oldMu := decimal.NewFromFloat(112.50)
	_ = store.UpsertQuotes(context.Background(), []domain.Quote{
		{Symbol: "MU", LastPrice: &oldMu, AsOf: time.Now().UTC().Add(-10 * time.Minute).Format(time.RFC3339)},
	})
	prevDivCalls := dividendCalls
	muDetail2, err := svc.SymbolDetail(context.Background(), "MU", false, false, nil)
	if err != nil {
		t.Fatalf("SymbolDetail(MU) second call failed: %v", err)
	}
	if lp := muDetail2["quote"].(map[string]any)["last"].(*float64); lp == nil || *lp != 115.75 {
		t.Fatalf("expected fresh live quote 115.75 overlaid onto cached detail, got %#v", lp)
	}
	if dividendCalls != prevDivCalls {
		t.Fatalf("expected slow research endpoints to stay cached (divCalls=%d -> %d)", prevDivCalls, dividendCalls)
	}

	// 4. Non-held ETF (SOXX): auto-detected as ETF and fetches top-holdings on demand
	soxxDetail, err := svc.SymbolDetail(context.Background(), "SOXX", false, false, nil)
	if err != nil {
		t.Fatalf("SymbolDetail(SOXX) failed: %v", err)
	}
	if soxxDetail["is_etf"] != true {
		t.Fatalf("expected SOXX detected as is_etf=true, got %#v", soxxDetail["is_etf"])
	}
	if etfHoldingsCalls == 0 {
		t.Fatalf("expected ETF top-holdings fetched on demand for non-held SOXX")
	}

	// 5. SearchSymbols for "闪迪" finds SNDK from catalog & attaches live price + day_change_pct
	hits := svc.SearchSymbols(context.Background(), "闪迪", domain.PortfolioSummary{}, 10, false)
	if len(hits) == 0 || hits[0].Symbol != "SNDK" {
		t.Fatalf("expected SNDK as top search hit for 闪迪, got %+v", hits)
	}
	if hits[0].LastPrice == nil || *hits[0].LastPrice != 148.20 {
		t.Fatalf("expected live SNDK price 148.20 in search result, got %+v", hits[0])
	}
	if hits[0].DayChangePct == nil || *hits[0].DayChangePct <= 0 {
		t.Fatalf("expected positive SNDK day_change_pct in search result, got %+v", hits[0])
	}

	// 6. Demo mode non-held symbol outside DemoUniverse (SNDK) still gets synthesized quote price (not nil)
	demoDetail, err := svc.SymbolDetail(context.Background(), "SNDK", false, true, map[string]domain.Quote{})
	if err != nil {
		t.Fatalf("Demo SymbolDetail(SNDK) failed: %v", err)
	}
	if lp, ok := demoDetail["quote"].(map[string]any)["last"].(*float64); !ok || lp == nil || *lp <= 0 {
		t.Fatalf("expected non-nil synthesized price for SNDK in demo mode, got %#v", demoDetail["quote"])
	}

	// 7. ResearchOrderBook NBBO fallback uses live quote for non-held MU
	ob, err := svc.ResearchOrderBook(context.Background(), "MU", false, nil)
	if err != nil {
		t.Fatalf("ResearchOrderBook(MU) failed: %v", err)
	}
	bids := ob["bids"].([]map[string]any)
	if len(bids) == 0 || bids[0]["price"] != 112.48 {
		t.Fatalf("expected live NBBO bid 112.48 for non-held MU, got %#v", ob)
	}

	// 8. Schwab millions marketCap scaling when Moomoo mcap is absent
	dst := map[string]any{}
	mergeSchwabFundamentals(dst, map[string]any{"marketCap": 125000.0})
	if dst["mv"] != 125000000000.0 {
		t.Fatalf("expected Schwab marketCap 125000 (millions) scaled to 125B USD, got %#v", dst["mv"])
	}
	if snapshotCalls < 2 {
		t.Fatalf("expected live snapshot calls to be made, got %d", snapshotCalls)
	}
}

func TestMergeETFHoldingsPrefersDeeperSECNPort(t *testing.T) {
	moomooTop := []domain.ETFHolding{
		{Code: "US.NVDA", Name: "英伟达", Pct: 8.4},
		{Code: "US.AAPL", Name: "苹果", Pct: 7.3},
	}
	nport := &sec.NPortReport{
		Symbol:     "VOO",
		ReportDate: "2026-09-30",
		Holdings: []sec.NPortHolding{
			{Code: "NVDA", Name: "NVIDIA Corp", Pct: 8.38, AssetClass: "equity"},
			{Code: "AAPL", Name: "Apple Inc", Pct: 7.37, AssetClass: "equity"},
			{Code: "MSFT", Name: "Microsoft Corp", Pct: 5.77, AssetClass: "equity"},
			{Code: "AMZN", Name: "Amazon.com Inc", Pct: 3.71, AssetClass: "equity"},
		},
	}

	merged, src, asOf := mergeETFHoldings(nil, "", "", moomooTop, nport)
	if src != "sec_nport" || asOf != "2026-09-30" {
		t.Fatalf("expected sec_nport/2026-09-30, got %s/%s", src, asOf)
	}
	if len(merged) != 4 || merged[0].Name != "英伟达" {
		t.Fatalf("expected Moomoo display name enriched onto SEC N-PORT holding, got %+v", merged)
	}

	// Subsequent 12h Moomoo-only refresh must NOT downgrade existing SEC N-PORT full dataset
	kept, keptSrc, keptAsOf := mergeETFHoldings(merged, src, asOf, moomooTop, nil)
	if keptSrc != "sec_nport" || keptAsOf != "2026-09-30" || len(kept) != 4 {
		t.Fatalf("expected existing sec_nport dataset preserved, got src=%s len=%d", keptSrc, len(kept))
	}

	// Sparse N-PORT snapshot (0.1%) must NOT overwrite higher-coverage existing holdings
	sparse := &sec.NPortReport{
		Symbol:     "CAOS",
		ReportDate: "2026-09-30",
		Holdings:   []sec.NPortHolding{{Code: sec.BucketCashMMF, Name: "MMF", Pct: 0.1, AssetClass: "cash"}},
	}
	preserved, pSrc, _ := mergeETFHoldings(moomooTop, "", "", nil, sparse)
	if pSrc != "moomoo" || len(preserved) != 2 {
		t.Fatalf("expected existing higher-coverage holdings preserved as moomoo, got src=%s len=%d", pSrc, len(preserved))
	}
}
