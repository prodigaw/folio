package sec

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestFetchETFHoldings_EquityAndDualClassAndTreasury(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/company_tickers.json":
			_, _ = w.Write([]byte(`{
				"0":{"cik_str":1045810,"ticker":"NVDA","title":"NVIDIA CORP"},
				"1":{"cik_str":320193,"ticker":"AAPL","title":"Apple Inc."},
				"2":{"cik_str":1652044,"ticker":"GOOGL","title":"Alphabet Inc."},
				"3":{"cik_str":1067983,"ticker":"BRK-B","title":"BERKSHIRE HATHAWAY INC"},
				"4":{"cik_str":316709,"ticker":"SCHW","title":"SCHWAB CHARLES CORP"},
				"5":{"cik_str":1113169,"ticker":"TROW","title":"PRICE T ROWE GROUP INC"}
			}`))
		case r.URL.Path == "/company_tickers_mf.json":
			_, _ = w.Write([]byte(`{
				"fields": ["cik", "seriesId", "classId", "symbol"],
				"data": [
					[36405, "S000002839", "C000092055", "VOO"],
					[1100663, "S000068768", "C000219740", "SGOV"]
				]
			}`))
		case r.URL.Path == "/search-index":
			q := r.URL.Query().Get("q")
			switch {
			case strings.Contains(q, "S000002839"):
				_, _ = w.Write([]byte(`{
					"hits": {
						"hits": [
							{
								"_id": "0001752724-25-100001:primary_doc.xml",
								"_source": {"file_date": "2025-11-20", "period_ending": "2025-09-30", "form": "NPORT-P", "ciks": ["0000036405"]}
							},
							{
								"_id": "0001752724-26-200002:primary_doc.xml",
								"_source": {"file_date": "2026-11-27", "period_ending": "2026-09-30", "form": "NPORT-P", "ciks": ["0000036405"]}
							}
						]
					}
				}`))
			case strings.Contains(q, "S000068768"):
				_, _ = w.Write([]byte(`{
					"hits": {
						"hits": [
							{
								"_id": "0001752724-26-300003:primary_doc.xml",
								"_source": {"file_date": "2026-10-22", "period_ending": "2026-08-31", "form": "NPORT-P", "ciks": ["0001100663"]}
							}
						]
					}
				}`))
			default:
				_, _ = w.Write([]byte(`{"hits":{"hits":[]}}`))
			}
		case r.URL.Path == "/archives/36405/000175272426200002/primary_doc.xml":
			_, _ = w.Write([]byte(`<?xml version="1.0" encoding="UTF-8"?>
<edgarSubmission xmlns="http://www.sec.gov/edgar/nport">
  <formData>
    <genInfo>
      <seriesName>Vanguard S&amp;P 500 ETF</seriesName>
      <seriesId>S000002839</seriesId>
      <repPdDate>2026-09-30</repPdDate>
    </genInfo>
    <fundInfo>
      <netAssets>650000000000.00</netAssets>
    </fundInfo>
    <invstOrSecs>
      <invstOrSec>
        <name>NVIDIA Corp</name>
        <title>NVIDIA CORP</title>
        <pctVal>8.50</pctVal>
        <payoffProfile>Long</payoffProfile>
        <assetCat>EC</assetCat>
        <issuerCat>CORP</issuerCat>
        <invCountry>US</invCountry>
      </invstOrSec>
      <invstOrSec>
        <name>Alphabet Inc</name>
        <title>ALPHABET INC-A</title>
        <pctVal>3.10</pctVal>
        <payoffProfile>Long</payoffProfile>
        <assetCat>EC</assetCat>
        <issuerCat>CORP</issuerCat>
        <invCountry>US</invCountry>
      </invstOrSec>
      <invstOrSec>
        <name>Alphabet Inc</name>
        <title>ALPHABET INC-C</title>
        <pctVal>2.50</pctVal>
        <payoffProfile>Long</payoffProfile>
        <assetCat>EC</assetCat>
        <issuerCat>CORP</issuerCat>
        <invCountry>US</invCountry>
      </invstOrSec>
      <invstOrSec>
        <name>Berkshire Hathaway Inc</name>
        <title>BERKSHIRE HATH-B</title>
        <pctVal>1.60</pctVal>
        <payoffProfile>Long</payoffProfile>
        <assetCat>EC</assetCat>
        <issuerCat>CORP</issuerCat>
        <invCountry>US</invCountry>
      </invstOrSec>
      <invstOrSec>
        <name>Charles Schwab Corp/The</name>
        <title>CHARLES SCHWAB CORP</title>
        <pctVal>0.40</pctVal>
        <payoffProfile>Long</payoffProfile>
        <assetCat>EC</assetCat>
        <issuerCat>CORP</issuerCat>
        <invCountry>US</invCountry>
      </invstOrSec>
      <invstOrSec>
        <name>T Rowe Price Group Inc</name>
        <title>T ROWE PRICE GROUP</title>
        <pctVal>0.30</pctVal>
        <payoffProfile>Long</payoffProfile>
        <assetCat>EC</assetCat>
        <issuerCat>CORP</issuerCat>
        <invCountry>US</invCountry>
      </invstOrSec>
      <invstOrSec>
        <name>Toyota Motor Corp</name>
        <title>TOYOTA MOTOR CORP</title>
        <pctVal>1.20</pctVal>
        <payoffProfile>Long</payoffProfile>
        <assetCat>EC</assetCat>
        <issuerCat>CORP</issuerCat>
        <invCountry>JP</invCountry>
      </invstOrSec>
      <invstOrSec>
        <name>S&amp;P 500 E-Mini Future</name>
        <title>FUTURE</title>
        <pctVal>0.80</pctVal>
        <payoffProfile>Long</payoffProfile>
        <assetCat>DE</assetCat>
      </invstOrSec>
    </invstOrSecs>
  </formData>
</edgarSubmission>`))
		case r.URL.Path == "/archives/1100663/000175272426300003/primary_doc.xml":
			_, _ = w.Write([]byte(`<?xml version="1.0" encoding="UTF-8"?>
<edgarSubmission xmlns="http://www.sec.gov/edgar/nport">
  <formData>
    <genInfo>
      <seriesName>iShares 0-3 Month Treasury Bond ETF</seriesName>
      <seriesId>S000068768</seriesId>
      <repPdDate>2026-08-31</repPdDate>
    </genInfo>
    <invstOrSecs>
      <invstOrSec>
        <name>United States of America</name>
        <pctVal>52.5</pctVal>
        <payoffProfile>Long</payoffProfile>
        <assetCat>STIV</assetCat>
        <issuerCat>UST</issuerCat>
        <invCountry>US</invCountry>
      </invstOrSec>
      <invstOrSec>
        <name>United States of America</name>
        <pctVal>46.8</pctVal>
        <payoffProfile>Long</payoffProfile>
        <assetCat>STIV</assetCat>
        <issuerCat>UST</issuerCat>
        <invCountry>US</invCountry>
      </invstOrSec>
      <invstOrSec>
        <name>BlackRock Cash Funds</name>
        <pctVal>0.7</pctVal>
        <payoffProfile>Long</payoffProfile>
        <assetCat>STIV</assetCat>
        <issuerCat>RF</issuerCat>
        <invCountry>US</invCountry>
      </invstOrSec>
    </invstOrSecs>
  </formData>
</edgarSubmission>`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cli := NewClient()
	cli.tickersURL = srv.URL + "/company_tickers.json"
	cli.mfTickersURL = srv.URL + "/company_tickers_mf.json"
	cli.eftsSearchURL = srv.URL + "/search-index"
	cli.archivesBase = srv.URL + "/archives"

	// 1. Equity ETF with dual-class & reversed company names & international equity
	voo, err := cli.FetchETFHoldings(context.Background(), "VOO")
	if err != nil {
		t.Fatalf("FetchETFHoldings(VOO) failed: %v", err)
	}
	if voo == nil || voo.ReportDate != "2026-09-30" {
		t.Fatalf("unexpected VOO report header: %+v", voo)
	}
	byCode := map[string]NPortHolding{}
	for _, h := range voo.Holdings {
		byCode[h.Code] = h
	}
	for _, want := range []string{"NVDA", "GOOGL", "GOOG", "BRK.B", "SCHW", "TROW", BucketIntlEquity} {
		if _, ok := byCode[want]; !ok {
			t.Fatalf("expected holding %s in VOO, got %+v", want, voo.Holdings)
		}
	}
	if byCode["GOOGL"].Pct != 3.1 || byCode["GOOG"].Pct != 2.5 {
		t.Fatalf("expected GOOGL=3.1 and GOOG=2.5, got %+v / %+v", byCode["GOOGL"], byCode["GOOG"])
	}
	// Derivative row (DE) must be excluded.
	if len(voo.Holdings) != 7 {
		t.Fatalf("expected 7 holdings (excluding DE derivative), got %d: %+v", len(voo.Holdings), voo.Holdings)
	}

	// 2. Treasury ETF (SGOV) should aggregate UST & Cash MMF cleanly
	sgov, err := cli.FetchETFHoldings(context.Background(), "SGOV")
	if err != nil {
		t.Fatalf("FetchETFHoldings(SGOV) failed: %v", err)
	}
	if sgov == nil || len(sgov.Holdings) != 2 {
		t.Fatalf("expected 2 aggregated buckets for SGOV, got %+v", sgov)
	}
	if sgov.Holdings[0].Code != BucketUSTreasury || sgov.Holdings[0].Pct != 99.3 {
		t.Fatalf("expected BOND:UST 99.3%%, got %+v", sgov.Holdings[0])
	}
	if sgov.Holdings[1].Code != BucketCashMMF || sgov.Holdings[1].Pct != 0.7 {
		t.Fatalf("expected CASH:MMF 0.7%%, got %+v", sgov.Holdings[1])
	}

	// 3. Unknown / non-NPORT ticker returns (nil, nil)
	spy, err := cli.FetchETFHoldings(context.Background(), "SPY")
	if err != nil || spy != nil {
		t.Fatalf("expected (nil, nil) for non-NPORT ticker SPY, got %+v err=%v", spy, err)
	}

	// 4. IsRegisteredFund identifies funds listed in company_tickers_mf.json
	if !cli.IsRegisteredFund(context.Background(), "VOO") || cli.IsRegisteredFund(context.Background(), "AAPL") {
		t.Fatalf("unexpected IsRegisteredFund results for VOO / AAPL")
	}

	// 5. Derivative-centric ETF (e.g. CAOS box-spread / tail-risk) surfaces strategy bucket instead of 0.1%
	caosXML := []byte(`<?xml version="1.0" encoding="UTF-8"?>
<edgarSubmission xmlns="http://www.sec.gov/edgar/nport">
  <formData>
    <genInfo><seriesId>S000077908</seriesId><repPdDate>2026-09-30</repPdDate></genInfo>
    <invstOrSecs>
      <invstOrSec><name>SPY 12/18/2026 P</name><pctVal>89.5</pctVal><assetCat>DE</assetCat><payoffProfile>N/A</payoffProfile></invstOrSec>
      <invstOrSec><name>SPX 12/18/2026 P</name><pctVal>10.3</pctVal><assetCat>DE</assetCat><payoffProfile>N/A</payoffProfile></invstOrSec>
      <invstOrSec><name>Gov MMF</name><pctVal>0.2</pctVal><assetCat>STIV</assetCat><issuerCat>RF</issuerCat><invCountry>US</invCountry></invstOrSec>
    </invstOrSecs>
  </formData>
</edgarSubmission>`)
	caosRep, err := cli.parseNPortXML(caosXML, fundIdentity{Symbol: "CAOS", CIK: "0001592900", SeriesID: "S000077908"}, "2026-11-24", "")
	if err != nil || caosRep == nil || caosRep.TotalCoveragePct < 99.0 {
		t.Fatalf("expected CAOS derivative strategy coverage ~100%%, got %+v err=%v", caosRep, err)
	}
	if caosRep.Holdings[0].Code != BucketDerivative || caosRep.Holdings[0].AssetClass != "derivative" {
		t.Fatalf("expected DERIV:STRAT bucket first, got %+v", caosRep.Holdings)
	}

	// 6. Inverse/leveraged ETF with short swaps + repos + unmatched US equity
	sqqqXML := []byte(`<?xml version="1.0" encoding="UTF-8"?>
<edgarSubmission xmlns="http://www.sec.gov/edgar/nport">
  <formData>
    <genInfo><seriesId>S000099999</seriesId><repPdDate>2026-09-30</repPdDate></genInfo>
    <invstOrSecs>
      <invstOrSec><name>US Treasury Bill</name><pctVal>45.0</pctVal><assetCat>STIV</assetCat><issuerCat>UST</issuerCat><invCountry>US</invCountry><payoffProfile>Long</payoffProfile></invstOrSec>
      <invstOrSec><name>Tri-Party Repo</name><pctVal>10.0</pctVal><assetCat>RA</assetCat><issuerCat>CORP</issuerCat><invCountry>US</invCountry><payoffProfile>Long</payoffProfile></invstOrSec>
      <invstOrSec><name>Private Unlisted US Equity</name><pctVal>5.0</pctVal><assetCat>EC</assetCat><issuerCat>CORP</issuerCat><invCountry>US</invCountry><payoffProfile>Long</payoffProfile></invstOrSec>
      <invstOrSec><name>Nasdaq 100 Total Return Swap</name><pctVal>120.0</pctVal><assetCat>DE</assetCat><payoffProfile>Short</payoffProfile></invstOrSec>
    </invstOrSecs>
  </formData>
</edgarSubmission>`)
	sqqqRep, err := cli.parseNPortXML(sqqqXML, fundIdentity{Symbol: "SQQQ", CIK: "0001174610", SeriesID: "S000099999"}, "2026-11-24", "")
	if err != nil || sqqqRep == nil {
		t.Fatalf("parseNPortXML(SQQQ) failed: %v", err)
	}
	sqqqMap := map[string]NPortHolding{}
	for _, h := range sqqqRep.Holdings {
		sqqqMap[h.Code] = h
	}
	if _, ok := sqqqMap[BucketDerivative]; !ok {
		t.Fatalf("expected DERIV:STRAT bucket for short-swap inverse ETF, got %+v", sqqqRep.Holdings)
	}
	if other, ok := sqqqMap[BucketOtherAssets]; !ok || other.Pct < 14.9 {
		t.Fatalf("expected RA repo + unmatched US equity (15%%) in OTHER:ASSETS, got %+v", sqqqRep.Holdings)
	}
}
