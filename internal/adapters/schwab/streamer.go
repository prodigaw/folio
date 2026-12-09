package schwab

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"folio/internal/security"
	"github.com/gorilla/websocket"
)

// QuoteTick represents a real-time quote delta received over Schwab WSS Streamer.
type QuoteTick struct {
	Symbol    string   `json:"symbol"`
	LastPrice *float64 `json:"last_price,omitempty"`
	BidPrice  *float64 `json:"bid_price,omitempty"`
	AskPrice  *float64 `json:"ask_price,omitempty"`
	Volume    *float64 `json:"volume,omitempty"`
	Timestamp int64    `json:"ts"`
}

// StreamCallbacks receives live quote ticks and account order fill/change notifications.
type StreamCallbacks struct {
	Symbols      func(context.Context) []string
	OnQuoteTick  func(QuoteTick)
	OnOrderEvent func(messageType string)
}

// Streamer maintains a resilient Schwab WSS streaming connection when schwab.mode == "api".
type Streamer struct {
	cli *Client
	cb  StreamCallbacks

	connected atomic.Bool
	mu        sync.RWMutex
	lastErr   string
	lastMsgAt string
}

func NewStreamer(cli *Client, cb StreamCallbacks) *Streamer {
	return &Streamer{cli: cli, cb: cb}
}

func (s *Streamer) Status() map[string]any {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return map[string]any{
		"connected":   s.connected.Load(),
		"last_error":  s.lastErr,
		"last_msg_at": s.lastMsgAt,
	}
}

func (s *Streamer) Run(ctx context.Context) {
	defer func() {
		if rec := recover(); rec != nil {
			slog.Error("schwab streamer panic recovered", "panic", rec)
		}
	}()
	backoff := 5 * time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		if !s.cli.Enabled() {
			s.connected.Store(false)
			select {
			case <-ctx.Done():
				return
			case <-time.After(15 * time.Second):
				continue
			}
		}

		startedAt := time.Now()
		err := s.connectOnce(ctx)
		s.connected.Store(false)
		if ctx.Err() != nil {
			return
		}
		// Reset backoff if the previous streaming session stayed healthy for >30s
		if time.Since(startedAt) > 30*time.Second {
			backoff = 5 * time.Second
		}
		if err != nil {
			s.setErr(err.Error())
			slog.Debug("schwab streamer disconnected", "err", err, "retry_in", backoff)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		if backoff < 60*time.Second {
			backoff *= 2
			if backoff > 60*time.Second {
				backoff = 60 * time.Second
			}
		}
	}
}

func validateSchwabSocketURL(raw string) error {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > 512 || strings.ContainsAny(s, " \t\r\n") {
		return fmt.Errorf("invalid schwab streamer socket url")
	}
	u, err := url.Parse(s)
	if err != nil || !strings.EqualFold(u.Scheme, "wss") || u.Host == "" || u.User != nil {
		return fmt.Errorf("schwab streamer socket url must use wss:// without embedded credentials")
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if host != "schwab.com" && !strings.HasSuffix(host, ".schwab.com") &&
		host != "schwabapi.com" && !strings.HasSuffix(host, ".schwabapi.com") {
		return fmt.Errorf("untrusted schwab streamer host %q", host)
	}
	if _, err := security.ValidateSafeExternalURL("https://" + u.Host + u.Path); err != nil {
		return fmt.Errorf("unsafe schwab streamer host: %w", err)
	}
	return nil
}

func (s *Streamer) connectOnce(ctx context.Context) error {
	pref, err := s.cli.GetUserPreference(ctx)
	if err != nil {
		return err
	}
	if err := validateSchwabSocketURL(pref.SocketURL); err != nil {
		return err
	}
	access, err := s.cli.EnsureAccess(ctx)
	if err != nil {
		return err
	}

	dialer := websocket.Dialer{
		HandshakeTimeout: 12 * time.Second,
		Proxy:            http.ProxyFromEnvironment,
		TLSClientConfig: &tls.Config{
			MinVersion: tls.VersionTLS12,
		},
	}
	if s.cli != nil && s.cli.cfgMgr != nil {
		scfg := s.cli.cfgMgr.Current().Schwab
		dialer.TLSClientConfig.InsecureSkipVerify = allowInsecureTLSForURL(pref.SocketURL, scfg.VerifySSL)
		if proxyRaw := strings.TrimSpace(scfg.Proxy); proxyRaw != "" {
			if pu, pErr := url.Parse(proxyRaw); pErr == nil {
				dialer.Proxy = http.ProxyURL(pu)
			}
		}
	}
	conn, _, err := dialer.DialContext(ctx, pref.SocketURL, nil)
	if err != nil {
		return fmt.Errorf("wss dial: %w", err)
	}
	defer conn.Close()
	conn.SetReadLimit(2 << 20)

	// Send ADMIN LOGIN
	reqID := 1
	loginReq := map[string]any{
		"requests": []map[string]any{{
			"service":                "ADMIN",
			"requestid":              fmt.Sprintf("%d", reqID),
			"command":                "LOGIN",
			"SchwabClientCustomerId": pref.CustomerID,
			"SchwabClientCorrelId":   pref.CorrelID,
			"parameters": map[string]any{
				"Authorization":          access,
				"SchwabClientChannel":    pref.Channel,
				"SchwabClientFunctionId": pref.FunctionID,
			},
		}},
	}
	_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	if err := conn.WriteJSON(loginReq); err != nil {
		return fmt.Errorf("wss login send: %w", err)
	}

	// Read login response
	_ = conn.SetReadDeadline(time.Now().Add(15 * time.Second))
	_, msg, err := conn.ReadMessage()
	if err != nil {
		return fmt.Errorf("wss login read: %w", err)
	}
	if !strings.Contains(string(msg), `"code":0`) {
		return fmt.Errorf("wss login rejected: %s", string(msg))
	}

	s.connected.Store(true)
	s.setErr("")

	// Subscribe to LEVELONE_EQUITIES and ACCT_ACTIVITY
	var syms []string
	if s.cb.Symbols != nil {
		syms = s.cb.Symbols(ctx)
	}
	if len(syms) == 0 {
		syms = []string{"SPY", "QQQ"}
	}
	if len(syms) > 80 {
		syms = syms[:80]
	}

	subReqs := []map[string]any{
		{
			"service":                "LEVELONE_EQUITIES",
			"requestid":              "2",
			"command":                "SUBS",
			"SchwabClientCustomerId": pref.CustomerID,
			"SchwabClientCorrelId":   pref.CorrelID,
			"parameters": map[string]any{
				"keys":   strings.Join(syms, ","),
				"fields": "0,1,2,3,8,12",
			},
		},
		{
			"service":                "ACCT_ACTIVITY",
			"requestid":              "3",
			"command":                "SUBS",
			"SchwabClientCustomerId": pref.CustomerID,
			"SchwabClientCorrelId":   pref.CorrelID,
			"parameters": map[string]any{
				"keys":   "Account Activity",
				"fields": "0,1,2,3",
			},
		},
	}
	var writeMu sync.Mutex
	writeJSON := func(payload any) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
		return conn.WriteJSON(payload)
	}
	if err := writeJSON(map[string]any{"requests": subReqs}); err != nil {
		return fmt.Errorf("wss subs: %w", err)
	}

	subscribed := make(map[string]bool, len(syms))
	for _, sym := range syms {
		if u := strings.ToUpper(strings.TrimSpace(sym)); u != "" {
			subscribed[u] = true
		}
	}

	doneCh := make(chan struct{})
	defer close(doneCh)
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-doneCh:
		}
	}()

	// Periodically reconcile newly added holdings/symbols via LEVELONE_EQUITIES ADD
	// so newly opened positions start receiving live ticks without waiting for a reconnect.
	if s.cb.Symbols != nil {
		go func() {
			ticker := time.NewTicker(60 * time.Second)
			defer ticker.Stop()
			reqSeq := 10
			for {
				select {
				case <-ctx.Done():
					return
				case <-doneCh:
					return
				case <-ticker.C:
					if len(subscribed) >= 80 {
						continue
					}
					nextSyms := s.cb.Symbols(ctx)
					var toAdd []string
					for _, rawSym := range nextSyms {
						u := strings.ToUpper(strings.TrimSpace(rawSym))
						if u == "" || subscribed[u] {
							continue
						}
						if len(subscribed)+len(toAdd) >= 80 {
							break
						}
						toAdd = append(toAdd, u)
					}
					if len(toAdd) == 0 {
						continue
					}
					reqSeq++
					addReq := map[string]any{
						"requests": []map[string]any{
							{
								"service":                "LEVELONE_EQUITIES",
								"requestid":              fmt.Sprintf("%d", reqSeq),
								"command":                "ADD",
								"SchwabClientCustomerId": pref.CustomerID,
								"SchwabClientCorrelId":   pref.CorrelID,
								"parameters": map[string]any{
									"keys":   strings.Join(toAdd, ","),
									"fields": "0,1,2,3,8,12",
								},
							},
						},
					}
					if err := writeJSON(addReq); err != nil {
						slog.Debug("schwab streamer dynamic ADD failed", "err", err)
						return
					}
					for _, u := range toAdd {
						subscribed[u] = true
					}
				}
			}
		}()
	}

	for {
		_ = conn.SetReadDeadline(time.Now().Add(70 * time.Second))
		_, raw, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		s.touchMsg()
		s.handleFrame(raw)
	}
}

func (s *Streamer) handleFrame(raw []byte) {
	var frame struct {
		Data []struct {
			Service   string           `json:"service"`
			Timestamp int64            `json:"timestamp"`
			Content   []map[string]any `json:"content"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &frame); err != nil {
		return
	}
	for _, d := range frame.Data {
		switch d.Service {
		case "LEVELONE_EQUITIES":
			if s.cb.OnQuoteTick == nil {
				continue
			}
			for _, c := range d.Content {
				sym, _ := c["key"].(string)
				sym = strings.ToUpper(strings.TrimSpace(sym))
				if sym == "" {
					continue
				}
				tick := QuoteTick{
					Symbol:    sym,
					Timestamp: d.Timestamp / 1000,
				}
				if tick.Timestamp <= 0 {
					tick.Timestamp = time.Now().UTC().Unix()
				}
				if v, ok := numPtr(c["3"]); ok && v > 0 {
					tick.LastPrice = &v
				}
				if v, ok := numPtr(c["1"]); ok && v > 0 {
					tick.BidPrice = &v
				}
				if v, ok := numPtr(c["2"]); ok && v > 0 {
					tick.AskPrice = &v
				}
				if v, ok := numPtr(c["8"]); ok && v >= 0 {
					tick.Volume = &v
				}
				if tick.LastPrice != nil || tick.BidPrice != nil || tick.AskPrice != nil {
					s.cb.OnQuoteTick(tick)
				}
			}
		case "ACCT_ACTIVITY":
			if s.cb.OnOrderEvent != nil {
				for _, c := range d.Content {
					mt, _ := c["2"].(string)
					if mt != "" {
						s.cb.OnOrderEvent(mt)
					}
				}
			}
		}
	}
}

func numPtr(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, true
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	}
	return 0, false
}

func (s *Streamer) setErr(msg string) {
	s.mu.Lock()
	s.lastErr = msg
	s.mu.Unlock()
}

func (s *Streamer) touchMsg() {
	s.mu.Lock()
	s.lastMsgAt = time.Now().UTC().Format(time.RFC3339)
	s.mu.Unlock()
}
