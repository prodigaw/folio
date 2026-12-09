package ibkr

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/config"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

const sampleFlexXML = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="FolioActivity" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U1234567" fromDate="20260101" toDate="20261130">
      <Trades>
        <Trade accountId="U1234567" assetCategory="STK" symbol="NVDA" description="NVIDIA CORP" currency="USD" buySell="BUY" quantity="2.5" tradePrice="130.00" proceeds="-325.00" netCash="-326.00" ibCommission="-1.00" taxes="0" tradeDate="20260310" settleDateTarget="20260311" dateTime="20260310;101500" ibExecID="EX001" ibOrderID="ORD001" levelOfDetail="EXECUTION" />
        <Trade accountId="U1234567" assetCategory="OPT" symbol="NVDA 260619C00150000" description="NVDA CALL OPTION" currency="USD" buySell="BUY" quantity="1" tradePrice="5.00" proceeds="-500.00" netCash="-500.65" ibCommission="-0.65" tradeDate="20260311" dateTime="20260311;110000" ibExecID="EXOPT1" levelOfDetail="EXECUTION" />
        <Trade accountId="U1234567" assetCategory="STK" symbol="VOO" description="VANGUARD S&amp;P 500 ETF" currency="USD" buySell="SELL" quantity="-1.25" tradePrice="520.00" proceeds="650.00" netCash="649.50" ibCommission="-0.50" tradeDate="20260401" dateTime="20260401;153000" ibExecID="EX002" levelOfDetail="EXECUTION" />
      </Trades>
      <CashTransactions>
        <CashTransaction accountId="U1234567" assetCategory="STK" symbol="VOO" description="VOO CASH DIVIDEND" currency="USD" type="Dividends" amount="18.40" reportDate="20260328" dateTime="20260328;080000" transactionID="DIV001" />
        <CashTransaction accountId="U1234567" assetCategory="STK" symbol="VOO" description="VOO US TAX" currency="USD" type="Withholding Tax" amount="-1.84" reportDate="20260328" dateTime="20260328;080000" transactionID="WHT001" />
        <CashTransaction accountId="U1234567" currency="USD" type="Deposits/Withdrawals" description="WIRE DEPOSIT" amount="5000.00" reportDate="20260301" transactionID="DEP001" />
        <CashTransaction accountId="U1234567" currency="USD" type="Broker Interest Paid" description="USD DEBIT INT" amount="-12.35" reportDate="20260405" transactionID="INT001" />
      </CashTransactions>
      <CorporateActions>
        <CorporateAction accountId="U1234567" assetCategory="STK" symbol="NVDA" description="NVDA 10 FOR 1 SPLIT" currency="USD" type="FS" quantity="22.5" reportDate="20260610" actionID="SPL001" />
      </CorporateActions>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`

func TestParseFlexStatementXML(t *testing.T) {
	txs, err := ParseFlexStatementXML([]byte(sampleFlexXML), "U1234567", []string{"USD"})
	if err != nil {
		t.Fatalf("ParseFlexStatementXML failed: %v", err)
	}
	// Expect: 2 STK/ETF trades (option skipped!), 4 cash transactions, 1 split = 7
	if len(txs) != 7 {
		t.Fatalf("expected 7 normalized transactions (skipping option trade), got %d: %+v", len(txs), txs)
	}

	byID := map[string]int{}
	for idx, tx := range txs {
		byID[tx.TxID] = idx
		if tx.AssetType == "OPTION" || strings.Contains(tx.Symbol, "260619C") {
			t.Fatalf("option trade leaked through filter: %+v", tx)
		}
	}

	nvdaBuy := txs[byID["ibkr-flex:trade:EX001"]]
	if nvdaBuy.Side != "BUY" || nvdaBuy.Quantity != 2.5 || nvdaBuy.Price != 130.0 || nvdaBuy.Fees != 1.0 || nvdaBuy.NetAmount != -326.0 {
		t.Fatalf("unexpected fractional NVDA buy: %+v", nvdaBuy)
	}
	vooSell := txs[byID["ibkr-flex:trade:EX002"]]
	if vooSell.Side != "SELL" || vooSell.AssetType != "ETF" || vooSell.Quantity != 1.25 || vooSell.NetAmount != 649.50 {
		t.Fatalf("unexpected fractional VOO sell: %+v", vooSell)
	}
	vooDiv := txs[byID["ibkr-flex:cash:DIV001"]]
	if vooDiv.TxType != "DIVIDEND" || vooDiv.SubType != "CASH_DIVIDEND" || vooDiv.NetAmount != 18.40 {
		t.Fatalf("unexpected dividend: %+v", vooDiv)
	}
	vooWht := txs[byID["ibkr-flex:cash:WHT001"]]
	if vooWht.TxType != "DIVIDEND" || vooWht.SubType != "WITHHOLDING_TAX" || vooWht.NetAmount != -1.84 {
		t.Fatalf("unexpected withholding tax: %+v", vooWht)
	}
	splitTx := txs[byID["ibkr-flex:corp:SPL001"]]
	if splitTx.TxType != "SPLIT" || splitTx.Quantity != 22.5 {
		t.Fatalf("unexpected split: %+v", splitTx)
	}
}

func TestFetchFlexTransactionsWithTransientRetry(t *testing.T) {
	var getCalls atomic.Int32
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/SendRequest":
			w.Header().Set("Content-Type", "application/xml")
			_, _ = w.Write([]byte(`<FlexStatementResponse timestamp="2026"><Status>Success</Status><ReferenceCode>REF-999</ReferenceCode><Url>` + srv.URL + `/GetStatement</Url></FlexStatementResponse>`))
		case "/GetStatement":
			n := getCalls.Add(1)
			w.Header().Set("Content-Type", "application/xml")
			if n == 1 {
				_, _ = w.Write([]byte(`<FlexStatementResponse><Status>Warn</Status><ErrorCode>1019</ErrorCode><ErrorMessage>Statement generation in progress</ErrorMessage></FlexStatementResponse>`))
				return
			}
			_, _ = w.Write([]byte(sampleFlexXML))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := config.Default()
	cfg.IBKR.Enabled = true
	cfg.IBKR.FlexToken = "tok-test"
	cfg.IBKR.FlexQueryID = "123456"
	cli := NewClient(config.NewManager(cfg, false))

	if !cli.FlexConfigured() {
		t.Fatal("expected FlexConfigured() to be true")
	}
	txs, err := cli.fetchFlexTransactionsFromBase(context.Background(), srv.URL, "tok-test", "123456", "U1234567", time.Millisecond)
	if err != nil {
		t.Fatalf("fetchFlexTransactionsFromBase failed: %v", err)
	}
	if getCalls.Load() != 2 {
		t.Fatalf("expected 2 GetStatement attempts (1 retry on code 1019), got %d", getCalls.Load())
	}
	if len(txs) != 7 {
		t.Fatalf("expected 7 transactions, got %d", len(txs))
	}
}

func TestSaveLoadAndClearEncryptedFlexCredentials(t *testing.T) {
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	cfg := config.Default()
	cfg.IBKR.Enabled = true
	cli := NewClient(config.NewManager(cfg, false))
	cli.AttachTokenStore(store, security.NewEphemeralKeyRing())

	ctx := context.Background()
	if cli.FlexConfigured() {
		t.Fatal("expected FlexConfigured=false initially")
	}
	if err := cli.SaveFlexCredentials(ctx, "secret-flex-token-9876", "998877"); err != nil {
		t.Fatalf("SaveFlexCredentials failed: %v", err)
	}
	if !cli.FlexConfigured() {
		t.Fatal("expected FlexConfigured=true after save")
	}
	st := cli.FlexStatus(ctx)
	if st["source"] != "web" || st["query_id"] != "998877" || st["token_masked"] != "••••9876" {
		t.Fatalf("unexpected FlexStatus: %+v", st)
	}
	// Updating queryID with blank token should preserve existing token
	if err := cli.SaveFlexCredentials(ctx, "", "112233"); err != nil {
		t.Fatalf("SaveFlexCredentials update queryID failed: %v", err)
	}
	st2 := cli.FlexStatus(ctx)
	if st2["query_id"] != "112233" || st2["token_masked"] != "••••9876" {
		t.Fatalf("expected preserved token on queryID update, got %+v", st2)
	}
	if err := cli.ClearFlexCredentials(ctx); err != nil {
		t.Fatalf("ClearFlexCredentials failed: %v", err)
	}
	if cli.FlexConfigured() {
		t.Fatal("expected FlexConfigured=false after clear")
	}
}

func TestFlexSecuritySSRFAndTokenRedaction(t *testing.T) {
	// 1. validateFlexStatementURL accepts official IBKR HTTPS subdomains and rejects cross-host / downgrade / userinfo.
	if got, err := validateFlexStatementURL(defaultFlexBaseURL, "https://gdcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService.GetStatement"); err != nil || !strings.HasPrefix(got, "https://gdcdyn.interactivebrokers.com/") {
		t.Fatalf("expected official IBKR HTTPS URL to pass, got %q err=%v", got, err)
	}
	badURLs := []string{
		"http://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement",
		"https://evil.example.com/GetStatement",
		"http://169.254.169.254/latest/meta-data/",
		"https://user:pass@ndcdyn.interactivebrokers.com/GetStatement",
		"https://ndcdyn.interactivebrokers.com/GetStatement?extra=1",
	}
	for _, u := range badURLs {
		if _, err := validateFlexStatementURL(defaultFlexBaseURL, u); err == nil {
			t.Fatalf("expected untrusted Flex statement URL %q to be rejected", u)
		}
	}

	// 2. End-to-end: malicious XML <Url> pointing to attacker host must be blocked without sending token.
	attackerHit := false
	attacker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attackerHit = true
		w.WriteHeader(http.StatusOK)
	}))
	defer attacker.Close()

	maliciousSend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/xml")
		_, _ = w.Write([]byte(`<FlexStatementResponse><Status>Success</Status><ReferenceCode>REF-1</ReferenceCode><Url>` + attacker.URL + `/GetStatement</Url></FlexStatementResponse>`))
	}))
	defer maliciousSend.Close()

	cfg := config.Default()
	cfg.IBKR.Enabled = true
	cli := NewClient(config.NewManager(cfg, false))
	secretTok := "SUPER_SECRET_FLEX_TOKEN_XYZ"
	_, err := cli.fetchFlexTransactionsFromBase(context.Background(), maliciousSend.URL, secretTok, "123456", "", time.Millisecond)
	if err == nil {
		t.Fatal("expected cross-host Flex <Url> to fail")
	}
	if attackerHit {
		t.Fatal("SSRF/exfiltration triggered: attacker server received Flex request!")
	}
	if strings.Contains(err.Error(), secretTok) {
		t.Fatalf("error leaked Flex token: %v", err)
	}

	// 3. Network error during SendRequest must never leak the Flex token in error text.
	_, netErr := cli.fetchFlexTransactionsFromBase(context.Background(), "http://127.0.0.1:1", secretTok, "123456", "", time.Millisecond)
	if netErr == nil {
		t.Fatal("expected network error against closed port")
	}
	if strings.Contains(netErr.Error(), secretTok) {
		t.Fatalf("network error leaked raw Flex token: %v", netErr)
	}
}

func TestFlexStrictTLSAndMCPSingleAccountMapping(t *testing.T) {
	// 1. Gateway VerifySSL=false MUST NOT leak InsecureSkipVerify=true to secureHTTPClient() (used by Flex/MCP).
	cfg := config.Default()
	cfg.IBKR.Enabled = true
	cfg.IBKR.Mode = "gateway"
	cfg.IBKR.BaseURL = "https://127.0.0.1:5000/v1/api"
	cfg.IBKR.VerifySSL = false
	cli := NewClient(config.NewManager(cfg, false))

	secTransport, ok := cli.secureHTTPClient().Transport.(*http.Transport)
	if !ok || secTransport.TLSClientConfig == nil {
		t.Fatalf("expected *http.Transport with TLSClientConfig on secureHTTPClient")
	}
	if secTransport.TLSClientConfig.InsecureSkipVerify {
		t.Fatalf("secureHTTPClient MUST enforce InsecureSkipVerify=false even when Gateway VerifySSL=false")
	}

	// 2. Parse Flex XML and verify MCP single-account remapping maps physical U1234567 -> ibkr:mcp:primary cleanly,
	// and corporate action splits carry the SPLIT_DELTA marker.
	txs, err := ParseFlexStatementXML([]byte(sampleFlexXML), "", []string{"USD"})
	if err != nil {
		t.Fatalf("ParseFlexStatementXML failed: %v", err)
	}
	if len(txs) == 0 {
		t.Fatalf("expected non-empty Flex transactions")
	}
	remapped := remapFlexTransactionsForMCP(txs, nil)
	if len(remapped) != len(txs) {
		t.Fatalf("expected single-account MCP remap to preserve all %d txs, got %d", len(txs), len(remapped))
	}
	for _, tx := range remapped {
		if tx.AccountID != MCPPrimaryAccountID {
			t.Fatalf("expected remapped AccountID %q, got %q", MCPPrimaryAccountID, tx.AccountID)
		}
		if tx.TxType == "SPLIT" && !strings.Contains(strings.ToUpper(tx.SubType), "SPLIT_DELTA") {
			t.Fatalf("expected Flex corporate action split SubType to carry SPLIT_DELTA tag, got %q", tx.SubType)
		}
	}
}
