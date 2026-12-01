package sec

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRecentFilings(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("User-Agent"), "FolioWorkstation") {
			t.Errorf("missing compliant SEC User-Agent header: %q", r.Header.Get("User-Agent"))
		}
		switch r.URL.Path {
		case "/company_tickers.json":
			_, _ = w.Write([]byte(`{"0":{"cik_str":320193,"ticker":"AAPL","title":"Apple Inc."},"1":{"cik_str":1067983,"ticker":"BRK-B","title":"Berkshire Hathaway"}}`))
		case "/submissions/CIK0000320193.json":
			_, _ = w.Write([]byte(`{
				"name": "Apple Inc.",
				"filings": {
					"recent": {
						"accessionNumber": ["0000320193-26-000106", "0000320193-26-000088", "0000320193-26-000077", "0000320193-26-000066"],
						"filingDate": ["2026-11-01", "2026-10-15", "2026-08-02", "2026-07-10"],
						"reportDate": ["2026-09-28", "2026-10-12", "2026-06-29", ""],
						"form": ["10-K", "4", "10-Q", "UPLOAD"],
						"primaryDocument": ["aapl-20260928.htm", "xslF345X05/form4.xml", "aapl-20260629.htm", "misc.txt"],
						"primaryDocDescription": ["10-K", "Form 4 Insider Trade", "10-Q", "Noise"]
					}
				}
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cli := NewClient()
	cli.tickersURL = srv.URL + "/company_tickers.json"
	cli.submissionsFmt = srv.URL + "/submissions/CIK%s.json"
	cli.archivesBase = "https://www.sec.gov/Archives/edgar/data"

	filings, err := cli.RecentFilings(context.Background(), "AAPL", 5)
	if err != nil {
		t.Fatalf("RecentFilings failed: %v", err)
	}
	if len(filings) != 3 {
		t.Fatalf("expected 3 relevant filings (10-K, 4, 10-Q), got %d: %+v", len(filings), filings)
	}
	if filings[0].Form != "10-K" || filings[0].FormLabel != "年报 (10-K)" {
		t.Fatalf("unexpected first filing: %+v", filings[0])
	}
	wantURL := "https://www.sec.gov/Archives/edgar/data/320193/000032019326000106/aapl-20260928.htm"
	if filings[0].URL != wantURL {
		t.Fatalf("unexpected filing URL: got %s want %s", filings[0].URL, wantURL)
	}

	// Verify dot/dash ticker normalization (BRK.B -> BRK-B)
	cik, err := cli.resolveCIK(context.Background(), "BRK.B")
	if err != nil || cik != "0001067983" {
		t.Fatalf("expected BRK.B to resolve to CIK 0001067983, got %q err=%v", cik, err)
	}
}
