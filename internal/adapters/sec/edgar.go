package sec

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/security"
)

const (
	defaultTickersURL     = "https://www.sec.gov/files/company_tickers.json"
	defaultSubmissionsFmt = "https://data.sec.gov/submissions/CIK%s.json"
	defaultArchivesBase   = "https://www.sec.gov/Archives/edgar/data"
	defaultUserAgent      = "FolioWorkstation/4.0 (self-hosted personal research; contact@example.com)"
	tickerMapTTL          = 24 * time.Hour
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
	submissionsFmt string
	archivesBase   string
	userAgent      string

	mu            sync.Mutex
	cikBySymbol   map[string]string
	cikLoadedAt   time.Time
	lastRequestAt time.Time
}

func NewClient() *Client {
	return &Client{
		httpCli: &http.Client{
			Timeout: 8 * time.Second,
			Transport: &http.Transport{
				Proxy: http.ProxyFromEnvironment,
				TLSClientConfig: &tls.Config{
					MinVersion: tls.VersionTLS12,
				},
			},
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				if len(via) >= 3 {
					return errors.New("too many redirects")
				}
				if req.URL == nil || !strings.EqualFold(req.URL.Scheme, "https") {
					return errors.New("non-https redirect rejected")
				}
				_, err := security.ValidateSafeExternalURL(req.URL.String())
				return err
			},
		},
		tickersURL:     defaultTickersURL,
		submissionsFmt: defaultSubmissionsFmt,
		archivesBase:   defaultArchivesBase,
		userAgent:      defaultUserAgent,
		cikBySymbol:    map[string]string{},
	}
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
		if acc == "" {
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
		if doc != "" && !strings.Contains(doc, "..") && !strings.HasPrefix(doc, "/") && !strings.ContainsAny(doc, "\\ \t\r\n") {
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

func (c *Client) resolveCIK(ctx context.Context, sym string) (string, error) {
	c.mu.Lock()
	fresh := len(c.cikBySymbol) > 0 && time.Since(c.cikLoadedAt) < tickerMapTTL
	if fresh {
		cik := c.lookupSymbolLocked(sym)
		c.mu.Unlock()
		return cik, nil
	}
	c.mu.Unlock()

	body, err := c.getJSON(ctx, c.tickersURL)
	if err != nil {
		// Fall back to stale cache if available
		c.mu.Lock()
		cik := c.lookupSymbolLocked(sym)
		c.mu.Unlock()
		if cik != "" {
			return cik, nil
		}
		return "", err
	}

	var raw map[string]struct {
		CIK    any    `json:"cik_str"`
		Ticker string `json:"ticker"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return "", fmt.Errorf("decode SEC company_tickers.json: %w", err)
	}

	next := make(map[string]string, len(raw))
	for _, entry := range raw {
		t := strings.ToUpper(strings.TrimSpace(entry.Ticker))
		if t == "" {
			continue
		}
		cikStr := normalizeCIK(entry.CIK)
		if cikStr != "" {
			next[t] = cikStr
		}
	}

	c.mu.Lock()
	c.cikBySymbol = next
	c.cikLoadedAt = time.Now()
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
	// Polite SEC rate limit guard (>= 120ms spacing, well below 10 req/sec limit).
	c.mu.Lock()
	if since := time.Since(c.lastRequestAt); since < 120*time.Millisecond {
		wait := 120*time.Millisecond - since
		c.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(wait):
		}
		c.mu.Lock()
	}
	c.lastRequestAt = time.Now()
	c.mu.Unlock()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", c.userAgent)
	req.Header.Set("Accept", "application/json")
	resp, err := c.httpCli.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("SEC HTTP %d", resp.StatusCode)
	}
	return body, nil
}
