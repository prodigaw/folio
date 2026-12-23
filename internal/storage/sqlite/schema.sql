-- Folio Workstation Normalized Relational Schema (v11)
-- 28 dedicated physical tables: Multi-broker (Schwab + IBKR), HIFO tax-lot ledger, margin & benchmark cache, cloud workspace layouts, multi-channel alerts, TOTP MFA, persistent daily K-line cache, and revocable read-only AI access tokens.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    broker TEXT NOT NULL DEFAULT 'schwab',
    account_number_masked TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'USD',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS instruments (
    symbol TEXT PRIMARY KEY,
    asset_type TEXT NOT NULL DEFAULT 'EQUITY',
    name TEXT NOT NULL DEFAULT '',
    cn_name TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'USD',
    gics_sector TEXT NOT NULL DEFAULT '',
    industry TEXT NOT NULL DEFAULT '',
    plates_json TEXT NOT NULL DEFAULT '[]',
    style_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_positions (
    account_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    asset_type TEXT NOT NULL DEFAULT 'EQUITY',
    description TEXT NOT NULL DEFAULT '',
    quantity TEXT NOT NULL,
    avg_cost TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    source TEXT NOT NULL DEFAULT 'schwab-csv',
    position_changed_at TEXT NOT NULL,
    last_verified_at TEXT NOT NULL,
    PRIMARY KEY (account_id, symbol),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_account_positions_symbol ON account_positions(symbol);

CREATE TABLE IF NOT EXISTS cash_balances (
    account_id TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    amount TEXT NOT NULL DEFAULT '0',
    buying_power TEXT NOT NULL DEFAULT '0',
    liquidation_value TEXT NOT NULL DEFAULT '0',
    source TEXT NOT NULL DEFAULT '',
    is_stale INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (account_id, currency),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS cash_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    total_amount TEXT NOT NULL,
    by_account_json TEXT NOT NULL,
    net_flow TEXT NOT NULL DEFAULT '0',
    flow_type TEXT NOT NULL DEFAULT 'snapshot',
    source TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_cash_ledger_ts ON cash_ledger(ts DESC);

CREATE TABLE IF NOT EXISTS quotes (
    symbol TEXT PRIMARY KEY,
    last_price TEXT,
    prev_close TEXT,
    pre_price TEXT,
    post_price TEXT,
    night_price TEXT,
    session TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    as_of TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    cn_name TEXT NOT NULL DEFAULT '',
    metrics_json TEXT
);

CREATE TABLE IF NOT EXISTS fundamentals (
    symbol TEXT PRIMARY KEY,
    sector TEXT NOT NULL DEFAULT '',
    industry TEXT NOT NULL DEFAULT '',
    plates_json TEXT NOT NULL DEFAULT '[]',
    dividends_json TEXT NOT NULL DEFAULT '{}',
    etf_holdings_json TEXT NOT NULL DEFAULT '[]',
    etf_sectors_json TEXT NOT NULL DEFAULT '{}',
    style_json TEXT NOT NULL DEFAULT '{}',
    splits_json TEXT NOT NULL DEFAULT '[]',
    buybacks_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL DEFAULT '',
    actions_updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS watchlist_items (
    provider TEXT NOT NULL DEFAULT 'moomoo',
    group_name TEXT NOT NULL,
    symbol TEXT NOT NULL,
    added_by_system INTEGER NOT NULL DEFAULT 0,
    present INTEGER NOT NULL DEFAULT 0,
    last_action TEXT NOT NULL DEFAULT '',
    last_action_at TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (provider, group_name, symbol)
);

CREATE TABLE IF NOT EXISTS equity_snapshots (
    granularity TEXT NOT NULL,
    bucket_key TEXT NOT NULL,
    day TEXT NOT NULL,
    ts INTEGER NOT NULL,
    market_value TEXT NOT NULL,
    cost_basis TEXT NOT NULL,
    unrealized_pl TEXT NOT NULL,
    day_change TEXT NOT NULL,
    cash_total TEXT NOT NULL,
    total_nav TEXT NOT NULL,
    priced_count INTEGER NOT NULL DEFAULT 0,
    total_count INTEGER NOT NULL DEFAULT 0,
    coverage_ratio REAL NOT NULL DEFAULT 1.0,
    net_cash_flow TEXT NOT NULL DEFAULT '0',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (granularity, bucket_key)
);

CREATE INDEX IF NOT EXISTS idx_equity_snapshots_lookup ON equity_snapshots(granularity, ts DESC);
CREATE INDEX IF NOT EXISTS idx_equity_snapshots_gran_day ON equity_snapshots(granularity, day DESC);

CREATE TABLE IF NOT EXISTS trade_orders (
    order_id TEXT PRIMARY KEY,
    broker_order_id TEXT NOT NULL DEFAULT '',
    broker TEXT NOT NULL DEFAULT 'schwab',
    account_id TEXT NOT NULL,
    account_label TEXT NOT NULL DEFAULT '',
    symbol TEXT NOT NULL,
    asset_type TEXT NOT NULL DEFAULT 'EQUITY',
    side TEXT NOT NULL,
    order_type TEXT NOT NULL,
    order_mode TEXT NOT NULL DEFAULT 'SHARES',
    session TEXT NOT NULL DEFAULT 'NORMAL',
    duration TEXT NOT NULL DEFAULT 'DAY',
    quantity TEXT NOT NULL,
    cash_amount TEXT,
    filled_quantity TEXT NOT NULL DEFAULT '0',
    remaining_quantity TEXT NOT NULL DEFAULT '0',
    limit_price TEXT,
    stop_price TEXT,
    avg_fill_price TEXT,
    status TEXT NOT NULL,
    status_description TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'mock',
    editable INTEGER NOT NULL DEFAULT 0,
    cancelable INTEGER NOT NULL DEFAULT 0,
    idempotency_key TEXT NOT NULL DEFAULT '',
    request_hash TEXT NOT NULL DEFAULT '',
    entered_at TEXT NOT NULL,
    closed_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trade_orders_mode_entered ON trade_orders(mode, entered_at DESC);
CREATE INDEX IF NOT EXISTS idx_trade_orders_acct_entered ON trade_orders(account_id, entered_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_trade_orders_idem ON trade_orders(idempotency_key) WHERE idempotency_key <> '';

CREATE TABLE IF NOT EXISTS order_audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_order_audit_order ON order_audit_events(order_id, id DESC);

CREATE TABLE IF NOT EXISTS seen_fills (
    order_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    filled_qty TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_seen_fills_updated ON seen_fills(updated_at);

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    ip_addr TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS broker_tokens (
    broker TEXT PRIMARY KEY,
    encrypted_blob BLOB NOT NULL,
    access_expires_at INTEGER NOT NULL DEFAULT 0,
    refresh_expires_at INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS insight_cache (
    cache_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_insight_cache_expires ON insight_cache(expires_at);

CREATE TABLE IF NOT EXISTS trading_calendar_days (
    market TEXT NOT NULL DEFAULT 'US',
    trade_date TEXT NOT NULL,
    day_type TEXT NOT NULL DEFAULT 'WHOLE',
    trade_seconds INTEGER NOT NULL DEFAULT 23400,
    source TEXT NOT NULL DEFAULT 'moomoo',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (market, trade_date)
);

CREATE TABLE IF NOT EXISTS system_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'info',
    category TEXT NOT NULL DEFAULT 'system',
    message TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}'
);

-- v2 Tables: Real Broker Transactions, Margin Snapshots, Benchmark Bars, On-Demand Research Cache

CREATE TABLE IF NOT EXISTS broker_transactions (
    tx_id TEXT PRIMARY KEY,
    broker TEXT NOT NULL,
    account_id TEXT NOT NULL,
    account_label TEXT NOT NULL DEFAULT '',
    tx_type TEXT NOT NULL,
    sub_type TEXT NOT NULL DEFAULT '',
    symbol TEXT NOT NULL DEFAULT '',
    asset_type TEXT NOT NULL DEFAULT 'EQUITY',
    side TEXT NOT NULL DEFAULT '',
    quantity TEXT NOT NULL DEFAULT '0',
    price TEXT NOT NULL DEFAULT '0',
    net_amount TEXT NOT NULL DEFAULT '0',
    fees TEXT NOT NULL DEFAULT '0',
    currency TEXT NOT NULL DEFAULT 'USD',
    order_id TEXT NOT NULL DEFAULT '',
    trade_date TEXT NOT NULL DEFAULT '',
    settlement_date TEXT NOT NULL DEFAULT '',
    tx_time TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    raw_json TEXT NOT NULL DEFAULT '{}',
    synced_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_broker_tx_acct_sym_time ON broker_transactions(account_id, symbol, tx_time);
CREATE INDEX IF NOT EXISTS idx_broker_tx_type_time ON broker_transactions(tx_type, tx_time DESC);
CREATE INDEX IF NOT EXISTS idx_broker_tx_sym_time ON broker_transactions(symbol, tx_time DESC);
CREATE INDEX IF NOT EXISTS idx_broker_tx_time ON broker_transactions(tx_time DESC);

CREATE TABLE IF NOT EXISTS margin_snapshots (
    account_id TEXT PRIMARY KEY,
    broker TEXT NOT NULL,
    account_type TEXT NOT NULL DEFAULT '',
    is_day_trader INTEGER NOT NULL DEFAULT 0,
    equity TEXT NOT NULL DEFAULT '0',
    cash_balance TEXT NOT NULL DEFAULT '0',
    buying_power TEXT NOT NULL DEFAULT '0',
    stock_buying_power TEXT NOT NULL DEFAULT '0',
    day_trading_bp TEXT NOT NULL DEFAULT '0',
    margin_balance TEXT NOT NULL DEFAULT '0',
    maintenance_req TEXT NOT NULL DEFAULT '0',
    maintenance_call TEXT NOT NULL DEFAULT '0',
    reg_t_call TEXT NOT NULL DEFAULT '0',
    is_in_call INTEGER NOT NULL DEFAULT 0,
    sma TEXT NOT NULL DEFAULT '0',
    accrued_interest TEXT NOT NULL DEFAULT '0',
    raw_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS benchmark_bars (
    symbol TEXT NOT NULL,
    granularity TEXT NOT NULL,
    bar_date TEXT NOT NULL,
    ts INTEGER NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    volume REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(symbol, granularity, bar_date)
);

CREATE INDEX IF NOT EXISTS idx_benchmark_bars_lookup ON benchmark_bars(symbol, granularity, ts ASC);
CREATE INDEX IF NOT EXISTS idx_benchmark_bars_gran_ts ON benchmark_bars(granularity, ts);

CREATE TABLE IF NOT EXISTS research_cache (
    symbol TEXT NOT NULL,
    section TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(symbol, section)
);

CREATE INDEX IF NOT EXISTS idx_research_cache_expires ON research_cache(expires_at);

-- v3 Tables: Cloud-Synced Workspace Layouts, Multi-Channel Alert Rules & Trigger History

CREATE TABLE IF NOT EXISTS user_workspace_layouts (
    layout_key TEXT PRIMARY KEY,
    layout_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_rules (
    id TEXT PRIMARY KEY,
    symbol TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    threshold REAL NOT NULL DEFAULT 0,
    channel TEXT NOT NULL DEFAULT 'in_app',
    webhook_url TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    cooldown_sec INTEGER NOT NULL DEFAULT 1800,
    last_triggered_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_alert_rules_enabled ON alert_rules(enabled, symbol);

CREATE TABLE IF NOT EXISTS alert_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_id TEXT NOT NULL,
    symbol TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    triggered_value REAL NOT NULL DEFAULT 0,
    delivered INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_alert_events_rule_id ON alert_events(rule_id, id DESC);

-- v4 Table: TOTP MFA & Recovery Codes

CREATE TABLE IF NOT EXISTS auth_mfa (
    username TEXT PRIMARY KEY,
    method TEXT NOT NULL DEFAULT 'totp',
    enabled INTEGER NOT NULL DEFAULT 0,
    secret_enc BLOB NOT NULL,
    recovery_hashes_json TEXT NOT NULL DEFAULT '[]',
    last_used_step INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- v5 Table: Persistent Daily K-Line Cache (incremental fetch & offline resilience)

CREATE TABLE IF NOT EXISTS kline_daily_cache (
    symbol TEXT NOT NULL,
    bar_ts INTEGER NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    volume REAL NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'schwab',
    updated_at TEXT NOT NULL,
    PRIMARY KEY(symbol, bar_ts)
);

-- v9/v10/v11 Indexes: speed up housekeeping eviction, quote pruning, account-label/date ledger lookups, active order guardrails & cash_ledger pruning
CREATE INDEX IF NOT EXISTS idx_kline_daily_cache_sym_upd ON kline_daily_cache(symbol, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cash_ledger_flow_id ON cash_ledger(flow_type, id DESC);
CREATE INDEX IF NOT EXISTS idx_quotes_as_of ON quotes(as_of) WHERE as_of <> '';
CREATE INDEX IF NOT EXISTS idx_broker_tx_acct_label ON broker_transactions(account_label, tx_time DESC);
CREATE INDEX IF NOT EXISTS idx_broker_tx_trade_date ON broker_transactions(trade_date DESC);
CREATE INDEX IF NOT EXISTS idx_trade_orders_active ON trade_orders(mode, account_id, entered_at DESC)
    WHERE status IN (
        'NEW', 'ACCEPTED', 'WORKING', 'QUEUED', 'PENDING_ACTIVATION',
        'PENDING_REPLACE', 'PENDING_CANCEL', 'AWAITING_PARENT_ORDER',
        'AWAITING_CONDITION', 'AWAITING_STOP_CONDITION', 'AWAITING_MANUAL_REVIEW',
        'AWAITING_UR_OUT', 'PENDING_SUBMIT', 'SUBMIT_UNKNOWN', 'PARTIALLY_FILLED'
    );

-- v6 Table: Revocable Read-Only AI Access Tokens (for MCP & /api/ai/v1/*)

CREATE TABLE IF NOT EXISTS ai_tokens (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    scopes TEXT NOT NULL DEFAULT 'readonly',
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL DEFAULT '',
    revoked_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_ai_tokens_active ON ai_tokens(revoked_at, created_at DESC);
