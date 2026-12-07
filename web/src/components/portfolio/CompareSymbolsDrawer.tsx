import React, { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { CandlestickChart, GitCompareArrows, Plus, X } from 'lucide-react';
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

const COMPARE_COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)'];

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
      className="anim-pop fixed bottom-[calc(var(--dock-h)+env(safe-area-inset-bottom)+14px)] md:bottom-6 left-1/2 -translate-x-1/2 z-40 glass-dock rounded-full pl-3 pr-2 py-1.5 flex items-center gap-2 max-w-[calc(100vw-1.25rem)]"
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

type CompareWindow = '30' | '90' | '180';

interface AlignedSeries {
  dates: string[];
  lines: Array<{
    symbol: string;
    color: string;
    pcts: Array<number | null>;
    finalPct: number | null;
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
    for (let i = pcts.length - 1; i >= 0; i--) {
      if (pcts[i] !== null) {
        finalPct = pcts[i];
        break;
      }
    }
    return {
      symbol: sym,
      color: COMPARE_COLORS[idx % COMPARE_COLORS.length],
      pcts,
      finalPct,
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
  const klineDataKey = klineQueries.map((q) => `${q.dataUpdatedAt}:${q.data?.bars?.length ?? 0}`).join('|');
  const stableKlinesRef = useRef<{ key: string; list: Array<KlineResponse | undefined> }>({
    key: '',
    list: [],
  });
  if (stableKlinesRef.current.key !== klineDataKey) {
    stableKlinesRef.current = { key: klineDataKey, list: klineQueries.map((q) => q.data) };
  }
  const klineResponses = stableKlinesRef.current.list;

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

  const chartW = 640;
  const chartH = 220;
  const padL = 8;
  const padR = 54;
  const padT = 14;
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
      maxWidth="max-w-3xl"
    >
      <div className="space-y-5" data-testid="compare-symbols-drawer">
        {/* Selected symbol chips */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {items.map((it, idx) => (
              <span
                key={it.symbol}
                className="inline-flex items-center gap-1.5 rounded-full pl-2.5 pr-1.5 py-1 text-xs font-bold"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                }}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: COMPARE_COLORS[idx % COMPARE_COLORS.length] }}
                />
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
            ))}
          </div>

          <SegmentedControl<CompareWindow>
            size="xs"
            ariaLabel="对比收益区间"
            value={windowDays}
            onChange={setWindowDays}
            options={[
              { value: '30', label: '近 30 日' },
              { value: '90', label: '近 90 日' },
              { value: '180', label: '近 180 日' },
            ]}
          />
        </div>

        {/* 1. Normalized Return Overlay Chart */}
        <div
          className="rounded-[12px] p-3.5 space-y-3"
          style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
              归一化涨跌幅对比（期初归零 %）
              {activeIdx !== null && aligned ? ` · ${aligned.dates[activeIdx]}` : ''}
            </span>
            {aligned && (
              <div className="flex flex-wrap items-center gap-3 num">
                {aligned.lines.map((ln) => {
                  const val = activeIdx !== null ? ln.pcts[activeIdx] : ln.finalPct;
                  return (
                    <span key={ln.symbol} className="inline-flex items-center gap-1.5 font-semibold">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: ln.color }} />
                      <span>{ln.symbol}</span>
                      <span style={{ color: directionColor(val) }}>{fmtPct(val)}</span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>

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

              return (
                <svg
                  ref={svgRef}
                  viewBox={`0 0 ${chartW} ${chartH}`}
                  className="w-full h-[220px] select-none cursor-crosshair overflow-visible"
                  onMouseMove={(e) => handlePointer(e.clientX)}
                  onMouseLeave={() => setHoverIdx(null)}
                  onTouchStart={(e) => e.touches[0] && handlePointer(e.touches[0].clientX)}
                  onTouchMove={(e) => e.touches[0] && handlePointer(e.touches[0].clientX)}
                  onTouchEnd={() => setHoverIdx(null)}
                >
                  {/* Grid lines */}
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
                          x={padL + plotW + 6}
                          y={y + 3.5}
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

                  {/* Curves */}
                  {aligned.lines.map((ln) => {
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
                    return (
                      <path
                        key={ln.symbol}
                        d={d}
                        fill="none"
                        stroke={ln.color}
                        strokeWidth="2.1"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    );
                  })}

                  {/* Hover crosshair & dots */}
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
                      {aligned.lines.map((ln) => {
                        const v = ln.pcts[activeIdx];
                        if (v === null) return null;
                        return (
                          <circle
                            key={ln.symbol}
                            cx={toX(activeIdx)}
                            cy={toY(v)}
                            r="3.8"
                            fill={ln.color}
                            stroke="var(--surface)"
                            strokeWidth="1.5"
                          />
                        );
                      })}
                    </>
                  )}

                  {/* X-axis start / mid / end dates */}
                  {[0, Math.floor((aligned.dates.length - 1) / 2), aligned.dates.length - 1].map((idx) => (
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
                <th className="w-[126px]">对比维度</th>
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
                <td className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>最新报价</td>
                {items.map((it) => (
                  <td key={it.symbol} className="num text-right font-bold">
                    {fmtPrice(it.lastPrice)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>今日涨跌</td>
                {items.map((it) => (
                  <td key={it.symbol} className="num text-right">
                    <DeltaPill value={it.dayPct} text={fmtPct(it.dayPct)} />
                  </td>
                ))}
              </tr>
              <tr>
                <td className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>5D / 20D 动量</td>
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
                <td className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>今年以来 (YTD)</td>
                {items.map((it) => (
                  <td key={it.symbol} className="num text-right font-semibold" style={{ color: directionColor(it.chgYtd) }}>
                    {fmtPct(it.chgYtd)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>PE (TTM)</td>
                {items.map((it) => (
                  <td key={it.symbol} className="num text-right font-medium">
                    {it.pe !== null && it.pe !== undefined && Number.isFinite(it.pe) && it.pe > 0 ? `${it.pe.toFixed(1)}x` : '—'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>总市值 / 规模</td>
                {items.map((it) => (
                  <td key={it.symbol} className="num text-right">
                    {it.marketCap !== null && it.marketCap !== undefined && Number.isFinite(it.marketCap) && it.marketCap > 0
                      ? fmtCompactMoney(it.marketCap, false)
                      : '—'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>股息率 / Beta</td>
                {items.map((it) => (
                  <td key={it.symbol} className="num text-right text-xs">
                    <span style={{ color: it.divYield && Number.isFinite(it.divYield) ? 'var(--accent)' : 'var(--text-muted)' }}>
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
                <td className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>52W 价格区间</td>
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
                    <td className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>我的持仓 / 权重</td>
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
                    <td className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>持仓累计浮盈</td>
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
                <td className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>快捷操作</td>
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
