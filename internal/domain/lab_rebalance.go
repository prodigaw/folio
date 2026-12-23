package domain

import (
	"math"
	"sort"
	"strings"
)

// --- Multi-Broker Target Weight Rebalancer & Account Slicing ---

type RebalanceTarget struct {
	Symbol        string  `json:"symbol"`
	TargetWeight  float64 `json:"target_weight"` // percentage 0..100
	PreferredAcct string  `json:"preferred_account,omitempty"`
}

type RebalanceRequest struct {
	Targets        []RebalanceTarget `json:"targets"`
	ExtraCash      float64           `json:"extra_cash"`
	DriftThreshold float64           `json:"drift_threshold"` // e.g. 1.0 (%)
	PreferIBKRFrac bool              `json:"prefer_ibkr_fractional"`
	Account        string            `json:"account,omitempty"`
}

type RebalanceAction struct {
	Symbol          string  `json:"symbol"`
	Action          string  `json:"action"` // BUY | SELL | HOLD
	Broker          string  `json:"broker"`
	AccountID       string  `json:"account_id"`
	AccountLabel    string  `json:"account_label"`
	OrderMode       string  `json:"order_mode"` // SHARES | DOLLARS
	CurrentPrice    float64 `json:"current_price"`
	CurrentWeight   float64 `json:"current_weight"`
	TargetWeight    float64 `json:"target_weight"`
	DriftPct        float64 `json:"drift_pct"`
	DeltaValue      float64 `json:"delta_value"`
	SuggestedShares float64 `json:"suggested_shares"`
	SuggestedCash   float64 `json:"suggested_cash"`
	AfterWeight     float64 `json:"after_weight"`
	WholeShareOnly  bool    `json:"whole_share_only"`
	Note            string  `json:"note,omitempty"`
}

type RebalancePlan struct {
	TotalBaseAssets float64           `json:"total_base_assets"`
	ExtraCash       float64           `json:"extra_cash"`
	ProjectedTotal  float64           `json:"projected_total"`
	TargetSumPct    float64           `json:"target_sum_pct"`
	CashTargetPct   float64           `json:"cash_target_pct"`
	TotalBuyValue   float64           `json:"total_buy_value"`
	TotalSellValue  float64           `json:"total_sell_value"`
	EstResidualCash float64           `json:"est_residual_cash"`
	Actions         []RebalanceAction `json:"actions"`
}

// FilterPortfolioByAccount scopes a PortfolioSummary to a single account (by account_label or account_id).
// When account is empty or "ALL", returns pf unchanged.
func FilterPortfolioByAccount(pf PortfolioSummary, account string) PortfolioSummary {
	acct := strings.TrimSpace(account)
	if acct == "" || strings.EqualFold(acct, "ALL") {
		return pf
	}
	matchAcct := func(id, label string) bool {
		return strings.EqualFold(strings.TrimSpace(id), acct) || strings.EqualFold(strings.TrimSpace(label), acct)
	}

	var filteredPos []AggregatedPosition
	totalMV := 0.0
	totalCost := 0.0
	pricedCost := 0.0
	totalDayChg := 0.0
	totalAnnualDiv := 0.0
	pricedCount := 0

	for _, p := range pf.Positions {
		var subLots []PositionLot
		for _, l := range p.Lots {
			if matchAcct(l.AccountID, l.Account) {
				subLots = append(subLots, l)
			}
		}
		if len(subLots) == 0 {
			continue
		}
		lotQty := 0.0
		lotCost := 0.0
		lotMV := 0.0
		hasMV := false
		for _, l := range subLots {
			lotQty += l.Quantity
			lotCost += l.CostBasis
			if l.MarketValue != nil {
				lotMV += *l.MarketValue
				hasMV = true
			}
		}
		if lotQty <= 0 {
			continue
		}
		ratio := 0.0
		if p.Quantity > 0 {
			ratio = lotQty / p.Quantity
		}
		cp := p
		cp.Quantity = math.Round(lotQty*10000) / 10000
		cp.CostBasis = math.Round(lotCost*100) / 100
		cp.AvgCost = math.Round((lotCost/lotQty)*10000) / 10000
		cp.Lots = subLots
		cp.Account = subLots[0].Account
		cp.Brokers = []string{subLots[0].Broker}
		cp.AnnualDividend = math.Round(p.AnnualDividend*ratio*100) / 100
		totalCost += cp.CostBasis
		totalAnnualDiv += cp.AnnualDividend

		if hasMV {
			pricedCount++
			pricedCost += cp.CostBasis
			mvVal := math.Round(lotMV*100) / 100
			cp.MarketValue = &mvVal
			totalMV += mvVal
			unPL := math.Round((mvVal-cp.CostBasis)*100) / 100
			cp.UnrealizedPL = &unPL
			if cp.CostBasis > 0 {
				unPct := math.Round((unPL/cp.CostBasis)*10000) / 100
				cp.UnrealizedPct = &unPct
			}
			if p.DayChange != nil {
				dc := math.Round((*p.DayChange)*ratio*100) / 100
				cp.DayChange = &dc
				totalDayChg += dc
			}
		}
		filteredPos = append(filteredPos, cp)
	}

	sort.Slice(filteredPos, func(i, j int) bool {
		mvi, mvj := 0.0, 0.0
		if filteredPos[i].MarketValue != nil {
			mvi = *filteredPos[i].MarketValue
		}
		if filteredPos[j].MarketValue != nil {
			mvj = *filteredPos[j].MarketValue
		}
		return mvi > mvj
	})
	top5 := 0.0
	if totalMV > 0 {
		for i := range filteredPos {
			if filteredPos[i].MarketValue != nil {
				w := math.Round((*filteredPos[i].MarketValue/totalMV)*10000) / 100
				filteredPos[i].Weight = &w
				if i < 5 {
					top5 += w
				}
			}
		}
	}

	var filteredAccts []AccountSummary
	acctCash := 0.0
	foundCash := false
	for _, a := range pf.AccountDetails {
		if matchAcct(a.AccountID, a.AccountLabel) {
			filteredAccts = append(filteredAccts, a)
			acctCash += a.Cash
			foundCash = true
		}
	}
	if !foundCash {
		for lbl, c := range pf.CashDetail.ByAccount {
			if matchAcct(lbl, lbl) {
				acctCash += c
				foundCash = true
			}
		}
	}

	out := pf
	out.Count = len(filteredPos)
	out.PricedCount = pricedCount
	if len(filteredPos) > 0 {
		out.CoverageRatio = math.Round((float64(pricedCount)/float64(len(filteredPos)))*10000) / 10000
	} else {
		out.CoverageRatio = 1.0
	}
	out.MarketValue = math.Round(totalMV*100) / 100
	out.CostBasis = math.Round(totalCost*100) / 100
	out.PricedCostBasis = math.Round(pricedCost*100) / 100
	out.Cash = math.Round(acctCash*100) / 100
	out.TotalAssets = math.Round((out.MarketValue+out.Cash)*100) / 100
	out.DayChange = math.Round(totalDayChg*100) / 100
	if prevMV := out.MarketValue - out.DayChange; prevMV > 0 {
		dcPct := math.Round((out.DayChange/prevMV)*10000) / 100
		out.DayChangePct = &dcPct
	} else {
		out.DayChangePct = nil
	}
	if pricedCount > 0 {
		unPL := math.Round((out.MarketValue-out.PricedCostBasis)*100) / 100
		out.UnrealizedPL = &unPL
		if out.PricedCostBasis > 0 {
			unPct := math.Round((unPL/out.PricedCostBasis)*10000) / 100
			out.UnrealizedPct = &unPct
		} else {
			out.UnrealizedPct = nil
		}
	} else {
		out.UnrealizedPL = nil
		out.UnrealizedPct = nil
	}
	out.AnnualDividend = math.Round(totalAnnualDiv*100) / 100
	out.MonthlyDividend = math.Round((totalAnnualDiv/12.0)*100) / 100
	if out.MarketValue > 0 && out.AnnualDividend > 0 {
		out.PortfolioYield = math.Round((out.AnnualDividend/out.MarketValue)*10000) / 100
	} else {
		out.PortfolioYield = 0
	}
	out.Top5Concentration = math.Round(top5*100) / 100
	out.Positions = filteredPos
	if len(filteredAccts) > 0 {
		out.AccountDetails = filteredAccts
		out.Accounts = []string{filteredAccts[0].AccountLabel}
	} else {
		out.Accounts = []string{acct}
	}
	return out
}

// FilterMarginsByAccount filters margin snapshots to a specific account when set.
func FilterMarginsByAccount(margins []MarginSnapshot, account string) []MarginSnapshot {
	acct := strings.TrimSpace(account)
	if acct == "" || strings.EqualFold(acct, "ALL") {
		return margins
	}
	out := make([]MarginSnapshot, 0, len(margins))
	for _, m := range margins {
		if strings.EqualFold(strings.TrimSpace(m.AccountID), acct) || strings.EqualFold(strings.TrimSpace(m.AccountLabel), acct) {
			out = append(out, m)
		}
	}
	return out
}

func ComputeRebalanceWithLots(pf PortfolioSummary, openLots []OpenTaxLot, req RebalanceRequest) RebalancePlan {
	return ComputeRebalanceWithPrices(pf, openLots, nil, req)
}

func ComputeRebalanceWithPrices(pf PortfolioSummary, openLots []OpenTaxLot, extraPrices map[string]float64, req RebalanceRequest) RebalancePlan {
	driftThr := req.DriftThreshold
	if driftThr <= 0 {
		driftThr = 1.0
	}
	extraCash := req.ExtraCash
	if extraCash < 0 {
		extraCash = 0
	}
	baseTotal := pf.TotalAssets
	if baseTotal <= 0 {
		baseTotal = pf.MarketValue + pf.Cash
	}
	projectedTotal := math.Round((baseTotal+extraCash)*100) / 100

	// Pick default IBKR and Schwab accounts
	var ibkrAcct, schwabAcct AccountSummary
	for _, a := range pf.AccountDetails {
		if a.Broker == "ibkr" && ibkrAcct.AccountID == "" {
			ibkrAcct = a
		}
		if a.Broker == "schwab" && schwabAcct.AccountID == "" {
			schwabAcct = a
		}
	}

	posBySym := map[string]AggregatedPosition{}
	for _, p := range pf.Positions {
		posBySym[strings.ToUpper(p.Symbol)] = p
	}

	// Build max open-lot unit cost per (symbol, account_id) for true cross-account HIFO sell ordering
	maxLotCost := map[string]float64{}
	for _, l := range openLots {
		if l.Quantity <= 0 || l.UnitCost <= 0 {
			continue
		}
		key := strings.ToUpper(strings.TrimSpace(l.Symbol)) + "|" + strings.TrimSpace(l.AccountID)
		if l.UnitCost > maxLotCost[key] {
			maxLotCost[key] = l.UnitCost
		}
	}

	// If no targets provided, build sensible default balanced targets from current holdings
	targets := req.Targets
	if len(targets) == 0 && len(pf.Positions) > 0 {
		eq := math.Round((90.0/float64(len(pf.Positions)))*10) / 10
		for _, p := range pf.Positions {
			targets = append(targets, RebalanceTarget{Symbol: p.Symbol, TargetWeight: eq})
		}
	}

	// Deduplicate target symbols case-insensitively while preserving order
	dedupedTargets := make([]RebalanceTarget, 0, len(targets))
	seenIdx := map[string]int{}
	for _, t := range targets {
		sym := strings.ToUpper(strings.TrimSpace(t.Symbol))
		if sym == "" {
			continue
		}
		t.Symbol = sym
		if idx, exists := seenIdx[sym]; exists {
			dedupedTargets[idx].TargetWeight += t.TargetWeight
			if dedupedTargets[idx].PreferredAcct == "" && t.PreferredAcct != "" {
				dedupedTargets[idx].PreferredAcct = t.PreferredAcct
			}
			continue
		}
		seenIdx[sym] = len(dedupedTargets)
		dedupedTargets = append(dedupedTargets, t)
	}
	targets = dedupedTargets

	_, capsFor := buildAccountCapsLookup(pf.AccountDetails)

	fallbackDefaultAcct := func() AccountSummary {
		if ibkrAcct.AccountID != "" {
			return ibkrAcct
		}
		if schwabAcct.AccountID != "" {
			return schwabAcct
		}
		if len(pf.AccountDetails) > 0 {
			return pf.AccountDetails[0]
		}
		return AccountSummary{AccountID: "default", Broker: "schwab", AccountLabel: "Schwab", Capabilities: BrokerCapabilitiesFor("schwab")}
	}

	targetSum := 0.0
	actions := make([]RebalanceAction, 0, len(targets))
	totalBuy := 0.0
	totalSell := 0.0

	for _, t := range targets {
		sym := strings.ToUpper(strings.TrimSpace(t.Symbol))
		if sym == "" {
			continue
		}
		targetSum += t.TargetWeight
		pos, held := posBySym[sym]
		px := 0.0
		if pos.LastPrice != nil && *pos.LastPrice > 0 {
			px = *pos.LastPrice
		} else if ep := extraPrices[sym]; ep > 0 {
			px = ep
		} else if pos.AvgCost > 0 {
			px = pos.AvgCost
		}
		curMV := 0.0
		if pos.MarketValue != nil {
			curMV = *pos.MarketValue
		}
		curW := 0.0
		if baseTotal > 0 {
			curW = math.Round((curMV/baseTotal)*10000) / 100
		}
		preTradeW := curW
		if projectedTotal > 0 {
			preTradeW = (curMV / projectedTotal) * 100.0
		}
		drift := math.Round((preTradeW-t.TargetWeight)*100) / 100
		targetVal := projectedTotal * (t.TargetWeight / 100.0)
		deltaVal := math.Round((targetVal-curMV)*100) / 100

		// Resolve preferred account if explicitly specified
		var preferredAcct AccountSummary
		if t.PreferredAcct != "" {
			for _, a := range pf.AccountDetails {
				if strings.EqualFold(a.AccountID, t.PreferredAcct) || strings.EqualFold(a.AccountLabel, t.PreferredAcct) {
					preferredAcct = a
					break
				}
			}
		}

		// Multi-account HIFO SELL routing: sort holding accounts by highest open-lot unit cost descending
		if math.Abs(drift) >= driftThr && deltaVal <= -25 && px > 0 && held && len(pos.Lots) > 0 {
			sellSubs := make([]PositionLot, 0, len(pos.Lots))
			for _, sub := range pos.Lots {
				if sub.Quantity <= 0 {
					continue
				}
				if preferredAcct.AccountID != "" && sub.AccountID != preferredAcct.AccountID {
					continue
				}
				sellSubs = append(sellSubs, sub)
			}
			if len(sellSubs) == 0 && preferredAcct.AccountID == "" {
				sellSubs = append(sellSubs, pos.Lots...)
			}
			if len(sellSubs) == 0 && preferredAcct.AccountID != "" {
				caps := capsFor(preferredAcct.AccountID, preferredAcct.Broker)
				actions = append(actions, RebalanceAction{
					Symbol:         sym,
					Action:         "HOLD",
					Broker:         preferredAcct.Broker,
					AccountID:      preferredAcct.AccountID,
					AccountLabel:   preferredAcct.AccountLabel,
					OrderMode:      "SHARES",
					CurrentPrice:   px,
					CurrentWeight:  curW,
					TargetWeight:   t.TargetWeight,
					DriftPct:       drift,
					DeltaValue:     deltaVal,
					AfterWeight:    curW,
					WholeShareOnly: !caps.FractionalShares,
					Note:           "指定账户 " + preferredAcct.AccountLabel + " 当前无该标的持仓，未跨户卖出",
				})
				continue
			}

			subHifoCost := func(sub PositionLot) float64 {
				if c, ok := maxLotCost[sym+"|"+sub.AccountID]; ok && c > 0 {
					return c
				}
				return sub.AvgCost
			}
			sort.SliceStable(sellSubs, func(i, j int) bool {
				ci, cj := subHifoCost(sellSubs[i]), subHifoCost(sellSubs[j])
				if ci != cj {
					return ci > cj // Highest unit cost first (True cross-account HIFO!)
				}
				return sellSubs[i].Quantity > sellSubs[j].Quantity
			})

			remVal := math.Abs(deltaVal)
			soldTotalCash := 0.0
			var legActions []RebalanceAction
			for idx, sub := range sellSubs {
				if remVal < 25 {
					break
				}
				caps := capsFor(sub.AccountID, sub.Broker)
				wholeOnly := !caps.FractionalShares
				var sh, cashAmt float64
				if wholeOnly {
					sh = math.Floor(remVal / px)
					maxWhole := math.Floor(sub.Quantity)
					if sh > maxWhole {
						sh = maxWhole
					}
					if sh < 1 {
						continue
					}
					cashAmt = math.Round(sh*px*100) / 100
				} else {
					sh = math.Round((remVal/px)*10000) / 10000
					if sh > sub.Quantity {
						sh = math.Round(sub.Quantity*10000) / 10000
					}
					if sh <= 0 || sh*px < 1 {
						continue
					}
					cashAmt = math.Round(sh*px*100) / 100
				}
				remVal = math.Max(0, remVal-cashAmt)
				soldTotalCash += cashAmt
				totalSell += cashAmt

				bLbl := brokerShortLabel(sub.Broker)
				var note string
				if len(sellSubs) > 1 {
					if idx == 0 {
						if wholeOnly {
							note = "跨户 HIFO 优先高成本税批（" + bLbl + " 整股）"
						} else {
							note = "跨户 HIFO 优先高成本税批（" + bLbl + " 碎股）"
						}
					} else {
						if wholeOnly {
							note = "跨户 HIFO 续减次高成本批（" + bLbl + " 整股）"
						} else {
							note = "跨户 HIFO 续减次高成本批（" + bLbl + " 碎股）"
						}
					}
				} else if wholeOnly {
					note = bLbl + " 整股减仓（按 HIFO 扣减最高成本税批）"
				} else {
					note = bLbl + " 碎股精准减仓（按 HIFO 优先高成本税批）"
				}

				legActions = append(legActions, RebalanceAction{
					Symbol:          sym,
					Action:          "SELL",
					Broker:          sub.Broker,
					AccountID:       sub.AccountID,
					AccountLabel:    sub.Account,
					OrderMode:       "SHARES",
					CurrentPrice:    px,
					CurrentWeight:   curW,
					TargetWeight:    t.TargetWeight,
					DriftPct:        drift,
					DeltaValue:      -cashAmt,
					SuggestedShares: sh,
					SuggestedCash:   cashAmt,
					WholeShareOnly:  wholeOnly,
					Note:            note,
				})
			}

			if len(legActions) > 0 {
				afterMV := math.Max(0, curMV-soldTotalCash)
				afterW := 0.0
				if projectedTotal > 0 {
					afterW = math.Round((afterMV/projectedTotal)*10000) / 100
				}
				for i := range legActions {
					legActions[i].AfterWeight = afterW
				}
				actions = append(actions, legActions...)
				continue
			}

			// Could not execute whole share in any holding account
			topSub := sellSubs[0]
			caps := capsFor(topSub.AccountID, topSub.Broker)
			actions = append(actions, RebalanceAction{
				Symbol:         sym,
				Action:         "HOLD",
				Broker:         topSub.Broker,
				AccountID:      topSub.AccountID,
				AccountLabel:   topSub.Account,
				OrderMode:      "SHARES",
				CurrentPrice:   px,
				CurrentWeight:  curW,
				TargetWeight:   t.TargetWeight,
				DriftPct:       drift,
				DeltaValue:     deltaVal,
				AfterWeight:    curW,
				WholeShareOnly: !caps.FractionalShares,
				Note:           "持仓账户仅支持整股，本次卖出偏离额不足 1 股",
			})
			continue
		}

		// BUY or HOLD path
		chosen := schwabAcct
		if req.PreferIBKRFrac && ibkrAcct.AccountID != "" {
			chosen = ibkrAcct
		}
		if preferredAcct.AccountID != "" {
			chosen = preferredAcct
		}
		if chosen.AccountID == "" {
			chosen = fallbackDefaultAcct()
		}

		wholeOnly := !capsFor(chosen.AccountID, chosen.Broker).FractionalShares
		action := "HOLD"
		shares := 0.0
		cashAmt := 0.0
		orderMode := "SHARES"
		note := "偏离度在阈值内，无需调仓"
		chosenLbl := brokerShortLabel(chosen.Broker)
		hasFracAlt := ibkrAcct.AccountID != "" && capsFor(ibkrAcct.AccountID, ibkrAcct.Broker).FractionalShares

		if math.Abs(drift) >= driftThr && deltaVal >= 25 && px > 0 {
			action = "BUY"
			if wholeOnly {
				shares = math.Floor(deltaVal / px)
				cashAmt = math.Round(shares*px*100) / 100
				if shares < 1 {
					action = "HOLD"
					if hasFracAlt && !strings.EqualFold(chosen.Broker, "ibkr") {
						note = chosenLbl + " 仅支持整股，本次偏离额不足 1 股（可改走 IBKR 碎股）"
					} else {
						note = chosenLbl + " 仅支持整股，本次偏离额不足 1 股"
					}
				} else {
					note = chosenLbl + " 整股买入"
				}
			} else {
				orderMode = "DOLLARS"
				cashAmt = math.Round(deltaVal*100) / 100
				shares = math.Round((cashAmt/px)*10000) / 10000
				note = chosenLbl + " 按金额/碎股精准对齐"
			}
		}

		// For HOLD on an already-held symbol, attribute to the account that actually holds it (never mislead with wrong broker!)
		if action == "HOLD" && held && len(pos.Lots) > 0 && preferredAcct.AccountID == "" {
			primaryLot := pos.Lots[0]
			for _, sub := range pos.Lots[1:] {
				if sub.Quantity > primaryLot.Quantity {
					primaryLot = sub
				}
			}
			chosen = AccountSummary{
				AccountID:    primaryLot.AccountID,
				Broker:       primaryLot.Broker,
				AccountLabel: primaryLot.Account,
				Capabilities: capsFor(primaryLot.AccountID, primaryLot.Broker),
			}
			wholeOnly = !chosen.Capabilities.FractionalShares
		}

		afterMV := curMV
		if action == "BUY" {
			afterMV += cashAmt
			totalBuy += cashAmt
		}
		afterW := 0.0
		if projectedTotal > 0 {
			afterW = math.Round((afterMV/projectedTotal)*10000) / 100
		}

		actions = append(actions, RebalanceAction{
			Symbol:          sym,
			Action:          action,
			Broker:          chosen.Broker,
			AccountID:       chosen.AccountID,
			AccountLabel:    chosen.AccountLabel,
			OrderMode:       orderMode,
			CurrentPrice:    px,
			CurrentWeight:   curW,
			TargetWeight:    t.TargetWeight,
			DriftPct:        drift,
			DeltaValue:      deltaVal,
			SuggestedShares: shares,
			SuggestedCash:   cashAmt,
			AfterWeight:     afterW,
			WholeShareOnly:  wholeOnly,
			Note:            note,
		})
	}

	sort.SliceStable(actions, func(i, j int) bool {
		return math.Abs(actions[i].DeltaValue) > math.Abs(actions[j].DeltaValue)
	})

	residualCash := math.Round((pf.Cash+extraCash+totalSell-totalBuy)*100) / 100
	return RebalancePlan{
		TotalBaseAssets: math.Round(baseTotal*100) / 100,
		ExtraCash:       math.Round(extraCash*100) / 100,
		ProjectedTotal:  projectedTotal,
		TargetSumPct:    math.Round(targetSum*100) / 100,
		CashTargetPct:   math.Round(math.Max(0, 100-targetSum)*100) / 100,
		TotalBuyValue:   math.Round(totalBuy*100) / 100,
		TotalSellValue:  math.Round(totalSell*100) / 100,
		EstResidualCash: residualCash,
		Actions:         actions,
	}
}
