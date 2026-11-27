package trading

import (
	"fmt"
	"strings"
	"testing"

	"folio/internal/adapters/ibkr"
	"folio/internal/adapters/schwab"
	"folio/internal/domain"
)

func TestMapBrokerErrPreserves4xxStatus(t *testing.T) {
	err400 := mapBrokerErr("schwab", &schwab.APIError{Status: 400, Message: "Invalid orderId"})
	te, ok := err400.(*TradeError)
	if !ok {
		t.Fatalf("expected *TradeError, got %T", err400)
	}
	if te.Status != 400 {
		t.Fatalf("expected HTTP 400 for Schwab 4xx rejection, got %d", te.Status)
	}
	if te.Code != "schwab_api_error" {
		t.Fatalf("unexpected code %q", te.Code)
	}

	err429 := mapBrokerErr("schwab", &schwab.APIError{Status: 429, Message: "rate limited"}).(*TradeError)
	if err429.Status != 429 {
		t.Fatalf("expected HTTP 429, got %d", err429.Status)
	}

	err500 := mapBrokerErr("schwab", &schwab.APIError{Status: 500, Message: "upstream down"}).(*TradeError)
	if err500.Status != 502 {
		t.Fatalf("expected HTTP 502 for upstream 5xx, got %d", err500.Status)
	}

	ib400 := mapBrokerErr("ibkr", &ibkr.APIError{Status: 400, Message: "未在 IBKR MCP 合约库找到标的 FFAI"}).(*TradeError)
	if ib400.Status != 400 || ib400.Code != "ibkr_api_error" {
		t.Fatalf("expected HTTP 400 ibkr_api_error, got %d %q", ib400.Status, ib400.Code)
	}

	ibAuth := mapBrokerErr("ibkr", fmt.Errorf("%w: expired", ibkr.ErrMCPAuthRequired)).(*TradeError)
	if ibAuth.Status != 401 || ibAuth.Code != "ibkr_auth" {
		t.Fatalf("expected HTTP 401 ibkr_auth, got %d %q", ibAuth.Status, ibAuth.Code)
	}

	ib503 := mapBrokerErr("ibkr", &ibkr.APIError{Status: 502, Message: "upstream timeout"}).(*TradeError)
	if ib503.Status != 503 {
		t.Fatalf("expected HTTP 503 for IBKR upstream 5xx, got %d", ib503.Status)
	}
}

func TestBrokerRulesErrorUsesAccurateBrokerLabel(t *testing.T) {
	p := 0.05
	_, err := domain.ValidateOrderInputWithRules(domain.OrderInput{
		Symbol:    "FFAI",
		Side:      "BUY",
		OrderMode: "SHARES",
		Quantity:  0.5,
		OrderType: "LIMIT",
		Session:   "NORMAL",
		Duration:  "DAY",
		Price:     &p,
	}, rulesForAccount(domain.TradeAccount{
		Broker:       "ibkr",
		BrokerLabel:  "Interactive Brokers",
		Capabilities: domain.BrokerCapabilities{FractionalShares: false, DollarOrders: false},
	}))
	if err == nil {
		t.Fatal("expected fractional error for IBKR MCP")
	}
	if !strings.Contains(err.Error(), "IBKR 远程 MCP") || strings.Contains(err.Error(), "嘉信") {
		t.Fatalf("unexpected error label for IBKR MCP fractional rejection: %q", err.Error())
	}
}
