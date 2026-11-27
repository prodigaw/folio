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
	Kind      string             `json:"kind"` // direct | via | mixed | residual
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
	Symbol        string       `json:"symbol"`
	Description   string       `json:"description"`
	MarketValue   float64      `json:"market_value"`
	WeightPct     float64      `json:"weight_pct"`
	Penetrated    bool         `json:"penetrated"`
	CoveragePct   float64      `json:"coverage_pct"`
	HoldingsCount int          `json:"holdings_count"`
	TopHoldings   []ETFHolding `json:"top_holdings"`
	Style         string       `json:"style,omitempty"`
}

type XRayReport struct {
	AccountFilter   string            `json:"account_filter"`
	Accounts        []string          `json:"accounts"`
	TotalValue      float64           `json:"total_value"`
	DirectValue     float64           `json:"direct_value"`
	IndirectValue   float64           `json:"indirect_value"`
	ResidualValue   float64           `json:"residual_value"`
	PenetratedCount int               `json:"penetrated_count"`
	Unpenetrated    []string          `json:"unpenetrated"`
	OverlapCount    int               `json:"overlap_count"`
	Stocks          []XRayStock       `json:"stocks"`
	Sectors         []XRaySector      `json:"sectors"`
	Funds           []XRayFundSummary `json:"funds"`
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
		residual  bool
		via       map[string]float64
		byAccount map[string]float64
	}

	nodes := map[string]*node{}
	getNode := func(key, sym, name, sector string, residual bool) *node {
		n, ok := nodes[key]
		if !ok {
			n = &node{
				symbol:    sym,
				name:      name,
				sector:    sector,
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
			strings.Contains(strings.ToUpper(pos.Description), "ETF") || len(f.Holdings) > 0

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
			n := getNode("stock:"+pos.Symbol, pos.Symbol, pos.Description, sec, false)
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
			validHoldings = append(validHoldings, ETFHolding{Code: pc, Name: h.Name, Pct: h.Pct})
			sumPct += h.Pct
		}

		penetrated := sumPct >= XRayMinPenetrationPct
		topH := validHoldings
		if len(topH) > 5 {
			topH = topH[:5]
		}
		funds = append(funds, XRayFundSummary{
			Symbol:        pos.Symbol,
			Description:   pos.Description,
			MarketValue:   round2(posMV),
			Penetrated:    penetrated,
			CoveragePct:   round2(math.Min(sumPct, 100.0)),
			HoldingsCount: len(validHoldings),
			TopHoldings:   topH,
			Style:         f.Style,
		})

		if !penetrated {
			unpenetrated = append(unpenetrated, pos.Symbol)
			n := getNode("fund:"+pos.Symbol, pos.Symbol, pos.Description+"（未穿透）", "未披露部分", true)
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
			hf := fundamentals[h.Code]
			sec := hf.Sector
			if sec == "" {
				sec = ToGICS(hf.Industry)
			}
			n := getNode("stock:"+h.Code, h.Code, h.Name, sec, false)
			n.indirect += amt
			n.via[pos.Symbol] += amt
			for acct, amv := range acctSlices {
				n.byAccount[acct] += amv * (effPct / 100.0)
			}
			indirectTotal += amt
		}
		rem := posMV - allocated
		if rem > XRayResidualThreshold {
			n := getNode("fund:"+pos.Symbol, pos.Symbol, pos.Description+"（未披露成分）", "未披露部分", true)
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
		case n.direct > 0 && n.indirect > 0:
			kind = "mixed"
			overlapCount++
		case n.indirect > 0:
			kind = "via"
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
	}
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}
