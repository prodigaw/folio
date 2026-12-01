package demo

import (
	"fmt"
	"math"
	"strings"
	"time"

	"folio/internal/domain"
)

// BaseTransactions generates realistic 120-day multi-broker transactions (fractional buys,
// HIFO sells, DRIP/cash dividends, ACH deposits, margin interest) so Demo Ledger & K-line markers are 100% genuine.
func BaseTransactions(now time.Time) []domain.BrokerTransaction {
	ts := func(daysAgo int) (string, string) {
		t := now.AddDate(0, 0, -daysAgo).UTC()
		return t.Format("2006-01-02"), t.Format("2006-01-02T15:30:00Z")
	}
	mkTrade := func(id, brk, aid, albl, sym, side string, qty, px, fee float64, daysAgo int) domain.BrokerTransaction {
		d, iso := ts(daysAgo)
		net := -(qty*px + fee)
		if side == "SELL" {
			net = qty*px - fee
		}
		return domain.BrokerTransaction{
			TxID: id, Broker: brk, AccountID: aid, AccountLabel: albl,
			TxType: "TRADE", SubType: "SPOT", Symbol: sym, AssetType: "EQUITY", Side: side,
			Quantity: qty, Price: px, NetAmount: math.Round(net*100) / 100, Fees: fee,
			Currency: "USD", TradeDate: d, SettlementDate: d, TxTime: iso,
			Description: fmt.Sprintf("%s %.4g %s @ $%.2f", side, qty, sym, px),
		}
	}
	mkDiv := func(id, brk, aid, albl, sym string, amt float64, daysAgo int) domain.BrokerTransaction {
		d, iso := ts(daysAgo)
		return domain.BrokerTransaction{
			TxID: id, Broker: brk, AccountID: aid, AccountLabel: albl,
			TxType: "DIVIDEND", SubType: "QUALIFIED_DIV", Symbol: sym, AssetType: "EQUITY",
			NetAmount: amt, Currency: "USD", TradeDate: d, SettlementDate: d, TxTime: iso,
			Description: fmt.Sprintf("%s 现金股息到账 $%.2f", sym, amt),
		}
	}
	mkFlow := func(id, brk, aid, albl, tt string, amt float64, desc string, daysAgo int) domain.BrokerTransaction {
		d, iso := ts(daysAgo)
		return domain.BrokerTransaction{
			TxID: id, Broker: brk, AccountID: aid, AccountLabel: albl,
			TxType: tt, SubType: tt, NetAmount: amt, Currency: "USD",
			TradeDate: d, SettlementDate: d, TxTime: iso, Description: desc,
		}
	}

	sAcct, sLbl := "demo:schwab:4402", "Schwab · …4402"
	iAcct, iLbl := "demo:ibkr:8801", "IBKR · U***8801"

	return []domain.BrokerTransaction{
		mkFlow("demo-dep-1", "schwab", sAcct, sLbl, "DEPOSIT", 60000, "ACH 转入资金（Schwab）", 120),
		mkFlow("demo-dep-2", "ibkr", iAcct, iLbl, "DEPOSIT", 35000, "电汇入金（IBKR）", 115),
		mkTrade("demo-t1", "schwab", sAcct, sLbl, "NVDA", "BUY", 180, 86.20, 0, 110),
		mkTrade("demo-t2", "schwab", sAcct, sLbl, "NVDA", "BUY", 45, 132.50, 0, 72),
		mkTrade("demo-t3", "schwab", sAcct, sLbl, "NVDA", "SELL", 45, 141.80, 0.08, 28), // HIFO matches 132.50 lot!
		mkTrade("demo-t4", "ibkr", iAcct, iLbl, "NVDA", "BUY", 60.75, 118.20, 1.00, 56),
		mkTrade("demo-t5", "schwab", sAcct, sLbl, "VOO", "BUY", 45, 448.60, 0, 102),
		mkTrade("demo-t6", "ibkr", iAcct, iLbl, "VOO", "BUY", 20.38, 492.10, 0.50, 44),
		mkTrade("demo-t7", "schwab", sAcct, sLbl, "AAPL", "BUY", 85, 176.40, 0, 96),
		mkTrade("demo-t8", "schwab", sAcct, sLbl, "AAPL", "BUY", 15, 229.80, 0, 41),
		mkTrade("demo-t9", "schwab", sAcct, sLbl, "AAPL", "SELL", 15, 224.20, 0.04, 19), // Small loss under HIFO
		mkTrade("demo-t10", "schwab", sAcct, sLbl, "MSFT", "BUY", 40, 362.80, 0, 88),
		mkTrade("demo-t11", "schwab", sAcct, sLbl, "GOOGL", "BUY", 75, 142.30, 0, 82),
		mkTrade("demo-t12", "ibkr", iAcct, iLbl, "SCHD", "BUY", 190.40, 38.50, 0, 76),
		mkTrade("demo-t13", "ibkr", iAcct, iLbl, "AMZN", "BUY", 52.625, 158.90, 0.35, 63),
		mkTrade("demo-t14", "ibkr", iAcct, iLbl, "META", "BUY", 18.25, 412.00, 0.35, 58),
		mkTrade("demo-t15", "ibkr", iAcct, iLbl, "AVGO", "BUY", 32.15, 154.00, 0.35, 38),
		mkTrade("demo-t16", "ibkr", iAcct, iLbl, "AVGO", "SELL", 8.00, 176.50, 0.15, 11),
		mkTrade("demo-t17", "ibkr", iAcct, iLbl, "PLTR", "BUY", 25.00, 46.80, 0.35, 31),
		mkTrade("demo-t18", "ibkr", iAcct, iLbl, "PLTR", "SELL", 25.00, 62.40, 0.20, 6),
		mkDiv("demo-d1", "schwab", sAcct, sLbl, "VOO", 76.95, 52),
		mkDiv("demo-d2", "ibkr", iAcct, iLbl, "SCHD", 49.50, 49),
		mkDiv("demo-d3", "schwab", sAcct, sLbl, "MSFT", 33.20, 34),
		mkDiv("demo-d4", "schwab", sAcct, sLbl, "AAPL", 21.38, 22),
		mkDiv("demo-d5", "ibkr", iAcct, iLbl, "VOO", 34.85, 15),
		mkFlow("demo-int-1", "ibkr", iAcct, iLbl, "INTEREST", -14.25, "IBKR 保证金应计利息扣款", 14),
	}
}

func DemoOrderBook(sym string, price float64) map[string]any {
	if price <= 0 {
		price = 150.0
	}
	bids := make([]map[string]any, 0, 10)
	asks := make([]map[string]any, 0, 10)
	for i := 0; i < 10; i++ {
		step := float64(i)*0.02 + 0.01
		bids = append(bids, map[string]any{
			"price":  math.Round((price-step)*100) / 100,
			"volume": 200 + (i*137)%1800,
			"orders": 2 + (i % 6),
		})
		asks = append(asks, map[string]any{
			"price":  math.Round((price+step)*100) / 100,
			"volume": 180 + (i*173)%1600,
			"orders": 3 + (i % 5),
		})
	}
	return map[string]any{
		"symbol":     strings.ToUpper(sym),
		"bids":       bids,
		"asks":       asks,
		"source":     "demo",
		"updated_at": time.Now().UTC().Format(time.RFC3339),
	}
}

func DemoNews(sym string) []map[string]any {
	u := strings.ToUpper(sym)
	now := time.Now().UTC()
	return []map[string]any{
		{
			"id":      u + "-n1",
			"symbol":  u,
			"title":   fmt.Sprintf("%s 公布季度业务更新：数据中心与云基础设施需求保持强劲", u),
			"source":  "Reuters / moomoo",
			"time":    now.Add(-45 * time.Minute).Format(time.RFC3339),
			"url":     "https://www.moomoo.com/quote/us/" + u,
			"summary": "机构买盘持续聚焦现金流稳健及 AI 资本开支受益标的。",
		},
		{
			"id":      u + "-n2",
			"symbol":  u,
			"title":   fmt.Sprintf("华尔街大行重申 %s 增持评级，关注毛利率持续扩张", u),
			"source":  "Bloomberg",
			"time":    now.Add(-4 * time.Hour).Format(time.RFC3339),
			"url":     "https://www.moomoo.com/quote/us/" + u,
			"summary": "一致预期显示未来四个季度营收维持双位数复合增速。",
		},
		{
			"id":      u + "-n3",
			"symbol":  u,
			"title":   fmt.Sprintf("美股盘中资金流监测：%s 主力大单连续净流入", u),
			"source":  "Folio Radar",
			"time":    now.Add(-14 * time.Hour).Format(time.RFC3339),
			"url":     "https://www.moomoo.com/quote/us/" + u,
			"summary": "机构仓位结构稳定，未见显著高管集中抛售信号。",
		},
	}
}

func DemoFinancials(sym string, price float64) map[string]any {
	if price <= 0 {
		price = 150
	}
	baseEPS := math.Round((price/36.0/4.0)*100) / 100
	if baseEPS < 0.25 {
		baseEPS = 0.45
	}
	hist := make([]map[string]any, 0, 8)
	for i := 8; i >= 1; i-- {
		est := math.Round(baseEPS*(1.0-float64(i)*0.04)*100) / 100
		act := math.Round(est*(1.06+float64(i%3)*0.02)*100) / 100
		hist = append(hist, map[string]any{
			"period":   fmt.Sprintf("Q%d", ((4-(i%4))%4)+1),
			"date":     time.Now().AddDate(0, -3*i, 0).Format("2006-01-02"),
			"eps_est":  est,
			"eps_act":  act,
			"surprise": math.Round(((act-est)/est)*10000) / 100,
		})
	}
	future := make([]map[string]any, 0, 4)
	for i := 1; i <= 4; i++ {
		est := math.Round(baseEPS*(1.0+float64(i)*0.055)*100) / 100
		future = append(future, map[string]any{
			"period":  fmt.Sprintf("FY+%dQ", i),
			"date":    time.Now().AddDate(0, 3*i, 0).Format("2006-01-02"),
			"eps_est": est,
		})
	}
	return map[string]any{
		"symbol":   strings.ToUpper(sym),
		"currency": "USD",
		"estimates": map[string]any{
			"historical": hist,
			"future":     future,
		},
		"revenue_breakdown": []map[string]any{
			{"name": "核心平台与算力产品", "value": 64.2, "yoy": 48.5},
			{"name": "云服务与软件订阅", "value": 24.8, "yoy": 29.1},
			{"name": "其他生态与授权", "value": 11.0, "yoy": 12.4},
		},
		"statements": []map[string]any{
			{"period": "2026 Q3", "revenue": 35100000000, "gross_margin": 74.6, "net_income": 19300000000, "fcf": 16800000000},
			{"period": "2026 Q2", "revenue": 30040000000, "gross_margin": 75.1, "net_income": 16590000000, "fcf": 13480000000},
			{"period": "2026 Q1", "revenue": 26040000000, "gross_margin": 78.4, "net_income": 14880000000, "fcf": 14930000000},
			{"period": "2025 Q4", "revenue": 22100000000, "gross_margin": 76.0, "net_income": 12280000000, "fcf": 11210000000},
		},
		"ratios": map[string]any{
			"gross_margin":     74.6,
			"operating_margin": 62.1,
			"net_margin":       55.0,
			"roe":              48.2,
			"roa":              36.4,
			"current_ratio":    2.85,
			"quick_ratio":      2.42,
			"debt_to_equity":   19.4,
			"eps_growth_ttm":   68.5,
			"div_growth_3y":    12.0,
		},
		"source": "demo",
	}
}

func DemoSmartMoney(sym string) map[string]any {
	now := time.Now().UTC()
	histFlow := make([]map[string]any, 0, 30)
	for i := 29; i >= 0; i-- {
		d := now.AddDate(0, 0, -i)
		mainNet := math.Round((math.Sin(float64(i)*0.45)*42+12)*1e6*100) / 100
		histFlow = append(histFlow, map[string]any{
			"date":     d.Format("2006-01-02"),
			"main_net": mainNet,
			"net":      math.Round(mainNet*1.18*100) / 100,
		})
	}
	return map[string]any{
		"symbol":       strings.ToUpper(sym),
		"history_flow": histFlow,
		"overview": map[string]any{
			"institution_pct":   67.8,
			"institution_count": 3840,
			"insider_pct":       4.12,
		},
		"changes": map[string]any{
			"increased_count":   1820,
			"decreased_count":   1140,
			"held_count":        880,
			"net_change_shares": 26300000,
		},
		"insiders": []map[string]any{
			{"name": "Chief Financial Officer", "action": "SELL", "shares": 12500, "price": 141.20, "date": now.AddDate(0, 0, -9).Format("2006-01-02"), "note": "10b5-1 预定减持计划"},
			{"name": "Independent Director", "action": "BUY", "shares": 2500, "price": 134.80, "date": now.AddDate(0, 0, -24).Format("2006-01-02"), "note": "公开市场增持"},
		},
		"institutions": []map[string]any{
			{"name": "Vanguard Group Inc", "shares": 2140000000, "pct": 8.72, "change_shares": 18400000},
			{"name": "BlackRock Inc", "shares": 1820000000, "pct": 7.41, "change_shares": 12100000},
			{"name": "Fidelity Management", "shares": 980000000, "pct": 3.99, "change_shares": -4200000},
			{"name": "State Street Corp", "shares": 910000000, "pct": 3.71, "change_shares": 5600000},
			{"name": "Geode Capital Management", "shares": 520000000, "pct": 2.12, "change_shares": 3100000},
		},
		"ark": map[string]any{
			"dynamic_type":          "CONTINUOUS_SAME_DIRECTION",
			"last_transaction_date": now.AddDate(0, 0, -3).Format("2006-01-02"),
			"net_shares":            42800,
			"transaction_count":     3,
		},
		"source": "demo",
	}
}

func DemoSignals(sym string) map[string]any {
	return map[string]any{
		"symbol": strings.ToUpper(sym),
		"shape": map[string]any{
			"shape_name": "上升三角形整理",
			"direction":  "BULLISH",
			"forecast":   "+6.8%",
		},
		"backtest": map[string]any{
			"indicator":      "MACD 金叉信号",
			"occurs_total":   64,
			"probability_up": 62.5,
			"avg_change_pct": 3.42,
			"max_up_pct":     14.80,
			"max_down_pct":   -7.20,
		},
		"chains": []map[string]any{
			{"name": "美股 AI 算力与数据中心基础设施", "role": "核心芯片与系统环节", "change_pct": 2.84},
			{"name": "企业级云软件与大模型生态", "role": "下游算力采购与部署", "change_pct": 1.65},
		},
		"source": "demo",
	}
}

func DemoSECFilings(sym string) []map[string]any {
	u := strings.ToUpper(strings.TrimSpace(sym))
	now := time.Now().UTC()
	return []map[string]any{
		{
			"form":             "10-Q",
			"form_label":       "季报 (10-Q)",
			"filing_date":      now.AddDate(0, 0, -18).Format("2006-01-02"),
			"report_date":      now.AddDate(0, -1, 0).Format("2006-01-02"),
			"accession_number": "0000000000-26-000101",
			"description":      u + " Quarterly Report (SEC EDGAR 演示条目)",
			"url":              "https://www.sec.gov/edgar/searchedgar/companysearch",
		},
		{
			"form":             "8-K",
			"form_label":       "重大事件 (8-K)",
			"filing_date":      now.AddDate(0, 0, -32).Format("2006-01-02"),
			"report_date":      now.AddDate(0, 0, -32).Format("2006-01-02"),
			"accession_number": "0000000000-26-000089",
			"description":      u + " Current Report — Results of Operations & Guidance",
			"url":              "https://www.sec.gov/edgar/searchedgar/companysearch",
		},
		{
			"form":             "4",
			"form_label":       "高管交易 (Form 4)",
			"filing_date":      now.AddDate(0, 0, -45).Format("2006-01-02"),
			"report_date":      now.AddDate(0, 0, -46).Format("2006-01-02"),
			"accession_number": "0000000000-26-000074",
			"description":      u + " Statement of Changes in Beneficial Ownership",
			"url":              "https://www.sec.gov/edgar/searchedgar/companysearch",
		},
		{
			"form":             "10-K",
			"form_label":       "年报 (10-K)",
			"filing_date":      now.AddDate(0, -4, 0).Format("2006-01-02"),
			"report_date":      now.AddDate(0, -5, 0).Format("2006-01-02"),
			"accession_number": "0000000000-26-000012",
			"description":      u + " Annual Report pursuant to Section 13 or 15(d)",
			"url":              "https://www.sec.gov/edgar/searchedgar/companysearch",
		},
	}
}
