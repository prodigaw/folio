import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import type { AggregatedPosition } from '../../types/api';
import { usePreferences } from '../../context/PreferencesContext';
import { fmtPct } from '../../utils/format';
import { layoutTreemap } from '../../utils/treemap';

interface TileData {
  symbol: string;
  dayPct: number;
  weight: number;
  isOtherGroup?: boolean;
  groupCount?: number;
}

const MIN_DIRECT_TILE_AREA = 300;
const MIN_DIRECT_COUNT = 24;

function computeWeightedDayPct(positions: AggregatedPosition[]): number {
  const totalMV = positions.reduce((acc, p) => acc + (p.market_value ?? 0), 0);
  if (totalMV <= 0) return 0;
  const totalDayChange = positions.reduce((acc, p) => {
    if (p.day_change !== null && Number.isFinite(p.day_change)) {
      return acc + p.day_change;
    }
    const mv = p.market_value ?? 0;
    const pct = p.day_change_pct ?? 0;
    const prev = pct > -99.9 ? mv / (1 + pct / 100) : mv;
    return acc + (mv - prev);
  }, 0);
  const prevMV = totalMV - totalDayChange;
  return prevMV > 0 ? (totalDayChange / prevMV) * 100 : 0;
}

export const HoldingsHeatmap: React.FC<{ positions: AggregatedPosition[]; height?: number }> = ({ positions, height }) => {
  const navigate = useNavigate();
  const { resolvedTheme } = usePreferences();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [containerW, setContainerW] = useState(640);
  const [isNarrowViewport, setIsNarrowViewport] = useState(
    typeof window !== 'undefined' ? window.innerWidth <= 859 : false
  );
  const [drillOther, setDrillOther] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const measured = Math.floor(el.clientWidth);
      setContainerW(measured > 0 ? Math.max(260, measured) : 640);
      setIsNarrowViewport(typeof window !== 'undefined' ? window.innerWidth <= 859 : false);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const priced = useMemo(
    () =>
      positions
        .filter((p) => p.market_value !== null && p.market_value > 0)
        .sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0)),
    [positions]
  );

  const canvasH = useMemo(() => {
    const baseH = height ? Math.max(180, Math.min(720, height)) : isNarrowViewport ? 256 : 324;
    if (!drillOther && priced.length > MIN_DIRECT_COUNT && containerW < 560) {
      const extraRows = Math.ceil((priced.length - MIN_DIRECT_COUNT) / 6);
      return Math.max(baseH, Math.min(520, baseH + extraRows * 28));
    }
    return baseH;
  }, [height, isNarrowViewport, drillOther, priced.length, containerW]);

  const { direct, microTail, microWeight, microDayPct } = useMemo(() => {
    const totalMV = priced.reduce((acc, p) => acc + (p.market_value ?? 0), 0);
    const totalArea = containerW * canvasH;
    const nextDirect: AggregatedPosition[] = [];
    const nextTail: AggregatedPosition[] = [];

    for (let i = 0; i < priced.length; i++) {
      const p = priced[i];
      const projectedArea = totalMV > 0 ? ((p.market_value ?? 0) / totalMV) * totalArea : 0;
      if (i < MIN_DIRECT_COUNT || projectedArea >= MIN_DIRECT_TILE_AREA) {
        nextDirect.push(p);
      } else {
        nextTail.push(p);
      }
    }

    // Never collapse a single position into "其他 (1)"
    if (nextTail.length === 1) {
      nextDirect.push(nextTail.pop()!);
    }

    const tailWeight = nextTail.reduce((acc, p) => acc + (p.weight ?? 0), 0);
    const tailDayPct = computeWeightedDayPct(nextTail);
    return {
      direct: nextDirect,
      microTail: nextTail,
      microWeight: tailWeight,
      microDayPct: tailDayPct,
    };
  }, [priced, containerW, canvasH]);

  const inOtherView = drillOther && microTail.length >= 2;

  const rects = useMemo(() => {
    if (inOtherView) {
      const items = microTail.map((p) => ({
        id: p.symbol,
        value: p.market_value ?? 0,
        data: {
          symbol: p.symbol,
          dayPct: p.day_change_pct ?? 0,
          weight: p.weight ?? 0,
        } as TileData,
      }));
      return layoutTreemap(items, containerW, canvasH, { preserveOrder: true });
    }

    const items = direct.map((p) => ({
      id: p.symbol,
      value: p.market_value ?? 0,
      data: {
        symbol: p.symbol,
        dayPct: p.day_change_pct ?? 0,
        weight: p.weight ?? 0,
      } as TileData,
    }));

    if (microTail.length >= 2) {
      const restMV = microTail.reduce((acc, p) => acc + (p.market_value ?? 0), 0);
      items.push({
        id: '__OTHER__',
        value: restMV,
        data: {
          symbol: `其他 (${microTail.length})`,
          dayPct: microDayPct,
          weight: microWeight,
          isOtherGroup: true,
          groupCount: microTail.length,
        },
      });
    }

    return layoutTreemap(items, containerW, canvasH, { preserveOrder: true });
  }, [inOtherView, direct, microTail, microDayPct, microWeight, containerW, canvasH]);

  // Semantic market-up / market-down color ramp: respects both Dark/Light and US/CN schemes via CSS tokens
  const tileStyle = (d: TileData): { bg: string; fg: string; shadow: string; border?: string } => {
    const pct = d.dayPct;
    if (Math.abs(pct) < 0.05) {
      return {
        bg: 'var(--surface-hover)',
        fg: 'var(--text)',
        shadow: 'inset 0 0 0 1px var(--border-strong)',
        border: d.isOtherGroup ? '1px dashed var(--border-strong)' : undefined,
      };
    }
    const t = Math.min(1, Math.abs(pct) / 3.0);
    const dirToken = pct >= 0 ? 'var(--market-up)' : 'var(--market-down)';
    if (resolvedTheme === 'dark') {
      const mix = Math.round(28 + t * 56);
      const borderMix = Math.round(38 + t * 38);
      return {
        bg: `color-mix(in srgb, ${dirToken} ${mix}%, var(--surface-raised))`,
        fg: '#fff',
        shadow: `inset 0 1px 0 rgba(255,255,255,0.12), inset 0 0 0 1px color-mix(in srgb, ${dirToken} ${borderMix}%, transparent)`,
        border: d.isOtherGroup ? '1px dashed rgba(255,255,255,0.5)' : undefined,
      };
    }
    const mix = Math.round(74 + t * 24);
    return {
      bg: `color-mix(in srgb, ${dirToken} ${mix}%, var(--text))`,
      fg: '#fff',
      shadow: 'inset 0 1px 0 rgba(255,255,255,0.22)',
      border: d.isOtherGroup ? '1px dashed rgba(255,255,255,0.6)' : undefined,
    };
  };

  if (rects.length === 0) {
    return (
      <div
        className="flex h-[250px] items-center justify-center rounded-2xl text-xs"
        style={{
          backgroundColor: 'var(--surface-subtle)',
          color: 'var(--text-muted)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        }}
      >
        暂无已报价持仓用于渲染热力图
      </div>
    );
  }

  const inset = rects.length > 28 ? 1.5 : 2;

  return (
    <div className="space-y-2.5">
      {inOtherView && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-xs"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          <button
            type="button"
            onClick={() => setDrillOther(false)}
            className="inline-flex items-center gap-1 font-semibold cursor-pointer hover:opacity-80"
            style={{ color: 'var(--text)' }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回全部持仓 ({priced.length})
          </button>
          <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
            微仓分组 {microTail.length} 只 · 合计 {microWeight.toFixed(1)}% · 加权 {fmtPct(microDayPct)}
          </span>
        </div>
      )}

      <div
        ref={wrapRef}
        className="relative w-full overflow-hidden rounded-2xl p-0.5"
        style={{
          height: canvasH,
          backgroundColor: 'var(--surface-inset)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        }}
      >
        {rects.map((r) => {
          const st = tileStyle(r.data);
          const showSymbol = r.w >= 24 && r.h >= 16;
          const showPct = r.w >= 44 && r.h >= 32;
          const showWeight = r.w >= 86 && r.h >= 62;
          const bigTile = r.w >= 120 && r.h >= 82;
          const mediumTile = r.w >= 56 && r.h >= 38;
          const compactTile = r.w >= 34 && r.h >= 24;
          const radiusClass = r.w < 44 || r.h < 34 ? 'rounded-lg' : 'rounded-xl';
          const padClass = r.w < 54 ? 'px-0.5' : 'px-1.5';
          const symbolSizeClass = bigTile
            ? 'text-[15px] sm:text-base'
            : mediumTile
              ? 'text-xs sm:text-[13px]'
              : compactTile
                ? 'text-[10px] sm:text-[11px]'
                : 'text-[9px]';
          const pctSizeClass = bigTile
            ? 'text-xs mt-1'
            : mediumTile
              ? 'text-[11px] mt-1'
              : 'text-[9px] mt-0.5';

          return (
            <button
              key={r.id}
              type="button"
              onClick={() => {
                if (r.data.isOtherGroup) {
                  setDrillOther(true);
                } else {
                  navigate(`/research/${encodeURIComponent(r.data.symbol)}`);
                }
              }}
              title={
                r.data.isOtherGroup
                  ? `${r.data.symbol} · 合计权重 ${r.data.weight.toFixed(1)}% · 加权今日 ${fmtPct(r.data.dayPct)} · 点击展开`
                  : `${r.data.symbol} · 权重 ${r.data.weight.toFixed(1)}% · 今日 ${fmtPct(r.data.dayPct)}`
              }
              style={{
                left: r.x + inset,
                top: r.y + inset,
                width: Math.max(0, r.w - inset * 2),
                height: Math.max(0, r.h - inset * 2),
                backgroundColor: st.bg,
                color: st.fg,
                boxShadow: st.shadow,
                border: st.border,
              }}
              className={`press absolute flex flex-col items-center justify-center ${radiusClass} ${padClass} text-center transition-[filter,transform] hover:brightness-110 cursor-pointer overflow-hidden`}
            >
              {showSymbol && (
                <span className={`font-bold tracking-tight leading-none truncate max-w-full ${symbolSizeClass}`}>
                  {r.data.symbol}
                </span>
              )}
              {showPct && (
                <span className={`num font-semibold opacity-95 leading-none ${pctSizeClass}`}>
                  {fmtPct(r.data.dayPct)}
                </span>
              )}
              {showWeight && (
                <span className="num text-[11px] opacity-80 mt-0.5 leading-none">
                  {r.data.isOtherGroup ? `占比 ${r.data.weight.toFixed(1)}%` : `仓位 ${r.data.weight.toFixed(1)}%`}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] num" style={{ color: 'var(--text-muted)' }}>
        <span>
          {inOtherView
            ? '点击微仓方块直达标的投研'
            : `共 ${priced.length} 只持仓 · 点击方块直达标的投研`}
        </span>
        <div className="flex items-center gap-1.5">
          <span>-3%</span>
          <span className="h-2.5 w-5 rounded-sm" style={{ backgroundColor: 'var(--market-down)' }} />
          <span
            className="h-2.5 w-5 rounded-sm"
            style={{ backgroundColor: 'color-mix(in srgb, var(--market-down) 42%, var(--surface-raised))' }}
          />
          <span className="h-2.5 w-4 rounded-sm" style={{ backgroundColor: 'var(--surface-hover)' }} />
          <span
            className="h-2.5 w-5 rounded-sm"
            style={{ backgroundColor: 'color-mix(in srgb, var(--market-up) 42%, var(--surface-raised))' }}
          />
          <span className="h-2.5 w-5 rounded-sm" style={{ backgroundColor: 'var(--market-up)' }} />
          <span>+3%</span>
        </div>
      </div>
    </div>
  );
};
