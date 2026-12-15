package sec

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"math"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const (
	nportMaxXMLBytes  = 32 << 20 // 32 MiB cap for broad global funds (e.g. VT/VTI)
	nportMaxHoldings  = 600      // Covers full S&P 500 + buffer while keeping SQLite JSON compact
	nportMinWeightPct = 0.0005   // Ignore sub-0.0005% dust rows
)

// Special aggregate codes for non-US-equity or fixed-income buckets inside SEC Form N-PORT filings.
const (
	BucketUSTreasury  = "BOND:UST"
	BucketCorpBond    = "BOND:CORP"
	BucketCashMMF     = "CASH:MMF"
	BucketIntlEquity  = "INTL:EQ"
	BucketDerivative  = "DERIV:STRAT"
	BucketOtherAssets = "ASSET:OTHER"
)

type fundIdentity struct {
	CIK      string
	SeriesID string
	ClassID  string
	Symbol   string
}

// NPortHolding represents one aggregated holding parsed from SEC Form NPORT-P.
type NPortHolding struct {
	Code       string  `json:"code"`
	Name       string  `json:"name"`
	Pct        float64 `json:"pct"`
	AssetClass string  `json:"asset_class,omitempty"` // equity | treasury | bond | cash | intl_equity | other
	Country    string  `json:"country,omitempty"`
}

// NPortReport holds full look-through holdings extracted from a fund's latest SEC Form NPORT-P.
type NPortReport struct {
	Symbol           string         `json:"symbol"`
	CIK              string         `json:"cik"`
	SeriesID         string         `json:"series_id"`
	SeriesName       string         `json:"series_name,omitempty"`
	FilingDate       string         `json:"filing_date,omitempty"`
	ReportDate       string         `json:"report_date,omitempty"`
	NetAssetsUSD     float64        `json:"net_assets_usd,omitempty"`
	RawCount         int            `json:"raw_count"`
	MatchedEquityPct float64        `json:"matched_equity_pct"`
	TotalCoveragePct float64        `json:"total_coverage_pct"`
	Holdings         []NPortHolding `json:"holdings"`
}

// IsRegisteredFund reports whether symbol is listed in SEC's official registered ETF/mutual fund directory.
func (c *Client) IsRegisteredFund(ctx context.Context, symbol string) bool {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym == "" {
		return false
	}
	fi, err := c.resolveFundIdentity(ctx, sym)
	return err == nil && fi.SeriesID != "" && fi.CIK != ""
}

// FetchETFHoldings fetches and parses the latest SEC Form NPORT-P filing for a US-registered ETF/mutual fund.
// Returns (nil, nil) when the ticker is not an N-PORT filer (e.g., UITs like SPY or individual stocks).
func (c *Client) FetchETFHoldings(ctx context.Context, symbol string) (*NPortReport, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym == "" {
		return nil, nil
	}

	fi, err := c.resolveFundIdentity(ctx, sym)
	if err != nil {
		return nil, err
	}
	if fi.SeriesID == "" || fi.CIK == "" {
		return nil, nil
	}

	// Ensure company ticker/name index is loaded so equity rows resolve cleanly to US tickers.
	if err := c.ensureTickerIndex(ctx); err != nil {
		return nil, fmt.Errorf("load SEC ticker index for %s: %w", sym, err)
	}

	filing, err := c.findLatestNPortFiling(ctx, fi)
	if err != nil {
		return nil, err
	}
	if filing == nil || filing.docURL == "" {
		return nil, nil
	}

	resp, err := c.doGet(ctx, filing.docURL, "application/xml, text/xml, */*")
	if err != nil {
		return nil, fmt.Errorf("download NPORT-P XML for %s: %w", sym, err)
	}
	defer resp.Body.Close()

	cr := &countingReader{r: io.LimitReader(resp.Body, nportMaxXMLBytes+1)}
	report, err := c.parseNPortXMLReader(cr, fi, filing.filingDate, filing.reportDate)
	if cr.n > nportMaxXMLBytes {
		return nil, fmt.Errorf("NPORT-P XML for %s exceeds %d byte limit", sym, nportMaxXMLBytes)
	}
	if err != nil {
		return nil, fmt.Errorf("parse NPORT-P XML for %s: %w", sym, err)
	}
	return report, nil
}

type countingReader struct {
	r io.Reader
	n int64
}

func (cr *countingReader) Read(p []byte) (int, error) {
	n, err := cr.r.Read(p)
	cr.n += int64(n)
	return n, err
}

func (c *Client) resolveFundIdentity(ctx context.Context, sym string) (fundIdentity, error) {
	c.mu.Lock()
	if len(c.mfBySymbol) > 0 && time.Since(c.mfLoadedAt) < tickerMapTTL {
		fi := c.mfBySymbol[sym]
		c.mu.Unlock()
		return fi, nil
	}
	if len(c.mfBySymbol) == 0 && !c.mfFailedAt.IsZero() && time.Since(c.mfFailedAt) < mfFailureBackoff {
		lastErr := c.mfLastErr
		c.mu.Unlock()
		if lastErr != nil {
			return fundIdentity{}, lastErr
		}
		return fundIdentity{}, fmt.Errorf("SEC fund directory temporarily unavailable")
	}
	c.mu.Unlock()

	ch := c.sf.DoChan("mf_tickers", func() (any, error) {
		c.mu.Lock()
		if len(c.mfBySymbol) > 0 && time.Since(c.mfLoadedAt) < tickerMapTTL {
			c.mu.Unlock()
			return nil, nil
		}
		if len(c.mfBySymbol) == 0 && !c.mfFailedAt.IsZero() && time.Since(c.mfFailedAt) < mfFailureBackoff {
			lastErr := c.mfLastErr
			c.mu.Unlock()
			if lastErr != nil {
				return nil, lastErr
			}
			return nil, fmt.Errorf("SEC fund directory temporarily unavailable")
		}
		c.mu.Unlock()

		fetchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 25*time.Second)
		defer cancel()
		body, err := c.getJSON(fetchCtx, c.mfTickersURL)
		if err != nil {
			c.mu.Lock()
			hasStale := len(c.mfBySymbol) > 0
			if !hasStale {
				c.mfFailedAt = time.Now()
				c.mfLastErr = err
			}
			c.mu.Unlock()
			if hasStale {
				return nil, nil
			}
			return nil, err
		}

		var payload struct {
			Fields []string `json:"fields"`
			Data   [][]any  `json:"data"`
		}
		if err := json.Unmarshal(body, &payload); err != nil {
			decErr := fmt.Errorf("decode SEC company_tickers_mf.json: %w", err)
			c.mu.Lock()
			hasStale := len(c.mfBySymbol) > 0
			if !hasStale {
				c.mfFailedAt = time.Now()
				c.mfLastErr = decErr
			}
			c.mu.Unlock()
			if hasStale {
				return nil, nil
			}
			return nil, decErr
		}

		cikIdx, seriesIdx, classIdx, symIdx := 0, 1, 2, 3
		for i, f := range payload.Fields {
			switch strings.ToLower(strings.TrimSpace(f)) {
			case "cik":
				cikIdx = i
			case "seriesid":
				seriesIdx = i
			case "classid":
				classIdx = i
			case "symbol":
				symIdx = i
			}
		}

		next := make(map[string]fundIdentity, len(payload.Data))
		for _, row := range payload.Data {
			if len(row) <= symIdx || len(row) <= seriesIdx || len(row) <= cikIdx {
				continue
			}
			ticker := strings.ToUpper(strings.TrimSpace(anyString(row[symIdx])))
			seriesID := strings.ToUpper(strings.TrimSpace(anyString(row[seriesIdx])))
			cik := normalizeCIK(row[cikIdx])
			if ticker == "" || seriesID == "" || cik == "" {
				continue
			}
			classID := ""
			if len(row) > classIdx {
				classID = strings.ToUpper(strings.TrimSpace(anyString(row[classIdx])))
			}
			next[ticker] = fundIdentity{
				CIK:      cik,
				SeriesID: seriesID,
				ClassID:  classID,
				Symbol:   ticker,
			}
		}

		c.mu.Lock()
		c.mfBySymbol = next
		c.mfLoadedAt = time.Now()
		c.mfFailedAt = time.Time{}
		c.mfLastErr = nil
		c.mu.Unlock()
		return nil, nil
	})
	select {
	case res := <-ch:
		if res.Err != nil {
			return fundIdentity{}, res.Err
		}
	case <-ctx.Done():
		return fundIdentity{}, ctx.Err()
	}
	c.mu.Lock()
	fi := c.mfBySymbol[sym]
	c.mu.Unlock()
	return fi, nil
}

type nportFilingRef struct {
	accession   string
	docName     string
	filingDate  string
	reportDate  string
	isAmendment bool
	docURL      string
}

func (c *Client) findLatestNPortFiling(ctx context.Context, fi fundIdentity) (*nportFilingRef, error) {
	// Query SEC EFTS full-text index by exact SeriesID (e.g. "S000002839") restricted to recent 2 years first.
	startDate := time.Now().UTC().AddDate(-2, 0, 0).Format("2006-01-02")
	ref, err := c.queryEFTSNPort(ctx, fi, startDate)
	if err != nil {
		return nil, err
	}
	if ref != nil {
		return ref, nil
	}
	// Fallback without startdt for older / infrequently-filed funds.
	return c.queryEFTSNPort(ctx, fi, "")
}

func (c *Client) queryEFTSNPort(ctx context.Context, fi fundIdentity, startDate string) (*nportFilingRef, error) {
	q := url.Values{}
	q.Set("q", `"`+fi.SeriesID+`"`)
	q.Set("forms", "NPORT-P")
	if startDate != "" {
		q.Set("dateRange", "custom")
		q.Set("startdt", startDate)
	}
	target := c.eftsSearchURL + "?" + q.Encode()
	body, err := c.getJSON(ctx, target)
	if err != nil {
		return nil, err
	}

	var resp struct {
		Hits struct {
			Hits []struct {
				ID     string `json:"_id"`
				Source struct {
					FileDate     string   `json:"file_date"`
					PeriodEnding string   `json:"period_ending"`
					Form         string   `json:"form"`
					CIKs         []string `json:"ciks"`
				} `json:"_source"`
			} `json:"hits"`
		} `json:"hits"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("decode SEC EFTS response: %w", err)
	}

	cikTrimmed := strings.TrimLeft(fi.CIK, "0")
	if cikTrimmed == "" {
		cikTrimmed = "0"
	}

	var best *nportFilingRef
	for _, hit := range resp.Hits.Hits {
		form := strings.ToUpper(strings.TrimSpace(hit.Source.Form))
		if form != "" && !strings.HasPrefix(form, "NPORT-P") {
			continue
		}
		if len(hit.Source.CIKs) > 0 && !containsCIK(hit.Source.CIKs, fi.CIK) {
			continue
		}
		acc, doc, ok := strings.Cut(strings.TrimSpace(hit.ID), ":")
		acc = strings.TrimSpace(acc)
		doc = strings.TrimSpace(doc)
		if !ok || !isValidAccessionNumber(acc) || !isValidPrimaryDoc(doc) {
			continue
		}
		if !strings.HasSuffix(strings.ToLower(doc), ".xml") {
			continue
		}
		fDate := strings.TrimSpace(hit.Source.FileDate)
		rDate := strings.TrimSpace(hit.Source.PeriodEnding)
		isAmend := strings.HasSuffix(form, "/A")
		if best != nil {
			// Prefer newer period_ending, breaking ties by filing_date, then NPORT-P/A amendment over base filing.
			if rDate < best.reportDate {
				continue
			}
			if rDate == best.reportDate {
				if fDate < best.filingDate {
					continue
				}
				if fDate == best.filingDate && (!isAmend || best.isAmendment) {
					continue
				}
			}
		}
		accNoDash := strings.ReplaceAll(acc, "-", "")
		best = &nportFilingRef{
			accession:   acc,
			docName:     doc,
			filingDate:  fDate,
			reportDate:  rDate,
			isAmendment: isAmend,
			docURL:      fmt.Sprintf("%s/%s/%s/%s", strings.TrimRight(c.archivesBase, "/"), cikTrimmed, accNoDash, doc),
		}
	}
	return best, nil
}

func containsCIK(ciks []string, target string) bool {
	want := strings.TrimLeft(strings.TrimSpace(target), "0")
	for _, raw := range ciks {
		if strings.TrimLeft(strings.TrimSpace(raw), "0") == want {
			return true
		}
	}
	return false
}

// --- Streaming XML Parser for SEC Form NPORT-P ---

type xmlGenInfo struct {
	SeriesName string `xml:"seriesName"`
	SeriesID   string `xml:"seriesId"`
	RepPdDate  string `xml:"repPdDate"`
	RepPdEnd   string `xml:"repPdEnd"`
}

type xmlFundInfo struct {
	NetAssets string `xml:"netAssets"`
}

type xmlOtherIdentifier struct {
	OtherDesc string `xml:"otherDesc,attr"`
	Value     string `xml:"value,attr"`
}

type xmlIdentifiers struct {
	Ticker struct {
		Value string `xml:"value,attr"`
	} `xml:"ticker"`
	ISIN struct {
		Value string `xml:"value,attr"`
	} `xml:"isin"`
	Others []xmlOtherIdentifier `xml:"other"`
}

type xmlInvstOrSec struct {
	Name          string         `xml:"name"`
	Title         string         `xml:"title"`
	CUSIP         string         `xml:"cusip"`
	Identifiers   xmlIdentifiers `xml:"identifiers"`
	ValUSD        string         `xml:"valUSD"`
	PctVal        string         `xml:"pctVal"`
	PayoffProfile string         `xml:"payoffProfile"`
	AssetCat      string         `xml:"assetCat"`
	IssuerCat     string         `xml:"issuerCat"`
	InvCountry    string         `xml:"invCountry"`
}

func (c *Client) parseNPortXML(rawXML []byte, fi fundIdentity, filingDate, reportDate string) (*NPortReport, error) {
	return c.parseNPortXMLReader(bytes.NewReader(rawXML), fi, filingDate, reportDate)
}

func (c *Client) parseNPortXMLReader(r io.Reader, fi fundIdentity, filingDate, reportDate string) (*NPortReport, error) {
	dec := xml.NewDecoder(r)

	type aggRow struct {
		code       string
		name       string
		pct        float64
		assetClass string
		country    string
	}
	agg := map[string]*aggRow{}
	addAgg := func(code, name, assetClass, country string, pct float64) {
		if pct <= 0 {
			return
		}
		row, ok := agg[code]
		if !ok {
			row = &aggRow{
				code:       code,
				name:       name,
				assetClass: assetClass,
				country:    country,
			}
			agg[code] = row
		}
		row.pct += pct
		if row.name == "" && name != "" {
			row.name = name
		}
	}

	var (
		seriesName    string
		netAssets     float64
		rawCount      int
		matchedEq     float64
		totalCov      float64
		derivativePct float64
		shortDerivPct float64
	)

	// Snapshot title index once under lock so decoding stays lock-free.
	c.mu.Lock()
	exactIdx := c.titleExactIndex
	normIdx := c.titleNormIndex
	sortedIdx := c.titleSortedIndex
	c.mu.Unlock()

	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		se, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		switch se.Name.Local {
		case "genInfo":
			var gi xmlGenInfo
			if err := dec.DecodeElement(&gi, &se); err != nil {
				return nil, fmt.Errorf("decode NPORT-P genInfo: %w", err)
			}
			if gi.SeriesID != "" && !strings.EqualFold(strings.TrimSpace(gi.SeriesID), fi.SeriesID) {
				return nil, fmt.Errorf("NPORT-P series mismatch: got %s want %s", gi.SeriesID, fi.SeriesID)
			}
			if s := strings.TrimSpace(gi.SeriesName); s != "" {
				seriesName = s
			}
			if reportDate == "" {
				reportDate = strings.TrimSpace(gi.RepPdDate)
				if reportDate == "" {
					reportDate = strings.TrimSpace(gi.RepPdEnd)
				}
			}
		case "fundInfo":
			var finfo xmlFundInfo
			if err := dec.DecodeElement(&finfo, &se); err == nil {
				if v, err := strconv.ParseFloat(strings.TrimSpace(finfo.NetAssets), 64); err == nil && v > 0 {
					netAssets = v
				}
			}
		case "invstOrSec":
			var secItem xmlInvstOrSec
			if err := dec.DecodeElement(&secItem, &se); err != nil {
				continue
			}
			rawCount++
			pct, err := strconv.ParseFloat(strings.TrimSpace(secItem.PctVal), 64)
			if err != nil || math.IsNaN(pct) || math.IsInf(pct, 0) {
				continue
			}
			assetCat := strings.ToUpper(strings.TrimSpace(secItem.AssetCat))
			issuerCat := strings.ToUpper(strings.TrimSpace(secItem.IssuerCat))
			country := strings.ToUpper(strings.TrimSpace(secItem.InvCountry))
			payoff := strings.TrimSpace(secItem.PayoffProfile)
			isDeriv := assetCat == "DE" || strings.HasPrefix(assetCat, "DER")
			if strings.EqualFold(payoff, "Short") || pct <= nportMinWeightPct {
				if isDeriv && math.Abs(pct) > nportMinWeightPct {
					shortDerivPct += math.Abs(pct)
				}
				continue
			}
			name := strings.TrimSpace(secItem.Name)
			title := strings.TrimSpace(secItem.Title)
			if name == "" {
				name = title
			}

			// Track positive-weight derivatives separately; equity/bond ETFs skip small hedging futures,
			// while derivative-centric strategy ETFs (e.g. CAOS/SQQQ/TQQQ/NTSX) surface them as a strategy bucket.
			if isDeriv {
				derivativePct += pct
				continue
			}

			// Classify fixed-income & cash-equivalent holdings cleanly.
			switch {
			case issuerCat == "UST" || issuerCat == "USGA" || issuerCat == "USGSE" || assetCat == "UST":
				addAgg(BucketUSTreasury, "美国国债与政府短债", "treasury", "US", pct)
				totalCov += pct
				continue
			case assetCat == "DBT" || assetCat == "ABS-MBS" || assetCat == "ABS-APCP" || assetCat == "ABS-CBO" || assetCat == "ABS-O" || assetCat == "LON":
				addAgg(BucketCorpBond, "债券与固定收益证券", "bond", country, pct)
				totalCov += pct
				continue
			case assetCat == "STIV" || (assetCat == "RE" && issuerCat == "RF" && looksLikeMoneyMarketFund(name, title)):
				addAgg(BucketCashMMF, "现金与货币市场基金", "cash", country, pct)
				totalCov += pct
				continue
			case assetCat == "RA" || assetCat == "RP":
				addAgg(BucketOtherAssets, "回购协议与其他资产", "other", country, pct)
				totalCov += pct
				continue
			}

			// Equity / Fund / ADR holding: attempt to resolve US ticker.
			ticker := extractXMLTicker(secItem.Identifiers)
			if ticker == "" {
				ticker = matchEquityTicker(name, title, exactIdx, normIdx, sortedIdx)
			}
			if ticker != "" {
				ticker = applyShareClassOverride(ticker, name, title)
				addAgg(ticker, name, "equity", country, pct)
				matchedEq += pct
				totalCov += pct
				continue
			}

			// Non-US listed international equity without a US ticker.
			if (assetCat == "EC" || assetCat == "EP" || assetCat == "") && country != "" && country != "US" {
				addAgg(BucketIntlEquity, "非美国际股票", "intl_equity", "", pct)
				totalCov += pct
				continue
			}

			// Money market / registered fund fallback: distinguish cash/liquidity MMFs from other registered funds.
			if issuerCat == "RF" {
				if looksLikeMoneyMarketFund(name, title) {
					addAgg(BucketCashMMF, "现金与货币市场基金", "cash", country, pct)
				} else {
					addAgg(BucketOtherAssets, "其他注册基金与资产", "other", country, pct)
				}
				totalCov += pct
				continue
			}

			// Unmatched US equities / preferreds / other non-derivative assets fall into BucketOtherAssets instead of being dropped.
			if (assetCat == "EC" || assetCat == "EP" || assetCat == "") && (country == "US" || country == "") {
				addAgg(BucketOtherAssets, "其他美股与未匹配资产", "other", "US", pct)
				totalCov += pct
				continue
			}
		}
	}

	effDerivPct := derivativePct + shortDerivPct
	if totalCov < 100.0 && effDerivPct >= 30.0 {
		capped := math.Min(effDerivPct, 100.0-totalCov)
		if capped > nportMinWeightPct {
			addAgg(BucketDerivative, "衍生品与策略合约（期权/期货/互换）", "derivative", "US", capped)
			totalCov += capped
		}
	}

	holdings := make([]NPortHolding, 0, len(agg))
	for _, r := range agg {
		if r.pct <= nportMinWeightPct {
			continue
		}
		holdings = append(holdings, NPortHolding{
			Code:       r.code,
			Name:       r.name,
			Pct:        math.Round(r.pct*10000) / 10000,
			AssetClass: r.assetClass,
			Country:    r.country,
		})
	}
	sort.Slice(holdings, func(i, j int) bool {
		if holdings[i].Pct != holdings[j].Pct {
			return holdings[i].Pct > holdings[j].Pct
		}
		return holdings[i].Code < holdings[j].Code
	})
	if len(holdings) > nportMaxHoldings {
		var tailPct float64
		for _, h := range holdings[nportMaxHoldings:] {
			tailPct += h.Pct
		}
		holdings = holdings[:nportMaxHoldings]
		if tailPct > nportMinWeightPct {
			merged := false
			for i := range holdings {
				if holdings[i].Code == BucketOtherAssets {
					holdings[i].Pct = math.Round((holdings[i].Pct+tailPct)*10000) / 10000
					merged = true
					break
				}
			}
			if !merged {
				// Fold the last entry into the tail so len(holdings) stays <= nportMaxHoldings.
				last := holdings[nportMaxHoldings-1]
				tailPct += last.Pct
				holdings[nportMaxHoldings-1] = NPortHolding{
					Code:       BucketOtherAssets,
					Name:       "其他注册基金与资产",
					Pct:        math.Round(tailPct*10000) / 10000,
					AssetClass: "other",
				}
			}
		}
		matchedEq = 0
		totalCov = 0
		for _, h := range holdings {
			totalCov += h.Pct
			if h.AssetClass == "equity" {
				matchedEq += h.Pct
			}
		}
	}

	return &NPortReport{
		Symbol:           fi.Symbol,
		CIK:              fi.CIK,
		SeriesID:         fi.SeriesID,
		SeriesName:       seriesName,
		FilingDate:       filingDate,
		ReportDate:       reportDate,
		NetAssetsUSD:     math.Round(netAssets*100) / 100,
		RawCount:         rawCount,
		MatchedEquityPct: math.Round(math.Min(matchedEq, 100.0)*100) / 100,
		TotalCoveragePct: math.Round(math.Min(totalCov, 100.0)*100) / 100,
		Holdings:         holdings,
	}, nil
}

func extractXMLTicker(ids xmlIdentifiers) string {
	if v := canonicalUSStockTicker(ids.Ticker.Value); v != "" {
		return v
	}
	for _, o := range ids.Others {
		desc := strings.ToLower(strings.TrimSpace(o.OtherDesc))
		if strings.Contains(desc, "ticker") || strings.Contains(desc, "symbol") {
			if v := canonicalUSStockTicker(o.Value); v != "" {
				return v
			}
		}
	}
	return ""
}

func looksLikeMoneyMarketFund(name, title string) bool {
	combined := strings.ToLower(strings.TrimSpace(name + " " + title))
	for _, kw := range []string{
		"money market", "mmf", "liquidity", "cash fund", "cash management",
		"cash reserve", "treasury fund", "treasury money", "gov money",
		"government money", "govt money", "prime money",
		"short-term investment", "short term investment", "sweep",
	} {
		if strings.Contains(combined, kw) {
			return true
		}
	}
	return false
}

var allowedUSExchangeSuffixes = map[string]bool{
	"US": true, "UN": true, "UQ": true, "UW": true, "UP": true, "UR": true,
}

// canonicalUSStockTicker normalizes SEC equity tickers (e.g. "BRK-B" -> "BRK.B") and rejects non-ticker strings.
func canonicalUSStockTicker(raw string) string {
	s := strings.ToUpper(strings.TrimSpace(raw))
	if s == "" || len(s) > 16 {
		return ""
	}
	// Accept space-suffixed US exchange codes only (e.g. "AAPL US", "AAPL UW"); reject foreign ("7203 JP").
	if head, tail, ok := strings.Cut(s, " "); ok {
		suffix := strings.TrimSpace(tail)
		if !allowedUSExchangeSuffixes[suffix] {
			return ""
		}
		s = strings.TrimSpace(head)
	}
	s = strings.TrimPrefix(s, "US.")
	if s == "" || len(s) > 10 {
		return ""
	}
	// Convert single-letter class suffix dash to dot: BRK-B -> BRK.B, BF-B -> BF.B
	if idx := strings.LastIndex(s, "-"); idx > 0 && idx == len(s)-2 {
		suffix := s[idx+1]
		if suffix >= 'A' && suffix <= 'Z' {
			s = s[:idx] + "." + s[idx+1:]
		}
	}
	if strings.HasPrefix(s, ".") || strings.HasSuffix(s, ".") || strings.Count(s, ".") > 1 {
		return ""
	}
	// Validate characters (letters, digits, single internal dot) and reject pure-digit foreign tickers.
	hasLetter := false
	for _, r := range s {
		if r >= 'A' && r <= 'Z' {
			hasLetter = true
			continue
		}
		if (r >= '0' && r <= '9') || r == '.' {
			continue
		}
		return ""
	}
	if !hasLetter {
		return ""
	}
	return s
}

var companyStopWords = map[string]struct{}{
	"INC": {}, "INCORPORATED": {}, "CORP": {}, "CORPORATION": {},
	"CO": {}, "COS": {}, "COMPANY": {}, "COMPANIES": {},
	"LTD": {}, "LIMITED": {}, "PLC": {}, "NV": {}, "SA": {}, "SE": {}, "AG": {},
	"LP": {}, "LLC": {}, "THE": {}, "OF": {}, "AND": {},
	"HOLDING": {}, "HOLDINGS": {}, "HLDG": {}, "HLDGS": {},
	"GROUP": {}, "GRP": {}, "DEL": {}, "DE": {}, "NEW": {},
	"CLASS": {}, "CL": {}, "COMMON": {}, "STOCK": {}, "SHARES": {}, "SHS": {},
	"ORD": {}, "ORDINARY": {}, "ADR": {}, "ADS": {}, "TR": {}, "TRUST": {},
	"FUNDING": {},
}

// knownCompanyAliases resolves a few prominent US S&P 500 issuers whose SEC filing legal names
// differ structurally from fund N-PORT custodian naming conventions.
var knownCompanyAliases = map[string]string{
	"CHARLES SCHWAB":        "SCHW",
	"SCHWAB CHARLES":        "SCHW",
	"T ROWE PRICE":          "TROW",
	"PRICE T ROWE":          "TROW",
	"BLACKROCK":             "BLK",
	"WARNER BROS DISCOVERY": "WBD",
	"JPMORGAN CHASE":        "JPM",
	"BERKSHIRE HATHAWAY":    "BRK.B",
	"ALPHABET":              "GOOGL",
	"META PLATFORMS":        "META",
	"AMAZON COM":            "AMZN",
	"AMAZONCOM":             "AMZN",
	"LOWE S":                "LOW",
	"LOWES":                 "LOW",
	"MARSH MCLENNAN":        "MMC",
	"ESTEE LAUDER":          "EL",
	"WALT DISNEY":           "DIS",
	"MCDONALD S":            "MCD",
	"MCDONALDS":             "MCD",
	"MOODY S":               "MCO",
	"MOODYS":                "MCO",
	"S P GLOBAL":            "SPGI",
	"SP GLOBAL":             "SPGI",
	"L3HARRIS TECHNOLOGIES": "LHX",
	"AT T":                  "T",
	"ATT":                   "T",
}

func normalizeCompactName(s string) string {
	s = strings.ToUpper(strings.TrimSpace(s))
	if idx := strings.Index(s, "/"); idx > 0 {
		s = s[:idx]
	}
	var b strings.Builder
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func normalizeCompanyNameKeys(s string) (ordered string, sorted string) {
	s = strings.ToUpper(strings.TrimSpace(s))
	// Strip custodian domicile suffix like "/DE", "/OH", "/The", "/Los Angeles CA"
	if idx := strings.Index(s, "/"); idx > 0 {
		s = s[:idx]
	}
	// Replace apostrophes before splitting so "Lowe's" / "McDonald's" normalize cleanly
	s = strings.ReplaceAll(s, "'", " ")
	s = strings.ReplaceAll(s, "\u2019", " ")
	var b strings.Builder
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		} else {
			b.WriteByte(' ')
		}
	}
	rawToks := strings.Fields(b.String())
	toks := make([]string, 0, len(rawToks))
	for _, tok := range rawToks {
		if _, skip := companyStopWords[tok]; skip {
			continue
		}
		toks = append(toks, tok)
	}
	if len(toks) == 0 {
		return "", ""
	}
	ordered = strings.Join(toks, " ")
	if len(toks) == 1 {
		return ordered, ordered
	}
	cp := append([]string(nil), toks...)
	sort.Strings(cp)
	sorted = strings.Join(cp, " ")
	return ordered, sorted
}

func matchEquityTicker(name, title string, exactIdx, normIdx, sortedIdx map[string]string) string {
	tryOne := func(candidate string) string {
		if candidate == "" {
			return ""
		}
		nk, sk := normalizeCompanyNameKeys(candidate)
		if nk != "" {
			if tk, ok := knownCompanyAliases[nk]; ok {
				return tk
			}
		}
		if ex := normalizeCompactName(candidate); ex != "" {
			if tk, ok := exactIdx[ex]; ok {
				return tk
			}
		}
		if nk != "" {
			if tk, ok := normIdx[nk]; ok {
				return tk
			}
		}
		if sk != "" && strings.Contains(sk, " ") {
			if tk, ok := sortedIdx[sk]; ok {
				return tk
			}
		}
		return ""
	}
	if tk := tryOne(name); tk != "" {
		return tk
	}
	if title != "" && title != name {
		return tryOne(title)
	}
	return ""
}

func hasShareClassToken(s, cls string) bool {
	return strings.Contains(" "+s+" ", " CLASS "+cls+" ") ||
		strings.Contains(" "+s+" ", " CL "+cls+" ") ||
		strings.Contains(" "+s+" ", " CL."+cls+" ")
}

func applyShareClassOverride(ticker, name, title string) string {
	combined := strings.ToUpper(name + " " + title)
	trimmedTitle := strings.ToUpper(strings.TrimSpace(title))
	isClassA := hasShareClassToken(combined, "A") || strings.HasSuffix(trimmedTitle, "-A")
	isClassB := hasShareClassToken(combined, "B") || strings.HasSuffix(trimmedTitle, "-B")
	isClassC := hasShareClassToken(combined, "C") || strings.HasSuffix(trimmedTitle, "-C")

	switch ticker {
	case "GOOGL", "GOOG":
		if isClassC {
			return "GOOG"
		}
		if isClassA {
			return "GOOGL"
		}
	case "BRK.A", "BRK.B":
		if isClassB {
			return "BRK.B"
		}
		if isClassA {
			return "BRK.A"
		}
	case "FOXA", "FOX":
		if isClassB {
			return "FOX"
		}
		if isClassA {
			return "FOXA"
		}
	case "NWSA", "NWS":
		if isClassB {
			return "NWS"
		}
		if isClassA {
			return "NWSA"
		}
	case "BF.A", "BF.B":
		if isClassB {
			return "BF.B"
		}
		if isClassA {
			return "BF.A"
		}
	case "LEN", "LEN.B":
		if isClassB {
			return "LEN.B"
		}
		if isClassA {
			return "LEN"
		}
	case "HEI", "HEI.A":
		if isClassA {
			return "HEI.A"
		}
	case "UHAL", "UHAL.B":
		if isClassB || strings.Contains(combined, "SERIES N") || strings.Contains(combined, "SER N") || strings.Contains(combined, "NON-VOTING") {
			return "UHAL.B"
		}
		if isClassA {
			return "UHAL"
		}
	case "Z", "ZG":
		if isClassA {
			return "ZG"
		}
		if isClassC {
			return "Z"
		}
	}
	return ticker
}

func anyString(v any) string {
	if v == nil {
		return ""
	}
	switch x := v.(type) {
	case string:
		return x
	case float64:
		return strconv.FormatInt(int64(x), 10)
	case int64:
		return strconv.FormatInt(x, 10)
	default:
		return fmt.Sprint(v)
	}
}
