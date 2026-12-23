package domain

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/shopspring/decimal"
)

type internalLot struct {
	lotID        string
	broker       string
	accountID    string
	accountLabel string
	symbol       string
	openDate     string
	openTime     time.Time
	openTimeISO  string
	qty          decimal.Decimal
	unitCost     decimal.Decimal
}

// NormalizeCostBasisMethod normalizes cost basis selection ("hifo" | "fifo" | "avg"), defaulting to "hifo".
func NormalizeCostBasisMethod(m string) string {
	switch strings.ToLower(strings.TrimSpace(m)) {
	case "fifo":
		return "fifo"
	case "avg":
		return "avg"
	default:
		return "hifo"
	}
}

// ComputeTaxLots executes deterministic per-(account_id, symbol) tax-lot matching using
// shopspring/decimal across chronological broker transactions.
// Default method is HIFO (Highest-In, First-Out — matching Charles Schwab "High Cost" setting),
// with tie-breaking by oldest open date first.
func txOrderPriority(tx BrokerTransaction) int {
	t := strings.ToUpper(strings.TrimSpace(tx.TxType))
	switch t {
	case "SPLIT":
		return 0
	case "TRADE":
		side := strings.ToUpper(strings.TrimSpace(tx.Side))
		if side == "" {
			if tx.NetAmount < 0 {
				side = "BUY"
			} else if tx.NetAmount > 0 {
				side = "SELL"
			}
		}
		if side == "SELL" {
			return 2
		}
		return 1
	case "DIVIDEND":
		if strings.ToUpper(strings.TrimSpace(tx.Side)) == "REINVEST" {
			return 1
		}
		return 3
	default:
		return 4
	}
}

// IsDividendWithholdingTx reports whether a broker transaction represents dividend tax withholding
// rather than received cash dividends. Shared between ComputeTaxLots and windowed ledger reports.
func IsDividendWithholdingTx(tx BrokerTransaction) bool {
	subUpper := strings.ToUpper(strings.TrimSpace(tx.SubType))
	if strings.Contains(subUpper, "WITHHOLD") || subUpper == "TAX" {
		return true
	}
	return tx.NetAmount < 0 && strings.Contains(strings.ToLower(tx.Description), "withhold")
}

func ComputeTaxLots(txs []BrokerTransaction, method string) TaxLotsReport {
	normMethod := NormalizeCostBasisMethod(method)
	type indexedTx struct {
		tx       BrokerTransaction
		txTime   time.Time
		priority int
	}
	ordered := make([]indexedTx, len(txs))
	for i, tx := range txs {
		ordered[i] = indexedTx{
			tx:       tx,
			txTime:   parseTxTime(tx.TxTime, tx.TradeDate),
			priority: txOrderPriority(tx),
		}
	}
	sort.SliceStable(ordered, func(i, j int) bool {
		ti, tj := ordered[i].txTime, ordered[j].txTime
		if !ti.Equal(tj) {
			if ti.IsZero() != tj.IsZero() {
				return tj.IsZero()
			}
			return ti.Before(tj)
		}
		if ordered[i].priority != ordered[j].priority {
			return ordered[i].priority < ordered[j].priority
		}
		return ordered[i].tx.TxID < ordered[j].tx.TxID
	})

	type poolKey struct {
		accountID string
		symbol    string
	}
	pools := map[poolKey][]*internalLot{}

	type indexedRealized struct {
		trade  RealizedTrade
		txTime time.Time
	}
	realizedIdx := make([]indexedRealized, 0)
	totalRealized := Zero
	shortTermPL := Zero
	longTermPL := Zero
	totalFees := Zero
	netDeposits := Zero
	dividendsCash := Zero
	marginInterest := Zero

	now := time.Now().UTC()
	lotSeq := 0

	for _, item := range ordered {
		tx := item.tx
		txType := strings.ToUpper(strings.TrimSpace(tx.TxType))
		sym := strings.ToUpper(strings.TrimSpace(tx.Symbol))
		txTime := item.txTime
		tradeDate := tx.TradeDate
		if tradeDate == "" && !txTime.IsZero() {
			tradeDate = txTime.Format("2006-01-02")
		}

		fees := decimal.NewFromFloat(math.Abs(tx.Fees))
		totalFees = totalFees.Add(fees)

		switch txType {
		case "DIVIDEND":
			isReinvest := strings.EqualFold(strings.TrimSpace(tx.Side), "REINVEST")
			isWithholding := IsDividendWithholdingTx(tx)
			if !isReinvest && !isWithholding {
				dividendsCash = dividendsCash.Add(decimal.NewFromFloat(tx.NetAmount))
			}
			if !isReinvest || sym == "" || tx.Quantity <= 0 {
				continue
			}
		case "DEPOSIT":
			netDeposits = netDeposits.Add(decimal.NewFromFloat(math.Abs(tx.NetAmount)))
			continue
		case "WITHDRAWAL":
			netDeposits = netDeposits.Sub(decimal.NewFromFloat(math.Abs(tx.NetAmount)))
			continue
		case "INTEREST":
			marginInterest = marginInterest.Add(decimal.NewFromFloat(tx.NetAmount))
			continue
		case "SPLIT":
			if sym == "" {
				continue
			}
			k := poolKey{accountID: tx.AccountID, symbol: sym}
			lots := pools[k]
			if len(lots) == 0 {
				continue
			}
			minRatio := decimal.NewFromFloat(0.001)
			maxRatio := decimal.NewFromInt(1000)
			sub := strings.ToUpper(strings.TrimSpace(tx.SubType))
			if strings.Contains(sub, "SPLIT_DELTA") || sub == "FS" || sub == "RS" {
				curQty := Zero
				for _, l := range lots {
					if l.qty.GreaterThan(Zero) {
						curQty = curQty.Add(l.qty)
					}
				}
				delta := decimal.NewFromFloat(tx.Quantity)
				newQty := curQty.Add(delta)
				if curQty.GreaterThan(Zero) && newQty.GreaterThan(Zero) {
					ratio := newQty.Div(curQty)
					if ratio.GreaterThanOrEqual(minRatio) && ratio.LessThanOrEqual(maxRatio) && !ratio.Equal(decimal.NewFromInt(1)) {
						for _, l := range lots {
							l.qty = Q4(l.qty.Mul(ratio))
							l.unitCost = Q6(l.unitCost.Div(ratio))
						}
					}
				}
				continue
			}
			if tx.Quantity <= 0 {
				continue
			}
			// Quantity represents split multiplier (e.g. 10-for-1 = 10, 1-for-10 = 0.1).
			ratio := decimal.NewFromFloat(tx.Quantity)
			if ratio.GreaterThanOrEqual(minRatio) && ratio.LessThanOrEqual(maxRatio) && !ratio.Equal(decimal.NewFromInt(1)) {
				for _, l := range lots {
					l.qty = Q4(l.qty.Mul(ratio))
					l.unitCost = Q6(l.unitCost.Div(ratio))
				}
			}
			continue
		}

		if txType != "TRADE" && !(txType == "DIVIDEND" && strings.ToUpper(tx.Side) == "REINVEST") {
			continue
		}
		if sym == "" || tx.Quantity <= 0 {
			continue
		}

		side := strings.ToUpper(strings.TrimSpace(tx.Side))
		if side == "" {
			if tx.NetAmount < 0 {
				side = "BUY"
			} else if tx.NetAmount > 0 {
				side = "SELL"
			}
		}

		k := poolKey{accountID: tx.AccountID, symbol: sym}
		qty := Q4(decimal.NewFromFloat(math.Abs(tx.Quantity)))
		px := decimal.NewFromFloat(math.Abs(tx.Price))
		if px.IsZero() && qty.GreaterThan(Zero) && tx.NetAmount != 0 {
			gross := decimal.NewFromFloat(math.Abs(tx.NetAmount))
			if side == "BUY" || side == "REINVEST" {
				gross = gross.Sub(fees)
			} else {
				gross = gross.Add(fees)
			}
			if gross.GreaterThan(Zero) {
				px = gross.Div(qty)
			}
		}

		if side == "BUY" || side == "REINVEST" {
			lotSeq++
			unitCost := px
			if qty.GreaterThan(Zero) && fees.GreaterThan(Zero) {
				unitCost = px.Add(fees.Div(qty))
			}
			acctLbl := tx.AccountLabel
			if acctLbl == "" {
				acctLbl = tx.AccountID
			}
			pools[k] = append(pools[k], &internalLot{
				lotID:        fmt.Sprintf("LOT-%d-%s", lotSeq, tx.TxID),
				broker:       tx.Broker,
				accountID:    tx.AccountID,
				accountLabel: acctLbl,
				symbol:       sym,
				openDate:     tradeDate,
				openTime:     txTime,
				openTimeISO:  tx.TxTime,
				qty:          qty,
				unitCost:     Q6(unitCost),
			})
			continue
		}

		if side == "SELL" {
			lots := pools[k]
			remaining := qty
			proceeds := qty.Mul(px).Sub(fees)
			matchedCost := Zero
			matchedList := make([]MatchedLotDetail, 0)
			hasShort, hasLong := false, false
			tradeShortPL, tradeLongPL := Zero, Zero

			if normMethod == "avg" && len(lots) > 0 {
				sort.SliceStable(lots, func(i, j int) bool {
					if lots[i].openDate != lots[j].openDate {
						return lots[i].openDate < lots[j].openDate
					}
					return lots[i].lotID < lots[j].lotID
				})
				poolQty := Zero
				poolCost := Zero
				for _, l := range lots {
					poolQty = poolQty.Add(l.qty)
					poolCost = poolCost.Add(l.qty.Mul(l.unitCost))
				}
				avgUnit := Zero
				if poolQty.GreaterThan(Zero) {
					avgUnit = Q6(poolCost.Div(poolQty))
				}
				for _, l := range lots {
					if l.qty.GreaterThan(Zero) {
						l.unitCost = avgUnit
					}
				}
				// Consume FIFO shares physically while pricing at weighted avg cost,
				// allocating net realized P&L accurately per consumed lot's holding term.
				for _, l := range lots {
					if remaining.LessThanOrEqual(Zero) {
						break
					}
					if l.qty.LessThanOrEqual(Zero) {
						continue
					}
					take := remaining
					if l.qty.LessThan(take) {
						take = l.qty
					}
					l.qty = l.qty.Sub(take)
					remaining = remaining.Sub(take)
					costSlice := take.Mul(avgUnit)
					matchedCost = matchedCost.Add(costSlice)
					holdDays := calcHoldingDays(l.openTime, txTime)
					term := termLabelFor(l.openTime, txTime)
					sliceProceeds := Zero
					if qty.GreaterThan(Zero) {
						sliceProceeds = proceeds.Mul(take.Div(qty))
					}
					slicePL := sliceProceeds.Sub(costSlice)
					if term == "LONG" {
						hasLong = true
						tradeLongPL = tradeLongPL.Add(slicePL)
					} else {
						hasShort = true
						tradeShortPL = tradeShortPL.Add(slicePL)
					}
					matchedList = append(matchedList, MatchedLotDetail{
						LotID:       l.lotID,
						OpenDate:    l.openDate,
						Quantity:    Float64(take, 4),
						UnitCost:    Float64(avgUnit, 4),
						RealizedPL:  Float64(slicePL, 2),
						HoldingDays: holdDays,
						Term:        term,
					})
				}
			} else {
				// Sort candidate lots according to HIFO or FIFO
				if normMethod == "hifo" {
					sort.SliceStable(lots, func(i, j int) bool {
						if !lots[i].unitCost.Equal(lots[j].unitCost) {
							return lots[i].unitCost.GreaterThan(lots[j].unitCost)
						}
						if lots[i].openDate != lots[j].openDate {
							return lots[i].openDate < lots[j].openDate
						}
						return lots[i].lotID < lots[j].lotID
					})
				} else {
					sort.SliceStable(lots, func(i, j int) bool {
						if lots[i].openDate != lots[j].openDate {
							return lots[i].openDate < lots[j].openDate
						}
						return lots[i].lotID < lots[j].lotID
					})
				}

				for _, l := range lots {
					if remaining.LessThanOrEqual(Zero) {
						break
					}
					if l.qty.LessThanOrEqual(Zero) {
						continue
					}
					take := remaining
					if l.qty.LessThan(take) {
						take = l.qty
					}
					l.qty = l.qty.Sub(take)
					remaining = remaining.Sub(take)
					costSlice := take.Mul(l.unitCost)
					matchedCost = matchedCost.Add(costSlice)
					holdDays := calcHoldingDays(l.openTime, txTime)
					term := termLabelFor(l.openTime, txTime)
					if term == "LONG" {
						hasLong = true
					} else {
						hasShort = true
					}
					sliceProceeds := Zero
					if qty.GreaterThan(Zero) {
						sliceProceeds = proceeds.Mul(take.Div(qty))
					}
					slicePL := sliceProceeds.Sub(costSlice)
					if term == "LONG" {
						tradeLongPL = tradeLongPL.Add(slicePL)
					} else {
						tradeShortPL = tradeShortPL.Add(slicePL)
					}
					matchedList = append(matchedList, MatchedLotDetail{
						LotID:       l.lotID,
						OpenDate:    l.openDate,
						Quantity:    Float64(take, 4),
						UnitCost:    Float64(l.unitCost, 4),
						RealizedPL:  Float64(slicePL, 2),
						HoldingDays: holdDays,
						Term:        term,
					})
				}
			}

			// Prune depleted lots
			kept := make([]*internalLot, 0, len(lots))
			for _, l := range lots {
				if l.qty.GreaterThan(decimal.NewFromFloat(0.00005)) {
					kept = append(kept, l)
				}
			}
			pools[k] = kept

			if len(matchedList) == 0 {
				// Sold shares whose opening buy predates our transaction history window: skip fabricating false 100% profit
				continue
			}
			// If partially covered by history window, pro-rate proceeds & fees cleanly to matchedQty
			matchedQty := qty.Sub(remaining)
			matchedFees := fees
			if remaining.GreaterThan(Zero) && qty.GreaterThan(Zero) {
				ratio := matchedQty.Div(qty)
				proceeds = proceeds.Mul(ratio)
				matchedFees = fees.Mul(ratio)
			}

			pl := Q2(proceeds.Sub(matchedCost))
			totalRealized = totalRealized.Add(pl)
			switch {
			case hasLong && hasShort:
				stQ := Q2(tradeShortPL)
				ltQ := pl.Sub(stQ)
				shortTermPL = shortTermPL.Add(stQ)
				longTermPL = longTermPL.Add(ltQ)
			case hasLong:
				longTermPL = longTermPL.Add(pl)
			default:
				shortTermPL = shortTermPL.Add(pl)
			}

			plPct := 0.0
			if matchedCost.GreaterThan(Zero) {
				plPct = Float64(pl.Div(matchedCost).Mul(Hundred), 2)
			}
			avgCost := Zero
			if matchedQty.GreaterThan(Zero) {
				avgCost = matchedCost.Div(matchedQty)
			}
			tradeTerm := "SHORT"
			if hasLong && hasShort {
				tradeTerm = "MIXED"
			} else if hasLong {
				tradeTerm = "LONG"
			}
			acctLbl := tx.AccountLabel
			if acctLbl == "" {
				acctLbl = tx.AccountID
			}

			realizedIdx = append(realizedIdx, indexedRealized{
				trade: RealizedTrade{
					TxID:         tx.TxID,
					Broker:       tx.Broker,
					AccountID:    tx.AccountID,
					AccountLabel: acctLbl,
					Symbol:       sym,
					TradeDate:    tradeDate,
					TxTime:       tx.TxTime,
					Quantity:     Float64(matchedQty, 4),
					QuantityText: FmtQty(matchedQty),
					SellPrice:    Float64(px, 4),
					AvgCostBasis: Float64(avgCost, 4),
					Proceeds:     Float64(proceeds, 2),
					CostBasis:    Float64(matchedCost, 2),
					Fees:         Float64(matchedFees, 2),
					RealizedPL:   Float64(pl, 2),
					RealizedPct:  plPct,
					Term:         tradeTerm,
					MatchedLots:  matchedList,
				},
				txTime: txTime,
			})
		}
	}

	// Build sorted OpenLots (highest cost first under HIFO)
	openLots := make([]OpenTaxLot, 0)
	for _, lots := range pools {
		for _, l := range lots {
			q := Q4(l.qty)
			if q.LessThanOrEqual(Zero) {
				continue
			}
			days := calcHoldingDays(l.openTime, now)
			openLots = append(openLots, OpenTaxLot{
				LotID:        l.lotID,
				Broker:       l.broker,
				AccountID:    l.accountID,
				AccountLabel: l.accountLabel,
				Symbol:       l.symbol,
				OpenDate:     l.openDate,
				OpenTime:     l.openTimeISO,
				Quantity:     Float64(q, 4),
				QuantityText: FmtQty(q),
				UnitCost:     Float64(l.unitCost, 4),
				TotalCost:    Float64(Q2(q.Mul(l.unitCost)), 2),
				HoldingDays:  days,
				Term:         termLabelFor(l.openTime, now),
			})
		}
	}
	sort.Slice(openLots, func(i, j int) bool {
		if openLots[i].Symbol != openLots[j].Symbol {
			return openLots[i].Symbol < openLots[j].Symbol
		}
		if normMethod == "hifo" && openLots[i].UnitCost != openLots[j].UnitCost {
			return openLots[i].UnitCost > openLots[j].UnitCost
		}
		return openLots[i].OpenDate < openLots[j].OpenDate
	})

	// Reverse realized trades newest first (reusing pre-parsed UTC instant)
	sort.SliceStable(realizedIdx, func(i, j int) bool {
		ti, tj := realizedIdx[i].txTime, realizedIdx[j].txTime
		if !ti.Equal(tj) {
			return ti.After(tj)
		}
		return realizedIdx[i].trade.TxID > realizedIdx[j].trade.TxID
	})
	realized := make([]RealizedTrade, len(realizedIdx))
	for i := range realizedIdx {
		realized[i] = realizedIdx[i].trade
	}

	// Aggregate stats
	winCount, lossCount := 0, 0
	grossWin, grossLoss := 0.0, 0.0
	monthMap := map[string]*MonthlyRealized{}
	symMap := map[string]*SymbolRealizedStat{}

	for _, rt := range realized {
		if rt.RealizedPL > 0 {
			winCount++
			grossWin += rt.RealizedPL
		} else if rt.RealizedPL < 0 {
			lossCount++
			grossLoss += math.Abs(rt.RealizedPL)
		}
		if len(rt.TradeDate) >= 7 {
			m := rt.TradeDate[:7]
			mr, ok := monthMap[m]
			if !ok {
				mr = &MonthlyRealized{Month: m}
				monthMap[m] = mr
			}
			mr.RealizedPL = round2(mr.RealizedPL + rt.RealizedPL)
			mr.Trades++
			if rt.RealizedPL > 0 {
				mr.Wins++
			}
		}
		sr, ok := symMap[rt.Symbol]
		if !ok {
			sr = &SymbolRealizedStat{Symbol: rt.Symbol}
			symMap[rt.Symbol] = sr
		}
		sr.Trades++
		if rt.RealizedPL > 0 {
			sr.Wins++
		}
		sr.RealizedPL = round2(sr.RealizedPL + rt.RealizedPL)
		sr.Volume = round2(sr.Volume + rt.Proceeds)
	}

	var winRatePtr, pfPtr *float64
	if winCount+lossCount > 0 {
		wr := math.Round((float64(winCount)/float64(winCount+lossCount))*10000) / 100
		winRatePtr = &wr
	}
	if grossLoss > 0 {
		pf := math.Round((grossWin/grossLoss)*100) / 100
		pfPtr = &pf
	}
	avgWin, avgLoss := 0.0, 0.0
	if winCount > 0 {
		avgWin = round2(grossWin / float64(winCount))
	}
	if lossCount > 0 {
		avgLoss = round2(grossLoss / float64(lossCount))
	}

	monthly := make([]MonthlyRealized, 0, len(monthMap))
	for _, mr := range monthMap {
		monthly = append(monthly, *mr)
	}
	sort.Slice(monthly, func(i, j int) bool { return monthly[i].Month < monthly[j].Month })

	bySym := make([]SymbolRealizedStat, 0, len(symMap))
	for _, sr := range symMap {
		bySym = append(bySym, *sr)
	}
	sort.Slice(bySym, func(i, j int) bool {
		if math.Abs(bySym[i].RealizedPL) != math.Abs(bySym[j].RealizedPL) {
			return math.Abs(bySym[i].RealizedPL) > math.Abs(bySym[j].RealizedPL)
		}
		return bySym[i].Symbol < bySym[j].Symbol
	})

	return TaxLotsReport{
		Method:         normMethod,
		OpenLots:       openLots,
		RealizedTrades: realized,
		Summary: LedgerSummary{
			Method:          normMethod,
			TotalRealizedPL: Float64(totalRealized, 2),
			ShortTermPL:     Float64(shortTermPL, 2),
			LongTermPL:      Float64(longTermPL, 2),
			TotalTrades:     len(realized),
			WinCount:        winCount,
			LossCount:       lossCount,
			WinRatePct:      winRatePtr,
			ProfitFactor:    pfPtr,
			AvgWin:          avgWin,
			AvgLoss:         avgLoss,
			TotalFees:       Float64(totalFees, 2),
			NetDeposits:     Float64(netDeposits, 2),
			DividendsCash:   Float64(dividendsCash, 2),
			MarginInterest:  Float64(marginInterest, 2),
			Monthly:         monthly,
			BySymbol:        bySym,
		},
	}
}

// PreviewHIFOSell simulates which tax lots in accountID would be consumed for a planned SELL order.
func PreviewHIFOSell(openLots []OpenTaxLot, accountID, symbol string, qty, estPrice float64) HifoSellPreview {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	var cands []OpenTaxLot
	for _, l := range openLots {
		if l.Symbol != sym {
			continue
		}
		if accountID != "" && l.AccountID != accountID && l.AccountLabel != accountID {
			continue
		}
		cands = append(cands, l)
	}
	sort.SliceStable(cands, func(i, j int) bool {
		if cands[i].UnitCost != cands[j].UnitCost {
			return cands[i].UnitCost > cands[j].UnitCost
		}
		return cands[i].OpenDate < cands[j].OpenDate
	})

	rem := Q4(decimal.NewFromFloat(qty))
	estPx := decimal.NewFromFloat(estPrice)
	eps := decimal.NewFromFloat(1e-6)
	matchedQty := Zero
	matchedCost := Zero
	matched := make([]MatchedLotDetail, 0)
	for _, c := range cands {
		if rem.LessThanOrEqual(eps) {
			break
		}
		lotQty := Q4(decimal.NewFromFloat(c.Quantity))
		if lotQty.LessThanOrEqual(Zero) {
			continue
		}
		take := rem
		if lotQty.LessThan(take) {
			take = lotQty
		}
		rem = rem.Sub(take)
		matchedQty = matchedQty.Add(take)
		unitCost := decimal.NewFromFloat(c.UnitCost)
		costSlice := take.Mul(unitCost)
		matchedCost = matchedCost.Add(costSlice)
		plSlice := take.Mul(estPx).Sub(costSlice)
		matched = append(matched, MatchedLotDetail{
			LotID:       c.LotID,
			OpenDate:    c.OpenDate,
			Quantity:    Float64(take, 4),
			UnitCost:    c.UnitCost,
			RealizedPL:  Float64(plSlice, 2),
			HoldingDays: c.HoldingDays,
			Term:        c.Term,
		})
	}
	avgCost := 0.0
	estPL := 0.0
	estPct := 0.0
	if matchedQty.GreaterThan(Zero) {
		avgCost = Float64(matchedCost.Div(matchedQty), 4)
		estPLDec := Q2(matchedQty.Mul(estPx).Sub(matchedCost))
		estPL = Float64(estPLDec, 2)
		if matchedCost.GreaterThan(Zero) {
			estPct = Float64(estPLDec.Div(matchedCost).Mul(Hundred), 2)
		}
	}
	return HifoSellPreview{
		Method:         "hifo",
		RequestedQty:   Float64(Q4(decimal.NewFromFloat(qty)), 4),
		MatchedQty:     Float64(matchedQty, 4),
		AvgMatchedCost: avgCost,
		EstRealizedPL:  estPL,
		EstRealizedPct: estPct,
		Lots:           matched,
	}
}

func parseTxTime(txTime, tradeDate string) time.Time {
	s := strings.TrimSpace(txTime)
	if s != "" {
		for _, layout := range []string{
			time.RFC3339Nano,
			time.RFC3339,
			"2006-01-02T15:04:05-0700",
			"2006-01-02T15:04:05+0000",
			"2006-01-02 15:04:05-07:00",
			"2006-01-02 15:04:05",
			"2006-01-02T15:04:05",
			"20060102-15:04:05",
			"20060102;150405",
			"20060102150405",
			"2006-01-02",
			"20060102",
		} {
			if t, err := time.Parse(layout, s); err == nil {
				return t.UTC()
			}
		}
	}
	td := strings.TrimSpace(tradeDate)
	if len(td) >= 10 {
		if t, err := time.Parse("2006-01-02", td[:10]); err == nil {
			return t.UTC()
		}
	}
	if len(td) == 8 {
		if t, err := time.Parse("20060102", td); err == nil {
			return t.UTC()
		}
	}
	return time.Time{}
}

func calcHoldingDays(openT, closeT time.Time) int {
	if openT.IsZero() || closeT.IsZero() || closeT.Before(openT) {
		return 0
	}
	return int(closeT.Sub(openT).Hours() / 24)
}

func termLabelFor(openT, closeT time.Time) string {
	if !openT.IsZero() && !closeT.IsZero() {
		nyLoc := LoadTimezoneCached("America/New_York")
		openET := openT.In(nyLoc)
		closeET := closeT.In(nyLoc)
		openDay := time.Date(openET.Year(), openET.Month(), openET.Day(), 0, 0, 0, 0, time.UTC)
		closeDay := time.Date(closeET.Year(), closeET.Month(), closeET.Day(), 0, 0, 0, 0, time.UTC)
		var oneYear time.Time
		if openDay.Month() == time.February && openDay.Day() == 29 {
			// IRS Pub 544/550: asset acquired on Feb 29 reaches 1 year on Feb 28 of next year (non-leap).
			oneYear = time.Date(openDay.Year()+1, time.February, 28, 0, 0, 0, 0, time.UTC)
		} else {
			oneYear = openDay.AddDate(1, 0, 0)
		}
		if oneYear.Before(closeDay) {
			return "LONG"
		}
		return "SHORT"
	}
	return termLabel(calcHoldingDays(openT, closeT))
}

func termLabel(days int) string {
	if days > 365 {
		return "LONG"
	}
	return "SHORT"
}
