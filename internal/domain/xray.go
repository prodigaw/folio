package domain

import (
	"math"
	"sort"
	"strings"
)

const (
	XRayMinPenetrationPct = 30.0
	XRayResidualThreshold = 0.005
)

type XRayViaSource struct {
	Fund   string  `json:"fund"`
	Amount float64 `json:"amount"`
	Pct    float64 `json:"pct"`
}

type XRayStock struct {
	Symbol    string             `json:"symbol"`
	Name      string             `json:"name"`
	Kind      string             `json:"kind"` // direct | via | mixed | asset | residual
	Sector    string             `json:"sector"`
	Direct    float64            `json:"direct"`
	Indirect  float64            `json:"indirect"`
	Total     float64            `json:"total"`
	WeightPct float64            `json:"weight_pct"`
	Via       []XRayViaSource    `json:"via"`
	ByAccount map[string]float64 `json:"by_account"`
}

type XRaySector struct {
	Sector    string  `json:"sector"`
	Amount    float64 `json:"amount"`
	WeightPct float64 `json:"weight_pct"`
}

type XRayFundSummary struct {
	Symbol          string       `json:"symbol"`
	Description     string       `json:"description"`
	MarketValue     float64      `json:"market_value"`
	WeightPct       float64      `json:"weight_pct"`
	Penetrated      bool         `json:"penetrated"`
	CoveragePct     float64      `json:"coverage_pct"`
	HoldingsCount   int          `json:"holdings_count"`
	HoldingsSource  string       `json:"holdings_source,omitempty"`
	HoldingsAsOf    string       `json:"holdings_as_of,omitempty"`
	TopHoldings     []ETFHolding `json:"top_holdings"`
	Style           string       `json:"style,omitempty"`
	ExpenseRatioPct *float64     `json:"expense_ratio_pct,omitempty"`
	AnnualFeeUSD    float64      `json:"annual_fee_usd,omitempty"`
	LowerFeeAlt     string       `json:"lower_fee_alt,omitempty"`
}

type XRayFeeSummary struct {
	ETFMarketValue          float64  `json:"etf_market_value"`
	KnownFeeETFValue        float64  `json:"known_fee_etf_value"`
	WeightedETFExpensePct   float64  `json:"weighted_etf_expense_pct"`
	PortfolioWeightedFeePct float64  `json:"portfolio_weighted_fee_pct"`
	EstAnnualFeeUSD         float64  `json:"est_annual_fee_usd"`
	HighestFeeETF           string   `json:"highest_fee_etf,omitempty"`
	HighestFeePct           float64  `json:"highest_fee_pct,omitempty"`
	OptimizationTips        []string `json:"optimization_tips,omitempty"`
}

type HealthCheckItem struct {
	Key       string `json:"key"`
	Title     string `json:"title"`
	Status    string `json:"status"` // good | warn | alert
	Score     int    `json:"score"`
	MaxScore  int    `json:"max_score"`
	ValueText string `json:"value_text"`
	Advice    string `json:"advice"`
}

type PortfolioHealthCheck struct {
	Score   int               `json:"score"`
	Grade   string            `json:"grade"` // A+ | A | B | C | D
	Summary string            `json:"summary"`
	Checks  []HealthCheckItem `json:"checks"`
}

type XRayReport struct {
	AccountFilter   string                `json:"account_filter"`
	Accounts        []string              `json:"accounts"`
	TotalValue      float64               `json:"total_value"`
	DirectValue     float64               `json:"direct_value"`
	IndirectValue   float64               `json:"indirect_value"`
	ResidualValue   float64               `json:"residual_value"`
	PenetratedCount int                   `json:"penetrated_count"`
	Unpenetrated    []string              `json:"unpenetrated"`
	OverlapCount    int                   `json:"overlap_count"`
	Stocks          []XRayStock           `json:"stocks"`
	Sectors         []XRaySector          `json:"sectors"`
	Funds           []XRayFundSummary     `json:"funds"`
	FeeSummary      *XRayFeeSummary       `json:"fee_summary,omitempty"`
	HealthCheck     *PortfolioHealthCheck `json:"health_check,omitempty"`
}

// ComputeXRay penetrates ETF & Mutual Fund positions into underlying single-stock & GICS exposures.
// Improvements over legacy implementation:
// - Supports optional accountFilter with accurate kind recalculation (direct/via/mixed/residual)
// - Scales sector distributions exceeding 100% back to 100%
// - Penetrates both ETF and MUTUAL_FUND/COLLECTIVE_INVESTMENT when holdings >= 30%
func ComputeXRay(summary PortfolioSummary, fundamentals map[string]FundamentalData, accountFilter string) XRayReport {
	accountFilter = strings.TrimSpace(accountFilter)
	if strings.EqualFold(accountFilter, "ALL") {
		accountFilter = ""
	}

	type node struct {
		symbol    string
		name      string
		sector    string
		direct    float64
		indirect  float64
		asset     bool
		residual  bool
		via       map[string]float64
		byAccount map[string]float64
	}

	nodes := map[string]*node{}
	getNode := func(key, sym, name, sector string, asset, residual bool) *node {
		n, ok := nodes[key]
		if !ok {
			n = &node{
				symbol:    sym,
				name:      name,
				sector:    sector,
				asset:     asset,
				residual:  residual,
				via:       map[string]float64{},
				byAccount: map[string]float64{},
			}
			nodes[key] = n
		}
		if n.name == "" && name != "" {
			n.name = name
		}
		if (n.sector == "" || n.sector == "Other") && sector != "" {
			n.sector = sector
		}
		return n
	}

	sectorTotals := map[string]float64{}
	funds := make([]XRayFundSummary, 0)
	unpenetrated := make([]string, 0)
	totalMV := 0.0
	directTotal := 0.0
	indirectTotal := 0.0
	residualTotal := 0.0
	penetratedCount := 0

	for _, pos := range summary.Positions {
		if pos.MarketValue == nil || *pos.MarketValue <= 0 {
			continue
		}
		// Compute per-account market value slices cleanly from lots
		acctSlices := map[string]float64{}
		if len(pos.Lots) > 0 {
			for _, lot := range pos.Lots {
				if accountFilter != "" && lot.Account != accountFilter && lot.AccountID != accountFilter {
					continue
				}
				mv := 0.0
				if lot.MarketValue != nil {
					mv = *lot.MarketValue
				} else if pos.Quantity > 0 {
					mv = (*pos.MarketValue) * (lot.Quantity / pos.Quantity)
				}
				if mv > 0 {
					acctSlices[lot.Account] += mv
				}
			}
		} else if accountFilter == "" || pos.Account == accountFilter {
			acctSlices[pos.Account] = *pos.MarketValue
		}

		posMV := 0.0
		for _, v := range acctSlices {
			posMV += v
		}
		if posMV <= 0 {
			continue
		}
		totalMV += posMV

		f := fundamentals[pos.Symbol]
		at := strings.ToUpper(pos.AssetType)
		isFund := at == "ETF" || at == "MUTUAL_FUND" || at == "COLLECTIVE_INVESTMENT" ||
			IsETFDescription(pos.Description) ||
			len(f.Holdings) > 0 || f.Style != "" || f.HoldingsSource != ""

		// Sector contribution for this position
		if isFund {
			if dist, ok := f.ETFDist["SECTORS"]; ok && len(dist) > 0 {
				sumPct := 0.0
				for _, d := range dist {
					if d.Pct > 0 {
						sumPct += d.Pct
					}
				}
				scale := 1.0
				if sumPct > 100.0 {
					scale = 100.0 / sumPct
				}
				allocated := 0.0
				for _, d := range dist {
					if d.Pct <= 0 {
						continue
					}
					sec := ToGICS(d.Name)
					if sec == "" {
						sec = "Other"
					}
					amt := posMV * ((d.Pct * scale) / 100.0)
					sectorTotals[sec] += amt
					allocated += amt
				}
				if posMV-allocated > XRayResidualThreshold {
					sectorTotals["未披露部分"] += (posMV - allocated)
				}
			} else if inferred := inferSectorsFromHoldings(f.Holdings, posMV); len(inferred) > 0 {
				for sec, amt := range inferred {
					sectorTotals[sec] += amt
				}
			} else {
				sec := f.Sector
				if sec == "" {
					sec = "未披露部分"
				}
				sectorTotals[sec] += posMV
			}
		} else {
			sec := f.Sector
			if sec == "" {
				sec = ToGICS(f.Industry)
			}
			if sec == "" {
				sec = "Other"
			}
			sectorTotals[sec] += posMV
		}

		if !isFund {
			sec := f.Sector
			if sec == "" {
				sec = ToGICS(f.Industry)
			}
			if sec == "" {
				sec = "Other"
			}
			n := getNode("stock:"+pos.Symbol, pos.Symbol, pos.Description, sec, false, false)
			n.direct += posMV
			for acct, mv := range acctSlices {
				n.byAccount[acct] += mv
			}
			directTotal += posMV
			continue
		}

		// Fund penetration check: valid holdings sum >= 30%
		validHoldings := make([]ETFHolding, 0, len(f.Holdings))
		sumPct := 0.0
		for _, h := range f.Holdings {
			pc := PlainCode(h.Code)
			if pc == "" || h.Pct <= 0 {
				continue
			}
			validHoldings = append(validHoldings, ETFHolding{
				Code:       pc,
				Name:       h.Name,
				Pct:        h.Pct,
				AssetClass: h.AssetClass,
			})
			sumPct += h.Pct
		}

		penetrated := sumPct >= XRayMinPenetrationPct
		topH := validHoldings
		if len(topH) > 5 {
			topH = topH[:5]
		}
		erPct, hasER := ETFExpenseRatioPct(pos.Symbol, f)
		var erPtr *float64
		annFee := 0.0
		if hasER {
			v := math.Round(erPct*10000) / 10000
			erPtr = &v
			annFee = round2(posMV * (erPct / 100.0))
		}
		funds = append(funds, XRayFundSummary{
			Symbol:          pos.Symbol,
			Description:     pos.Description,
			MarketValue:     round2(posMV),
			Penetrated:      penetrated,
			CoveragePct:     round2(math.Min(sumPct, 100.0)),
			HoldingsCount:   len(validHoldings),
			HoldingsSource:  f.HoldingsSource,
			HoldingsAsOf:    f.HoldingsAsOf,
			TopHoldings:     topH,
			Style:           f.Style,
			ExpenseRatioPct: erPtr,
			AnnualFeeUSD:    annFee,
			LowerFeeAlt:     etfLowerFeeAlt[strings.ToUpper(pos.Symbol)],
		})

		if !penetrated {
			unpenetrated = append(unpenetrated, pos.Symbol)
			n := getNode("fund:"+pos.Symbol, pos.Symbol, pos.Description+"（未穿透）", "未披露部分", false, true)
			n.indirect += posMV
			for acct, mv := range acctSlices {
				n.byAccount[acct] += mv
			}
			residualTotal += posMV
			continue
		}

		penetratedCount++
		scale := 1.0
		if sumPct > 100.0 {
			scale = 100.0 / sumPct
		}
		allocated := 0.0
		for _, h := range validHoldings {
			effPct := h.Pct * scale
			amt := posMV * (effPct / 100.0)
			allocated += amt
			isBucket := isAggregateAssetBucket(h)
			var n *node
			if isBucket {
				sec := bucketSectorLabel(h)
				n = getNode("asset:"+h.Code, h.Code, defaultStr(h.Name, sec), sec, true, false)
			} else {
				hf := fundamentals[h.Code]
				sec := hf.Sector
				if sec == "" {
					sec = ToGICS(hf.Industry)
				}
				n = getNode("stock:"+h.Code, h.Code, h.Name, sec, false, false)
			}
			n.indirect += amt
			n.via[pos.Symbol] += amt
			for acct, amv := range acctSlices {
				n.byAccount[acct] += amv * (effPct / 100.0)
			}
			indirectTotal += amt
		}
		rem := posMV - allocated
		if rem > XRayResidualThreshold {
			n := getNode("fund:"+pos.Symbol, pos.Symbol, pos.Description+"（未披露成分）", "未披露部分", false, true)
			n.indirect += rem
			n.via[pos.Symbol] += rem
			for acct, amv := range acctSlices {
				n.byAccount[acct] += amv * (rem / posMV)
			}
			residualTotal += rem
		}
	}

	// Build final sorted lists
	stocks := make([]XRayStock, 0, len(nodes))
	overlapCount := 0
	for _, n := range nodes {
		tot := n.direct + n.indirect
		if tot <= XRayResidualThreshold {
			continue
		}
		kind := "direct"
		switch {
		case n.residual:
			kind = "residual"
		case n.asset:
			kind = "asset"
		case n.direct > 0 && n.indirect > 0:
			kind = "mixed"
			overlapCount++
		case n.indirect > 0:
			kind = "via"
			if len(n.via) >= 2 {
				overlapCount++
			}
		}
		viaList := make([]XRayViaSource, 0, len(n.via))
		for fundSym, amt := range n.via {
			pct := 0.0
			if totalMV > 0 {
				pct = round2((amt / totalMV) * 100)
			}
			viaList = append(viaList, XRayViaSource{Fund: fundSym, Amount: round2(amt), Pct: pct})
		}
		sort.Slice(viaList, func(i, j int) bool { return viaList[i].Amount > viaList[j].Amount })

		byAcctRounded := make(map[string]float64, len(n.byAccount))
		for a, v := range n.byAccount {
			byAcctRounded[a] = round2(v)
		}
		weight := 0.0
		if totalMV > 0 {
			weight = round2((tot / totalMV) * 100)
		}
		stocks = append(stocks, XRayStock{
			Symbol:    n.symbol,
			Name:      n.name,
			Kind:      kind,
			Sector:    defaultStr(n.sector, "Other"),
			Direct:    round2(n.direct),
			Indirect:  round2(n.indirect),
			Total:     round2(tot),
			WeightPct: weight,
			Via:       viaList,
			ByAccount: byAcctRounded,
		})
	}
	sort.Slice(stocks, func(i, j int) bool {
		if stocks[i].Total != stocks[j].Total {
			return stocks[i].Total > stocks[j].Total
		}
		return stocks[i].Symbol < stocks[j].Symbol
	})

	sectors := make([]XRaySector, 0, len(sectorTotals))
	for sec, amt := range sectorTotals {
		if amt <= XRayResidualThreshold {
			continue
		}
		w := 0.0
		if totalMV > 0 {
			w = round2((amt / totalMV) * 100)
		}
		sectors = append(sectors, XRaySector{Sector: sec, Amount: round2(amt), WeightPct: w})
	}
	sort.Slice(sectors, func(i, j int) bool { return sectors[i].Amount > sectors[j].Amount })

	sort.Slice(funds, func(i, j int) bool { return funds[i].MarketValue > funds[j].MarketValue })
	for i := range funds {
		if totalMV > 0 {
			funds[i].WeightPct = round2((funds[i].MarketValue / totalMV) * 100)
		}
	}
	sort.Strings(unpenetrated)

	feeSummary := buildXRayFeeSummary(funds, totalMV)
	healthCheck := buildPortfolioHealthCheck(summary, totalMV, stocks, sectors, feeSummary, accountFilter)

	return XRayReport{
		AccountFilter:   accountFilter,
		Accounts:        summary.Accounts,
		TotalValue:      round2(totalMV),
		DirectValue:     round2(directTotal),
		IndirectValue:   round2(indirectTotal),
		ResidualValue:   round2(residualTotal),
		PenetratedCount: penetratedCount,
		Unpenetrated:    unpenetrated,
		OverlapCount:    overlapCount,
		Stocks:          stocks,
		Sectors:         sectors,
		Funds:           funds,
		FeeSummary:      feeSummary,
		HealthCheck:     healthCheck,
	}
}

// knownETFExpenseRatioPct holds published annual net expense ratios (%) for popular US-listed ETFs.
var knownETFExpenseRatioPct = map[string]float64{
	// Broad US Market & Large Cap
	"VOO": 0.03, "IVV": 0.03, "SPLG": 0.02, "SPY": 0.0945, "VTI": 0.03, "ITOT": 0.03, "SCHB": 0.03, "SCHX": 0.03,
	"QQQ": 0.20, "QQQM": 0.15, "ONEQ": 0.21, "DIA": 0.16, "IWM": 0.19, "VB": 0.05, "VBR": 0.07, "AVUV": 0.25,
	"VT": 0.07, "VXUS": 0.07, "VEA": 0.06, "VWO": 0.08, "EEM": 0.70, "EFA": 0.32, "IXUS": 0.07, "SCHF": 0.06,
	// Growth / Value / Factor
	"VUG": 0.04, "SCHG": 0.04, "VTV": 0.04, "SCHV": 0.04, "IWF": 0.19, "IWD": 0.19, "MTUM": 0.15, "QUAL": 0.15,
	"USMV": 0.15, "RSP": 0.20, "MOAT": 0.47, "COWZ": 0.49,
	// Dividend & Covered Call Income
	"SCHD": 0.06, "VYM": 0.06, "VYMI": 0.22, "VIG": 0.06, "DGRO": 0.08, "DGRW": 0.28, "HDV": 0.08, "SPYD": 0.07,
	"DVY": 0.38, "SDY": 0.35, "NOBL": 0.35, "JEPI": 0.35, "JEPQ": 0.35, "DIVO": 0.56, "SPYI": 0.68, "QQQI": 0.68,
	"XYLD": 0.60, "QYLD": 0.61, "RYLD": 0.60, "PFF": 0.46, "VNQ": 0.13, "SCHH": 0.07,
	// Sector & Thematic
	"XLK": 0.09, "VGT": 0.10, "FTEC": 0.08, "IYW": 0.39, "IGV": 0.41, "SMH": 0.35, "SOXX": 0.35, "PSI": 0.56,
	"XLF": 0.09, "VFH": 0.10, "XLV": 0.09, "VHT": 0.10, "XLE": 0.09, "VDE": 0.10, "XLY": 0.09, "XLP": 0.09,
	"XLI": 0.09, "XLC": 0.09, "XLU": 0.09, "XLB": 0.09, "XLRE": 0.09, "KRE": 0.35, "XBI": 0.35, "IBB": 0.45,
	"ARKK": 0.75, "ARKW": 0.87, "ARKG": 0.75, "BOTZ": 0.68, "AIQ": 0.68, "CIBR": 0.59, "HACK": 0.60, "LIT": 0.75,
	"URA": 0.69, "ITA": 0.40, "JETS": 0.60, "KWEB": 0.70, "FXI": 0.74, "MCHI": 0.59, "EWJ": 0.50, "INDA": 0.65,
	// Treasuries, Bonds & Cash Equivalents
	"SGOV": 0.09, "BIL": 0.1354, "SHV": 0.15, "USFR": 0.15, "TFLO": 0.15, "BOXX": 0.19, "SHY": 0.15, "IEF": 0.15,
	"TLT": 0.15, "VGLT": 0.04, "SPTL": 0.03, "EDV": 0.06, "BND": 0.03, "AGG": 0.03, "SCHZ": 0.03, "BNDX": 0.07,
	"LQD": 0.14, "VCIT": 0.04, "HYG": 0.49, "JNK": 0.40, "TIP": 0.19, "SCHP": 0.03, "MUB": 0.07,
	// Commodities & Spot Crypto ETFs
	"GLD": 0.40, "GLDM": 0.10, "IAU": 0.25, "SLV": 0.50, "USO": 0.60, "DBC": 0.85,
	"IBIT": 0.25, "FBTC": 0.25, "BITB": 0.20, "ARKB": 0.21, "GBTC": 1.50, "ETHA": 0.25,
	// Leveraged / Inverse
	"TQQQ": 0.84, "SQQQ": 0.95, "UPRO": 0.91, "SPXL": 0.91, "SOXL": 0.75, "SOXS": 0.97, "QLD": 0.95, "SSO": 0.89,
	"TMF": 1.04, "NVDL": 1.15, "TSLL": 0.95,
}

var etfLowerFeeAlt = map[string]string{
	"SPY":  "同指数可用 VOO (0.03%) 或 SPLG (0.02%) 节省费率",
	"QQQ":  "长期持有可考虑同指数低费率版 QQQM (0.15%)",
	"GLD":  "长期持有黄金可考虑 GLDM (0.10%) 降低 0.30% 年费",
	"EEM":  "新兴市场可考虑 VWO (0.08%) 或 IEMG (0.09%)",
	"IYW":  "美股科技板块可对比 XLK (0.09%) / FTEC (0.08%)",
	"GBTC": "现货比特币 ETF 可对比 IBIT (0.25%) / BITB (0.20%)",
	"TLT":  "长久期美债可对比 SPTL (0.03%) / VGLT (0.04%)",
	"HYG":  "高收益债可对比 USHY (0.08%)",
}

// ETFExpenseRatioPct returns an ETF's annual expense ratio (%) from curated US ETF table.
func ETFExpenseRatioPct(symbol string, _ FundamentalData) (float64, bool) {
	if v, ok := knownETFExpenseRatioPct[strings.ToUpper(strings.TrimSpace(symbol))]; ok {
		return v, true
	}
	return 0, false
}

func buildXRayFeeSummary(funds []XRayFundSummary, totalPortfolioMV float64) *XRayFeeSummary {
	if len(funds) == 0 {
		return &XRayFeeSummary{}
	}
	etfMV := 0.0
	knownMV := 0.0
	totalFee := 0.0
	highestSym := ""
	highestPct := 0.0
	tips := make([]string, 0, 4)
	seenTip := map[string]bool{}

	for _, f := range funds {
		etfMV += f.MarketValue
		if f.ExpenseRatioPct != nil {
			knownMV += f.MarketValue
			totalFee += f.AnnualFeeUSD
			if *f.ExpenseRatioPct > highestPct {
				highestPct = *f.ExpenseRatioPct
				highestSym = f.Symbol
			}
		}
		if f.LowerFeeAlt != "" && f.MarketValue >= 500 && !seenTip[f.Symbol] {
			seenTip[f.Symbol] = true
			tips = append(tips, f.Symbol+"："+f.LowerFeeAlt)
		}
	}
	wETF := 0.0
	if knownMV > 0 {
		wETF = math.Round((totalFee/knownMV)*100000) / 1000 // percentage to 3 decimals
	}
	wPort := 0.0
	if totalPortfolioMV > 0 {
		wPort = math.Round((totalFee/totalPortfolioMV)*100000) / 1000
	}
	return &XRayFeeSummary{
		ETFMarketValue:          round2(etfMV),
		KnownFeeETFValue:        round2(knownMV),
		WeightedETFExpensePct:   wETF,
		PortfolioWeightedFeePct: wPort,
		EstAnnualFeeUSD:         round2(totalFee),
		HighestFeeETF:           highestSym,
		HighestFeePct:           math.Round(highestPct*1000) / 1000,
		OptimizationTips:        tips,
	}
}

func buildPortfolioHealthCheck(
	summary PortfolioSummary,
	xrayMV float64,
	stocks []XRayStock,
	sectors []XRaySector,
	fees *XRayFeeSummary,
	accountFilter string,
) *PortfolioHealthCheck {
	checks := make([]HealthCheckItem, 0, 5)
	totalScore := 0

	// 1. Single-stock look-through concentration (max 25 pts)
	maxStockPct := 0.0
	maxStockSym := ""
	for _, st := range stocks {
		if st.Kind == "residual" || st.Kind == "asset" {
			continue
		}
		if st.WeightPct > maxStockPct {
			maxStockPct = st.WeightPct
			maxStockSym = st.Symbol
		}
	}
	c1 := HealthCheckItem{Key: "single_stock", Title: "单票穿透集中度", MaxScore: 25}
	switch {
	case maxStockSym == "":
		c1.Status, c1.Score, c1.ValueText, c1.Advice = "good", 20, "暂无集中持仓", "组合暂无个股暴露。"
	case maxStockPct <= 15:
		c1.Status, c1.Score = "good", 25
		c1.ValueText = maxStockSym + " " + formatPct1(maxStockPct)
		c1.Advice = "合并直持与 ETF 穿透后最大单票权重控制在 15% 以内，风险分散健康。"
	case maxStockPct <= 25:
		c1.Status, c1.Score = "warn", 17
		c1.ValueText = maxStockSym + " " + formatPct1(maxStockPct)
		c1.Advice = "最大单票穿透敞口略高（含 ETF 重叠），建议关注波动并结合再平衡适度分散。"
	default:
		c1.Status, c1.Score = "alert", 9
		c1.ValueText = maxStockSym + " " + formatPct1(maxStockPct)
		c1.Advice = "单一标的穿透敞口超过 25%，存在明显集中度风险，建议在实验室评估减仓或对冲。"
	}
	totalScore += c1.Score
	checks = append(checks, c1)

	// 2. GICS Sector diversification (max 20 pts)
	maxSecPct := 0.0
	maxSecName := ""
	for _, sec := range sectors {
		if sec.Sector == "未披露部分" || sec.Sector == "Other" {
			continue
		}
		if sec.WeightPct > maxSecPct {
			maxSecPct = sec.WeightPct
			maxSecName = sec.Sector
		}
	}
	c2 := HealthCheckItem{Key: "sector_balance", Title: "行业分布均衡度", MaxScore: 20}
	switch {
	case maxSecName == "":
		c2.Status, c2.Score, c2.ValueText, c2.Advice = "good", 16, "待分类", "等待行业元数据同步完成。"
	case maxSecPct <= 35:
		c2.Status, c2.Score = "good", 20
		c2.ValueText = maxSecName + " " + formatPct1(maxSecPct)
		c2.Advice = "单一行业占比不超过 35%，跨行业分散度良好。"
	case maxSecPct <= 50:
		c2.Status, c2.Score = "warn", 13
		c2.ValueText = maxSecName + " " + formatPct1(maxSecPct)
		c2.Advice = "单一行业暴露偏高，若该板块回调将显著放大组合回撤。"
	default:
		c2.Status, c2.Score = "alert", 7
		c2.ValueText = maxSecName + " " + formatPct1(maxSecPct)
		c2.Advice = "行业高度集中（超 50%），建议搭配防御板块、宽基或短债 ETF 平滑波动。"
	}
	totalScore += c2.Score
	checks = append(checks, c2)

	// 3. Cash cushion & margin safety (max 20 pts)
	cashPct := 0.0
	totalAssets := summary.TotalAssets
	cashVal := summary.Cash
	if accountFilter != "" {
		if c, ok := resolveAccountCash(summary, accountFilter); ok {
			cashVal = c
			totalAssets = xrayMV + c
		}
	}
	if totalAssets > 0 {
		cashPct = (cashVal / totalAssets) * 100.0
	}
	c3 := HealthCheckItem{Key: "cash_cushion", Title: "现金安全垫与杠杆", MaxScore: 20}
	switch {
	case cashVal < -1:
		c3.Status, c3.Score = "alert", 6
		c3.ValueText = "融资 " + formatPct1(cashPct)
		c3.Advice = "当前存在净融资负债，请注意维持保证金缓冲与融资利息成本。"
	case cashPct >= 3 && cashPct <= 25:
		c3.Status, c3.Score = "good", 20
		c3.ValueText = "现金 " + formatPct1(cashPct)
		c3.Advice = "现金比例处于 3%–25% 舒适区间，既保有抄底弹药又避免过多资金闲置。"
	case cashPct < 3:
		c3.Status, c3.Score = "warn", 14
		c3.ValueText = "现金 " + formatPct1(cashPct)
		c3.Advice = "几乎满仓运行，遇市场急跌时机动资金较少，可适度预留短债或现金垫。"
	default:
		c3.Status, c3.Score = "warn", 15
		c3.ValueText = "现金 " + formatPct1(cashPct)
		c3.Advice = "现金仓位偏高（超 25%），长期可能拖累复利，可考虑分批配置或短债生息。"
	}
	totalScore += c3.Score
	checks = append(checks, c3)

	// 4. ETF Fee Efficiency (max 20 pts)
	c4 := HealthCheckItem{Key: "etf_fee", Title: "ETF 隐性管理费效率", MaxScore: 20}
	if fees == nil || fees.ETFMarketValue <= 0 {
		c4.Status, c4.Score, c4.ValueText, c4.Advice = "good", 20, "0.00% (纯正股)", "当前无 ETF 持仓，无基金层管理费损耗。"
	} else if fees.KnownFeeETFValue <= 0 {
		c4.Status, c4.Score = "warn", 12
		c4.ValueText = "费率未知"
		c4.Advice = "暂无内置费率数据，建议查阅发行商招募说明书确认年度管理费。"
	} else if fees.WeightedETFExpensePct <= 0.15 {
		c4.Status, c4.Score = "good", 20
		c4.ValueText = formatFeePct(fees.WeightedETFExpensePct)
		c4.Advice = "ETF 加权费率处于极低水准（≤ 0.15%），长期复利损耗极小。"
	} else if fees.WeightedETFExpensePct <= 0.35 {
		c4.Status, c4.Score = "warn", 15
		c4.ValueText = formatFeePct(fees.WeightedETFExpensePct)
		c4.Advice = "ETF 费率适中，若持有高费率同类宽基可留意更低费率替代标的。"
	} else {
		c4.Status, c4.Score = "alert", 9
		c4.ValueText = formatFeePct(fees.WeightedETFExpensePct)
		c4.Advice = "ETF 加权管理费偏高（> 0.35%），建议核查主题/杠杆/高息 ETF 是否符合长期持有性价比。"
	}
	totalScore += c4.Score
	checks = append(checks, c4)

	// 5. Portfolio breadth & valuation coverage (max 15 pts)
	c5 := HealthCheckItem{Key: "breadth_coverage", Title: "持仓分散与估值覆盖", MaxScore: 15}
	posCount := len(summary.Positions)
	cov := summary.CoverageRatio * 100.0
	if accountFilter != "" {
		scopedCount := 0
		scopedPriced := 0
		scopedCost := 0.0
		scopedPricedCost := 0.0
		for _, p := range summary.Positions {
			matched := false
			lotCost := 0.0
			if len(p.Lots) > 0 {
				for _, l := range p.Lots {
					if strings.EqualFold(l.Account, accountFilter) || strings.EqualFold(l.AccountID, accountFilter) {
						matched = true
						lotCost += l.CostBasis
					}
				}
			} else if strings.EqualFold(p.Account, accountFilter) {
				matched = true
				lotCost = p.CostBasis
			}
			if !matched {
				continue
			}
			scopedCount++
			scopedCost += lotCost
			if p.MarketValue != nil && *p.MarketValue > 0 {
				scopedPriced++
				scopedPricedCost += lotCost
			}
		}
		posCount = scopedCount
		if scopedCount > 0 {
			ratio := float64(scopedPriced) / float64(scopedCount)
			if scopedCost > 0 {
				if costCov := scopedPricedCost / scopedCost; costCov < ratio {
					ratio = costCov
				}
			}
			cov = ratio * 100.0
		} else {
			cov = 100.0
		}
	}
	switch {
	case posCount == 0:
		c5.Status, c5.Score, c5.ValueText, c5.Advice = "warn", 8, "0 支标的", "当前暂无持仓记录。"
	case cov < 80:
		c5.Status, c5.Score = "warn", 9
		c5.ValueText = "覆盖率 " + formatPct1(cov)
		c5.Advice = "部分标的缺少实时报价，建议执行全量同步以保证净值统计准确。"
	case posCount >= 5 && posCount <= 35:
		c5.Status, c5.Score = "good", 15
		c5.ValueText = formatCountText(posCount)
		c5.Advice = "持仓标的数量适中且行情全覆盖，兼顾分散与跟踪精力。"
	case posCount > 35:
		c5.Status, c5.Score = "warn", 12
		c5.ValueText = formatCountText(posCount)
		c5.Advice = "持仓数量较多（超过 35 只），建议定期精简微仓碎片以提升组合聚焦度。"
	default:
		c5.Status, c5.Score = "warn", 11
		c5.ValueText = formatCountText(posCount)
		c5.Advice = "标的数较少，组合表现较依赖少数核心资产。"
	}
	totalScore += c5.Score
	checks = append(checks, c5)

	grade := "B"
	summaryText := "组合整体结构稳健，可结合个别提示做微调。"
	switch {
	case totalScore >= 90:
		grade = "A+"
		summaryText = "组合结构优秀：分散度、费率效率与安全垫均表现出色。"
	case totalScore >= 80:
		grade = "A"
		summaryText = "组合健康度良好，风险收益结构较为均衡。"
	case totalScore >= 68:
		grade = "B"
		summaryText = "组合整体可控，建议重点关注标黄项的集中度或费率优化。"
	case totalScore >= 55:
		grade = "C"
		summaryText = "存在多项需要留意的风险偏斜，建议结合实验室压测与再平衡优化。"
	default:
		grade = "D"
		summaryText = "组合风险集中或杠杆偏高，建议尽快审视仓位结构。"
	}

	return &PortfolioHealthCheck{
		Score:   totalScore,
		Grade:   grade,
		Summary: summaryText,
		Checks:  checks,
	}
}

func formatPct1(v float64) string {
	return D(v).Round(1).StringFixed(1) + "%"
}

func formatFeePct(v float64) string {
	return D(v).Round(2).StringFixed(2) + "%"
}

func formatCountText(n int) string {
	return D(n).String() + " 支标的"
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func isAggregateAssetBucket(h ETFHolding) bool {
	if h.AssetClass != "" && h.AssetClass != "equity" {
		return true
	}
	return strings.Contains(h.Code, ":")
}

func bucketSectorLabel(h ETFHolding) string {
	switch h.AssetClass {
	case "treasury":
		return "Fixed Income · Treasury"
	case "bond":
		return "Fixed Income"
	case "cash":
		return "Cash & Equivalents"
	case "intl_equity":
		return "International Equity"
	case "derivative":
		return "Derivatives & Strategy"
	}
	switch strings.ToUpper(h.Code) {
	case "BOND:UST":
		return "Fixed Income · Treasury"
	case "BOND:CORP":
		return "Fixed Income"
	case "CASH:MMF":
		return "Cash & Equivalents"
	case "INTL:EQ":
		return "International Equity"
	case "DERIV:STRAT":
		return "Derivatives & Strategy"
	default:
		return "Other"
	}
}

func resolveAccountCash(summary PortfolioSummary, accountFilter string) (float64, bool) {
	byAcct := summary.CashDetail.ByAccount
	lookupByAcct := func(key string) (float64, bool) {
		if key == "" || len(byAcct) == 0 {
			return 0, false
		}
		if c, ok := byAcct[key]; ok {
			return c, true
		}
		for k, v := range byAcct {
			if strings.EqualFold(k, key) {
				return v, true
			}
		}
		return 0, false
	}
	if c, ok := lookupByAcct(accountFilter); ok {
		return c, true
	}
	for _, a := range summary.AccountDetails {
		if strings.EqualFold(a.AccountID, accountFilter) || strings.EqualFold(a.AccountLabel, accountFilter) {
			if c, ok := lookupByAcct(a.AccountLabel); ok {
				return c, true
			}
			if c, ok := lookupByAcct(a.AccountID); ok {
				return c, true
			}
			return a.Cash, true
		}
	}
	for _, p := range summary.Positions {
		for _, l := range p.Lots {
			if strings.EqualFold(l.AccountID, accountFilter) || strings.EqualFold(l.Account, accountFilter) {
				if c, ok := lookupByAcct(l.Account); ok {
					return c, true
				}
				if c, ok := lookupByAcct(l.AccountID); ok {
					return c, true
				}
				if len(byAcct) > 0 {
					return 0, true
				}
			}
		}
	}
	return 0, false
}

// inferSectorsFromHoldings derives asset-class/sector exposure for ETFs lacking ETFDist["SECTORS"]
// (e.g., Treasury/bond ETFs like SGOV/TLT whose SEC N-PORT holdings are non-equity buckets).
// Requires non-equity aggregate buckets to represent a material share (>= 20%) so a tiny cash
// sleeve inside a broad equity ETF does not collapse it into a single "US Equity" alert.
func inferSectorsFromHoldings(holdings []ETFHolding, posMV float64) map[string]float64 {
	if len(holdings) == 0 || posMV <= 0 {
		return nil
	}
	sumPct := 0.0
	bucketPct := 0.0
	for _, h := range holdings {
		if h.Pct <= 0 {
			continue
		}
		sumPct += h.Pct
		if isAggregateAssetBucket(h) {
			bucketPct += h.Pct
		}
	}
	if sumPct < XRayMinPenetrationPct || bucketPct < sumPct*0.20 {
		return nil
	}
	scale := 1.0
	if sumPct > 100.0 {
		scale = 100.0 / sumPct
	}
	out := map[string]float64{}
	allocated := 0.0
	for _, h := range holdings {
		if h.Pct <= 0 {
			continue
		}
		amt := posMV * ((h.Pct * scale) / 100.0)
		allocated += amt
		if isAggregateAssetBucket(h) {
			out[bucketSectorLabel(h)] += amt
		} else {
			out["US Equity"] += amt
		}
	}
	if posMV-allocated > XRayResidualThreshold {
		out["未披露部分"] += posMV - allocated
	}
	return out
}
