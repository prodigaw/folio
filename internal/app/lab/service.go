package lab

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"sort"
	"strings"
	"time"

	"folio/internal/app/demo"
	"folio/internal/app/ledger"
	syncengine "folio/internal/app/sync"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

type Service struct {
	store     *sqlite.Store
	clock     *domain.MarketClock
	demoSvc   *demo.Service
	engine    *syncengine.Engine
	ledgerSvc *ledger.Service
	httpCli   *http.Client
}

func NewService(
	store *sqlite.Store,
	clock *domain.MarketClock,
	demoSvc *demo.Service,
	engine *syncengine.Engine,
	ledgerSvc *ledger.Service,
) *Service {
	return &Service{
		store:     store,
		clock:     clock,
		demoSvc:   demoSvc,
		engine:    engine,
		ledgerSvc: ledgerSvc,
		httpCli:   security.NewSSRFProtectedHTTPClient(20 * time.Second),
	}
}

func fmtUSD(v float64, signed bool) string {
	sign := ""
	if v < 0 {
		sign = "-"
	} else if signed && v > 0 {
		sign = "+"
	}
	abs := math.Abs(v)
	raw := fmt.Sprintf("%.2f", abs)
	parts := strings.SplitN(raw, ".", 2)
	intPart := parts[0]
	n := len(intPart)
	if n > 3 {
		var b strings.Builder
		rem := n % 3
		if rem > 0 {
			b.WriteString(intPart[:rem])
		}
		for i := rem; i < n; i += 3 {
			if b.Len() > 0 {
				b.WriteByte(',')
			}
			b.WriteString(intPart[i : i+3])
		}
		intPart = b.String()
	}
	return sign + "$" + intPart + "." + parts[1]
}

func (s *Service) portfolioAndMargins(ctx context.Context, account string, isDemo bool) (domain.PortfolioSummary, []domain.MarginSnapshot, error) {
	var pf domain.PortfolioSummary
	var margins []domain.MarginSnapshot
	if isDemo {
		pf = s.demoSvc.PortfolioSummary(ctx)
		margins = demo.BuildDemoMarginSnapshots(pf)
	} else {
		var err error
		pf, err = s.engine.PortfolioSummary(ctx)
		if err != nil {
			return domain.PortfolioSummary{}, nil, err
		}
		margins, _ = s.store.ListMarginSnapshots(ctx)
	}
	if acct := strings.TrimSpace(account); acct != "" && !strings.EqualFold(acct, "ALL") {
		pf = domain.FilterPortfolioByAccount(pf, acct)
		margins = domain.FilterMarginsByAccount(margins, acct)
	}
	return pf, margins, nil
}

func (s *Service) TaxHarvest(ctx context.Context, stRate, ltRate float64, account string, isDemo bool) (domain.TaxHarvestReport, error) {
	pf, _, err := s.portfolioAndMargins(ctx, account, isDemo)
	if err != nil {
		return domain.TaxHarvestReport{}, err
	}
	return s.taxHarvestWithPortfolio(ctx, pf, stRate, ltRate, account, isDemo), nil
}

func (s *Service) taxHarvestWithPortfolio(ctx context.Context, pf domain.PortfolioSummary, stRate, ltRate float64, account string, isDemo bool) domain.TaxHarvestReport {
	var openLots []domain.OpenTaxLot
	var txs []domain.BrokerTransaction
	if s.ledgerSvc != nil {
		acctParam := strings.TrimSpace(account)
		if strings.EqualFold(acctParam, "ALL") {
			acctParam = ""
		}
		openLots, txs, _ = s.ledgerSvc.OpenLotsAndRecentTxs(ctx, acctParam, 60, isDemo)
	}
	return domain.ComputeTaxHarvest(pf, openLots, txs, stRate, ltRate, time.Now().UTC())
}

func (s *Service) Rebalance(ctx context.Context, req domain.RebalanceRequest, isDemo bool) (domain.RebalancePlan, error) {
	pf, _, err := s.portfolioAndMargins(ctx, req.Account, isDemo)
	if err != nil {
		return domain.RebalancePlan{}, err
	}
	var openLots []domain.OpenTaxLot
	if s.ledgerSvc != nil {
		acctParam := strings.TrimSpace(req.Account)
		if strings.EqualFold(acctParam, "ALL") {
			acctParam = ""
		}
		openLots, _ = s.ledgerSvc.OpenLots(ctx, "", acctParam, "", isDemo)
	}
	extraPrices := map[string]float64{}
	var qMap map[string]domain.Quote
	if isDemo && s.demoSvc != nil {
		qMap = s.demoSvc.GetQuotes(ctx)
	} else if s.store != nil && len(req.Targets) > 0 {
		heldSyms := make(map[string]bool, len(pf.Positions))
		for _, p := range pf.Positions {
			if p.LastPrice != nil && *p.LastPrice > 0 {
				heldSyms[strings.ToUpper(strings.TrimSpace(p.Symbol))] = true
			}
		}
		needSyms := make([]string, 0, len(req.Targets))
		seen := make(map[string]bool, len(req.Targets))
		for _, t := range req.Targets {
			u := strings.ToUpper(strings.TrimSpace(t.Symbol))
			if u != "" && !heldSyms[u] && !seen[u] {
				seen[u] = true
				needSyms = append(needSyms, u)
			}
		}
		if len(needSyms) > 0 {
			qMap, _ = s.store.GetQuotesBySymbols(ctx, needSyms, false)
		}
	}
	for sym, q := range qMap {
		if q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
			extraPrices[strings.ToUpper(sym)] = domain.Float64(*q.LastPrice, 4)
		}
	}
	return domain.ComputeRebalanceWithPrices(pf, openLots, extraPrices, req), nil
}

func (s *Service) StressTest(ctx context.Context, account string, isDemo bool) (domain.StressTestReport, error) {
	pf, margins, err := s.portfolioAndMargins(ctx, account, isDemo)
	if err != nil {
		return domain.StressTestReport{}, err
	}
	return domain.ComputeStressTest(pf, margins), nil
}

type BriefingSection struct {
	Title    string   `json:"title"`
	Severity string   `json:"severity"` // info | success | warning | danger
	Bullets  []string `json:"bullets"`
}

type PortfolioBriefing struct {
	GeneratedAt   string                  `json:"generated_at"`
	MarketSession string                  `json:"market_session"`
	Headline      string                  `json:"headline"`
	AINarrative   string                  `json:"ai_narrative,omitempty"`
	AIProvider    string                  `json:"ai_provider"`
	Sections      []BriefingSection       `json:"sections"`
	FXExposure    []domain.FXCurrencyView `json:"fx_exposure"`
	MCPContext    map[string]any          `json:"mcp_context"`
}

func (s *Service) Briefing(ctx context.Context, useLLM bool, account string, isDemo bool) (PortfolioBriefing, error) {
	pf, margins, err := s.portfolioAndMargins(ctx, account, isDemo)
	if err != nil {
		return PortfolioBriefing{}, err
	}
	harvest := s.taxHarvestWithPortfolio(ctx, pf, 20, 20, account, isDemo)
	stress := domain.ComputeStressTest(pf, margins)
	fx := domain.ComputeFXExposure(pf)

	session := s.clock.EffectiveSession(time.Now())
	nav := pf.TotalAssets
	if nav <= 0 {
		nav = pf.MarketValue + pf.Cash
	}
	cashPct := 0.0
	if nav > 0 {
		cashPct = math.Round((pf.Cash/nav)*10000) / 100
	}
	dayPct := 0.0
	if pf.DayChangePct != nil {
		dayPct = *pf.DayChangePct
	}

	// Find best/worst movers today
	sortedByDay := append([]domain.AggregatedPosition(nil), pf.Positions...)
	sort.Slice(sortedByDay, func(i, j int) bool {
		a, b := 0.0, 0.0
		if sortedByDay[i].DayChangePct != nil {
			a = *sortedByDay[i].DayChangePct
		}
		if sortedByDay[j].DayChangePct != nil {
			b = *sortedByDay[j].DayChangePct
		}
		return a > b
	})

	attrBullets := []string{
		fmt.Sprintf("总净资产 %s（持仓 %s / 现金 %s，现金仓位 %.1f%%），共持有 %d 只美股/ETF。", fmtUSD(nav, false), fmtUSD(pf.MarketValue, false), fmtUSD(pf.Cash, false), cashPct, len(pf.Positions)),
		fmt.Sprintf("今日组合变动 %+.2f%%（%s），组合加权 Beta %.2f，估算年化波动率 %.1f%%。", dayPct, fmtUSD(pf.DayChange, true), stress.PortfolioBeta, stress.EstAnnualVolPct),
	}
	if len(sortedByDay) > 0 {
		top := sortedByDay[0]
		bot := sortedByDay[len(sortedByDay)-1]
		topP, botP := 0.0, 0.0
		if top.DayChangePct != nil {
			topP = *top.DayChangePct
		}
		if bot.DayChangePct != nil {
			botP = *bot.DayChangePct
		}
		topW, botW := 0.0, 0.0
		if top.Weight != nil {
			topW = *top.Weight
		}
		if bot.Weight != nil {
			botW = *bot.Weight
		}
		attrBullets = append(attrBullets, fmt.Sprintf("领涨标的：%s（%+.2f%%，权重 %.1f%%）；最弱标的：%s（%+.2f%%，权重 %.1f%%）。", top.Symbol, topP, topW, bot.Symbol, botP, botW))
	}

	riskSeverity := "info"
	riskBullets := []string{
		fmt.Sprintf("前三大重仓合计占比 %.1f%%（集中度 HHI = %.0f）；95%% 月度在险价值 VaR ≈ %s，尾部 CVaR ≈ %s。", stress.Top3WeightPct, stress.ConcentrationHHI, fmtUSD(-stress.MonthlyVaR95, false), fmtUSD(-stress.MonthlyCVaR95, false)),
	}
	if stress.Top3WeightPct > 55 {
		riskSeverity = "warning"
		riskBullets = append(riskBullets, "前三大持仓集中度偏高（>55%），建议在「智能再平衡」面板模拟向宽基 ETF 分散权重。")
	}
	for _, m := range margins {
		if m.IsInCall || (m.MaintenanceReq > 0 && m.CushionPct < 30) {
			riskSeverity = "danger"
			acctDisp := strings.TrimSpace(m.AccountLabel)
			if acctDisp == "" {
				if rawID := strings.TrimSpace(m.AccountID); len(rawID) >= 4 {
					acctDisp = "****" + rawID[len(rawID)-4:]
				} else {
					acctDisp = "保证金账户"
				}
			}
			riskBullets = append(riskBullets, fmt.Sprintf("账户 %s 保证金安全缓冲偏低（%.1f%%），请优先关注极端行情下的维持保证金缺口。", acctDisp, m.CushionPct))
		}
	}

	taxBullets := []string{}
	if harvest.CandidateCount > 0 {
		taxBullets = append(taxBullets, fmt.Sprintf("扫描到 %d 笔可收割浮亏税批，累计潜在亏损 %s，预计可抵扣税额 %s（无洗售风险净可节税 %s）。", harvest.CandidateCount, fmtUSD(math.Abs(harvest.TotalHarvestLoss), false), fmtUSD(harvest.TotalEstSavings, false), fmtUSD(harvest.CleanSavings, false)))
	} else {
		taxBullets = append(taxBullets, "当前未发现显著浮亏税批，HIFO 成本基数保持健康。")
	}
	if harvest.WashSaleFlagged > 0 {
		taxBullets = append(taxBullets, fmt.Sprintf("注意：有 %d 笔批次近 30 天存在同标的买入/DRIP 记录，卖出前请核对 IRS §1091 洗售（Wash Sale）窗口。", harvest.WashSaleFlagged))
	}

	headline := fmt.Sprintf("Folio 组合简报 · %s · Beta %.2f · 今日 %+.2f%%", domain.SessionLabel(session), stress.PortfolioBeta, dayPct)

	topPosBrief := make([]map[string]any, 0, minInt(10, len(pf.Positions)))
	for i, p := range pf.Positions {
		if i >= 10 {
			break
		}
		sec := ""
		if p.Fund != nil {
			sec, _ = p.Fund["sector"].(string)
		}
		topPosBrief = append(topPosBrief, map[string]any{
			"symbol":     p.Symbol,
			"weight_pct": p.Weight,
			"day_pct":    p.DayChangePct,
			"un_pl_pct":  p.UnrealizedPct,
			"sector":     sec,
		})
	}
	mcpCtx := map[string]any{
		"schema":           "folio.mcp.portfolio_context.v1",
		"generated_at":     time.Now().UTC().Format(time.RFC3339),
		"market_session":   session,
		"holding_count":    len(pf.Positions),
		"cash_ratio_pct":   cashPct,
		"portfolio_beta":   stress.PortfolioBeta,
		"est_annual_vol":   stress.EstAnnualVolPct,
		"top3_weight_pct":  stress.Top3WeightPct,
		"day_change_pct":   dayPct,
		"harvest_lots":     harvest.CandidateCount,
		"est_tax_savings":  harvest.CleanSavings,
		"top_positions":    topPosBrief,
		"stress_scenarios": stress.Scenarios,
	}

	aiProvider := "deterministic-engine"
	aiNarrative := ""
	if useLLM && !isDemo {
		if narr, prov := s.tryOptionalLLM(ctx, headline, mcpCtx); narr != "" {
			aiNarrative = narr
			aiProvider = prov
		}
	}

	return PortfolioBriefing{
		GeneratedAt:   time.Now().UTC().Format(time.RFC3339),
		MarketSession: session,
		Headline:      headline,
		AINarrative:   aiNarrative,
		AIProvider:    aiProvider,
		Sections: []BriefingSection{
			{Title: "组合净值与今日归因", Severity: "info", Bullets: attrBullets},
			{Title: "尾部风险与保证金压力", Severity: riskSeverity, Bullets: riskBullets},
			{Title: "HIFO 税务优化与洗售窗口", Severity: "success", Bullets: taxBullets},
		},
		FXExposure: fx,
		MCPContext: mcpCtx,
	}, nil
}

// tryOptionalLLM optionally calls an OpenAI-compatible endpoint if AI_API_KEY is configured in environment.
// Strict M-6 privacy: redacts all dollar figures and monetary fields before sending context externally.
func (s *Service) tryOptionalLLM(ctx context.Context, headline string, mcpCtx map[string]any) (string, string) {
	apiKey := strings.TrimSpace(os.Getenv("AI_API_KEY"))
	if apiKey == "" {
		return "", ""
	}
	baseURL := strings.TrimRight(strings.TrimSpace(os.Getenv("AI_BASE_URL")), "/")
	if baseURL == "" {
		baseURL = "https://api.openai.com/v1"
	}
	endpoint := baseURL + "/chat/completions"
	if _, err := security.ValidateSafeExternalURL(endpoint); err != nil {
		return "", ""
	}
	model := strings.TrimSpace(os.Getenv("AI_MODEL"))
	if model == "" {
		model = "gpt-4o-mini"
	}
	redactedCtx := map[string]any{}
	for k, v := range mcpCtx {
		switch k {
		case "est_tax_savings", "nav", "market_value", "cash", "day_change", "unrealized_pl", "var_95_monthly", "cvar_95_monthly":
			continue
		case "stress_scenarios":
			if scList, ok := v.([]domain.StressScenario); ok {
				slim := make([]map[string]any, 0, len(scList))
				for _, sc := range scList {
					slim = append(slim, map[string]any{
						"id":               sc.ID,
						"name":             sc.Name,
						"market_shock_pct": sc.MarketShockPct,
						"portfolio_impact": sc.PortfolioImpact,
						"worst_symbol":     sc.WorstSymbol,
						"worst_symbol_pct": sc.WorstSymbolPct,
						"margin_call_risk": sc.MarginCallRisk,
					})
				}
				redactedCtx[k] = slim
				continue
			}
		}
		redactedCtx[k] = v
	}
	ctxJSON, _ := json.Marshal(redactedCtx)
	safeHeadline := headline
	reqBody := map[string]any{
		"model": model,
		"messages": []map[string]string{
			{"role": "system", "content": "你是资深美股组合风控与税务顾问，请用简明中文分 3 点给出可执行的组合诊断与下一步动作建议，控制在 220 字以内。"},
			{"role": "user", "content": safeHeadline + "\n组合结构 JSON:\n" + string(ctxJSON)},
		},
		"temperature": 0.3,
		"max_tokens":  400,
	}
	b, _ := json.Marshal(reqBody)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(b))
	if err != nil {
		return "", ""
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.httpCli.Do(req)
	if err != nil {
		return "", ""
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return "", ""
	}
	var parsed struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&parsed) == nil && len(parsed.Choices) > 0 {
		return strings.TrimSpace(parsed.Choices[0].Message.Content), model
	}
	return "", ""
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
