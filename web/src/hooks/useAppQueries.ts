import { useCallback } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, clearBootPrefetches, type BootstrapResponse } from '../api/client';
import { getQueryPrefs } from '../context/PreferencesContext';
import { aggregateKlineBars, clearCachedKlines, readCachedKlines, writeCachedKlines } from '../utils/klineCache';
import { clearSparklineMemoryCache, LOGO_CACHE_NAME } from '../utils/sessionCleanup';
import {
  ACTIVE_ORDER_STATUSES,
  type CostBasisMethod,
  type CurveRange,
  type EquityCurveResponse,
  type KlineResponse,
  type SessionInfo,
  type StateResponse,
} from '../types/api';

const LEGACY_LOCAL_SNAPSHOT_KEY = 'folio.snapshot.v4';
const DEMO_SESSION_SNAPSHOT_KEY = 'folio.demo.snapshot.v4';
const OWNER_SESSION_SNAPSHOT_KEY = 'folio.owner.snapshot.v4';
const DEMO_SNAPSHOT_TTL_MS = 15 * 60 * 1000;
const OWNER_SNAPSHOT_TTL_MS = 10 * 60 * 1000;
// Android native app stores snapshots in OS-sandboxed app-private no-backup storage (FBE-encrypted,
// cookie-verified, cleared immediately on logout/expiry) so cold opens paint instantly before network completes.
const ANDROID_NATIVE_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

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

const memSnapshots: { demo?: StoredSessionSnapshot; live?: StoredSessionSnapshot } = {};
const memSnapshotHydrated: { demo: boolean; live: boolean } = { demo: false, live: false };
let nativeSnapshotHydrated = false;
let nativeSnapshotEntry: StoredSessionSnapshot | null = null;
let pendingSnapWrite: { key: string; otherKey: string; payload: StoredSessionSnapshot } | null = null;
let snapFlushHandle: number | null = null;
let snapPagehideHooked = false;

function hasAndroidNativeSnapshotBridge(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.FolioApp?.getBootstrapSnapshot === 'function'
  );
}

function readNativeAndroidSnapshot(isDemo: boolean): StoredSessionSnapshot | undefined {
  if (!hasAndroidNativeSnapshotBridge()) return undefined;
  if (!nativeSnapshotHydrated) {
    nativeSnapshotHydrated = true;
    try {
      const raw = window.FolioApp?.getBootstrapSnapshot?.();
      if (raw && raw.trim().startsWith('{')) {
        const parsed = JSON.parse(raw) as StoredSessionSnapshot;
        if (
          parsed &&
          parsed.data &&
          parsed.session &&
          typeof parsed.savedAt === 'number' &&
          Date.now() - parsed.savedAt <= ANDROID_NATIVE_SNAPSHOT_TTL_MS
        ) {
          nativeSnapshotEntry = parsed;
        } else {
          window.FolioApp?.clearBootstrapSnapshot?.();
        }
      }
    } catch {
      nativeSnapshotEntry = null;
    }
  }
  const hit = nativeSnapshotEntry;
  if (!hit || Boolean(hit.isDemo) !== isDemo) return undefined;
  if (Date.now() - hit.savedAt > ANDROID_NATIVE_SNAPSHOT_TTL_MS) {
    nativeSnapshotEntry = null;
    try {
      window.FolioApp?.clearBootstrapSnapshot?.();
    } catch {
      // ignore bridge errors
    }
    return undefined;
  }
  return hit;
}

function buildInstantPreviewPayload(snap: StoredSessionSnapshot): string | null {
  const pf = snap.data?.portfolio;
  if (!pf) return null;
  const positions = Array.isArray(pf.positions) ? pf.positions : [];
  const topHoldings = [...positions]
    .sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0))
    .slice(0, 6)
    .map((p) => ({
      sym: p.symbol,
      name: p.cn_name || p.description || '',
      price: typeof p.last_price === 'number' && Number.isFinite(p.last_price) ? Number(p.last_price.toFixed(2)) : null,
      mv: typeof p.market_value === 'number' && Number.isFinite(p.market_value) ? Number(p.market_value.toFixed(2)) : 0,
      dayPct: typeof p.day_change_pct === 'number' && Number.isFinite(p.day_change_pct) ? Number(p.day_change_pct.toFixed(2)) : null,
      qty: p.quantity_text || (Number.isFinite(p.quantity) ? String(Number(p.quantity.toFixed(4))) : ''),
    }));

  const rawRows = snap.equityCurve?.data?.rows ?? [];
  const curveVals: number[] = [];
  for (const r of rawRows) {
    const v =
      typeof r.total === 'number' && Number.isFinite(r.total) && r.total > 0
        ? r.total
        : typeof r.market_value === 'number' && Number.isFinite(r.market_value) && r.market_value > 0
        ? r.market_value
        : null;
    if (v !== null) curveVals.push(v);
  }
  const maxSamples = 36;
  const sampled: number[] = [];
  if (curveVals.length >= 2) {
    if (curveVals.length <= maxSamples) {
      sampled.push(...curveVals);
    } else {
      for (let i = 0; i < maxSamples; i++) {
        const idx = Math.round((i * (curveVals.length - 1)) / (maxSamples - 1));
        sampled.push(curveVals[idx]);
      }
    }
  }
  let curvePoints: number[] = [];
  let curveUp = (pf.day_change ?? 0) >= 0;
  if (sampled.length >= 2) {
    const minV = Math.min(...sampled);
    const maxV = Math.max(...sampled);
    const span = maxV - minV;
    curvePoints = sampled.map((v) =>
      span > 1e-6 ? Number(((v - minV) / span).toFixed(3)) : 0.5
    );
    curveUp = sampled[sampled.length - 1] >= sampled[0];
  }

  return JSON.stringify({
    savedAt: snap.savedAt,
    isDemo: snap.isDemo,
    marketLabel: snap.data?.status?.market_label || '',
    totalAssets: Number.isFinite(pf.total_assets) ? Number(pf.total_assets.toFixed(2)) : 0,
    marketValue: Number.isFinite(pf.market_value) ? Number(pf.market_value.toFixed(2)) : 0,
    cash: Number.isFinite(pf.cash) ? Number(pf.cash.toFixed(2)) : 0,
    dayChange: Number.isFinite(pf.day_change) ? Number(pf.day_change.toFixed(2)) : 0,
    dayChangePct: typeof pf.day_change_pct === 'number' && Number.isFinite(pf.day_change_pct) ? Number(pf.day_change_pct.toFixed(2)) : null,
    unrealizedPl: typeof pf.unrealized_pl === 'number' && Number.isFinite(pf.unrealized_pl) ? Number(pf.unrealized_pl.toFixed(2)) : null,
    unrealizedPct: typeof pf.unrealized_pct === 'number' && Number.isFinite(pf.unrealized_pct) ? Number(pf.unrealized_pct.toFixed(2)) : null,
    positionCount: positions.length,
    curvePoints,
    curveUp,
    topHoldings,
  });
}

function flushPendingSnapshotWrite(): void {
  if (snapFlushHandle !== null && typeof window !== 'undefined') {
    window.clearTimeout(snapFlushHandle);
    snapFlushHandle = null;
  }
  const job = pendingSnapWrite;
  pendingSnapWrite = null;
  if (!job || typeof window === 'undefined') return;
  let serialized: string;
  try {
    serialized = JSON.stringify(job.payload);
  } catch {
    return;
  }
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.removeItem(job.otherKey);
      sessionStorage.setItem(job.key, serialized);
    } catch {
      // ignore storage quota errors
    }
  }
  if (typeof window.FolioApp?.saveBootstrapSnapshot === 'function' && job.payload.session && job.payload.data) {
    try {
      window.FolioApp.saveBootstrapSnapshot(serialized);
    } catch {
      // ignore Android bridge errors
    }
  }
  if (typeof window.FolioApp?.saveInstantPreview === 'function' && job.payload.session && job.payload.data) {
    try {
      const previewJson = buildInstantPreviewPayload(job.payload);
      if (previewJson) {
        window.FolioApp.saveInstantPreview(previewJson);
      }
    } catch {
      // ignore Android bridge errors
    }
  }
}

function readStoredSnapshot(isDemo: boolean): StoredSessionSnapshot | undefined {
  const slot = isDemo ? 'demo' : 'live';
  const ttl = isDemo ? DEMO_SNAPSHOT_TTL_MS : OWNER_SNAPSHOT_TTL_MS;
  const key = isDemo ? DEMO_SESSION_SNAPSHOT_KEY : OWNER_SESSION_SNAPSHOT_KEY;

  const mem = memSnapshots[slot];
  if (mem) {
    const effectiveTtl = hasAndroidNativeSnapshotBridge() ? ANDROID_NATIVE_SNAPSHOT_TTL_MS : ttl;
    if (Date.now() - mem.savedAt <= effectiveTtl) return mem;
    delete memSnapshots[slot];
    try {
      sessionStorage.removeItem(key);
    } catch {
      // ignore storage errors
    }
    return undefined;
  }
  if (!memSnapshotHydrated[slot]) {
    memSnapshotHydrated[slot] = true;
    if (typeof window !== 'undefined' && typeof sessionStorage !== 'undefined') {
      try {
        const raw = sessionStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw) as StoredSessionSnapshot;
          if (Boolean(parsed.isDemo) !== isDemo || !parsed.data || Date.now() - parsed.savedAt > ttl) {
            sessionStorage.removeItem(key);
          } else {
            memSnapshots[slot] = parsed;
            return parsed;
          }
        }
      } catch {
        // fall through to native Android snapshot check
      }
    }
  }

  const nativeHit = readNativeAndroidSnapshot(isDemo);
  if (nativeHit) {
    memSnapshots[slot] = nativeHit;
    return nativeHit;
  }
  return undefined;
}

function readCachedState(isDemo: boolean): StateResponse | undefined {
  return readStoredSnapshot(isDemo)?.data;
}

export function readCachedBootstrap(curveRange: CurveRange, benchmark: string): BootstrapResponse | undefined {
  // Prefer owner snapshot if present (tab-ephemeral sessionStorage on Web, OS-private no-backup file on Android App), else demo snapshot.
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
  // Web: strictly tab-ephemeral sessionStorage ONLY (never browser localStorage).
  // Android App: additionally mirrors into OS-private no-backup storage via window.FolioApp bridge.
  const slot = isDemo ? 'demo' : 'live';
  const otherSlot = isDemo ? 'live' : 'demo';
  const key = isDemo ? DEMO_SESSION_SNAPSHOT_KEY : OWNER_SESSION_SNAPSHOT_KEY;
  const otherKey = isDemo ? OWNER_SESSION_SNAPSHOT_KEY : DEMO_SESSION_SNAPSHOT_KEY;
  const existing = readStoredSnapshot(isDemo);
  const payload: StoredSessionSnapshot = {
    savedAt: Date.now(),
    isDemo,
    session: session ?? existing?.session,
    data,
    workspaceLayout: workspaceLayout !== undefined ? workspaceLayout : existing?.workspaceLayout,
    equityCurve: equityCurve !== undefined ? equityCurve : existing?.equityCurve,
  };
  memSnapshots[slot] = payload;
  memSnapshotHydrated[slot] = true;
  delete memSnapshots[otherSlot];
  memSnapshotHydrated[otherSlot] = true;
  if (hasAndroidNativeSnapshotBridge() && payload.session) {
    nativeSnapshotHydrated = true;
    nativeSnapshotEntry = payload;
  }
  pendingSnapWrite = { key, otherKey, payload };

  if (!snapPagehideHooked) {
    snapPagehideHooked = true;
    window.addEventListener('pagehide', flushPendingSnapshotWrite);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPendingSnapshotWrite();
      }
    });
  }
  if (snapFlushHandle === null) {
    snapFlushHandle = window.setTimeout(flushPendingSnapshotWrite, 180);
  }
}

const bootstrapHydratedSessions = new WeakSet<SessionInfo>();
let lastBootstrapMode: SessionInfo['mode'] | null = null;

export function wasSessionHydratedByBootstrap(session: SessionInfo | undefined): boolean {
  return Boolean(session && bootstrapHydratedSessions.has(session));
}

export function clearCachedState() {
  lastBootstrapMode = null;
  pendingSnapWrite = null;
  if (snapFlushHandle !== null && typeof window !== 'undefined') {
    window.clearTimeout(snapFlushHandle);
    snapFlushHandle = null;
  }
  delete memSnapshots.demo;
  delete memSnapshots.live;
  memSnapshotHydrated.demo = false;
  memSnapshotHydrated.live = false;
  nativeSnapshotHydrated = false;
  nativeSnapshotEntry = null;
  clearCachedKlines();
  clearSparklineMemoryCache();
  clearBootPrefetches();
  if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
    void caches.delete(LOGO_CACHE_NAME).catch(() => {});
  }
  try {
    window.FolioApp?.clearBootstrapSnapshot?.();
  } catch {
    // ignore Android bridge errors
  }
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
  return useQuery<BootstrapResponse>({
    queryKey: ['bootstrap'],
    enabled,
    staleTime: 30_000,
    retry: (failureCount) =>
      typeof navigator !== 'undefined' && navigator.onLine === false ? false : failureCount < 1,
    placeholderData: () => {
      const { curveRange, benchmark } = getQueryPrefs();
      return readCachedBootstrap(curveRange, benchmark || 'SPY');
    },
    queryFn: async ({ signal }) => {
      const { curveRange, benchmark } = getQueryPrefs();
      const effectiveBench = benchmark || 'SPY';
      const prevSession = qc.getQueryData<SessionInfo>(['session']);
      const prevMode = prevSession?.mode ?? lastBootstrapMode;
      const storedIsDemo = readStoredSnapshot(false) ? false : readStoredSnapshot(true) ? true : null;
      const res = await api.bootstrap(true, curveRange, effectiveBench, signal);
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
    queryFn: ({ signal }) => api.session(signal),
    staleTime: 30_000,
    retry: 1,
  });
}

export function useStateQuery(enabled = true, isDemo = false, sseConnected = false) {
  const qc = useQueryClient();
  const stateKey = ['state', isDemo ? 'demo' : 'live'] as const;
  return useQuery<StateResponse>({
    queryKey: stateKey,
    enabled,
    placeholderData: () => readCachedState(isDemo),
    queryFn: async ({ signal }) => {
      const prev = qc.getQueryData<StateResponse>(stateKey);
      const data = await api.state(true, signal);
      if (Boolean(data.is_demo) !== isDemo) {
        // Cross-tab auth/mode drift (e.g. logged out in another tab while bootstrap still held stale placeholderData).
        // Do NOT poison this queryKey or sessionStorage with mismatched demo/live data; force bootstrap revalidation.
        delete memSnapshots[isDemo ? 'demo' : 'live'];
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
      const { refreshSec } = getQueryPrefs();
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
  return useQuery<EquityCurveResponse>({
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
    queryFn: ({ signal }) => api.equityCurve(range, normBench, signal),
    staleTime: 60_000,
  });
}

export function useXRayQuery(account = '', enabled = true) {
  return useQuery({
    queryKey: ['xray', account],
    enabled,
    queryFn: ({ signal }) => api.xray(account, signal),
    staleTime: 5 * 60_000,
  });
}

export function useCalendarQuery(days = 14, enabled = true) {
  return useQuery({
    queryKey: ['calendar', days],
    enabled,
    queryFn: ({ signal }) => api.calendar(days, false, signal),
    staleTime: 10 * 60_000,
  });
}

export function useMoversQuery(enabled = true) {
  return useQuery({
    queryKey: ['movers'],
    enabled,
    queryFn: ({ signal }) => api.movers(false, signal),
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
  sseConnected = false,
  isOffMarket = false
) {
  const qc = useQueryClient();
  const isLongHorizon = ktype === 2 || ktype === 3 || ktype === 4 || ktype === 5 || ktype === 11;
  // When SSE live stream is active, last-bar ticks stream incrementally without full-history reloads;
  // relax background reconciliation interval to reduce bandwidth and server load, and pause when off-market.
  const pollMs: number | false = isOffMarket
    ? false
    : sseConnected
    ? isLongHorizon
      ? 120_000
      : 30_000
    : isLongHorizon
    ? 60_000
    : 15_000;
  return useQuery<KlineResponse>({
    queryKey: ['klines', symbol.toUpperCase(), ktype, extended ? 'ext' : 'reg', num > 0 ? num : 'all', endDate || 'latest'],
    enabled: enabled && Boolean(symbol),
    placeholderData: () => {
      if (endDate || !symbol) return undefined;
      const curSession =
        qc.getQueryData<SessionInfo>(['session']) ??
        qc.getQueryData<BootstrapResponse>(['bootstrap'])?.session ??
        readStoredSnapshot(false)?.session ??
        readStoredSnapshot(true)?.session;
      if (!curSession) return undefined;
      const isDemo = Boolean(curSession.is_demo);
      const direct = readCachedKlines(symbol, ktype, extended, isDemo, num);
      if (direct) return direct;

      const symUpper = symbol.trim().toUpperCase();
      // Instant client-side derivation for 周(3)/月(4)/季(11)/年(5) from warm daily bars (0ms period switch)
      if (ktype === 3 || ktype === 4 || ktype === 11 || ktype === 5) {
        const dailySrc =
          qc.getQueryData<KlineResponse>(['klines', symUpper, 2, 'reg', 'all', 'latest']) ??
          qc.getQueryData<KlineResponse>(['klines', symUpper, 2, 'reg', 360, 'latest']) ??
          readCachedKlines(symUpper, 2, false, isDemo, 0, false);
        if (dailySrc?.bars && dailySrc.bars.length >= 2) {
          const derived = aggregateKlineBars(dailySrc.bars, ktype);
          if (derived.length > 0) {
            return {
              symbol: symUpper,
              ktype,
              source: dailySrc.source,
              bars: num > 0 && derived.length > num ? derived.slice(derived.length - num) : derived,
            };
          }
        }
      }
      // Instant client-side derivation for 5m(6)/15m(7)/30m(10)/60m(8) from warm 1m bars while 10-day series loads
      if (ktype === 6 || ktype === 7 || ktype === 10 || ktype === 8) {
        const extTag = extended ? 'ext' : 'reg';
        const intraSrc =
          qc.getQueryData<KlineResponse>(['klines', symUpper, 1, extTag, 'all', 'latest']) ??
          readCachedKlines(symUpper, 1, extended, isDemo, 0, false);
        if (intraSrc?.bars && intraSrc.bars.length >= 2) {
          const derived = aggregateKlineBars(intraSrc.bars, ktype);
          if (derived.length > 0) {
            return {
              symbol: symUpper,
              ktype,
              source: intraSrc.source,
              bars: num > 0 && derived.length > num ? derived.slice(derived.length - num) : derived,
            };
          }
        }
      }
      return undefined;
    },
    queryFn: async ({ signal }) => {
      const res = await api.klines(symbol, ktype, num, extended, endDate, signal);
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
    queryFn: ({ signal }) => api.ledgerSummary(method, account, days, signal),
    staleTime: 60_000,
  });
}

export function useLedgerTaxLotsQuery(method: CostBasisMethod, account = 'ALL', days = 0, enabled = true) {
  return useQuery({
    queryKey: ['ledger-tax-lots', method, account, days],
    enabled,
    queryFn: ({ signal }) => api.ledgerTaxLots(method, account, days, signal),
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
    queryFn: ({ signal }) => api.ledgerTransactions(params, signal),
    staleTime: 60_000,
  });
}

export function useLedgerDividendsQuery(account = 'ALL', enabled = true) {
  return useQuery({
    queryKey: ['ledger-dividends', account],
    enabled,
    queryFn: ({ signal }) => api.ledgerDividends(account, signal),
    staleTime: 60_000,
  });
}

// Research Workbench Queries (Zero Options)
export function useResearchOverviewQuery(symbol: string, enabled = true, isOffMarket = false) {
  return useQuery({
    queryKey: ['research-overview', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: ({ signal }) => api.researchOverview(symbol, false, signal),
    staleTime: 20_000,
    refetchInterval: isOffMarket ? 120_000 : 30_000,
    refetchIntervalInBackground: false,
  });
}

export function useResearchFinancialsQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-financials', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: ({ signal }) => api.researchFinancials(symbol, false, signal),
    staleTime: 10 * 60_000,
  });
}

export function useResearchSmartMoneyQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-smart-money', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: ({ signal }) => api.researchSmartMoney(symbol, false, signal),
    staleTime: 5 * 60_000,
  });
}

export function useResearchSignalsQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-signals', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: ({ signal }) => api.researchSignals(symbol, false, signal),
    staleTime: 5 * 60_000,
  });
}

export function useResearchOrderBookQuery(symbol: string, enabled = true, isOffMarket = false) {
  return useQuery({
    queryKey: ['research-order-book', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: ({ signal }) => api.researchOrderBook(symbol, signal),
    refetchInterval: isOffMarket ? false : 10_000,
    refetchIntervalInBackground: false,
    staleTime: 5_000,
  });
}

export function useResearchNewsQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-news', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: ({ signal }) => api.researchNews(symbol, false, signal),
    staleTime: 3 * 60_000,
  });
}

export function useResearchExecutionsQuery(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ['research-executions', symbol.toUpperCase()],
    enabled: enabled && Boolean(symbol),
    queryFn: ({ signal }) => api.researchExecutions(symbol, signal),
    staleTime: 60_000,
  });
}

// Radar & US Watchlist
export function useRadarFeedQuery(enabled = true) {
  return useQuery({
    queryKey: ['radar-feed'],
    enabled,
    queryFn: ({ signal }) => api.radarFeed(false, signal),
    staleTime: 2 * 60_000,
  });
}

export function useUSWatchlistQuery(enabled = true) {
  return useQuery({
    queryKey: ['us-watchlist'],
    enabled,
    queryFn: ({ signal }) => api.usWatchlist(false, signal),
    staleTime: 60_000,
  });
}

export function useSettingsQuery(enabled = true) {
  return useQuery({
    queryKey: ['settings'],
    enabled,
    queryFn: ({ signal }) => api.settings(signal),
    staleTime: 30_000,
  });
}

export function useTradeAccountsQuery(enabled: boolean) {
  return useQuery({
    queryKey: ['trade-accounts'],
    enabled,
    queryFn: ({ signal }) => api.tradeAccounts(false, signal),
    staleTime: 15_000,
  });
}

export function useTradeOrdersQuery(days: number, enabled: boolean) {
  return useQuery({
    queryKey: ['trade-orders', days],
    enabled,
    queryFn: ({ signal }) => api.tradeOrders(days, '', '', signal),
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
    queryFn: ({ signal }) => api.metrics(signal),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    staleTime: 5_000,
  });
}

export function useTaxHarvestQuery(stRate: number, ltRate: number, account = 'ALL', enabled = true) {
  return useQuery({
    queryKey: ['lab-tax-harvest', stRate, ltRate, account],
    enabled,
    queryFn: ({ signal }) => api.labTaxHarvest(stRate, ltRate, account, signal),
    staleTime: 60_000,
  });
}

export function useStressTestQuery(account = 'ALL', enabled = true) {
  return useQuery({
    queryKey: ['lab-stress-test', account],
    enabled,
    queryFn: ({ signal }) => api.labStressTest(account, signal),
    staleTime: 60_000,
  });
}

export function useBriefingQuery(account = 'ALL', enabled = true) {
  return useQuery({
    queryKey: ['lab-briefing', account],
    enabled,
    queryFn: ({ signal }) => api.labBriefing(false, account, signal),
    staleTime: 60_000,
  });
}

export function useAlertsQuery(enabled = true) {
  return useQuery({
    queryKey: ['alerts'],
    enabled,
    queryFn: ({ signal }) => api.alertsList(signal),
    staleTime: 20_000,
  });
}

const lastPortfolioInvalidateByQC = new WeakMap<QueryClient, number>();

export function invalidatePortfolioQueries(qc: QueryClient, force = false): void {
  const now = Date.now();
  const prev = lastPortfolioInvalidateByQC.get(qc) ?? 0;
  if (!force && now - prev < 500) return;
  lastPortfolioInvalidateByQC.set(qc, now);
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
}

export function useInvalidatePortfolio() {
  const qc = useQueryClient();
  return useCallback(() => {
    // Explicit user-triggered mutations (trades, sync, CSV import, settings) must never be dropped by SSE throttling.
    invalidatePortfolioQueries(qc, true);
  }, [qc]);
}
