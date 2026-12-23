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
	"golang.org/x/sync/errgroup"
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

	// Schwab /transactions requires <= 60 days per window; fetch slices concurrently (limit 3)
	// while preserving deterministic slice order.
	type txWindow struct {
		start time.Time
		end   time.Time
	}
	var windows []txWindow
	winEnd := end
	for winEnd.After(start) {
		winStart := winEnd.AddDate(0, 0, -59)
		if winStart.Before(start) {
			winStart = start
		}
		windows = append(windows, txWindow{start: winStart, end: winEnd})
		winEnd = winStart
	}
	if len(windows) == 0 {
		return nil, nil
	}

	path := "/trader/v1/accounts/" + url.PathEscape(accountHash) + "/transactions"
	slices := make([][]domain.BrokerTransaction, len(windows))
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(3)
	for i, w := range windows {
		i, w := i, w
		g.Go(func() error {
			q := url.Values{
				"startDate": {w.start.UTC().Format("2006-01-02T15:04:05.000Z")},
				"endDate":   {w.end.UTC().Format("2006-01-02T15:04:05.000Z")},
			}
			b, _, err := c.doJSON(gctx, http.MethodGet, path, q, nil, true)
			if err != nil {
				return err
			}
			var rows []map[string]any
			if err := decodeJSONUseNumber(b, &rows); err != nil {
				return err
			}
			chunk := make([]domain.BrokerTransaction, 0, len(rows))
			for _, r := range rows {
				if tx, ok := normalizeSchwabTx(r, accountHash, label); ok {
					chunk = append(chunk, tx)
				}
			}
			slices[i] = chunk
			return nil
		})
	}
	err := g.Wait()
	for _, chunk := range slices {
		out = append(out, chunk...)
	}
	return out, err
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
	var qty, signedQty, price, fees float64
	var signedQtySum, absQtySum, notionalSum, pricedQtySum, lastPositivePrice float64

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
			// US equity / ETF spot only — exclude derivatives, FX, and fixed income
			switch at {
			case "OPTION", "OPTIONS", "FUTURE", "FUTURE_OPTION", "FOREX", "FIXED_INCOME":
				return domain.BrokerTransaction{}, false
			}
			if strField(inst, "putCall") != "" {
				return domain.BrokerTransaction{}, false
			}
			if at == "COLLECTIVE_INVESTMENT" && (strings.ToUpper(strField(inst, "type")) == "EXCHANGE_TRADED_FUND" || domain.IsETFDescription(strField(inst, "description"))) {
				at = "ETF"
			}
			s := strings.ToUpper(strField(inst, "symbol"))
			if s != "" {
				if sym == "" {
					sym = s
					assetType = at
				} else if s != sym {
					continue
				} else if (assetType == "" || assetType == "EQUITY") && at != "" {
					assetType = at
				}
			}
			qVal := domain.Float64(domain.D(it["amount"]), 4)
			pVal := domain.Float64(domain.D(it["price"]), 4)
			pe := strings.ToUpper(strField(it, "positionEffect"))
			if qVal != 0 {
				signedQtySum += qVal
				absQ := math.Abs(qVal)
				absQtySum += absQ
				if pVal > 0 {
					notionalSum += absQ * pVal
					pricedQtySum += absQ
					lastPositivePrice = pVal
				}
			} else if side == "" {
				if pe == "OPENING" {
					side = "BUY"
				} else if pe == "CLOSING" {
					side = "SELL"
				}
			}
		}
	}
	if signedQtySum != 0 {
		signedQty = math.Round(signedQtySum*10000) / 10000
		qty = math.Abs(signedQty)
		if signedQty > 0 {
			side = "BUY"
		} else {
			side = "SELL"
		}
	} else if absQtySum > 0 {
		qty = math.Round(absQtySum*10000) / 10000
	}
	if pricedQtySum > 0 {
		price = math.Round((notionalSum/pricedQtySum)*10000) / 10000
	} else if lastPositivePrice > 0 {
		price = lastPositivePrice
	}

	if assetType == "" {
		assetType = "EQUITY"
	}
	if sym == "" {
		if topSym := strings.ToUpper(strField(raw, "symbol")); topSym != "" && topSym != "CURRENCY_USD" {
			if validSym, err := domain.ValidateSymbol(topSym); err == nil {
				sym = validSym
			}
		}
	}

	normType := rawType
	subTag := rawType + "/" + subType
	lowDesc := strings.ToLower(desc)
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
		switch {
		case strings.Contains(lowDesc, "adr fee") || strings.Contains(lowDesc, "adr pass") || strings.Contains(lowDesc, "custody fee"):
			normType = "TAX"
			subTag = "ADR_FEE|" + rawType + "/" + subType
		case strings.Contains(lowDesc, "withhold") || strings.Contains(lowDesc, "foreign tax") || strings.Contains(lowDesc, "nra") || strings.Contains(lowDesc, "tax withheld"):
			normType = "TAX"
			subTag = "WITHHOLDING|" + rawType + "/" + subType
		case strings.Contains(lowDesc, "reinvest") && qty > 0:
			normType = "DIVIDEND"
			side = "REINVEST"
		case strings.Contains(lowDesc, "reinvest") && qty == 0 && netAmt < 0:
			normType = "JOURNAL"
			subTag = "DRIP_CASH_DEBIT|" + rawType + "/" + subType
		case strings.Contains(lowDesc, "margin interest") || strings.Contains(lowDesc, "debit interest") || (sym == "" && netAmt < 0 && !strings.Contains(lowDesc, "tax") && !strings.Contains(lowDesc, "adr")):
			normType = "INTEREST"
		default:
			normType = "DIVIDEND"
		}
	case "TAX", "FOREIGN_TAX", "WITHHOLDING":
		normType = "TAX"
		if strings.Contains(lowDesc, "adr fee") ||
			strings.Contains(lowDesc, "adr pass") ||
			strings.Contains(lowDesc, "pass-through") ||
			strings.Contains(lowDesc, "custody") ||
			strings.Contains(lowDesc, "depositary fee") {
			subTag = "ADR_FEE|" + rawType + "/" + subType
		} else {
			subTag = "WITHHOLDING|" + rawType + "/" + subType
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
		switch {
		case strings.Contains(lowDesc, "adr fee") || strings.Contains(lowDesc, "adr pass") || strings.Contains(lowDesc, "custody fee"):
			normType = "TAX"
			subTag = "ADR_FEE|" + rawType + "/" + subType
		case strings.Contains(lowDesc, "withhold") || strings.Contains(lowDesc, "foreign tax") || strings.Contains(lowDesc, "nra"):
			normType = "TAX"
			subTag = "WITHHOLDING|" + rawType + "/" + subType
		case strings.Contains(lowDesc, "interest"):
			normType = "INTEREST"
		default:
			normType = "JOURNAL"
		}
	case "RECEIVE_AND_DELIVER":
		if strings.Contains(lowDesc, "split") || strings.Contains(subType, "SPLIT") {
			normType = "SPLIT"
			subTag = "SPLIT_DELTA|" + rawType + "/" + subType
			if signedQty != 0 {
				qty = signedQty
			}
			side = ""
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
		SubType:        subTag,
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
