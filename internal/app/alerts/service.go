package alerts

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"folio/internal/app/metrics"
	"folio/internal/app/stream"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

const (
	webhookEncPrefix = "enc:v1:"
	maxAlertRules    = 100
)

var ValidKinds = map[string]bool{
	"PRICE_ABOVE":         true,
	"PRICE_BELOW":         true,
	"DAY_CHG_ABOVE":       true,
	"DAY_CHG_BELOW":       true,
	"DRAWDOWN_EXCEEDS":    true,
	"MARGIN_BUFFER_BELOW": true,
}

var ValidChannels = map[string]bool{
	"in_app":   true,
	"webhook":  true,
	"telegram": true,
	"bark":     true,
}

type Service struct {
	store      *sqlite.Store
	hub        *stream.Hub
	metrics    *metrics.Collector
	httpCli    *http.Client
	keys       *security.KeyRing
	evalMu     sync.Mutex
	webhookSem chan struct{}
	bgMu       sync.Mutex
	bgClosed   bool
	bgCtx      context.Context
	bgCancel   context.CancelFunc
	bgWG       sync.WaitGroup
}

func NewService(store *sqlite.Store, hub *stream.Hub, m *metrics.Collector) *Service {
	bgCtx, bgCancel := context.WithCancel(context.Background())
	return &Service{
		store:      store,
		hub:        hub,
		metrics:    m,
		httpCli:    security.NewSSRFProtectedHTTPClient(8 * time.Second),
		webhookSem: make(chan struct{}, 4),
		bgCtx:      bgCtx,
		bgCancel:   bgCancel,
	}
}

// Close cancels and drains any in-flight asynchronous webhook deliveries before SQLite closes.
func (s *Service) Close() {
	if s == nil {
		return
	}
	s.bgMu.Lock()
	s.bgClosed = true
	cancel := s.bgCancel
	s.bgMu.Unlock()
	if cancel != nil {
		cancel()
	}
	s.bgWG.Wait()
}

// AttachKeyRing binds the persistent AES-256-GCM master key ring used to encrypt webhook URLs at rest.
func (s *Service) AttachKeyRing(keys *security.KeyRing) {
	if keys != nil {
		s.keys = keys
	}
}

func (s *Service) encryptWebhookURL(raw string) (string, error) {
	clean := strings.TrimSpace(raw)
	if clean == "" {
		return "", nil
	}
	if strings.HasPrefix(clean, webhookEncPrefix) {
		return clean, nil
	}
	if s.keys == nil {
		return "", fmt.Errorf("加密密钥环未初始化，拒绝以明文持久化 Webhook 地址")
	}
	enc, err := s.keys.Encrypt([]byte(clean))
	if err != nil {
		return "", fmt.Errorf("加密 Webhook 地址失败: %w", err)
	}
	return webhookEncPrefix + base64.StdEncoding.EncodeToString(enc), nil
}

func (s *Service) decryptWebhookURL(stored string) (string, error) {
	clean := strings.TrimSpace(stored)
	if clean == "" || !strings.HasPrefix(clean, webhookEncPrefix) {
		return clean, nil
	}
	if s.keys == nil {
		return "", errors.New("webhook key ring unavailable")
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(clean, webhookEncPrefix))
	if err != nil {
		return "", fmt.Errorf("decode encrypted webhook: %w", err)
	}
	plain, err := s.keys.Decrypt(raw)
	if err != nil {
		return "", fmt.Errorf("decrypt webhook: %w", err)
	}
	return strings.TrimSpace(string(plain)), nil
}

// MaskWebhookURL hides secret webhook tokens/paths while preserving scheme and host for UI display.
func MaskWebhookURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	u, err := url.Parse(s)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "••••"
	}
	return u.Scheme + "://" + u.Host + "/••••"
}

func sanitizeWebhookErr(err error) string {
	if err == nil {
		return ""
	}
	var uErr *url.Error
	if errors.As(err, &uErr) && uErr.Err != nil {
		return uErr.Op + ": " + uErr.Err.Error()
	}
	return err.Error()
}

func (s *Service) ListRules(ctx context.Context, isDemo bool) ([]sqlite.AlertRuleRecord, error) {
	if isDemo {
		return demoAlertRules(), nil
	}
	rules, err := s.store.ListAlertRules(ctx)
	if err != nil {
		return nil, err
	}
	for i := range rules {
		if plain, decErr := s.decryptWebhookURL(rules[i].WebhookURL); decErr == nil {
			rules[i].WebhookURL = MaskWebhookURL(plain)
		} else if strings.TrimSpace(rules[i].WebhookURL) != "" {
			rules[i].WebhookURL = "••••"
		}
	}
	return rules, nil
}

func (s *Service) ListEvents(ctx context.Context, limit int, isDemo bool) ([]sqlite.AlertEventRecord, error) {
	if isDemo {
		return demoAlertEvents(), nil
	}
	return s.store.ListAlertEvents(ctx, limit)
}

func (s *Service) SaveRule(ctx context.Context, r sqlite.AlertRuleRecord) (sqlite.AlertRuleRecord, error) {
	r.Kind = strings.ToUpper(strings.TrimSpace(r.Kind))
	if !ValidKinds[r.Kind] {
		return sqlite.AlertRuleRecord{}, fmt.Errorf("不支持的告警类型: %s", r.Kind)
	}
	if math.IsNaN(r.Threshold) || math.IsInf(r.Threshold, 0) {
		return sqlite.AlertRuleRecord{}, fmt.Errorf("告警阈值必须为有效数字")
	}
	if (r.Kind == "PRICE_ABOVE" || r.Kind == "PRICE_BELOW") && r.Threshold <= 0 {
		return sqlite.AlertRuleRecord{}, fmt.Errorf("价格告警阈值必须大于 0")
	}
	r.Symbol = strings.ToUpper(strings.TrimSpace(r.Symbol))
	if r.Kind != "DRAWDOWN_EXCEEDS" && r.Kind != "MARGIN_BUFFER_BELOW" {
		if r.Symbol == "" {
			return sqlite.AlertRuleRecord{}, fmt.Errorf("个股价格/涨跌幅告警必须指定标的代码")
		}
		validSym, err := domain.ValidateSymbol(r.Symbol)
		if err != nil {
			return sqlite.AlertRuleRecord{}, fmt.Errorf("标的代码格式无效: %w", err)
		}
		r.Symbol = validSym
	} else {
		r.Symbol = ""
	}
	r.Note = strings.TrimSpace(r.Note)
	if len([]rune(r.Note)) > 500 {
		return sqlite.AlertRuleRecord{}, fmt.Errorf("告警备注不能超过 500 个字符")
	}
	r.ID = strings.TrimSpace(r.ID)
	if len(r.ID) > 64 || strings.ContainsAny(r.ID, " \t\r\n/\\") {
		return sqlite.AlertRuleRecord{}, fmt.Errorf("告警规则 ID 格式无效")
	}
	r.Channel = strings.ToLower(strings.TrimSpace(r.Channel))
	if r.Channel == "" {
		r.Channel = "in_app"
	}
	if !ValidChannels[r.Channel] {
		return sqlite.AlertRuleRecord{}, fmt.Errorf("不支持的推送渠道: %s", r.Channel)
	}

	existing, err := s.store.ListAlertRules(ctx)
	if err != nil {
		return sqlite.AlertRuleRecord{}, err
	}
	var matchedExisting *sqlite.AlertRuleRecord
	for i := range existing {
		if r.ID != "" && existing[i].ID == r.ID {
			matchedExisting = &existing[i]
			break
		}
	}
	if matchedExisting == nil && len(existing) >= maxAlertRules {
		return sqlite.AlertRuleRecord{}, fmt.Errorf("最多可配置 %d 条告警规则，请先删除不再使用的旧规则", maxAlertRules)
	}

	plainWebhook := ""
	if r.Channel != "in_app" {
		if matchedExisting != nil && strings.Contains(r.WebhookURL, "••••") {
			dec, decErr := s.decryptWebhookURL(matchedExisting.WebhookURL)
			if decErr != nil {
				return sqlite.AlertRuleRecord{}, fmt.Errorf("无法读取原 Webhook 配置，请重新填写完整地址")
			}
			plainWebhook = dec
		} else {
			plainWebhook = strings.TrimSpace(r.WebhookURL)
		}
		if err := validateWebhookURL(plainWebhook); err != nil {
			return sqlite.AlertRuleRecord{}, err
		}
		encWebhook, err := s.encryptWebhookURL(plainWebhook)
		if err != nil {
			return sqlite.AlertRuleRecord{}, err
		}
		r.WebhookURL = encWebhook
	} else {
		r.WebhookURL = ""
	}
	if r.ID == "" {
		tok, err := security.RandomTokenHex(8)
		if err != nil {
			return sqlite.AlertRuleRecord{}, err
		}
		r.ID = "alt_" + tok
	}
	if r.CooldownSec < 60 {
		r.CooldownSec = 1800
	} else if r.CooldownSec > 30*86400 {
		r.CooldownSec = 30 * 86400
	}
	if err := s.store.UpsertAlertRule(ctx, r); err != nil {
		return sqlite.AlertRuleRecord{}, err
	}
	r.WebhookURL = MaskWebhookURL(plainWebhook)
	return r, nil
}

func (s *Service) DeleteRule(ctx context.Context, id string) error {
	return s.store.DeleteAlertRule(ctx, strings.TrimSpace(id))
}

// Evaluate checks all enabled rules against current portfolio, quotes, and margin snapshots.
func (s *Service) Evaluate(ctx context.Context, pf domain.PortfolioSummary, quotes map[string]domain.Quote, margins []domain.MarginSnapshot) ([]sqlite.AlertEventRecord, error) {
	type pendingFire struct {
		rule sqlite.AlertRuleRecord
		val  float64
		msg  string
	}

	s.evalMu.Lock()
	rules, err := s.store.ListAlertRules(ctx)
	if err != nil || len(rules) == 0 {
		s.evalMu.Unlock()
		return nil, err
	}

	posBySym := map[string]domain.AggregatedPosition{}
	for _, p := range pf.Positions {
		posBySym[strings.ToUpper(p.Symbol)] = p
	}
	now := time.Now().UTC()
	nowISO := now.Format(time.RFC3339)

	pending := make([]pendingFire, 0)
	for _, r := range rules {
		if !r.Enabled {
			continue
		}
		if r.LastTriggeredAt != "" {
			if lastT, err := time.Parse(time.RFC3339, r.LastTriggeredAt); err == nil {
				if now.Sub(lastT) < time.Duration(r.CooldownSec)*time.Second {
					continue
				}
			}
		}

		fired, val, msg := evaluateSingleRule(r, pf, posBySym, quotes, margins)
		if !fired {
			continue
		}

		// Record cooldown timestamp under evalMu before releasing the lock for external webhook I/O.
		if err := s.store.MarkAlertTriggered(ctx, r.ID, nowISO); err != nil {
			slog.Warn("mark alert triggered failed", "rule_id", r.ID, "err", err)
		}
		pending = append(pending, pendingFire{rule: r, val: val, msg: msg})
	}
	s.evalMu.Unlock()

	type webhookJob struct {
		evID int64
		rule sqlite.AlertRuleRecord
		msg  string
		val  float64
	}
	var jobs []webhookJob
	triggered := make([]sqlite.AlertEventRecord, 0, len(pending))
	for _, pfItem := range pending {
		r := pfItem.rule
		hasWebhook := r.Channel != "in_app" && strings.TrimSpace(r.WebhookURL) != ""

		// Always persist alert event + system log + broadcast owner SSE immediately
		// so slow or unreachable external webhooks never block in-app notifications.
		ev := sqlite.AlertEventRecord{
			RuleID:         r.ID,
			Symbol:         r.Symbol,
			Kind:           r.Kind,
			Message:        pfItem.msg,
			TriggeredValue: pfItem.val,
			Delivered:      !hasWebhook,
			Error:          "",
			CreatedAt:      nowISO,
		}
		evID, recErr := s.store.RecordAlertEventReturningID(ctx, ev)
		if recErr != nil {
			slog.Warn("record alert event failed", "rule_id", r.ID, "symbol", r.Symbol, "err", recErr)
			continue
		}
		ev.ID = evID
		s.store.AddSystemEvent(ctx, "warn", "alert", pfItem.msg, map[string]any{"rule_id": r.ID, "symbol": r.Symbol, "value": pfItem.val})
		s.metrics.RecordAlertTriggered()
		if s.hub != nil {
			s.hub.BroadcastOwner("alert_triggered", ev)
		}
		triggered = append(triggered, ev)
		if hasWebhook {
			jobs = append(jobs, webhookJob{evID: evID, rule: r, msg: pfItem.msg, val: pfItem.val})
		}
	}

	if len(jobs) > 0 {
		for _, job := range jobs {
			job := job
			s.bgMu.Lock()
			if s.bgClosed {
				s.bgMu.Unlock()
				break
			}
			bgCtx := s.bgCtx
			if bgCtx == nil {
				bgCtx = context.Background()
			}
			s.bgWG.Add(1)
			s.bgMu.Unlock()
			go func() {
				defer s.bgWG.Done()
				defer func() {
					if rec := recover(); rec != nil {
						slog.Error("alert webhook goroutine panic", "event_id", job.evID, "panic", rec)
					}
				}()
				select {
				case s.webhookSem <- struct{}{}:
				case <-bgCtx.Done():
					return
				}
				defer func() { <-s.webhookSem }()
				wCtx, cancel := context.WithTimeout(bgCtx, 8*time.Second)
				defer cancel()
				deliv := true
				errMsg := ""
				if err := s.dispatchWebhook(wCtx, job.rule, job.msg, job.val); err != nil {
					deliv = false
					errMsg = sanitizeWebhookErr(err)
				}
				if bgCtx.Err() != nil {
					return
				}
				uCtx, uCancel := context.WithTimeout(bgCtx, 5*time.Second)
				defer uCancel()
				if err := s.store.UpdateAlertEventDelivery(uCtx, job.evID, deliv, errMsg); err != nil {
					slog.Warn("update alert webhook delivery failed", "event_id", job.evID, "err", err)
				}
			}()
		}
	}
	return triggered, nil
}

func evaluateSingleRule(
	r sqlite.AlertRuleRecord,
	pf domain.PortfolioSummary,
	posBySym map[string]domain.AggregatedPosition,
	quotes map[string]domain.Quote,
	margins []domain.MarginSnapshot,
) (bool, float64, string) {
	sym := strings.ToUpper(r.Symbol)
	var price, dayPct float64
	hasDayPct := false
	if pos, ok := posBySym[sym]; ok {
		if pos.LastPrice != nil && *pos.LastPrice > 0 {
			price = *pos.LastPrice
		}
		if pos.DayChangePct != nil {
			dayPct = *pos.DayChangePct
			hasDayPct = true
		}
	}
	if q, ok := quotes[sym]; ok && q.LastPrice != nil && q.LastPrice.GreaterThan(domain.Zero) {
		if price <= 0 {
			price = domain.Float64(*q.LastPrice, 4)
		}
		if !hasDayPct && q.PrevClose != nil && q.PrevClose.GreaterThan(domain.Zero) {
			dayPct = domain.Float64(q.LastPrice.Sub(*q.PrevClose).Div(*q.PrevClose).Mul(domain.Hundred), 2)
			hasDayPct = true
		}
	}

	switch r.Kind {
	case "PRICE_ABOVE":
		if price > 0 && price >= r.Threshold {
			return true, price, fmt.Sprintf("价格上破告警：%s 现价 $%.2f ≥ 阈值 $%.2f", sym, price, r.Threshold)
		}
	case "PRICE_BELOW":
		if price > 0 && price <= r.Threshold {
			return true, price, fmt.Sprintf("价格下破告警：%s 现价 $%.2f ≤ 阈值 $%.2f", sym, price, r.Threshold)
		}
	case "DAY_CHG_ABOVE":
		if price > 0 && hasDayPct && dayPct >= r.Threshold {
			return true, dayPct, fmt.Sprintf("单日涨幅异动：%s 今日 %+.2f%% ≥ 阈值 +%.2f%%", sym, dayPct, r.Threshold)
		}
	case "DAY_CHG_BELOW":
		if price > 0 && hasDayPct && dayPct <= -absFloat(r.Threshold) {
			return true, dayPct, fmt.Sprintf("单日跌幅告警：%s 今日 %.2f%% ≤ 阈值 -%.2f%%", sym, dayPct, absFloat(r.Threshold))
		}
	case "DRAWDOWN_EXCEEDS":
		if pf.DayChangePct != nil && *pf.DayChangePct <= -absFloat(r.Threshold) {
			return true, *pf.DayChangePct, fmt.Sprintf("组合单日回撤告警：当日变动 %.2f%% 超过 -%.2f%% 阈值", *pf.DayChangePct, absFloat(r.Threshold))
		}
	case "MARGIN_BUFFER_BELOW":
		for _, m := range margins {
			if m.IsInCall || (m.MaintenanceReq > 0 && m.CushionPct <= r.Threshold) {
				lbl := strings.TrimSpace(m.AccountLabel)
				if lbl == "" {
					lbl = maskAccountFallback(m.AccountID)
				}
				return true, m.CushionPct, fmt.Sprintf("保证金安全垫告警：账户 %s 缓冲率 %.1f%% ≤ 阈值 %.1f%%", lbl, m.CushionPct, r.Threshold)
			}
		}
	}
	return false, 0, ""
}

func maskAccountFallback(raw string) string {
	s := strings.TrimSpace(raw)
	if len(s) >= 4 {
		return "****" + s[len(s)-4:]
	}
	if s == "" {
		return "主账户"
	}
	return "****"
}

func (s *Service) dispatchWebhook(ctx context.Context, r sqlite.AlertRuleRecord, message string, val float64) error {
	targetURL, err := s.decryptWebhookURL(r.WebhookURL)
	if err != nil {
		return err
	}
	if _, err := security.ValidateSafeExternalURL(targetURL); err != nil {
		return err
	}
	payload := map[string]any{
		"source":          "folio-v4",
		"rule_id":         r.ID,
		"symbol":          r.Symbol,
		"kind":            r.Kind,
		"message":         message,
		"triggered_value": val,
		"note":            r.Note,
		"timestamp":       time.Now().UTC().Format(time.RFC3339),
	}
	if r.Channel == "bark" {
		payload = map[string]any{"title": "Folio 风控告警", "body": message, "group": "Folio"}
	} else if r.Channel == "telegram" {
		payload = map[string]any{"text": "⚠️ Folio 风控告警\n" + message}
	}
	b, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.httpCli.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		return fmt.Errorf("webhook 重定向已被安全策略拒绝 (HTTP %d)", resp.StatusCode)
	}
	if resp.StatusCode >= 400 {
		return fmt.Errorf("webhook HTTP %d", resp.StatusCode)
	}
	return nil
}

func validateWebhookURL(raw string) error {
	_, err := security.ValidateSafeExternalURL(raw)
	return err
}

func absFloat(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

func demoAlertRules() []sqlite.AlertRuleRecord {
	now := time.Now().UTC().Format(time.RFC3339)
	return []sqlite.AlertRuleRecord{
		{
			ID: "demo_alt_1", Symbol: "NVDA", Kind: "PRICE_ABOVE", Threshold: 165,
			Channel: "in_app", Note: "突破前高提醒减仓锁定利润", Enabled: true, CooldownSec: 1800, CreatedAt: now, UpdatedAt: now,
		},
		{
			ID: "demo_alt_2", Symbol: "AAPL", Kind: "DAY_CHG_BELOW", Threshold: 3.5,
			Channel: "in_app", Note: "单日急跌 >3.5% 触发加仓评估", Enabled: true, CooldownSec: 1800, CreatedAt: now, UpdatedAt: now,
		},
		{
			ID: "demo_alt_3", Symbol: "", Kind: "MARGIN_BUFFER_BELOW", Threshold: 35,
			Channel: "in_app", Note: "任意账户保证金安全垫低于 35% 即时预警", Enabled: true, CooldownSec: 3600, CreatedAt: now, UpdatedAt: now,
		},
	}
}

func demoAlertEvents() []sqlite.AlertEventRecord {
	return []sqlite.AlertEventRecord{
		{
			ID: 1, RuleID: "demo_alt_1", Symbol: "NVDA", Kind: "PRICE_ABOVE",
			Message: "示例通知：NVDA 盘中触及阶段性观察位（访客演示模式）", TriggeredValue: 148.6,
			Delivered: true, CreatedAt: time.Now().UTC().Add(-2 * time.Hour).Format(time.RFC3339),
		},
	}
}
