package domain

import (
	"math"
	"sort"
	"strings"
	"time"
)

// --- 1. Tax-Loss Harvesting & IRS 30-Day Wash Sale Scanner ---

type TaxHarvestCandidate struct {
	LotID               string   `json:"lot_id"`
	AccountID           string   `json:"account_id"`
	AccountLabel        string   `json:"account_label"`
	Broker              string   `json:"broker"`
	Symbol              string   `json:"symbol"`
	OpenDate            string   `json:"open_date"`
	HoldingDays         int      `json:"holding_days"`
	Term                string   `json:"term"` // SHORT | LONG
	Quantity            float64  `json:"quantity"`
	UnitCost            float64  `json:"unit_cost"`
	CurrentPrice        float64  `json:"current_price"`
	CostBasis           float64  `json:"cost_basis"`
	MarketValue         float64  `json:"market_value"`
	UnrealizedLoss      float64  `json:"unrealized_loss"` // negative number
	LossPct             float64  `json:"loss_pct"`
	EstTaxSavings       float64  `json:"est_tax_savings"`
	WashSaleRisk        bool     `json:"wash_sale_risk"`
	WashSaleReason      string   `json:"wash_sale_reason,omitempty"`
	ReplacementTickers  []string `json:"replacement_tickers"`
	FractionalSupported bool     `json:"fractional_supported"`
}

type TaxHarvestReport struct {
	ShortTermRatePct float64               `json:"short_term_rate_pct"`
	LongTermRatePct  float64               `json:"long_term_rate_pct"`
	TotalHarvestLoss float64               `json:"total_harvest_loss"`
	TotalEstSavings  float64               `json:"total_est_savings"`
	CleanSavings     float64               `json:"clean_est_savings"`
	WashSaleFlagged  int                   `json:"wash_sale_flagged"`
	CandidateCount   int                   `json:"candidate_count"`
	Candidates       []TaxHarvestCandidate `json:"candidates"`
	Note             string                `json:"note"`
}

var proxyReplacements = map[string][]string{
	"VOO":   {"SCHX", "ITOT", "VTI"},
	"SPY":   {"VTI", "SCHX", "ITOT"},
	"IVV":   {"SCHX", "ITOT", "VTI"},
	"SPLG":  {"SCHX", "ITOT", "VTI"},
	"VTI":   {"ITOT", "SCHB", "SCHX"},
	"QQQ":   {"VUG", "XLK", "VGT"},
	"QQQM":  {"VUG", "XLK", "VGT"},
	"SCHD":  {"VYM", "DGRO", "HDV"},
	"VYM":   {"SCHD", "DGRO", "SPYD"},
	"SMH":   {"SOXX", "PSI", "XLK"},
	"SOXX":  {"SMH", "XLK", "VGT"},
	"XLK":   {"VGT", "IYW", "FTEC"},
	"NVDA":  {"SMH", "SOXX", "AVGO"},
	"AAPL":  {"XLK", "VGT", "VUG"},
	"MSFT":  {"IGV", "XLK", "VGT"},
	"AMZN":  {"XLY", "VCR", "VUG"},
	"GOOGL": {"XLC", "VOX", "VUG"},
	"META":  {"XLC", "VOX", "VUG"},
	"TSLA":  {"XLY", "ARKK", "DRIV"},
	"TLT":   {"VGLT", "SPTL", "IEF"},
	"SGOV":  {"BIL", "SHV", "USFR"},
}

func replacementFor(symbol, sector string) []string {
	u := strings.ToUpper(strings.TrimSpace(symbol))
	if r, ok := proxyReplacements[u]; ok {
		return append([]string(nil), r...)
	}
	sec := strings.ToLower(sector)
	switch {
	case strings.Contains(sec, "tech") || strings.Contains(sec, "semi"):
		return []string{"XLK", "VGT", "SMH"}
	case strings.Contains(sec, "health"):
		return []string{"XLV", "VHT"}
	case strings.Contains(sec, "financ"):
		return []string{"XLF", "VFH"}
	case strings.Contains(sec, "energy"):
		return []string{"XLE", "VDE"}
	case strings.Contains(sec, "consumer"):
		return []string{"XLY", "XLP"}
	default:
		return []string{"VTI", "ITOT", "SPLG"}
	}
}

func positionSector(p AggregatedPosition) string {
	if p.Fund != nil {
		if s, ok := p.Fund["sector"].(string); ok && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func positionWeightVal(p AggregatedPosition) float64 {
	if p.Weight != nil {
		return *p.Weight
	}
	return 0
}

func ComputeTaxHarvest(pf PortfolioSummary, openLots []OpenTaxLot, txs []BrokerTransaction, stRatePct, ltRatePct float64, now time.Time) TaxHarvestReport {
	if math.IsNaN(stRatePct) || math.IsInf(stRatePct, 0) || stRatePct < 0 || stRatePct > 55 {
		stRatePct = 35.0
	}
	if math.IsNaN(ltRatePct) || math.IsInf(ltRatePct, 0) || ltRatePct < 0 || ltRatePct > 35 {
		ltRatePct = 15.0
	}

	priceBySym := map[string]float64{}
	sectorBySym := map[string]string{}
	for _, p := range pf.Positions {
		u := strings.ToUpper(p.Symbol)
		if p.LastPrice != nil && *p.LastPrice > 0 {
			priceBySym[u] = *p.LastPrice
		}
		sectorBySym[u] = positionSector(p)
	}

	// Detect recent BUY / REINVEST transactions within past 30 days per symbol (IRS §1091 wash sale window across ALL accounts)
	type recentBuy struct {
		date string
		txID string
	}
	recentBuys := map[string][]recentBuy{}
	cutoff := now.UTC().AddDate(0, 0, -30)
	for _, tx := range txs {
		side := strings.ToUpper(strings.TrimSpace(tx.Side))
		if side != "BUY" && side != "REINVEST" {
			continue
		}
		sym := strings.ToUpper(strings.TrimSpace(tx.Symbol))
		if sym == "" {
			continue
		}
		tt := parseTxTime(tx.TxTime, tx.TradeDate)
		if !tt.IsZero() && tt.After(cutoff) {
			recentBuys[sym] = append(recentBuys[sym], recentBuy{
				date: tt.Format("2006-01-02"),
				txID: strings.TrimSpace(tx.TxID),
			})
		}
	}
	lotOpeningTxID := func(lotID string) string {
		if strings.HasPrefix(lotID, "LOT-") {
			rest := strings.TrimPrefix(lotID, "LOT-")
			if idx := strings.Index(rest, "-"); idx >= 0 {
				return strings.TrimSpace(rest[idx+1:])
			}
		}
		return ""
	}

	// Fallback: if no transaction-derived openLots exist (e.g. CSV-only mode), synthesize position-level lots
	lots := openLots
	if len(lots) == 0 {
		for _, p := range pf.Positions {
			if p.AvgCost > 0 && p.Quantity > 0 {
				acctID := "portfolio"
				acctLbl := "合并账户"
				brk := "schwab"
				if len(p.Lots) > 0 {
					acctID = p.Lots[0].AccountID
					acctLbl = p.Lots[0].Account
					brk = p.Lots[0].Broker
				}
				lots = append(lots, OpenTaxLot{
					LotID:        "pos:" + p.Symbol,
					Broker:       brk,
					AccountID:    acctID,
					AccountLabel: acctLbl,
					Symbol:       p.Symbol,
					OpenDate:     now.AddDate(0, -4, 0).Format("2006-01-02"),
					Quantity:     p.Quantity,
					UnitCost:     p.AvgCost,
					TotalCost:    p.CostBasis,
					HoldingDays:  120,
					Term:         "SHORT",
				})
			}
		}
	}

	candidates := make([]TaxHarvestCandidate, 0)
	totalLoss := 0.0
	totalSav := 0.0
	cleanSav := 0.0
	washCount := 0

	for _, l := range lots {
		sym := strings.ToUpper(strings.TrimSpace(l.Symbol))
		px := priceBySym[sym]
		if px <= 0 || l.Quantity <= 0 || l.UnitCost <= 0 {
			continue
		}
		mv := math.Round(px*l.Quantity*100) / 100
		cb := math.Round(l.UnitCost*l.Quantity*100) / 100
		unPL := math.Round((mv-cb)*100) / 100
		if unPL >= -1.0 {
			continue // Only unrealized losses >= $1
		}
		lossPct := math.Round(((px/l.UnitCost)-1)*10000) / 100
		rate := stRatePct / 100.0
		if strings.ToUpper(l.Term) == "LONG" {
			rate = ltRatePct / 100.0
		}
		sav := math.Round(math.Abs(unPL)*rate*100) / 100

		wash := false
		washReason := ""
		openTxID := lotOpeningTxID(l.LotID)
		latestWashDate := ""
		for _, rb := range recentBuys[sym] {
			if openTxID != "" && rb.txID == openTxID {
				continue
			}
			if rb.date > latestWashDate {
				latestWashDate = rb.date
			}
		}
		if latestWashDate != "" {
			wash = true
			washReason = "过去 30 天内存在其他买入/DRIP 记录（" + latestWashDate + "），此时卖出可能触发 IRS 洗售（Wash Sale）规则"
			washCount++
		} else {
			cleanSav += sav
		}
		totalLoss += unPL
		totalSav += sav

		caps := BrokerCapabilitiesFor(l.Broker)
		candidates = append(candidates, TaxHarvestCandidate{
			LotID:               l.LotID,
			AccountID:           l.AccountID,
			AccountLabel:        l.AccountLabel,
			Broker:              l.Broker,
			Symbol:              sym,
			OpenDate:            l.OpenDate,
			HoldingDays:         l.HoldingDays,
			Term:                l.Term,
			Quantity:            l.Quantity,
			UnitCost:            l.UnitCost,
			CurrentPrice:        px,
			CostBasis:           cb,
			MarketValue:         mv,
			UnrealizedLoss:      unPL,
			LossPct:             lossPct,
			EstTaxSavings:       sav,
			WashSaleRisk:        wash,
			WashSaleReason:      washReason,
			ReplacementTickers:  replacementFor(sym, sectorBySym[sym]),
			FractionalSupported: caps.FractionalShares,
		})
	}

	sort.Slice(candidates, func(i, j int) bool {
		return candidates[i].EstTaxSavings > candidates[j].EstTaxSavings
	})

	return TaxHarvestReport{
		ShortTermRatePct: stRatePct,
		LongTermRatePct:  ltRatePct,
		TotalHarvestLoss: math.Round(totalLoss*100) / 100,
		TotalEstSavings:  math.Round(totalSav*100) / 100,
		CleanSavings:     math.Round(cleanSav*100) / 100,
		WashSaleFlagged:  washCount,
		CandidateCount:   len(candidates),
		Candidates:       candidates,
		Note:             "税损收割测算基于 HIFO 开放批次与近 30 天买单记录（IRS §1091 洗售窗口）；卖出后 30 天内避免购回同一证券，可用替代 ETF 保持敞口。",
	}
}

// --- 2. Multi-Broker Target Weight Rebalancer ---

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

func ComputeRebalance(pf PortfolioSummary, req RebalanceRequest) RebalancePlan {
	return ComputeRebalanceWithPrices(pf, nil, nil, req)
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

	acctCaps := map[string]BrokerCapabilities{}
	for _, a := range pf.AccountDetails {
		caps := a.Capabilities
		if caps.Note == "" && !caps.FractionalShares && !caps.DollarOrders && !caps.ExtendedHours && !caps.Transactions {
			caps = BrokerCapabilitiesFor(a.Broker)
		}
		acctCaps[a.AccountID] = caps
	}
	capsFor := func(acctID, brokerName string) BrokerCapabilities {
		if c, ok := acctCaps[acctID]; ok {
			return c
		}
		return BrokerCapabilitiesFor(brokerName)
	}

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
		} else if pos.AvgCost > 0 {
			px = pos.AvgCost
		} else if ep := extraPrices[sym]; ep > 0 {
			px = ep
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

				var note string
				if len(sellSubs) > 1 {
					if idx == 0 {
						if wholeOnly {
							note = "跨户 HIFO 优先高成本税批（Schwab 整股）"
						} else {
							note = "跨户 HIFO 优先高成本税批（IBKR 碎股）"
						}
					} else {
						if wholeOnly {
							note = "跨户 HIFO 续减次高成本批（Schwab 整股）"
						} else {
							note = "跨户 HIFO 续减次高成本批（IBKR 碎股）"
						}
					}
				} else if wholeOnly {
					note = "Schwab 整股减仓（按 HIFO 扣减最高成本税批）"
				} else {
					note = "IBKR 碎股精准减仓（按 HIFO 优先高成本税批）"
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
			caps := BrokerCapabilitiesFor(topSub.Broker)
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

		wholeOnly := !chosen.Capabilities.FractionalShares
		action := "HOLD"
		shares := 0.0
		cashAmt := 0.0
		orderMode := "SHARES"
		note := "偏离度在阈值内，无需调仓"

		if math.Abs(drift) >= driftThr && deltaVal >= 25 && px > 0 {
			action = "BUY"
			if wholeOnly {
				shares = math.Floor(deltaVal / px)
				cashAmt = math.Round(shares*px*100) / 100
				if shares < 1 {
					action = "HOLD"
					note = "Schwab 仅支持整股，本次偏离额不足 1 股（可改走 IBKR 碎股）"
				} else {
					note = "Schwab 整股买入"
				}
			} else {
				orderMode = "DOLLARS"
				cashAmt = math.Round(deltaVal*100) / 100
				shares = math.Round((cashAmt/px)*10000) / 10000
				note = "IBKR 按金额/碎股精准对齐"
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

// --- 3. Stress Testing & Monte Carlo Risk Simulator ---

type StressScenario struct {
	ID              string  `json:"id"`
	Name            string  `json:"name"`
	Description     string  `json:"description"`
	MarketShockPct  float64 `json:"market_shock_pct"`
	PortfolioImpact float64 `json:"portfolio_impact_pct"`
	ImpactDollar    float64 `json:"impact_dollar"`
	ProjectedNAV    float64 `json:"projected_nav"`
	WorstSymbol     string  `json:"worst_symbol"`
	WorstSymbolPct  float64 `json:"worst_symbol_pct"`
	MarginCallRisk  bool    `json:"margin_call_risk"`
}

type MonteCarloPoint struct {
	Month int     `json:"month"`
	P10   float64 `json:"p10"`
	P25   float64 `json:"p25"`
	P50   float64 `json:"p50"`
	P75   float64 `json:"p75"`
	P90   float64 `json:"p90"`
}

type StressTestReport struct {
	CurrentNAV       float64           `json:"current_nav"`
	PortfolioBeta    float64           `json:"portfolio_beta"`
	EstAnnualVolPct  float64           `json:"est_annual_vol_pct"`
	DailyVaR95       float64           `json:"daily_var_95"`
	MonthlyVaR95     float64           `json:"monthly_var_95"`
	MonthlyCVaR95    float64           `json:"monthly_cvar_95"`
	ConcentrationHHI float64           `json:"concentration_hhi"`
	Top3WeightPct    float64           `json:"top3_weight_pct"`
	Scenarios        []StressScenario  `json:"scenarios"`
	MonteCarlo       []MonteCarloPoint `json:"monte_carlo"`
	MonteCarloNote   string            `json:"monte_carlo_note"`
}

func ComputeStressTest(pf PortfolioSummary, margins []MarginSnapshot) StressTestReport {
	nav := pf.TotalAssets
	if nav <= 0 {
		nav = pf.MarketValue + pf.Cash
	}

	posBeta := func(p AggregatedPosition) float64 {
		if bVal, ok := ParseDecimal(p.Fund["beta"]); ok {
			bf := Float64(bVal, 3)
			if bf > 0 && bf < 5 {
				return bf
			}
		}
		return estimateSymbolBeta(p.Symbol, positionSector(p), p.AssetType)
	}

	// Estimate weighted beta, concentration HHI, top-3 weight
	weightedBeta := 0.0
	equityWeightSum := 0.0
	hhi := 0.0
	weights := make([]float64, 0, len(pf.Positions))
	for _, p := range pf.Positions {
		w := 0.0
		if nav > 0 && p.MarketValue != nil {
			w = *p.MarketValue / nav
		}
		weights = append(weights, w*100)
		hhi += (w * 100) * (w * 100)
		beta := posBeta(p)
		weightedBeta += w * beta
		equityWeightSum += w
	}
	if equityWeightSum <= 0 {
		weightedBeta = 0
	}
	sort.Slice(weights, func(i, j int) bool { return weights[i] > weights[j] })
	top3 := 0.0
	for i := 0; i < len(weights) && i < 3; i++ {
		top3 += weights[i]
	}

	// Aggregate margin maintenance requirement if available (fallback when per-account slice unavailable)
	totalMaint := 0.0
	for _, m := range margins {
		totalMaint += m.MaintenanceReq
	}

	type rawScenario struct {
		id, name, desc string
		spyShock       float64
		techMult       float64
		defMult        float64
	}
	rawScenarios := []rawScenario{
		{"covid_2020", "2020 流动性熔断", "标普500一个月暴跌 -34%，全市场无差别抛售", -34.0, 1.05, 0.72},
		{"rates_2022", "2022 激进加息科技杀估值", "标普 -25%，高估值科技与半导体回撤 -38%~-50%", -25.0, 1.48, 0.45},
		{"gfc_2008", "2008 全球金融危机", "系统性信用紧缩，股市腰斩 -50%", -50.0, 1.12, 0.78},
		{"flash_15", "突发地缘 / 闪崩 -15%", "短期避险情绪飙升，VIX 跃升至 45+", -15.0, 1.25, 0.60},
		{"rate_spike", "美债收益率骤升 +100bp", "长久期成长股承压 -12%，高股息/价值相对抗跌", -8.0, 1.55, 0.35},
	}

	posShockPct := func(p AggregatedPosition, sc rawScenario) float64 {
		beta := posBeta(p)
		sec := strings.ToLower(positionSector(p))
		mult := 1.0
		if strings.Contains(sec, "tech") || strings.Contains(sec, "semi") || strings.Contains(sec, "comm") {
			mult = sc.techMult
		} else if strings.Contains(sec, "util") || strings.Contains(sec, "staple") || strings.Contains(sec, "health") {
			mult = sc.defMult
		}
		return math.Max(-85.0, sc.spyShock*beta*mult)
	}

	scenarios := make([]StressScenario, 0, len(rawScenarios))
	for _, sc := range rawScenarios {
		totalDollarLoss := 0.0
		worstSym := ""
		worstPct := 0.0
		for _, p := range pf.Positions {
			if p.MarketValue == nil || *p.MarketValue <= 0 {
				continue
			}
			symPct := posShockPct(p, sc)
			if symPct < worstPct {
				worstPct = symPct
				worstSym = p.Symbol
			}
			totalDollarLoss += (*p.MarketValue) * (symPct / 100.0)
		}
		projNAV := math.Max(0, nav+totalDollarLoss)
		impPct := 0.0
		if nav > 0 {
			impPct = (totalDollarLoss / nav) * 100.0
		}
		marginRisk := totalMaint > 0 && projNAV < totalMaint*1.15
		if len(margins) > 0 {
			marginRisk = false
			for _, m := range margins {
				if m.MaintenanceReq <= 0 {
					continue
				}
				acctPf := FilterPortfolioByAccount(pf, m.AccountID)
				if acctPf.Count == 0 && m.AccountLabel != "" {
					acctPf = FilterPortfolioByAccount(pf, m.AccountLabel)
				}
				acctLoss := 0.0
				acctNAV := m.Equity
				if acctPf.Count > 0 {
					for _, ap := range acctPf.Positions {
						if ap.MarketValue != nil && *ap.MarketValue > 0 {
							acctLoss += (*ap.MarketValue) * (posShockPct(ap, sc) / 100.0)
						}
					}
					if acctNAV <= 0 {
						acctNAV = acctPf.MarketValue + acctPf.Cash
					}
				} else if nav > 0 && acctNAV > 0 {
					acctLoss = totalDollarLoss * (acctNAV / nav)
				}
				acctProjNAV := math.Max(0, acctNAV+acctLoss)
				if acctProjNAV < m.MaintenanceReq*1.15 {
					marginRisk = true
					break
				}
			}
		}
		scenarios = append(scenarios, StressScenario{
			ID:              sc.id,
			Name:            sc.name,
			Description:     sc.desc,
			MarketShockPct:  sc.spyShock,
			PortfolioImpact: math.Round(impPct*100) / 100,
			ImpactDollar:    math.Round(totalDollarLoss*100) / 100,
			ProjectedNAV:    math.Round(projNAV*100) / 100,
			WorstSymbol:     worstSym,
			WorstSymbolPct:  math.Round(worstPct*100) / 100,
			MarginCallRisk:  marginRisk,
		})
	}

	// Annualized portfolio volatility estimate based on beta + concentration penalty (0 when no risky holdings)
	annVol := 0.0
	if equityWeightSum > 0 && nav > 0 {
		annVol = math.Max(6.0, math.Min(55.0, 16.0*weightedBeta*(1.0+math.Max(0, (hhi-1200)/10000.0))))
	}
	dailyVol := (annVol / 100.0) / math.Sqrt(252.0)
	monthlyVol := (annVol / 100.0) / math.Sqrt(12.0)
	dailyVaR95 := math.Round(nav*1.645*dailyVol*100) / 100
	monthlyVaR95 := math.Round(nav*1.645*monthlyVol*100) / 100
	monthlyCVaR95 := math.Round(nav*2.063*monthlyVol*100) / 100

	// Analytical log-normal GBM percentile fan over 12 months (deterministic, smooth, zero jitter)
	muAnn := 0.085*weightedBeta + 0.04*(1.0-math.Min(1.0, equityWeightSum))
	sigma := annVol / 100.0
	mc := make([]MonteCarloPoint, 0, 13)
	for m := 0; m <= 12; m++ {
		t := float64(m) / 12.0
		drift := (muAnn - 0.5*sigma*sigma) * t
		sd := sigma * math.Sqrt(t)
		mc = append(mc, MonteCarloPoint{
			Month: m,
			P10:   math.Round(nav*math.Exp(drift-1.2816*sd)*100) / 100,
			P25:   math.Round(nav*math.Exp(drift-0.6745*sd)*100) / 100,
			P50:   math.Round(nav*math.Exp(drift)*100) / 100,
			P75:   math.Round(nav*math.Exp(drift+0.6745*sd)*100) / 100,
			P90:   math.Round(nav*math.Exp(drift+1.2816*sd)*100) / 100,
		})
	}

	return StressTestReport{
		CurrentNAV:       math.Round(nav*100) / 100,
		PortfolioBeta:    math.Round(weightedBeta*100) / 100,
		EstAnnualVolPct:  math.Round(annVol*100) / 100,
		DailyVaR95:       dailyVaR95,
		MonthlyVaR95:     monthlyVaR95,
		MonthlyCVaR95:    monthlyCVaR95,
		ConcentrationHHI: math.Round(hhi),
		Top3WeightPct:    math.Round(top3*100) / 100,
		Scenarios:        scenarios,
		MonteCarlo:       mc,
		MonteCarloNote:   "基于组合加权 Beta 与集中度波动率构建 12 个月几何布朗运动（GBM）分位数预测带（P10–P90）与 95% VaR/CVaR 尾部风险估算。",
	}
}

func estimateSymbolBeta(symbol, sector, assetType string) float64 {
	u := strings.ToUpper(strings.TrimSpace(symbol))
	switch u {
	case "NVDA", "TSLA", "AMD", "PLTR", "COIN", "MSTR":
		return 1.65
	case "SMH", "SOXX", "QQQ", "QQQM", "AMZN", "META", "NFLX", "AVGO":
		return 1.25
	case "AAPL", "MSFT", "GOOGL", "GOOG", "VOO", "SPY", "IVV", "VTI":
		return 1.02
	case "SCHD", "VYM", "BRK.B", "JNJ", "PG", "KO", "COST", "WMT":
		return 0.72
	case "SGOV", "BIL", "SHV", "USFR":
		return 0.02
	case "TLT", "IEF", "BND", "AGG":
		return 0.25
	}
	if strings.ToUpper(assetType) == "FIXED_INCOME" {
		return 0.2
	}
	sec := strings.ToLower(sector)
	switch {
	case strings.Contains(sec, "tech") || strings.Contains(sec, "semi"):
		return 1.28
	case strings.Contains(sec, "util") || strings.Contains(sec, "staple"):
		return 0.65
	case strings.Contains(sec, "health"):
		return 0.80
	default:
		return 1.0
	}
}

// --- 4. Covered Call / Cash-Secured Put Yield & Black-Scholes Estimator ---

type OptionOverlayRequest struct {
	Symbol    string  `json:"symbol"`
	Strategy  string  `json:"strategy"` // COVERED_CALL | CASH_SECURED_PUT
	SpotPrice float64 `json:"spot_price"`
	Strike    float64 `json:"strike"`
	DTEDays   int     `json:"dte_days"`
	IVPct     float64 `json:"iv_pct"` // implied vol %, e.g. 38
	RiskFree  float64 `json:"risk_free_pct"`
	Contracts int     `json:"contracts"`
	CostBasis float64 `json:"cost_basis,omitempty"` // optional avg cost per share for true CC breakeven
}

type OptionOverlayResult struct {
	Symbol               string   `json:"symbol"`
	Strategy             string   `json:"strategy"`
	SpotPrice            float64  `json:"spot_price"`
	Strike               float64  `json:"strike"`
	DTEDays              int      `json:"dte_days"`
	IVPct                float64  `json:"iv_pct"`
	Contracts            int      `json:"contracts"`
	OptionPrice          float64  `json:"option_price"`
	TotalPremium         float64  `json:"total_premium"`
	CollateralRequired   float64  `json:"collateral_required"`
	PeriodReturnPct      float64  `json:"period_return_pct"`
	AnnualizedYieldPct   float64  `json:"annualized_yield_pct"`
	BreakevenPrice       float64  `json:"breakeven_price"`
	CostBasisBreakeven   *float64 `json:"cost_basis_breakeven,omitempty"`
	IncrementalMaxProfit float64  `json:"incremental_max_profit"`
	MaxProfit            float64  `json:"max_profit"`
	UpsideCapPrice       float64  `json:"upside_cap_price,omitempty"`
	Delta                float64  `json:"delta"`
	Gamma                float64  `json:"gamma"`
	ThetaPerDay          float64  `json:"theta_per_day"`
	ThetaTotalPerDay     float64  `json:"theta_total_per_day"`
	AssignmentProbPct    float64  `json:"assignment_prob_pct"`
}

func EstimateOptionOverlay(req OptionOverlayRequest) OptionOverlayResult {
	s := req.SpotPrice
	if s <= 0 {
		s = 100
	}
	k := req.Strike
	if k <= 0 {
		k = math.Round(s*1.05*100) / 100
	}
	dte := req.DTEDays
	if dte <= 0 {
		dte = 30
	}
	iv := req.IVPct
	if iv <= 0 {
		iv = 35
	}
	rf := req.RiskFree
	if math.IsNaN(rf) || math.IsInf(rf, 0) || rf <= 0 {
		rf = 4.3
	}
	contracts := req.Contracts
	if contracts <= 0 {
		contracts = 1
	}
	strat := strings.ToUpper(strings.TrimSpace(req.Strategy))
	if strat != "CASH_SECURED_PUT" {
		strat = "COVERED_CALL"
	}

	t := float64(dte) / 365.0
	sigma := iv / 100.0
	r := rf / 100.0
	sqrtT := math.Sqrt(t)
	d1 := (math.Log(s/k) + (r+0.5*sigma*sigma)*t) / (sigma * sqrtT)
	d2 := d1 - sigma*sqrtT

	nd1 := normCDF(d1)
	nd2 := normCDF(d2)
	pdfD1 := normPDF(d1)

	var optPx, delta, longTheta, assignProb, collateral, breakeven float64
	if strat == "COVERED_CALL" {
		optPx = s*nd1 - k*math.Exp(-r*t)*nd2
		if math.IsNaN(optPx) || math.IsInf(optPx, 0) || optPx < 0.01 {
			optPx = 0.01
		}
		delta = nd1
		longTheta = (-(s*pdfD1*sigma)/(2*sqrtT) - r*k*math.Exp(-r*t)*nd2) / 365.0
		assignProb = nd2 * 100.0
		collateral = s * 100.0 * float64(contracts)
		breakeven = math.Max(0, s-optPx)
	} else {
		optPx = k*math.Exp(-r*t)*normCDF(-d2) - s*normCDF(-d1)
		if math.IsNaN(optPx) || math.IsInf(optPx, 0) || optPx < 0.01 {
			optPx = 0.01
		}
		delta = nd1 - 1.0
		longTheta = (-(s*pdfD1*sigma)/(2*sqrtT) + r*k*math.Exp(-r*t)*normCDF(-d2)) / 365.0
		assignProb = normCDF(-d2) * 100.0
		collateral = k * 100.0 * float64(contracts)
		breakeven = math.Max(0, k-optPx)
	}
	// Both Covered Call and Cash-Secured Put are SHORT option strategies:
	// time decay works IN FAVOR of the seller (positive Theta per day).
	sellerTheta := -longTheta
	gamma := pdfD1 / (s * sigma * sqrtT)
	totalPrem := optPx * 100.0 * float64(contracts)
	thetaTotal := sellerTheta * 100.0 * float64(contracts)
	periodRet := 0.0
	if collateral > 0 {
		periodRet = (totalPrem / collateral) * 100.0
	}
	annYield := periodRet * (365.0 / float64(dte))

	var incrementalMaxProfit, maxProfit, upsideCap float64
	var costBE *float64
	if strat == "COVERED_CALL" {
		upsideCap = k
		incrementalMaxProfit = ((k - s) + optPx) * 100.0 * float64(contracts)
		if req.CostBasis > 0 {
			v := math.Round(math.Max(0, req.CostBasis-optPx)*100) / 100
			costBE = &v
			maxProfit = ((k - req.CostBasis) + optPx) * 100.0 * float64(contracts)
		} else {
			maxProfit = incrementalMaxProfit
		}
	} else {
		incrementalMaxProfit = totalPrem
		maxProfit = totalPrem
	}

	return OptionOverlayResult{
		Symbol:               strings.ToUpper(strings.TrimSpace(req.Symbol)),
		Strategy:             strat,
		SpotPrice:            math.Round(s*100) / 100,
		Strike:               math.Round(k*100) / 100,
		DTEDays:              dte,
		IVPct:                math.Round(iv*100) / 100,
		Contracts:            contracts,
		OptionPrice:          math.Round(optPx*100) / 100,
		TotalPremium:         math.Round(totalPrem*100) / 100,
		CollateralRequired:   math.Round(collateral*100) / 100,
		PeriodReturnPct:      math.Round(periodRet*100) / 100,
		AnnualizedYieldPct:   math.Round(annYield*100) / 100,
		BreakevenPrice:       math.Round(breakeven*100) / 100,
		CostBasisBreakeven:   costBE,
		IncrementalMaxProfit: math.Round(incrementalMaxProfit*100) / 100,
		MaxProfit:            math.Round(maxProfit*100) / 100,
		UpsideCapPrice:       math.Round(upsideCap*100) / 100,
		Delta:                math.Round(delta*1000) / 1000,
		Gamma:                math.Round(gamma*10000) / 10000,
		ThetaPerDay:          math.Round(sellerTheta*1000) / 1000,
		ThetaTotalPerDay:     math.Round(thetaTotal*100) / 100,
		AssignmentProbPct:    math.Round(assignProb*10) / 10,
	}
}

func normCDF(x float64) float64 {
	return 0.5 * (1.0 + math.Erf(x/math.Sqrt2))
}

func normPDF(x float64) float64 {
	return math.Exp(-0.5*x*x) / math.Sqrt(2.0*math.Pi)
}

// --- 5. Cross-Currency FX Attribution & Multi-Currency Conversion ---

type FXCurrencyView struct {
	Code        string  `json:"code"`
	Symbol      string  `json:"symbol"`
	RatePerUSD  float64 `json:"rate_per_usd"`
	TotalNAV    float64 `json:"total_nav"`
	CashValue   float64 `json:"cash_value"`
	FXShock5Pct float64 `json:"fx_shock_5pct_impact"`
}

func ComputeFXExposure(pf PortfolioSummary) []FXCurrencyView {
	nav := pf.TotalAssets
	if nav <= 0 {
		nav = pf.MarketValue + pf.Cash
	}
	specs := []struct {
		code, sym string
		rate      float64
	}{
		{"USD", "$", 1.0},
		{"CNY", "¥", 7.24},
		{"HKD", "HK$", 7.78},
		{"JPY", "JP¥", 152.5},
		{"EUR", "€", 0.92},
	}
	out := make([]FXCurrencyView, 0, len(specs))
	for _, sp := range specs {
		conv := math.Round(nav*sp.rate*100) / 100
		shock := 0.0
		if sp.code != "USD" {
			shock = math.Round(conv*0.05*100) / 100
		}
		out = append(out, FXCurrencyView{
			Code:        sp.code,
			Symbol:      sp.sym,
			RatePerUSD:  sp.rate,
			TotalNAV:    conv,
			CashValue:   math.Round(pf.Cash*sp.rate*100) / 100,
			FXShock5Pct: shock,
		})
	}
	return out
}

// --- 6. Sanitized Read-Only Share Card (Zero Dollar Amounts!) ---

type ShareCardWeight struct {
	Name      string  `json:"name"`
	WeightPct float64 `json:"weight_pct"`
	ReturnPct float64 `json:"return_pct,omitempty"`
}

type SharePerformanceCard struct {
	GeneratedAt      string            `json:"generated_at"`
	Range            string            `json:"range"`
	TWRPct           float64           `json:"twr_pct"`
	AlphaPct         *float64          `json:"alpha_pct,omitempty"`
	BenchmarkSymbol  string            `json:"benchmark_symbol"`
	MaxDrawdownPct   float64           `json:"max_drawdown_pct"`
	WinRatePct       float64           `json:"win_rate_pct"`
	AnnualizedVolPct float64           `json:"annualized_vol_pct"`
	HoldingCount     int               `json:"holding_count"`
	CashRatioPct     float64           `json:"cash_ratio_pct"`
	TopHoldings      []ShareCardWeight `json:"top_holdings"`
	TopSectors       []ShareCardWeight `json:"top_sectors"`
	PrivacyNote      string            `json:"privacy_note"`
}

func BuildShareCard(pf PortfolioSummary, metrics *EquityMetrics, rangeKey string) SharePerformanceCard {
	nav := pf.TotalAssets
	if nav <= 0 {
		nav = pf.MarketValue + pf.Cash
	}
	cashRatio := 0.0
	if nav > 0 {
		cashRatio = math.Round((pf.Cash/nav)*10000) / 100
	}

	posCopy := append([]AggregatedPosition(nil), pf.Positions...)
	sort.Slice(posCopy, func(i, j int) bool { return positionWeightVal(posCopy[i]) > positionWeightVal(posCopy[j]) })
	topHoldings := make([]ShareCardWeight, 0, 6)
	secMap := map[string]float64{}
	for idx, p := range posCopy {
		w := positionWeightVal(p)
		sec := positionSector(p)
		if strings.TrimSpace(sec) == "" {
			sec = "其他 / ETF"
		}
		secMap[sec] += w
		if idx < 6 {
			ret := 0.0
			if p.UnrealizedPct != nil {
				ret = *p.UnrealizedPct
			}
			topHoldings = append(topHoldings, ShareCardWeight{
				Name:      p.Symbol,
				WeightPct: math.Round(w*100) / 100,
				ReturnPct: math.Round(ret*100) / 100,
			})
		}
	}
	topSectors := make([]ShareCardWeight, 0, len(secMap))
	for k, v := range secMap {
		topSectors = append(topSectors, ShareCardWeight{Name: k, WeightPct: math.Round(v*100) / 100})
	}
	sort.Slice(topSectors, func(i, j int) bool { return topSectors[i].WeightPct > topSectors[j].WeightPct })
	if len(topSectors) > 5 {
		topSectors = topSectors[:5]
	}

	card := SharePerformanceCard{
		GeneratedAt:     time.Now().UTC().Format(time.RFC3339),
		Range:           rangeKey,
		BenchmarkSymbol: "SPY",
		HoldingCount:    len(pf.Positions),
		CashRatioPct:    cashRatio,
		TopHoldings:     topHoldings,
		TopSectors:      topSectors,
		PrivacyNote:     "已严格脱敏：仅包含百分比收益、风险指标与权重结构，不含任何绝对金额、股数或券商账号。",
	}
	if metrics != nil {
		card.TWRPct = metrics.TWRPct
		card.AlphaPct = metrics.AlphaPct
		if metrics.BenchmarkSymbol != "" {
			card.BenchmarkSymbol = metrics.BenchmarkSymbol
		}
		card.MaxDrawdownPct = metrics.MaxDrawdownPct
		if metrics.WinRatePct != nil {
			card.WinRatePct = *metrics.WinRatePct
		}
		if metrics.AnnualizedVolatility != nil {
			card.AnnualizedVolPct = *metrics.AnnualizedVolatility
		}
	}
	return card
}
