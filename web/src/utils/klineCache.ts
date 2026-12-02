import type { KlineBar, KlineResponse } from '../types/api';

const KLINE_CACHE_STORAGE_KEY = 'folio.klineCache.v1';
const MAX_CACHE_ENTRIES = 16;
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

const memCache = new Map<string, StoredKlineEntry>();
let hydrated = false;

function buildKey(symbol: string, ktype: number, extended: boolean, isDemo: boolean): string {
  return `${isDemo ? 'd' : 'l'}:${symbol.trim().toUpperCase()}:${ktype}:${extended ? '1' : '0'}`;
}

function entryTtlMs(ktype: number): number {
  return LONG_HORIZON_KTYPES.has(ktype) ? LONG_HORIZON_TTL_MS : INTRADAY_TTL_MS;
}

function hydrateFromStorage(): void {
  if (hydrated) return;
  hydrated = true;
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(KLINE_CACHE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    for (const item of parsed) {
      if (
        !item ||
        typeof item.key !== 'string' ||
        typeof item.symbol !== 'string' ||
        typeof item.ktype !== 'number' ||
        typeof item.savedAt !== 'number' ||
        !Array.isArray(item.bars) ||
        item.bars.length === 0
      ) {
        continue;
      }
      if (now - item.savedAt > entryTtlMs(item.ktype)) continue;
      memCache.set(item.key, item as StoredKlineEntry);
    }
  } catch {
    // ignore corrupt storage
  }
}

function persistToStorage(): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const entries = Array.from(memCache.values());
    if (entries.length === 0) {
      localStorage.removeItem(KLINE_CACHE_STORAGE_KEY);
      return;
    }
    localStorage.setItem(KLINE_CACHE_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage quota exceeded: evict oldest half and retry once
    try {
      const entries = Array.from(memCache.values());
      const keep = entries.slice(Math.floor(entries.length / 2));
      memCache.clear();
      for (const e of keep) memCache.set(e.key, e);
      localStorage.setItem(KLINE_CACHE_STORAGE_KEY, JSON.stringify(keep));
    } catch {
      // ignore unrecoverable storage quota errors
    }
  }
}

/**
 * Reads public OHLCV K-line bars from the bounded client SWR cache for 0ms first-frame chart paint.
 * Strictly partitioned by `isDemo` so synthetic demo candles never mix with live market data.
 */
export function readCachedKlines(
  symbol: string,
  ktype: number,
  extended: boolean,
  isDemo: boolean,
  num = 0
): KlineResponse | undefined {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return undefined;
  hydrateFromStorage();
  const key = buildKey(sym, ktype, extended, isDemo);
  const hit = memCache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.savedAt > entryTtlMs(hit.ktype)) {
    memCache.delete(key);
    return undefined;
  }
  // Refresh LRU recency in memory
  memCache.delete(key);
  memCache.set(key, hit);
  const bars = num > 0 && hit.bars.length > num ? hit.bars.slice(hit.bars.length - num) : hit.bars;
  return {
    symbol: hit.symbol,
    ktype: hit.ktype,
    source: hit.source,
    bars,
  };
}

/**
 * Persists a bounded recent slice of public OHLCV K-line bars (capped at 360 bars, max 16 LRU entries)
 * for instant repeat/cold-start chart rendering across Web, PWA, and Android WebView sessions.
 */
export function writeCachedKlines(
  res: KlineResponse | undefined,
  extended: boolean,
  isDemo: boolean
): void {
  if (!res || !res.symbol || !Array.isArray(res.bars) || res.bars.length === 0) return;
  const sym = res.symbol.trim().toUpperCase();
  if (!sym) return;
  hydrateFromStorage();
  const key = buildKey(sym, res.ktype, extended, isDemo);
  const cappedBars =
    res.bars.length > MAX_BARS_PER_ENTRY ? res.bars.slice(res.bars.length - MAX_BARS_PER_ENTRY) : res.bars;

  const existing = memCache.get(key);
  // Avoid shrinking a fuller cached slice with a tiny preview slice (e.g. QuickPeek 90-bar fetch)
  // while the existing entry is still within its cache TTL.
  if (
    existing &&
    existing.bars.length > cappedBars.length &&
    Date.now() - existing.savedAt < entryTtlMs(res.ktype)
  ) {
    return;
  }

  memCache.delete(key);
  memCache.set(key, {
    key,
    symbol: sym,
    ktype: res.ktype,
    extended,
    isDemo,
    source: res.source || 'cache',
    bars: cappedBars,
    savedAt: Date.now(),
  });

  while (memCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = memCache.keys().next().value;
    if (oldestKey !== undefined) {
      memCache.delete(oldestKey);
    } else {
      break;
    }
  }
  persistToStorage();
}

export function clearCachedKlines(): void {
  memCache.clear();
  hydrated = true;
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(KLINE_CACHE_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }
}

export function resetKlineCacheForTest(): void {
  memCache.clear();
  hydrated = false;
}
