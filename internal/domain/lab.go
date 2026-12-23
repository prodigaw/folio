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

func brokerShortLabel(broker string) string {
	switch strings.ToLower(strings.TrimSpace(broker)) {
	case "schwab":
		return "Schwab"
	case "ibkr":
		return "IBKR"
	case "":
		return "当前账户"
	default:
		return strings.TrimSpace(broker)
	}
}

func finiteOr(v, fallback float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return fallback
	}
	return v
}

func buildAccountCapsLookup(details []AccountSummary) (map[string]BrokerCapabilities, func(acctID, brokerName string) BrokerCapabilities) {
	acctCaps := make(map[string]BrokerCapabilities, len(details))
	for _, a := range details {
		caps := a.Capabilities
		if caps.Note == "" &&
			!caps.FractionalShares &&
			!caps.DollarOrders &&
			!caps.ExtendedHours &&
			!caps.Transactions &&
			!caps.MarginMetrics &&
			!caps.LiveStream {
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
	return acctCaps, capsFor
}

func ComputeTaxHarvest(pf PortfolioSummary, openLots []OpenTaxLot, txs []BrokerTransaction, stRatePct, ltRatePct float64, now time.Time) TaxHarvestReport {
	if math.IsNaN(stRatePct) || math.IsInf(stRatePct, 0) || stRatePct < 0 || stRatePct > 55 {
		stRatePct = 20.0
	}
	if math.IsNaN(ltRatePct) || math.IsInf(ltRatePct, 0) || ltRatePct < 0 || ltRatePct > 35 {
		ltRatePct = 20.0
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

	// Detect recent BUY / REINVEST transactions within past 30 US Eastern calendar days per symbol
	// (IRS §1091 wash sale window across ALL accounts, inclusive of calendar day T-30).
	type recentBuy struct {
		date string
		txID string
	}
	nyLoc := LoadTimezoneCached("America/New_York")
	cutoffDay := now.In(nyLoc).AddDate(0, 0, -30).Format("2006-01-02")
	recentBuys := map[string][]recentBuy{}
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
		txDay := ""
		if len(strings.TrimSpace(tx.TradeDate)) >= 10 {
			txDay = strings.TrimSpace(tx.TradeDate)[:10]
		} else if !tt.IsZero() {
			txDay = tt.In(nyLoc).Format("2006-01-02")
		}
		if txDay != "" && txDay >= cutoffDay {
			recentBuys[sym] = append(recentBuys[sym], recentBuy{
				date: txDay,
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

	acctCaps, capsFor := buildAccountCapsLookup(pf.AccountDetails)
	_ = acctCaps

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

		caps := capsFor(l.AccountID, l.Broker)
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
