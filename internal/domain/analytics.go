package domain

import (
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/shopspring/decimal"
)

// DefaultRiskFreeRate is the baseline US 3M T-Bill annual risk-free rate (4.25%).
const DefaultRiskFreeRate = 0.0425

var (
	usEasternOnce sync.Once
	usEasternLoc  *time.Location
)

func getUSEasternLoc() *time.Location {
	usEasternOnce.Do(func() {
		loc, err := time.LoadLocation("America/New_York")
		if err != nil {
			loc = time.FixedZone("America/New_York", -5*3600)
		}
		usEasternLoc = loc
	})
	return usEasternLoc
}

// BuildPortfolioSummary aggregates physical per-(account_id, symbol) positions into
// the authoritative PortfolioSummary read-model (used identically by Live and Demo modes!).
func BuildPortfolioSummary(
	rawPositions []AccountPosition,
	quotes map[string]Quote,
	fundamentals map[string]FundamentalData,
	cash CashSummary,
) PortfolioSummary {
	type grp struct {
		symbol      string
		assetType   string
		description string
		currency    string
		rows        []AccountPosition
		totalQty    decimal.Decimal
		totalCost   decimal.Decimal
		latestChg   time.Time
		latestVer   time.Time
	}

	bySym := map[string]*grp{}
	accountSet := map[string]struct{}{}
	for acct := range cash.ByAccount {
		if strings.TrimSpace(acct) != "" {
			accountSet[acct] = struct{}{}
		}
	}

	for _, r := range rawPositions {
		if r.Quantity.LessThanOrEqual(Zero) {
			continue
		}
		sym := strings.ToUpper(strings.TrimSpace(r.Symbol))
		if sym == "" {
			continue
		}
		acctLabel := strings.TrimSpace(r.AccountLabel)
		if acctLabel == "" {
			acctLabel = r.AccountID
		}
		if acctLabel != "" {
			accountSet[acctLabel] = struct{}{}
		}
		g, ok := bySym[sym]
		if !ok {
			g = &grp{
				symbol:      sym,
				assetType:   r.AssetType,
				description: r.Description,
				currency:    r.Currency,
				latestChg:   r.PositionChangedAt,
				latestVer:   r.LastVerifiedAt,
			}
			bySym[sym] = g
		}
		g.rows = append(g.rows, r)
		g.totalQty = g.totalQty.Add(r.Quantity)
		g.totalCost = g.totalCost.Add(r.Quantity.Mul(r.AvgCost))
		if g.description == "" && r.Description != "" {
			g.description = r.Description
		}
		if g.assetType == "" && r.AssetType != "" {
			g.assetType = r.AssetType
		}
		if r.PositionChangedAt.After(g.latestChg) {
			g.latestChg = r.PositionChangedAt
		}
		if r.LastVerifiedAt.After(g.latestVer) {
			g.latestVer = r.LastVerifiedAt
		}
	}

	positions := make([]AggregatedPosition, 0, len(bySym))
	totalMV := Zero
	totalCost := Zero
	pricedCost := Zero
	totalDayChange := Zero
	totalAnnualDiv := Zero
	pricedAnnualDiv := Zero
	pricedCount := 0
	betaWeightSum := 0.0
	betaValSum := 0.0

	for _, g := range bySym {
		q, hasQ := quotes[g.symbol]
		f, hasF := fundamentals[g.symbol]

		qty := Q4(g.totalQty)
		avgCost := Zero
		if qty.GreaterThan(Zero) {
			avgCost = Q4(g.totalCost.Div(qty))
		}
		cb := Q2(g.totalCost)
		totalCost = totalCost.Add(cb)

		sort.Slice(g.rows, func(i, j int) bool {
			li := g.rows[i].AccountLabel
			if li == "" {
				li = g.rows[i].AccountID
			}
			lj := g.rows[j].AccountLabel
			if lj == "" {
				lj = g.rows[j].AccountID
			}
			return li < lj
		})

		acctNames := make([]string, 0, len(g.rows))
		brokerSet := make([]string, 0, len(g.rows))
		lots := make([]PositionLot, 0, len(g.rows))
		for _, r := range g.rows {
			lbl := r.AccountLabel
			if lbl == "" {
				lbl = r.AccountID
			}
			brk := strings.ToLower(strings.TrimSpace(r.Broker))
			if brk == "" {
				brk = "schwab"
			}
			acctNames = append(acctNames, lbl)
			brokerSet = append(brokerSet, brk)
			lotCB := Q2(r.Quantity.Mul(r.AvgCost))
			var lotMV *float64
			if hasQ && q.LastPrice != nil {
				mv := Q2(r.Quantity.Mul(*q.LastPrice))
				lotMV = Float64Ptr(&mv, 2)
			}
			sharePct := 0.0
			if qty.GreaterThan(Zero) {
				sharePct = Float64(r.Quantity.Div(qty).Mul(Hundred), 2)
			}
			lots = append(lots, PositionLot{
				AccountID:    r.AccountID,
				Broker:       brk,
				Account:      lbl,
				Quantity:     Float64(r.Quantity, 4),
				QuantityText: FmtQty(r.Quantity),
				AvgCost:      Float64(r.AvgCost, 4),
				CostBasis:    Float64(lotCB, 2),
				MarketValue:  lotMV,
				SharePct:     sharePct,
			})
		}

		fundMap := map[string]any{}
		if hasQ {
			for k, v := range q.Metrics {
				fundMap[k] = v
			}
		}
		if hasF {
			if f.Sector != "" {
				fundMap["sector"] = f.Sector
			}
			if f.Industry != "" {
				fundMap["industry"] = f.Industry
			}
			if len(f.Plates) > 0 {
				fundMap["plates"] = f.Plates
			}
			fundMap["div_ps_ttm"] = f.DivPsTTM
			fundMap["div_count"] = f.DivCount
			if len(f.DivHistory) > 0 {
				fundMap["div_history"] = f.DivHistory
			}
			if f.LastEx != "" {
				fundMap["last_ex"] = f.LastEx
			}
			if f.NextEx != "" {
				fundMap["next_ex"] = f.NextEx
			}
			fundMap["next_ps"] = f.NextPs
			fundMap["estimated_next_ps"] = f.EstimatedNextPs
			if len(f.Holdings) > 0 {
				fundMap["holdings"] = f.Holdings
			}
			if len(f.ETFDist) > 0 {
				fundMap["etf_dist"] = f.ETFDist
			}
			if len(f.Splits) > 0 {
				fundMap["splits"] = f.Splits
			}
			if len(f.Buybacks) > 0 {
				fundMap["buybacks"] = f.Buybacks
			}
			if f.Style != "" {
				fundMap["style"] = f.Style
				fundMap["style_code"] = f.StyleCode
				fundMap["style_size"] = f.StyleSize
				fundMap["style_tone"] = f.StyleTone
			}
		}

		var lastPricePtr, prevClosePtr, mvPtr, plPtr, plPctPtr, dayChgPtr, dayChgPctPtr, divYieldPtr *float64
		var mvDec decimal.Decimal
		isPriced := hasQ && q.LastPrice != nil && q.LastPrice.GreaterThan(Zero)
		if isPriced {
			pricedCount++
			pricedCost = pricedCost.Add(cb)
			places := int32(2)
			if q.LastPrice.LessThan(decimal.NewFromInt(1)) {
				places = 4
			}
			lastPricePtr = Float64Ptr(q.LastPrice, places)
			mvDec = Q2(qty.Mul(*q.LastPrice))
			totalMV = totalMV.Add(mvDec)
			mvPtr = Float64Ptr(&mvDec, 2)

			if bVal, ok := ParseDecimal(fundMap["beta"]); ok {
				bf := Float64(bVal, 3)
				mvF := Float64(mvDec, 2)
				if bf > -5 && bf < 5 && mvF > 0 {
					betaWeightSum += mvF
					betaValSum += mvF * bf
				}
			}

			pl := Q2(mvDec.Sub(cb))
			plPtr = Float64Ptr(&pl, 2)
			if cb.GreaterThan(Zero) {
				pct := pl.Div(cb).Mul(Hundred)
				plPctPtr = Float64Ptr(&pct, 2)
			}

			if q.PrevClose != nil && q.PrevClose.GreaterThan(Zero) {
				prevPlaces := int32(2)
				if q.PrevClose.LessThan(decimal.NewFromInt(1)) {
					prevPlaces = 4
				}
				prevClosePtr = Float64Ptr(q.PrevClose, prevPlaces)
				dc := Q2(q.LastPrice.Sub(*q.PrevClose).Mul(qty))
				totalDayChange = totalDayChange.Add(dc)
				dayChgPtr = Float64Ptr(&dc, 2)
				dcPct := q.LastPrice.Sub(*q.PrevClose).Div(*q.PrevClose).Mul(Hundred)
				dayChgPctPtr = Float64Ptr(&dcPct, 2)
			}
		}

		momentum := ComputeMomentumMap(lastPricePtr, dayChgPctPtr, fundMap)

		divPsTTM := Zero
		if hasF && f.DivPsTTM > 0 {
			divPsTTM = decimal.NewFromFloat(f.DivPsTTM)
		} else if rawDiv, ok := fundMap["div"]; ok {
			divPsTTM = D(rawDiv)
		}
		annualDiv := Q2(divPsTTM.Mul(qty))
		totalAnnualDiv = totalAnnualDiv.Add(annualDiv)
		if isPriced {
			pricedAnnualDiv = pricedAnnualDiv.Add(annualDiv)
		}
		if isPriced && q.LastPrice.GreaterThan(Zero) && divPsTTM.GreaterThan(Zero) {
			dy := divPsTTM.Div(*q.LastPrice).Mul(Hundred)
			divYieldPtr = Float64Ptr(&dy, 2)
		} else if rawDivY, ok := fundMap["divy"]; ok {
			dy := D(rawDivY)
			if dy.GreaterThan(Zero) {
				divYieldPtr = Float64Ptr(&dy, 2)
			}
		}

		desc := g.description
		if desc == "" && hasQ && q.Name != "" {
			desc = q.Name
		}

		positions = append(positions, AggregatedPosition{
			Symbol:         g.symbol,
			AssetType:      defaultStr(g.assetType, "EQUITY"),
			Description:    desc,
			CNName:         q.CNName,
			Currency:       defaultStr(g.currency, "USD"),
			Account:        strings.Join(uniqueStrings(acctNames), "+"),
			Brokers:        uniqueStrings(brokerSet),
			Quantity:       Float64(qty, 4),
			QuantityText:   FmtQty(qty),
			AvgCost:        Float64(avgCost, 4),
			CostBasis:      Float64(cb, 2),
			LastPrice:      lastPricePtr,
			PrevClose:      prevClosePtr,
			MarketValue:    mvPtr,
			UnrealizedPL:   plPtr,
			UnrealizedPct:  plPctPtr,
			DayChange:      dayChgPtr,
			DayChangePct:   dayChgPctPtr,
			Weight:         nil,
			AnnualDividend: Float64(annualDiv, 2),
			DividendYield:  divYieldPtr,
			Momentum:       momentum,
			QuoteSource:    q.Source,
			QuoteAsOf:      q.AsOf,
			QuoteError:     q.Error,
			PositionAsOf:   formatTimeISO(g.latestChg),
			LastVerifiedAt: formatTimeISO(g.latestVer),
			Lots:           lots,
			Fund:           fundMap,
		})
	}

	sort.Slice(positions, func(i, j int) bool {
		mvi, mvj := -1.0, -1.0
		if positions[i].MarketValue != nil {
			mvi = *positions[i].MarketValue
		}
		if positions[j].MarketValue != nil {
			mvj = *positions[j].MarketValue
		}
		if mvi != mvj {
			return mvi > mvj
		}
		if positions[i].CostBasis != positions[j].CostBasis {
			return positions[i].CostBasis > positions[j].CostBasis
		}
		return positions[i].Symbol < positions[j].Symbol
	})

	top5 := 0.0
	if totalMV.GreaterThan(Zero) {
		for i := range positions {
			if positions[i].MarketValue != nil {
				mvD := decimal.NewFromFloat(*positions[i].MarketValue)
				w := mvD.Div(totalMV).Mul(Hundred)
				wf := Float64(w, 2)
				positions[i].Weight = &wf
				if i < 5 {
					top5 += wf
				}
			}
		}
	}

	var totalPLPtr, totalPLPctPtr, dayChgPctPtr, betaPtr *float64
	if pricedCount > 0 {
		pl := Q2(totalMV.Sub(pricedCost))
		totalPLPtr = Float64Ptr(&pl, 2)
		if pricedCost.GreaterThan(Zero) {
			pct := pl.Div(pricedCost).Mul(Hundred)
			totalPLPctPtr = Float64Ptr(&pct, 2)
		}
		prevTotalMV := totalMV.Sub(totalDayChange)
		if prevTotalMV.GreaterThan(Zero) {
			dcp := totalDayChange.Div(prevTotalMV).Mul(Hundred)
			dayChgPctPtr = Float64Ptr(&dcp, 2)
		}
	}
	if betaWeightSum > 0 {
		b := math.Round((betaValSum/betaWeightSum)*100) / 100
		betaPtr = &b
	}

	cashDec := Q2(decimal.NewFromFloat(cash.Total))
	totalAssets := Q2(totalMV.Add(cashDec))
	portfolioYield := 0.0
	if totalMV.GreaterThan(Zero) && pricedAnnualDiv.GreaterThan(Zero) {
		portfolioYield = Float64(pricedAnnualDiv.Div(totalMV).Mul(Hundred), 2)
	}
	monthlyDiv := 0.0
	if totalAnnualDiv.GreaterThan(Zero) {
		monthlyDiv = Float64(totalAnnualDiv.Div(decimal.NewFromInt(12)), 2)
	}
	coverage := 1.0
	if len(positions) > 0 {
		countCov := float64(pricedCount) / float64(len(positions))
		coverage = countCov
		if totalCost.GreaterThan(Zero) {
			costCov, _ := pricedCost.Div(totalCost).Float64()
			if costCov < coverage {
				coverage = costCov
			}
		}
		coverage = math.Round(coverage*10000) / 10000
	}

	accounts := make([]string, 0, len(accountSet))
	for a := range accountSet {
		accounts = append(accounts, a)
	}
	sort.Strings(accounts)

	return PortfolioSummary{
		Count:             len(positions),
		PricedCount:       pricedCount,
		CoverageRatio:     coverage,
		MarketValue:       Float64(totalMV, 2),
		CostBasis:         Float64(totalCost, 2),
		PricedCostBasis:   Float64(pricedCost, 2),
		UnrealizedPL:      totalPLPtr,
		UnrealizedPct:     totalPLPctPtr,
		DayChange:         Float64(totalDayChange, 2),
		DayChangePct:      dayChgPctPtr,
		Cash:              Float64(cashDec, 2),
		CashDetail:        cash,
		TotalAssets:       Float64(totalAssets, 2),
		AnnualDividend:    Float64(totalAnnualDiv, 2),
		PortfolioYield:    portfolioYield,
		MonthlyDividend:   monthlyDiv,
		Top5Concentration: math.Round(top5*100) / 100,
		PortfolioBeta:     betaPtr,
		Accounts:          accounts,
		Positions:         positions,
	}
}

// ComputeMomentumMap extracts multi-period return percentages (1D, 5D, 20D, 60D, YTD, 1Y)
// directly from Quote.Metrics historical reference closes (zero extra API calls!).
func ComputeMomentumMap(lastPrice, dayChgPct *float64, metrics map[string]any) map[string]float64 {
	out := map[string]float64{}
	if dayChgPct != nil {
		out["d1"] = *dayChgPct
	}
	if metrics == nil {
		return out
	}
	// Precomputed change rates take precedence if present
	for dst, metricKey := range map[string]string{
		"d5":  "chg_5d",
		"d20": "chg_20d",
		"d60": "chg_60d",
		"ytd": "chg_ytd",
		"y1":  "chg_1y",
	} {
		if d, ok := ParseDecimal(metrics[metricKey]); ok {
			out[dst] = Float64(d, 2)
		}
	}
	if lastPrice != nil && *lastPrice > 0 {
		for dst, closeKey := range map[string]string{
			"d5":  "c5d",
			"d20": "c20d",
			"d60": "c60d",
			"ytd": "cytd",
			"y1":  "c250d",
		} {
			if _, already := out[dst]; already {
				continue
			}
			if d, ok := ParseDecimal(metrics[closeKey]); ok && d.GreaterThan(Zero) {
				ref := Float64(d, 4)
				if ref > 0 {
					out[dst] = math.Round(((*lastPrice/ref)-1.0)*10000) / 100
				}
			}
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// ComputeEquityMetrics computes comprehensive risk & performance metrics for ANY range.
func ComputeEquityMetrics(rangeKey string, rows []EquitySnapshot) *EquityMetrics {
	return ComputeEquityMetricsWithBenchmark(rangeKey, rows, "", nil)
}

// ComputeEquityMetricsWithBenchmark computes performance & risk metrics and optionally aligns
// normalized benchmark performance (SPY/QQQ) to compute portfolio Alpha.
func ComputeEquityMetricsWithBenchmark(rangeKey string, rows []EquitySnapshot, benchSym string, benchBars []BenchmarkBar) *EquityMetrics {
	if len(rows) < 2 {
		return nil
	}
	valid := make([]EquitySnapshot, 0, len(rows))
	for _, r := range rows {
		if r.Total > 0 {
			valid = append(valid, r)
		}
	}
	if len(valid) < 2 {
		return nil
	}

	start := valid[0]
	end := valid[len(valid)-1]
	retAmt := math.Round((end.Total-start.Total)*100) / 100
	retPct := 0.0
	if start.Total > 0 {
		retPct = math.Round(((end.Total/start.Total)-1)*10000) / 100
	}

	daily := collapseDaily(valid)
	isIntradayRange := rangeKey == "1d" || rangeKey == "1w"
	series := daily
	if isIntradayRange || len(series) < 2 {
		series = valid
	}

	hasCashFlow := false
	for i := 1; i < len(series); i++ {
		if series[i].NetCashFlow != 0 {
			hasCashFlow = true
			break
		}
	}

	peak := series[0].Total
	if hasCashFlow {
		peak = 1.0
	}
	peakLabel := pointLabel(series[0])
	maxDD := 0.0
	ddPeakDay := peakLabel
	troughDay := peakLabel
	recoveredDay := ""
	inMaxDD := false

	underwater := make([]UnderwaterPt, 0, len(series))
	periodRets := make([]float64, 0, len(series)-1)
	twrFactor := 1.0
	winDays, loseDays := 0, 0
	var bestDay, worstDay *DayExtreme

	for i, pt := range series {
		lbl := pointLabel(pt)
		if i > 0 {
			prev := series[i-1]
			if prev.Total > 0 {
				cf := pt.NetCashFlow
				adjEnd := pt.Total - cf
				if adjEnd > 0 {
					r := (adjEnd / prev.Total) - 1.0
					twrFactor *= (1.0 + r)
					rPct := r * 100.0
					amt := pt.Total - prev.Total - cf
					if math.Abs(rPct) > 1e-6 {
						periodRets = append(periodRets, r)
						if r > 0 {
							winDays++
						} else if r < 0 {
							loseDays++
						}
					}
					if bestDay == nil || rPct > bestDay.Pct {
						bestDay = &DayExtreme{Day: lbl, Pct: math.Round(rPct*100) / 100, Amt: math.Round(amt*100) / 100}
					}
					if worstDay == nil || rPct < worstDay.Pct {
						worstDay = &DayExtreme{Day: lbl, Pct: math.Round(rPct*100) / 100, Amt: math.Round(amt*100) / 100}
					}
				}
			}
		}

		ddVal := pt.Total
		if hasCashFlow {
			ddVal = math.Max(0, twrFactor)
		}
		if ddVal > peak {
			if inMaxDD && recoveredDay == "" {
				recoveredDay = lbl
			}
			peak = ddVal
			peakLabel = lbl
		}
		dd := 0.0
		if peak > 0 {
			dd = ((ddVal / peak) - 1.0) * 100.0
		}
		underwater = append(underwater, UnderwaterPt{
			Day: lbl,
			Pct: math.Round(dd*100) / 100,
		})
		if dd < maxDD {
			maxDD = dd
			ddPeakDay = peakLabel
			troughDay = lbl
			recoveredDay = ""
			inMaxDD = true
		}
	}

	curDD := 0.0
	if len(underwater) > 0 {
		curDD = underwater[len(underwater)-1].Pct
	}

	const riskFreeAnnual = DefaultRiskFreeRate
	periodsPerYear := 252.0
	if rangeKey == "1d" {
		periodsPerYear = 252.0 * 39.0
	} else if rangeKey == "1w" {
		periodsPerYear = 252.0 * 6.5
	}

	var volPtr, sharpePtr, sortinoPtr *float64
	if len(periodRets) >= 2 {
		mean := 0.0
		for _, r := range periodRets {
			mean += r
		}
		mean /= float64(len(periodRets))
		variance := 0.0
		downsideSq := 0.0
		rfPerPeriod := riskFreeAnnual / periodsPerYear
		for _, r := range periodRets {
			diff := r - mean
			variance += diff * diff
			if excess := r - rfPerPeriod; excess < 0 {
				downsideSq += excess * excess
			}
		}
		variance /= float64(len(periodRets) - 1)
		scale := math.Sqrt(periodsPerYear)
		annVol := math.Sqrt(variance) * scale
		if !math.IsNaN(annVol) && !math.IsInf(annVol, 0) {
			v := math.Round(annVol*10000) / 100
			volPtr = &v
		}
		// Compute annualized Sharpe & Sortino only when enough samples & non-trivial vol (prevent NaN/Inf spikes)
		if len(periodRets) >= 5 && !isIntradayRange {
			annRet := mean * periodsPerYear
			if annVol > 1e-4 {
				sh := (annRet - riskFreeAnnual) / annVol
				if !math.IsNaN(sh) && !math.IsInf(sh, 0) && math.Abs(sh) <= 25 {
					sr := math.Round(sh*100) / 100
					sharpePtr = &sr
				}
			}
			downsideDev := math.Sqrt(downsideSq/float64(len(periodRets))) * scale
			if downsideDev > 1e-4 {
				so := (annRet - riskFreeAnnual) / downsideDev
				if !math.IsNaN(so) && !math.IsInf(so, 0) && math.Abs(so) <= 35 {
					sr := math.Round(so*100) / 100
					sortinoPtr = &sr
				}
			}
		}
	}

	var winRatePtr *float64
	if winDays+loseDays > 0 {
		wr := math.Round((float64(winDays)/float64(winDays+loseDays))*10000) / 100
		winRatePtr = &wr
	}

	monthly := computeMonthlyReturns(daily)
	twrPct := math.Round((twrFactor-1.0)*10000) / 100
	mwrPct := computeMoneyWeightedReturnPct(series)

	var benchRetPtr, alphaPtr *float64
	var benchSeries []BenchmarkSeriesPt
	if benchSym != "" && len(benchBars) >= 2 {
		benchSeries, benchRetPtr = alignBenchmark(series, benchBars, start.Total)
		if benchRetPtr != nil {
			a := math.Round((twrPct-*benchRetPtr)*100) / 100
			alphaPtr = &a
		}
	}

	return &EquityMetrics{
		Range:                rangeKey,
		StartTotal:           math.Round(start.Total*100) / 100,
		EndTotal:             math.Round(end.Total*100) / 100,
		TotalReturnAmt:       retAmt,
		TotalReturnPct:       retPct,
		TWRPct:               twrPct,
		MWRPct:               mwrPct,
		MaxDrawdownPct:       math.Round(maxDD*100) / 100,
		CurrentDrawdownPct:   math.Round(curDD*100) / 100,
		PeakDay:              ddPeakDay,
		TroughDay:            troughDay,
		RecoveredDay:         recoveredDay,
		AnnualizedVolatility: volPtr,
		SharpeRatio:          sharpePtr,
		SortinoRatio:         sortinoPtr,
		RiskFreeRatePct:      riskFreeAnnual * 100,
		WinRatePct:           winRatePtr,
		WinningDays:          winDays,
		LosingDays:           loseDays,
		BestDay:              bestDay,
		WorstDay:             worstDay,
		Underwater:           underwater,
		Monthly:              monthly,
		BenchmarkSymbol:      benchSym,
		BenchmarkReturnPct:   benchRetPtr,
		AlphaPct:             alphaPtr,
		BenchmarkSeries:      benchSeries,
	}
}

// computeMoneyWeightedReturnPct computes the cashflow-aware Money-Weighted Return (%) over the series.
// Uses Modified Dietz for clean period-comparable MWR that aligns directly with TWRPct over the same range,
// without distorted annualization spikes on short windows.
func computeMoneyWeightedReturnPct(series []EquitySnapshot) *float64 {
	if len(series) < 2 || series[0].Total <= 0 {
		return nil
	}
	v0 := series[0].Total
	v1 := series[len(series)-1].Total
	n := len(series) - 1

	useTS := series[0].Timestamp > 0 && series[n].Timestamp > series[0].Timestamp
	if useTS {
		for i := 1; i < n; i++ {
			if series[i].Timestamp <= 0 {
				useTS = false
				break
			}
		}
	}
	var startDay, endDay time.Time
	useDay := false
	if !useTS {
		if ts0, ok0 := ParseDate(series[0].Day); ok0 {
			if tsn, okn := ParseDate(series[n].Day); okn && tsn.After(ts0) {
				startDay, endDay = ts0, tsn
				useDay = true
			}
		}
	}

	totalCF := 0.0
	weightedCF := 0.0
	for i := 1; i <= n; i++ {
		cf := series[i].NetCashFlow
		if cf == 0 {
			continue
		}
		totalCF += cf
		// Time weight = remaining fraction of the period after cashflow occurs.
		w := float64(n-i) / float64(n)
		if useTS {
			w = float64(series[n].Timestamp-series[i].Timestamp) / float64(series[n].Timestamp-series[0].Timestamp)
		} else if useDay {
			if ti, ok := ParseDate(series[i].Day); ok {
				w = endDay.Sub(ti).Seconds() / endDay.Sub(startDay).Seconds()
			}
		}
		if w < 0 {
			w = 0
		} else if w > 1 {
			w = 1
		}
		weightedCF += w * cf
	}
	denom := v0 + weightedCF
	if denom <= 1e-6 {
		return nil
	}
	mwr := ((v1 - v0 - totalCF) / denom) * 100.0
	if math.IsNaN(mwr) || math.IsInf(mwr, 0) {
		return nil
	}
	res := math.Round(mwr*100) / 100
	return &res
}

func alignBenchmark(series []EquitySnapshot, bars []BenchmarkBar, basePort float64) ([]BenchmarkSeriesPt, *float64) {
	if len(series) < 2 || len(bars) < 2 || basePort <= 0 {
		return nil, nil
	}
	sortedBars := make([]BenchmarkBar, 0, len(bars))
	for _, b := range bars {
		if b.Close > 0 {
			sortedBars = append(sortedBars, b)
		}
	}
	if len(sortedBars) < 2 {
		return nil, nil
	}

	// Detect intraday benchmark bars (extended/regular/overnight 5m/30m bars with timestamps)
	// and intraday equity snapshots so we align 1:1 by exact Unix timestamp instead of collapsing to dates.
	hasIntradayBars := false
	hasIntradaySeries := false
	seenDay := map[string]bool{}
	for _, b := range sortedBars {
		if b.Granularity == "intraday" && b.Timestamp > 0 {
			hasIntradayBars = true
			break
		}
		if b.Timestamp > 0 && len(b.BarDate) >= 10 {
			d := b.BarDate[:10]
			if seenDay[d] {
				hasIntradayBars = true
				break
			}
			seenDay[d] = true
		}
	}
	for _, s := range series {
		if s.Granularity == "intraday" && s.Timestamp > 0 {
			hasIntradaySeries = true
			break
		}
	}

	if hasIntradayBars && series[0].Timestamp > 0 && series[len(series)-1].Timestamp > 0 && (hasIntradaySeries || len(series) > len(seenDay)) {
		sort.Slice(sortedBars, func(i, j int) bool {
			if sortedBars[i].Timestamp != sortedBars[j].Timestamp {
				return sortedBars[i].Timestamp < sortedBars[j].Timestamp
			}
			return sortedBars[i].BarDate < sortedBars[j].BarDate
		})
		findByTS := func(ts int64) float64 {
			if ts <= 0 {
				return sortedBars[0].Close
			}
			// Latest bar with Timestamp <= ts
			idx := sort.Search(len(sortedBars), func(i int) bool {
				return sortedBars[i].Timestamp > ts
			}) - 1
			if idx < 0 {
				return sortedBars[0].Close
			}
			return sortedBars[idx].Close
		}
		baseBench := findByTS(series[0].Timestamp)
		if baseBench <= 0 {
			return nil, nil
		}
		pts := make([]BenchmarkSeriesPt, 0, len(series))
		twr := 1.0
		for i, s := range series {
			if i > 0 && series[i-1].Total > 0 {
				if adjEnd := s.Total - s.NetCashFlow; adjEnd > 0 {
					twr *= adjEnd / series[i-1].Total
				}
			}
			bc := findByTS(s.Timestamp)
			if bc <= 0 {
				bc = baseBench
			}
			bPct := math.Round(((bc/baseBench)-1.0)*10000) / 100
			pPct := math.Round((twr-1.0)*10000) / 100
			pts = append(pts, BenchmarkSeriesPt{
				Day:          pointLabel(s),
				PortfolioPct: pPct,
				BenchmarkPct: bPct,
			})
		}
		lastBench := pts[len(pts)-1].BenchmarkPct
		return pts, &lastBench
	}

	sort.Slice(sortedBars, func(i, j int) bool {
		if sortedBars[i].BarDate != sortedBars[j].BarDate {
			return sortedBars[i].BarDate < sortedBars[j].BarDate
		}
		return sortedBars[i].Timestamp < sortedBars[j].Timestamp
	})

	barByDay := make(map[string]float64, len(sortedBars))
	validBars := make([]BenchmarkBar, 0, len(sortedBars))
	for _, b := range sortedBars {
		if b.Close > 0 {
			validBars = append(validBars, b)
			if len(b.BarDate) >= 10 {
				barByDay[b.BarDate[:10]] = b.Close
			}
		}
	}

	findClose := func(usDay string) (float64, bool) {
		if len(usDay) >= 10 {
			if c, ok := barByDay[usDay[:10]]; ok {
				return c, true
			}
		}
		if len(validBars) == 0 {
			return 0, false
		}
		// validBars is sorted ascending by BarDate; find first index where BarDate > usDay.
		idx := sort.Search(len(validBars), func(i int) bool {
			return validBars[i].BarDate > usDay
		})
		if idx > 0 {
			return validBars[idx-1].Close, true
		}
		return validBars[0].Close, true
	}

	baseBench, ok := findClose(snapshotUSTradingDay(series[0]))
	if !ok || baseBench <= 0 {
		return nil, nil
	}

	// Fallback only when intraday benchmark bars are unavailable and series spans a single day.
	singleDay := series[0].Day != "" && series[0].Day == series[len(series)-1].Day
	var singleDayEndBench float64
	if singleDay && len(sortedBars) >= 2 {
		lastBar := sortedBars[len(sortedBars)-1]
		prevBar := sortedBars[len(sortedBars)-2]
		if prevBar.Close > 0 && lastBar.Close > 0 {
			baseBench = prevBar.Close
			singleDayEndBench = lastBar.Close
		}
	}

	pts := make([]BenchmarkSeriesPt, 0, len(series))
	twr := 1.0
	for i, s := range series {
		if i > 0 && series[i-1].Total > 0 {
			if adjEnd := s.Total - s.NetCashFlow; adjEnd > 0 {
				twr *= adjEnd / series[i-1].Total
			}
		}
		var bc float64
		if singleDay && singleDayEndBench > 0 && len(series) > 1 {
			ratio := float64(i) / float64(len(series)-1)
			bc = baseBench + (singleDayEndBench-baseBench)*ratio
		} else {
			var found bool
			bc, found = findClose(snapshotUSTradingDay(s))
			if !found {
				bc = baseBench
			}
		}
		bPct := math.Round(((bc/baseBench)-1.0)*10000) / 100
		pPct := math.Round((twr-1.0)*10000) / 100
		pts = append(pts, BenchmarkSeriesPt{
			Day:          pointLabel(s),
			PortfolioPct: pPct,
			BenchmarkPct: bPct,
		})
	}
	lastBench := pts[len(pts)-1].BenchmarkPct
	return pts, &lastBench
}

// snapshotUSTradingDay maps an equity snapshot to its corresponding US Eastern trading date
// so display-timezone daily snapshots (e.g. Asia/Shanghai 08:00 BJ = previous US day 19:00 ET)
// align with the exact US market close already reflected in the portfolio instead of looking ahead 1 day.
// Overnight snapshots (20:00–23:59 ET) map to the next calendar trading date to match live overnight benchmark bars.
func snapshotUSTradingDay(s EquitySnapshot) string {
	if s.Timestamp > 0 {
		tET := time.Unix(s.Timestamp, 0).In(getUSEasternLoc())
		if tET.Hour() >= 20 {
			return tET.AddDate(0, 0, 1).Format("2006-01-02")
		}
		return tET.Format("2006-01-02")
	}
	if len(s.Day) >= 10 {
		return s.Day[:10]
	}
	return s.Day
}

func collapseDaily(rows []EquitySnapshot) []EquitySnapshot {
	byDay := map[string]EquitySnapshot{}
	order := make([]string, 0)
	for _, r := range rows {
		d := r.Day
		if d == "" && r.Timestamp > 0 {
			d = time.Unix(r.Timestamp, 0).UTC().Format("2006-01-02")
		}
		if len(d) >= 10 {
			d = d[:10]
		}
		if d == "" {
			continue
		}
		if prev, exists := byDay[d]; exists {
			r.NetCashFlow += prev.NetCashFlow
		} else {
			order = append(order, d)
		}
		r.Day = d
		byDay[d] = r
	}
	sort.Strings(order)
	out := make([]EquitySnapshot, 0, len(order))
	for _, d := range order {
		out = append(out, byDay[d])
	}
	return out
}

func computeMonthlyReturns(daily []EquitySnapshot) []MonthlyReturn {
	if len(daily) < 2 {
		return []MonthlyReturn{}
	}
	type bucket struct {
		month  string
		factor float64
		count  int
	}
	buckets := make([]*bucket, 0)
	idx := map[string]*bucket{}
	var prevEnd float64
	for _, pt := range daily {
		if len(pt.Day) < 7 || pt.Total <= 0 {
			continue
		}
		m := pt.Day[:7]
		b, ok := idx[m]
		if !ok {
			b = &bucket{month: m, factor: 1.0}
			idx[m] = b
			buckets = append(buckets, b)
		}
		if prevEnd > 0 {
			adjEnd := pt.Total - pt.NetCashFlow
			if adjEnd > 0 {
				b.factor *= (adjEnd / prevEnd)
				b.count++
			}
		}
		prevEnd = pt.Total
	}
	out := make([]MonthlyReturn, 0, len(buckets))
	for _, b := range buckets {
		if b.count > 0 {
			pct := math.Round((b.factor-1.0)*10000) / 100
			out = append(out, MonthlyReturn{Month: b.month, Pct: pct})
		}
	}
	return out
}

func pointLabel(pt EquitySnapshot) string {
	if pt.Granularity == "intraday" && pt.Timestamp > 0 {
		return time.Unix(pt.Timestamp, 0).UTC().Format("2006-01-02 15:04")
	}
	if pt.Day != "" {
		return pt.Day
	}
	if pt.Timestamp > 0 {
		return time.Unix(pt.Timestamp, 0).UTC().Format("2006-01-02 15:04")
	}
	return pt.BucketKey
}

func defaultStr(v, fallback string) string {
	if strings.TrimSpace(v) == "" {
		return fallback
	}
	return v
}

func uniqueStrings(in []string) []string {
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if _, ok := seen[s]; !ok {
			seen[s] = struct{}{}
			out = append(out, s)
		}
	}
	return out
}

func formatTimeISO(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}
