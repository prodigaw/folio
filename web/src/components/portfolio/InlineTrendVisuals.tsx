import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { readCachedKlines } from '../../utils/klineCache';
import { directionColor } from '../../utils/format';

// Lightweight in-memory 20-day close cache so table sparklines hydrate real daily
// shapes without evicting full 360-bar chart entries in localStorage `klineCache`.
const SPARKLINE_TTL_MS = 15 * 60 * 1000;
const SPARKLINE_FAIL_TTL_MS = 3 * 60 * 1000;
const MAX_SPARKLINE_CONCURRENCY = 3;

interface SparkCacheItem {
  closes: number[];
  ts: number;
}

const sparkCache = new Map<string, SparkCacheItem>();
const sparkFailed = new Map<string, number>();
const sparkInFlight = new Set<string>();
const sparkListeners = new Map<string, Set<() => void>>();
const sparkQueue: Array<{ key: string; symbol: string }> = [];
let activeSparkRequests = 0;

function sparkKey(symbol: string, isDemo: boolean): string {
  return `${isDemo ? 'd' : 'l'}:${symbol.trim().toUpperCase()}`;
}

function notifySparkListeners(key: string): void {
  const set = sparkListeners.get(key);
  if (!set) return;
  for (const fn of set) fn();
}

function drainSparkQueue(): void {
  while (activeSparkRequests < MAX_SPARKLINE_CONCURRENCY && sparkQueue.length > 0) {
    const next = sparkQueue.shift();
    if (!next) break;
    activeSparkRequests += 1;
    api
      .klines(next.symbol, 2, 24, false)
      .then((res) => {
        const closes = (res?.bars ?? [])
          .slice(-20)
          .map((b) => b.c)
          .filter((v) => Number.isFinite(v) && v > 0);
        if (closes.length >= 4) {
          sparkCache.set(next.key, { closes, ts: Date.now() });
          notifySparkListeners(next.key);
        } else {
          sparkFailed.set(next.key, Date.now());
        }
      })
      .catch(() => {
        sparkFailed.set(next.key, Date.now());
      })
      .finally(() => {
        sparkInFlight.delete(next.key);
        activeSparkRequests = Math.max(0, activeSparkRequests - 1);
        drainSparkQueue();
      });
  }
}

function isTestRuntime(): boolean {
  const metaEnv = (import.meta as unknown as { env?: { MODE?: string } }).env;
  if (metaEnv?.MODE === 'test') return true;
  const procEnv = (globalThis as unknown as { process?: { env?: { VITEST?: string; NODE_ENV?: string } } }).process?.env;
  return Boolean(procEnv?.VITEST || procEnv?.NODE_ENV === 'test');
}

function scheduleSparklineFetch(symbol: string, isDemo: boolean): void {
  if (typeof window === 'undefined' || isTestRuntime()) return;
  const clean = symbol.trim().toUpperCase();
  if (!clean) return;
  const key = sparkKey(clean, isDemo);
  const now = Date.now();
  const cached = sparkCache.get(key);
  if (cached && now - cached.ts < SPARKLINE_TTL_MS) return;
  const failedAt = sparkFailed.get(key);
  if (failedAt && now - failedAt < SPARKLINE_FAIL_TTL_MS) return;
  if (sparkInFlight.has(key)) return;
  sparkInFlight.add(key);
  sparkQueue.push({ key, symbol: clean });
  drainSparkQueue();
}

/**
 * Lightweight inline 20-day sparkline SVG.
 * Uses real cached daily K-line closes when available in `klineCache` or lazily fetches
 * 24 daily closes when the row enters the viewport (concurrency-capped at 3).
 * Falls back to an honest multi-horizon trajectory from real momentum checkpoints
 * (60D -> 20D -> 5D -> PrevClose -> Today) while loading.
 */
export const InlineMomentumSparkline: React.FC<{
  symbol: string;
  lastPrice?: number | null;
  dayPct?: number | null;
  momentum?: Record<string, number | null | undefined> | null;
  isDemo?: boolean;
  width?: number;
  height?: number;
  className?: string;
}> = React.memo(({ symbol, lastPrice, dayPct, momentum, isDemo = false, width = 68, height = 22, className = '' }) => {
  const gradId = useId();
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const [cacheTick, setCacheTick] = useState(0);

  const key = sparkKey(symbol, isDemo);

  useEffect(() => {
    if (typeof window === 'undefined' || isTestRuntime()) return;
    const fullCached = readCachedKlines(symbol, 2, false, isDemo, 20);
    if (fullCached && fullCached.bars && fullCached.bars.length >= 4) return;
    const mem = sparkCache.get(key);
    if (mem && Date.now() - mem.ts < SPARKLINE_TTL_MS) return;

    let set = sparkListeners.get(key);
    if (!set) {
      set = new Set();
      sparkListeners.set(key, set);
    }
    const listener = () => setCacheTick((t) => t + 1);
    set.add(listener);

    const el = hostRef.current;
    let observer: IntersectionObserver | null = null;
    if (el && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            scheduleSparklineFetch(symbol, isDemo);
            observer?.disconnect();
            observer = null;
          }
        },
        { rootMargin: '120px' }
      );
      observer.observe(el);
    } else {
      scheduleSparklineFetch(symbol, isDemo);
    }

    return () => {
      observer?.disconnect();
      const cur = sparkListeners.get(key);
      if (cur) {
        cur.delete(listener);
        if (cur.size === 0) sparkListeners.delete(key);
      }
    };
  }, [key, symbol, isDemo]);

  const series = useMemo(() => {
    void cacheTick;
    // 1. Prefer real cached 20-day daily close bars when present in local LRU cache
    const cached = readCachedKlines(symbol, 2, false, isDemo, 20);
    if (cached && cached.bars && cached.bars.length >= 4) {
      const closes = cached.bars
        .slice(-20)
        .map((b) => b.c)
        .filter((v) => Number.isFinite(v) && v > 0);
      if (closes.length >= 4) {
        const delta = closes[closes.length - 1] - closes[0];
        return { values: closes, delta, source: 'kline' as const };
      }
    }

    // 1b. In-memory lazy-fetched 20D daily closes
    const mem = sparkCache.get(key);
    if (mem && mem.closes.length >= 4) {
      const closes = mem.closes;
      const delta = closes[closes.length - 1] - closes[0];
      return { values: closes, delta, source: 'kline' as const };
    }

    // 2. Build honest normalized trajectory from real multi-period returns
    const m60 = momentum?.['60d'] ?? momentum?.['60D'] ?? null;
    const m20 = momentum?.['20d'] ?? momentum?.['20D'] ?? null;
    const m5 = momentum?.['5d'] ?? momentum?.['5D'] ?? null;
    const d1 = dayPct ?? null;

    const toAnchor = (pct: number | null | undefined): number | null => {
      if (pct === null || pct === undefined || !Number.isFinite(pct) || pct <= -95) return null;
      return 100 / (1 + pct / 100);
    };

    const pts: number[] = [];
    const p60 = toAnchor(m60);
    const p20 = toAnchor(m20);
    const p5 = toAnchor(m5);
    const p1 = toAnchor(d1);

    if (p60 !== null) pts.push(p60);
    if (p20 !== null) {
      if (p60 !== null) pts.push((p60 + p20) / 2);
      pts.push(p20);
    }
    if (p5 !== null) {
      if (p20 !== null) pts.push(p20 * 0.45 + p5 * 0.55);
      pts.push(p5);
    }
    if (p1 !== null) pts.push(p1);
    if (pts.length > 0 && (lastPrice === undefined || lastPrice === null || lastPrice > 0)) {
      pts.push(100);
    }

    if (pts.length < 2) return null;
    const delta = m20 ?? m5 ?? d1 ?? pts[pts.length - 1] - pts[0];
    return { values: pts, delta, source: 'momentum' as const };
  }, [cacheTick, key, symbol, lastPrice, dayPct, momentum, isDemo]);

  if (!series) {
    return (
      <span
        ref={hostRef}
        className={`inline-flex items-center justify-center text-[11px] num ${className}`}
        style={{ width, height, color: 'var(--text-faint)' }}
      >
        —
      </span>
    );
  }

  const { values, delta } = series;
  const padX = 2;
  const padY = 3;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = maxVal - minVal || Math.max(1, Math.abs(minVal) * 0.02);

  const coords = values.map((v, i) => {
    const x = padX + (values.length === 1 ? plotW : (i / (values.length - 1)) * plotW);
    const y = padY + (1 - (v - minVal) / span) * plotH;
    return { x, y };
  });

  const linePath = coords
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
    .join(' ');
  const last = coords[coords.length - 1];
  const first = coords[0];
  const areaPath = `${linePath} L${last.x.toFixed(1)},${(height - 1).toFixed(1)} L${first.x.toFixed(1)},${(height - 1).toFixed(1)} Z`;
  const stroke = directionColor(delta);

  return (
    <span ref={hostRef} className={`inline-flex items-center justify-end align-middle shrink-0 ${className}`}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="inline-block overflow-visible shrink-0"
        role="img"
        aria-label={`${symbol} 近期走势`}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.24" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.0" />
          </linearGradient>
        </defs>
        <line
          x1={padX}
          y1={first.y}
          x2={width - padX}
          y2={first.y}
          stroke="var(--border-strong)"
          strokeWidth="0.75"
          strokeDasharray="2 2"
          opacity="0.65"
        />
        <path d={areaPath} fill={`url(#${gradId})`} />
        <path
          d={linePath}
          fill="none"
          stroke={stroke}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx={last.x} cy={last.y} r="1.9" fill={stroke} />
      </svg>
    </span>
  );
});

/**
 * Compact symmetric zero-centered contribution bar for P&L / daily change comparison across rows.
 */
export const SymmetricPnlBar: React.FC<{
  value: number | null | undefined;
  maxAbs: number;
  width?: number;
  height?: number;
  className?: string;
}> = React.memo(({ value, maxAbs, width = 62, height = 5, className = '' }) => {
  const valid = value !== null && value !== undefined && Number.isFinite(value);
  const ratio = valid && maxAbs > 0 ? Math.min(1, Math.abs(value) / maxAbs) : 0;
  const barPct = ratio > 0 ? Math.max(8, Math.round(ratio * 50)) : 0;
  const isPos = valid && value >= 0;

  return (
    <div
      className={`relative inline-block rounded-full overflow-hidden shrink-0 ${className}`}
      style={{
        width,
        height,
        backgroundColor: 'var(--surface-inset)',
      }}
      aria-hidden="true"
    >
      {/* Center zero axis */}
      <span
        className="absolute top-0 bottom-0 left-1/2 w-[1px] -translate-x-1/2"
        style={{ backgroundColor: 'var(--border-strong)' }}
      />
      {barPct > 0 && (
        <span
          className="absolute top-0 bottom-0 rounded-full transition-all duration-200"
          style={
            isPos
              ? {
                  left: '50%',
                  width: `${barPct}%`,
                  backgroundColor: 'var(--market-up)',
                }
              : {
                  right: '50%',
                  width: `${barPct}%`,
                  backgroundColor: 'var(--market-down)',
                }
          }
        />
      )}
    </div>
  );
});
