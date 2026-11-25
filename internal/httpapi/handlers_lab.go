package httpapi

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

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

func (s *Server) handleGetWorkspaceLayout(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	if id.IsDemo {
		WriteOK(w, http.StatusOK, map[string]any{"synced": false, "readonly": true, "layout": nil})
		return
	}
	raw, upd, ok, err := s.store.GetWorkspaceLayout(r.Context(), "default")
	if err != nil {
		slog.Error("workspace layout error", "err", err)
		WriteError(w, http.StatusInternalServerError, "layout_error", "读取工作台布局失败")
		return
	}
	if !ok || raw == "" {
		WriteOK(w, http.StatusOK, map[string]any{"synced": false, "readonly": false, "layout": nil})
		return
	}
	var parsed any
	if json.Unmarshal([]byte(raw), &parsed) != nil {
		WriteOK(w, http.StatusOK, map[string]any{"synced": false, "readonly": false, "layout": nil})
		return
	}
	WriteOK(w, http.StatusOK, map[string]any{"synced": true, "readonly": false, "layout": parsed, "updated_at": upd})
}

func (s *Server) handleSaveWorkspaceLayout(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Layout json.RawMessage `json:"layout"`
	}
	if err := DecodeJSON(r, 512*1024, &body); err != nil {
		WriteError(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	if len(body.Layout) == 0 || string(body.Layout) == "null" {
		WriteError(w, http.StatusBadRequest, "empty_layout", "layout 不能为空")
		return
	}
	upd, err := s.store.SaveWorkspaceLayout(r.Context(), "default", string(body.Layout))
	if err != nil {
		slog.Error("workspace layout save error", "err", err)
		WriteError(w, http.StatusInternalServerError, "layout_save_error", "保存工作台布局失败")
		return
	}
	WriteOK(w, http.StatusOK, map[string]any{"saved": true, "updated_at": upd})
}

// --- P4: Strategy & Risk Lab Endpoints ---

func (s *Server) handleLabTaxHarvest(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	stRate, _ := strconv.ParseFloat(r.URL.Query().Get("st_rate"), 64)
	ltRate, _ := strconv.ParseFloat(r.URL.Query().Get("lt_rate"), 64)
	rep, err := s.labSvc.TaxHarvest(r.Context(), stRate, ltRate, id.IsDemo)
	if err != nil {
		slog.Error("lab endpoint error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "lab_error", "策略分析计算失败")
		return
	}
	WriteOK(w, http.StatusOK, rep)
}

func (s *Server) handleLabRebalance(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	var req domain.RebalanceRequest
	if err := DecodeJSON(r, 64*1024, &req); err != nil {
		WriteError(w, http.StatusBadRequest, "bad_request", err.Error())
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
	rep, err := s.labSvc.StressTest(r.Context(), id.IsDemo)
	if err != nil {
		slog.Error("lab endpoint error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "lab_error", "策略分析计算失败")
		return
	}
	WriteOK(w, http.StatusOK, rep)
}

func (s *Server) handleLabOptionOverlay(w http.ResponseWriter, r *http.Request) {
	var req domain.OptionOverlayRequest
	if err := DecodeJSON(r, 16*1024, &req); err != nil {
		WriteError(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	WriteOK(w, http.StatusOK, domain.EstimateOptionOverlay(req))
}

func (s *Server) handleLabBriefing(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	useLLM := r.URL.Query().Get("llm") == "1"
	rep, err := s.labSvc.Briefing(r.Context(), useLLM, id.IsDemo)
	if err != nil {
		slog.Error("lab endpoint error", "path", r.URL.Path, "err", err)
		WriteError(w, http.StatusInternalServerError, "lab_error", "策略分析计算失败")
		return
	}
	WriteOK(w, http.StatusOK, rep)
}

func (s *Server) handleShareCard(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	rangeKey := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("range")))
	if rangeKey == "" {
		rangeKey = "1m"
	}
	card, err := s.labSvc.ShareCard(r.Context(), rangeKey, id.IsDemo)
	if err != nil {
		slog.Error("share card error", "err", err)
		WriteError(w, http.StatusInternalServerError, "share_error", "生成业绩名片失败")
		return
	}
	WriteOK(w, http.StatusOK, card)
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
		WriteError(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	saved, err := s.alertSvc.SaveRule(r.Context(), rec)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_alert", err.Error())
		return
	}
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
	WriteOK(w, http.StatusOK, map[string]any{"deleted": id})
}

func (s *Server) handleEvaluateAlerts(w http.ResponseWriter, r *http.Request) {
	pf, err := s.engine.PortfolioSummaryLite(r.Context())
	if err != nil {
		slog.Error("evaluate alerts portfolio error", "err", err)
		WriteError(w, http.StatusInternalServerError, "alert_eval_error", "评估告警失败")
		return
	}
	qMap, _ := s.store.GetQuotes(r.Context())
	margins, _ := s.store.ListMarginSnapshots(r.Context())
	fired, err := s.alertSvc.Evaluate(r.Context(), pf, qMap, margins)
	if err != nil {
		slog.Error("evaluate alerts error", "err", err)
		WriteError(w, http.StatusInternalServerError, "alert_eval_error", "评估告警失败")
		return
	}
	WriteOK(w, http.StatusOK, map[string]any{
		"triggered": fired,
		"count":     len(fired),
	})
}
