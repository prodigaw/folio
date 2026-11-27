package alerts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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
	store   *sqlite.Store
	hub     *stream.Hub
	metrics *metrics.Collector
	httpCli *http.Client
	evalMu  sync.Mutex
}

func NewService(store *sqlite.Store, hub *stream.Hub, m *metrics.Collector) *Service {
	return &Service{
		store:   store,
		hub:     hub,
		metrics: m,
		httpCli: security.NewSSRFProtectedHTTPClient(8 * time.Second),
	}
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
		rules[i].WebhookURL = MaskWebhookURL(rules[i].WebhookURL)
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
	r.Symbol = strings.ToUpper(strings.TrimSpace(r.Symbol))
	if r.Kind != "DRAWDOWN_EXCEEDS" && r.Kind != "MARGIN_BUFFER_BELOW" && r.Symbol == "" {
		return sqlite.AlertRuleRecord{}, fmt.Errorf("个股价格/涨跌幅告警必须指定标的代码")
	}
	r.Channel = strings.ToLower(strings.TrimSpace(r.Channel))
	if r.Channel == "" {
		r.Channel = "in_app"
	}
	if !ValidChannels[r.Channel] {
		return sqlite.AlertRuleRecord{}, fmt.Errorf("不支持的推送渠道: %s", r.Channel)
	}
	if r.Channel != "in_app" {
		if r.ID != "" && strings.Contains(r.WebhookURL, "••••") {
			existing, err := s.store.ListAlertRules(ctx)
			if err != nil {
				return sqlite.AlertRuleRecord{}, err
			}
			for _, ex := range existing {
				if ex.ID == r.ID {
					r.WebhookURL = ex.WebhookURL
					break
				}
			}
		}
		if err := validateWebhookURL(r.WebhookURL); err != nil {
			return sqlite.AlertRuleRecord{}, err
		}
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
	}
	if err := s.store.UpsertAlertRule(ctx, r); err != nil {
		return sqlite.AlertRuleRecord{}, err
	}
	r.WebhookURL = MaskWebhookURL(r.WebhookURL)
	return r, nil
}

func (s *Service) DeleteRule(ctx context.Context, id string) error {
	return s.store.DeleteAlertRule(ctx, strings.TrimSpace(id))
}

// Evaluate checks all enabled rules against current portfolio, quotes, and margin snapshots.
func (s *Service) Evaluate(ctx context.Context, pf domain.PortfolioSummary, quotes map[string]domain.Quote, margins []domain.MarginSnapshot) ([]sqlite.AlertEventRecord, error) {
	s.evalMu.Lock()
	defer s.evalMu.Unlock()

	rules, err := s.store.ListAlertRules(ctx)
	if err != nil || len(rules) == 0 {
		return nil, err
	}

	posBySym := map[string]domain.AggregatedPosition{}
	for _, p := range pf.Positions {
		posBySym[strings.ToUpper(p.Symbol)] = p
	}
	now := time.Now().UTC()
	nowISO := now.Format(time.RFC3339)

	triggered := make([]sqlite.AlertEventRecord, 0)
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

		// Record cooldown timestamp before synchronous external webhook dispatch to avoid duplicate alerts.
		_ = s.store.MarkAlertTriggered(ctx, r.ID, nowISO)

		deliv := true
		errMsg := ""
		if r.Channel != "in_app" && strings.TrimSpace(r.WebhookURL) != "" {
			if err := s.dispatchWebhook(ctx, r, msg, val); err != nil {
				deliv = false
				errMsg = sanitizeWebhookErr(err)
			}
		}

		ev := sqlite.AlertEventRecord{
			RuleID:         r.ID,
			Symbol:         r.Symbol,
			Kind:           r.Kind,
			Message:        msg,
			TriggeredValue: val,
			Delivered:      deliv,
			Error:          errMsg,
			CreatedAt:      nowISO,
		}
		_ = s.store.RecordAlertEvent(ctx, ev)
		s.store.AddSystemEvent(ctx, "warn", "alert", msg, map[string]any{"rule_id": r.ID, "symbol": r.Symbol, "value": val})
		s.metrics.RecordAlertTriggered()
		if s.hub != nil {
			s.hub.BroadcastOwner("alert_triggered", ev)
		}
		triggered = append(triggered, ev)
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
	if pos, ok := posBySym[sym]; ok {
		if pos.LastPrice != nil {
			price = *pos.LastPrice
		}
		if pos.DayChangePct != nil {
			dayPct = *pos.DayChangePct
		}
	} else if q, ok := quotes[sym]; ok && q.LastPrice != nil {
		price = domain.Float64(*q.LastPrice, 4)
		if q.PrevClose != nil && q.PrevClose.GreaterThan(domain.Zero) {
			dayPct = domain.Float64(q.LastPrice.Sub(*q.PrevClose).Div(*q.PrevClose).Mul(domain.Hundred), 2)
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
		if price > 0 && dayPct >= r.Threshold {
			return true, dayPct, fmt.Sprintf("单日涨幅异动：%s 今日 %+.2f%% ≥ 阈值 +%.2f%%", sym, dayPct, r.Threshold)
		}
	case "DAY_CHG_BELOW":
		if price > 0 && dayPct <= -absFloat(r.Threshold) {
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
					lbl = m.AccountID
				}
				return true, m.CushionPct, fmt.Sprintf("保证金安全垫告警：账户 %s 缓冲率 %.1f%% ≤ 阈值 %.1f%%", lbl, m.CushionPct, r.Threshold)
			}
		}
	}
	return false, 0, ""
}

func (s *Service) dispatchWebhook(ctx context.Context, r sqlite.AlertRuleRecord, message string, val float64) error {
	if _, err := security.ValidateSafeExternalURL(r.WebhookURL); err != nil {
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
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimSpace(r.WebhookURL), bytes.NewReader(b))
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
