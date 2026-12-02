package httpapi

import (
	"context"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"folio/internal/security"
)

func (s *Server) handleIBKRStatus(w http.ResponseWriter, r *http.Request) {
	if s.ibkrCli == nil {
		WriteError(w, http.StatusServiceUnavailable, "ibkr_unavailable", "IBKR 适配器未初始化")
		return
	}
	WriteOK(w, http.StatusOK, s.ibkrCli.Status(r.Context()))
}

func (s *Server) handleIBKROAuthStart(w http.ResponseWriter, r *http.Request) {
	if s.ibkrCli == nil {
		WriteError(w, http.StatusServiceUnavailable, "ibkr_unavailable", "IBKR 适配器未初始化")
		return
	}
	if !s.ibkrCli.IsMCPMode() {
		WriteError(w, http.StatusBadRequest, "ibkr_mode_mismatch", "当前 IBKR 配置为 gateway 模式，请切换为 mode: mcp 后再使用远程 OAuth 连接")
		return
	}
	cfg := s.cfgMgr.Current()
	redirectURI := strings.TrimSpace(cfg.IBKR.OAuthRedirectURI)
	if redirectURI == "" {
		if pubOrigin := normalizedPublicOrigin(cfg.App.PublicURL); pubOrigin != "" {
			redirectURI = pubOrigin + "/api/v1/ibkr/oauth/callback"
		} else {
			redirectURI = deriveIBKRCallbackURL(r, cfg.App.TrustedProxies)
		}
	}
	res, err := s.ibkrCli.StartMCPOAuthWithSession(r.Context(), redirectURI, GetIdentity(r).SessionID)
	if err != nil {
		slog.Error("ibkr mcp oauth start failed", "err", err)
		WriteError(w, http.StatusBadGateway, "ibkr_oauth_start_error", "IBKR OAuth 授权发起失败")
		return
	}
	WriteOK(w, http.StatusOK, res)
}

func (s *Server) handleIBKROAuthCallback(w http.ResponseWriter, r *http.Request) {
	if s.ibkrCli == nil {
		http.Redirect(w, r, "/settings?tab=brokers&ibkr_oauth=error&msg="+url.QueryEscape("IBKR 适配器未初始化"), http.StatusFound)
		return
	}
	q := r.URL.Query()
	if errCode := sanitizeOAuthErrorParam(q.Get("error"), 64); errCode != "" {
		desc := sanitizeOAuthErrorParam(q.Get("error_description"), 120)
		msg := errCode
		if desc != "" {
			msg = errCode + ": " + desc
		}
		http.Redirect(w, r, "/settings?tab=brokers&ibkr_oauth=error&msg="+url.QueryEscape(msg), http.StatusFound)
		return
	}
	code := strings.TrimSpace(q.Get("code"))
	state := strings.TrimSpace(q.Get("state"))
	ts, err := s.ibkrCli.CompleteMCPOAuthWithSession(r.Context(), code, state, GetIdentity(r).SessionID)
	if err != nil {
		slog.Error("ibkr mcp oauth callback failed", "err", err)
		http.Redirect(w, r, "/settings?tab=brokers&ibkr_oauth=error&msg="+url.QueryEscape("IBKR OAuth 授权换取令牌失败，请重试"), http.StatusFound)
		return
	}

	if s.store != nil {
		s.store.AddSystemEvent(r.Context(), "info", "auth", "IBKR MCP OAuth 授权成功，已开启自动续期保活", map[string]any{
			"broker":    "ibkr",
			"scope":     ts.Scope,
			"flow_type": ts.FlowType,
		})
	}
	s.invalidateOwnerRespCache()
	if s.sched != nil {
		s.sched.WakeAll()
	}
	if s.engine != nil && s.ibkrCli.Enabled() {
		s.goBackground("ibkr-oauth-sync", func(bgCtx context.Context) {
			ctx, cancel := context.WithTimeout(bgCtx, 30*time.Second)
			defer cancel()
			s.engine.RefreshPositions(ctx, "ibkr-oauth")
			s.engine.RefreshQuotes(ctx)
		})
	}

	http.Redirect(w, r, "/settings?tab=brokers&ibkr_oauth=ok", http.StatusFound)
}

func (s *Server) handleIBKROAuthDisconnect(w http.ResponseWriter, r *http.Request) {
	if s.ibkrCli == nil {
		WriteError(w, http.StatusServiceUnavailable, "ibkr_unavailable", "IBKR 适配器未初始化")
		return
	}
	if err := s.ibkrCli.DisconnectMCP(r.Context()); err != nil {
		slog.Error("ibkr mcp disconnect failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "ibkr_disconnect_error", "断开 IBKR 连接失败")
		return
	}
	if s.store != nil {
		s.store.AddSystemEvent(r.Context(), "info", "auth", "已断开 IBKR MCP OAuth 授权并清除本地加密令牌", map[string]any{"broker": "ibkr"})
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, map[string]any{
		"disconnected": true,
		"status":       s.ibkrCli.Status(r.Context()),
	})
}

func (s *Server) handleIBKRKeepalive(w http.ResponseWriter, r *http.Request) {
	if s.ibkrCli == nil {
		WriteError(w, http.StatusServiceUnavailable, "ibkr_unavailable", "IBKR 适配器未初始化")
		return
	}
	if s.ibkrCli.IsMCPMode() {
		tokStat, err := s.ibkrCli.KeepaliveMCP(r.Context(), true)
		if err != nil {
			slog.Warn("ibkr mcp keepalive failed", "err", err)
			WriteError(w, http.StatusBadGateway, "ibkr_keepalive_error", "IBKR 会话保活失败")
			return
		}
		s.invalidateOwnerRespCache()
		WriteOK(w, http.StatusOK, map[string]any{
			"ok":     true,
			"token":  tokStat,
			"status": s.ibkrCli.Status(r.Context()),
		})
		return
	}
	if err := s.ibkrCli.Tickle(r.Context()); err != nil {
		slog.Warn("ibkr tickle failed", "err", err)
		WriteError(w, http.StatusBadGateway, "ibkr_tickle_error", "IBKR 会话保活失败")
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, map[string]any{
		"ok":     true,
		"status": s.ibkrCli.Status(r.Context()),
	})
}

func (s *Server) handleIBKRFlexSave(w http.ResponseWriter, r *http.Request) {
	if s.ibkrCli == nil {
		WriteError(w, http.StatusServiceUnavailable, "ibkr_unavailable", "IBKR 适配器未初始化")
		return
	}
	var body struct {
		FlexToken   string `json:"flex_token"`
		FlexQueryID string `json:"flex_query_id"`
		SyncNow     bool   `json:"sync_now"`
	}
	if err := DecodeJSON(r, 8192, &body); err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if err := s.ibkrCli.SaveFlexCredentials(r.Context(), body.FlexToken, body.FlexQueryID); err != nil {
		slog.Warn("ibkr flex save failed", "err", err)
		WriteError(w, http.StatusBadRequest, "ibkr_flex_save_error", "保存 IBKR Flex 凭证失败，请检查 Token 与 Query ID 格式")
		return
	}
	if s.store != nil {
		s.store.AddSystemEvent(r.Context(), "info", "auth", "已加密保存 IBKR Flex Query 历史账单配置", map[string]any{
			"broker":   "ibkr",
			"query_id": strings.TrimSpace(body.FlexQueryID),
		})
	}
	if body.SyncNow && s.ledgerSvc != nil {
		s.goBackground("ibkr-flex-sync", func(bgCtx context.Context) {
			ctx, cancel := context.WithTimeout(bgCtx, 45*time.Second)
			defer cancel()
			_ = s.ledgerSvc.SyncTransactions(ctx, 365)
			if s.engine != nil {
				s.engine.InvalidateCache()
			}
			s.invalidateOwnerRespCache()
		})
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, map[string]any{
		"saved":  true,
		"flex":   s.ibkrCli.FlexStatus(r.Context()),
		"status": s.ibkrCli.Status(r.Context()),
	})
}

func (s *Server) handleIBKRFlexTest(w http.ResponseWriter, r *http.Request) {
	if s.ibkrCli == nil {
		WriteError(w, http.StatusServiceUnavailable, "ibkr_unavailable", "IBKR 适配器未初始化")
		return
	}
	var body struct {
		FlexToken   string `json:"flex_token"`
		FlexQueryID string `json:"flex_query_id"`
	}
	if err := DecodeJSON(r, 8192, &body); err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	res, err := s.ibkrCli.TestFlexCredentials(r.Context(), body.FlexToken, body.FlexQueryID)
	if err != nil {
		slog.Warn("ibkr flex test failed", "err", err)
		WriteError(w, http.StatusBadGateway, "ibkr_flex_test_error", "IBKR Flex 连接测试失败，请检查 Token、Query ID 或网络连通性")
		return
	}
	WriteOK(w, http.StatusOK, res)
}

func (s *Server) handleIBKRFlexDelete(w http.ResponseWriter, r *http.Request) {
	if s.ibkrCli == nil {
		WriteError(w, http.StatusServiceUnavailable, "ibkr_unavailable", "IBKR 适配器未初始化")
		return
	}
	if err := s.ibkrCli.ClearFlexCredentials(r.Context()); err != nil {
		slog.Error("ibkr flex delete failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "ibkr_flex_delete_error", "清除 IBKR Flex 凭证失败")
		return
	}
	if s.store != nil {
		s.store.AddSystemEvent(r.Context(), "info", "auth", "已清除网页端保存的 IBKR Flex Query 凭证", map[string]any{"broker": "ibkr"})
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, map[string]any{
		"deleted": true,
		"flex":    s.ibkrCli.FlexStatus(r.Context()),
		"status":  s.ibkrCli.Status(r.Context()),
	})
}

func isValidCallbackHost(raw string) bool {
	if raw == "" || len(raw) > 253 || strings.ContainsAny(raw, " \t\r\n/@\\?#,") {
		return false
	}
	u, err := url.Parse("http://" + raw)
	return err == nil && u.Host == raw && u.Hostname() != ""
}

func deriveIBKRCallbackURL(r *http.Request, trustedProxies []string) string {
	trusted := security.IsTrustedProxy(r.RemoteAddr, trustedProxies)
	host := ""
	if trusted {
		cand := strings.TrimSpace(r.Header.Get("X-Forwarded-Host"))
		if idx := strings.Index(cand, ","); idx >= 0 {
			cand = strings.TrimSpace(cand[:idx])
		}
		if isValidCallbackHost(cand) {
			host = cand
		}
	}
	if host == "" {
		cand := strings.TrimSpace(r.Host)
		if isValidCallbackHost(cand) {
			host = cand
		}
	}
	if host == "" {
		host = "127.0.0.1:8787"
	}
	scheme := ""
	if trusted {
		cand := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")))
		if idx := strings.Index(cand, ","); idx >= 0 {
			cand = strings.TrimSpace(cand[:idx])
		}
		if cand == "http" || cand == "https" {
			scheme = cand
		}
	}
	if scheme == "" {
		if r.TLS != nil || (trusted && security.IsSecureRequest(r, trustedProxies)) {
			scheme = "https"
		} else {
			hOnly := host
			if h, _, err := net.SplitHostPort(host); err == nil {
				hOnly = h
			}
			if hOnly == "127.0.0.1" || hOnly == "localhost" || hOnly == "::1" {
				scheme = "http"
			} else {
				// Behind Cloudflare Flexible SSL or reverse proxy
				scheme = "https"
			}
		}
	}
	return scheme + "://" + host + "/api/v1/ibkr/oauth/callback"
}
