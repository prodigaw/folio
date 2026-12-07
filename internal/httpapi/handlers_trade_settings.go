package httpapi

import (
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"folio/internal/app/trading"
	"folio/internal/config"
	"folio/internal/domain"
)

// --- Trading Handlers ---

func (s *Server) handleTradeStatus(w http.ResponseWriter, r *http.Request) {
	WriteOK(w, http.StatusOK, s.tradeSvc.Status())
}

func (s *Server) handleTradeAccounts(w http.ResponseWriter, r *http.Request) {
	refresh := r.URL.Query().Get("refresh") == "1"
	accts, err := s.tradeSvc.ListAccounts(r.Context(), refresh)
	if err != nil {
		writeTradeErr(w, err)
		return
	}
	WriteOK(w, http.StatusOK, map[string]any{
		"accounts": accts,
		"mode":     s.tradeSvc.Mode(),
	})
}

func (s *Server) handleTradeOrders(w http.ResponseWriter, r *http.Request) {
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if days <= 0 {
		days = 14
	}
	if days > 60 {
		days = 60
	}
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	acct := strings.TrimSpace(r.URL.Query().Get("account_hash"))

	orders, err := s.tradeSvc.ListOrders(r.Context(), days, status, acct)
	if err != nil {
		writeTradeErr(w, err)
		return
	}
	WriteOK(w, http.StatusOK, map[string]any{
		"orders": orders,
		"days":   days,
		"mode":   s.tradeSvc.Mode(),
	})
}

func (s *Server) handleTradePreview(w http.ResponseWriter, r *http.Request) {
	var in domain.OrderInput
	if err := DecodeJSON(r, 32*1024, &in); err != nil {
		WriteError(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	res, err := s.tradeSvc.PreviewOrder(r.Context(), in)
	if err != nil {
		writeTradeErr(w, err)
		return
	}
	WriteOK(w, http.StatusOK, res)
}

func (s *Server) handleTradePlaceOrder(w http.ResponseWriter, r *http.Request) {
	var in trading.SubmitInput
	if err := DecodeJSON(r, 32*1024, &in); err != nil {
		WriteError(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	res, err := s.tradeSvc.SubmitOrder(r.Context(), in, "")
	if err != nil {
		writeTradeErr(w, err)
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusCreated, res)
}

func (s *Server) handleTradeReplaceOrder(w http.ResponseWriter, r *http.Request) {
	orderID := strings.TrimSpace(r.PathValue("orderId"))
	var in trading.SubmitInput
	if err := DecodeJSON(r, 32*1024, &in); err != nil {
		WriteError(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	res, err := s.tradeSvc.SubmitOrder(r.Context(), in, orderID)
	if err != nil {
		writeTradeErr(w, err)
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, res)
}

func (s *Server) handleTradeCancelOrder(w http.ResponseWriter, r *http.Request) {
	orderID := strings.TrimSpace(r.PathValue("orderId"))
	acct := strings.TrimSpace(r.URL.Query().Get("account_hash"))
	ord, err := s.tradeSvc.CancelOrder(r.Context(), orderID, acct)
	if err != nil {
		writeTradeErr(w, err)
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, map[string]any{"order": ord})
}

func writeTradeErr(w http.ResponseWriter, err error) {
	if te, ok := err.(*trading.TradeError); ok {
		slog.Warn("trade request rejected", "status", te.Status, "code", te.Code, "message", te.Message)
		WriteError(w, te.Status, te.Code, te.Message)
		return
	}
	slog.Error("trade handler internal error", "err", err)
	WriteError(w, http.StatusInternalServerError, "trade_error", "交易服务处理失败，请稍后重试")
}

// --- Settings & Events Handlers ---

func (s *Server) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	if id.IsDemo {
		demoCfg := config.Default()
		demoVals := config.ExtractHotSettings(demoCfg)
		WriteOK(w, http.StatusOK, map[string]any{
			"readonly":  true,
			"values":    demoVals,
			"defaults":  demoVals,
			"overrides": map[string]any{},
			"limits":    config.SettingsLimits,
			"options": map[string]any{
				"quotes_provider":   config.ValidQuoteProviders,
				"cost_basis_method": config.ValidCostBasisMethods,
				"manage_mode":       config.ValidManageModes,
				"prune_scope":       config.ValidPruneScopes,
				"display_timezone":  config.CommonTimezones,
				"moomoo_groups":     []string{"Schwab"},
			},
		})
		return
	}

	cur := s.cfgMgr.Current()
	base := s.cfgMgr.Baseline()
	overrides, _ := s.store.GetRuntimeSettings(r.Context())
	groups := s.engine.MoomooGroups(r.Context())

	WriteOK(w, http.StatusOK, map[string]any{
		"readonly":  false,
		"values":    config.ExtractHotSettings(cur),
		"defaults":  config.ExtractHotSettings(base),
		"overrides": overrides,
		"limits":    config.SettingsLimits,
		"options": map[string]any{
			"quotes_provider":   config.ValidQuoteProviders,
			"cost_basis_method": config.ValidCostBasisMethods,
			"manage_mode":       config.ValidManageModes,
			"prune_scope":       config.ValidPruneScopes,
			"display_timezone":  config.CommonTimezones,
			"moomoo_groups":     groups,
		},
	})
}

func (s *Server) handleUpdateSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Reset  bool           `json:"reset"`
		Values map[string]any `json:"values"`
	}
	if err := DecodeJSON(r, 32*1024, &body); err != nil {
		WriteError(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}

	base := s.cfgMgr.Baseline()
	if body.Reset {
		if err := s.store.ReplaceRuntimeSettings(r.Context(), map[string]any{}); err != nil {
			slog.Error("reset runtime settings error", "err", err)
			WriteError(w, http.StatusInternalServerError, "settings_save_error", "恢复默认配置失败")
			return
		}
		s.cfgMgr.ReplaceCurrent(base)
		if s.engine != nil {
			s.engine.InvalidateCache()
		}
		s.invalidateOwnerRespCache()
		s.sched.WakeAll()
		s.store.AddSystemEvent(r.Context(), "info", "settings", "系统热配置已恢复为默认基线", nil)
		WriteOK(w, http.StatusOK, map[string]any{
			"reset":  true,
			"values": config.ExtractHotSettings(base),
		})
		return
	}

	existing, _ := s.store.GetRuntimeSettings(r.Context())
	merged, diff, err := config.ValidateAndApplyOverrides(base, existing, body.Values)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_settings", err.Error())
		return
	}
	if err := s.store.ReplaceRuntimeSettings(r.Context(), diff); err != nil {
		slog.Error("save runtime settings error", "err", err)
		WriteError(w, http.StatusInternalServerError, "settings_save_error", "保存运行时配置失败")
		return
	}
	s.cfgMgr.ReplaceCurrent(merged)
	if s.engine != nil {
		s.engine.InvalidateCache()
	}
	s.invalidateOwnerRespCache()
	// Wake all background workers so updated runtime settings take effect immediately.
	s.sched.WakeAll()
	s.store.AddSystemEvent(r.Context(), "info", "settings", "已更新运行时热配置并唤醒调度器", diff)

	WriteOK(w, http.StatusOK, map[string]any{
		"values":    config.ExtractHotSettings(merged),
		"overrides": diff,
	})
}

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	if id.IsDemo {
		WriteOK(w, http.StatusOK, map[string]any{"events": []domain.SystemEvent{}})
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	events, err := s.store.ListSystemEvents(r.Context(), limit)
	if err != nil {
		slog.Error("list system events error", "err", err)
		WriteError(w, http.StatusInternalServerError, "events_error", "读取系统事件失败")
		return
	}
	WriteOK(w, http.StatusOK, map[string]any{"events": events})
}
