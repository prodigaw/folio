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
	redirectURI := strings.TrimSpace(s.cfgMgr.Current().IBKR.OAuthRedirectURI)
	if redirectURI == "" {
		redirectURI = deriveIBKRCallbackURL(r, s.cfgMgr.Current().App.TrustedProxies)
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
	if errCode := strings.TrimSpace(q.Get("error")); errCode != "" {
		desc := strings.TrimSpace(q.Get("error_description"))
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
		http.Redirect(w, r, "/settings?tab=brokers&ibkr_oauth=error&msg="+url.QueryEscape(err.Error()), http.StatusFound)
		return
	}

	if s.store != nil {
		s.store.AddSystemEvent(r.Context(), "info", "auth", "IBKR MCP OAuth 授权成功，已开启自动续期保活", map[string]any{
			"broker":    "ibkr",
			"scope":     ts.Scope,
			"flow_type": ts.FlowType,
		})
	}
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
	WriteOK(w, http.StatusOK, map[string]any{
		"ok":     true,
		"status": s.ibkrCli.Status(r.Context()),
	})
}

func isValidCallbackHost(raw string) bool {
	if raw == "" || strings.ContainsAny(raw, " \t\r\n/@\\?#,") {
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
