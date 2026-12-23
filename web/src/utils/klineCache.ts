import type { KlineBar, KlineResponse } from '../types/api';

const LEGACY_KLINE_CACHE_KEY = 'folio.klineCache.v1';
const KLINE_INDEX_KEY = 'folio.klineCache.idx.v2';
const KLINE_ITEM_PREFIX = 'folio.klineCache.item.v2.';
export const KLINE_CACHE_MAX_ENTRIES = 48;
const MAX_CACHE_ENTRIES = KLINE_CACHE_MAX_ENTRIES;
const MAX_BARS_PER_ENTRY = 360;
const LONG_HORIZON_KTYPES = new Set([2, 3, 4, 5, 11]);
const LONG_HORIZON_TTL_MS = 24 * 60 * 60 * 1000; // 24h for daily/weekly/monthly/quarterly/yearly
const INTRADAY_TTL_MS = 45 * 60 * 1000; // 45m for intraday

interface StoredKlineEntry {
  key: string;
  symbol: string;
  ktype: number;
  extended: boolean;
  isDemo: boolean;
  source: string;
  bars: KlineBar[];
  savedAt: number;
}

interface KlineIndexItem {
  key: string;
  ktype: number;
  savedAt: number;
}

const memCache = new Map<string, StoredKlineEntry>();
let indexOrder: KlineIndexItem[] = [];
let indexLoaded = false;

const dirtyKeys = new Set<string>();
const deletedKeys = new Set<string>();
let indexDirty = false;
let flushHandle: number | null = null;
let flushViaIdle = false;
let pagehideHooked = false;

function buildKey(symbol: string, ktype: number, extended: boolean, isDemo: boolean): string {
  return `${isDemo ? 'd' : 'l'}:${symbol.trim().toUpperCase()}:${ktype}:${extended ? '1' : '0'}`;
}

function itemStorageKey(key: string): string {
  return KLINE_ITEM_PREFIX + key;
}

function entryTtlMs(ktype: number): number {
  return LONG_HORIZON_KTYPES.has(ktype) ? LONG_HORIZON_TTL_MS : INTRADAY_TTL_MS;
}

function periodBucketKey(tsSec: number, ktype: number): number {
  if (!LONG_HORIZON_KTYPES.has(ktype) || !Number.isFinite(tsSec) || tsSec <= 0) {
    return tsSec;
  }
  if (ktype === 2) {
    return Math.floor(tsSec / 86400);
  }
  const d = new Date(tsSec * 1000);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  if (ktype === 4) {
    return y * 12 + m;
  }
  if (ktype === 11) {
    return y * 4 + Math.floor(m / 3);
  }
  if (ktype === 5) {
    return y;
  }
  // ktype === 3 (weekly): UTC ISO week
  const dayNum = (d.getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
  const thu = new Date(Date.UTC(y, m, d.getUTCDate() - dayNum + 3));
  const firstThu = new Date(Date.UTC(thu.getUTCFullYear(), 0, 4));
  const firstDayNum = (firstThu.getUTCDay() + 6) % 7;
  const week1Mon = Date.UTC(thu.getUTCFullYear(), 0, 4 - firstDayNum);
  const isoWeek = 1 + Math.round((thu.getTime() - week1Mon) / (7 * 86400 * 1000));
  return thu.getUTCFullYear() * 100 + isoWeek;
}

/**
 * Collapses duplicate bars falling in the same UTC calendar period (day/week/month/quarter/year),
 * preserving the later (settled) bar. Returns the original array reference when already clean.
 */
export function deduplicateBarsByPeriod(bars: KlineBar[], ktype: number): KlineBar[] {
  if (!LONG_HORIZON_KTYPES.has(ktype) || bars.length <= 1) {
    return bars;
  }
  let hasDup = false;
  let prevBucket = periodBucketKey(bars[0].t, ktype);
  for (let i = 1; i < bars.length; i++) {
    const bucket = periodBucketKey(bars[i].t, ktype);
    if (bucket === prevBucket || bars[i].t < bars[i - 1].t) {
      hasDup = true;
      break;
    }
    prevBucket = bucket;
  }
  if (!hasDup) {
    return bars;
  }
  const sorted = [...bars].sort((a, b) => a.t - b.t);
  const out: KlineBar[] = [];
  let lastBucket = NaN;
  for (let i = 0; i < sorted.length; i++) {
    const bar = sorted[i];
    const bucket = periodBucketKey(bar.t, ktype);
    if (out.length > 0 && bucket === lastBucket) {
      out[out.length - 1] = bar;
    } else {
      out.push(bar);
      lastBucket = bucket;
    }
  }
  return out;
}

const INTRADAY_BUCKET_SECONDS: Record<number, number> = {
  6: 300,  // 5m
  7: 900,  // 15m
  10: 1800, // 30m
  8: 3600, // 60m
};

/**
 * Derives higher-timeframe OHLCV bars locally in <1ms from already-loaded daily (ktype=2 -> 3/4/11/5)
 * or 1-minute (ktype=1 -> 6/7/10/8) bars so period switches paint immediately with zero skeleton flash.
 */
export function aggregateKlineBars(bars: KlineBar[], targetKType: number): KlineBar[] {
  if (!Array.isArray(bars) || bars.length === 0) return [];
  const isLongTarget = targetKType === 3 || targetKType === 4 || targetKType === 11 || targetKType === 5;
  const intraStepSec = INTRADAY_BUCKET_SECONDS[targetKType];
  if (!isLongTarget && !intraStepSec) {
    return bars;
  }
  const out: KlineBar[] = [];
  let curBucket = NaN;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b || !Number.isFinite(b.t) || b.t <= 0 || !Number.isFinite(b.c) || b.c <= 0) {
      continue;
    }
    const bucket = isLongTarget
      ? periodBucketKey(b.t, targetKType)
      : targetKType === 8
      ? Math.floor((b.t - 1800) / intraStepSec)
      : Math.floor(b.t / intraStepSec);
    const safeOpen = Number.isFinite(b.o) && b.o > 0 ? b.o : b.c;
    const safeHigh = Number.isFinite(b.h) && b.h > 0 ? Math.max(b.h, safeOpen, b.c) : Math.max(safeOpen, b.c);
    const safeLow = Number.isFinite(b.l) && b.l > 0 ? Math.min(b.l, safeOpen, b.c) : Math.min(safeOpen, b.c);
    if (out.length === 0 || bucket !== curBucket) {
      out.push({
        t: isLongTarget || targetKType === 8 ? b.t : bucket * intraStepSec,
        o: safeOpen,
        h: safeHigh,
        l: safeLow,
        c: b.c,
        v: b.v ?? 0,
      });
      curBucket = bucket;
      continue;
    }
    const last = out[out.length - 1];
    if (safeHigh > last.h) last.h = safeHigh;
    if (safeLow > 0 && (last.l <= 0 || safeLow < last.l)) last.l = safeLow;
    last.c = b.c;
    last.v = (last.v ?? 0) + (b.v ?? 0);
  }
  return out;
}

function hasStorage(): boolean {
  return typeof window !== 'undefined' && typeof localStorage !== 'undefined';
}

function ensurePagehideFlush(): void {
  if (pagehideHooked || typeof window === 'undefined') return;
  pagehideHooked = true;
  window.addEventListener('pagehide', flushPendingPersist);
}

function cancelScheduledFlush(): void {
  if (flushHandle === null || typeof window === 'undefined') return;
  const w = window as unknown as { cancelIdleCallback?: (id: number) => void };
  if (flushViaIdle && typeof w.cancelIdleCallback === 'function') {
    w.cancelIdleCallback(flushHandle);
  } else {
    window.clearTimeout(flushHandle);
  }
  flushHandle = null;
  flushViaIdle = false;
}

function ensureIndexLoaded(): void {
  if (indexLoaded) return;
  indexLoaded = true;
  if (!hasStorage()) return;

  try {
    // Clean up legacy monolithic v1 blob once to reclaim ~1MB quota immediately.
    if (localStorage.getItem(LEGACY_KLINE_CACHE_KEY) !== null) {
      localStorage.removeItem(LEGACY_KLINE_CACHE_KEY);
    }
    const raw = localStorage.getItem(KLINE_INDEX_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    const valid: KlineIndexItem[] = [];
    for (const item of parsed) {
      if (
        !item ||
        typeof item.key !== 'string' ||
        typeof item.ktype !== 'number' ||
        typeof item.savedAt !== 'number'
      ) {
        continue;
      }
      if (now - item.savedAt > entryTtlMs(item.ktype)) {
        deletedKeys.add(item.key);
        indexDirty = true;
        continue;
      }
      valid.push({ key: item.key, ktype: item.ktype, savedAt: item.savedAt });
    }
    if (valid.length > MAX_CACHE_ENTRIES) {
      const dropped = valid.slice(0, valid.length - MAX_CACHE_ENTRIES);
      for (const d of dropped) {
        deletedKeys.add(d.key);
      }
      indexOrder = valid.slice(-MAX_CACHE_ENTRIES);
      indexDirty = true;
    } else {
      indexOrder = valid;
    }
    if (indexDirty) {
      schedulePersist();
    }
  } catch {
    indexOrder = [];
  }
}

function loadEntryFromStorage(key: string): StoredKlineEntry | undefined {
  if (!hasStorage()) return undefined;
  try {
    const raw = localStorage.getItem(itemStorageKey(key));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as StoredKlineEntry | null;
    if (
      !parsed ||
      typeof parsed.key !== 'string' ||
      typeof parsed.symbol !== 'string' ||
      typeof parsed.ktype !== 'number' ||
      typeof parsed.savedAt !== 'number' ||
      !Array.isArray(parsed.bars) ||
      parsed.bars.length === 0
    ) {
      localStorage.removeItem(itemStorageKey(key));
      return undefined;
    }
    if (Date.now() - parsed.savedAt > entryTtlMs(parsed.ktype)) {
      localStorage.removeItem(itemStorageKey(key));
      return undefined;
    }
    const deduped = deduplicateBarsByPeriod(parsed.bars, parsed.ktype);
    if (deduped !== parsed.bars) {
      parsed.bars = deduped;
      dirtyKeys.add(key);
      schedulePersist();
    }
    return parsed;
  } catch {
    return undefined;
  }
}

function touchIndex(key: string, ktype: number, savedAt: number): void {
  const last = indexOrder[indexOrder.length - 1];
  if (last && last.key === key && last.ktype === ktype && last.savedAt === savedAt) {
    return;
  }
  const next = indexOrder.filter((it) => it.key !== key);
  next.push({ key, ktype, savedAt });
  while (next.length > MAX_CACHE_ENTRIES) {
    const evicted = next.shift();
    if (evicted) {
      memCache.delete(evicted.key);
      dirtyKeys.delete(evicted.key);
      deletedKeys.add(evicted.key);
    }
  }
  indexOrder = next;
  indexDirty = true;
}

function removeFromIndex(key: string): void {
  const before = indexOrder.length;
  indexOrder = indexOrder.filter((it) => it.key !== key);
  if (indexOrder.length !== before) {
    indexDirty = true;
  }
  dirtyKeys.delete(key);
  deletedKeys.add(key);
}

/**
 * Flushes only the changed per-symbol K-line shard(s) and tiny LRU index to localStorage.
 * Writing one ~15KB entry instead of re-serializing all 16 entries (~1MB) avoids main-thread jank.
 */
export function flushPendingPersist(): void {
  cancelScheduledFlush();
  if (!hasStorage()) {
    dirtyKeys.clear();
    deletedKeys.clear();
    indexDirty = false;
    return;
  }
  if (dirtyKeys.size === 0 && deletedKeys.size === 0 && !indexDirty) {
    return;
  }

  for (const key of deletedKeys) {
    try {
      localStorage.removeItem(itemStorageKey(key));
    } catch {
      // ignore storage errors
    }
  }
  deletedKeys.clear();

  const keysToWrite = Array.from(dirtyKeys);
  dirtyKeys.clear();
  for (const key of keysToWrite) {
    const entry = memCache.get(key);
    if (!entry) continue;
    const serialized = JSON.stringify(entry);
    try {
      localStorage.setItem(itemStorageKey(key), serialized);
    } catch {
      // Quota exceeded: evict oldest half of other shards and retry once without dropping `key`
      try {
        const others = indexOrder.filter((it) => it.key !== key);
        const dropCount = Math.max(1, Math.floor(others.length / 2));
        const droppedSet = new Set(others.slice(0, dropCount).map((d) => d.key));
        for (const dKey of droppedSet) {
          memCache.delete(dKey);
          localStorage.removeItem(itemStorageKey(dKey));
        }
        indexOrder = indexOrder.filter((it) => !droppedSet.has(it.key));
        indexDirty = true;
        localStorage.setItem(itemStorageKey(key), serialized);
      } catch {
        // ignore unrecoverable storage quota errors
      }
    }
  }

  if (indexDirty) {
    indexDirty = false;
    try {
      if (indexOrder.length === 0) {
        localStorage.removeItem(KLINE_INDEX_KEY);
      } else {
        localStorage.setItem(KLINE_INDEX_KEY, JSON.stringify(indexOrder));
      }
    } catch {
      // ignore storage quota errors
    }
  }
}

function schedulePersist(): void {
  if (!hasStorage()) return;
  ensurePagehideFlush();
  if (flushHandle !== null) return;
  const w = window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof w.requestIdleCallback === 'function') {
    flushViaIdle = true;
    flushHandle = w.requestIdleCallback(() => {
      flushHandle = null;
      flushViaIdle = false;
      flushPendingPersist();
    }, { timeout: 600 });
  } else {
    flushViaIdle = false;
    flushHandle = window.setTimeout(() => {
      flushHandle = null;
      flushPendingPersist();
    }, 60);
  }
}

/**
 * Reads public OHLCV K-line bars from the bounded per-symbol sharded SWR cache for 0ms first-frame paint.
 * Lazy-hydrates ONLY the requested symbol key from localStorage (never parses all 16 entries on boot).
 * Strictly partitioned by `isDemo` so synthetic demo candles never mix with live market data.
 */
export function readCachedKlines(
  symbol: string,
  ktype: number,
  extended: boolean,
  isDemo: boolean,
  num = 0,
  touch = true
): KlineResponse | undefined {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return undefined;
  ensureIndexLoaded();
  const key = buildKey(sym, ktype, extended, isDemo);

  let hit = memCache.get(key);
  if (!hit) {
    // Only touch localStorage if the lightweight index knows about this shard
    const idxMatch = indexOrder.find((it) => it.key === key);
    if (!idxMatch) return undefined;
    hit = loadEntryFromStorage(key);
    if (!hit) {
      removeFromIndex(key);
      schedulePersist();
      return undefined;
    }
    memCache.set(key, hit);
  }

  if (Date.now() - hit.savedAt > entryTtlMs(hit.ktype)) {
    memCache.delete(key);
    removeFromIndex(key);
    schedulePersist();
    return undefined;
  }

  if (touch) {
    // Refresh LRU recency in memory & index
    memCache.delete(key);
    memCache.set(key, hit);
    touchIndex(key, hit.ktype, hit.savedAt);
  }

  const bars = num > 0 && hit.bars.length > num ? hit.bars.slice(hit.bars.length - num) : hit.bars;
  return {
    symbol: hit.symbol,
    ktype: hit.ktype,
    source: hit.source,
    bars,
  };
}

/**
 * Persists a bounded recent slice of public OHLCV K-line bars (capped at 360 bars, max 16 LRU shards)
 * with non-blocking idle persistence for instant repeat/cold-start chart rendering across Web, PWA,
 * and Android WebView sessions.
 */
export function writeCachedKlines(
  res: KlineResponse | undefined,
  extended: boolean,
  isDemo: boolean
): void {
  if (!res || !res.symbol || !Array.isArray(res.bars) || res.bars.length === 0) return;
  const sym = res.symbol.trim().toUpperCase();
  if (!sym) return;
  ensureIndexLoaded();
  const key = buildKey(sym, res.ktype, extended, isDemo);
  const dedupedBars = deduplicateBarsByPeriod(res.bars, res.ktype);
  const cappedBars =
    dedupedBars.length > MAX_BARS_PER_ENTRY
      ? dedupedBars.slice(dedupedBars.length - MAX_BARS_PER_ENTRY)
      : dedupedBars;

  const existing = memCache.get(key) ?? (indexOrder.some((it) => it.key === key) ? loadEntryFromStorage(key) : undefined);
  let finalBars = cappedBars;
  // Avoid shrinking a fuller cached slice with a tiny preview slice (e.g. QuickPeek 90-bar fetch)
  // while the existing entry is still within its cache TTL — merge fresher tails instead of dropping them.
  if (
    existing &&
    existing.bars.length > cappedBars.length &&
    Date.now() - existing.savedAt < entryTtlMs(res.ktype)
  ) {
    const incomingLast = cappedBars[cappedBars.length - 1];
    const existingLast = existing.bars[existing.bars.length - 1];
    if (incomingLast && existingLast && incomingLast.t >= existingLast.t) {
      const merged = deduplicateBarsByPeriod([...existing.bars, ...cappedBars], res.ktype);
      finalBars = merged.length > MAX_BARS_PER_ENTRY ? merged.slice(merged.length - MAX_BARS_PER_ENTRY) : merged;
    } else {
      memCache.set(key, existing);
      return;
    }
  }

  const now = Date.now();
  const entry: StoredKlineEntry = {
    key,
    symbol: sym,
    ktype: res.ktype,
    extended,
    isDemo,
    source: res.source || 'cache',
    bars: finalBars,
    savedAt: now,
  };

  memCache.delete(key);
  memCache.set(key, entry);
  deletedKeys.delete(key);
  dirtyKeys.add(key);
  touchIndex(key, res.ktype, now);

  // Enforce in-memory bound in sync with indexOrder
  while (memCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = memCache.keys().next().value;
    if (oldestKey !== undefined && oldestKey !== key) {
      memCache.delete(oldestKey);
    } else {
      break;
    }
  }
  schedulePersist();
}

export function clearCachedKlines(): void {
  cancelScheduledFlush();
  ensureIndexLoaded();
  const keysToRemove = new Set<string>([
    ...memCache.keys(),
    ...indexOrder.map((it) => it.key),
    ...dirtyKeys,
    ...deletedKeys,
  ]);
  memCache.clear();
  indexOrder = [];
  dirtyKeys.clear();
  deletedKeys.clear();
  indexDirty = false;
  indexLoaded = true;
  if (hasStorage()) {
    try {
      localStorage.removeItem(LEGACY_KLINE_CACHE_KEY);
      localStorage.removeItem(KLINE_INDEX_KEY);
      for (const k of keysToRemove) {
        localStorage.removeItem(itemStorageKey(k));
      }
    } catch {
      // ignore storage errors
    }
  }
}

export function resetKlineCacheForTest(): void {
  cancelScheduledFlush();
  memCache.clear();
  indexOrder = [];
  dirtyKeys.clear();
  deletedKeys.clear();
  indexDirty = false;
  indexLoaded = false;
}
