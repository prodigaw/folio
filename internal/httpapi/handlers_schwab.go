package httpapi

import (
	"context"
	"crypto/subtle"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"folio/internal/adapters/schwab"
	"folio/internal/security"
)

const maxSchwabOAuthPending = 16

type schwabOAuthPending struct {
	SessionID string
	ExpiresAt time.Time
}

func sanitizeOAuthErrorParam(raw string, maxRunes int) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	if maxRunes > 0 {
		if runes := []rune(s); len(runes) > maxRunes {
			s = string(runes[:maxRunes])
		}
	}
	return s
}

func (s *Server) issueSchwabOAuthState(sessionID string) (string, error) {
	state, err := security.RandomTokenHex(18)
	if err != nil {
		return "", err
	}
	now := time.Now()
	s.schwabOAuthMu.Lock()
	defer s.schwabOAuthMu.Unlock()
	if s.schwabOAuthStates == nil {
		s.schwabOAuthStates = make(map[string]schwabOAuthPending)
	}
	for k, v := range s.schwabOAuthStates {
		if now.After(v.ExpiresAt) {
			delete(s.schwabOAuthStates, k)
		}
	}
	for len(s.schwabOAuthStates) >= maxSchwabOAuthPending {
		var oldestKey string
		var oldestExp time.Time
		for k, v := range s.schwabOAuthStates {
			if oldestKey == "" || v.ExpiresAt.Before(oldestExp) {
				oldestKey = k
				oldestExp = v.ExpiresAt
			}
		}
		if oldestKey == "" {
			break
		}
		delete(s.schwabOAuthStates, oldestKey)
	}
	s.schwabOAuthStates[state] = schwabOAuthPending{
		SessionID: strings.TrimSpace(sessionID),
		ExpiresAt: now.Add(15 * time.Minute),
	}
	return state, nil
}

func (s *Server) consumeSchwabOAuthState(state, sessionID string) bool {
	state = strings.TrimSpace(state)
	if state == "" {
		return false
	}
	now := time.Now()
	s.schwabOAuthMu.Lock()
	defer s.schwabOAuthMu.Unlock()
	var matchedKey string
	var pend schwabOAuthPending
	for k, v := range s.schwabOAuthStates {
		if now.After(v.ExpiresAt) {
			delete(s.schwabOAuthStates, k)
			continue
		}
		if subtle.ConstantTimeCompare([]byte(k), []byte(state)) == 1 {
			matchedKey = k
			pend = v
		}
	}
	if matchedKey == "" {
		return false
	}
	if pend.SessionID != "" && subtle.ConstantTimeCompare([]byte(pend.SessionID), []byte(strings.TrimSpace(sessionID))) != 1 {
		return false
	}
	delete(s.schwabOAuthStates, matchedKey)
	return true
}

func isLoopbackURI(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return false
	}
	h := strings.ToLower(u.Hostname())
	if h == "localhost" || h == "127.0.0.1" || h == "::1" {
		return true
	}
	if ip := net.ParseIP(h); ip != nil && ip.IsLoopback() {
		return true
	}
	return false
}

func (s *Server) handleSchwabStatus(w http.ResponseWriter, r *http.Request) {
	if s.schwabCli == nil {
		WriteError(w, http.StatusServiceUnavailable, "schwab_unavailable", "Schwab 适配器未初始化")
		return
	}
	WriteOK(w, http.StatusOK, s.schwabCli.Status(r.Context()))
}

func (s *Server) handleSchwabOAuthStart(w http.ResponseWriter, r *http.Request) {
	if s.schwabCli == nil {
		WriteError(w, http.StatusServiceUnavailable, "schwab_unavailable", "Schwab 适配器未初始化")
		return
	}
	if !s.schwabCli.Enabled() {
		WriteError(w, http.StatusBadRequest, "schwab_disabled", "当前未启用 Schwab API 模式")
		return
	}
	scfg := s.cfgMgr.Current().Schwab
	if strings.TrimSpace(scfg.ClientID) == "" || strings.TrimSpace(scfg.ClientSecret) == "" {
		WriteError(w, http.StatusBadRequest, "schwab_not_configured", "服务端尚未配置 schwab.client_id 或 client_secret")
		return
	}
	state, err := s.issueSchwabOAuthState(GetIdentity(r).SessionID)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "schwab_state_error", "生成授权 state 失败")
		return
	}
	authURL := s.schwabCli.BuildAuthURL(state)
	redirectURI := strings.TrimSpace(scfg.RedirectURI)
	WriteOK(w, http.StatusOK, map[string]any{
		"auth_url":             authURL,
		"state":                state,
		"redirect_uri":         redirectURI,
		"is_loopback_callback": isLoopbackURI(redirectURI),
	})
}

func (s *Server) handleSchwabOAuthComplete(w http.ResponseWriter, r *http.Request) {
	if s.schwabCli == nil {
		WriteError(w, http.StatusServiceUnavailable, "schwab_unavailable", "Schwab 适配器未初始化")
		return
	}
	if !s.schwabCli.Enabled() {
		WriteError(w, http.StatusBadRequest, "schwab_disabled", "当前未启用 Schwab API 模式")
		return
	}
	var body struct {
		CallbackInput string `json:"callback_input"`
		State         string `json:"state"`
	}
	if err := DecodeJSON(r, 16<<10, &body); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	rawInput := strings.TrimSpace(body.CallbackInput)
	if rawInput == "" {
		WriteError(w, http.StatusBadRequest, "missing_callback", "请粘贴嘉信授权完成后的回调链接或授权码")
		return
	}

	// If user pasted a full callback URL, check for explicit OAuth error and extract embedded state.
	extractedState := strings.TrimSpace(body.State)
	if strings.HasPrefix(strings.ToLower(rawInput), "http") {
		if u, parseErr := url.Parse(rawInput); parseErr == nil {
			q := u.Query()
			if errCode := sanitizeOAuthErrorParam(q.Get("error"), 64); errCode != "" {
				desc := sanitizeOAuthErrorParam(q.Get("error_description"), 120)
				msg := errCode
				if desc != "" {
					msg = errCode + ": " + desc
				}
				WriteError(w, http.StatusBadRequest, "schwab_oauth_denied", "嘉信授权被拒绝或失败: "+msg)
				return
			}
			if urlState := strings.TrimSpace(q.Get("state")); urlState != "" {
				if extractedState != "" && urlState != extractedState {
					WriteError(w, http.StatusBadRequest, "state_mismatch", "回调链接中的 state 与本次授权会话不一致，请重新点击「重新授权 Schwab」")
					return
				}
				extractedState = urlState
			}
		}
	}

	code := schwab.ExtractCodeFromManualInput(rawInput)
	if code == "" {
		WriteError(w, http.StatusBadRequest, "missing_code", "未能从输入中解析出有效授权码 (code)，请完整复制回调地址栏 URL")
		return
	}

	if !s.consumeSchwabOAuthState(extractedState, GetIdentity(r).SessionID) {
		WriteError(w, http.StatusBadRequest, "invalid_state", "授权会话已过期或 state 校验失败，请重新点击「重新授权 Schwab」发起授权")
		return
	}

	ts, err := s.schwabCli.ExchangeCode(r.Context(), code)
	if err != nil {
		slog.Warn("schwab web oauth exchange failed", "err", err)
		WriteError(w, http.StatusBadGateway, "schwab_oauth_exchange_failed", "嘉信授权码换取令牌失败（授权码通常仅 1 分钟有效，请重新登录复制）")
		return
	}

	s.onSchwabAuthorized(r.Context(), ts)
	WriteOK(w, http.StatusOK, map[string]any{
		"ok":     true,
		"token":  ts.Status(),
		"status": s.schwabCli.Status(r.Context()),
	})
}

func (s *Server) handleSchwabOAuthCallback(w http.ResponseWriter, r *http.Request) {
	if s.schwabCli == nil {
		http.Redirect(w, r, "/settings?tab=brokers&schwab_oauth=error&msg="+url.QueryEscape("Schwab 适配器未初始化"), http.StatusFound)
		return
	}
	q := r.URL.Query()
	if errCode := sanitizeOAuthErrorParam(q.Get("error"), 64); errCode != "" {
		desc := sanitizeOAuthErrorParam(q.Get("error_description"), 120)
		msg := errCode
		if desc != "" {
			msg = errCode + ": " + desc
		}
		http.Redirect(w, r, "/settings?tab=brokers&schwab_oauth=error&msg="+url.QueryEscape(msg), http.StatusFound)
		return
	}
	code := strings.TrimSpace(q.Get("code"))
	if code == "" {
		http.Redirect(w, r, "/settings?tab=brokers&schwab_oauth=error&msg="+url.QueryEscape("回调缺少有效授权码 (code)"), http.StatusFound)
		return
	}
	state := strings.TrimSpace(q.Get("state"))
	if !s.consumeSchwabOAuthState(state, GetIdentity(r).SessionID) {
		http.Redirect(w, r, "/settings?tab=brokers&schwab_oauth=error&msg="+url.QueryEscape("授权会话已过期或 state 无效"), http.StatusFound)
		return
	}
	ts, err := s.schwabCli.ExchangeCode(r.Context(), code)
	if err != nil {
		slog.Error("schwab oauth callback exchange failed", "err", err)
		http.Redirect(w, r, "/settings?tab=brokers&schwab_oauth=error&msg="+url.QueryEscape("嘉信授权码换取令牌失败，请重新发起授权"), http.StatusFound)
		return
	}
	s.onSchwabAuthorized(r.Context(), ts)
	http.Redirect(w, r, "/settings?tab=brokers&schwab_oauth=ok", http.StatusFound)
}

func (s *Server) handleSchwabKeepalive(w http.ResponseWriter, r *http.Request) {
	if s.schwabCli == nil {
		WriteError(w, http.StatusServiceUnavailable, "schwab_unavailable", "Schwab 适配器未初始化")
		return
	}
	tokStat, err := s.schwabCli.Keepalive(r.Context())
	if err != nil {
		slog.Warn("schwab keepalive failed", "err", err)
		WriteError(w, http.StatusBadGateway, "schwab_keepalive_error", "嘉信令牌保活失败，请稍后重试或重新授权")
		return
	}
	s.invalidateOwnerRespCache()
	WriteOK(w, http.StatusOK, map[string]any{
		"ok":     true,
		"token":  tokStat,
		"status": s.schwabCli.Status(r.Context()),
	})
}

func (s *Server) onSchwabAuthorized(ctx context.Context, ts schwab.TokenSet) {
	if s.store != nil {
		s.store.AddSystemEvent(ctx, "info", "auth", "Charles Schwab OAuth 授权成功，已保存 7 天加密令牌并触发同步", map[string]any{
			"broker":            "schwab",
			"refresh_days_left": ts.Status()["refresh_days_left"],
		})
	}
	s.invalidateOwnerRespCache()
	if s.sched != nil {
		s.sched.WakeAll()
	}
	if s.engine != nil && s.schwabCli != nil && s.schwabCli.Enabled() {
		s.goBackground("schwab-oauth-sync", func(bgCtx context.Context) {
			syncCtx, cancel := context.WithTimeout(bgCtx, 45*time.Second)
			defer cancel()
			s.engine.RefreshPositions(syncCtx, "schwab-oauth")
			s.engine.RefreshQuotes(syncCtx)
			if s.quoteSvc != nil {
				s.quoteSvc.RefreshBenchmarks(syncCtx)
			}
		})
	}
}
