import type {
  AlertEvent,
  AlertRule,
  AlertsResponse,
  ApiEnvelope,
  BrokerTransaction,
  CalendarResponse,
  CostBasisMethod,
  CurveRange,
  DividendLedgerReport,
  EquityCurveResponse,
  HotSettings,
  KlineResponse,
  LedgerSummary,
  MetricsSnapshot,
  MoversResponse,
  OptionOverlayRequest,
  OptionOverlayResult,
  OrderInput,
  PortfolioBriefing,
  PulseItem,
  RadarFeedResponse,
  RebalancePlan,
  RebalanceRequest,
  ResearchFinancialsResponse,
  ResearchNewsResponse,
  ResearchOrderBookResponse,
  ResearchSignalsResponse,
  ResearchSmartMoneyResponse,
  SessionInfo,
  SettingsResponse,
  StateResponse,
  StressTestReport,
  SymbolDetailResponse,
  SymbolExecutionsResponse,
  SymbolSearchResponse,
  TaxHarvestReport,
  TaxLotsReport,
  TradeAccount,
  TradeOrder,
  TradePreviewResponse,
  TradingStatus,
  USWatchlistResponse,
  XRayReport,
} from '../types/api';

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type SessionExpiredListener = (code: string, message: string) => void;
let onSessionExpired: SessionExpiredListener | null = null;
let lastExpiredNotifyAt = 0;

export function registerSessionExpiredHandler(fn: SessionExpiredListener) {
  onSessionExpired = fn;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  timeoutMs?: number;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const timeoutMs = opts.timeoutMs ?? 30_000;
  // Let React Query manage retries so GET calls do not amplify 2x2=4 attempts.
  const maxAttempts = 1;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (method !== 'GET') {
        headers['X-Requested-With'] = 'Folio';
      }
      let payload: string | undefined;
      if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(opts.body);
      }
      const res = await fetch(path, {
        method,
        headers,
        body: payload,
        credentials: 'same-origin',
        cache: method === 'GET' ? 'no-cache' : 'no-store',
        signal: controller.signal,
      });
      window.clearTimeout(timer);

      let env: ApiEnvelope<T> | null = null;
      try {
        env = (await res.json()) as ApiEnvelope<T>;
      } catch {
        env = null;
      }

      if (!res.ok || !env || !env.ok) {
        const code = env?.error?.code ?? `http_${res.status}`;
        const msg = env?.error?.message ?? `请求失败（HTTP ${res.status}）`;

        if (
          res.status === 401 &&
          (code === 'session_expired' || code === 'auth_required') &&
          !path.startsWith('/api/v1/auth/')
        ) {
          const now = Date.now();
          if (onSessionExpired && now - lastExpiredNotifyAt > 2000) {
            lastExpiredNotifyAt = now;
            onSessionExpired(code, msg);
          }
        }

        if (method === 'GET' && attempt < maxAttempts && [502, 503, 504].includes(res.status)) {
          await new Promise((r) => setTimeout(r, 550));
          continue;
        }
        throw new ApiError(res.status, code, msg, env?.error?.details);
      }

      return env.data as T;
    } catch (err) {
      window.clearTimeout(timer);
      if (err instanceof ApiError) throw err;
      lastErr = err;
      if (method === 'GET' && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new ApiError(0, 'timeout', '请求超时，请检查网络连接');
      }
      throw new ApiError(0, 'network_error', '无法连接服务器，请检查网络或服务状态');
    }
  }
  throw lastErr;
}

declare global {
  interface Window {
    FolioApp?: {
      versionName?: () => string;
      versionCode?: () => number;
      checkUpdate?: () => void;
      setSystemBars?: (bgColor: string, isLightSurface: boolean) => void;
    };
    __FOLIO_BOOT_PREFETCH__?: {
      cr: string;
      cb: string;
      p: Promise<ApiEnvelope<BootstrapResponse> | null>;
    };
    __FOLIO_KLINE_PREFETCH__?: {
      sym: string;
      kt: number;
      ext: boolean;
      num: number;
      p: Promise<ApiEnvelope<KlineResponse> | null>;
    };
    __FOLIO_OVERVIEW_PREFETCH__?: {
      sym: string;
      p: Promise<ApiEnvelope<SymbolDetailResponse> | null>;
    };
    __FOLIO_EXEC_PREFETCH__?: {
      sym: string;
      p: Promise<ApiEnvelope<SymbolExecutionsResponse> | null>;
    };
  }
}

export interface BootstrapResponse {
  session: SessionInfo;
  state: StateResponse | null;
  workspace_layout: { synced: boolean; readonly: boolean; layout: unknown; updated_at?: string } | null;
  equity_curve?: EquityCurveResponse | null;
}

export const api = {
  bootstrap: async (slim = true, curveRange: CurveRange = '1m', curveBenchmark = 'SPY'): Promise<BootstrapResponse> => {
    if (slim && typeof window !== 'undefined' && window.__FOLIO_BOOT_PREFETCH__) {
      const pre = window.__FOLIO_BOOT_PREFETCH__;
      delete window.__FOLIO_BOOT_PREFETCH__;
      if (pre.cr === curveRange && pre.cb === curveBenchmark) {
        try {
          const env = await pre.p;
          if (env && env.ok && env.data) {
            return env.data;
          }
        } catch {
          // Fall through to normal request
        }
      }
    }
    const q = new URLSearchParams({
      slim: slim ? '1' : '0',
      curve_range: curveRange,
      curve_benchmark: curveBenchmark,
    });
    return request<BootstrapResponse>(`/api/v1/bootstrap?${q.toString()}`);
  },
  session: () => request<SessionInfo>('/api/v1/auth/session'),
  login: (username: string, password: string, totp_code?: string) =>
    request<import('../types/api').LoginResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: totp_code ? { username, password, totp_code } : { username, password },
    }),
  verifyMfa: (mfa_challenge: string, code: string) =>
    request<import('../types/api').LoginResponse>('/api/v1/auth/mfa/verify', {
      method: 'POST',
      body: { mfa_challenge, code },
    }),
  mfaStatus: () => request<import('../types/api').MFAStatus>('/api/v1/auth/mfa/status'),
  mfaSetup: () => request<import('../types/api').MFASetupResponse>('/api/v1/auth/mfa/setup', { method: 'POST' }),
  mfaEnable: (password: string, code: string) =>
    request<import('../types/api').MFAEnableResponse>('/api/v1/auth/mfa/enable', {
      method: 'POST',
      body: { password, code },
    }),
  mfaRegenerateRecovery: (password: string, code: string) =>
    request<{ recovery_codes: string[]; recovery_codes_remaining: number }>('/api/v1/auth/mfa/recovery/regenerate', {
      method: 'POST',
      body: { password, code },
    }),
  mfaDisable: (password: string, code: string) =>
    request<{ enabled: boolean }>('/api/v1/auth/mfa/disable', {
      method: 'POST',
      body: { password, code },
    }),
  logout: () => request<{ logged_out: boolean }>('/api/v1/auth/logout', { method: 'POST' }),

  state: (slim = false) => request<StateResponse>(`/api/v1/state${slim ? '?slim=1' : ''}`),
  pulse: () => request<{ items: PulseItem[]; is_demo: boolean }>('/api/v1/benchmarks/pulse'),
  equityCurve: (range: CurveRange, benchmark = '') => {
    const q = new URLSearchParams({ range });
    if (benchmark) q.set('benchmark', benchmark);
    return request<EquityCurveResponse>(`/api/v1/equity-curve?${q.toString()}`);
  },
  klines: async (symbol: string, ktype: number, num = 0, extended = false, endDate = ''): Promise<KlineResponse> => {
    const normSym = symbol.trim().toUpperCase();
    if (!endDate && typeof window !== 'undefined' && window.__FOLIO_KLINE_PREFETCH__) {
      const pre = window.__FOLIO_KLINE_PREFETCH__;
      if (pre.sym === normSym && pre.kt === ktype && pre.ext === extended && pre.num === num) {
        delete window.__FOLIO_KLINE_PREFETCH__;
        try {
          const env = await pre.p;
          if (env && env.ok && env.data) {
            return env.data;
          }
        } catch {
          // Fall through to normal request
        }
      }
    }
    const q = new URLSearchParams({
      symbol,
      ktype: String(ktype),
      extended: extended ? '1' : '0',
    });
    if (num > 0) {
      q.set('num', String(num));
    } else {
      q.set('all', '1');
    }
    if (endDate) q.set('end', endDate);
    return request<KlineResponse>(`/api/v1/klines?${q.toString()}`, { timeoutMs: 45_000 });
  },
  xray: (account = '') =>
    request<XRayReport>(`/api/v1/xray${account ? `?account=${encodeURIComponent(account)}` : ''}`, {
      timeoutMs: 45_000,
    }),

  // Ledger (Transactions, HIFO Tax Lots, Dividends)
  ledgerSummary: (method?: CostBasisMethod, account = '', days = 0) => {
    const q = new URLSearchParams();
    if (method) q.set('method', method);
    if (account && account !== 'ALL') q.set('account', account);
    if (days > 0) q.set('days', String(days));
    const s = q.toString();
    return request<{ method: CostBasisMethod; summary: LedgerSummary }>(`/api/v1/ledger/summary${s ? `?${s}` : ''}`);
  },
  ledgerTaxLots: (method?: CostBasisMethod, account = '', days = 0) => {
    const q = new URLSearchParams();
    if (method) q.set('method', method);
    if (account && account !== 'ALL') q.set('account', account);
    if (days > 0) q.set('days', String(days));
    const s = q.toString();
    return request<TaxLotsReport>(`/api/v1/ledger/tax-lots${s ? `?${s}` : ''}`);
  },
  ledgerTransactions: (params: { type?: string; symbol?: string; account?: string; days?: number } = {}) => {
    const q = new URLSearchParams();
    if (params.type && params.type !== 'ALL') q.set('type', params.type);
    if (params.symbol) q.set('symbol', params.symbol);
    if (params.account && params.account !== 'ALL') q.set('account', params.account);
    if (params.days && params.days > 0) q.set('days', String(params.days));
    const s = q.toString();
    return request<{ items: BrokerTransaction[]; count: number }>(`/api/v1/ledger/transactions${s ? `?${s}` : ''}`);
  },
  ledgerDividends: (account = '') =>
    request<DividendLedgerReport>(
      `/api/v1/ledger/dividends${account && account !== 'ALL' ? `?account=${encodeURIComponent(account)}` : ''}`
    ),
  ledgerSync: (days = 90) =>
    request<Record<string, unknown>>(`/api/v1/ledger/sync?days=${days}`, { method: 'POST', timeoutMs: 90_000 }),

  // Equity / ETF Research Workbench (Zero Options)
  researchOverview: async (symbol: string, refresh = false): Promise<SymbolDetailResponse> => {
    const normSym = symbol.trim().toUpperCase();
    if (!refresh && typeof window !== 'undefined' && window.__FOLIO_OVERVIEW_PREFETCH__) {
      const pre = window.__FOLIO_OVERVIEW_PREFETCH__;
      if (pre.sym === normSym) {
        delete window.__FOLIO_OVERVIEW_PREFETCH__;
        try {
          const env = await pre.p;
          if (env && env.ok && env.data) {
            return env.data;
          }
        } catch {
          // Fall through to normal request
        }
      }
    }
    return request<SymbolDetailResponse>(
      `/api/v1/research/${encodeURIComponent(symbol)}/overview?refresh=${refresh ? 1 : 0}`,
      {
        timeoutMs: 40_000,
      }
    );
  },
  researchFinancials: (symbol: string, refresh = false) =>
    request<ResearchFinancialsResponse>(`/api/v1/research/${encodeURIComponent(symbol)}/financials?refresh=${refresh ? 1 : 0}`, {
      timeoutMs: 40_000,
    }),
  researchSmartMoney: (symbol: string, refresh = false) =>
    request<ResearchSmartMoneyResponse>(`/api/v1/research/${encodeURIComponent(symbol)}/smart-money?refresh=${refresh ? 1 : 0}`, {
      timeoutMs: 40_000,
    }),
  researchSignals: (symbol: string, refresh = false) =>
    request<ResearchSignalsResponse>(`/api/v1/research/${encodeURIComponent(symbol)}/signals?refresh=${refresh ? 1 : 0}`, {
      timeoutMs: 40_000,
    }),
  researchOrderBook: (symbol: string) =>
    request<ResearchOrderBookResponse>(`/api/v1/research/${encodeURIComponent(symbol)}/order-book`),
  researchNews: (symbol: string, refresh = false) =>
    request<ResearchNewsResponse>(`/api/v1/research/${encodeURIComponent(symbol)}/news?refresh=${refresh ? 1 : 0}`),
  researchExecutions: async (symbol: string): Promise<SymbolExecutionsResponse> => {
    const normSym = symbol.trim().toUpperCase();
    if (typeof window !== 'undefined' && window.__FOLIO_EXEC_PREFETCH__) {
      const pre = window.__FOLIO_EXEC_PREFETCH__;
      if (pre.sym === normSym) {
        delete window.__FOLIO_EXEC_PREFETCH__;
        try {
          const env = await pre.p;
          if (env && env.ok && env.data) {
            return env.data;
          }
        } catch {
          // Fall through to normal request
        }
      }
    }
    return request<SymbolExecutionsResponse>(`/api/v1/research/${encodeURIComponent(symbol)}/executions`);
  },

  // Radar, Symbol Search & US Watchlist
  searchSymbols: (q: string, limit = 12) =>
    request<SymbolSearchResponse>(`/api/v1/search?q=${encodeURIComponent(q)}&limit=${limit}`),
  radarFeed: (refresh = false) => request<RadarFeedResponse>(`/api/v1/radar/feed?refresh=${refresh ? 1 : 0}`),
  usWatchlist: (refresh = false) => request<USWatchlistResponse>(`/api/v1/watchlist/us?refresh=${refresh ? 1 : 0}`),
  calendar: (days = 14, refresh = false) =>
    request<CalendarResponse>(`/api/v1/calendar?days=${days}&refresh=${refresh ? 1 : 0}`, { timeoutMs: 45_000 }),
  movers: (refresh = false) => request<MoversResponse>(`/api/v1/movers?refresh=${refresh ? 1 : 0}`),
  symbolDetail: (symbol: string, refresh = false) =>
    request<SymbolDetailResponse>(`/api/v1/symbol/${encodeURIComponent(symbol)}?refresh=${refresh ? 1 : 0}`, {
      timeoutMs: 40_000,
    }),
  refreshFundamentals: () =>
    request<Record<string, unknown>>('/api/v1/fundamentals/refresh', { method: 'POST', timeoutMs: 120_000 }),

  sync: (what: 'full' | 'positions' | 'quotes' | 'watchlist' | 'transactions' | 'benchmarks' = 'full') =>
    request<Record<string, unknown>>('/api/v1/sync', { method: 'POST', body: { what }, timeoutMs: 120_000 }),
  previewCsv: (text: string) =>
    request<{
      header_row_index: number;
      headers: string[];
      sample_rows: string[][];
      total_rows: number;
      suggested_mapping: Record<string, number>;
      detected_preset: 'schwab' | 'generic';
    }>('/api/v1/import/csv/preview', {
      method: 'POST',
      body: { text },
      timeoutMs: 30_000,
    }),

  importCsv: (
    text: string,
    name: string,
    opts?: {
      mode?: 'schwab' | 'generic';
      broker_label?: string;
      account_label?: string;
      column_mapping?: Record<string, number>;
    }
  ) =>
    request<{ imported: number; saw_cash: boolean; warnings: string[]; broker?: string; account_label?: string }>(
      '/api/v1/import/csv',
      {
        method: 'POST',
        body: { text, name, ...(opts ?? {}) },
        timeoutMs: 120_000,
      }
    ),

  schwabStatus: () => request<Record<string, unknown>>('/api/v1/schwab/status'),
  schwabOAuthStart: () =>
    request<{ auth_url: string; state: string; redirect_uri: string; is_loopback_callback: boolean }>(
      '/api/v1/schwab/oauth/start',
      { method: 'POST' }
    ),
  schwabOAuthComplete: (callback_input: string, state: string) =>
    request<{ ok: boolean; token?: Record<string, unknown>; status: Record<string, unknown> }>(
      '/api/v1/schwab/oauth/complete',
      {
        method: 'POST',
        body: { callback_input, state },
      }
    ),
  schwabKeepalive: () =>
    request<{ ok: boolean; token?: Record<string, unknown>; status: Record<string, unknown> }>(
      '/api/v1/schwab/keepalive',
      { method: 'POST' }
    ),

  ibkrStatus: () => request<Record<string, unknown>>('/api/v1/ibkr/status'),
  ibkrOAuthStart: () =>
    request<{ auth_url: string; state: string; redirect_uri: string; scope: string; mcp_url: string }>(
      '/api/v1/ibkr/oauth/start',
      { method: 'POST' }
    ),
  ibkrOAuthDisconnect: () =>
    request<{ disconnected: boolean; status: Record<string, unknown> }>('/api/v1/ibkr/oauth/disconnect', {
      method: 'POST',
    }),
  ibkrKeepalive: () =>
    request<{ ok: boolean; token?: Record<string, unknown>; status: Record<string, unknown> }>('/api/v1/ibkr/keepalive', {
      method: 'POST',
    }),
  ibkrFlexSave: (flex_token: string, flex_query_id: string, sync_now = true) =>
    request<{ saved: boolean; flex: Record<string, unknown>; status: Record<string, unknown> }>('/api/v1/ibkr/flex', {
      method: 'POST',
      body: { flex_token, flex_query_id, sync_now },
      timeoutMs: 30_000,
    }),
  ibkrFlexTest: (flex_token: string, flex_query_id: string) =>
    request<{ ok: boolean; total: number; trades: number; dividends: number; splits: number; other: number }>(
      '/api/v1/ibkr/flex/test',
      {
        method: 'POST',
        body: { flex_token, flex_query_id },
        timeoutMs: 45_000,
      }
    ),
  ibkrFlexDelete: () =>
    request<{ deleted: boolean; flex: Record<string, unknown>; status: Record<string, unknown> }>('/api/v1/ibkr/flex', {
      method: 'DELETE',
    }),

  tradeStatus: () => request<TradingStatus>('/api/v1/trade/status'),
  tradeAccounts: (refresh = false) =>
    request<{ accounts: TradeAccount[]; mode: string }>(`/api/v1/trade/accounts?refresh=${refresh ? 1 : 0}`),
  tradeOrders: (days = 14, status = '', accountHash = '') => {
    const q = new URLSearchParams({ days: String(days) });
    if (status) q.set('status', status);
    if (accountHash) q.set('account_hash', accountHash);
    return request<{ orders: TradeOrder[]; days: number; mode: string }>(`/api/v1/trade/orders?${q.toString()}`);
  },
  tradePreview: (input: OrderInput) =>
    request<TradePreviewResponse>('/api/v1/trade/preview', { method: 'POST', body: input }),
  tradePlaceOrder: (input: OrderInput & { preview_token: string; idempotency_key: string }) =>
    request<{ order: TradeOrder; duplicate: boolean; mode: string }>('/api/v1/trade/orders', {
      method: 'POST',
      body: input,
    }),
  tradeReplaceOrder: (orderId: string, input: OrderInput & { preview_token: string; idempotency_key: string }) =>
    request<{ order: TradeOrder; duplicate: boolean; mode: string }>(
      `/api/v1/trade/orders/${encodeURIComponent(orderId)}`,
      { method: 'PUT', body: input }
    ),
  tradeCancelOrder: (orderId: string, accountHash = '') =>
    request<{ order: TradeOrder }>(
      `/api/v1/trade/orders/${encodeURIComponent(orderId)}${accountHash ? `?account_hash=${encodeURIComponent(accountHash)}` : ''}`,
      { method: 'DELETE' }
    ),

  settings: () => request<SettingsResponse>('/api/v1/settings'),
  updateSettings: (values: Partial<HotSettings>) =>
    request<{ values: HotSettings }>('/api/v1/settings', { method: 'POST', body: { values } }),
  resetSettings: () =>
    request<{ reset: boolean; values: HotSettings }>('/api/v1/settings', { method: 'POST', body: { reset: true } }),

  // P3 Telemetry & P2 Cloud Workspace Layout
  metrics: () => request<MetricsSnapshot>('/api/v1/metrics'),
  getWorkspaceLayout: () =>
    request<{ synced: boolean; readonly: boolean; layout: unknown; updated_at?: string }>('/api/v1/workspace/layout'),
  saveWorkspaceLayout: (layout: unknown) =>
    request<{ saved: boolean; updated_at: string }>('/api/v1/workspace/layout', { method: 'PUT', body: { layout } }),

  // P4 Strategy & Risk Lab
  labTaxHarvest: (stRate = 35, ltRate = 15, account = '') => {
    const q = new URLSearchParams({ st_rate: String(stRate), lt_rate: String(ltRate) });
    if (account && account !== 'ALL') q.set('account', account);
    return request<TaxHarvestReport>(`/api/v1/lab/tax-harvest?${q.toString()}`);
  },
  labRebalance: (req: RebalanceRequest) =>
    request<RebalancePlan>('/api/v1/lab/rebalance', { method: 'POST', body: req }),
  labStressTest: (account = '') => {
    const q = new URLSearchParams();
    if (account && account !== 'ALL') q.set('account', account);
    const s = q.toString();
    return request<StressTestReport>(`/api/v1/lab/stress-test${s ? `?${s}` : ''}`);
  },
  labOptionOverlay: (req: OptionOverlayRequest) =>
    request<OptionOverlayResult>('/api/v1/lab/option-overlay', { method: 'POST', body: req }),
  labBriefing: (llm = false, account = '') => {
    const q = new URLSearchParams({ llm: llm ? '1' : '0' });
    if (account && account !== 'ALL') q.set('account', account);
    return request<PortfolioBriefing>(`/api/v1/lab/briefing?${q.toString()}`);
  },

  // P4 Multi-Channel Real-Time Alerts
  alertsList: () => request<AlertsResponse>('/api/v1/alerts'),
  alertSave: (rule: Partial<AlertRule>) =>
    request<{ rule: AlertRule }>('/api/v1/alerts', { method: 'POST', body: rule }),
  alertDelete: (id: string) =>
    request<{ deleted: string }>(`/api/v1/alerts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  alertEvaluate: () =>
    request<{ triggered: AlertEvent[]; count: number }>('/api/v1/alerts/evaluate', { method: 'POST' }),

  // AI Open Interface, MCP Token Management & Playground
  aiOverview: () => request<import('../types/api').AIOverviewResponse>('/api/v1/ai/overview'),
  aiCreateToken: (name: string, expires_days: number) =>
    request<import('../types/api').AICreateTokenResponse>('/api/v1/ai/tokens', {
      method: 'POST',
      body: { name, expires_days },
    }),
  aiRevokeToken: (id: string) =>
    request<{ revoked: boolean; id: string }>(`/api/v1/ai/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  aiPlayground: (tool: string, args: Record<string, unknown> = {}) =>
    request<import('../types/api').AIPlaygroundResponse>('/api/v1/ai/playground', {
      method: 'POST',
      body: { tool, args },
      timeoutMs: 45_000,
    }),
  aiMarkdownSnapshot: (includeTaxLots = false) =>
    request<import('../types/api').AIMarkdownSnapshotResponse>(
      `/api/v1/ai/markdown-snapshot${includeTaxLots ? '?include_tax_lots=1' : ''}`,
      { timeoutMs: 30_000 }
    ),
};

export async function downloadEndpointFile(url: string, fallbackName: string): Promise<void> {
  if (typeof window !== 'undefined' && window.FolioApp) {
    const a = document.createElement('a');
    a.href = url;
    a.download = fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) throw new ApiError(res.status, 'download_failed', `下载失败（HTTP ${res.status}）`);
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
}
