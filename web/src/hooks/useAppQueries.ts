import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type BootstrapResponse } from '../api/client';
import { usePreferences } from '../context/PreferencesContext';
import { clearCachedKlines, readCachedKlines, writeCachedKlines } from '../utils/klineCache';
import {
  ACTIVE_ORDER_STATUSES,
  type CostBasisMethod,
  type CurveRange,
  type EquityCurveResponse,
  type SessionInfo,
  type StateResponse,
} from '../types/api';

const LEGACY_LOCAL_SNAPSHOT_KEY = 'folio.snapshot.v4';
const DEMO_SESSION_SNAPSHOT_KEY = 'folio.demo.snapshot.v4';
const OWNER_SESSION_SNAPSHOT_KEY = 'folio.owner.snapshot.v4';
const DEMO_SNAPSHOT_TTL_MS = 15 * 60 * 1000;
const OWNER_SNAPSHOT_TTL_MS = 10 * 60 * 1000;

interface StoredSessionSnapshot {
  savedAt: number;
  isDemo: boolean;
  session?: SessionInfo;
  data: StateResponse;
  workspaceLayout?: BootstrapResponse['workspace_layout'];
  equityCurve?: {
    range: CurveRange;
    benchmark: string;
    data: EquityCurveResponse;
  } | null;
}

// Security: Purge any legacy plaintext portfolio snapshot persisted in localStorage.
if (typeof window !== 'undefined') {
  try {
    localStorage.removeItem(LEGACY_LOCAL_SNAPSHOT_KEY);
  } catch {
    // ignore storage errors
  }
}

function readStoredSnapshot(isDemo: boolean): StoredSessionSnapshot | undefined {
  if (typeof window === 'undefined' || typeof sessionStorage === 'undefined') return undefined;
  const key = isDemo ? DEMO_SESSION_SNAPSHOT_KEY : OWNER_SESSION_SNAPSHOT_KEY;
  const ttl = isDemo ? DEMO_SNAPSHOT_TTL_MS : OWNER_SNAPSHOT_TTL_MS;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as StoredSessionSnapshot;
    if (Boolean(parsed.isDemo) !== isDemo || !parsed.data) {
      sessionStorage.removeItem(key);
      return undefined;
    }
    if (Date.now() - parsed.savedAt > ttl) {
      sessionStorage.removeItem(key);
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

function readCachedState(isDemo: boolean): StateResponse | undefined {
  return readStoredSnapshot(isDemo)?.data;
}

function readCachedBootstrap(curveRange: CurveRange, benchmark: string): BootstrapResponse | undefined {
  // Prefer owner tab-ephemeral 10-minute snapshot if present, else 15-minute demo snapshot.
  const snap = readStoredSnapshot(false) ?? readStoredSnapshot(true);
  if (!snap || !snap.session || !snap.data) return undefined;
  const matchedCurve =
    snap.equityCurve &&
    snap.equityCurve.range === curveRange &&
    snap.equityCurve.benchmark === benchmark
      ? snap.equityCurve.data
      : null;
  return {
    session: snap.session,
    state: snap.data,
    workspace_layout: snap.workspaceLayout ?? null,
    equity_curve: matchedCurve,
  };
}

function writeCachedState(
  isDemo: boolean,
  data: StateResponse,
  session?: SessionInfo,
  equityCurve?: { range: CurveRange; benchmark: string; data: EquityCurveResponse } | null,
  workspaceLayout?: BootstrapResponse['workspace_layout']
) {
  if (typeof window === 'undefined' || typeof sessionStorage === 'undefined') return;
  // Strictly tab-ephemeral sessionStorage ONLY (never localStorage/disk); auto-clears on tab close & logout.
  const key = isDemo ? DEMO_SESSION_SNAPSHOT_KEY : OWNER_SESSION_SNAPSHOT_KEY;
  const otherKey = isDemo ? OWNER_SESSION_SNAPSHOT_KEY : DEMO_SESSION_SNAPSHOT_KEY;
  try {
    sessionStorage.removeItem(otherKey);
    const existing = readStoredSnapshot(isDemo);
    const payload: StoredSessionSnapshot = {
      savedAt: Date.now(),
      isDemo,
      session: session ?? existing?.session,
      data,
      workspaceLayout: workspaceLayout !== undefined ? workspaceLayout : existing?.workspaceLayout,
      equityCurve: equityCurve !== undefined ? equityCurve : existing?.equityCurve,
    };
    sessionStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

const bootstrapHydratedSessions = new WeakSet<SessionInfo>();
let lastBootstrapMode: SessionInfo['mode'] | null = null;

export function wasSessionHydratedByBootstrap(session: SessionInfo | undefined): boolean {
  return Boolean(session && bootstrapHydratedSessions.has(session));
}

export function clearCachedState() {
  lastBootstrapMode = null;
  clearCachedKlines();
  try {
    localStorage.removeItem(LEGACY_LOCAL_SNAPSHOT_KEY);
    sessionStorage.removeItem(DEMO_SESSION_SNAPSHOT_KEY);
    sessionStorage.removeItem(OWNER_SESSION_SNAPSHOT_KEY);
  } catch {
    // ignore storage errors
  }
}

function mergeSlimState(
  prev: StateResponse | undefined,
  next: StateResponse,
  isSlim: boolean
): StateResponse {
  if (!isSlim || !prev || prev.is_demo !== next.is_demo) return next;
  const prevPosBySym = new Map(
    (prev.portfolio?.positions ?? []).map((p) => [p.symbol.toUpperCase(), p])
  );
  const nextPositions = (next.portfolio?.positions ?? []).map((pos) => {
    const oldPos = prevPosBySym.get(pos.symbol.toUpperCase());
    if (!oldPos?.fund) return pos;
    const f = { ...(pos.fund ?? {}) };
    if (f.div_history === undefined && oldPos.fund.div_history !== undefined) f.div_history = oldPos.fund.div_history;
    if (f.holdings === undefined && oldPos.fund.holdings !== undefined) f.holdings = oldPos.fund.holdings;
    if (f.etf_dist === undefined && oldPos.fund.etf_dist !== undefined) f.etf_dist = oldPos.fund.etf_dist;
    if (f.splits === undefined && oldPos.fund.splits !== undefined) f.splits = oldPos.fund.splits;
    if (f.buybacks === undefined && oldPos.fund.buybacks !== undefined) f.buybacks = oldPos.fund.buybacks;
    if (f.plates === undefined && oldPos.fund.plates !== undefined) f.plates = oldPos.fund.plates;
    return { ...pos, fund: f };
  });
  const nextEvents =
    (next.events?.length ?? 0) < (prev.events?.length ?? 0) &&
    next.events?.[0]?.id &&
    prev.events?.[0]?.id === next.events[0].id
      ? prev.events
      : next.events;
  return {
    ...next,
    events: nextEvents,
    portfolio: {
      ...next.portfolio,
      positions: nextPositions,
    },
  };
}

export function useBootstrapQuery(enabled = true) {
  const qc = useQueryClient();
  const { curveRange, benchmark } = usePreferences();
  const effectiveBench = benchmark || 'SPY';
  return useQuery({
    queryKey: ['bootstrap'],
    enabled,
    staleTime: 30_000,
    retry: 1,
    placeholderData: () => readCachedBootstrap(curveRange, effectiveBench),
    queryFn: async () => {
      const prevSession = qc.getQueryData<SessionInfo>(['session']);
      const prevMode = prevSession?.mode ?? lastBootstrapMode;
      const storedIsDemo = readStoredSnapshot(false) ? false : readStoredSnapshot(true) ? true : null;
      const res = await api.bootstrap(true, curveRange, effectiveBench);
      const nextIsDemo = Boolean(res.session.is_demo || res.state?.is_demo);
      const modeChanged =
        (prevMode !== null && prevMode !== res.session.mode) ||
        (storedIsDemo !== null && storedIsDemo !== nextIsDemo);

      qc.setQueryData(['session'], res.session);
      if (res.session.mode === 'expired' || res.session.mode === 'anonymous') {
        clearCachedState();
        qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' && q.queryKey[0] !== 'bootstrap' });
        lastBootstrapMode = res.session.mode;
        return res;
      }
      // Clear stale opposite-mode caches BEFORE hydrating fresh bootstrap payloads.
      if (modeChanged) {
        clearCachedState();
        qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' && q.queryKey[0] !== 'bootstrap' });
      }
      lastBootstrapMode = res.session.mode;
      bootstrapHydratedSessions.add(res.session);

      const curveEntry =
        res.equity_curve && Array.isArray(res.equity_curve.rows)
          ? {
              range: (res.equity_curve.range || curveRange) as CurveRange,
              benchmark: res.equity_curve.benchmark || effectiveBench,
              data: res.equity_curve,
            }
          : null;
      if (res.state) {
        const isDemo = Boolean(res.session.is_demo || res.state.is_demo);
        const stateKey = ['state', isDemo ? 'demo' : 'live'] as const;
        const prev = qc.getQueryData<StateResponse>(stateKey);
        const merged = mergeSlimState(prev, res.state, true);
        writeCachedState(isDemo, merged, res.session, curveEntry, res.workspace_layout);
        qc.setQueryData(stateKey, merged);
      }
      if (curveEntry) {
        qc.setQueryData(['equity-curve', curveEntry.range, curveEntry.benchmark], curveEntry.data);
      }
      return res;
    },
  });
}

export function useSessionQuery(enabled = true) {
  return useQuery({
    queryKey: ['session'],
    enabled,
    queryFn: () => api.session(),
    staleTime: 30_000,
    retry: 1,
  });
}

export function useStateQuery(enabled = true, isDemo = false, sseConnected = false) {
  const qc = useQueryClient();
  const { refreshSec } = usePreferences();
  const stateKey = ['state', isDemo ? 'demo' : 'live'] as const;
  return useQuery({
    queryKey: stateKey,
    enabled,
    placeholderData: () => readCachedState(isDemo),
    queryFn: async () => {
      const prev = qc.getQueryData<StateResponse>(stateKey);
      const data = await api.state(true);
      if (Boolean(data.is_demo) !== isDemo) {
        // Cross-tab auth/mode drift (e.g. logged out in another tab while bootstrap still held stale placeholderData).
        // Do NOT poison this queryKey or sessionStorage with mismatched demo/live data; force bootstrap revalidation.
        try {
          sessionStorage.removeItem(isDemo ? DEMO_SESSION_SNAPSHOT_KEY : OWNER_SESSION_SNAPSHOT_KEY);
        } catch {
          // ignore storage errors
        }
        void qc.invalidateQueries({ queryKey: ['bootstrap'] });
        throw new Error('SESSION_MODE_MISMATCH');
      }
      const merged = mergeSlimState(prev, data, true);
      writeCachedState(isDemo, merged);
      return merged;
    },
    retry: (failureCount, error) =>
      error instanceof Error && error.message === 'SESSION_MODE_MISMATCH' ? false : failureCount < 1,
    refetchInterval: (query) => {
      if (query.state.errorUpdateCount > 0) {
        return Math.min(refreshSec * 1000 * Math.pow(2, query.state.errorUpdateCount), 120_000);
      }
      const sess = query.state.data?.status?.market_session;
      const isOffMarket = sess === 'closed' || sess === 'holiday';
      if (sseConnected) {
        // SSE actively pushes live ticks, batches, and sync_complete events;
        // keep only a gentle safety-net sync (3 min in demo/closed/holiday, 60s when market active)
        const safetySec = isDemo || isOffMarket ? 180 : Math.max(refreshSec, 60);
        return safetySec * 1000;
      }
      const effectiveSec = isOffMarket ? Math.max(refreshSec, 30) : refreshSec;
      return effectiveSec * 1000;
    },
    refetchIntervalInBackground: false,
    staleTime: 8_000,
  });
}

export function useEquityCurveQuery(range: CurveRange, benchmark = '', enabled = true) {
  const qc = useQueryClient();
  const normBench = benchmark || 'SPY';
  return useQuery({
    queryKey: ['equity-curve', range, normBench],
    enabled,
    placeholderData: (previousData) => {
      const boot = qc.getQueryData<BootstrapResponse>(['bootstrap']);
      const sess = boot?.session ?? qc.getQueryData<SessionInfo>(['session']);
      const snap = sess ? readStoredSnapshot(Boolean(sess.is_demo)) : readStoredSnapshot(false) ?? readStoredSnapshot(true);
      if (snap?.equityCurve && snap.equityCurve.range === range && snap.equityCurve.benchmark === normBench) {
        return snap.equityCurve.data;
      }
      return previousData;
    },
    queryFn: () => api.equityCurve(range, normBench),
    staleTime: 60_000,
  });
}

export function useXRayQuery(account = '', enabled = true) {
  return useQuery({
    queryKey: ['xray', account],
    enabled,
    queryFn: () => api.xray(account),
    staleTime: 5 * 60_000,
  });
}

export function useCalendarQuery(days = 14, enabled = true) {
  return useQuery({
    queryKey: ['calendar', days],
    enabled,
    queryFn: () => api.calendar(days, false),
    staleTime: 10 * 60_000,
  });
}

export function useMoversQuery(enabled = true) {
  return useQuery({
    queryKey: ['movers'],
    enabled,
    queryFn: () => api.movers(false),
    staleTime: 2 * 60_000,
  });
}

export function useKlinesQuery(
  symbol: string,
  ktype: number,
  enabled = true,
  extended = false,
  num = 0,
  endDate = '',
  sseConnected = false
) {
  const qc = useQueryClient();
  const isLongHorizon = ktype === 2 || ktype === 3 || ktype === 4 || ktype === 5 || ktype === 11;
  // When SSE live stream is active, last-bar ticks stream incrementally without full-history reloads;
  // relax background reconciliation interval to reduce bandwidth and server load.
  const pollMs = sseConnected
    ? isLongHorizon
      ? 120_000
      : 30_000
    : isLongHorizon
    ? 60_000
    : 15_000;
  return useQuery({
    queryKey: ['klines', symbol.toUpperCase(), ktype, extended ? 'ext' : 'reg', num > 0 ? num : 'all', endDate || 'latest'],
    enabled: enabled && Boolean(symbol),
    placeholderData: () => {
      if (endDate || !symbol) return undefined;
      const curSession = qc.getQueryData<SessionInfo>(['session']);
      if (!curSession) return undefined;
      return readCachedKlines(symbol, ktype, extended, Boolean(curSession.is_demo), num);
    },
    queryFn: async () => {
      const res = await api.klines(symbol, ktype, num, extended, endDate);
      const curSession = qc.getQueryData<SessionInfo>(['session']);
      if (!endDate && res?.bars?.length && curSession) {
        writeCachedKlines(res, extended, Boolean(curSession.is_demo));
      }
      return res;
    },
    staleTime: isLongHorizon ? 60_000 : 15_000,
    refetchInterval: !endDate ? pollMs : false,
    refetchIntervalInBackground: false,
  });
}

// Ledger Queries
export function useLedgerSummaryQuery(method: CostBasisMethod, account = 'ALL', days = 0, enabled = true) {
  return useQuery({
    queryKey: ['ledger-summary', method, account, days],
    enabled,
    queryFn: () => api.ledgerSummary(method, account, days),
    staleTime: 60_000,
  });
}

export function useLedgerTaxLotsQuery(method: CostBasisMethod, account = 'ALL', days = 0, enabled = true) {
  return useQuery({
    queryKey: ['ledger-tax-lots', method, account, days],
    enabled,
    queryFn: () => api.ledgerTaxLots(method, account, days),
    staleTime: 60_000,
  });
}

export function useLedgerTransactionsQuery(
  params: { type?: string; symbol?: string; account?: string; days?: number } = {},
  enabled = true
) {
  return useQuery({
    queryKey: ['ledger-transactions', params.type ?? 'ALL', params.symbol ?? '', params.account ?? 'ALL', params.days ?? 0],
    enabled,
    queryFn: () => api.ledgerTransactions(params),
    staleTime: 60_000,
  });
}

export function useLedgerDividendsQuery(account = 'ALL', enabled = true) {
  return useQuery({
    queryKey: ['ledger-dividends', account],
    enabled,
    queryFn: () => api.ledgerDividends(account),
    staleTime: 60_000,
  });
}

// Research Workbench Queries (Zero Options)
export function useResearchOverviewQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-overview', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: () => api.researchOverview(symbol, false),
    staleTime: 20_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
}

export function useResearchFinancialsQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-financials', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: () => api.researchFinancials(symbol, false),
    staleTime: 10 * 60_000,
  });
}

export function useResearchSmartMoneyQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-smart-money', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: () => api.researchSmartMoney(symbol, false),
    staleTime: 5 * 60_000,
  });
}

export function useResearchSignalsQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-signals', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: () => api.researchSignals(symbol, false),
    staleTime: 5 * 60_000,
  });
}

export function useResearchOrderBookQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-order-book', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: () => api.researchOrderBook(symbol),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    staleTime: 5_000,
  });
}

export function useResearchNewsQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-news', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: () => api.researchNews(symbol, false),
    staleTime: 3 * 60_000,
  });
}

export function useResearchExecutionsQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-executions', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: () => api.researchExecutions(symbol),
    staleTime: 60_000,
  });
}

// Radar & US Watchlist
export function useRadarFeedQuery(enabled = true) {
  return useQuery({
    queryKey: ['radar-feed'],
    enabled,
    queryFn: () => api.radarFeed(false),
    staleTime: 2 * 60_000,
  });
}

export function useUSWatchlistQuery(enabled = true) {
  return useQuery({
    queryKey: ['us-watchlist'],
    enabled,
    queryFn: () => api.usWatchlist(false),
    staleTime: 60_000,
  });
}

export function useSettingsQuery(enabled = true) {
  return useQuery({
    queryKey: ['settings'],
    enabled,
    queryFn: () => api.settings(),
    staleTime: 30_000,
  });
}

export function useTradeAccountsQuery(enabled: boolean) {
  return useQuery({
    queryKey: ['trade-accounts'],
    enabled,
    queryFn: () => api.tradeAccounts(false),
    staleTime: 15_000,
  });
}

export function useTradeOrdersQuery(days: number, enabled: boolean) {
  return useQuery({
    queryKey: ['trade-orders', days],
    enabled,
    queryFn: () => api.tradeOrders(days),
    staleTime: 8_000,
    refetchInterval: (query) => {
      const orders = query.state.data?.orders ?? [];
      const hasActive = orders.some((o) => ACTIVE_ORDER_STATUSES.has(o.status));
      return hasActive ? 8_000 : false;
    },
    refetchIntervalInBackground: false,
  });
}

export function useMetricsQuery(enabled = true) {
  return useQuery({
    queryKey: ['metrics'],
    enabled,
    queryFn: () => api.metrics(),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    staleTime: 5_000,
  });
}

export function useTaxHarvestQuery(stRate: number, ltRate: number, account = 'ALL', enabled = true) {
  return useQuery({
    queryKey: ['lab-tax-harvest', stRate, ltRate, account],
    enabled,
    queryFn: () => api.labTaxHarvest(stRate, ltRate, account),
    staleTime: 60_000,
  });
}

export function useStressTestQuery(account = 'ALL', enabled = true) {
  return useQuery({
    queryKey: ['lab-stress-test', account],
    enabled,
    queryFn: () => api.labStressTest(account),
    staleTime: 60_000,
  });
}

export function useBriefingQuery(account = 'ALL', enabled = true) {
  return useQuery({
    queryKey: ['lab-briefing', account],
    enabled,
    queryFn: () => api.labBriefing(false, account),
    staleTime: 60_000,
  });
}

export function useAlertsQuery(enabled = true) {
  return useQuery({
    queryKey: ['alerts'],
    enabled,
    queryFn: () => api.alertsList(),
    staleTime: 20_000,
  });
}

export function useInvalidatePortfolio() {
  const qc = useQueryClient();
  return useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['state'] });
    void qc.invalidateQueries({ queryKey: ['equity-curve'] });
    void qc.invalidateQueries({ queryKey: ['xray'] });
    void qc.invalidateQueries({ queryKey: ['research-executions'] });
    void qc.invalidateQueries({ queryKey: ['ledger-summary'] });
    void qc.invalidateQueries({ queryKey: ['ledger-tax-lots'] });
    void qc.invalidateQueries({ queryKey: ['ledger-transactions'] });
    void qc.invalidateQueries({ queryKey: ['ledger-dividends'] });
    void qc.invalidateQueries({ queryKey: ['trade-accounts'] });
    void qc.invalidateQueries({ queryKey: ['trade-orders'] });
    void qc.invalidateQueries({ queryKey: ['lab-tax-harvest'] });
    void qc.invalidateQueries({ queryKey: ['lab-stress-test'] });
    void qc.invalidateQueries({ queryKey: ['lab-briefing'] });
    void qc.invalidateQueries({ queryKey: ['alerts'] });
  }, [qc]);
}
