package domain

import (
	"time"

	"github.com/shopspring/decimal"
)

// BrokerCapabilities declares exact execution & data capabilities per broker adapter.
type BrokerCapabilities struct {
	FractionalShares bool   `json:"fractional_shares"`
	DollarOrders     bool   `json:"dollar_orders"`
	ExtendedHours    bool   `json:"extended_hours"`
	Transactions     bool   `json:"transactions"`
	MarginMetrics    bool   `json:"margin_metrics"`
	LiveStream       bool   `json:"live_stream"`
	Note             string `json:"note,omitempty"`
}

func BrokerCapabilitiesFor(broker string) BrokerCapabilities {
	switch broker {
	case "ibkr":
		return BrokerCapabilities{
			FractionalShares: true,
			DollarOrders:     true,
			ExtendedHours:    true,
			Transactions:     true,
			MarginMetrics:    true,
			LiveStream:       false,
			Note:             "盈透 Client Portal API 支持美股碎股（小数股数）与按金额（USD）下单",
		}
	case "schwab":
		return BrokerCapabilities{
			FractionalShares: false,
			DollarOrders:     false,
			ExtendedHours:    true,
			Transactions:     true,
			MarginMetrics:    true,
			LiveStream:       true,
			Note:             "嘉信 Trader API 仅接受整股委托（可正常同步持仓中的碎股与 DRIP 流水）",
		}
	default:
		return BrokerCapabilities{
			Note: "仅只读快照",
		}
	}
}

func BrokerDisplayName(broker string) string {
	switch broker {
	case "ibkr":
		return "Interactive Brokers"
	case "schwab":
		return "Charles Schwab"
	default:
		return broker
	}
}

// Account represents a normalized brokerage sub-account.
type Account struct {
	ID                  string    `json:"id"`
	Broker              string    `json:"broker"`
	AccountNumberMasked string    `json:"account_number_masked"`
	DisplayName         string    `json:"display_name"`
	Currency            string    `json:"currency"`
	IsActive            bool      `json:"is_active"`
	UpdatedAt           time.Time `json:"updated_at"`
}

// AccountSummary exposes per-account cash, buying power, and capabilities to UI views.
type AccountSummary struct {
	AccountID        string             `json:"account_id"`
	Broker           string             `json:"broker"`
	BrokerLabel      string             `json:"broker_label"`
	AccountLabel     string             `json:"account_label"`
	DisplayName      string             `json:"display_name"`
	Cash             float64            `json:"cash"`
	BuyingPower      float64            `json:"buying_power"`
	LiquidationValue float64            `json:"liquidation_value"`
	Capabilities     BrokerCapabilities `json:"capabilities"`
}

// AccountPosition is the physical per-(account_id, symbol) position row.
type AccountPosition struct {
	AccountID         string          `json:"account_id"`
	Broker            string          `json:"broker"`
	AccountLabel      string          `json:"account_label"`
	Symbol            string          `json:"symbol"`
	AssetType         string          `json:"asset_type"`
	Description       string          `json:"description"`
	Quantity          decimal.Decimal `json:"quantity"`
	AvgCost           decimal.Decimal `json:"avg_cost"`
	Currency          string          `json:"currency"`
	Source            string          `json:"source"`
	PositionChangedAt time.Time       `json:"position_changed_at"`
	LastVerifiedAt    time.Time       `json:"last_verified_at"`
}

// PositionLot preserves individual sub-account share and cost breakdown.
type PositionLot struct {
	AccountID    string   `json:"account_id"`
	Broker       string   `json:"broker"`
	Account      string   `json:"account"`
	Quantity     float64  `json:"quantity"`
	QuantityText string   `json:"quantity_text"`
	AvgCost      float64  `json:"avg_cost"`
	CostBasis    float64  `json:"cost_basis"`
	MarketValue  *float64 `json:"market_value"`
	SharePct     float64  `json:"share_pct"`
}

// Quote holds multi-session pricing and preserved valuation/momentum metrics.
type Quote struct {
	Symbol     string           `json:"symbol"`
	LastPrice  *decimal.Decimal `json:"last_price"`
	PrevClose  *decimal.Decimal `json:"prev_close"`
	PrePrice   *decimal.Decimal `json:"pre_price,omitempty"`
	PostPrice  *decimal.Decimal `json:"post_price,omitempty"`
	NightPrice *decimal.Decimal `json:"night_price,omitempty"`
	Session    string           `json:"session"`
	Source     string           `json:"source"`
	AsOf       string           `json:"as_of"`
	Error      string           `json:"error,omitempty"`
	Name       string           `json:"name,omitempty"`
	CNName     string           `json:"cn_name,omitempty"`
	Metrics    map[string]any   `json:"metrics,omitempty"`
}

// DividendRecord represents one historical or announced dividend payout.
type DividendRecord struct {
	ExDate   string  `json:"ex"`
	PayDate  string  `json:"pay"`
	PerShare float64 `json:"ps"`
	Currency string  `json:"cur"`
}

// ETFHolding represents one underlying holding of an ETF/fund.
type ETFHolding struct {
	Code       string  `json:"code"`
	Name       string  `json:"name"`
	Pct        float64 `json:"pct"`
	AssetClass string  `json:"asset_class,omitempty"` // equity | treasury | bond | cash | intl_equity
}

// SplitRecord represents a stock split corporate action.
type SplitRecord struct {
	ExDate string `json:"ex"`
	Rate   string `json:"rate"`
	Type   string `json:"type"`
}

// BuybackRecord represents a share repurchase corporate action.
type BuybackRecord struct {
	Date     string  `json:"date"`
	Amount   float64 `json:"amount"`
	Shares   int64   `json:"shares"`
	Currency string  `json:"cur"`
}

// FundamentalData stores static/low-frequency enrichment for a symbol.
type FundamentalData struct {
	Symbol            string                      `json:"symbol"`
	Sector            string                      `json:"sector,omitempty"`
	Industry          string                      `json:"industry,omitempty"`
	Plates            []string                    `json:"plates,omitempty"`
	DivPsTTM          float64                     `json:"div_ps_ttm"`
	DivCount          int                         `json:"div_count"`
	DivHistory        []DividendRecord            `json:"div_history,omitempty"`
	LastEx            string                      `json:"last_ex,omitempty"`
	NextEx            string                      `json:"next_ex,omitempty"`
	NextPs            float64                     `json:"next_ps"`
	EstimatedNextPs   float64                     `json:"estimated_next_ps"`
	Holdings          []ETFHolding                `json:"holdings,omitempty"`
	HoldingsSource    string                      `json:"holdings_source,omitempty"`
	HoldingsAsOf      string                      `json:"holdings_as_of,omitempty"`
	HoldingsUpdatedAt string                      `json:"holdings_updated_at,omitempty"`
	ETFDist           map[string][]SectorDistItem `json:"etf_dist,omitempty"`
	Splits            []SplitRecord               `json:"splits,omitempty"`
	Buybacks          []BuybackRecord             `json:"buybacks,omitempty"`
	Style             string                      `json:"style,omitempty"`
	StyleCode         int                         `json:"style_code,omitempty"`
	StyleSize         string                      `json:"style_size,omitempty"`
	StyleTone         string                      `json:"style_tone,omitempty"`
	UpdatedAt         string                      `json:"updated_at,omitempty"`
	ActionsUpdatedAt  string                      `json:"actions_updated_at,omitempty"`
}

type SectorDistItem struct {
	Name string  `json:"name"`
	Pct  float64 `json:"pct"`
}

// CashBalance represents cash held in a single account & currency.
type CashBalance struct {
	AccountID        string          `json:"account_id"`
	Broker           string          `json:"broker"`
	AccountLabel     string          `json:"account_label"`
	Currency         string          `json:"currency"`
	Amount           decimal.Decimal `json:"amount"`
	BuyingPower      decimal.Decimal `json:"buying_power"`
	LiquidationValue decimal.Decimal `json:"liquidation_value"`
	Source           string          `json:"source"`
	IsStale          bool            `json:"is_stale"`
	UpdatedAt        string          `json:"updated_at"`
}

// CashSummary aggregates cash across accounts for API views.
type CashSummary struct {
	Total     float64            `json:"total"`
	ByAccount map[string]float64 `json:"by_account"`
	Source    string             `json:"source"`
	AsOf      string             `json:"as_of"`
	Stale     bool               `json:"stale"`
}

// AggregatedPosition is the unified read-model sent to both desktop and mobile views.
type AggregatedPosition struct {
	Symbol         string             `json:"symbol"`
	AssetType      string             `json:"asset_type"`
	Description    string             `json:"description"`
	CNName         string             `json:"cn_name,omitempty"`
	Currency       string             `json:"currency"`
	Account        string             `json:"account"`
	Brokers        []string           `json:"brokers,omitempty"`
	Quantity       float64            `json:"quantity"`
	QuantityText   string             `json:"quantity_text"`
	AvgCost        float64            `json:"avg_cost"`
	CostBasis      float64            `json:"cost_basis"`
	LastPrice      *float64           `json:"last_price"`
	PrevClose      *float64           `json:"prev_close"`
	MarketValue    *float64           `json:"market_value"`
	UnrealizedPL   *float64           `json:"unrealized_pl"`
	UnrealizedPct  *float64           `json:"unrealized_pct"`
	DayChange      *float64           `json:"day_change"`
	DayChangePct   *float64           `json:"day_change_pct"`
	Weight         *float64           `json:"weight"`
	AnnualDividend float64            `json:"annual_dividend"`
	DividendYield  *float64           `json:"dividend_yield"`
	Momentum       map[string]float64 `json:"momentum,omitempty"`
	HifoNextCost   *float64           `json:"hifo_next_cost,omitempty"`
	QuoteSource    string             `json:"quote_source"`
	QuoteAsOf      string             `json:"quote_as_of"`
	QuoteError     string             `json:"quote_error,omitempty"`
	PositionAsOf   string             `json:"position_as_of"`
	LastVerifiedAt string             `json:"last_verified_at"`
	Lots           []PositionLot      `json:"lots"`
	Fund           map[string]any     `json:"fund"`
}

// PortfolioSummary is the authoritative read-model for the entire portfolio.
type PortfolioSummary struct {
	Count             int                  `json:"count"`
	PricedCount       int                  `json:"priced_count"`
	CoverageRatio     float64              `json:"coverage_ratio"`
	MarketValue       float64              `json:"market_value"`
	CostBasis         float64              `json:"cost_basis"`
	PricedCostBasis   float64              `json:"priced_cost_basis"`
	UnrealizedPL      *float64             `json:"unrealized_pl"`
	UnrealizedPct     *float64             `json:"unrealized_pct"`
	DayChange         float64              `json:"day_change"`
	DayChangePct      *float64             `json:"day_change_pct"`
	Cash              float64              `json:"cash"`
	CashDetail        CashSummary          `json:"cash_detail"`
	TotalAssets       float64              `json:"total_assets"`
	AnnualDividend    float64              `json:"annual_dividend"`
	PortfolioYield    float64              `json:"portfolio_yield"`
	MonthlyDividend   float64              `json:"monthly_dividend"`
	Top5Concentration float64              `json:"top5_concentration"`
	PortfolioBeta     *float64             `json:"portfolio_beta,omitempty"`
	Accounts          []string             `json:"accounts"`
	AccountDetails    []AccountSummary     `json:"account_details,omitempty"`
	Positions         []AggregatedPosition `json:"positions"`
}

// EquitySnapshot represents one point on the intraday or daily equity curve.
type EquitySnapshot struct {
	Granularity   string  `json:"granularity"`
	BucketKey     string  `json:"bucket_key"`
	Day           string  `json:"day"`
	Timestamp     int64   `json:"ts"`
	MarketValue   float64 `json:"market_value"`
	CostBasis     float64 `json:"cost_basis"`
	UnrealizedPL  float64 `json:"unrealized_pl"`
	DayChange     float64 `json:"day_change"`
	Cash          float64 `json:"cash"`
	Total         float64 `json:"total"`
	PricedCount   int     `json:"priced_count"`
	TotalCount    int     `json:"total_count"`
	CoverageRatio float64 `json:"coverage_ratio"`
	NetCashFlow   float64 `json:"net_cash_flow"`
}

// BenchmarkSeriesPt pairs portfolio normalized return (%) with a benchmark (e.g. SPY/QQQ).
type BenchmarkSeriesPt struct {
	Day          string  `json:"day"`
	PortfolioPct float64 `json:"portfolio_pct"`
	BenchmarkPct float64 `json:"benchmark_pct"`
}

// EquityMetrics contains performance & risk analytics computed consistently for ALL ranges.
type EquityMetrics struct {
	Range                string              `json:"range"`
	StartTotal           float64             `json:"start_total"`
	EndTotal             float64             `json:"end_total"`
	TotalReturnAmt       float64             `json:"total_return_amt"`
	TotalReturnPct       float64             `json:"total_return_pct"`
	TWRPct               float64             `json:"twr_pct"`
	MWRPct               *float64            `json:"mwr_pct,omitempty"`
	MaxDrawdownPct       float64             `json:"max_drawdown_pct"`
	CurrentDrawdownPct   float64             `json:"current_drawdown_pct"`
	PeakDay              string              `json:"peak_day"`
	TroughDay            string              `json:"trough_day"`
	RecoveredDay         string              `json:"recovered_day"`
	AnnualizedVolatility *float64            `json:"annualized_volatility"`
	SharpeRatio          *float64            `json:"sharpe_ratio,omitempty"`
	SortinoRatio         *float64            `json:"sortino_ratio,omitempty"`
	RiskFreeRatePct      float64             `json:"risk_free_rate_pct,omitempty"`
	WinRatePct           *float64            `json:"win_rate_pct"`
	WinningDays          int                 `json:"winning_days"`
	LosingDays           int                 `json:"losing_days"`
	BestDay              *DayExtreme         `json:"best_day"`
	WorstDay             *DayExtreme         `json:"worst_day"`
	Underwater           []UnderwaterPt      `json:"underwater"`
	Monthly              []MonthlyReturn     `json:"monthly"`
	BenchmarkSymbol      string              `json:"benchmark_symbol,omitempty"`
	BenchmarkReturnPct   *float64            `json:"benchmark_return_pct,omitempty"`
	AlphaPct             *float64            `json:"alpha_pct,omitempty"`
	BenchmarkSeries      []BenchmarkSeriesPt `json:"benchmark_series,omitempty"`
}

type DayExtreme struct {
	Day string  `json:"day"`
	Pct float64 `json:"pct"`
	Amt float64 `json:"amt"`
}

type UnderwaterPt struct {
	Day string  `json:"day"`
	Pct float64 `json:"pct"`
}

type MonthlyReturn struct {
	Month string  `json:"month"`
	Pct   float64 `json:"pct"`
}

// WatchlistItem tracks per-(provider, group, symbol) ownership state.
type WatchlistItem struct {
	Provider      string `json:"provider"`
	GroupName     string `json:"group_name"`
	Symbol        string `json:"symbol"`
	AddedBySystem bool   `json:"added_by_system"`
	Present       bool   `json:"present"`
	LastAction    string `json:"last_action"`
	LastActionAt  string `json:"last_action_at"`
	LastError     string `json:"last_error,omitempty"`
}

// SystemEvent represents a structured audit/sync/trading log entry.
type SystemEvent struct {
	ID        int64          `json:"id"`
	Timestamp string         `json:"ts"`
	Level     string         `json:"level"`
	Category  string         `json:"category"`
	Message   string         `json:"message"`
	Payload   map[string]any `json:"payload,omitempty"`
}

// KlineBar represents one OHLCV bar.
type KlineBar struct {
	Time   int64   `json:"t"`
	Open   float64 `json:"o"`
	High   float64 `json:"h"`
	Low    float64 `json:"l"`
	Close  float64 `json:"c"`
	Volume float64 `json:"v"`
}

// BenchmarkBar represents a cached market index / ETF daily or intraday bar.
type BenchmarkBar struct {
	Symbol      string  `json:"symbol"`
	Granularity string  `json:"granularity"`
	BarDate     string  `json:"bar_date"`
	Timestamp   int64   `json:"ts"`
	Open        float64 `json:"o"`
	High        float64 `json:"h"`
	Low         float64 `json:"l"`
	Close       float64 `json:"c"`
	Volume      float64 `json:"v"`
	UpdatedAt   string  `json:"updated_at,omitempty"`
}

// TradeOrder is the normalized order record shared across live, dry_run, and mock modes.
type TradeOrder struct {
	OrderID           string   `json:"order_id"`
	BrokerOrderID     string   `json:"broker_order_id,omitempty"`
	Broker            string   `json:"broker"`
	AccountID         string   `json:"account_id"`
	Account           string   `json:"account"`
	Symbol            string   `json:"symbol"`
	AssetType         string   `json:"asset_type"`
	Side              string   `json:"side"`       // BUY | SELL
	OrderType         string   `json:"order_type"` // MARKET | LIMIT | STOP | STOP_LIMIT
	OrderMode         string   `json:"order_mode"` // SHARES | DOLLARS
	Session           string   `json:"session"`    // NORMAL | AM | PM | SEAMLESS
	Duration          string   `json:"duration"`   // DAY | GOOD_TILL_CANCEL
	Quantity          float64  `json:"quantity"`
	CashAmount        *float64 `json:"cash_amount,omitempty"`
	FilledQuantity    float64  `json:"filled_quantity"`
	RemainingQuantity float64  `json:"remaining_quantity"`
	Price             *float64 `json:"price"`
	StopPrice         *float64 `json:"stop_price"`
	AvgFillPrice      *float64 `json:"avg_fill_price"`
	Status            string   `json:"status"`
	StatusLabel       string   `json:"status_label"`
	StatusDescription string   `json:"status_description,omitempty"`
	Mode              string   `json:"mode"`
	Simulated         bool     `json:"simulated"`
	Editable          bool     `json:"editable"`
	Cancelable        bool     `json:"cancelable"`
	EnteredTime       string   `json:"entered_time"`
	FilledTime        string   `json:"filled_time,omitempty"`
	CloseTime         string   `json:"close_time,omitempty"`
}

// TradeAccount describes an eligible trading account with buying power, per-account holdings & broker rules.
type TradeAccount struct {
	AccountID        string             `json:"account_id"`
	AccountHash      string             `json:"account_hash"`
	Broker           string             `json:"broker"`
	BrokerLabel      string             `json:"broker_label"`
	Account          string             `json:"account"`
	Type             string             `json:"type"`
	BuyingPower      float64            `json:"buying_power"`
	CashAvailable    float64            `json:"cash_available"`
	LiquidationValue float64            `json:"liquidation_value"`
	Positions        map[string]float64 `json:"positions"`
	Capabilities     BrokerCapabilities `json:"capabilities"`
}

// MarginSnapshot stores real-time margin, equity, buying power, and call alerts for an account.
type MarginSnapshot struct {
	AccountID       string  `json:"account_id"`
	AccountLabel    string  `json:"account_label,omitempty"`
	Broker          string  `json:"broker"`
	AccountType     string  `json:"account_type"`
	IsDayTrader     bool    `json:"is_day_trader"`
	Equity          float64 `json:"equity"`
	CashBalance     float64 `json:"cash_balance"`
	BuyingPower     float64 `json:"buying_power"`
	StockBP         float64 `json:"stock_buying_power"`
	DayTradingBP    float64 `json:"day_trading_bp"`
	MarginBalance   float64 `json:"margin_balance"`
	MaintenanceReq  float64 `json:"maintenance_req"`
	MaintenanceCall float64 `json:"maintenance_call"`
	RegTCall        float64 `json:"reg_t_call"`
	IsInCall        bool    `json:"is_in_call"`
	SMA             float64 `json:"sma"`
	AccruedInterest float64 `json:"accrued_interest"`
	MarginUsagePct  float64 `json:"margin_usage_pct"`
	CushionPct      float64 `json:"cushion_pct"`
	UpdatedAt       string  `json:"updated_at"`
}

// BrokerTransaction represents a normalized broker execution, dividend, cash flow, or fee/interest record.
type BrokerTransaction struct {
	TxID           string  `json:"tx_id"`
	Broker         string  `json:"broker"`
	AccountID      string  `json:"account_id"`
	AccountLabel   string  `json:"account_label"`
	TxType         string  `json:"tx_type"` // TRADE | DIVIDEND | DEPOSIT | WITHDRAWAL | INTEREST | JOURNAL | SPLIT
	SubType        string  `json:"sub_type"`
	Symbol         string  `json:"symbol"`
	AssetType      string  `json:"asset_type"`
	Side           string  `json:"side"` // BUY | SELL | REINVEST | ""
	Quantity       float64 `json:"quantity"`
	Price          float64 `json:"price"`
	NetAmount      float64 `json:"net_amount"`
	Fees           float64 `json:"fees"`
	Currency       string  `json:"currency"`
	OrderID        string  `json:"order_id,omitempty"`
	TradeDate      string  `json:"trade_date"`
	SettlementDate string  `json:"settlement_date,omitempty"`
	TxTime         string  `json:"tx_time"`
	Description    string  `json:"description"`
	RawJSON        string  `json:"-"`
	SyncedAt       string  `json:"synced_at,omitempty"`
}

// OpenTaxLot represents an unsold lot in an account's cost-basis pool.
type OpenTaxLot struct {
	LotID        string  `json:"lot_id"`
	Broker       string  `json:"broker"`
	AccountID    string  `json:"account_id"`
	AccountLabel string  `json:"account_label"`
	Symbol       string  `json:"symbol"`
	OpenDate     string  `json:"open_date"`
	OpenTime     string  `json:"open_time"`
	Quantity     float64 `json:"quantity"`
	QuantityText string  `json:"quantity_text"`
	UnitCost     float64 `json:"unit_cost"`
	TotalCost    float64 `json:"total_cost"`
	HoldingDays  int     `json:"holding_days"`
	Term         string  `json:"term"` // SHORT | LONG
}

// MatchedLotDetail records which open tax lot was consumed by a SELL transaction.
type MatchedLotDetail struct {
	LotID       string  `json:"lot_id"`
	OpenDate    string  `json:"open_date"`
	Quantity    float64 `json:"quantity"`
	UnitCost    float64 `json:"unit_cost"`
	RealizedPL  float64 `json:"realized_pl"`
	HoldingDays int     `json:"holding_days"`
	Term        string  `json:"term"`
}

// RealizedTrade represents one closed trade matched via HIFO / FIFO / AVG.
type RealizedTrade struct {
	TxID         string             `json:"tx_id"`
	Broker       string             `json:"broker"`
	AccountID    string             `json:"account_id"`
	AccountLabel string             `json:"account_label"`
	Symbol       string             `json:"symbol"`
	TradeDate    string             `json:"trade_date"`
	TxTime       string             `json:"tx_time"`
	Quantity     float64            `json:"quantity"`
	QuantityText string             `json:"quantity_text"`
	SellPrice    float64            `json:"sell_price"`
	AvgCostBasis float64            `json:"avg_cost_basis"`
	Proceeds     float64            `json:"proceeds"`
	CostBasis    float64            `json:"cost_basis"`
	Fees         float64            `json:"fees"`
	RealizedPL   float64            `json:"realized_pl"`
	RealizedPct  float64            `json:"realized_pct"`
	Term         string             `json:"term"` // SHORT | LONG | MIXED
	MatchedLots  []MatchedLotDetail `json:"matched_lots"`
}

type MonthlyRealized struct {
	Month      string  `json:"month"`
	RealizedPL float64 `json:"realized_pl"`
	Trades     int     `json:"trades"`
	Wins       int     `json:"wins"`
}

type SymbolRealizedStat struct {
	Symbol     string  `json:"symbol"`
	Trades     int     `json:"trades"`
	Wins       int     `json:"wins"`
	RealizedPL float64 `json:"realized_pl"`
	Volume     float64 `json:"volume"`
}

type LedgerSummary struct {
	Method          string               `json:"method"`
	TotalRealizedPL float64              `json:"total_realized_pl"`
	ShortTermPL     float64              `json:"short_term_pl"`
	LongTermPL      float64              `json:"long_term_pl"`
	TotalTrades     int                  `json:"total_trades"`
	WinCount        int                  `json:"win_count"`
	LossCount       int                  `json:"loss_count"`
	WinRatePct      *float64             `json:"win_rate_pct"`
	ProfitFactor    *float64             `json:"profit_factor"`
	AvgWin          float64              `json:"avg_win"`
	AvgLoss         float64              `json:"avg_loss"`
	TotalFees       float64              `json:"total_fees"`
	NetDeposits     float64              `json:"net_deposits"`
	DividendsCash   float64              `json:"dividends_cash"`
	MarginInterest  float64              `json:"margin_interest"`
	Monthly         []MonthlyRealized    `json:"monthly"`
	BySymbol        []SymbolRealizedStat `json:"by_symbol"`
}

type TaxLotsReport struct {
	Method         string          `json:"method"`
	OpenLots       []OpenTaxLot    `json:"open_lots"`
	RealizedTrades []RealizedTrade `json:"realized_trades"`
	Summary        LedgerSummary   `json:"summary"`
}

// HifoSellPreview provides pre-trade HIFO tax-lot matching impact inside OrderTicketDrawer.
type HifoSellPreview struct {
	Method         string             `json:"method"`
	RequestedQty   float64            `json:"requested_qty"`
	MatchedQty     float64            `json:"matched_qty"`
	AvgMatchedCost float64            `json:"avg_matched_cost"`
	EstRealizedPL  float64            `json:"est_realized_pl"`
	EstRealizedPct float64            `json:"est_realized_pct"`
	Lots           []MatchedLotDetail `json:"lots"`
}

type ReceivedDividendItem struct {
	TxID         string  `json:"tx_id"`
	Broker       string  `json:"broker"`
	AccountID    string  `json:"account_id"`
	AccountLabel string  `json:"account_label"`
	Symbol       string  `json:"symbol"`
	Date         string  `json:"date"`
	NetAmount    float64 `json:"net_amount"`
	Description  string  `json:"description"`
}

type UpcomingDividendItem struct {
	Symbol        string  `json:"symbol"`
	ExDate        string  `json:"ex_date"`
	PayDate       string  `json:"pay_date,omitempty"`
	PerShare      float64 `json:"per_share"`
	Estimated     bool    `json:"estimated"`
	SharesHeld    float64 `json:"shares_held"`
	ProjectedCash float64 `json:"projected_cash"`
}

type MonthlyDividendStat struct {
	Month     string  `json:"month"`
	Received  float64 `json:"received"`
	Projected float64 `json:"projected"`
}

type DividendLedgerReport struct {
	ReceivedTotal        float64                `json:"received_total"`
	ProjectedAnnual      float64                `json:"projected_annual"`
	Projected45D         float64                `json:"projected_45d"`
	PortfolioYield       float64                `json:"portfolio_yield"`
	TaxProfile           string                 `json:"tax_profile,omitempty"`
	EstUSWithholding     float64                `json:"est_us_withholding,omitempty"`
	EstCNTopUpTax        float64                `json:"est_cn_top_up_tax,omitempty"`
	EstNetAnnualAfterTax float64                `json:"est_net_annual_after_tax,omitempty"`
	EstNetYieldPct       float64                `json:"est_net_yield_pct,omitempty"`
	TaxWarnings          []string               `json:"tax_warnings,omitempty"`
	Received             []ReceivedDividendItem `json:"received"`
	Upcoming45D          []UpcomingDividendItem `json:"upcoming_45d"`
	Monthly              []MonthlyDividendStat  `json:"monthly"`
}
