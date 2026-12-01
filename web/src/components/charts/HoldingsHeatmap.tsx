import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AggregatedPosition } from '../../types/api';
import { usePreferences } from '../../context/PreferencesContext';
import { fmtPct } from '../../utils/format';
import { layoutTreemap } from '../../utils/treemap';

interface TileData {
  symbol: string;
  dayPct: number;
  weight: number;
}

export const HoldingsHeatmap: React.FC<{ positions: AggregatedPosition[]; height?: number }> = React.memo(({ positions, height }) => {
  const navigate = useNavigate();
  const { resolvedTheme } = usePreferences();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 640, h: height ?? 310 });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const measured = Math.floor(el.clientWidth);
      const w = measured > 0 ? Math.max(260, measured) : 640;
      const h = height ? Math.max(180, Math.min(720, height)) : window.innerWidth <= 859 ? 256 : 324;
      setSize({ w, h });
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [height]);

  const pricedCount = useMemo(
    () => positions.filter((p) => p.market_value !== null && p.market_value > 0).length,
    [positions]
  );

  const rects = useMemo(() => {
    const priced = positions
      .filter((p) => p.market_value !== null && p.market_value > 0)
      .sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0));

    const items = priced.map((p) => ({
      id: p.symbol,
      value: p.market_value ?? 0,
      data: {
        symbol: p.symbol,
        dayPct: p.day_change_pct ?? 0,
        weight: p.weight ?? 0,
      } as TileData,
    }));

    return layoutTreemap(items, size.w, size.h);
  }, [positions, size]);

  // Semantic market-up / market-down color ramp: respects both Dark/Light and US/CN schemes via CSS tokens
  const tileStyle = (d: TileData): { bg: string; fg: string; shadow: string } => {
    const pct = d.dayPct;
    if (Math.abs(pct) < 0.05) {
      return {
        bg: 'var(--surface-hover)',
        fg: 'var(--text)',
        shadow: 'inset 0 0 0 1px var(--border-strong)',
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
      };
    }
    const mix = Math.round(74 + t * 24);
    return {
      bg: `color-mix(in srgb, ${dirToken} ${mix}%, var(--text))`,
      fg: '#fff',
      shadow: 'inset 0 1px 0 rgba(255,255,255,0.22)',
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

  const baseInset = rects.length > 28 ? 1.5 : 2;

  return (
    <div className="space-y-2.5">
      <div
        ref={wrapRef}
        className="relative w-full overflow-hidden rounded-2xl p-0.5"
        style={{
          height: size.h,
          backgroundColor: 'var(--surface-inset)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        }}
      >
        {rects.map((r) => {
          const inset = r.w < 18 || r.h < 18 ? 0.75 : baseInset;
          const renderW = r.w - inset * 2;
          const renderH = r.h - inset * 2;
          if (renderW < 4 || renderH < 4) return null;

          const st = tileStyle(r.data);
          const showSymbol = r.w >= 28 && r.h >= 18;
          const showPct = r.w >= 46 && r.h >= 34;
          const showWeight = r.w >= 88 && r.h >= 64;
          const bigTile = r.w >= 120 && r.h >= 82;
          const mediumTile = r.w >= 56 && r.h >= 38;
          const compactTile = r.w >= 36 && r.h >= 24;
          const radiusClass =
            r.w < 20 || r.h < 20
              ? 'rounded-sm'
              : r.w < 36 || r.h < 28
                ? 'rounded-md'
                : r.w < 52 || r.h < 40
                  ? 'rounded-lg'
                  : 'rounded-xl';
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
              onClick={() => navigate(`/research/${encodeURIComponent(r.data.symbol)}`)}
              title={`${r.data.symbol} · 权重 ${r.data.weight.toFixed(1)}% · 今日 ${fmtPct(r.data.dayPct)}`}
              aria-label={`${r.data.symbol} ${fmtPct(r.data.dayPct)}`}
              style={{
                left: r.x + inset,
                top: r.y + inset,
                width: renderW,
                height: renderH,
                backgroundColor: st.bg,
                color: st.fg,
                boxShadow: st.shadow,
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
                  仓位 {r.data.weight.toFixed(1)}%
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] num" style={{ color: 'var(--text-muted)' }}>
        <span>共 {pricedCount} 只持仓 · 点击方块直达标的投研</span>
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
});
