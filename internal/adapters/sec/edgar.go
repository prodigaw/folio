package sec

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/netx"
	"folio/internal/security"
	"golang.org/x/sync/singleflight"
)

const (
	defaultTickersURL     = "https://www.sec.gov/files/company_tickers.json"
	defaultMFTickersURL   = "https://www.sec.gov/files/company_tickers_mf.json"
	defaultSubmissionsFmt = "https://data.sec.gov/submissions/CIK%s.json"
	defaultEFTSSearchURL  = "https://efts.sec.gov/LATEST/search-index"
	defaultArchivesBase   = "https://www.sec.gov/Archives/edgar/data"
	defaultUserAgent      = "FolioWorkstation/4.0 (self-hosted personal research; contact@example.com)"
	tickerMapTTL          = 24 * time.Hour
	mfFailureBackoff      = 2 * time.Minute
	secRateSpacing        = 120 * time.Millisecond
	secMaxRetryAfter      = 3 * time.Second
)

// Filing represents one official SEC EDGAR filing for a US issuer.
type Filing struct {
	Form            string `json:"form"`
	FormLabel       string `json:"form_label"`
	FilingDate      string `json:"filing_date"`
	ReportDate      string `json:"report_date,omitempty"`
	AccessionNumber string `json:"accession_number"`
	Description     string `json:"description"`
	URL             string `json:"url"`
}

// Client is a lightweight, zero-key SEC EDGAR REST client compliant with SEC Fair Access policy.
type Client struct {
	httpCli        *http.Client
	tickersURL     string
	mfTickersURL   string
	submissionsFmt string
	eftsSearchURL  string
	archivesBase   string
	userAgent      string

	mu               sync.Mutex
	cikBySymbol      map[string]string
	titleExactIndex  map[string]string
	titleNormIndex   map[string]string
	titleSortedIndex map[string]string
	cikLoadedAt      time.Time

	mfBySymbol  map[string]fundIdentity
	mfLoadedAt  time.Time
	mfFailedAt  time.Time
	mfLastErr   error
	nextAllowed time.Time
	sf          singleflight.Group
}

func NewClient() *Client {
	c := &Client{
		tickersURL:       defaultTickersURL,
		mfTickersURL:     defaultMFTickersURL,
		submissionsFmt:   defaultSubmissionsFmt,
		eftsSearchURL:    defaultEFTSSearchURL,
		archivesBase:     defaultArchivesBase,
		userAgent:        defaultUserAgent,
		cikBySymbol:      map[string]string{},
		titleExactIndex:  map[string]string{},
		titleNormIndex:   map[string]string{},
		titleSortedIndex: map[string]string{},
		mfBySymbol:       map[string]fundIdentity{},
	}
	c.httpCli = &http.Client{
		Timeout: 20 * time.Second,
		Transport: netx.NewTransport(&tls.Config{
			MinVersion: tls.VersionTLS12,
		}, nil),
		CheckRedirect: c.checkRedirect,
	}
	return c
}

// SetUserAgent sets the SEC Fair Access User-Agent header when non-empty.
func (c *Client) SetUserAgent(ua string) {
	trimmed := strings.TrimSpace(ua)
	if trimmed == "" {
		return
	}
	c.mu.Lock()
	c.userAgent = trimmed
	c.mu.Unlock()
}

func (c *Client) currentUserAgent() string {
	c.mu.Lock()
	ua := c.userAgent
	c.mu.Unlock()
	if ua == "" {
		return defaultUserAgent
	}
	return ua
}

func (c *Client) checkRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 3 {
		return errors.New("too many redirects")
	}
	if req.URL == nil {
		return errors.New("empty redirect URL")
	}
	host := strings.ToLower(req.URL.Hostname())
	if host == "sec.gov" || strings.HasSuffix(host, ".sec.gov") {
		if !strings.EqualFold(req.URL.Scheme, "https") {
			return errors.New("non-https redirect rejected")
		}
		_, err := security.ValidateSafeExternalURL(req.URL.String())
		return err
	}
	for _, rawBase := range []string{c.archivesBase, c.eftsSearchURL, c.tickersURL, c.mfTickersURL, c.submissionsFmt} {
		bu, err := url.Parse(strings.TrimSpace(rawBase))
		if err != nil || bu.Host == "" {
			continue
		}
		if strings.EqualFold(req.URL.Host, bu.Host) && strings.EqualFold(req.URL.Scheme, bu.Scheme) {
			return nil
		}
	}
	return fmt.Errorf("redirect to untrusted host %q rejected", req.URL.Hostname())
}

func isValidAccessionNumber(acc string) bool {
	if acc == "" || len(acc) > 40 {
		return false
	}
	if acc[0] == '-' || acc[len(acc)-1] == '-' {
		return false
	}
	hasDigit := false
	for i := 0; i < len(acc); i++ {
		ch := acc[i]
		if ch >= '0' && ch <= '9' {
			hasDigit = true
			continue
		}
		if ch == '-' {
			continue
		}
		return false
	}
	return hasDigit
}

func isValidPrimaryDoc(doc string) bool {
	if doc == "" {
		return false
	}
	return !strings.Contains(doc, "..") &&
		!strings.HasPrefix(doc, "/") &&
		!strings.ContainsAny(doc, "\\?# \t\r\n")
}

var relevantForms = map[string]string{
	"10-K":    "年报 (10-K)",
	"10-K/A":  "年报修订 (10-K/A)",
	"10-Q":    "季报 (10-Q)",
	"10-Q/A":  "季报修订 (10-Q/A)",
	"8-K":     "重大事件 (8-K)",
	"20-F":    "外企年报 (20-F)",
	"6-K":     "外企临报 (6-K)",
	"DEF 14A": "委托书 (DEF 14A)",
	"4":       "高管交易 (Form 4)",
	"S-1":     "招股书 (S-1)",
	"N-CSR":   "基金年报 (N-CSR)",
	"N-CSRS":  "基金半年报 (N-CSRS)",
	"485BPOS": "基金招股更新",
}

// RecentFilings fetches up to limit recent material SEC filings for a US equity/ETF ticker.
func (c *Client) RecentFilings(ctx context.Context, symbol string, limit int) ([]Filing, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym == "" {
		return nil, nil
	}
	if limit <= 0 || limit > 25 {
		limit = 10
	}

	cik, err := c.resolveCIK(ctx, sym)
	if err != nil || cik == "" {
		return nil, err
	}

	subURL := fmt.Sprintf(c.submissionsFmt, cik)
	body, err := c.getJSON(ctx, subURL)
	if err != nil {
		return nil, err
	}

	var payload struct {
		Name    string `json:"name"`
		Filings struct {
			Recent struct {
				AccessionNumber       []string `json:"accessionNumber"`
				FilingDate            []string `json:"filingDate"`
				ReportDate            []string `json:"reportDate"`
				Form                  []string `json:"form"`
				PrimaryDocument       []string `json:"primaryDocument"`
				PrimaryDocDescription []string `json:"primaryDocDescription"`
			} `json:"recent"`
		} `json:"filings"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, fmt.Errorf("decode SEC submissions: %w", err)
	}

	rec := payload.Filings.Recent
	n := len(rec.Form)
	if len(rec.AccessionNumber) < n {
		n = len(rec.AccessionNumber)
	}
	if len(rec.FilingDate) < n {
		n = len(rec.FilingDate)
	}

	cikTrimmed := strings.TrimLeft(cik, "0")
	if cikTrimmed == "" {
		cikTrimmed = "0"
	}

	out := make([]Filing, 0, limit)
	for i := 0; i < n && len(out) < limit; i++ {
		form := strings.ToUpper(strings.TrimSpace(rec.Form[i]))
		label, ok := relevantForms[form]
		if !ok {
			continue
		}
		acc := strings.TrimSpace(rec.AccessionNumber[i])
		if !isValidAccessionNumber(acc) {
			continue
		}
		accNoDash := strings.ReplaceAll(acc, "-", "")
		doc := ""
		if i < len(rec.PrimaryDocument) {
			doc = strings.TrimSpace(rec.PrimaryDocument[i])
		}
		desc := ""
		if i < len(rec.PrimaryDocDescription) {
			desc = strings.TrimSpace(rec.PrimaryDocDescription[i])
		}
		if desc == "" {
			desc = label
		}
		repDate := ""
		if i < len(rec.ReportDate) {
			repDate = strings.TrimSpace(rec.ReportDate[i])
		}
		filingURL := fmt.Sprintf("%s/%s/%s/%s-index.htm", strings.TrimRight(c.archivesBase, "/"), cikTrimmed, accNoDash, acc)
		if isValidPrimaryDoc(doc) {
			// Strip optional XSL prefix (e.g. xslF345X05/doc.xml -> raw link works directly on sec.gov)
			filingURL = fmt.Sprintf("%s/%s/%s/%s", strings.TrimRight(c.archivesBase, "/"), cikTrimmed, accNoDash, doc)
		}
		filingURL = security.SanitizePublicURL(filingURL)

		out = append(out, Filing{
			Form:            form,
			FormLabel:       label,
			FilingDate:      strings.TrimSpace(rec.FilingDate[i]),
			ReportDate:      repDate,
			AccessionNumber: acc,
			Description:     desc,
			URL:             filingURL,
		})
	}
	return out, nil
}

func (c *Client) ensureTickerIndex(ctx context.Context) error {
	c.mu.Lock()
	fresh := len(c.cikBySymbol) > 0 && time.Since(c.cikLoadedAt) < tickerMapTTL
	c.mu.Unlock()
	if fresh {
		return nil
	}

	ch := c.sf.DoChan("ticker_index", func() (any, error) {
		c.mu.Lock()
		if len(c.cikBySymbol) > 0 && time.Since(c.cikLoadedAt) < tickerMapTTL {
			c.mu.Unlock()
			return nil, nil
		}
		c.mu.Unlock()

		fetchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 25*time.Second)
		defer cancel()
		body, err := c.getJSON(fetchCtx, c.tickersURL)
		if err != nil {
			c.mu.Lock()
			hasStale := len(c.cikBySymbol) > 0
			c.mu.Unlock()
			if hasStale {
				return nil, nil
			}
			return nil, err
		}

		var raw map[string]struct {
			CIK    any    `json:"cik_str"`
			Ticker string `json:"ticker"`
			Title  string `json:"title"`
		}
		if err := json.Unmarshal(body, &raw); err != nil {
			c.mu.Lock()
			hasStale := len(c.cikBySymbol) > 0
			c.mu.Unlock()
			if hasStale {
				return nil, nil
			}
			return nil, fmt.Errorf("decode SEC company_tickers.json: %w", err)
		}

		// Preserve numeric key order (SEC ranks primary/large-cap listings first, e.g. 0=NVDA/AAPL).
		type indexedEntry struct {
			ord    int
			cik    string
			ticker string
			title  string
		}
		entries := make([]indexedEntry, 0, len(raw))
		for k, entry := range raw {
			t := strings.ToUpper(strings.TrimSpace(entry.Ticker))
			if t == "" {
				continue
			}
			cikStr := normalizeCIK(entry.CIK)
			if cikStr == "" {
				continue
			}
			ord, err := strconv.Atoi(k)
			if err != nil {
				ord = 1 << 30
			}
			entries = append(entries, indexedEntry{
				ord:    ord,
				cik:    cikStr,
				ticker: t,
				title:  strings.TrimSpace(entry.Title),
			})
		}
		sort.Slice(entries, func(i, j int) bool {
			if entries[i].ord != entries[j].ord {
				return entries[i].ord < entries[j].ord
			}
			return entries[i].ticker < entries[j].ticker
		})

		nextCIK := make(map[string]string, len(entries))
		nextExact := make(map[string]string, len(entries))
		nextNorm := make(map[string]string, len(entries))
		nextSorted := make(map[string]string, len(entries))
		for _, e := range entries {
			nextCIK[e.ticker] = e.cik
			canon := canonicalUSStockTicker(e.ticker)
			if canon == "" || e.title == "" {
				continue
			}
			if ex := normalizeCompactName(e.title); ex != "" {
				if _, exists := nextExact[ex]; !exists {
					nextExact[ex] = canon
				}
			}
			if nk, sk := normalizeCompanyNameKeys(e.title); nk != "" {
				if _, exists := nextNorm[nk]; !exists {
					nextNorm[nk] = canon
				}
				if sk != "" && len(strings.Fields(sk)) >= 2 {
					if _, exists := nextSorted[sk]; !exists {
						nextSorted[sk] = canon
					}
				}
			}
		}

		c.mu.Lock()
		c.cikBySymbol = nextCIK
		c.titleExactIndex = nextExact
		c.titleNormIndex = nextNorm
		c.titleSortedIndex = nextSorted
		c.cikLoadedAt = time.Now()
		c.mu.Unlock()
		return nil, nil
	})
	select {
	case res := <-ch:
		return res.Err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *Client) resolveCIK(ctx context.Context, sym string) (string, error) {
	if err := c.ensureTickerIndex(ctx); err != nil {
		return "", err
	}
	c.mu.Lock()
	cik := c.lookupSymbolLocked(sym)
	c.mu.Unlock()
	return cik, nil
}

func (c *Client) lookupSymbolLocked(sym string) string {
	if cik, ok := c.cikBySymbol[sym]; ok {
		return cik
	}
	// Handle BRK.B <-> BRK-B ticker punctuation difference
	alt := strings.ReplaceAll(sym, ".", "-")
	if cik, ok := c.cikBySymbol[alt]; ok {
		return cik
	}
	alt2 := strings.ReplaceAll(sym, "-", ".")
	if cik, ok := c.cikBySymbol[alt2]; ok {
		return cik
	}
	return ""
}

func normalizeCIK(v any) string {
	switch x := v.(type) {
	case float64:
		if x <= 0 {
			return ""
		}
		return fmt.Sprintf("%010d", int64(x))
	case int64:
		if x <= 0 {
			return ""
		}
		return fmt.Sprintf("%010d", x)
	case string:
		n, err := strconv.ParseInt(strings.TrimSpace(x), 10, 64)
		if err != nil || n <= 0 {
			return ""
		}
		return fmt.Sprintf("%010d", n)
	default:
		return ""
	}
}

func (c *Client) getJSON(ctx context.Context, targetURL string) ([]byte, error) {
	return c.getBytes(ctx, targetURL, "application/json", 8<<20)
}

func (c *Client) waitRateSlot(ctx context.Context) error {
	// Sequential slot reservation prevents concurrent callers from bursting together past 10 req/s.
	c.mu.Lock()
	now := time.Now()
	slot := now
	if c.nextAllowed.After(now) {
		slot = c.nextAllowed
	}
	c.nextAllowed = slot.Add(secRateSpacing)
	wait := slot.Sub(now)
	c.mu.Unlock()
	if wait > 0 {
		timer := time.NewTimer(wait)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
		}
	}
	return nil
}

func parseSECRetryAfter(raw string) time.Duration {
	const defaultDelay = 500 * time.Millisecond
	s := strings.TrimSpace(raw)
	if s == "" {
		return defaultDelay
	}
	var d time.Duration
	if secs, err := strconv.ParseFloat(s, 64); err == nil && secs > 0 {
		d = time.Duration(secs * float64(time.Second))
	} else if t, err := http.ParseTime(s); err == nil {
		d = time.Until(t)
	} else {
		return defaultDelay
	}
	if d < 100*time.Millisecond {
		d = 100 * time.Millisecond
	}
	if d > secMaxRetryAfter {
		d = secMaxRetryAfter
	}
	return d
}

func (c *Client) doGet(ctx context.Context, targetURL, accept string) (*http.Response, error) {
	const maxAttempts = 2 // 1 initial attempt + up to 1 bounded retry on 429/503
	for attempt := 0; attempt < maxAttempts; attempt++ {
		if err := c.waitRateSlot(ctx); err != nil {
			return nil, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", c.currentUserAgent())
		if accept != "" {
			req.Header.Set("Accept", accept)
		}
		resp, err := c.httpCli.Do(req)
		if err != nil {
			return nil, err
		}
		if (resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusServiceUnavailable) && attempt == 0 {
			wait := parseSECRetryAfter(resp.Header.Get("Retry-After"))
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
			resp.Body.Close()
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, ctx.Err()
			case <-timer.C:
			}
			continue
		}
		if resp.StatusCode >= 400 {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
			resp.Body.Close()
			return nil, fmt.Errorf("SEC HTTP %d", resp.StatusCode)
		}
		return resp, nil
	}
	return nil, errors.New("SEC request failed")
}

func (c *Client) getBytes(ctx context.Context, targetURL, accept string, maxBytes int64) ([]byte, error) {
	resp, err := c.doGet(ctx, targetURL, accept)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if maxBytes <= 0 {
		maxBytes = 8 << 20
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(body)) > maxBytes {
		return nil, fmt.Errorf("SEC response exceeds %d byte limit", maxBytes)
	}
	return body, nil
}
