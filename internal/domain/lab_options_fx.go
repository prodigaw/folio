package domain

import (
	"math"
	"strings"
)

// --- Offline Black-Scholes Covered Call / Cash-Secured Put Yield Estimator ---
// Pure mathematical calculator only (no option quotes, chains, or option order routing).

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
	s := finiteOr(req.SpotPrice, 0)
	if s <= 0 {
		s = 100
	}
	k := finiteOr(req.Strike, 0)
	if k <= 0 {
		k = math.Round(s*1.05*100) / 100
	}
	dte := req.DTEDays
	if dte <= 0 {
		dte = 30
	}
	iv := finiteOr(req.IVPct, 0)
	if iv <= 0 {
		iv = 35
	}
	rf := finiteOr(req.RiskFree, 0)
	if rf <= 0 {
		rf = DefaultRiskFreeRate * 100
	}
	costBasisIn := finiteOr(req.CostBasis, 0)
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
	sellerTheta := finiteOr(-longTheta, 0)
	delta = finiteOr(delta, 0)
	assignProb = finiteOr(assignProb, 0)
	gamma := finiteOr(pdfD1/(s*sigma*sqrtT), 0)
	totalPrem := finiteOr(optPx*100.0*float64(contracts), 0)
	collateral = finiteOr(collateral, 0)
	breakeven = finiteOr(breakeven, 0)
	thetaTotal := finiteOr(sellerTheta*100.0*float64(contracts), 0)
	periodRet := 0.0
	if collateral > 0 {
		periodRet = finiteOr((totalPrem/collateral)*100.0, 0)
	}
	annYield := finiteOr(periodRet*(365.0/float64(dte)), 0)

	var incrementalMaxProfit, maxProfit, upsideCap float64
	var costBE *float64
	if strat == "COVERED_CALL" {
		upsideCap = k
		incrementalMaxProfit = finiteOr(((k-s)+optPx)*100.0*float64(contracts), 0)
		if costBasisIn > 0 {
			v := math.Round(math.Max(0, costBasisIn-optPx)*100) / 100
			costBE = &v
			maxProfit = finiteOr(((k-costBasisIn)+optPx)*100.0*float64(contracts), 0)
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

// --- Cross-Currency FX Attribution & Multi-Currency Conversion ---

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
