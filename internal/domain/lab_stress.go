package domain

import (
	"math"
	"sort"
	"strings"
)

// --- Stress Testing & Monte Carlo Risk Simulator ---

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

	type stressPos struct {
		symbol   string
		mv       float64
		beta     float64
		secClass int // 0=neutral, 1=tech/semi/comm, 2=defensive(util/staple/health)
	}
	classifyPos := func(p AggregatedPosition) stressPos {
		mv := 0.0
		if p.MarketValue != nil && *p.MarketValue > 0 {
			mv = *p.MarketValue
		}
		sec := strings.ToLower(positionSector(p))
		cls := 0
		if strings.Contains(sec, "tech") || strings.Contains(sec, "semi") || strings.Contains(sec, "comm") {
			cls = 1
		} else if strings.Contains(sec, "util") || strings.Contains(sec, "staple") || strings.Contains(sec, "health") {
			cls = 2
		}
		return stressPos{symbol: p.Symbol, mv: mv, beta: posBeta(p), secClass: cls}
	}
	shockFor := func(sp stressPos, sc rawScenario) float64 {
		mult := 1.0
		if sp.secClass == 1 {
			mult = sc.techMult
		} else if sp.secClass == 2 {
			mult = sc.defMult
		}
		return math.Max(-85.0, sc.spyShock*sp.beta*mult)
	}

	allStressPos := make([]stressPos, 0, len(pf.Positions))
	for _, p := range pf.Positions {
		if p.MarketValue != nil && *p.MarketValue > 0 {
			allStressPos = append(allStressPos, classifyPos(p))
		}
	}

	type marginStressAcct struct {
		maintReq float64
		equity   float64
		acctMV   float64
		acctCash float64
		pos      []stressPos
	}
	marginAccts := make([]marginStressAcct, 0, len(margins))
	for _, m := range margins {
		if m.MaintenanceReq <= 0 {
			continue
		}
		acctPf := FilterPortfolioByAccount(pf, m.AccountID)
		if acctPf.Count == 0 && m.AccountLabel != "" {
			acctPf = FilterPortfolioByAccount(pf, m.AccountLabel)
		}
		apList := make([]stressPos, 0, len(acctPf.Positions))
		for _, ap := range acctPf.Positions {
			if ap.MarketValue != nil && *ap.MarketValue > 0 {
				apList = append(apList, classifyPos(ap))
			}
		}
		marginAccts = append(marginAccts, marginStressAcct{
			maintReq: m.MaintenanceReq,
			equity:   m.Equity,
			acctMV:   acctPf.MarketValue,
			acctCash: acctPf.Cash,
			pos:      apList,
		})
	}

	scenarios := make([]StressScenario, 0, len(rawScenarios))
	for _, sc := range rawScenarios {
		totalDollarLoss := 0.0
		worstSym := ""
		worstPct := 0.0
		for _, sp := range allStressPos {
			symPct := shockFor(sp, sc)
			if symPct < worstPct {
				worstPct = symPct
				worstSym = sp.symbol
			}
			totalDollarLoss += sp.mv * (symPct / 100.0)
		}
		projNAV := math.Max(0, nav+totalDollarLoss)
		impPct := 0.0
		if nav > 0 {
			impPct = (totalDollarLoss / nav) * 100.0
		}
		mvFactor := 1.0
		if pf.MarketValue > 0 {
			mvFactor = math.Max(0, 1.0+(totalDollarLoss/pf.MarketValue))
		}
		marginRisk := totalMaint > 0 && projNAV < (totalMaint*mvFactor)*1.15
		if len(margins) > 0 {
			marginRisk = false
			for _, ma := range marginAccts {
				acctLoss := 0.0
				acctNAV := ma.equity
				acctFactor := mvFactor
				if len(ma.pos) > 0 {
					for _, ap := range ma.pos {
						acctLoss += ap.mv * (shockFor(ap, sc) / 100.0)
					}
					if ma.acctMV > 0 {
						acctFactor = math.Max(0, 1.0+(acctLoss/ma.acctMV))
					}
					if acctNAV <= 0 {
						acctNAV = ma.acctMV + ma.acctCash
					}
				} else if nav > 0 && acctNAV > 0 {
					acctLoss = totalDollarLoss * (acctNAV / nav)
				}
				acctProjNAV := math.Max(0, acctNAV+acctLoss)
				shockedMaint := ma.maintReq * acctFactor
				if acctProjNAV < shockedMaint*1.15 {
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
