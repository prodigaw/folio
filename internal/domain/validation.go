package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strings"
)

var SymbolRegex = regexp.MustCompile(`^[A-Z0-9]+(?:[.\-][A-Z0-9]+)*$`)

// Unified 13 active order statuses across backend and frontend.
var ActiveOrderStatuses = map[string]struct{}{
	"NEW":                     {},
	"AWAITING_PARENT_ORDER":   {},
	"AWAITING_CONDITION":      {},
	"AWAITING_STOP_CONDITION": {},
	"AWAITING_MANUAL_REVIEW":  {},
	"ACCEPTED":                {},
	"AWAITING_UR_OUT":         {},
	"PENDING_ACTIVATION":      {},
	"PENDING_REPLACE":         {},
	"PENDING_CANCEL":          {},
	"QUEUED":                  {},
	"WORKING":                 {},
	"PARTIALLY_FILLED":        {},
}

// Complete 20-state Schwab/IBKR normalized order status labels.
var OrderStatusLabels = map[string]string{
	"AWAITING_PARENT_ORDER":   "待主单",
	"AWAITING_CONDITION":      "待条件触发",
	"AWAITING_STOP_CONDITION": "待止损触发",
	"AWAITING_MANUAL_REVIEW":  "人工审核中",
	"ACCEPTED":                "已受理",
	"AWAITING_UR_OUT":         "撤单确认中",
	"PENDING_ACTIVATION":      "待激活",
	"QUEUED":                  "排队中",
	"WORKING":                 "委托中",
	"REJECTED":                "已拒绝",
	"PENDING_CANCEL":          "撤单中",
	"CANCELED":                "已撤单",
	"PENDING_REPLACE":         "改单中",
	"REPLACED":                "已改单",
	"FILLED":                  "已成交",
	"EXPIRED":                 "已过期",
	"NEW":                     "新建",
	"AWAITING_RELEASE_TIME":   "待释放",
	"PENDING_ACKNOWLEDGEMENT": "待确认",
	"PENDING_RECALL":          "召回中",
	"PENDING_SUBMIT":          "提交中",
	"SUBMIT_UNKNOWN":          "提交待确认",
	"PARTIALLY_FILLED":        "部分成交",
}

func IsOrderActive(status string) bool {
	_, ok := ActiveOrderStatuses[strings.ToUpper(strings.TrimSpace(status))]
	return ok
}

func OrderStatusLabel(status string) string {
	s := strings.ToUpper(strings.TrimSpace(status))
	if lbl, ok := OrderStatusLabels[s]; ok {
		return lbl
	}
	return s
}

// ValidateSymbol validates a US equity / ETF symbol.
func ValidateSymbol(raw string) (string, error) {
	s := strings.ToUpper(strings.TrimSpace(raw))
	if len(s) > 12 || !SymbolRegex.MatchString(s) {
		return "", fmt.Errorf("请输入合法的美股/ETF 代码（如 NVDA、BRK.B）")
	}
	return s, nil
}

// BrokerOrderRules defines broker-specific quantity & dollar-order capability constraints.
type BrokerOrderRules struct {
	AllowFractional   bool
	AllowDollarOrders bool
	BrokerLabel       string
}

// OrderSpec is the validated, canonical single-leg US equity spot order request
// (supporting both whole/fractional SHARES and DOLLAR cashQty orders).
type OrderSpec struct {
	AccountHash    string   `json:"account_hash"`
	Symbol         string   `json:"symbol"`
	Side           string   `json:"side"`       // BUY | SELL
	OrderMode      string   `json:"order_mode"` // SHARES | DOLLARS
	Quantity       float64  `json:"quantity"`   // >0 up to 4dp in SHARES mode; 0 in DOLLARS mode
	CashAmount     *float64 `json:"cash_amount,omitempty"`
	OrderType      string   `json:"order_type"` // MARKET | LIMIT | STOP | STOP_LIMIT
	Session        string   `json:"session"`    // NORMAL | AM | PM | SEAMLESS
	Duration       string   `json:"duration"`   // DAY | GOOD_TILL_CANCEL
	Price          *float64 `json:"price,omitempty"`
	StopPrice      *float64 `json:"stop_price,omitempty"`
	ReplaceOrderID string   `json:"replace_order_id,omitempty"`
}

type OrderInput struct {
	AccountHash    string   `json:"account_hash"`
	Symbol         string   `json:"symbol"`
	Side           string   `json:"side"`
	OrderMode      string   `json:"order_mode,omitempty"`
	Quantity       float64  `json:"quantity"`
	CashAmount     *float64 `json:"cash_amount,omitempty"`
	OrderType      string   `json:"order_type"`
	Session        string   `json:"session"`
	Duration       string   `json:"duration"`
	Price          *float64 `json:"price"`
	StopPrice      *float64 `json:"stop_price"`
	ReplaceOrderID string   `json:"replace_order_id,omitempty"`
}

// ValidateOrderInput preserves strict Schwab whole-share defaults.
func ValidateOrderInput(in OrderInput) (OrderSpec, error) {
	return ValidateOrderInputWithRules(in, BrokerOrderRules{
		AllowFractional:   false,
		AllowDollarOrders: false,
	})
}

// ValidateOrderInputWithRules enforces broker-aware fractional / dollar rules
// and all US spot order cross-field constraints.
func ValidateOrderInputWithRules(in OrderInput, rules BrokerOrderRules) (OrderSpec, error) {
	sym, err := ValidateSymbol(in.Symbol)
	if err != nil {
		return OrderSpec{}, err
	}
	side := strings.ToUpper(strings.TrimSpace(in.Side))
	if side != "BUY" && side != "SELL" {
		return OrderSpec{}, fmt.Errorf("交易方向只能是 BUY（买入）或 SELL（卖出）")
	}

	mode := strings.ToUpper(strings.TrimSpace(in.OrderMode))
	if mode == "" {
		mode = "SHARES"
	}
	if mode != "SHARES" && mode != "DOLLARS" {
		return OrderSpec{}, fmt.Errorf("下单计量模式仅支持 SHARES（按股数）或 DOLLARS（按金额）")
	}

	ot := strings.ToUpper(strings.TrimSpace(in.OrderType))
	if ot == "" {
		ot = "LIMIT"
	}
	switch ot {
	case "MARKET", "LIMIT", "STOP", "STOP_LIMIT":
	default:
		return OrderSpec{}, fmt.Errorf("订单类型仅支持 MARKET / LIMIT / STOP / STOP_LIMIT")
	}

	sess := strings.ToUpper(strings.TrimSpace(in.Session))
	if sess == "" {
		sess = "NORMAL"
	}
	switch sess {
	case "NORMAL", "AM", "PM", "SEAMLESS":
	default:
		return OrderSpec{}, fmt.Errorf("交易时段仅支持 NORMAL / AM / PM / SEAMLESS")
	}

	dur := strings.ToUpper(strings.TrimSpace(in.Duration))
	if dur == "" {
		dur = "DAY"
	}
	if dur != "DAY" && dur != "GOOD_TILL_CANCEL" {
		return OrderSpec{}, fmt.Errorf("有效期仅支持 DAY / GOOD_TILL_CANCEL")
	}

	// Cross-field constraints required by US broker APIs
	if sess != "NORMAL" && ot != "LIMIT" {
		return OrderSpec{}, fmt.Errorf("盘前/盘后/全时段交易仅支持限价单（LIMIT）")
	}
	if (sess == "AM" || sess == "PM") && dur != "DAY" {
		return OrderSpec{}, fmt.Errorf("盘前（AM）/盘后（PM）委托有效期仅支持当日有效（DAY）")
	}
	if ot == "MARKET" && dur != "DAY" {
		return OrderSpec{}, fmt.Errorf("市价单仅支持当日有效（DAY）")
	}

	var qty float64
	var cashPtr *float64
	brokerDesc := strings.TrimSpace(rules.BrokerLabel)
	if brokerDesc == "" {
		brokerDesc = "嘉信 Trader API"
	}
	if mode == "DOLLARS" {
		if !rules.AllowDollarOrders {
			return OrderSpec{}, fmt.Errorf("当前账户（%s）不支持直接按金额下单，请使用按股数整股下单", brokerDesc)
		}
		if ot != "MARKET" && ot != "LIMIT" {
			return OrderSpec{}, fmt.Errorf("按金额（USD）下单仅支持市价单（MARKET）或限价单（LIMIT）")
		}
		if in.CashAmount == nil || math.IsNaN(*in.CashAmount) || math.IsInf(*in.CashAmount, 0) || *in.CashAmount < 1.0 {
			return OrderSpec{}, fmt.Errorf("按金额下单金额须不少于 $1.00")
		}
		if *in.CashAmount > 10_000_000 {
			return OrderSpec{}, fmt.Errorf("单笔金额上限为 $10,000,000")
		}
		c := math.Round(*in.CashAmount*100) / 100
		cashPtr = &c
	} else {
		if math.IsNaN(in.Quantity) || math.IsInf(in.Quantity, 0) || in.Quantity <= 0 {
			return OrderSpec{}, fmt.Errorf("委托数量必须大于 0")
		}
		if !rules.AllowFractional {
			rounded := math.Round(in.Quantity)
			if math.Abs(in.Quantity-rounded) > 1e-6 {
				return OrderSpec{}, fmt.Errorf("当前账户（%s）仅支持正整数股委托", brokerDesc)
			}
			if rounded < 1 || rounded > 1_000_000 {
				return OrderSpec{}, fmt.Errorf("单笔委托数量须在 1 至 1,000,000 股之间")
			}
			qty = rounded
		} else {
			rounded := math.Round(in.Quantity*10000) / 10000
			if rounded < 0.0001 || rounded > 1_000_000 {
				return OrderSpec{}, fmt.Errorf("碎股数量须在 0.0001 至 1,000,000 股之间（最多 4 位小数）")
			}
			qty = rounded
		}
	}

	var pricePtr, stopPtr *float64
	if ot == "LIMIT" || ot == "STOP_LIMIT" {
		if in.Price == nil || math.IsNaN(*in.Price) || math.IsInf(*in.Price, 0) || *in.Price <= 0 {
			return OrderSpec{}, fmt.Errorf("限价单 / 止损限价单必须填写大于 0 的委托价格")
		}
		p := roundTick(*in.Price)
		if p <= 0 {
			return OrderSpec{}, fmt.Errorf("委托价格过小，最小报价精度为 $0.0001")
		}
		pricePtr = &p
	}
	if ot == "STOP" || ot == "STOP_LIMIT" {
		if in.StopPrice == nil || math.IsNaN(*in.StopPrice) || math.IsInf(*in.StopPrice, 0) || *in.StopPrice <= 0 {
			return OrderSpec{}, fmt.Errorf("止损单 / 止损限价单必须填写大于 0 的触发价格")
		}
		sp := roundTick(*in.StopPrice)
		if sp <= 0 {
			return OrderSpec{}, fmt.Errorf("止损触发价格过小，最小报价精度为 $0.0001")
		}
		stopPtr = &sp
	}

	return OrderSpec{
		AccountHash:    strings.TrimSpace(in.AccountHash),
		Symbol:         sym,
		Side:           side,
		OrderMode:      mode,
		Quantity:       qty,
		CashAmount:     cashPtr,
		OrderType:      ot,
		Session:        sess,
		Duration:       dur,
		Price:          pricePtr,
		StopPrice:      stopPtr,
		ReplaceOrderID: strings.TrimSpace(in.ReplaceOrderID),
	}, nil
}

// Fingerprint produces a deterministic SHA-256 hash of the order spec.
func (s OrderSpec) Fingerprint() string {
	b, _ := json.Marshal(s)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func roundTick(v float64) float64 {
	if v >= 1.0 {
		return math.Round(v*100) / 100
	}
	r := math.Round(v*10000) / 10000
	if v > 0 && r < 0.0001 {
		return 0.0001
	}
	return r
}
