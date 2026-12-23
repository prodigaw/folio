export interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export type CostBasisMethod = 'hifo' | 'fifo' | 'avg';

export interface SessionInfo {
  authenticated: boolean;
  mode: 'local' | 'owner' | 'demo' | 'expired' | 'anonymous';
  user: string;
  auth_enabled: boolean;
  mfa_enabled?: boolean;
  is_demo: boolean;
  has_auth_hint: boolean;
  public_demo: boolean;
  mock: boolean;
  display_tz: string;
  refresh_seconds: number;
  ledger_method?: CostBasisMethod;
  version: string;
}

export interface LoginResponse {
  user?: string;
  auth_on?: boolean;
  expires_at?: string;
  ttl_days?: number;
  mfa_required?: boolean;
  mfa_challenge?: string;
  mfa_methods?: string[];
  expires_in?: number;
  mfa_used_recovery?: boolean;
  recovery_codes_remaining?: number;
}

export interface MFAStatus {
  auth_enabled: boolean;
  enabled: boolean;
  method: string;
  recovery_codes_remaining: number;
  updated_at?: string;
}

export interface MFASetupResponse {
  secret: string;
  otpauth_uri: string;
  issuer: string;
  account: string;
}

export interface MFAEnableResponse {
  enabled: boolean;
  recovery_codes: string[];
  recovery_codes_remaining: number;
}

export interface BrokerCapabilities {
  fractional_shares: boolean;
  dollar_orders: boolean;
  extended_hours: boolean;
  transactions: boolean;
  margin_metrics: boolean;
  live_stream: boolean;
  note?: string;
}

export interface AccountSummary {
  account_id: string;
  broker: string;
  broker_label: string;
  account_label: string;
  display_name: string;
  cash: number;
  buying_power: number;
  liquidation_value: number;
  capabilities: BrokerCapabilities;
}

export interface MarginSnapshot {
  account_id: string;
  account_label?: string;
  broker: string;
  account_type: string;
  is_day_trader: boolean;
  equity: number;
  cash_balance: number;
  buying_power: number;
  stock_buying_power: number;
  day_trading_bp: number;
  margin_balance: number;
  maintenance_req: number;
  maintenance_call: number;
  reg_t_call: number;
  is_in_call: boolean;
  sma: number;
  accrued_interest: number;
  margin_usage_pct: number;
  cushion_pct: number;
  updated_at: string;
}

export interface PulseItem {
  symbol: string;
  label: string;
  price: number;
  prev_close: number;
  change: number;
  change_pct: number;
  source: string;
}

export interface PositionLot {
  account_id: string;
  broker?: string;
  account: string;
  quantity: number;
  quantity_text: string;
  avg_cost: number;
  cost_basis: number;
  market_value: number | null;
  share_pct: number;
}

export interface DividendRecord {
  ex: string;
  pay: string;
  ps: number;
  cur: string;
}

export interface ETFHolding {
  code: string;
  name: string;
  pct: number;
  asset_class?: 'equity' | 'treasury' | 'bond' | 'cash' | 'intl_equity' | string;
}

export interface PositionFund {
  sector?: string;
  industry?: string;
  plates?: string[];
  div_ps_ttm?: number;
  div_count?: number;
  div_history?: DividendRecord[];
  last_ex?: string;
  next_ex?: string;
  next_ps?: number;
  estimated_next_ps?: number;
  holdings?: ETFHolding[];
  holdings_source?: 'sec_nport' | 'moomoo' | string;
  holdings_as_of?: string;
  holdings_coverage_pct?: number;
  holdings_count?: number;
  etf_dist?: Record<string, Array<{ name: string; pct: number }>>;
  splits?: Array<{ ex: string; rate: string; type: string }>;
  buybacks?: Array<{ date: string; amount: number; shares: number; cur: string }>;
  style?: string;
  style_size?: string;
  style_tone?: string;
  pe?: number;
  pb?: number;
  eps?: number;
  div?: number;
  divy?: number;
  mcap?: number;
  mv?: number;
  beta?: number;
  gross_margin?: number;
  roe?: number;
  current_ratio?: number;
  w52h?: number;
  w52l?: number;
  open?: number;
  high?: number;
  low?: number;
  vol?: number;
  amp?: number;
  pre_chg?: number;
  post_chg?: number;
  night_chg?: number;
  chg_5d?: number;
  chg_20d?: number;
  chg_60d?: number;
  chg_ytd?: number;
  chg_1y?: number;
  is_shortable?: boolean;
  is_htb?: boolean;
  htb_rate?: number;
  [key: string]: unknown;
}

export interface AggregatedPosition {
  symbol: string;
  asset_type: string;
  description: string;
  cn_name?: string;
  currency: string;
  account: string;
  brokers?: string[];
  quantity: number;
  quantity_text: string;
  avg_cost: number;
  cost_basis: number;
  last_price: number | null;
  prev_close: number | null;
  market_value: number | null;
  unrealized_pl: number | null;
  unrealized_pct: number | null;
  day_change: number | null;
  day_change_pct: number | null;
  weight: number | null;
  annual_dividend: number;
  dividend_yield: number | null;
  momentum?: Record<string, number>;
  hifo_next_cost?: number | null;
  quote_source: string;
  quote_as_of: string;
  quote_error?: string;
  position_as_of: string;
  last_verified_at: string;
  lots: PositionLot[];
  fund: PositionFund;
}

export interface CashSummary {
  total: number;
  by_account: Record<string, number>;
  source: string;
  as_of: string;
  stale: boolean;
}

export interface PortfolioSummary {
  count: number;
  priced_count: number;
  coverage_ratio: number;
  market_value: number;
  cost_basis: number;
  priced_cost_basis: number;
  unrealized_pl: number | null;
  unrealized_pct: number | null;
  day_change: number;
  day_change_pct: number | null;
  cash: number;
  cash_detail: CashSummary;
  total_assets: number;
  annual_dividend: number;
  portfolio_yield: number;
  monthly_dividend: number;
  top5_concentration: number;
  portfolio_beta?: number | null;
  accounts: string[];
  account_details?: AccountSummary[];
  positions: AggregatedPosition[];
}

export interface TradingStatus {
  mode: 'mock' | 'disabled' | 'unavailable' | 'dry_run' | 'live';
  enabled: boolean;
  can_trade: boolean;
  live: boolean;
  dry_run: boolean;
  mock: boolean;
  require_preview: boolean;
  max_order_notional: number;
  reason: string;
}

export interface SystemEvent {
  id: number;
  ts: string;
  level: 'info' | 'warn' | 'error';
  category: string;
  message: string;
  payload?: Record<string, unknown>;
}

export interface StateResponse {
  is_demo: boolean;
  portfolio: PortfolioSummary;
  margin_snapshots?: MarginSnapshot[];
  pulse?: PulseItem[];
  status: {
    mode: string;
    mock: boolean;
    health: 'healthy' | 'degraded' | 'error' | 'idle';
    health_reason: string;
    market_session: string;
    market_label: string;
    display_tz: string;
    schwab: { enabled: boolean; mode: string; token?: Record<string, unknown> };
    brokers?: Record<string, Record<string, unknown>>;
    sse_clients?: number;
    moomoo: {
      enabled: boolean;
      channel?: string;
      group: string;
      manage_mode: string;
      prune_scope: string;
      dry_run?: boolean;
      present: number;
      last_sync?: Record<string, unknown>;
    };
    quotes: {
      provider: string;
      last_source: string;
      last_at: string;
      priced: number;
      total: number;
      errors?: string[];
    };
    insights?: Record<string, unknown>;
    trading: TradingStatus;
    last_pos_sync?: Record<string, unknown>;
    last_error?: string;
    updated_at: string;
  };
  scheduler?: {
    running: boolean;
    workers: Record<string, { name: string; running: boolean; last_run_at: string; last_error?: string; run_count: number }>;
    streamer?: Record<string, unknown>;
  };
  events: SystemEvent[];
  server: {
    version: string;
    display_tz: string;
    refresh_seconds: number;
    time: string;
  };
}

export type CurveRange = '1d' | '1w' | '1m' | '3m' | '6m' | 'ytd' | '1y' | 'all';

export interface EquitySnapshot {
  granularity: 'intraday' | 'daily';
  bucket_key: string;
  day: string;
  ts: number;
  market_value: number;
  cost_basis: number;
  unrealized_pl: number;
  day_change: number;
  cash: number;
  total: number;
  priced_count: number;
  total_count: number;
  coverage_ratio: number;
  net_cash_flow: number;
}

export interface EquityMetrics {
  range: string;
  start_total: number;
  end_total: number;
  total_return_amt: number;
  total_return_pct: number;
  twr_pct: number;
  mwr_pct?: number | null;
  max_drawdown_pct: number;
  current_drawdown_pct: number;
  peak_day: string;
  trough_day: string;
  recovered_day: string;
  annualized_volatility: number | null;
  sharpe_ratio?: number | null;
  sortino_ratio?: number | null;
  risk_free_rate_pct?: number;
  win_rate_pct: number | null;
  winning_days: number;
  losing_days: number;
  best_day: { day: string; pct: number; amt: number } | null;
  worst_day: { day: string; pct: number; amt: number } | null;
  underwater: Array<{ day: string; pct: number }>;
  monthly: Array<{ month: string; pct: number }>;
  benchmark_symbol?: string;
  benchmark_return_pct?: number | null;
  alpha_pct?: number | null;
  benchmark_series?: Array<{ day: string; portfolio_pct: number; benchmark_pct: number }>;
}

export interface EquityCurveResponse {
  range: CurveRange;
  benchmark?: string;
  rows: EquitySnapshot[];
  metrics: EquityMetrics | null;
}

export interface KlineBar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface KlineResponse {
  symbol: string;
  ktype: number;
  source: string;
  bars: KlineBar[];
}

export interface XRayReport {
  account_filter: string;
  accounts: string[];
  total_value: number;
  direct_value: number;
  indirect_value: number;
  residual_value: number;
  penetrated_count: number;
  unpenetrated: string[];
  overlap_count: number;
  stocks: Array<{
    symbol: string;
    name: string;
    kind: 'direct' | 'via' | 'mixed' | 'asset' | 'residual';
    sector: string;
    direct: number;
    indirect: number;
    total: number;
    weight_pct: number;
    via: Array<{ fund: string; amount: number; pct: number }>;
    by_account: Record<string, number>;
  }>;
  sectors: Array<{ sector: string; amount: number; weight_pct: number }>;
  funds: Array<{
    symbol: string;
    description: string;
    market_value: number;
    weight_pct: number;
    penetrated: boolean;
    coverage_pct: number;
    holdings_count: number;
    holdings_source?: 'sec_nport' | 'moomoo' | string;
    holdings_as_of?: string;
    top_holdings: ETFHolding[];
    style?: string;
    expense_ratio_pct?: number | null;
    annual_fee_usd?: number;
    lower_fee_alt?: string;
  }>;
  fee_summary?: {
    etf_market_value: number;
    known_fee_etf_value: number;
    weighted_etf_expense_pct: number;
    portfolio_weighted_fee_pct: number;
    est_annual_fee_usd: number;
    highest_fee_etf?: string;
    highest_fee_pct?: number;
    optimization_tips?: string[];
  };
  health_check?: {
    score: number;
    grade: 'A+' | 'A' | 'B' | 'C' | 'D' | string;
    summary: string;
    checks: Array<{
      key: string;
      title: string;
      status: 'good' | 'warn' | 'alert';
      score: number;
      max_score: number;
      value_text: string;
      advice: string;
    }>;
  };
}

export interface CSVPreviewResponse {
  header_row_index: number;
  headers: string[];
  sample_rows: string[][];
  total_rows: number;
  suggested_mapping: Record<string, number>;
  detected_preset: 'schwab' | 'generic';
}

export interface CalendarResponse {
  window_days: number;
  updated_at: string;
  stale?: boolean;
  count: number;
  days: Array<{
    date: string;
    items: Array<{ date: string; symbol: string; kind: 'earnings' | 'exdiv' | 'split' | 'buyback'; title: string; detail: string }>;
  }>;
  macro: Array<{
    title: string;
    raw_title: string;
    date: string;
    when: string;
    ts: number;
    star: number;
    country: string;
    previous: string;
    forecast: string;
    actual: string;
  }>;
  errors: string[];
}

export interface MoversResponse {
  session: 'pre' | 'regular' | 'post' | 'overnight';
  label: string;
  board: Array<{ symbol: string; side: 'gain' | 'loss'; rank: number; pct: number; price: number }>;
  top: Array<{ symbol: string; pct: number; side: 'gain' | 'loss' }>;
  by_session: Record<'pre' | 'regular' | 'post' | 'overnight', Array<{ symbol: string; name: string; pct: number; price: number }>>;
  spx_movers?: {
    gainers: Array<{ symbol: string; description: string; pct: number; last: number; volume: number }>;
    losers: Array<{ symbol: string; description: string; pct: number; last: number; volume: number }>;
    note?: string;
  };
  checked: number;
  note?: string;
  updated_at: string;
  errors: string[];
}

export interface SymbolDetailResponse {
  symbol: string;
  code: string;
  is_etf?: boolean;
  quote: {
    last: number | null;
    prev_close: number | null;
    pre: number | null;
    post: number | null;
    night: number | null;
    session: string;
    source: string;
    as_of: string;
    error: string;
    name?: string;
    cn_name?: string;
  };
  fund: PositionFund;
  valuation: {
    type: string;
    current: number;
    percentile: number;
    avg: number;
    median: number;
    ranking: number;
    total: number;
    plate_name: string;
    plate_avg: number;
    plate_ranking: number;
  } | null;
  analyst: {
    avg: number;
    high: number;
    low: number;
    rating: number;
    total: number;
    strong_buy: number;
    buy: number;
    hold: number;
    sell: number;
    date: string;
  } | null;
  short: { pct: number; days: number; shares: number; date: string } | null;
  profile: Record<string, string> | null;
  flow: { in: number; out: number; net: number; main_net: number } | null;
  errors: string[];
  fetched_at: string;
}

export interface TradeAccount {
  account_id: string;
  account_hash: string;
  broker: string;
  broker_label: string;
  account: string;
  type: string;
  buying_power: number;
  cash_available: number;
  liquidation_value: number;
  positions: Record<string, number>;
  capabilities: BrokerCapabilities;
}

export interface TradeOrder {
  order_id: string;
  broker_order_id?: string;
  broker: string;
  account_id: string;
  account: string;
  symbol: string;
  asset_type: string;
  side: 'BUY' | 'SELL';
  order_type: 'MARKET' | 'LIMIT' | 'STOP' | 'STOP_LIMIT';
  order_mode: 'SHARES' | 'DOLLARS';
  session: 'NORMAL' | 'AM' | 'PM' | 'SEAMLESS';
  duration: 'DAY' | 'GOOD_TILL_CANCEL';
  quantity: number;
  cash_amount?: number | null;
  filled_quantity: number;
  remaining_quantity: number;
  price: number | null;
  stop_price: number | null;
  avg_fill_price: number | null;
  status: string;
  status_label: string;
  status_description?: string;
  mode: string;
  simulated: boolean;
  editable: boolean;
  cancelable: boolean;
  entered_time: string;
  filled_time?: string;
  close_time?: string;
}

export interface OrderInput {
  account_hash: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  order_mode?: 'SHARES' | 'DOLLARS';
  quantity: number;
  cash_amount?: number | null;
  order_type: 'MARKET' | 'LIMIT' | 'STOP' | 'STOP_LIMIT';
  session: 'NORMAL' | 'AM' | 'PM' | 'SEAMLESS';
  duration: 'DAY' | 'GOOD_TILL_CANCEL';
  price?: number | null;
  stop_price?: number | null;
  replace_order_id?: string;
}

export interface MatchedLotDetail {
  lot_id: string;
  open_date: string;
  quantity: number;
  unit_cost: number;
  realized_pl: number;
  holding_days: number;
  term: 'SHORT' | 'LONG';
}

export interface HifoSellPreview {
  method: string;
  requested_qty: number;
  matched_qty: number;
  avg_matched_cost: number;
  est_realized_pl: number;
  est_realized_pct: number;
  lots: MatchedLotDetail[];
}

export interface TradePreviewResponse {
  preview_token: string;
  expires_at: string;
  expires_in_seconds: number;
  account_hash: string;
  account: string;
  broker: string;
  broker_label: string;
  capabilities: BrokerCapabilities;
  spec: OrderInput;
  reference_price: number;
  estimated_shares: number;
  estimated_notional: number;
  estimated_commission: number;
  estimated_fees: number;
  buying_power_before: number;
  buying_power_after: number;
  hifo_preview?: HifoSellPreview | null;
  warnings: string[];
  rejects: string[];
  mode: string;
}

export interface BrokerTransaction {
  tx_id: string;
  broker: string;
  account_id: string;
  account_label: string;
  tx_type: 'TRADE' | 'DIVIDEND' | 'DEPOSIT' | 'WITHDRAWAL' | 'INTEREST' | 'JOURNAL' | 'SPLIT' | string;
  sub_type: string;
  symbol: string;
  asset_type: string;
  side: 'BUY' | 'SELL' | 'REINVEST' | '';
  quantity: number;
  price: number;
  net_amount: number;
  fees: number;
  currency: string;
  order_id?: string;
  trade_date: string;
  settlement_date?: string;
  tx_time: string;
  description: string;
}

export interface OpenTaxLot {
  lot_id: string;
  broker: string;
  account_id: string;
  account_label: string;
  symbol: string;
  open_date: string;
  open_time: string;
  quantity: number;
  quantity_text: string;
  unit_cost: number;
  total_cost: number;
  holding_days: number;
  term: 'SHORT' | 'LONG';
}

export interface RealizedTrade {
  tx_id: string;
  broker: string;
  account_id: string;
  account_label: string;
  symbol: string;
  trade_date: string;
  tx_time: string;
  quantity: number;
  quantity_text: string;
  sell_price: number;
  avg_cost_basis: number;
  proceeds: number;
  cost_basis: number;
  fees: number;
  realized_pl: number;
  realized_pct: number;
  term: 'SHORT' | 'LONG' | 'MIXED';
  matched_lots: MatchedLotDetail[];
}

export interface LedgerSummary {
  method: string;
  total_realized_pl: number;
  short_term_pl: number;
  long_term_pl: number;
  total_trades: number;
  win_count: number;
  loss_count: number;
  win_rate_pct: number | null;
  profit_factor: number | null;
  avg_win: number;
  avg_loss: number;
  total_fees: number;
  net_deposits: number;
  dividends_cash: number;
  margin_interest: number;
  monthly: Array<{ month: string; realized_pl: number; trades: number; wins: number }>;
  by_symbol: Array<{ symbol: string; trades: number; wins: number; realized_pl: number; volume: number }>;
}

export interface TaxLotsReport {
  method: string;
  open_lots: OpenTaxLot[];
  realized_trades: RealizedTrade[];
  summary: LedgerSummary;
}

export interface DividendLedgerReport {
  received_total: number;
  projected_annual: number;
  projected_45d: number;
  portfolio_yield: number;
  tax_profile?: string;
  est_us_withholding?: number;
  est_cn_top_up_tax?: number;
  est_net_annual_after_tax?: number;
  est_net_yield_pct?: number;
  tax_warnings?: string[];
  received: Array<{
    tx_id: string;
    broker: string;
    account_id: string;
    account_label: string;
    symbol: string;
    date: string;
    net_amount: number;
    description: string;
  }>;
  upcoming_45d: Array<{
    symbol: string;
    ex_date: string;
    pay_date?: string;
    per_share: number;
    estimated: boolean;
    shares_held: number;
    projected_cash: number;
  }>;
  monthly: Array<{ month: string; received: number; projected: number }>;
}

export interface ResearchFinancialsResponse {
  symbol: string;
  currency: string;
  estimates: {
    historical: Array<{ period: string; date: string; eps_est: number; eps_act: number; surprise: number }>;
    future: Array<{ period: string; date: string; eps_est: number }>;
  };
  revenue_breakdown: Array<{ name: string; value: number; amount?: number; yoy?: number }>;
  statements: Array<{
    period: string;
    revenue: number;
    revenue_yoy?: number;
    gross_margin: number;
    operating_profit?: number;
    net_income: number;
    net_income_yoy?: number;
    fcf: number | null;
  }>;
  ratios?: Record<string, number>;
  source: string;
}

export interface ResearchSmartMoneyResponse {
  symbol: string;
  history_flow: Array<{ date: string; main_net: number; net: number }>;
  overview?: {
    institution_pct?: number;
    institution_count?: number;
    insider_pct?: number;
    [key: string]: unknown;
  } | null;
  changes?: {
    increased_count?: number;
    decreased_count?: number;
    held_count?: number;
    net_change_shares?: number;
    [key: string]: unknown;
  } | null;
  insiders: Array<{ name: string; action: string; shares: number; price: number; date: string; note?: string }>;
  institutions: Array<{ name: string; shares: number; pct: number; change_shares: number }>;
  ark?: { dynamic_type?: string; last_transaction_date?: string; net_shares?: number; transaction_count?: number } | null;
  source: string;
}

export interface ResearchSignalsResponse {
  symbol: string;
  shape: { shape_name?: string; direction?: string; forecast?: string } | null;
  backtest: {
    indicator?: string;
    occurs_total?: number;
    occurs_up?: number;
    occurs_down?: number;
    probability_up?: number;
    avg_change_pct?: number;
    max_up_pct?: number;
    max_down_pct?: number;
  } | null;
  chains: Array<{ name: string; role?: string; stocks_num?: number; market_cap?: number; change_pct?: number }>;
  source: string;
}

export interface ResearchOrderBookResponse {
  symbol: string;
  bids: Array<{ price: number; volume: number; orders: number }>;
  asks: Array<{ price: number; volume: number; orders: number }>;
  source: string;
  updated_at: string;
}

export interface SECFilingItem {
  form: string;
  form_label: string;
  filing_date: string;
  report_date?: string;
  accession_number: string;
  description: string;
  url: string;
}

export interface ResearchNewsResponse {
  symbol: string;
  items: Array<{ id?: string; symbol: string; title: string; source: string; time: string; url: string; summary?: string }>;
  sec_filings?: SECFilingItem[];
  source: string;
}

export interface SymbolExecutionsResponse {
  symbol: string;
  method: string;
  markers: Array<{
    tx_id: string;
    ts: number;
    date: string;
    side: 'BUY' | 'SELL';
    quantity: number;
    price: number;
    account_label: string;
    broker: string;
  }>;
  open_lots: OpenTaxLot[];
  hifo_next_cost: number | null;
}

export interface RadarFeedResponse {
  news: Array<{ id?: string; symbol: string; title: string; source: string; time: string; url: string; summary?: string }>;
  smart_money: Array<{ symbol: string; kind: string; name: string; action: string; shares: number; price: number; date: string; note?: string }>;
  macro_focus: Array<{ title: string; tag?: string; impact?: string; time?: string }>;
  movers: MoversResponse;
  symbols: string[];
  updated_at: string;
}

export interface USWatchlistResponse {
  items: Array<{
    symbol: string;
    name?: string;
    in_portfolio: boolean;
    quantity: number;
    weight_pct?: number | null;
    last_price: number;
    day_chg_pct: number;
    chg_5d?: number;
    chg_20d?: number;
    chg_ytd?: number;
    pe?: number;
    mv?: number;
    is_shortable?: boolean;
    is_htb?: boolean;
  }>;
  count: number;
  updated_at: string;
}

export interface SymbolSearchItem {
  symbol: string;
  name: string;
  cn_name?: string;
  asset_type: 'EQUITY' | 'ETF' | string;
  exchange?: string;
  source: string;
  in_portfolio: boolean;
  last_price?: number | null;
  day_change_pct?: number | null;
  score: number;
}

export interface SymbolSearchResponse {
  query: string;
  items: SymbolSearchItem[];
  count: number;
}

export interface HotSettings {
  group: string;
  quotes_provider: string;
  display_timezone: string;
  cost_basis_method: CostBasisMethod;
  poll_seconds_market: number;
  poll_seconds_offhours: number;
  orders_poll_seconds: number;
  quote_seconds: number;
  reconcile_seconds: number;
  debounce_seconds: number;
  manage_mode: string;
  prune_scope: string;
  sync_dry_run: boolean;
}

// --- P3: Telemetry Metrics ---

export interface MetricsSnapshot {
  uptime_seconds: number;
  http_requests_total: number;
  http_errors_4xx: number;
  http_errors_5xx: number;
  http_avg_latency_ms: number;
  latency_buckets: Record<string, number>;
  portfolio_cache_hits: number;
  portfolio_cache_misses: number;
  portfolio_hit_rate_pct: number;
  wss_ticks_received: number;
  wss_batch_flushes: number;
  alerts_triggered: number;
  sse_clients_owner: number;
  sse_clients_demo: number;
  sqlite_writes_total: number;
  sqlite_write_errors: number;
  sqlite_avg_write_ms: number;
  goroutines: number;
  heap_alloc_mb: number;
  sys_mem_mb: number;
  num_gc: number;
}

// --- P4: Strategy & Risk Lab Types ---

export interface TaxHarvestCandidate {
  lot_id: string;
  account_id: string;
  account_label: string;
  broker: string;
  symbol: string;
  open_date: string;
  holding_days: number;
  term: 'SHORT' | 'LONG' | string;
  quantity: number;
  unit_cost: number;
  current_price: number;
  cost_basis: number;
  market_value: number;
  unrealized_loss: number;
  loss_pct: number;
  est_tax_savings: number;
  wash_sale_risk: boolean;
  wash_sale_reason?: string;
  replacement_tickers: string[];
  fractional_supported: boolean;
}

export interface TaxHarvestReport {
  short_term_rate_pct: number;
  long_term_rate_pct: number;
  total_harvest_loss: number;
  total_est_savings: number;
  clean_est_savings: number;
  wash_sale_flagged: number;
  candidate_count: number;
  candidates: TaxHarvestCandidate[];
  note: string;
}

export interface RebalanceTarget {
  symbol: string;
  target_weight: number;
  preferred_account?: string;
}

export interface RebalanceRequest {
  targets: RebalanceTarget[];
  extra_cash: number;
  drift_threshold: number;
  prefer_ibkr_fractional: boolean;
  account?: string;
}

export interface RebalanceAction {
  symbol: string;
  action: 'BUY' | 'SELL' | 'HOLD';
  broker: string;
  account_id: string;
  account_label: string;
  order_mode: 'SHARES' | 'DOLLARS';
  current_price: number;
  current_weight: number;
  target_weight: number;
  drift_pct: number;
  delta_value: number;
  suggested_shares: number;
  suggested_cash: number;
  after_weight: number;
  whole_share_only: boolean;
  note?: string;
}

export interface RebalancePlan {
  total_base_assets: number;
  extra_cash: number;
  projected_total: number;
  target_sum_pct: number;
  cash_target_pct: number;
  total_buy_value: number;
  total_sell_value: number;
  est_residual_cash: number;
  actions: RebalanceAction[];
}

export interface StressScenario {
  id: string;
  name: string;
  description: string;
  market_shock_pct: number;
  portfolio_impact_pct: number;
  impact_dollar: number;
  projected_nav: number;
  worst_symbol: string;
  worst_symbol_pct: number;
  margin_call_risk: boolean;
}

export interface MonteCarloPoint {
  month: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface StressTestReport {
  current_nav: number;
  portfolio_beta: number;
  est_annual_vol_pct: number;
  daily_var_95: number;
  monthly_var_95: number;
  monthly_cvar_95: number;
  concentration_hhi: number;
  top3_weight_pct: number;
  scenarios: StressScenario[];
  monte_carlo: MonteCarloPoint[];
  monte_carlo_note: string;
}

export interface OptionOverlayRequest {
  symbol: string;
  strategy: 'COVERED_CALL' | 'CASH_SECURED_PUT';
  spot_price: number;
  strike: number;
  dte_days: number;
  iv_pct: number;
  risk_free_pct?: number;
  contracts: number;
  cost_basis?: number;
}

export interface OptionOverlayResult {
  symbol: string;
  strategy: string;
  spot_price: number;
  strike: number;
  dte_days: number;
  iv_pct: number;
  contracts: number;
  option_price: number;
  total_premium: number;
  collateral_required: number;
  period_return_pct: number;
  annualized_yield_pct: number;
  breakeven_price: number;
  cost_basis_breakeven?: number | null;
  incremental_max_profit?: number;
  max_profit: number;
  upside_cap_price?: number;
  delta: number;
  gamma: number;
  theta_per_day: number;
  theta_total_per_day: number;
  assignment_prob_pct: number;
}

export interface FXCurrencyView {
  code: string;
  symbol: string;
  rate_per_usd: number;
  total_nav: number;
  cash_value: number;
  fx_shock_5pct_impact: number;
}

export interface PortfolioBriefing {
  generated_at: string;
  market_session: string;
  headline: string;
  ai_narrative?: string;
  ai_provider: string;
  sections: Array<{ title: string; severity: 'info' | 'success' | 'warning' | 'danger'; bullets: string[] }>;
  fx_exposure: FXCurrencyView[];
  mcp_context: Record<string, unknown>;
}

export type AlertRuleKind =
  | 'PRICE_ABOVE'
  | 'PRICE_BELOW'
  | 'DAY_CHG_ABOVE'
  | 'DAY_CHG_BELOW'
  | 'DRAWDOWN_EXCEEDS'
  | 'MARGIN_BUFFER_BELOW';

export type AlertChannel = 'in_app' | 'webhook' | 'telegram' | 'bark';

export interface AlertRule {
  id: string;
  symbol: string;
  kind: AlertRuleKind;
  threshold: number;
  channel: AlertChannel;
  webhook_url?: string;
  note?: string;
  enabled: boolean;
  cooldown_sec: number;
  last_triggered_at?: string;
  created_at?: string;
  updated_at?: string;
}

export interface AlertEvent {
  id: number;
  rule_id: string;
  symbol: string;
  kind: string;
  message: string;
  triggered_value: number;
  delivered: boolean;
  error?: string;
  created_at: string;
}

export interface AlertsResponse {
  rules: AlertRule[];
  events: AlertEvent[];
  readonly: boolean;
}

export interface SettingsResponse {
  readonly: boolean;
  values: HotSettings;
  defaults: HotSettings;
  overrides: Record<string, unknown>;
  limits: Record<string, { min: number; max: number }>;
  options: {
    quotes_provider: string[];
    cost_basis_method: string[];
    manage_mode: string[];
    prune_scope: string[];
    display_timezone: string[];
    moomoo_groups: string[];
  };
}

export const ACTIVE_ORDER_STATUSES = new Set([
  'NEW',
  'AWAITING_PARENT_ORDER',
  'AWAITING_CONDITION',
  'AWAITING_STOP_CONDITION',
  'AWAITING_MANUAL_REVIEW',
  'ACCEPTED',
  'AWAITING_UR_OUT',
  'PENDING_ACTIVATION',
  'PENDING_REPLACE',
  'PENDING_CANCEL',
  'QUEUED',
  'WORKING',
]);

// --- AI Open Interface & Read-Only MCP Types ---

export interface AITokenRecord {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string;
  created_at: string;
  last_used_at?: string;
  expires_at?: string;
  revoked_at?: string;
  expired: boolean;
  active: boolean;
}

export interface AIParamSpec {
  name: string;
  in: 'query' | 'path' | string;
  type: string;
  required: boolean;
  default?: string;
  enum?: string[];
  description: string;
}

export interface AIEndpointSpec {
  id: string;
  tool_name: string;
  category: string;
  title: string;
  summary: string;
  method: string;
  path: string;
  example_path: string;
  supports_markdown: boolean;
  recommended?: boolean;
  use_cases: string[];
  params: AIParamSpec[];
}

export interface MCPToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface AIOverviewResponse {
  is_demo: boolean;
  enabled: boolean;
  static_token_configured: boolean;
  active_token_count: number;
  base_url: string;
  mcp_url: string;
  llms_txt_url: string;
  openapi_url: string;
  catalog_url: string;
  tokens: AITokenRecord[];
  endpoints: AIEndpointSpec[];
  mcp_tools: MCPToolSpec[];
}

export interface AICreateTokenResponse {
  token: AITokenRecord;
  plaintext_token: string;
}

export interface AIPlaygroundResponse {
  tool: string;
  is_demo: boolean;
  duration_ms: number;
  result: unknown;
  markdown?: string;
}

export interface AIMarkdownSnapshotResponse {
  is_demo: boolean;
  as_of: string;
  markdown: string;
}
