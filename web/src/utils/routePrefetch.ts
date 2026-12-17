import type { QueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { CostBasisMethod, CurveRange, SessionInfo } from '../types/api';
import { getKlinePrefetchPrefs, type BenchmarkSymbol, type KlineRange } from '../context/PreferencesContext';
import { writeCachedKlines } from './klineCache';
import { safeDecodeURIComponent } from './url';

// Route-level chunk loaders shared between React.lazy and eager/hover prefetching.

export const loadCockpitPage = () => import('../pages/CockpitPage');
export const loadPortfolioPage = () => import('../pages/PortfolioPage');
export const loadResearchPage = () => import('../pages/ResearchPage');
export const loadLedgerPage = () => import('../pages/LedgerPage');
export const loadRadarPage = () => import('../pages/RadarPage');
export const loadLabPage = () => import('../pages/LabPage');
export const loadAiConnectPage = () => import('../pages/AiConnectPage');
export const loadSettingsPage = () => import('../pages/SettingsPage');
export const loadLoginPage = () => import('../pages/LoginPage');
export const loadKlineChartsEngine = () => import('klinecharts');

export function isConstrainedNetwork(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as unknown as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!conn) return false;
  return Boolean(conn.saveData || conn.effectiveType === '2g' || conn.effectiveType === 'slow-2g');
}

export function prefetchKlineChartsChunk(): void {
  runOnce('klinecharts', loadKlineChartsEngine);
}

const prefetched = new Set<string>();
const hoverTimers = new Map<string, number>();

const KLINE_KTYPE_BY_RANGE: Record<KlineRange, number> = {
  intraday: 1,
  '1m': 1,
  '5m': 6,
  '15m': 7,
  '30m': 10,
  '60m': 8,
  day: 2,
  week: 3,
  month: 4,
  quarter: 11,
  year: 5,
};

const INTRADAY_KLINE_RANGES = new Set<KlineRange>(['intraday', '1m', '5m', '15m', '30m', '60m']);

export interface RoutePrefetchContext {
  qc: QueryClient;
  enabled: boolean;
  isDemo?: boolean;
  accountScope: string;
  curveRange: CurveRange;
  benchmark: BenchmarkSymbol;
  ledgerMethod: CostBasisMethod;
  klineRange?: KlineRange;
  klineExtendedHours?: boolean;
  canTrade: boolean;
  defaultSymbol: string;
}

function runOnce(key: string, loader: () => Promise<unknown>) {
  if (prefetched.has(key)) return;
  prefetched.add(key);
  void loader().catch(() => {
    prefetched.delete(key);
  });
}

export function prefetchRoute(path: string): void {
  if (!path) return;
  const p = path.split('?')[0].toLowerCase();
  if (
    p === '/' ||
    p === '/overview' ||
    p === '/me' ||
    p === '/me/' ||
    p.startsWith('/me/') ||
    p === '/m' ||
    p === '/m/' ||
    p.startsWith('/cockpit')
  ) {
    runOnce('cockpit', loadCockpitPage);
  } else if (p === '/positions' || p === '/holdings' || p.startsWith('/portfolio')) {
    runOnce('portfolio', loadPortfolioPage);
  } else if (p.startsWith('/research') || p.startsWith('/s/')) {
    runOnce('research', loadResearchPage);
    runOnce('klinecharts', loadKlineChartsEngine);
  } else if (p.startsWith('/ledger')) {
    runOnce('ledger', loadLedgerPage);
  } else if (p.startsWith('/radar') || p.startsWith('/insight')) {
    runOnce('radar', loadRadarPage);
  } else if (p.startsWith('/lab')) {
    runOnce('lab', loadLabPage);
  } else if (p.startsWith('/ai')) {
    runOnce('ai', loadAiConnectPage);
  } else if (p.startsWith('/settings')) {
    runOnce('settings', loadSettingsPage);
  } else if (p === '/login') {
    runOnce('login', loadLoginPage);
  }
}

export function prefetchRouteData(path: string, ctx?: RoutePrefetchContext | null): void {
  if (!path || !ctx || !ctx.enabled) return;
  const { qc, accountScope, curveRange, benchmark, ledgerMethod, klineRange, klineExtendedHours, canTrade, defaultSymbol } = ctx;
  const rawPath = path.split('?')[0];
  const p = rawPath.toLowerCase();
  const acctQuery = accountScope && accountScope !== 'ALL' ? accountScope : '';

  if (
    p === '/' ||
    p === '/overview' ||
    p === '/me' ||
    p === '/me/' ||
    p.startsWith('/me/') ||
    p === '/m' ||
    p === '/m/' ||
    p.startsWith('/cockpit')
  ) {
    const bench = benchmark || 'SPY';
    void qc.prefetchQuery({
      queryKey: ['equity-curve', curveRange, bench],
      queryFn: () => api.equityCurve(curveRange, bench),
      staleTime: 60_000,
    });
    void qc.prefetchQuery({
      queryKey: ['ledger-summary', ledgerMethod, accountScope, 0],
      queryFn: () => api.ledgerSummary(ledgerMethod, accountScope, 0),
      staleTime: 60_000,
    });
  } else if (p === '/positions' || p === '/holdings' || p.startsWith('/portfolio')) {
    void qc.prefetchQuery({
      queryKey: ['xray', acctQuery],
      queryFn: () => api.xray(acctQuery),
      staleTime: 5 * 60_000,
    });
    if (canTrade) {
      void qc.prefetchQuery({
        queryKey: ['trade-orders', 14],
        queryFn: () => api.tradeOrders(14),
        staleTime: 8_000,
      });
    }
  } else if (p.startsWith('/research') || p.startsWith('/s/')) {
    const rawSym = p.startsWith('/research/')
      ? rawPath.slice(10)
      : p.startsWith('/s/')
      ? rawPath.slice(3)
      : defaultSymbol;
    const sym = (safeDecodeURIComponent(rawSym, defaultSymbol) || defaultSymbol || 'NVDA').trim().toUpperCase();
    const liveKlinePrefs = getKlinePrefetchPrefs();
    const effRange = klineRange ?? liveKlinePrefs.klineRange;
    const effExtPref = klineExtendedHours ?? liveKlinePrefs.klineExtendedHours;
    const ktype = KLINE_KTYPE_BY_RANGE[effRange] ?? 2;
    const ext = INTRADAY_KLINE_RANGES.has(effRange) && effExtPref;
    const stage1Num = ktype === 2 ? 360 : ktype === 3 ? 160 : 0;
    const isLongHorizon = ktype === 2 || ktype === 3 || ktype === 4 || ktype === 5 || ktype === 11;

    void qc.prefetchQuery({
      queryKey: ['research-overview', sym],
      queryFn: () => api.researchOverview(sym, false),
      staleTime: 20_000,
    });
    void qc.prefetchQuery({
      queryKey: ['klines', sym, ktype, ext ? 'ext' : 'reg', stage1Num > 0 ? stage1Num : 'all', 'latest'],
      queryFn: async () => {
        const res = await api.klines(sym, ktype, stage1Num, ext, '');
        const sess = qc.getQueryData<SessionInfo>(['session']);
        const demoFlag = ctx.isDemo ?? sess?.is_demo;
        if (res?.bars?.length && demoFlag !== undefined) {
          writeCachedKlines(res, ext, Boolean(demoFlag));
        }
        return res;
      },
      staleTime: isLongHorizon ? 60_000 : 15_000,
    });
    void qc.prefetchQuery({
      queryKey: ['research-executions', sym],
      queryFn: () => api.researchExecutions(sym),
      staleTime: 60_000,
    });
  } else if (p.startsWith('/ledger')) {
    void qc.prefetchQuery({
      queryKey: ['ledger-summary', ledgerMethod, accountScope, 0],
      queryFn: () => api.ledgerSummary(ledgerMethod, accountScope, 0),
      staleTime: 60_000,
    });
    void qc.prefetchQuery({
      queryKey: ['ledger-dividends', accountScope],
      queryFn: () => api.ledgerDividends(accountScope),
      staleTime: 60_000,
    });
  } else if (p.startsWith('/radar') || p.startsWith('/insight')) {
    void qc.prefetchQuery({
      queryKey: ['movers'],
      queryFn: () => api.movers(false),
      staleTime: 2 * 60_000,
    });
    void qc.prefetchQuery({
      queryKey: ['radar-feed'],
      queryFn: () => api.radarFeed(false),
      staleTime: 2 * 60_000,
    });
    void qc.prefetchQuery({
      queryKey: ['us-watchlist'],
      queryFn: () => api.usWatchlist(false),
      staleTime: 60_000,
    });
  } else if (p.startsWith('/lab')) {
    void qc.prefetchQuery({
      queryKey: ['alerts'],
      queryFn: () => api.alertsList(),
      staleTime: 20_000,
    });
    void qc.prefetchQuery({
      queryKey: ['lab-tax-harvest', 35, 15, accountScope],
      queryFn: () => api.labTaxHarvest(35, 15, accountScope),
      staleTime: 60_000,
    });
  } else if (p.startsWith('/ai')) {
    void qc.prefetchQuery({
      queryKey: ['ai-overview', ctx.isDemo ? 'demo' : 'owner'],
      queryFn: () => api.aiOverview(),
      staleTime: 20_000,
    });
  } else if (p.startsWith('/settings')) {
    void qc.prefetchQuery({
      queryKey: ['settings'],
      queryFn: () => api.settings(),
      staleTime: 30_000,
    });
  }
}

export function prefetchRouteWithData(path: string, ctx?: RoutePrefetchContext | null): void {
  prefetchRoute(path);
  prefetchRouteData(path, ctx);
}

/**
 * Prefetches K-line bars for a specific symbol & timeframe (used on period button hover/touch
 * and background adjacent-period warming so switching 分时 / 日 / 周 / 月 / 5分 feels instant).
 */
export function prefetchSymbolKlineRange(
  qc: QueryClient,
  symbol: string,
  range: KlineRange,
  extendedHours: boolean,
  isDemo?: boolean
): void {
  const sym = symbol.trim().toUpperCase();
  if (!sym || isConstrainedNetwork()) return;
  const ktype = KLINE_KTYPE_BY_RANGE[range] ?? 2;
  const ext = INTRADAY_KLINE_RANGES.has(range) && extendedHours;
  const stage1Num = ktype === 2 ? 360 : ktype === 3 ? 160 : 0;
  const isLongHorizon = ktype === 2 || ktype === 3 || ktype === 4 || ktype === 5 || ktype === 11;
  void qc.prefetchQuery({
    queryKey: ['klines', sym, ktype, ext ? 'ext' : 'reg', stage1Num > 0 ? stage1Num : 'all', 'latest'],
    queryFn: async () => {
      const res = await api.klines(sym, ktype, stage1Num, ext, '');
      const sess = qc.getQueryData<SessionInfo>(['session']);
      const demoFlag = isDemo ?? sess?.is_demo;
      if (res?.bars?.length && demoFlag !== undefined) {
        writeCachedKlines(res, ext, Boolean(demoFlag));
      }
      return res;
    },
    staleTime: isLongHorizon ? 60_000 : 15_000,
  });
}

/**
 * Prefetches ResearchPage + klinecharts engine + K-line/overview APIs for a specific ticker
 * (used on stock row touchstart / hover intent so K-line opens almost instantaneously).
 */
export function prefetchSymbolResearch(symbol: string, ctx?: RoutePrefetchContext | null): void {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return;
  prefetchRouteWithData(`/research/${encodeURIComponent(clean)}`, ctx);
}

export function scheduleSymbolHoverPrefetch(
  symbol: string,
  ctx?: RoutePrefetchContext | null,
  delayMs = 90
): void {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return;
  scheduleHoverPrefetch(`/research/${encodeURIComponent(clean)}`, ctx, delayMs);
}

export function cancelSymbolHoverPrefetch(symbol: string): void {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return;
  cancelHoverPrefetch(`/research/${encodeURIComponent(clean)}`);
}

/**
 * Hover-intent prefetch: waits `delayMs` (default 80ms) before warming the target route's
 * code chunk + core API queries so casual mouse sweeps never trigger unnecessary network traffic.
 */
export function scheduleHoverPrefetch(path: string, ctx?: RoutePrefetchContext | null, delayMs = 80): void {
  if (!path || typeof window === 'undefined') return;
  cancelHoverPrefetch(path);
  const timer = window.setTimeout(() => {
    hoverTimers.delete(path);
    prefetchRouteWithData(path, ctx);
  }, delayMs);
  hoverTimers.set(path, timer);
}

export function cancelHoverPrefetch(path: string): void {
  if (!path || typeof window === 'undefined') return;
  const existing = hoverTimers.get(path);
  if (existing !== undefined) {
    window.clearTimeout(existing);
    hoverTimers.delete(path);
  }
}
