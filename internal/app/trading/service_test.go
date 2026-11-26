package trading

import (
	"testing"

	"folio/internal/adapters/schwab"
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
}
