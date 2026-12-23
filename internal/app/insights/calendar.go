package insights

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"

	"folio/internal/domain"
)

var macroCN = map[string]string{
	"Retail Sales (MoM)":                        "零售销售（环比）",
	"Retail Sales (YoY)":                        "零售销售（同比）",
	"Core Retail Sales (MoM)":                   "核心零售销售（环比）",
	"Core Retail Sales (YoY)":                   "核心零售销售（同比）",
	"CPI (YoY)":                                 "CPI 物价指数（同比）",
	"CPI (MoM)":                                 "CPI 物价指数（环比）",
	"Core CPI (YoY)":                            "核心 CPI（同比）",
	"Core CPI (MoM)":                            "核心 CPI（环比）",
	"Core PCE Price Index (YoY)":                "核心 PCE 物价指数（同比）",
	"Core PCE Price Index (MoM)":                "核心 PCE 物价指数（环比）",
	"PCE Price Index (YoY)":                     "PCE 物价指数（同比）",
	"Nonfarm Payrolls":                          "非农就业人数",
	"Unemployment Rate":                         "失业率",
	"Initial Jobless Claims":                    "初请失业救济人数",
	"Continuing Jobless Claims":                 "续请失业救济人数",
	"ADP Employment Change":                     "ADP 就业人数变化",
	"ADP Employment Change Weekly":              "ADP 周度就业变化",
	"ISM Manufacturing PMI":                     "ISM 制造业 PMI",
	"ISM Services PMI":                          "ISM 服务业 PMI",
	"S&P 500 Non-Manufacturing PMI":             "标普 500 非制造业 PMI",
	"Chicago PMI":                               "芝加哥 PMI",
	"Dallas Fed Manufacturing PMI":              "达拉斯联储制造业 PMI",
	"Philadelphia Fed Manufacturing Index":      "费城联储制造业指数",
	"Consumer Confidence":                       "消费者信心指数",
	"University of Michigan Consumer Sentiment": "密歇根大学消费者信心",
	"Existing Home Sales":                       "成屋销售",
	"New Home Sales":                            "新屋销售",
	"Housing Starts":                            "新屋开工",
	"Building Permits":                          "营建许可",
	"Durable Goods Orders":                      "耐用品订单",
	"Industrial Production":                     "工业产出",
	"Factory Orders":                            "工厂订单",
	"Factory Orders (MoM)":                      "工厂订单（环比）",
	"GDP (QoQ)":                                 "GDP（环比）",
	"GDP (YoY)":                                 "GDP（同比）",
	"FOMC Rate Decision":                        "FOMC 利率决议",
	"FOMC Statement":                            "FOMC 声明",
	"FOMC Press Conference":                     "FOMC 主席记者会",
	"FOMC Meeting Minutes":                      "FOMC 会议纪要",
	"EIA Crude Oil Inventories":                 "EIA 原油库存",
	"EIA Natural Gas Storage":                   "EIA 天然气库存",
	"Fed Balance Sheet":                         "美联储资产负债表",
	"Fed's Balance Sheet":                       "美联储资产负债表",
	"Trade Balance":                             "贸易帐",
	"Current Account":                           "经常帐",
	"Pending Home Sales":                        "待售房屋销售",
	"3-Month Bill Auction":                      "3 个月期国库券拍卖",
	"6-Month Bill Auction":                      "6 个月期国库券拍卖",
	"Average Earnings Index":                    "平均周薪指数",
	"Empire State Manufacturing Index":          "纽约州制造业指数",
	"CFTC S&P 500 speculative net positions":    "CFTC 标普 500 投机净持仓",
	"CFTC Nasdaq 100 speculative net positions": "CFTC 纳指 100 投机净持仓",
	"Baker Hughes Rig Count":                    "贝克休斯钻机数",
	"Consumer Credit":                           "消费者信贷",
	"Wholesale Inventories":                     "批发库存",
	"Import Price Index (MoM)":                  "进口物价指数（环比）",
	"Export Price Index (MoM)":                  "出口物价指数（环比）",
	"Total Vehicle Sales":                       "汽车总销量",
	"30-Year Fixed Mortgage Rate":               "30 年期固定房贷利率",
}

// Calendar aggregates 7-day chunked earnings + exdiv + splits + buybacks + 60-item CN macro events.
func (s *Service) Calendar(ctx context.Context, symbols []string, days int, force bool, isDemo bool) map[string]any {
	if days < 1 {
		days = 14
	}
	if days > 60 {
		days = 60
	}
	if isDemo || s.cfgMgr.IsMock() {
		return s.mockCalendar(symbols, days)
	}

	todayET := s.clock.NowET().Format("2006-01-02")
	normSyms := make([]string, 0, len(symbols))
	seenSymKey := map[string]bool{}
	for _, sym := range symbols {
		u := strings.ToUpper(strings.TrimSpace(sym))
		if u != "" && !seenSymKey[u] {
			seenSymKey[u] = true
			normSyms = append(normSyms, u)
		}
	}
	sort.Strings(normSyms)
	cacheKey := fmt.Sprintf("calendar:%s:%d:%s", todayET, days, strings.Join(normSyms, ","))
	if !force {
		if raw, _, expired, ok := s.store.LoadInsightCache(ctx, cacheKey); ok && !expired {
			var cached map[string]any
			if json.Unmarshal(raw, &cached) == nil {
				return cached
			}
		}
	}

	if s.moomooCli == nil || !s.moomooCli.Enabled() {
		if raw, _, _, ok := s.store.LoadInsightCache(ctx, cacheKey); ok {
			var stale map[string]any
			if json.Unmarshal(raw, &stale) == nil {
				stale["stale"] = true
				return stale
			}
		}
		return s.buildLocalOnlyCalendar(ctx, symbols, days)
	}

	sfKey := cacheKey
	if force {
		sfKey += ":force"
	}
	ch := s.calendarSF.DoChan(sfKey, func() (any, error) {
		if !force {
			if raw, _, expired, ok := s.store.LoadInsightCache(ctx, cacheKey); ok && !expired {
				var cached map[string]any
				if json.Unmarshal(raw, &cached) == nil {
					return cached, nil
				}
			}
		}
		callCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()

		today := s.clock.NowET()
		todayStr := today.Format("2006-01-02")
		end := today.AddDate(0, 0, days)
		endStr := end.Format("2006-01-02")
		wanted := map[string]bool{}
		for _, sym := range normSyms {
			wanted[sym] = true
		}

		var items []map[string]any
		var errs []string
		seen := map[string]bool{}
		cfg := s.cfgMgr.Snapshot()
		earningsSucceeded := 0

		// 1) Earnings in strict 7-day slices (Moomoo rejects >7d spans with ret=-3!)
		for offset := 0; offset <= days; offset += 7 {
			if callCtx.Err() != nil {
				break
			}
			begin := today.AddDate(0, 0, offset)
			finish := begin.AddDate(0, 0, 6)
			if finish.After(end) {
				finish = end
			}
			if begin.After(end) {
				break
			}
			data, err := s.moomooCli.GetData(callCtx, "/api/v1.0/quote/earnings-calendar", url.Values{
				"market":     {cfg.Moomoo.MarketPrefix},
				"begin_date": {begin.Format("2006-01-02")},
				"end_date":   {finish.Format("2006-01-02")},
				"sort_type":  {"MARKET_CAP"},
				"count":      {"300"},
			})
			if err != nil {
				errs = append(errs, "财报日历: "+err.Error())
			} else {
				earningsSucceeded++
				if rows, ok := data["items"].([]any); ok {
					for _, r := range rows {
						m, ok := r.(map[string]any)
						if !ok {
							continue
						}
						sym := domain.PlainCode(fmt.Sprint(m["code"]))
						if !wanted[sym] {
							continue
						}
						d := safePrefix(fmt.Sprint(m["earnings_date"]), 10)
						if d == "" || seen[sym+":"+d] {
							continue
						}
						seen[sym+":"+d] = true
						pub := map[string]string{"BEFORE": "盘前", "AFTER": "盘后", "REGULAR": "盘中"}[strings.ToUpper(fmt.Sprint(m["pub_type"]))]
						var bits []string
						if pt := strings.TrimSpace(fmt.Sprint(m["period_text"])); pt != "" && pt != "<nil>" {
							bits = append(bits, pt)
						}
						if pub != "" {
							bits = append(bits, pub)
						}
						if eps, ok := domain.ParseDecimal(m["eps_predict"]); ok {
							bits = append(bits, fmt.Sprintf("预期 EPS %.2f", domain.Float64(eps, 2)))
						}
						items = append(items, map[string]any{
							"date":   d,
							"symbol": sym,
							"kind":   "earnings",
							"title":  sym + " 财报",
							"detail": strings.Join(bits, " · "),
						})
					}
				}
			}
			// Only sleep between consecutive slices (skip trailing 550ms wait after final slice).
			if offset+7 <= days {
				select {
				case <-callCtx.Done():
				case <-time.After(550 * time.Millisecond):
				}
				if callCtx.Err() != nil {
					break
				}
			}
		}

		// 2) Ex-dividend / splits / buybacks from local fundamentals (only queried symbols!)
		funds, _ := s.store.GetFundamentalsBySymbols(callCtx, normSyms)
		items = append(items, collectLocalCorporateEvents(wanted, funds, todayStr, endStr)...)

		// 3) Macro economic calendar (star >= 2, US first, top 6, CN translated)
		macro, macroOK := s.fetchMacro(callCtx, &errs)

		payload := assembleCalendarPayload(days, items, macro, errs)
		if callCtx.Err() == nil && (earningsSucceeded > 0 || macroOK) {
			_ = s.store.SaveInsightCache(callCtx, cacheKey, payload, calTTL)
		}
		return payload, nil
	})
	select {
	case res := <-ch:
		if p, ok := res.Val.(map[string]any); ok {
			return p
		}
		return s.buildLocalOnlyCalendar(ctx, symbols, days)
	case <-ctx.Done():
		return s.buildLocalOnlyCalendar(ctx, symbols, days)
	}
}

func (s *Service) fetchMacro(ctx context.Context, errs *[]string) ([]map[string]any, bool) {
	tzName := s.cfgMgr.Snapshot().App.DisplayTimezone
	loc := domain.LoadTimezoneCached(tzName)
	today := time.Now().In(loc)
	data, err := s.moomooCli.GetData(ctx, "/api/v1.0/quote/economic-calendar/list", url.Values{
		"begin_date": {today.Format("2006-01-02")},
		"end_date":   {today.AddDate(0, 0, 7).Format("2006-01-02")},
		"tab_type":   {"ECONOMIC_DATA"},
		"market":     {"ALL"},
		"page_size":  {"60"},
	})
	if err != nil {
		*errs = append(*errs, "宏观日历: "+err.Error())
		return []map[string]any{}, false
	}
	rows, _ := data["items"].([]any)
	nowUnix := time.Now().Unix()
	var us, rest []map[string]any

	for _, r := range rows {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		star := int(domain.Float64(domain.D(m["star"]), 0))
		if star < 2 {
			continue
		}
		ts := int64(domain.Float64(domain.D(m["timestamp"]), 0))
		if ts > 0 && ts < nowUnix-3600 {
			continue
		}
		rawTitle := strings.TrimSpace(fmt.Sprint(m["title"]))
		if rawTitle == "" || rawTitle == "<nil>" {
			continue
		}
		cnTitle := rawTitle
		if translated, ok := macroCN[rawTitle]; ok {
			cnTitle = translated
		}
		when, isoDate := "", ""
		if ts > 0 {
			t := time.Unix(ts, 0).In(loc)
			when = t.Format("01-02 15:04")
			isoDate = t.Format("2006-01-02")
		}
		country := strings.TrimSpace(fmt.Sprint(m["country"]))
		entry := map[string]any{
			"title":     cnTitle,
			"raw_title": rawTitle,
			"date":      isoDate,
			"when":      when,
			"ts":        ts,
			"star":      star,
			"country":   country,
			"previous":  cleanStr(m["previous"]),
			"forecast":  cleanStr(m["consensus"]),
			"actual":    cleanStr(m["actual"]),
		}
		if country == "United States" {
			us = append(us, entry)
		} else {
			rest = append(rest, entry)
		}
	}
	sortMacro := func(list []map[string]any) {
		sort.Slice(list, func(i, j int) bool {
			si, sj := list[i]["star"].(int), list[j]["star"].(int)
			if si != sj {
				return si > sj
			}
			return list[i]["ts"].(int64) < list[j]["ts"].(int64)
		})
	}
	sortMacro(us)
	sortMacro(rest)
	combined := append(us, rest...)
	if len(combined) > 6 {
		combined = combined[:6]
	}
	return combined, true
}

func (s *Service) buildLocalOnlyCalendar(ctx context.Context, symbols []string, days int) map[string]any {
	today := s.clock.NowET()
	wanted := make(map[string]bool, len(symbols))
	normSyms := make([]string, 0, len(symbols))
	for _, sym := range symbols {
		u := strings.ToUpper(strings.TrimSpace(sym))
		if u != "" && !wanted[u] {
			wanted[u] = true
			normSyms = append(normSyms, u)
		}
	}
	funds, _ := s.store.GetFundamentalsBySymbols(ctx, normSyms)
	items := collectLocalCorporateEvents(wanted, funds, today.Format("2006-01-02"), today.AddDate(0, 0, days).Format("2006-01-02"))
	return assembleCalendarPayload(days, items, []map[string]any{}, []string{})
}

func collectLocalCorporateEvents(wanted map[string]bool, funds map[string]domain.FundamentalData, todayStr, endStr string) []map[string]any {
	var items []map[string]any
	for sym := range wanted {
		f := funds[sym]
		if f.NextEx != "" && f.NextEx >= todayStr && f.NextEx <= endStr {
			detail := "已公告除息"
			if f.NextPs > 0 {
				detail = fmt.Sprintf("每股 $%.2f", f.NextPs)
			}
			items = append(items, map[string]any{
				"date": f.NextEx, "symbol": sym, "kind": "exdiv", "title": sym + " 除息", "detail": detail,
			})
		}
		for _, sp := range f.Splits {
			if sp.ExDate >= todayStr && sp.ExDate <= endStr {
				items = append(items, map[string]any{
					"date": sp.ExDate, "symbol": sym, "kind": "split", "title": sym + " 拆股", "detail": "比例 " + sp.Rate,
				})
			}
		}
		for _, bb := range f.Buybacks {
			if bb.Date >= todayStr && bb.Date <= endStr {
				detail := "回购公告"
				if bb.Amount > 0 {
					detail = fmt.Sprintf("金额 %.0f", bb.Amount)
				}
				items = append(items, map[string]any{
					"date": bb.Date, "symbol": sym, "kind": "buyback", "title": sym + " 回购", "detail": detail,
				})
			}
		}
	}
	return items
}

func assembleCalendarPayload(days int, items []map[string]any, macro []map[string]any, errs []string) map[string]any {
	grouped := map[string][]map[string]any{}
	for _, it := range items {
		d := fmt.Sprint(it["date"])
		grouped[d] = append(grouped[d], it)
	}
	dates := make([]string, 0, len(grouped))
	for d := range grouped {
		dates = append(dates, d)
	}
	sort.Strings(dates)

	daysOut := make([]map[string]any, 0, len(dates))
	for _, d := range dates {
		rows := grouped[d]
		sort.Slice(rows, func(i, j int) bool {
			ei := rows[i]["kind"] == "earnings"
			ej := rows[j]["kind"] == "earnings"
			if ei != ej {
				return ei
			}
			return fmt.Sprint(rows[i]["symbol"]) < fmt.Sprint(rows[j]["symbol"])
		})
		daysOut = append(daysOut, map[string]any{"date": d, "items": rows})
	}
	if errs == nil {
		errs = []string{}
	}
	return map[string]any{
		"window_days": days,
		"updated_at":  time.Now().UTC().Format(time.RFC3339),
		"days":        daysOut,
		"macro":       macro,
		"count":       len(items),
		"errors":      errs,
	}
}

func (s *Service) mockCalendar(symbols []string, days int) map[string]any {
	today := s.clock.NowET()
	picks := symbols
	if len(picks) == 0 {
		picks = []string{"NVDA", "MSFT", "VOO", "AAPL", "SCHD"}
	}
	isETFSym := func(sym string) bool {
		u := strings.ToUpper(strings.TrimSpace(sym))
		if cat, ok := domain.LookupCatalogEntry(u); ok && strings.EqualFold(cat.AssetType, "ETF") {
			return true
		}
		switch u {
		case "VOO", "SPY", "QQQ", "VTI", "SCHD", "IVV", "VEA", "VWO", "BND", "SGOV", "BIL", "JEPI", "JEPQ", "VYM", "DGRO", "HDV", "XLK", "XLF", "XLE", "XLV", "SMH", "SOXX", "DIA", "IWM", "TLT", "GLD", "SLV":
			return true
		}
		return false
	}
	var equities, etfs []string
	seen := map[string]bool{}
	for _, raw := range picks {
		u := strings.ToUpper(strings.TrimSpace(raw))
		if u == "" || seen[u] {
			continue
		}
		seen[u] = true
		if isETFSym(u) {
			etfs = append(etfs, u)
		} else {
			equities = append(equities, u)
		}
	}
	type evtSpec struct {
		gap          int
		kind, detail string
		preferETF    bool
	}
	plan := []evtSpec{
		{2, "earnings", "FY27 Q3 · 盘后 · 预期 EPS 0.89", false},
		{4, "exdiv", "每股 $0.75", true},
		{6, "earnings", "FY27 Q2 · 盘后 · 预期 EPS 3.18", false},
		{9, "exdiv", "每股 $1.71", true},
		{12, "buyback", "授权回购 10,000,000,000 USD", false},
	}
	eqIdx, etfIdx := 0, 0
	var items []map[string]any
	for _, spec := range plan {
		if spec.gap > days {
			continue
		}
		var sym string
		if spec.preferETF {
			if etfIdx < len(etfs) {
				sym = etfs[etfIdx]
				etfIdx++
			} else if eqIdx < len(equities) {
				sym = equities[eqIdx]
				eqIdx++
			}
		} else {
			// Never assign quarterly EPS earnings or share buybacks to an ETF.
			if eqIdx < len(equities) {
				sym = equities[eqIdx]
				eqIdx++
			}
		}
		if sym == "" {
			continue
		}
		d := today.AddDate(0, 0, spec.gap).Format("2006-01-02")
		titleMap := map[string]string{"earnings": " 财报", "exdiv": " 除息", "split": " 拆股", "buyback": " 回购"}
		items = append(items, map[string]any{
			"date": d, "symbol": sym, "kind": spec.kind, "title": sym + titleMap[spec.kind], "detail": spec.detail,
		})
	}
	d1 := today.AddDate(0, 0, 1)
	d2 := today.AddDate(0, 0, 3)
	d3 := today.AddDate(0, 0, 5)
	macro := []map[string]any{
		{"title": "核心 PCE 物价指数（同比）", "raw_title": "Core PCE Price Index (YoY)", "date": d1.Format("2006-01-02"), "when": d1.Format("01-02") + " 21:30", "ts": d1.Unix(), "star": 3, "country": "United States", "previous": "2.7%", "forecast": "2.6%", "actual": ""},
		{"title": "FOMC 会议纪要", "raw_title": "FOMC Meeting Minutes", "date": d2.Format("2006-01-02"), "when": d2.Format("01-02") + " 03:00", "ts": d2.Unix(), "star": 3, "country": "United States", "previous": "—", "forecast": "—", "actual": ""},
		{"title": "初请失业救济人数", "raw_title": "Initial Jobless Claims", "date": d3.Format("2006-01-02"), "when": d3.Format("01-02") + " 21:30", "ts": d3.Unix(), "star": 2, "country": "United States", "previous": "21.7万", "forecast": "22.0万", "actual": ""},
	}
	return assembleCalendarPayload(days, items, macro, []string{})
}
