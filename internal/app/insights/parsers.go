package insights

import (
	"sort"
	"strings"
	"time"

	"folio/internal/domain"
	"folio/internal/security"
)

// --- Moomoo JSON Parsers ---

func parseMoomooDividends(data map[string]any) []domain.DividendRecord {
	list, _ := data["dividend_list"].([]any)
	out := make([]domain.DividendRecord, 0, len(list))
	for _, r := range list {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		ps := domain.D(m["dividend_per_share"])
		ex, okEx := domain.ParseDate(cleanStr(m["ex_date"]))
		if ps.LessThanOrEqual(domain.Zero) || !okEx {
			continue
		}
		pay, okPay := domain.ParseDate(cleanStr(m["dividend_payable_date"]))
		if !okPay {
			pay = ex
		}
		cur := cleanStr(m["currency"])
		if cur == "" {
			cur = "USD"
		}
		out = append(out, domain.DividendRecord{
			ExDate:   ex.Format("2006-01-02"),
			PayDate:  pay.Format("2006-01-02"),
			PerShare: domain.Float64(domain.Q4(ps), 4),
			Currency: cur,
		})
	}
	return out
}

func parseMoomooPlates(data map[string]any) (industry, sector string, plates []string) {
	list, _ := data["sectors"].([]any)
	seen := map[string]bool{}
	for _, r := range list {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		pt := strings.ToUpper(cleanStr(m["plate_type"]))
		name := cleanStr(m["plate_name"])
		scName := cleanStr(m["plate_sc_name"])
		if pt == "INDUSTRY" && industry == "" && name != "" {
			industry = name
		}
		if pt == "CONCEPT" || pt == "SPECIAL" {
			tag := scName
			if tag == "" {
				tag = name
			}
			if tag != "" && !seen[tag] && len(plates) < 12 {
				seen[tag] = true
				plates = append(plates, tag)
			}
		}
	}
	sector = domain.ToGICS(industry)
	return
}

func parseMoomooETFHoldings(data map[string]any) []domain.ETFHolding {
	list, _ := data["items"].([]any)
	out := make([]domain.ETFHolding, 0, len(list))
	for _, r := range list {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		pct := domain.Float64(domain.D(m["holding_rate"]), 4)
		if pct <= 0 {
			continue
		}
		out = append(out, domain.ETFHolding{
			Code: cleanStr(m["code"]),
			Name: cleanStr(m["holding_name"]),
			Pct:  pct,
		})
	}
	return out
}

func parseMoomooETFDist(data map[string]any) map[string][]domain.SectorDistItem {
	out := map[string][]domain.SectorDistItem{}
	blocks, _ := data["distributions"].([]any)
	for _, b := range blocks {
		bm, ok := b.(map[string]any)
		if !ok {
			continue
		}
		kind := strings.ToUpper(cleanStr(bm["distribution_type"]))
		rawItems, _ := bm["items"].([]any)
		var items []domain.SectorDistItem
		for _, ri := range rawItems {
			im, ok := ri.(map[string]any)
			if !ok {
				continue
			}
			pct := domain.Float64(domain.D(im["weight_pct"]), 4)
			if pct > 0 {
				items = append(items, domain.SectorDistItem{Name: cleanStr(im["name"]), Pct: pct})
			}
		}
		if len(items) > 0 {
			out[kind] = items
		}
	}
	return out
}

func parseMoomooStyleBox(data map[string]any) (style string, code int, size, tone string) {
	items, _ := data["items"].([]any)
	for _, it := range items {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		c := int(domain.Float64(domain.D(m["style_type"]), 0))
		if c < 10 || c > 18 {
			continue
		}
		name := cleanStr(m["style_name"])
		low := strings.ToLower(name)
		switch {
		case strings.Contains(low, "large"):
			size = "大盘"
		case strings.Contains(low, "mid"):
			size = "中盘"
		case strings.Contains(low, "small"):
			size = "小盘"
		}
		switch {
		case strings.Contains(low, "growth"):
			tone = "成长"
		case strings.Contains(low, "value"):
			tone = "价值"
		case strings.Contains(low, "blend"), strings.Contains(low, "core"):
			tone = "均衡"
		}
		return name, c, size, tone
	}
	return "", 0, "", ""
}

func parseMoomooSplits(data map[string]any) []domain.SplitRecord {
	list, _ := data["split_list"].([]any)
	var out []domain.SplitRecord
	for _, r := range list {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		d, okD := domain.ParseDate(cleanStr(m["ex_date_str"]))
		if !okD {
			continue
		}
		out = append(out, domain.SplitRecord{ExDate: d.Format("2006-01-02"), Rate: cleanStr(m["rate"]), Type: cleanStr(m["reform_type"])})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ExDate > out[j].ExDate })
	if len(out) > 12 {
		out = out[:12]
	}
	return out
}

func parseMoomooBuybacks(data map[string]any) []domain.BuybackRecord {
	var out []domain.BuybackRecord
	for _, key := range []string{"buy_back_list", "buyback_list", "hk_buy_back_list", "a_buy_back_list", "items"} {
		list, _ := data[key].([]any)
		for _, r := range list {
			m, ok := r.(map[string]any)
			if !ok {
				continue
			}
			var dt time.Time
			var okD bool
			for _, dk := range []string{"publ_date_str", "change_date_str", "start_date_str", "end_date_str"} {
				if t, ok := domain.ParseDate(cleanStr(m[dk])); ok {
					dt, okD = t, true
					break
				}
			}
			if !okD {
				continue
			}
			cur := cleanStr(m["currency"])
			if cur == "" {
				cur = "USD"
			}
			out = append(out, domain.BuybackRecord{
				Date:     dt.Format("2006-01-02"),
				Amount:   domain.Float64(domain.D(m["buy_back_money"]), 2),
				Shares:   int64(domain.Float64(domain.D(m["buy_back_sum"]), 0)),
				Currency: cur,
			})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Date > out[j].Date })
	if len(out) > 12 {
		out = out[:12]
	}
	return out
}

func parseValuation(data map[string]any) map[string]any {
	trend, _ := data["trend"].(map[string]any)
	market, _ := data["market_distribution"].(map[string]any)
	plate, _ := data["plate_distribution"].(map[string]any)
	cur := domain.Float64(domain.D(trend["current_value"]), 2)
	tot := int(domain.Float64(domain.D(market["total"]), 0))
	if cur == 0 && tot == 0 {
		return nil
	}
	return map[string]any{
		"type":          "PE",
		"current":       cur,
		"percentile":    domain.Float64(domain.D(trend["valuation_percentile"]), 2),
		"avg":           domain.Float64(domain.D(market["average_value"]), 2),
		"median":        domain.Float64(domain.D(market["median_value"]), 2),
		"ranking":       int(domain.Float64(domain.D(market["ranking"]), 0)),
		"total":         tot,
		"plate_name":    cleanStr(plate["plate_sc_name"]),
		"plate_avg":     domain.Float64(domain.D(plate["plate_average_value"]), 2),
		"plate_ranking": int(domain.Float64(domain.D(plate["plate_ranking"]), 0)),
	}
}

func parseAnalyst(data map[string]any) map[string]any {
	tot := int(domain.Float64(domain.D(data["total"]), 0))
	if tot <= 0 {
		tot = int(domain.Float64(domain.D(data["num_of_target_analysts"]), 0))
	}
	if tot <= 0 {
		return nil
	}
	return map[string]any{
		"avg":        domain.Float64(domain.D(data["average"]), 2),
		"high":       domain.Float64(domain.D(data["highest"]), 2),
		"low":        domain.Float64(domain.D(data["lowest"]), 2),
		"rating":     domain.Float64(domain.D(data["rating"]), 2),
		"total":      tot,
		"strong_buy": domain.Float64(domain.D(data["strong_buy"]), 0),
		"buy":        domain.Float64(domain.D(data["buy"]), 0),
		"hold":       domain.Float64(domain.D(data["hold"]), 0),
		"sell":       domain.Float64(domain.D(data["sell"]), 0),
		"date":       cleanStr(data["update_time_str"]),
	}
}

func parseShort(data map[string]any) map[string]any {
	items, _ := data["items"].([]any)
	if len(items) == 0 {
		return nil
	}
	m, ok := items[0].(map[string]any)
	if !ok {
		return nil
	}
	return map[string]any{
		"pct":    domain.Float64(domain.D(m["short_percent"]), 2),
		"days":   domain.Float64(domain.D(m["days_to_cover"]), 2),
		"shares": domain.Float64(domain.D(m["shares_short"]), 0),
		"date":   cleanStr(m["timestamp_str"]),
	}
}

func parseCompanyProfile(data map[string]any) map[string]any {
	keep := map[string]string{
		"Company Name": "name", "CEO": "ceo", "Founded": "founded",
		"Listing Date": "listed", "Market": "market", "ISIN": "isin",
		"Industry": "industry", "Sector": "sector", "Website": "website",
		"Employees": "employees", "Description": "description",
	}
	items, _ := data["items"].([]any)
	prof := map[string]any{}
	for _, it := range items {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		if key, ok := keep[cleanStr(m["name"])]; ok {
			if v := cleanStr(m["value"]); v != "" {
				if key == "website" {
					v = security.SanitizeWebsiteURL(v)
					if v == "" {
						continue
					}
				}
				prof[key] = v
			}
		}
	}
	if len(prof) == 0 {
		return nil
	}
	return prof
}

func parseCapitalFlow(data map[string]any) map[string]any {
	if len(data) == 0 {
		return nil
	}
	inflow := domain.D(data["capital_in_super"]).Add(domain.D(data["capital_in_big"])).Add(domain.D(data["capital_in_mid"])).Add(domain.D(data["capital_in_small"]))
	outflow := domain.D(data["capital_out_super"]).Add(domain.D(data["capital_out_big"])).Add(domain.D(data["capital_out_mid"])).Add(domain.D(data["capital_out_small"]))
	mainIn := domain.D(data["capital_in_super"]).Add(domain.D(data["capital_in_big"]))
	mainOut := domain.D(data["capital_out_super"]).Add(domain.D(data["capital_out_big"]))
	return map[string]any{
		"in":       domain.Float64(domain.Q2(inflow), 2),
		"out":      domain.Float64(domain.Q2(outflow), 2),
		"net":      domain.Float64(domain.Q2(inflow.Sub(outflow)), 2),
		"main_net": domain.Float64(domain.Q2(mainIn.Sub(mainOut)), 2),
	}
}
