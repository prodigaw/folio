package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"folio/internal/app/auth"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

// --- P3: System Telemetry & Prometheus Metrics ---

func (s *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	ownerSSE, demoSSE := 0, 0
	if s.hub != nil {
		ownerSSE, demoSSE = s.hub.RoleCounts()
	}
	sqlW, sqlE, sqlN := s.store.WriteMetrics()
	snap := s.metrics.Snapshot(ownerSSE, demoSSE, sqlW, sqlE, sqlN)

	fmtParam := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if fmtParam == "prometheus" || strings.Contains(r.Header.Get("Accept"), "text/plain") {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(snap.RenderPrometheus()))
		return
	}
	WriteOK(w, http.StatusOK, snap)
}

// --- P2: Cloud-Synced Workspace Layout ---

func (s *Server) buildWorkspaceLayoutPayload(ctx context.Context, id auth.Identity) (map[string]any, error) {
	if id.IsDemo {
		return map[string]any{"synced": false, "readonly": true, "layout": nil}, nil
	}
	raw, upd, ok, err := s.store.GetWorkspaceLayout(ctx, "default")
	if err != nil {
		return nil, err
	}
	if !ok || raw == "" {
		return map[string]any{"synced": false, "readonly": false, "layout": nil}, nil
	}
	var parsed any
	if json.Unmarshal([]byte(raw), &parsed) != nil {
		return map[string]any{"synced": false, "readonly": false, "layout": nil}, nil
	}
	return map[string]any{"synced": true, "readonly": false, "layout": parsed, "updated_at": upd}, nil
}

func (s *Server) handleGetWorkspaceLayout(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	payload, err := s.buildWorkspaceLayoutPayload(r.Context(), id)
	if err != nil {
		slog.Error("workspace layout error", "err", err)
		WriteError(w, http.StatusInternalServerError, "layout_error", "读取工作台布局失败")
		return
	}
	WriteOKCacheable(w, r, "layout:"+string(id.Mode), payload)
}

func (s *Server) handleSaveWorkspaceLayout(w http.ResponseWriter, r *http.Request) {
	const maxLayoutBytes = 128 * 1024
	var body struct {
		Layout json.RawMessage `json:"layout"`
	}
	if err := DecodeJSON(r, maxLayoutBytes+4096, &body); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	trimmed := strings.TrimSpace(string(body.Layout))
	if trimmed == "" || trimmed == "null" {
		WriteError(w, http.StatusBadRequest, "empty_layout", "layout 不能为空")
		return
	}
	if len(trimmed) > maxLayoutBytes {
		WriteError(w, http.StatusRequestEntityTooLarge, "layout_too_large", "工作台布局体积不能超过 128 KB")
		return
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(trimmed), &obj); err != nil || obj == nil {
		WriteError(w, http.StatusBadRequest, "invalid_layout", "layout 必须为合法的 JSON 对象")
		return
	}
	upd, err := s.store.SaveWorkspaceLayout(r.Context(), "default", trimmed)
	if err != nil {
		slog.Error("workspace layout save error", "err", err)
		WriteError(w, http.StatusInternalServerError, "layout_save_error", "保存工作台布局失败")
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, map[string]any{"saved": true, "updated_at": upd})
}

// --- P4: Strategy & Risk Lab Endpoints ---

func parseOptionalFloatRange(raw string, def, minVal, maxVal float64) (float64, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return def, true
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) || v < minVal || v > maxVal {
		return 0, false
	}
	return v, true
}

func (s *Server) handleLabTaxHarvest(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	stRate, ok := parseOptionalFloatRange(r.URL.Query().Get("st_rate"), 35.0, 0.0, 55.0)
	if !ok {
		WriteError(w, http.StatusBadRequest, "invalid_tax_rate", "短期税率 st_rate 须为 0%–55% 之间的有效数字")
		return
	}
	ltRate, ok := parseOptionalFloatRange(r.URL.Query().Get("lt_rate"), 15.0, 0.0, 35.0)
	if !ok {
		WriteError(w, http.StatusBadRequest, "invalid_tax_rate", "长期税率 lt_rate 须为 0%–35% 之间的有效数字")
		return
	}
	account := clampQueryStr(r.URL.Query().Get("account"), 128)
	ttl := 30 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 120 * time.Second
	}
	if id.IsDemo && !isDemoCacheableAccountFilter(account) {
		ttl = 0
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	cacheKey := fmt.Sprintf("lab-tax-harvest:%s:%.2f:%.2f:%s", id.Mode, stRate, ltRate, account)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "lab-tax-harvest:"+string(id.Mode), ttl, ver, !id.IsDemo, false, func(ctx context.Context) (any, error) {
		return s.labSvc.TaxHarvest(ctx, stRate, ltRate, account, id.IsDemo)
	}, func(err error) {
		slog.Error("lab endpoint error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "lab_error", "策略分析计算失败")
	})
}

func (s *Server) handleLabRebalance(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	var req domain.RebalanceRequest
	if err := DecodeJSON(r, 64*1024, &req); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	if req.Account == "" {
		req.Account = r.URL.Query().Get("account")
	}
	req.Account = clampQueryStr(req.Account, 128)
	if math.IsNaN(req.ExtraCash) || math.IsInf(req.ExtraCash, 0) || req.ExtraCash < 0 || req.ExtraCash > 1e9 {
		WriteError(w, http.StatusBadRequest, "invalid_rebalance_param", "模拟追加现金须在 0 至 10 亿美元之间")
		return
	}
	if math.IsNaN(req.DriftThreshold) || math.IsInf(req.DriftThreshold, 0) || req.DriftThreshold < 0 || req.DriftThreshold > 50 {
		WriteError(w, http.StatusBadRequest, "invalid_rebalance_param", "偏离触发阈值须在 0%–50% 之间")
		return
	}
	weightSum := 0.0
	for _, t := range req.Targets {
		if math.IsNaN(t.TargetWeight) || math.IsInf(t.TargetWeight, 0) || t.TargetWeight < 0 || t.TargetWeight > 100 {
			WriteError(w, http.StatusBadRequest, "invalid_rebalance_weights", "单只标的目标权重须在 0%–100% 之间")
			return
		}
		weightSum += t.TargetWeight
	}
	if weightSum > 100.05 {
		WriteError(w, http.StatusBadRequest, "invalid_rebalance_weights", "目标权重合计不能超过 100%")
		return
	}
	plan, err := s.labSvc.Rebalance(r.Context(), req, id.IsDemo)
	if err != nil {
		slog.Error("lab endpoint error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "lab_error", "策略分析计算失败")
		return
	}
	WriteOK(w, http.StatusOK, plan)
}

func (s *Server) handleLabStressTest(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	account := clampQueryStr(r.URL.Query().Get("account"), 128)
	ttl := 30 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 120 * time.Second
	}
	if id.IsDemo && !isDemoCacheableAccountFilter(account) {
		ttl = 0
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	cacheKey := fmt.Sprintf("lab-stress:%s:%s", id.Mode, account)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "lab-stress:"+string(id.Mode), ttl, ver, !id.IsDemo, false, func(ctx context.Context) (any, error) {
		return s.labSvc.StressTest(ctx, account, id.IsDemo)
	}, func(err error) {
		slog.Error("lab endpoint error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "lab_error", "策略分析计算失败")
	})
}

func (s *Server) handleLabOptionOverlay(w http.ResponseWriter, r *http.Request) {
	var req domain.OptionOverlayRequest
	if err := DecodeJSON(r, 16*1024, &req); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	strat := strings.ToUpper(strings.TrimSpace(req.Strategy))
	if strat != "" && strat != "COVERED_CALL" && strat != "CASH_SECURED_PUT" {
		WriteError(w, http.StatusBadRequest, "invalid_option_param", "策略仅支持 COVERED_CALL 或 CASH_SECURED_PUT")
		return
	}
	if math.IsNaN(req.SpotPrice) || math.IsInf(req.SpotPrice, 0) || req.SpotPrice <= 0 {
		WriteError(w, http.StatusBadRequest, "invalid_option_param", "现价必须大于 0")
		return
	}
	if math.IsNaN(req.Strike) || math.IsInf(req.Strike, 0) || req.Strike <= 0 {
		WriteError(w, http.StatusBadRequest, "invalid_option_param", "行权价必须大于 0")
		return
	}
	if req.DTEDays < 1 || req.DTEDays > 1825 {
		WriteError(w, http.StatusBadRequest, "invalid_option_param", "到期天数须在 1–1825 天之间")
		return
	}
	if math.IsNaN(req.IVPct) || math.IsInf(req.IVPct, 0) || req.IVPct < 1 || req.IVPct > 500 {
		WriteError(w, http.StatusBadRequest, "invalid_option_param", "隐含波动率 IV 须在 1%–500% 之间")
		return
	}
	if req.Contracts < 1 || req.Contracts > 10000 {
		WriteError(w, http.StatusBadRequest, "invalid_option_param", "合约张数须在 1–10000 之间")
		return
	}
	if math.IsNaN(req.CostBasis) || math.IsInf(req.CostBasis, 0) || req.CostBasis < 0 {
		WriteError(w, http.StatusBadRequest, "invalid_option_param", "持仓成本价不能为负数")
		return
	}
	if math.IsNaN(req.RiskFree) || math.IsInf(req.RiskFree, 0) || req.RiskFree < 0 || req.RiskFree > 25 {
		WriteError(w, http.StatusBadRequest, "invalid_option_param", "无风险利率须在 0%–25% 之间")
		return
	}
	WriteOK(w, http.StatusOK, domain.EstimateOptionOverlay(req))
}

func (s *Server) handleLabBriefing(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	useLLM := r.URL.Query().Get("llm") == "1"
	account := clampQueryStr(r.URL.Query().Get("account"), 128)
	ttl := 30 * time.Second
	if id.IsDemo || s.isOffMarketNow() {
		ttl = 120 * time.Second
	}
	if useLLM || (id.IsDemo && !isDemoCacheableAccountFilter(account)) {
		ttl = 0
	}
	var ver int64
	if !id.IsDemo && s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	cacheKey := fmt.Sprintf("lab-briefing:%s:%v:%s", id.Mode, useLLM, account)
	s.writeCachedEndpointVersioned(w, r, cacheKey, "lab-briefing:"+string(id.Mode), ttl, ver, !id.IsDemo, false, func(ctx context.Context) (any, error) {
		return s.labSvc.Briefing(ctx, useLLM, account, id.IsDemo)
	}, func(err error) {
		slog.Error("lab endpoint error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "lab_error", "策略分析计算失败")
	})
}

// --- P4: Multi-Channel Real-Time Alerts ---

func (s *Server) handleListAlerts(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	rules, err := s.alertSvc.ListRules(r.Context(), id.IsDemo)
	if err != nil {
		slog.Error("list alerts error", "err", err)
		WriteError(w, http.StatusInternalServerError, "alert_error", "读取告警规则失败")
		return
	}
	events, _ := s.alertSvc.ListEvents(r.Context(), 40, id.IsDemo)
	WriteOK(w, http.StatusOK, map[string]any{
		"rules":    rules,
		"events":   events,
		"readonly": id.IsDemo,
	})
}

func (s *Server) handleSaveAlert(w http.ResponseWriter, r *http.Request) {
	var rec sqlite.AlertRuleRecord
	if err := DecodeJSON(r, 32*1024, &rec); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	saved, err := s.alertSvc.SaveRule(r.Context(), rec)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_alert", err.Error())
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusCreated, map[string]any{"rule": saved})
}

func (s *Server) handleDeleteAlert(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		WriteError(w, http.StatusBadRequest, "missing_id", "缺少告警规则 ID")
		return
	}
	if err := s.alertSvc.DeleteRule(r.Context(), id); err != nil {
		slog.Error("delete alert error", "id", id, "err", err)
		WriteError(w, http.StatusInternalServerError, "delete_error", "删除告警规则失败")
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, map[string]any{"deleted": id})
}

func (s *Server) handleEvaluateAlerts(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	pf, err := s.engine.PortfolioSummaryLite(ctx)
	if err != nil {
		slog.Error("evaluate alerts portfolio error", "err", err)
		WriteError(w, http.StatusInternalServerError, "alert_eval_error", "评估告警失败")
		return
	}
	rules, _ := s.store.ListAlertRules(ctx)
	syms := make([]string, 0, len(pf.Positions)+len(rules))
	seen := make(map[string]bool, len(pf.Positions)+len(rules))
	for _, p := range pf.Positions {
		u := strings.ToUpper(strings.TrimSpace(p.Symbol))
		if u != "" && !seen[u] {
			seen[u] = true
			syms = append(syms, u)
		}
	}
	for _, rule := range rules {
		u := strings.ToUpper(strings.TrimSpace(rule.Symbol))
		if u != "" && !seen[u] {
			seen[u] = true
			syms = append(syms, u)
		}
	}
	qMap, _ := s.store.GetQuotesBySymbols(ctx, syms, false)
	margins, _ := s.store.ListMarginSnapshots(ctx)
	fired, err := s.alertSvc.Evaluate(ctx, pf, qMap, margins)
	if err != nil {
		slog.Error("evaluate alerts error", "err", err)
		WriteError(w, http.StatusInternalServerError, "alert_eval_error", "评估告警失败")
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, map[string]any{
		"triggered": fired,
		"count":     len(fired),
	})
}
