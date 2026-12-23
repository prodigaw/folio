package trading

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/ibkr"
	"folio/internal/adapters/schwab"
	"folio/internal/app/ledger"
	"folio/internal/app/quotes"
	"folio/internal/app/stream"
	syncengine "folio/internal/app/sync"
	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
	"golang.org/x/sync/singleflight"
)

const (
	previewTTL        = 180 * time.Second
	idempotencyTTL    = 600 * time.Second
	accountCacheTTL   = 15 * time.Second
	maxPreviewEntries = 200
)

type TradeError struct {
	Status  int
	Code    string
	Message string
}

func (e *TradeError) Error() string { return e.Message }

type previewRecord struct {
	token       string
	fingerprint string
	expiresAt   time.Time
}

type Service struct {
	cfgMgr    *config.Manager
	store     *sqlite.Store
	clock     *domain.MarketClock
	registry  *broker.Registry
	schwabCli *schwab.Client
	quoteSvc  *quotes.Service
	engine    *syncengine.Engine
	ledgerSvc *ledger.Service
	hub       *stream.Hub

	mu           sync.Mutex
	previews     map[string]previewRecord
	inflightIdem map[string]bool
	acctCacheAt  time.Time
	acctCache    []domain.TradeAccount
	acctCacheGen uint64
	acctSF       singleflight.Group

	acctLocksMu  sync.Mutex
	acctLocks    map[string]*sync.Mutex
	mockLedgerMu sync.Mutex

	bgMu     sync.Mutex
	bgClosed bool
	bgCtx    context.Context
	bgCancel context.CancelFunc
	bgWG     sync.WaitGroup
}

func NewService(
	cfgMgr *config.Manager,
	store *sqlite.Store,
	registry *broker.Registry,
	schwabCli *schwab.Client,
	quoteSvc *quotes.Service,
	engine *syncengine.Engine,
	ledgerSvc *ledger.Service,
	hub *stream.Hub,
) *Service {
	bgCtx, bgCancel := context.WithCancel(context.Background())
	return &Service{
		cfgMgr:       cfgMgr,
		store:        store,
		clock:        domain.NewMarketClock(),
		registry:     registry,
		schwabCli:    schwabCli,
		quoteSvc:     quoteSvc,
		engine:       engine,
		ledgerSvc:    ledgerSvc,
		hub:          hub,
		previews:     map[string]previewRecord{},
		inflightIdem: map[string]bool{},
		acctLocks:    map[string]*sync.Mutex{},
		bgCtx:        bgCtx,
		bgCancel:     bgCancel,
	}
}

// SetClock injects the shared server MarketClock (with live NYSE holiday/half-day calendar).
func (s *Service) SetClock(clock *domain.MarketClock) {
	if s != nil && clock != nil {
		s.clock = clock
	}
}

// Shutdown cancels and waits for any in-flight post-trade background refresh tasks.
func (s *Service) Shutdown() {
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

func (s *Service) goBackground(fn func(context.Context)) {
	if s == nil || fn == nil {
		return
	}
	s.bgMu.Lock()
	if s.bgClosed {
		s.bgMu.Unlock()
		return
	}
	parentCtx := s.bgCtx
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	s.bgWG.Add(1)
	s.bgMu.Unlock()
	go func() {
		defer s.bgWG.Done()
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("post-trade background task panicked", "recover", rec)
			}
		}()
		fn(parentCtx)
	}()
}

func (s *Service) accountLock(acctID string) *sync.Mutex {
	k := strings.TrimSpace(acctID)
	s.acctLocksMu.Lock()
	defer s.acctLocksMu.Unlock()
	if s.acctLocks == nil {
		s.acctLocks = map[string]*sync.Mutex{}
	}
	lk, ok := s.acctLocks[k]
	if !ok {
		lk = &sync.Mutex{}
		s.acctLocks[k] = lk
	}
	return lk
}

func (s *Service) isAccountAllowed(broker, acctID, acctLabel string) bool {
	cfg := s.cfgMgr.Current()
	allowed := cfg.Trading.AllowedAccounts
	if len(allowed) == 0 && s.Mode() != "mock" && (broker == "" || strings.EqualFold(broker, "schwab")) {
		allowed = cfg.Schwab.AccountHashes
	}
	if len(allowed) == 0 {
		return true
	}
	return schwab.AccountMatchesFilter("", acctID, acctLabel, allowed)
}

// Mode returns one of: mock | disabled | unavailable | dry_run | live.
func (s *Service) Mode() string {
	if s.cfgMgr.IsMock() {
		return "mock"
	}
	cfg := s.cfgMgr.Current()
	if !cfg.Trading.Enabled {
		return "disabled"
	}
	hasRegistry := s.registry != nil && len(s.registry.Enabled()) > 0
	hasSchwab := cfg.Schwab.Mode == "api" && s.schwabCli != nil
	if !hasRegistry && !hasSchwab {
		return "unavailable"
	}
	if cfg.Trading.DryRun {
		return "dry_run"
	}
	return "live"
}

func (s *Service) CanTrade() bool {
	m := s.Mode()
	return m == "mock" || m == "dry_run" || m == "live"
}

func (s *Service) Status() map[string]any {
	m := s.Mode()
	tcfg := s.cfgMgr.Current().Trading
	reason := ""
	switch m {
	case "disabled":
		reason = "服务端默认关闭交易功能（需在 config.yaml 中设置 trading.enabled: true 或环境变量 TRADING_ENABLED=true）"
	case "unavailable":
		reason = "当前无已启用的在线券商交易通道，无法执行下单"
	case "dry_run":
		reason = "演练模式：预检调用券商接口，下单/改单/撤单落本地模拟账本并保护真实委托"
	case "mock":
		reason = "模拟沙盒模式：开放 Schwab（整股）+ IBKR（碎股 / 按金额）双券商沙盒成交"
	case "live":
		reason = "实盘模式已开启：委托将直接路由至对应券商账户执行"
	}
	return map[string]any{
		"mode":               m,
		"enabled":            m != "disabled",
		"can_trade":          s.CanTrade(),
		"live":               m == "live",
		"dry_run":            m == "dry_run",
		"mock":               m == "mock",
		"require_preview":    tcfg.RequirePreview,
		"max_order_notional": tcfg.MaxOrderNotional,
		"reason":             reason,
	}
}

func (s *Service) requireEnabled() error {
	switch s.Mode() {
	case "disabled":
		return &TradeError{Status: 403, Code: "trading_disabled", Message: "交易功能已关闭，需通过服务端配置文件开启"}
	case "unavailable":
		return &TradeError{Status: 503, Code: "trading_unavailable", Message: "当前无可用券商 API 通道，交易服务不可用"}
	default:
		return nil
	}
}

type PreviewResult struct {
	PreviewToken        string                    `json:"preview_token"`
	ExpiresAt           string                    `json:"expires_at"`
	ExpiresInSeconds    int                       `json:"expires_in_seconds"`
	AccountHash         string                    `json:"account_hash"`
	Account             string                    `json:"account"`
	Broker              string                    `json:"broker"`
	BrokerLabel         string                    `json:"broker_label"`
	Capabilities        domain.BrokerCapabilities `json:"capabilities"`
	Spec                domain.OrderSpec          `json:"spec"`
	ReferencePrice      float64                   `json:"reference_price"`
	EstimatedShares     float64                   `json:"estimated_shares"`
	EstimatedNotional   float64                   `json:"estimated_notional"`
	EstimatedCommission float64                   `json:"estimated_commission"`
	EstimatedFees       float64                   `json:"estimated_fees"`
	BuyingPowerBefore   float64                   `json:"buying_power_before"`
	BuyingPowerAfter    float64                   `json:"buying_power_after"`
	HifoPreview         *domain.HifoSellPreview   `json:"hifo_preview,omitempty"`
	Warnings            []string                  `json:"warnings"`
	Rejects             []string                  `json:"rejects"`
	Mode                string                    `json:"mode"`
}

// PreviewOrder validates broker-specific rules (Schwab whole-share vs IBKR fractional/dollars),
// computes buying power + HIFO tax-lot impact preview on SELL, calls broker whatif/preview, and mints a 180s token.
func (s *Service) PreviewOrder(ctx context.Context, input domain.OrderInput) (PreviewResult, error) {
	if err := s.requireEnabled(); err != nil {
		return PreviewResult{}, err
	}
	acct, err := s.resolveAccount(ctx, input.AccountHash)
	if err != nil {
		return PreviewResult{}, err
	}
	input.AccountHash = acct.AccountHash

	spec, err := domain.ValidateOrderInputWithRules(input, rulesForAccount(acct))
	if err != nil {
		return PreviewResult{}, &TradeError{Status: 400, Code: "invalid_order", Message: err.Error()}
	}

	refPrice, err := s.referencePrice(ctx, spec)
	if err != nil {
		return PreviewResult{}, err
	}

	estShares, estNotional := computeNotionalAndShares(spec, refPrice)
	if err := s.enforceRiskGuardrails(ctx, acct, spec, estShares, estNotional, spec.ReplaceOrderID != ""); err != nil {
		return PreviewResult{}, err
	}

	mode := s.Mode()
	commission, fees := 0.0, 0.0
	bpAfter := acct.BuyingPower
	if spec.Side == "BUY" {
		bpAfter = math.Round((acct.BuyingPower-estNotional)*100) / 100
	}
	var warnings, rejects []string

	if mode == "live" || mode == "dry_run" {
		ad := s.adapterForBroker(acct.Broker)
		if ad == nil {
			return PreviewResult{}, &TradeError{Status: 503, Code: "broker_unavailable", Message: fmt.Sprintf("券商 %s 适配器未启用", acct.BrokerLabel)}
		}
		bp, err := ad.PreviewOrder(ctx, acct.AccountHash, spec)
		if err != nil {
			return PreviewResult{}, mapBrokerErr(acct.Broker, err)
		}
		commission = bp.EstimatedCommission
		fees = bp.EstimatedFees
		warnings = append(warnings, bp.Warnings...)
		rejects = append(rejects, bp.Rejects...)
		if len(rejects) > 0 {
			return PreviewResult{}, &TradeError{Status: 400, Code: "broker_rejected", Message: acct.BrokerLabel + " 预检拒绝：" + strings.Join(rejects, "；")}
		}
	} else {
		warnings = []string{"当前处于模拟交易沙盒，委托将在本地账本模拟执行"}
	}

	var hifoPrev *domain.HifoSellPreview
	if spec.Side == "SELL" {
		hifoPrev = s.computeHifoSellPreview(ctx, acct, spec.Symbol, estShares, refPrice)
	}

	tok, err := security.RandomTokenHex(24)
	if err != nil {
		return PreviewResult{}, err
	}
	exp := time.Now().UTC().Add(previewTTL)
	s.storePreview(previewRecord{
		token:       tok,
		fingerprint: spec.Fingerprint(),
		expiresAt:   exp,
	})

	s.store.AddSystemEvent(ctx, "info", "trade",
		fmt.Sprintf("订单预检通过：%s %s %s %s（预估 %.4g 股 / $%.2f）", acct.BrokerLabel, spec.Side, spec.Symbol, spec.OrderType, estShares, estNotional),
		map[string]any{"account": acct.Account, "broker": acct.Broker, "mode": mode})

	return PreviewResult{
		PreviewToken:        tok,
		ExpiresAt:           exp.Format(time.RFC3339),
		ExpiresInSeconds:    int(previewTTL.Seconds()),
		AccountHash:         acct.AccountHash,
		Account:             acct.Account,
		Broker:              acct.Broker,
		BrokerLabel:         acct.BrokerLabel,
		Capabilities:        acct.Capabilities,
		Spec:                spec,
		ReferencePrice:      refPrice,
		EstimatedShares:     estShares,
		EstimatedNotional:   estNotional,
		EstimatedCommission: commission,
		EstimatedFees:       fees,
		BuyingPowerBefore:   acct.BuyingPower,
		BuyingPowerAfter:    bpAfter,
		HifoPreview:         hifoPrev,
		Warnings:            nonNilStrSlice(warnings),
		Rejects:             nonNilStrSlice(rejects),
		Mode:                mode,
	}, nil
}

type SubmitInput struct {
	domain.OrderInput
	PreviewToken   string `json:"preview_token"`
	IdempotencyKey string `json:"idempotency_key"`
}

type SubmitResult struct {
	Order     domain.TradeOrder `json:"order"`
	Duplicate bool              `json:"duplicate"`
	Mode      string            `json:"mode"`
}

// SubmitOrder executes a new or replaced order with idempotency, preview token verification, and multi-broker routing.
func (s *Service) SubmitOrder(ctx context.Context, in SubmitInput, replaceOrderID string) (SubmitResult, error) {
	if err := s.requireEnabled(); err != nil {
		return SubmitResult{}, err
	}
	idem := strings.TrimSpace(in.IdempotencyKey)
	if len(idem) < 8 || len(idem) > 128 {
		return SubmitResult{}, &TradeError{Status: 400, Code: "invalid_idempotency_key", Message: "缺少有效的幂等键 idempotency_key（8–128 字符）"}
	}
	replaceOrderID = strings.TrimSpace(replaceOrderID)

	acct, err := s.resolveAccount(ctx, in.AccountHash)
	if err != nil {
		return SubmitResult{}, err
	}
	in.OrderInput.AccountHash = acct.AccountHash
	in.ReplaceOrderID = replaceOrderID

	spec, err := domain.ValidateOrderInputWithRules(in.OrderInput, rulesForAccount(acct))
	if err != nil {
		return SubmitResult{}, &TradeError{Status: 400, Code: "invalid_order", Message: err.Error()}
	}
	fp := spec.Fingerprint()

	// TRD-H2: claim inflight idempotency placeholder BEFORE querying store so concurrent duplicates cannot race past DB check.
	s.mu.Lock()
	if s.inflightIdem[idem] {
		s.mu.Unlock()
		return SubmitResult{}, &TradeError{Status: 409, Code: "duplicate_inflight", Message: "相同委托正在提交中，请勿重复点击"}
	}
	s.inflightIdem[idem] = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.inflightIdem, idem)
		s.mu.Unlock()
	}()

	prevOrder, prevHash, found, idemErr := s.store.FindOrderByIdempotencyKey(ctx, idem)
	if idemErr != nil {
		return SubmitResult{}, fmt.Errorf("校验委托幂等键失败: %w", idemErr)
	}
	if found {
		if prevHash != "" && prevHash != fp {
			return SubmitResult{}, &TradeError{
				Status:  409,
				Code:    "idempotency_mismatch",
				Message: "该幂等键已绑定不同参数的委托请求，禁止复用",
			}
		}
		prevStatus := strings.ToUpper(strings.TrimSpace(prevOrder.Status))
		if prevStatus == "PENDING_SUBMIT" || prevStatus == "SUBMIT_UNKNOWN" {
			return SubmitResult{}, &TradeError{
				Status:  409,
				Code:    "order_pending_reconcile",
				Message: fmt.Sprintf("该委托（%s，状态 %s）尚未完成对账，请先核对券商在途订单后再决定是否重新下单", prevOrder.OrderID, prevStatus),
			}
		}
		if entered, pErr := time.Parse(time.RFC3339, prevOrder.EnteredTime); pErr == nil && time.Since(entered) > idempotencyTTL {
			return SubmitResult{}, &TradeError{
				Status:  409,
				Code:    "idempotency_expired",
				Message: "该幂等键已超过 10 分钟有效期，请重新发起委托",
			}
		}
		return SubmitResult{Order: prevOrder, Duplicate: true, Mode: s.Mode()}, nil
	}

	// TRD-C1: atomically verify and consume single-use preview token BEFORE per-account submission.
	tcfg := s.cfgMgr.Current().Trading
	if tcfg.RequirePreview {
		if err := s.claimPreviewToken(in.PreviewToken, fp); err != nil {
			return SubmitResult{}, err
		}
	}

	// TRD-C2: serialize submissions per account, force-refresh buying power & holdings, and fail-closed on risk checks.
	lk := s.accountLock(acct.AccountHash)
	lk.Lock()
	defer lk.Unlock()

	freshAcct, err := s.refreshAccountForSubmit(ctx, acct)
	if err != nil {
		return SubmitResult{}, err
	}
	acct = freshAcct

	refPrice, err := s.referencePrice(ctx, spec)
	if err != nil {
		return SubmitResult{}, err
	}
	estShares, estNotional := computeNotionalAndShares(spec, refPrice)
	if err := s.enforceRiskGuardrails(ctx, acct, spec, estShares, estNotional, replaceOrderID != ""); err != nil {
		return SubmitResult{}, err
	}

	mode := s.Mode()
	if mode == "dry_run" && replaceOrderID != "" && !strings.HasPrefix(replaceOrderID, "DRY-") && !strings.HasPrefix(replaceOrderID, "MOCK-") {
		return SubmitResult{}, &TradeError{Status: 403, Code: "dry_run_protected", Message: "演练模式禁止修改真实券商委托"}
	}

	var order domain.TradeOrder
	nowISO := time.Now().UTC().Format(time.RFC3339)

	if mode == "live" {
		ad := s.adapterForBroker(acct.Broker)
		if ad == nil {
			return SubmitResult{}, &TradeError{Status: 503, Code: "broker_unavailable", Message: fmt.Sprintf("券商 %s 适配器未启用", acct.BrokerLabel)}
		}

		// Write-ahead PENDING_SUBMIT record before contacting the broker so crashes/retries fail closed.
		pendingOID := pendingOrderIDForKey(idem)
		if existingPend, hasPend, gErr := s.store.GetTradeOrder(ctx, pendingOID); gErr != nil {
			return SubmitResult{}, &TradeError{Status: 503, Code: "order_write_ahead_failed", Message: "校验预登记委托状态失败，已中止提交"}
		} else if hasPend {
			return SubmitResult{}, &TradeError{
				Status:  409,
				Code:    "order_pending_reconcile",
				Message: fmt.Sprintf("该幂等键已存在预登记委托（%s，状态 %s），请先核对券商在途订单", existingPend.OrderID, existingPend.Status),
			}
		}
		pendingDesc := "pending broker submission"
		if replaceOrderID != "" {
			pendingDesc = "pending broker replace of " + replaceOrderID
		}
		pendingOrder := domain.TradeOrder{
			OrderID:           pendingOID,
			Broker:            acct.Broker,
			AccountID:         acct.AccountHash,
			Account:           acct.Account,
			Symbol:            spec.Symbol,
			AssetType:         "EQUITY",
			Side:              spec.Side,
			OrderType:         spec.OrderType,
			OrderMode:         spec.OrderMode,
			Session:           spec.Session,
			Duration:          spec.Duration,
			Quantity:          estShares,
			CashAmount:        spec.CashAmount,
			RemainingQuantity: estShares,
			Price:             spec.Price,
			StopPrice:         spec.StopPrice,
			Status:            "PENDING_SUBMIT",
			StatusLabel:       domain.OrderStatusLabel("PENDING_SUBMIT"),
			StatusDescription: pendingDesc,
			Mode:              "live",
			Simulated:         false,
			Editable:          false,
			Cancelable:        false,
			EnteredTime:       nowISO,
		}
		if waErr := s.store.SaveTradeOrder(ctx, pendingOrder, idem, fp, "pending_submit", map[string]any{"replace": replaceOrderID, "broker": acct.Broker}); waErr != nil {
			slog.Error("write-ahead pending live order failed", "order_id", pendingOID, "err", waErr)
			if strings.Contains(strings.ToLower(waErr.Error()), "unique") {
				return SubmitResult{}, &TradeError{
					Status:  409,
					Code:    "order_pending_reconcile",
					Message: "该幂等键已存在待对账或已提交委托，已阻止重复下单",
				}
			}
			return SubmitResult{}, &TradeError{
				Status:  503,
				Code:    "order_write_ahead_failed",
				Message: "写入委托预登记记录失败，已中止向券商提交",
			}
		}

		var brokerOID, status string
		if replaceOrderID != "" {
			brokerOID, err = ad.ReplaceOrder(ctx, acct.AccountHash, replaceOrderID, spec)
			status = "ACCEPTED"
		} else {
			brokerOID, status, err = ad.PlaceOrder(ctx, acct.AccountHash, spec)
		}

		persistCtx, persistCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer persistCancel()

		if err != nil {
			if isDefiniteBrokerRejection(err) {
				pendingOrder.Status = "REJECTED"
				pendingOrder.StatusLabel = domain.OrderStatusLabel("REJECTED")
				pendingOrder.StatusDescription = truncateStatusDesc(err.Error(), 300)
				pendingOrder.CloseTime = time.Now().UTC().Format(time.RFC3339)
				if rejErr := s.store.SaveTradeOrder(persistCtx, pendingOrder, idem, fp, "rejected_live", map[string]any{"replace": replaceOrderID, "broker": acct.Broker, "error": err.Error()}); rejErr != nil {
					slog.Error("update rejected pending live order failed", "order_id", pendingOID, "err", rejErr)
				}
			} else {
				// Ambiguous broker failure (timeout, network drop, 408/429/5xx):
				// the broker may have accepted the order, so keep it as SUBMIT_UNKNOWN
				// to block automatic idempotent duplicate submission until reconciled.
				pendingOrder.Status = "SUBMIT_UNKNOWN"
				pendingOrder.StatusLabel = domain.OrderStatusLabel("SUBMIT_UNKNOWN")
				pendingOrder.StatusDescription = truncateStatusDesc("ambiguous broker submit error: "+err.Error(), 300)
				if unkErr := s.store.SaveTradeOrder(persistCtx, pendingOrder, idem, fp, "submit_unknown", map[string]any{"replace": replaceOrderID, "broker": acct.Broker, "error": err.Error()}); unkErr != nil {
					slog.Error("update submit_unknown pending live order failed", "order_id", pendingOID, "err", unkErr)
				}
				s.store.AddSystemEvent(persistCtx, "error", "trade",
					fmt.Sprintf("实盘委托 %s 提交响应状态不明（%s），已锁定幂等键防重，请先核对券商在途订单", pendingOID, truncateStatusDesc(err.Error(), 120)),
					map[string]any{"pending_order_id": pendingOID, "broker": acct.Broker, "symbol": spec.Symbol})
			}
			return SubmitResult{}, mapBrokerErr(acct.Broker, err)
		}
		if brokerOID == "" {
			hx, _ := security.RandomTokenHex(6)
			brokerOID = "LIVE-" + strings.ToUpper(hx)
		}
		if status == "" {
			status = "ACCEPTED"
		}
		isAct := domain.IsOrderActive(status)
		editable := isAct && status != "AWAITING_MANUAL_REVIEW"
		order = domain.TradeOrder{
			OrderID:           brokerOID,
			BrokerOrderID:     brokerOID,
			Broker:            acct.Broker,
			AccountID:         acct.AccountHash,
			Account:           acct.Account,
			Symbol:            spec.Symbol,
			AssetType:         "EQUITY",
			Side:              spec.Side,
			OrderType:         spec.OrderType,
			OrderMode:         spec.OrderMode,
			Session:           spec.Session,
			Duration:          spec.Duration,
			Quantity:          estShares,
			CashAmount:        spec.CashAmount,
			RemainingQuantity: estShares,
			Price:             spec.Price,
			StopPrice:         spec.StopPrice,
			Status:            status,
			StatusLabel:       domain.OrderStatusLabel(status),
			Mode:              "live",
			Simulated:         false,
			Editable:          editable,
			Cancelable:        isAct,
			EnteredTime:       nowISO,
		}
		if saveErr := s.finalizePendingLiveOrder(persistCtx, pendingOID, order, replaceOrderID, acct.Broker, idem, fp); saveErr != nil {
			slog.Error("finalize live trade order failed; marking SUBMIT_UNKNOWN", "pending_order_id", pendingOID, "order_id", order.OrderID, "err", saveErr)
			pendingOrder.BrokerOrderID = order.OrderID
			pendingOrder.Status = "SUBMIT_UNKNOWN"
			pendingOrder.StatusLabel = domain.OrderStatusLabel("SUBMIT_UNKNOWN")
			pendingOrder.StatusDescription = truncateStatusDesc(fmt.Sprintf("broker accepted order_id=%s; local save failed: %v", order.OrderID, saveErr), 300)
			if unkErr := s.store.SaveTradeOrder(persistCtx, pendingOrder, idem, fp, "submit_unknown", map[string]any{"broker_order_id": order.OrderID, "broker": acct.Broker, "error": saveErr.Error()}); unkErr != nil {
				slog.Error("mark pending live order SUBMIT_UNKNOWN failed", "pending_order_id", pendingOID, "order_id", order.OrderID, "err", unkErr)
			}
			s.invalidateAccountCache()
			s.store.AddSystemEvent(persistCtx, "error", "trade",
				fmt.Sprintf("券商已受理委托 %s，但本地账本持久化失败，请人工核对切勿重复下单", order.OrderID),
				map[string]any{"order_id": order.OrderID, "pending_order_id": pendingOID, "broker": acct.Broker})
			return SubmitResult{Order: order, Duplicate: false, Mode: mode}, &TradeError{
				Status:  500,
				Code:    "order_persist_failed",
				Message: fmt.Sprintf("券商已受理委托（order_id=%s），但本地账本持久化失败，请勿重复提交并先核对券商在途订单", order.OrderID),
			}
		}
		s.invalidateAccountCache()
		if s.engine != nil {
			s.goBackground(func(parentCtx context.Context) {
				rCtx, cancel := context.WithTimeout(parentCtx, 30*time.Second)
				defer cancel()
				s.engine.RefreshPositions(rCtx, "trade")
			})
		}
	} else {
		prefix := "MOCK-"
		if mode == "dry_run" {
			prefix = "DRY-"
		}
		var prevToReplace *domain.TradeOrder
		if replaceOrderID != "" {
			prev, ok, gErr := s.store.GetTradeOrder(ctx, replaceOrderID)
			if gErr != nil {
				return SubmitResult{}, gErr
			}
			if !ok {
				return SubmitResult{}, &TradeError{Status: 404, Code: "order_not_found", Message: "未找到待改单的原委托"}
			}
			if prev.AccountID != acct.AccountHash {
				return SubmitResult{}, &TradeError{Status: 403, Code: "account_mismatch", Message: "原委托不属于当前选中账户"}
			}
			if !domain.IsOrderActive(prev.Status) {
				return SubmitResult{}, &TradeError{Status: 400, Code: "not_replaceable", Message: "该委托已结束，无法改单"}
			}
			prev.Status = "REPLACED"
			prev.StatusLabel = domain.OrderStatusLabel("REPLACED")
			prev.Editable = false
			prev.Cancelable = false
			prev.CloseTime = nowISO
			prevToReplace = &prev
		}

		randSuffix, _ := security.RandomTokenHex(4)
		oid := prefix + strings.ToUpper(randSuffix)
		status := "WORKING"
		filledQty, remQty := 0.0, estShares
		var avgFill *float64
		editable, cancelable := true, true
		closeTime := ""
		filledTime := ""

		if spec.OrderType == "MARKET" {
			status = "FILLED"
			filledQty = estShares
			remQty = 0
			p := refPrice
			avgFill = &p
			editable = false
			cancelable = false
			closeTime = nowISO
			filledTime = nowISO
		}

		order = domain.TradeOrder{
			OrderID:           oid,
			Broker:            acct.Broker,
			AccountID:         acct.AccountHash,
			Account:           acct.Account,
			Symbol:            spec.Symbol,
			AssetType:         "EQUITY",
			Side:              spec.Side,
			OrderType:         spec.OrderType,
			OrderMode:         spec.OrderMode,
			Session:           spec.Session,
			Duration:          spec.Duration,
			Quantity:          estShares,
			CashAmount:        spec.CashAmount,
			FilledQuantity:    filledQty,
			RemainingQuantity: remQty,
			Price:             spec.Price,
			StopPrice:         spec.StopPrice,
			AvgFillPrice:      avgFill,
			Status:            status,
			StatusLabel:       domain.OrderStatusLabel(status),
			Mode:              mode,
			Simulated:         true,
			Editable:          editable,
			Cancelable:        cancelable,
			EnteredTime:       nowISO,
			FilledTime:        filledTime,
			CloseTime:         closeTime,
		}
		if mode == "mock" && status == "FILLED" {
			// Persist order and apply mock position/cash/transaction fill in ONE atomic SQLite transaction.
			if fillErr := s.commitMockFilledOrder(ctx, prevToReplace, order, idem, fp, estNotional, replaceOrderID, acct, spec, estShares, refPrice); fillErr != nil {
				slog.Error("atomic mock fill failed", "order_id", order.OrderID, "err", fillErr)
				s.invalidateAccountCache()
				return SubmitResult{}, &TradeError{
					Status:  500,
					Code:    "mock_fill_failed",
					Message: "模拟成交写入本地账本失败：" + fillErr.Error(),
				}
			}
			if s.engine != nil {
				s.engine.InvalidateCache()
			}
		} else if prevToReplace != nil {
			if err := s.store.ReplaceTradeOrder(ctx, *prevToReplace, map[string]any{"by": idem, "new_order_id": order.OrderID}, order, idem, fp, "submitted_"+mode, map[string]any{"notional": estNotional, "broker": acct.Broker, "replace": replaceOrderID}); err != nil {
				return SubmitResult{}, err
			}
		} else if err := s.store.SaveTradeOrder(ctx, order, idem, fp, "submitted_"+mode, map[string]any{"notional": estNotional, "broker": acct.Broker}); err != nil {
			return SubmitResult{}, err
		}
		s.invalidateAccountCache()
	}

	if s.hub != nil {
		s.hub.Broadcast("order_update", order)
	}

	s.store.AddSystemEvent(ctx, "info", "trade",
		fmt.Sprintf("已提交委托 %s：%s %s %s %.4g 股（%s）", order.OrderID, acct.BrokerLabel, order.Side, order.Symbol, estShares, order.StatusLabel),
		map[string]any{"order_id": order.OrderID, "broker": acct.Broker, "mode": mode})

	return SubmitResult{Order: order, Duplicate: false, Mode: mode}, nil
}

// CancelOrder cancels an active order across adapters or local sandbox ledger.
func (s *Service) CancelOrder(ctx context.Context, orderID, accountHash string) (domain.TradeOrder, error) {
	if err := s.requireEnabled(); err != nil {
		return domain.TradeOrder{}, err
	}
	orderID = strings.TrimSpace(orderID)
	if orderID == "" {
		return domain.TradeOrder{}, &TradeError{Status: 400, Code: "invalid_order_id", Message: "缺少订单编号"}
	}

	mode := s.Mode()
	if mode == "dry_run" && !strings.HasPrefix(orderID, "DRY-") && !strings.HasPrefix(orderID, "MOCK-") {
		return domain.TradeOrder{}, &TradeError{Status: 403, Code: "dry_run_protected", Message: "演练模式禁止撤销真实券商委托"}
	}

	if mode == "mock" || strings.HasPrefix(orderID, "DRY-") || strings.HasPrefix(orderID, "MOCK-") {
		peek, found, err := s.store.GetTradeOrder(ctx, orderID)
		if err != nil {
			return domain.TradeOrder{}, err
		}
		if !found {
			return domain.TradeOrder{}, &TradeError{Status: 404, Code: "order_not_found", Message: "未找到该委托记录"}
		}
		lk := s.accountLock(peek.AccountID)
		lk.Lock()
		defer lk.Unlock()

		o, found, err := s.store.GetTradeOrder(ctx, orderID)
		if err != nil {
			return domain.TradeOrder{}, err
		}
		if !found {
			return domain.TradeOrder{}, &TradeError{Status: 404, Code: "order_not_found", Message: "未找到该委托记录"}
		}
		if accountHash != "" && o.AccountID != accountHash && o.Account != accountHash {
			return domain.TradeOrder{}, &TradeError{Status: 403, Code: "account_mismatch", Message: "委托归属账户不匹配"}
		}
		if !s.isAccountAllowed(o.Broker, o.AccountID, o.Account) {
			return domain.TradeOrder{}, &TradeError{Status: 403, Code: "account_not_allowed", Message: "指定账户不在允许交易白名单内"}
		}
		if !domain.IsOrderActive(o.Status) {
			return domain.TradeOrder{}, &TradeError{Status: 400, Code: "not_cancelable", Message: "该委托已结束，无法撤单"}
		}
		o.Status = "CANCELED"
		o.StatusLabel = domain.OrderStatusLabel("CANCELED")
		o.Editable = false
		o.Cancelable = false
		o.CloseTime = time.Now().UTC().Format(time.RFC3339)
		if saveErr := s.store.SaveTradeOrder(ctx, o, "", "", "canceled", nil); saveErr != nil {
			return domain.TradeOrder{}, fmt.Errorf("保存撤单状态失败: %w", saveErr)
		}
		s.invalidateAccountCache()
		if s.hub != nil {
			s.hub.Broadcast("order_update", o)
		}
		s.store.AddSystemEvent(ctx, "info", "trade", fmt.Sprintf("已撤销模拟委托 %s（%s）", o.OrderID, o.Symbol), nil)
		return o, nil
	}

	acct, err := s.resolveAccount(ctx, accountHash)
	if err != nil {
		return domain.TradeOrder{}, err
	}
	lk := s.accountLock(acct.AccountHash)
	lk.Lock()
	defer lk.Unlock()
	ad := s.adapterForBroker(acct.Broker)
	if ad == nil {
		return domain.TradeOrder{}, &TradeError{Status: 503, Code: "broker_unavailable", Message: fmt.Sprintf("券商 %s 适配器未启用", acct.BrokerLabel)}
	}
	if err := ad.CancelOrder(ctx, acct.AccountHash, orderID); err != nil {
		return domain.TradeOrder{}, mapBrokerErr(acct.Broker, err)
	}
	s.invalidateAccountCache()
	nowISO := time.Now().UTC().Format(time.RFC3339)
	resOrder := domain.TradeOrder{
		OrderID:       orderID,
		BrokerOrderID: orderID,
		Broker:        acct.Broker,
		AccountID:     acct.AccountHash,
		Account:       acct.Account,
		Status:        "PENDING_CANCEL",
		StatusLabel:   domain.OrderStatusLabel("PENDING_CANCEL"),
		Mode:          "live",
		Editable:      false,
		Cancelable:    false,
	}
	if stored, ok, _ := s.store.GetTradeOrder(ctx, orderID); ok {
		resOrder = stored
		nextStatus := "PENDING_CANCEL"
		if stored.Status == "AWAITING_MANUAL_REVIEW" {
			nextStatus = "CANCELED"
			resOrder.CloseTime = nowISO
		}
		resOrder.Status = nextStatus
		resOrder.StatusLabel = domain.OrderStatusLabel(nextStatus)
		resOrder.Editable = false
		resOrder.Cancelable = false
		if saveErr := s.store.SaveTradeOrder(ctx, resOrder, "", "", "canceled_live", map[string]any{"broker": acct.Broker}); saveErr != nil {
			slog.Error("save live canceled order failed", "order_id", resOrder.OrderID, "err", saveErr)
		}
	}
	if s.hub != nil {
		s.hub.Broadcast("order_update", resOrder)
	}
	s.store.AddSystemEvent(ctx, "info", "trade", fmt.Sprintf("已发送撤单指令 %s（%s）", orderID, acct.BrokerLabel), map[string]any{"account": acct.Account})
	return resOrder, nil
}

// --- Pending Order & Adapter Helpers ---

func pendingOrderIDForKey(idem string) string {
	sum := sha256.Sum256([]byte(idem))
	return "PENDING-" + strings.ToUpper(hex.EncodeToString(sum[:8]))
}

func truncateStatusDesc(s string, maxRunes int) string {
	s = strings.TrimSpace(s)
	if maxRunes <= 0 {
		return s
	}
	if r := []rune(s); len(r) > maxRunes {
		return string(r[:maxRunes])
	}
	return s
}

func (s *Service) finalizePendingLiveOrder(ctx context.Context, pendingOID string, order domain.TradeOrder, replaceOrderID, broker, idempotencyKey, requestHash string) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	editInt, cancInt := 0, 0
	if order.Editable {
		editInt = 1
	}
	if order.Cancelable {
		cancInt = 1
	}
	return s.store.WithTx(ctx, func(tx *sql.Tx) error {
		// In-place live order modification (IBKR Gateway/MCP modify_order or Schwab fallback without Location header):
		// broker returns the SAME order_id as replaceOrderID, which already exists as PK in trade_orders.
		if replaceOrderID != "" && order.OrderID == replaceOrderID {
			if _, err := tx.ExecContext(ctx, `DELETE FROM trade_orders WHERE order_id = ?`, pendingOID); err != nil {
				return err
			}
			var existing int
			if err := tx.QueryRowContext(ctx, `SELECT COUNT(1) FROM trade_orders WHERE order_id = ?`, order.OrderID).Scan(&existing); err != nil {
				return err
			}
			if existing > 0 {
				var cashVal, priceVal, stopVal any
				if order.CashAmount != nil {
					cashVal = fmt.Sprintf("%.2f", *order.CashAmount)
				}
				if order.Price != nil {
					priceVal = fmt.Sprintf("%.4f", *order.Price)
				}
				if order.StopPrice != nil {
					stopVal = fmt.Sprintf("%.4f", *order.StopPrice)
				}
				if _, err := tx.ExecContext(ctx, `
					UPDATE trade_orders
					SET broker_order_id = ?, side = ?, order_type = ?, order_mode = ?, session = ?, duration = ?,
					    quantity = ?, cash_amount = ?, remaining_quantity = ?, limit_price = ?, stop_price = ?,
					    status = ?, status_description = ?, editable = ?, cancelable = ?,
					    idempotency_key = ?, request_hash = ?, updated_at = ?
					WHERE order_id = ?
				`,
					order.BrokerOrderID, order.Side, order.OrderType, order.OrderMode, order.Session, order.Duration,
					fmt.Sprintf("%.4f", order.Quantity), cashVal, fmt.Sprintf("%.4f", order.RemainingQuantity), priceVal, stopVal,
					order.Status, order.StatusDescription, editInt, cancInt,
					idempotencyKey, requestHash, nowISO, order.OrderID,
				); err != nil {
					return err
				}
				pb, _ := json.Marshal(map[string]any{
					"replace":          replaceOrderID,
					"broker":           broker,
					"pending_order_id": pendingOID,
					"in_place":         true,
				})
				_, err := tx.ExecContext(ctx, `
					INSERT INTO order_audit_events (order_id, event_type, payload_json, created_at)
					VALUES (?, ?, ?, ?)
				`, order.OrderID, "replaced_live", string(pb), nowISO)
				return err
			}
			return sqlite.SaveTradeOrderTx(ctx, tx, order, idempotencyKey, requestHash, "replaced_live", map[string]any{
				"replace":          replaceOrderID,
				"broker":           broker,
				"pending_order_id": pendingOID,
				"in_place":         true,
			})
		}

		res, err := tx.ExecContext(ctx, `
			UPDATE trade_orders
			SET order_id = ?, broker_order_id = ?, status = ?, status_description = ?,
			    editable = ?, cancelable = ?, updated_at = ?
			WHERE order_id = ?
		`, order.OrderID, order.BrokerOrderID, order.Status, order.StatusDescription, editInt, cancInt, nowISO, pendingOID)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			return fmt.Errorf("pending live order %s not found", pendingOID)
		}
		if replaceOrderID != "" {
			if _, err := tx.ExecContext(ctx, `
				UPDATE trade_orders
				SET status = 'REPLACED', editable = 0, cancelable = 0, closed_at = ?, updated_at = ?
				WHERE order_id = ?
			`, nowISO, nowISO, replaceOrderID); err != nil {
				return err
			}
			oldPB, _ := json.Marshal(map[string]any{"new_order_id": order.OrderID, "broker": broker})
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO order_audit_events (order_id, event_type, payload_json, created_at)
				VALUES (?, ?, ?, ?)
			`, replaceOrderID, "replaced", string(oldPB), nowISO); err != nil {
				return err
			}
		}
		pb, _ := json.Marshal(map[string]any{
			"replace":          replaceOrderID,
			"broker":           broker,
			"pending_order_id": pendingOID,
		})
		_, err = tx.ExecContext(ctx, `
			INSERT INTO order_audit_events (order_id, event_type, payload_json, created_at)
			VALUES (?, ?, ?, ?)
		`, order.OrderID, "submitted_live", string(pb), nowISO)
		return err
	})
}

func (s *Service) activeAdapters() []broker.Adapter {
	if s.registry != nil {
		return s.registry.Enabled()
	}
	if s.schwabCli != nil && s.schwabCli.Enabled() {
		return []broker.Adapter{s.schwabCli}
	}
	return nil
}

func (s *Service) adapterForBroker(brk string) broker.Adapter {
	b := strings.ToLower(strings.TrimSpace(brk))
	if b == "" {
		b = "schwab"
	}
	if s.registry != nil {
		if a, ok := s.registry.Get(b); ok && a.Enabled() {
			return a
		}
	}
	if b == "schwab" && s.schwabCli != nil && s.schwabCli.Enabled() {
		return s.schwabCli
	}
	return nil
}

func (s *Service) storePreview(rec previewRecord) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	for k, v := range s.previews {
		if now.After(v.expiresAt) {
			delete(s.previews, k)
		}
	}
	if len(s.previews) >= maxPreviewEntries {
		var oldestKey string
		var oldestExp time.Time
		for k, v := range s.previews {
			if oldestKey == "" || v.expiresAt.Before(oldestExp) {
				oldestKey = k
				oldestExp = v.expiresAt
			}
		}
		if oldestKey != "" {
			delete(s.previews, oldestKey)
		}
	}
	s.previews[rec.token] = rec
}

func (s *Service) claimPreviewToken(tok, expectedFP string) error {
	tok = strings.TrimSpace(tok)
	if tok == "" {
		return &TradeError{Status: 400, Code: "preview_required", Message: "提交委托前必须先完成预检"}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.previews[tok]
	if !ok {
		return &TradeError{Status: 400, Code: "invalid_preview_token", Message: "预检令牌无效或已使用，请重新预检"}
	}
	if time.Now().UTC().After(rec.expiresAt) {
		delete(s.previews, tok)
		return &TradeError{Status: 400, Code: "preview_expired", Message: "预检令牌已过期（180秒），请重新预检"}
	}
	if rec.fingerprint != expectedFP {
		return &TradeError{Status: 400, Code: "preview_mismatch", Message: "订单参数已变更，请重新执行预检"}
	}
	delete(s.previews, tok)
	return nil
}

func isDefiniteBrokerRejection(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, schwab.ErrAuthRequired) || errors.Is(err, ibkr.ErrMCPAuthRequired) {
		return true
	}
	var te *TradeError
	if errors.As(err, &te) {
		return te.Status >= 400 && te.Status < 500 && te.Status != 408 && te.Status != 429
	}
	var apiErr *schwab.APIError
	if errors.As(err, &apiErr) {
		return apiErr.Status >= 400 && apiErr.Status < 500 && apiErr.Status != 408 && apiErr.Status != 429
	}
	var ibErr *ibkr.APIError
	if errors.As(err, &ibErr) {
		return ibErr.Status >= 400 && ibErr.Status < 500 && ibErr.Status != 408 && ibErr.Status != 429
	}
	return false
}

func mapBrokerErr(brk string, err error) error {
	if errors.Is(err, schwab.ErrAuthRequired) {
		return &TradeError{Status: 401, Code: "schwab_auth", Message: "嘉信账户 OAuth 授权已过期，请在服务端重新授权：" + err.Error()}
	}
	if errors.Is(err, ibkr.ErrMCPAuthRequired) {
		return &TradeError{Status: 401, Code: "ibkr_auth", Message: "IBKR MCP OAuth 授权已失效，请在设置页重新连接：" + err.Error()}
	}
	var apiErr *schwab.APIError
	if errors.As(err, &apiErr) {
		status := 502
		if apiErr.Status == 429 {
			status = 429
		} else if apiErr.Status >= 400 && apiErr.Status < 500 {
			status = 400
		}
		return &TradeError{Status: status, Code: "schwab_api_error", Message: apiErr.Error()}
	}
	var ibErr *ibkr.APIError
	if errors.As(err, &ibErr) {
		status := 503
		if ibErr.Status == 429 {
			status = 429
		} else if ibErr.Status >= 400 && ibErr.Status < 500 {
			status = 400
		}
		return &TradeError{Status: status, Code: "ibkr_api_error", Message: ibErr.Error()}
	}
	if brk == "ibkr" {
		return &TradeError{Status: 503, Code: "ibkr_api_error", Message: err.Error()}
	}
	return &TradeError{Status: 502, Code: "broker_error", Message: err.Error()}
}

func nonNilFloatMap(m map[string]float64) map[string]float64 {
	if m == nil {
		return map[string]float64{}
	}
	return m
}

func nonNilStrSlice(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}
