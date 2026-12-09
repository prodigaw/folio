import React, { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { CandlestickChart, GitCompareArrows, Plus, RefreshCw, X } from 'lucide-react';
import { api } from '../../api/client';
import type { AggregatedPosition, KlineResponse, USWatchlistResponse } from '../../types/api';
import {
  directionColor,
  fmtCompactMoney,
  fmtMoney,
  fmtPct,
  fmtPrice,
  fmtQty,
} from '../../utils/format';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import {
  Badge,
  Button,
  DeltaPill,
  Drawer,
  EmptyState,
  Range52WBar,
  SegmentedControl,
  Skeleton,
} from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';

const COMPARE_COLORS = ['var(--pk-line-1)', 'var(--pk-line-2)', 'var(--pk-line-3)', 'var(--pk-line-4)'];
const COMPARE_DASHES: Array<string | undefined> = [undefined, '7 3.5', '2.5 3', '9 3 2.5 3'];

export const MAX_COMPARE_SYMBOLS = 4;

export interface CompareSymbolSnapshot {
  symbol: string;
  name?: string;
  isEtf?: boolean;
  lastPrice?: number | null;
  dayPct?: number | null;
  chg5d?: number | null;
  chg20d?: number | null;
  chgYtd?: number | null;
  pe?: number | null;
  marketCap?: number | null;
  beta?: number | null;
  divYield?: number | null;
  w52l?: number | null;
  w52h?: number | null;
  quantity?: number | null;
  weight?: number | null;
  unrealizedPl?: number | null;
  unrealizedPct?: number | null;
  accountHash?: string;
}

export function snapshotFromPosition(p: AggregatedPosition): CompareSymbolSnapshot {
  return {
    symbol: p.symbol,
    name: p.cn_name || p.description,
    isEtf: p.asset_type === 'ETF',
    lastPrice: p.last_price,
    dayPct: p.day_change_pct,
    chg5d: p.momentum?.['5d'] ?? null,
    chg20d: p.momentum?.['20d'] ?? null,
    chgYtd: p.momentum?.['ytd'] ?? null,
    pe: p.fund?.pe !== undefined && p.fund?.pe !== null ? Number(p.fund.pe) : null,
    marketCap: p.fund?.mcap !== undefined && p.fund?.mcap !== null ? Number(p.fund.mcap) : null,
    beta: p.fund?.beta !== undefined && p.fund?.beta !== null ? Number(p.fund.beta) : null,
    divYield: p.dividend_yield,
    w52l: p.fund?.w52l ?? null,
    w52h: p.fund?.w52h ?? null,
    quantity: p.quantity,
    weight: p.weight,
    unrealizedPl: p.unrealized_pl,
    unrealizedPct: p.unrealized_pct,
    accountHash: p.lots[0]?.account_id,
  };
}

export function snapshotFromWatchItem(
  it: USWatchlistResponse['items'][number],
  pos?: AggregatedPosition
): CompareSymbolSnapshot {
  if (pos) return snapshotFromPosition(pos);
  return {
    symbol: it.symbol,
    name: it.name,
    isEtf: false,
    lastPrice: it.last_price,
    dayPct: it.day_chg_pct,
    chg5d: it.chg_5d,
    chg20d: it.chg_20d,
    chgYtd: it.chg_ytd,
    pe: it.pe ?? null,
    marketCap: it.mv ?? null,
    beta: null,
    divYield: null,
    w52l: null,
    w52h: null,
  };
}

/**
 * Floating Meridian glass compare dock shown when user selects 1-4 symbols to PK compare.
 */
export const CompareTrayBar: React.FC<{
  symbols: string[];
  onRemove: (symbol: string) => void;
  onClear: () => void;
  onOpenDrawer: () => void;
}> = ({ symbols, onRemove, onClear, onOpenDrawer }) => {
  if (symbols.length === 0) return null;
  const ready = symbols.length >= 2;

  return (
    <div
      data-testid="compare-tray-bar"
      className="anim-pop fixed bottom-[calc(var(--dock-h)+env(safe-area-inset-bottom)+14px+var(--update-banner-offset))] md:bottom-6 left-1/2 -translate-x-1/2 z-40 glass-dock rounded-full pl-3 pr-2 py-1.5 flex items-center gap-2 max-w-[calc(100vw-1.25rem)]"
    >
      <span
        className="hidden sm:inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
      >
        <GitCompareArrows className="h-3.5 w-3.5" />
      </span>

      <div className="flex items-center gap-1 overflow-x-auto no-scrollbar max-w-[46vw] sm:max-w-[340px]">
        {symbols.map((sym, idx) => (
          <span
            key={sym}
            className="num inline-flex items-center gap-1 rounded-full pl-2 pr-1 py-0.5 text-[11.5px] font-bold shrink-0"
            style={{
              backgroundColor: 'var(--surface)',
              boxShadow: 'inset 0 0 0 1px var(--border)',
              color: 'var(--text)',
            }}
          >
            <span
              className="h-2 w-2 rounded-full shrink-0"
              style={{ backgroundColor: COMPARE_COLORS[idx % COMPARE_COLORS.length] }}
            />
            <span>{sym}</span>
            <button
              type="button"
              aria-label={`移除对比标的 ${sym}`}
              onClick={() => onRemove(sym)}
              className="inline-flex h-4 w-4 items-center justify-center rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="h-2.5 w-2.5" />
            </button>
          </span>
        ))}
      </div>

      <Button
        variant="primary"
        size="xs"
        disabled={!ready}
        onClick={onOpenDrawer}
        className="rounded-full px-3 shrink-0"
        data-testid="compare-tray-open-btn"
      >
        <GitCompareArrows className="h-3.5 w-3.5" />
        <span>{ready ? `横向 PK (${symbols.length})` : `再选 1 只 PK`}</span>
      </Button>

      <button
        type="button"
        onClick={onClear}
        aria-label="清空对比标的"
        className="press h-7 px-2 rounded-full text-[11.5px] font-medium cursor-pointer hover:bg-[var(--surface-hover)] shrink-0"
        style={{ color: 'var(--text-muted)' }}
      >
        清空
      </button>
    </div>
  );
};

type CompareWindow = '30' | '90' | '180' | '250';

interface AlignedSeries {
  dates: string[];
  lines: Array<{
    symbol: string;
    color: string;
    dash?: string;
    pcts: Array<number | null>;
    finalPct: number | null;
    finalIdx: number;
  }>;
  minPct: number;
  maxPct: number;
}

function buildAlignedSeries(
  symbols: string[],
  responses: Array<KlineResponse | undefined>,
  maxBars: number
): AlignedSeries | null {
  const perSym = symbols.map((sym, idx) => {
    const bars = (responses[idx]?.bars ?? []).slice(-maxBars);
    const map = new Map<string, number>();
    for (const b of bars) {
      if (!Number.isFinite(b.c) || b.c <= 0) continue;
      const d = new Date(b.t * 1000);
      const dayKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
        d.getUTCDate()
      ).padStart(2, '0')}`;
      map.set(dayKey, b.c);
    }
    return { sym, map };
  });

  const dateSet = new Set<string>();
  for (const s of perSym) {
    for (const k of s.map.keys()) dateSet.add(k);
  }
  const dates = Array.from(dateSet).sort();
  if (dates.length < 2) return null;

  let minPct = 0;
  let maxPct = 0;
  const lines = perSym.map(({ sym, map }, idx) => {
    let base: number | null = null;
    let lastKnown: number | null = null;
    const pcts: Array<number | null> = dates.map((d) => {
      const c = map.get(d);
      if (c !== undefined) lastKnown = c;
      if (lastKnown === null) return null;
      if (base === null) base = lastKnown;
      if (base <= 0) return null;
      const pct = ((lastKnown - base) / base) * 100;
      if (pct < minPct) minPct = pct;
      if (pct > maxPct) maxPct = pct;
      return pct;
    });
    let finalPct: number | null = null;
    let finalIdx = pcts.length - 1;
    for (let i = pcts.length - 1; i >= 0; i--) {
      if (pcts[i] !== null) {
        finalPct = pcts[i];
        finalIdx = i;
        break;
      }
    }
    return {
      symbol: sym,
      color: COMPARE_COLORS[idx % COMPARE_COLORS.length],
      dash: COMPARE_DASHES[idx % COMPARE_DASHES.length],
      pcts,
      finalPct,
      finalIdx,
    };
  });

  const pad = Math.max(1.5, (maxPct - minPct) * 0.12);
  return {
    dates,
    lines,
    minPct: minPct - pad,
    maxPct: maxPct + pad,
  };
}

export const CompareSymbolsDrawer: React.FC<{
  open: boolean;
  symbols: string[];
  snapshots: Record<string, CompareSymbolSnapshot>;
  privacy: boolean;
  canTrade: boolean;
  onClose: () => void;
  onRemoveSymbol: (symbol: string) => void;
  onOpenTrade: (draft?: TradeDraft) => void;
}> = ({ open, symbols, snapshots, privacy, canTrade, onClose, onRemoveSymbol, onOpenTrade }) => {
  const navigate = useNavigate();
  const [windowDays, setWindowDays] = useState<CompareWindow>('90');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [focusedSym, setFocusedSym] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const numBars = Number(windowDays);
  const klineQueries = useQueries({
    queries: symbols.map((sym) => ({
      queryKey: ['compare-klines', sym.toUpperCase(), numBars],
      enabled: open && symbols.length >= 2,
      staleTime: 5 * 60_000,
      retry: 1,
      queryFn: () => api.klines(sym, 2, numBars, false),
    })),
  });

  const loadingAny = klineQueries.some((q) => q.isLoading);
  const failedIndices = klineQueries
    .map((q, idx) => (q.isError ? idx : -1))
    .filter((idx) => idx >= 0);
  const failedSymbols = failedIndices.map((idx) => symbols[idx]).filter(Boolean);
  const d0 = klineQueries[0]?.data;
  const d1 = klineQueries[1]?.data;
  const d2 = klineQueries[2]?.data;
  const d3 = klineQueries[3]?.data;
  const klineResponses = useMemo<Array<KlineResponse | undefined>>(
    () => [d0, d1, d2, d3].slice(0, symbols.length),
    [d0, d1, d2, d3, symbols.length]
  );
  const effectiveFocused = focusedSym && symbols.includes(focusedSym) ? focusedSym : null;

  const aligned = useMemo(
    () => buildAlignedSeries(symbols, klineResponses, numBars),
    [symbols, klineResponses, numBars]
  );

  const items = useMemo(
    () =>
      symbols.map((sym, idx) => {
        const base: CompareSymbolSnapshot = snapshots[sym] ?? { symbol: sym };
        const bars = klineResponses[idx]?.bars;
        const deriveReturn = (lookback: number): number | null => {
          if (!bars || bars.length <= lookback) return null;
          const lastC = bars[bars.length - 1]?.c;
          const prevC = bars[bars.length - 1 - lookback]?.c;
          if (!Number.isFinite(lastC) || !Number.isFinite(prevC) || prevC <= 0) return null;
          return ((lastC - prevC) / prevC) * 100;
        };
        return {
          ...base,
          chg5d: base.chg5d ?? deriveReturn(5),
          chg20d: base.chg20d ?? deriveReturn(20),
        };
      }),
    [symbols, snapshots, klineResponses]
  );

  const hasHeldPosition = items.some((it) => it.quantity !== undefined && it.quantity !== null && it.quantity > 0);

  const leaders = useMemo(() => {
    const pickBest = (vals: Array<{ sym: string; v: number | null | undefined }>, mode: 'max' | 'minPositive') => {
      const valid = vals.filter(
        (x): x is { sym: string; v: number } =>
          x.v !== null && x.v !== undefined && Number.isFinite(x.v) && (mode === 'max' || x.v > 0)
      );
      if (valid.length < 2) return null;
      valid.sort((a, b) => (mode === 'max' ? b.v - a.v : a.v - b.v));
      if (Math.abs(valid[0].v - valid[1].v) < 1e-6) return null;
      return valid[0].sym;
    };
    return {
      dayPct: pickBest(items.map((it) => ({ sym: it.symbol, v: it.dayPct })), 'max'),
      chgYtd: pickBest(items.map((it) => ({ sym: it.symbol, v: it.chgYtd })), 'max'),
      pe: pickBest(items.map((it) => ({ sym: it.symbol, v: it.pe })), 'minPositive'),
      divYield: pickBest(items.map((it) => ({ sym: it.symbol, v: it.divYield })), 'max'),
    };
  }, [items]);

  const chartW = 640;
  const chartH = 232;
  const padL = 52;
  const padR = 64;
  const padT = 16;
  const padB = 26;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const handlePointer = (clientX: number) => {
    if (!aligned || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((clientX - rect.left) / rect.width) * chartW;
    const norm = Math.max(0, Math.min(1, (relX - padL) / plotW));
    const idx = Math.round(norm * (aligned.dates.length - 1));
    setHoverIdx(idx);
  };

  const activeIdx = hoverIdx !== null && aligned ? Math.min(aligned.dates.length - 1, hoverIdx) : null;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={`多标的横向 PK 对比 (${symbols.length}/${MAX_COMPARE_SYMBOLS})`}
      maxWidth="sm:max-w-3xl"
      bodyClassName="px-4 sm:px-6 py-4 sm:py-5"
    >
      <div className="space-y-5" data-testid="compare-symbols-drawer">
        {/* Selected symbol chips */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {items.map((it, idx) => {
              const color = COMPARE_COLORS[idx % COMPARE_COLORS.length];
              const dash = COMPARE_DASHES[idx % COMPARE_DASHES.length];
              const isFocused = effectiveFocused === it.symbol;
              const isDimmed = effectiveFocused !== null && !isFocused;
              return (
                <span
                  key={it.symbol}
                  onMouseEnter={() => setFocusedSym(it.symbol)}
                  onMouseLeave={() => setFocusedSym(null)}
                  className="inline-flex items-center gap-1.5 rounded-full pl-2.5 pr-1.5 py-1 text-xs font-bold transition-opacity cursor-default"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    boxShadow: isFocused ? `inset 0 0 0 1.5px ${color}` : 'inset 0 0 0 1px var(--border)',
                    opacity: isDimmed ? 0.5 : 1,
                  }}
                >
                  <svg width="16" height="8" viewBox="0 0 16 8" className="shrink-0" aria-hidden="true">
                    <line
                      x1="1"
                      y1="4"
                      x2="15"
                      y2="4"
                      stroke={color}
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeDasharray={dash}
                    />
                  </svg>
                  <span className="num">{it.symbol}</span>
                  {items.length > 2 && (
                    <button
                      type="button"
                      aria-label={`移除 ${it.symbol}`}
                      onClick={() => onRemoveSymbol(it.symbol)}
                      className="inline-flex h-4 w-4 items-center justify-center rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </span>
              );
            })}
          </div>

          <SegmentedControl<CompareWindow>
            size="xs"
            ariaLabel="对比收益区间"
            value={windowDays}
            onChange={setWindowDays}
            options={[
              { value: '30', label: '30D' },
              { value: '90', label: '90D' },
              { value: '180', label: '180D' },
              { value: '250', label: '1Y' },
            ]}
          />
        </div>

        {/* 1. Normalized Return Overlay Chart */}
        <div
          className="rounded-[var(--radius-card)] p-3.5 sm:p-4 space-y-3"
          style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
              归一化涨跌幅对比（期初归零 %）
              {activeIdx !== null && aligned ? ` · ${aligned.dates[activeIdx]}` : ''}
            </span>
            {aligned && (
              <div className="flex flex-wrap items-center gap-2 num">
                {aligned.lines.map((ln) => {
                  const val = activeIdx !== null ? ln.pcts[activeIdx] : ln.finalPct;
                  const isFocused = effectiveFocused === ln.symbol;
                  const isDimmed = effectiveFocused !== null && !isFocused;
                  return (
                    <button
                      key={ln.symbol}
                      type="button"
                      onMouseEnter={() => setFocusedSym(ln.symbol)}
                      onMouseLeave={() => setFocusedSym(null)}
                      onClick={() => setFocusedSym((prev) => (prev === ln.symbol ? null : ln.symbol))}
                      className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 font-semibold transition-opacity cursor-pointer"
                      style={{
                        backgroundColor: isFocused ? 'var(--surface)' : 'transparent',
                        boxShadow: isFocused ? `inset 0 0 0 1px ${ln.color}` : 'none',
                        opacity: isDimmed ? 0.45 : 1,
                      }}
                      title="悬停或点击高亮该曲线"
                    >
                      <svg width="18" height="8" viewBox="0 0 18 8" className="shrink-0" aria-hidden="true">
                        <line
                          x1="1"
                          y1="4"
                          x2="17"
                          y2="4"
                          stroke={ln.color}
                          strokeWidth="2.6"
                          strokeLinecap="round"
                          strokeDasharray={ln.dash}
                        />
                      </svg>
                      <span style={{ color: ln.color }}>{ln.symbol}</span>
                      <span style={{ color: directionColor(val) }}>{fmtPct(val)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {failedSymbols.length > 0 && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-[11.5px]"
              style={{
                backgroundColor: 'var(--status-warning-soft)',
                color: 'var(--status-warning)',
                boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--status-warning) 28%, transparent)',
              }}
            >
              <span>部分标的日线拉取失败：{failedSymbols.join('、')}</span>
              <button
                type="button"
                onClick={() => {
                  for (const idx of failedIndices) {
                    void klineQueries[idx]?.refetch();
                  }
                }}
                className="inline-flex items-center gap-1 font-semibold underline cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" /> 重试
              </button>
            </div>
          )}

          {loadingAny && !aligned ? (
            <Skeleton className="h-[220px] w-full" />
          ) : !aligned ? (
            <EmptyState compact title="暂无足够日线数据进行归一化对比" description="请切换区间或稍后重试" />
          ) : (
            (() => {
              const span = aligned.maxPct - aligned.minPct || 1;
              const toX = (i: number) => padL + (i / (aligned.dates.length - 1)) * plotW;
              const toY = (pct: number) => padT + (1 - (pct - aligned.minPct) / span) * plotH;
              const zeroY = toY(0);

              // Compute collision-avoided right-edge end labels for each series
              const endLabels = aligned.lines
                .filter((ln) => ln.finalPct !== null)
                .map((ln) => ({
                  symbol: ln.symbol,
                  color: ln.color,
                  rawY: toY(ln.finalPct as number),
                  y: toY(ln.finalPct as number),
                  endX: toX(ln.finalIdx),
                }))
                .sort((a, b) => a.rawY - b.rawY);
              const minGap = 15;
              for (let i = 1; i < endLabels.length; i++) {
                if (endLabels[i].y - endLabels[i - 1].y < minGap) {
                  endLabels[i].y = endLabels[i - 1].y + minGap;
                }
              }
              if (endLabels.length > 0) {
                const maxLabelY = padT + plotH;
                const overflow = endLabels[endLabels.length - 1].y - maxLabelY;
                if (overflow > 0) {
                  endLabels[endLabels.length - 1].y = maxLabelY;
                  for (let i = endLabels.length - 2; i >= 0; i--) {
                    if (endLabels[i + 1].y - endLabels[i].y < minGap) {
                      endLabels[i].y = Math.max(padT, endLabels[i + 1].y - minGap);
                    }
                  }
                }
              }

              // Render focused series last so it stays on top
              const orderedLines = [...aligned.lines].sort((a, b) => {
                if (a.symbol === effectiveFocused) return 1;
                if (b.symbol === effectiveFocused) return -1;
                return 0;
              });

              const xTickIndices = Array.from(
                new Set([0, Math.floor((aligned.dates.length - 1) / 2), aligned.dates.length - 1])
              );

              return (
                <svg
                  ref={svgRef}
                  viewBox={`0 0 ${chartW} ${chartH}`}
                  className="w-full aspect-[640/232] h-auto select-none cursor-crosshair overflow-visible"
                  onMouseMove={(e) => handlePointer(e.clientX)}
                  onMouseLeave={() => setHoverIdx(null)}
                  onTouchStart={(e) => e.touches[0] && handlePointer(e.touches[0].clientX)}
                  onTouchMove={(e) => e.touches[0] && handlePointer(e.touches[0].clientX)}
                  onTouchEnd={() => setHoverIdx(null)}
                >
                  {/* Grid lines + left Y-axis ticks */}
                  {[0, 0.333, 0.667, 1].map((t, idx) => {
                    const y = padT + t * plotH;
                    const val = aligned.maxPct - t * span;
                    return (
                      <g key={idx}>
                        <line
                          x1={padL}
                          y1={y}
                          x2={padL + plotW}
                          y2={y}
                          stroke="var(--border)"
                          strokeWidth="1"
                          strokeDasharray="3 3"
                        />
                        <text
                          x={padL - 6}
                          y={y + 3.5}
                          textAnchor="end"
                          fontSize="10.5"
                          className="num"
                          fill="var(--text-muted)"
                        >
                          {val >= 0 ? `+${val.toFixed(1)}%` : `${val.toFixed(1)}%`}
                        </text>
                      </g>
                    );
                  })}

                  {/* Zero baseline */}
                  {zeroY >= padT && zeroY <= padT + plotH && (
                    <line
                      x1={padL}
                      y1={zeroY}
                      x2={padL + plotW}
                      y2={zeroY}
                      stroke="var(--border-strong)"
                      strokeWidth="1.2"
                      strokeDasharray="4 3"
                    />
                  )}

                  {/* Curves with subtle surface halo so overlapping lines stay crisply separated */}
                  {orderedLines.map((ln) => {
                    let d = '';
                    let started = false;
                    ln.pcts.forEach((v, idx) => {
                      if (v === null) return;
                      const x = toX(idx).toFixed(1);
                      const y = toY(v).toFixed(1);
                      d += `${started ? ' L' : 'M'}${x},${y}`;
                      started = true;
                    });
                    if (!d) return null;
                    const isFocused = effectiveFocused === ln.symbol;
                    const isDimmed = effectiveFocused !== null && !isFocused;
                    return (
                      <g key={ln.symbol} style={{ opacity: isDimmed ? 0.22 : 1, transition: 'opacity 140ms ease' }}>
                        <path
                          d={d}
                          fill="none"
                          stroke="var(--surface-subtle)"
                          strokeWidth={isFocused ? '5.4' : '4.4'}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          opacity="0.82"
                        />
                        <path
                          d={d}
                          fill="none"
                          stroke={ln.color}
                          strokeWidth={isFocused ? '3.1' : '2.35'}
                          strokeDasharray={ln.dash}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </g>
                    );
                  })}

                  {/* End-of-line direct symbol labels on right edge */}
                  {endLabels.map((lbl) => {
                    const isDimmed = effectiveFocused !== null && effectiveFocused !== lbl.symbol;
                    return (
                      <g
                        key={lbl.symbol}
                        style={{ opacity: isDimmed ? 0.28 : 1, transition: 'opacity 140ms ease' }}
                      >
                        <circle
                          cx={lbl.endX}
                          cy={lbl.rawY}
                          r="3.2"
                          fill={lbl.color}
                          stroke="var(--surface-subtle)"
                          strokeWidth="1.5"
                        />
                        <text
                          x={padL + plotW + 8}
                          y={lbl.y + 3.5}
                          fontSize="10.5"
                          fontWeight="700"
                          className="num"
                          fill={lbl.color}
                        >
                          {lbl.symbol}
                        </text>
                      </g>
                    );
                  })}

                  {/* Hover crosshair & ringed dots */}
                  {activeIdx !== null && (
                    <>
                      <line
                        x1={toX(activeIdx)}
                        y1={padT}
                        x2={toX(activeIdx)}
                        y2={padT + plotH}
                        stroke="var(--border-strong)"
                        strokeWidth="1"
                        strokeDasharray="3 3"
                      />
                      {orderedLines.map((ln) => {
                        const v = ln.pcts[activeIdx];
                        if (v === null) return null;
                        const isDimmed = effectiveFocused !== null && effectiveFocused !== ln.symbol;
                        return (
                          <circle
                            key={ln.symbol}
                            cx={toX(activeIdx)}
                            cy={toY(v)}
                            r={effectiveFocused === ln.symbol ? '5' : '4.2'}
                            fill={ln.color}
                            stroke="var(--surface)"
                            strokeWidth="1.8"
                            opacity={isDimmed ? 0.3 : 1}
                          />
                        );
                      })}
                    </>
                  )}

                  {/* X-axis start / mid / end dates (deduplicated for short 2-bar series) */}
                  {xTickIndices.map((idx) => (
                    <text
                      key={idx}
                      x={toX(idx)}
                      y={chartH - 5}
                      textAnchor={idx === 0 ? 'start' : idx === aligned.dates.length - 1 ? 'end' : 'middle'}
                      fontSize="10"
                      className="num"
                      fill="var(--text-muted)"
                    >
                      {aligned.dates[idx].slice(5)}
                    </text>
                  ))}
                </svg>
              );
            })()
          )}
        </div>

        {/* 2. Side-by-Side Comparison Matrix */}
        <div className="overflow-x-auto">
          <table className="w-full dense-table text-left">
            <thead>
              <tr>
                <th className="sticky-col-first w-[126px]">对比维度</th>
                {items.map((it, idx) => (
                  <th key={it.symbol} className="text-right min-w-[128px]">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <span
                        className="h-2 w-2 rounded-full shrink-0"
                        style={{ backgroundColor: COMPARE_COLORS[idx % COMPARE_COLORS.length] }}
                      />
                      <TickerBadge symbol={it.symbol} isEtf={it.isEtf} size="xs" />
                      <span className="num text-[13px] font-bold" style={{ color: 'var(--text)' }}>
                        {it.symbol}
                      </span>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="sticky-col-first text-xs font-medium" style={{ color: 'var(--text-muted)' }}>最新报价</td>
                {items.map((it) => (
                  <td key={it.symbol} className="num text-right font-bold">
                    {fmtPrice(it.lastPrice)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="sticky-col-first text-xs font-medium" style={{ color: 'var(--text-muted)' }}>今日涨跌</td>
                {items.map((it) => (
                  <td
                    key={it.symbol}
                    className="num text-right"
                    style={
                      leaders.dayPct === it.symbol
                        ? { backgroundColor: 'color-mix(in srgb, var(--accent-soft) 42%, transparent)' }
                        : undefined
                    }
                  >
                    <DeltaPill value={it.dayPct} text={fmtPct(it.dayPct)} />
                  </td>
                ))}
              </tr>
              <tr>
                <td className="sticky-col-first text-xs font-medium" style={{ color: 'var(--text-muted)' }}>5D / 20D 动量</td>
                {items.map((it) => (
                  <td key={it.symbol} className="num text-right text-xs">
                    <span style={{ color: directionColor(it.chg5d) }}>{fmtPct(it.chg5d)}</span>
                    <span className="mx-1" style={{ color: 'var(--text-faint)' }}>/</span>
                    <span className="font-semibold" style={{ color: directionColor(it.chg20d) }}>
                      {fmtPct(it.chg20d)}
                    </span>
                  </td>
                ))}
              </tr>
              <tr>
                <td className="sticky-col-first text-xs font-medium" style={{ color: 'var(--text-muted)' }}>今年以来 (YTD)</td>
                {items.map((it) => (
                  <td
                    key={it.symbol}
                    className="num text-right font-semibold"
                    style={{
                      color: directionColor(it.chgYtd),
                      backgroundColor:
                        leaders.chgYtd === it.symbol
                          ? 'color-mix(in srgb, var(--accent-soft) 42%, transparent)'
                          : undefined,
                    }}
                  >
                    {fmtPct(it.chgYtd)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="sticky-col-first text-xs font-medium" style={{ color: 'var(--text-muted)' }}>PE (TTM)</td>
                {items.map((it) => (
                  <td
                    key={it.symbol}
                    className={`num text-right ${leaders.pe === it.symbol ? 'font-bold' : 'font-medium'}`}
                    style={
                      leaders.pe === it.symbol
                        ? {
                            color: 'var(--accent)',
                            backgroundColor: 'color-mix(in srgb, var(--accent-soft) 42%, transparent)',
                          }
                        : undefined
                    }
                    title={leaders.pe === it.symbol ? '对比组最低正 PE' : undefined}
                  >
                    {it.pe !== null && it.pe !== undefined && Number.isFinite(it.pe) && it.pe > 0 ? `${it.pe.toFixed(1)}x` : '—'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="sticky-col-first text-xs font-medium" style={{ color: 'var(--text-muted)' }}>总市值 / 规模</td>
                {items.map((it) => (
                  <td key={it.symbol} className="num text-right">
                    {it.marketCap !== null && it.marketCap !== undefined && Number.isFinite(it.marketCap) && it.marketCap > 0
                      ? fmtCompactMoney(it.marketCap, false)
                      : '—'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="sticky-col-first text-xs font-medium" style={{ color: 'var(--text-muted)' }}>股息率 / Beta</td>
                {items.map((it) => (
                  <td
                    key={it.symbol}
                    className="num text-right text-xs"
                    style={
                      leaders.divYield === it.symbol
                        ? { backgroundColor: 'color-mix(in srgb, var(--accent-soft) 42%, transparent)' }
                        : undefined
                    }
                  >
                    <span
                      className={leaders.divYield === it.symbol ? 'font-bold' : undefined}
                      style={{ color: it.divYield && Number.isFinite(it.divYield) ? 'var(--accent)' : 'var(--text-muted)' }}
                    >
                      {it.divYield !== null && it.divYield !== undefined && Number.isFinite(it.divYield)
                        ? `${it.divYield.toFixed(2)}%`
                        : '—'}
                    </span>
                    <span className="mx-1" style={{ color: 'var(--text-faint)' }}>/</span>
                    <span>
                      {it.beta !== null && it.beta !== undefined && Number.isFinite(it.beta)
                        ? `β ${it.beta.toFixed(2)}`
                        : '—'}
                    </span>
                  </td>
                ))}
              </tr>
              <tr>
                <td className="sticky-col-first text-xs font-medium" style={{ color: 'var(--text-muted)' }}>52W 价格区间</td>
                {items.map((it) => (
                  <td key={it.symbol} className="text-right">
                    <div className="inline-flex justify-end">
                      <Range52WBar price={it.lastPrice} low={it.w52l} high={it.w52h} className="w-20" />
                    </div>
                  </td>
                ))}
              </tr>
              {hasHeldPosition && (
                <>
                  <tr>
                    <td className="sticky-col-first text-xs font-medium" style={{ color: 'var(--text-muted)' }}>我的持仓 / 权重</td>
                    {items.map((it) => (
                      <td key={it.symbol} className="num text-right text-xs">
                        {it.quantity ? (
                          <span>
                            {fmtQty(it.quantity, privacy)} 股
                            {it.weight !== null && it.weight !== undefined ? (
                              <Badge tone="neutral" className="ml-1">
                                {it.weight.toFixed(1)}%
                              </Badge>
                            ) : null}
                          </span>
                        ) : (
                          <span style={{ color: 'var(--text-faint)' }}>未持仓</span>
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="sticky-col-first text-xs font-medium" style={{ color: 'var(--text-muted)' }}>持仓累计浮盈</td>
                    {items.map((it) => (
                      <td
                        key={it.symbol}
                        className="num text-right font-semibold"
                        style={{ color: directionColor(it.unrealizedPl) }}
                      >
                        {it.quantity ? (
                          <div>
                            <div>{fmtMoney(it.unrealizedPl, privacy, true)}</div>
                            <div className="text-[11px] font-medium">{fmtPct(it.unrealizedPct)}</div>
                          </div>
                        ) : (
                          <span style={{ color: 'var(--text-faint)' }}>—</span>
                        )}
                      </td>
                    ))}
                  </tr>
                </>
              )}
              <tr>
                <td className="sticky-col-first text-xs font-medium" style={{ color: 'var(--text-muted)' }}>快捷操作</td>
                {items.map((it) => (
                  <td key={it.symbol} className="text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => {
                          onClose();
                          navigate(`/research/${encodeURIComponent(it.symbol)}`);
                        }}
                      >
                        <CandlestickChart className="h-3 w-3" /> 投研
                      </Button>
                      {canTrade && (
                        <Button
                          size="xs"
                          variant="soft"
                          onClick={() => {
                            onClose();
                            onOpenTrade({
                              symbol: it.symbol,
                              side: 'BUY',
                              price: it.lastPrice ?? undefined,
                              account_hash: it.accountHash,
                            });
                          }}
                        >
                          <Plus className="h-3 w-3" /> 买
                        </Button>
                      )}
                    </div>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </Drawer>
  );
};
