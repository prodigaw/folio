package schwab

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strings"
	"time"

	"folio/internal/domain"
)

// FetchTransactions pulls transactions across <=60-day Schwab API slices and normalizes them.
func (c *Client) FetchTransactions(ctx context.Context, accountHash string, start, end time.Time) ([]domain.BrokerTransaction, error) {
	if end.IsZero() {
		end = time.Now().UTC()
	}
	if start.IsZero() {
		start = end.AddDate(0, 0, -60)
	}
	label := MaskAccount(accountHash)
	var out []domain.BrokerTransaction

	// Schwab /transactions requires <= 60 days per window
	winEnd := end
	for winEnd.After(start) {
		winStart := winEnd.AddDate(0, 0, -59)
		if winStart.Before(start) {
			winStart = start
		}
		q := url.Values{
			"startDate": {winStart.UTC().Format("2006-01-02T15:04:05.000Z")},
			"endDate":   {winEnd.UTC().Format("2006-01-02T15:04:05.000Z")},
		}
		path := "/trader/v1/accounts/" + url.PathEscape(accountHash) + "/transactions"
		b, _, err := c.doJSON(ctx, http.MethodGet, path, q, nil, true)
		if err != nil {
			return out, err
		}
		var rows []map[string]any
		if err := decodeJSONUseNumber(b, &rows); err != nil {
			return out, err
		}
		for _, r := range rows {
			if tx, ok := normalizeSchwabTx(r, accountHash, label); ok {
				out = append(out, tx)
			}
		}
		winEnd = winStart.Add(-time.Second)
	}
	return out, nil
}

func normalizeSchwabTx(raw map[string]any, acctHash, acctLabel string) (domain.BrokerTransaction, bool) {
	actID := strField(raw, "activityId")
	if actID == "" {
		return domain.BrokerTransaction{}, false
	}
	rawType := strings.ToUpper(strField(raw, "type"))
	subType := strings.ToUpper(strField(raw, "subAccount"))
	txTime := strField(raw, "time")
	if txTime == "" {
		txTime = strField(raw, "tradeDate")
	}
	tradeDate := strField(raw, "tradeDate")
	if len(tradeDate) >= 10 {
		tradeDate = tradeDate[:10]
	} else if len(txTime) >= 10 {
		tradeDate = txTime[:10]
	}
	settleDate := strField(raw, "settlementDate")
	if len(settleDate) >= 10 {
		settleDate = settleDate[:10]
	}

	netAmt := domain.Float64(domain.D(raw["netAmount"]), 2)
	desc := strField(raw, "description")
	orderID := strField(raw, "orderId")

	var sym, assetType, side string
	var qty, price, fees float64

	if items, ok := raw["transferItems"].([]any); ok {
		for _, itRaw := range items {
			it, ok := itRaw.(map[string]any)
			if !ok {
				continue
			}
			feeType := strings.ToUpper(strField(it, "feeType"))
			if feeType != "" {
				cost := math.Abs(domain.Float64(domain.D(it["cost"]), 2))
				if cost == 0 {
					cost = math.Abs(domain.Float64(domain.D(it["amount"]), 2))
				}
				fees += cost
				continue
			}
			inst, _ := it["instrument"].(map[string]any)
			if inst == nil {
				continue
			}
			at := strings.ToUpper(strField(inst, "assetType"))
			if at == "CURRENCY" || at == "CASH_EQUIVALENT" {
				continue
			}
			// US equity / ETF spot only
			if at == "OPTION" {
				return domain.BrokerTransaction{}, false
			}
			if at == "COLLECTIVE_INVESTMENT" && strings.ToUpper(strField(inst, "type")) == "EXCHANGE_TRADED_FUND" {
				at = "ETF"
			}
			s := strings.ToUpper(strField(inst, "symbol"))
			if s != "" {
				sym = s
				assetType = at
			}
			qVal := domain.Float64(domain.D(it["amount"]), 4)
			pVal := domain.Float64(domain.D(it["price"]), 4)
			pe := strings.ToUpper(strField(it, "positionEffect"))
			if qVal != 0 {
				qty = math.Abs(qVal)
				if pVal > 0 {
					price = pVal
				}
				if pe == "OPENING" || qVal > 0 {
					side = "BUY"
				} else if pe == "CLOSING" || qVal < 0 {
					side = "SELL"
				}
			}
		}
	}

	if assetType == "" {
		assetType = "EQUITY"
	}

	normType := rawType
	switch rawType {
	case "TRADE":
		normType = "TRADE"
		if side == "" {
			if netAmt < 0 {
				side = "BUY"
			} else if netAmt > 0 {
				side = "SELL"
			}
		}
	case "DIVIDEND_OR_INTEREST":
		lowDesc := strings.ToLower(desc)
		if strings.Contains(lowDesc, "margin interest") || strings.Contains(lowDesc, "debit interest") || (sym == "" && netAmt < 0) {
			normType = "INTEREST"
		} else if strings.Contains(lowDesc, "reinvest") && qty > 0 {
			normType = "DIVIDEND"
			side = "REINVEST"
		} else {
			normType = "DIVIDEND"
		}
	case "ELECTRONIC_FUND", "ACH_RECEIPT", "WIRE_IN":
		if netAmt >= 0 {
			normType = "DEPOSIT"
		} else {
			normType = "WITHDRAWAL"
		}
	case "ACH_DISBURSEMENT", "WIRE_OUT":
		normType = "WITHDRAWAL"
	case "JOURNAL":
		if strings.Contains(strings.ToLower(desc), "interest") {
			normType = "INTEREST"
		} else {
			normType = "JOURNAL"
		}
	case "RECEIVE_AND_DELIVER":
		if strings.Contains(strings.ToLower(desc), "split") {
			normType = "SPLIT"
		} else {
			normType = "JOURNAL"
		}
	default:
		normType = rawType
	}

	rawBytes, _ := json.Marshal(raw)

	return domain.BrokerTransaction{
		TxID:           fmt.Sprintf("schwab:%s", actID),
		Broker:         "schwab",
		AccountID:      acctHash,
		AccountLabel:   acctLabel,
		TxType:         normType,
		SubType:        rawType + "/" + subType,
		Symbol:         sym,
		AssetType:      assetType,
		Side:           side,
		Quantity:       qty,
		Price:          price,
		NetAmount:      netAmt,
		Fees:           math.Round(fees*100) / 100,
		Currency:       "USD",
		OrderID:        orderID,
		TradeDate:      tradeDate,
		SettlementDate: settleDate,
		TxTime:         txTime,
		Description:    desc,
		RawJSON:        string(rawBytes),
	}, true
}
