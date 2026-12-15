import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LayoutGrid } from 'lucide-react';
import type { AggregatedPosition } from '../../types/api';
import { usePreferences } from '../../context/PreferencesContext';
import { directionColor, fmtCompactMoney, fmtPct, fmtPrice } from '../../utils/format';
import { layoutTreemap } from '../../utils/treemap';
import { EmptyState, Skeleton } from '../ui/Primitives';

interface TileData {
  symbol: string;
  name: string;
  dayPct: number;
  weight: number;
  marketValue: number;
  lastPrice: number | null;
}

export const HoldingsHeatmap: React.FC<{
  positions: AggregatedPosition[];
  height?: number;
  loading?: boolean;
  getPrefetchHandlers?: (symbol: string) => {
    onMouseEnter?: () => void;
    onMouseLeave?: () => void;
    onFocus?: () => void;
  };
}> = React.memo(({ positions, height, loading = false, getPrefetchHandlers }) => {
  const navigate = useNavigate();
  const { resolvedTheme, privacy } = usePreferences();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 640, h: height ?? 310 });
  const [hoveredSymbol, setHoveredSymbol] = useState<string | null>(null);

  const pricedCount = useMemo(
    () => positions.filter((p) => p.market_value !== null && p.market_value > 0).length,
    [positions]
  );

  const hasPriced = pricedCount > 0;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    let raf: number | null = null;
    const update = () => {
      const measured = Math.floor(el.clientWidth);
      const w = measured > 0 ? Math.max(260, measured) : 640;
      const bpW = measured > 0 ? measured : typeof window !== 'undefined' ? window.innerWidth : 1024;
      const h = height ? Math.max(180, Math.min(720, height)) : bpW <= 859 ? 256 : 324;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (raf !== null) return;
      raf = window.requestAnimationFrame(() => {
        raf = null;
        update();
      });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (raf !== null) window.cancelAnimationFrame(raf);
    };
  }, [height, hasPriced]);

  const rects = useMemo(() => {
    const priced = positions
      .filter((p) => p.market_value !== null && p.market_value > 0)
      .sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0));

    const items = priced.map((p) => ({
      id: p.symbol,
      value: p.market_value ?? 0,
      data: {
        symbol: p.symbol,
        name: p.cn_name || p.description || '',
        dayPct: p.day_change_pct ?? 0,
        weight: p.weight ?? 0,
        marketValue: p.market_value ?? 0,
        lastPrice: p.last_price ?? null,
      } as TileData,
    }));

    return layoutTreemap(items, size.w, size.h);
  }, [positions, size]);

  const hoveredTile = useMemo<TileData | null>(
    () => (hoveredSymbol ? rects.find((r) => r.data.symbol === hoveredSymbol)?.data ?? null : null),
    [hoveredSymbol, rects]
  );

  // Semantic market-up / market-down color ramp: WCAG-safe contrast across Light/Dark, all 4 skins & US/CN modes
  const tileStyle = (d: TileData): { bg: string; fg: string; shadow: string; textShadow?: string } => {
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
      // Quiet-luxury satin saturation on obsidian/midnight: guarantees crisp light ink contrast across 0.1% → 3%+ moves
      const mix = Math.round(24 + t * 42);
      const borderMix = Math.round(38 + t * 40);
      return {
        bg: `color-mix(in srgb, ${dirToken} ${mix}%, var(--surface-raised))`,
        fg: '#f8fafc',
        shadow: `inset 0 1px 0 rgba(255,255,255,0.12), inset 0 0 0 1px color-mix(in srgb, ${dirToken} ${borderMix}%, transparent)`,
        textShadow: '0 1px 2px rgba(0, 0, 0, 0.42)',
      };
    }
    if (t < 0.34) {
      // Soft tinted editorial parchment tile for subtle moves (< ~1%) on light skins
      const tintMix = Math.round(14 + (t / 0.34) * 14);
      const borderMix = Math.round(28 + (t / 0.34) * 20);
      return {
        bg: `color-mix(in srgb, ${dirToken} ${tintMix}%, var(--surface))`,
        fg: `color-mix(in srgb, ${dirToken} 88%, var(--text))`,
        shadow: `inset 0 0 0 1px color-mix(in srgb, ${dirToken} ${borderMix}%, transparent)`,
      };
    }
    const norm = (t - 0.34) / 0.66;
    const mix = Math.round(78 + norm * 22);
    return {
      bg: `color-mix(in srgb, ${dirToken} ${mix}%, var(--text-secondary))`,
      fg: '#ffffff',
      shadow: 'inset 0 1px 0 rgba(255,255,255,0.2)',
      textShadow: '0 1px 2px rgba(0, 0, 0, 0.2)',
    };
  };

  if (loading && rects.length === 0) {
    return <Skeleton className="h-[256px] w-full rounded-2xl" />;
  }

  if (rects.length === 0) {
    return (
      <div
        ref={wrapRef}
        className="subtle-surface flex items-center justify-center rounded-2xl"
        style={{ height: height ?? 250 }}
      >
        <EmptyState compact icon={<LayoutGrid className="h-4 w-4" />} title="暂无已报价持仓用于渲染热力图" />
      </div>
    );
  }

  const baseInset = rects.length > 28 ? 1.5 : 2;
  const softLegendBg = (token: 'var(--market-up)' | 'var(--market-down)') =>
    resolvedTheme === 'dark'
      ? `color-mix(in srgb, ${token} 34%, var(--surface-raised))`
      : `color-mix(in srgb, ${token} 24%, var(--surface))`;
  const strongLegendBg = (token: 'var(--market-up)' | 'var(--market-down)') =>
    resolvedTheme === 'dark'
      ? `color-mix(in srgb, ${token} 66%, var(--surface-raised))`
      : token;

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

          const prefetch = getPrefetchHandlers ? getPrefetchHandlers(r.data.symbol) : undefined;
          return (
            <button
              key={r.id}
              type="button"
              onMouseEnter={() => {
                setHoveredSymbol(r.data.symbol);
                prefetch?.onMouseEnter?.();
              }}
              onMouseLeave={() => {
                setHoveredSymbol((cur) => (cur === r.data.symbol ? null : cur));
                prefetch?.onMouseLeave?.();
              }}
              onFocus={() => {
                setHoveredSymbol(r.data.symbol);
                prefetch?.onFocus?.();
              }}
              onBlur={() => setHoveredSymbol((cur) => (cur === r.data.symbol ? null : cur))}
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
                textShadow: st.textShadow,
              }}
              className={`press absolute flex flex-col items-center justify-center ${radiusClass} ${padClass} text-center transition-[filter,transform,box-shadow] hover:brightness-110 hover:z-10 cursor-pointer overflow-hidden`}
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

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] num min-h-[18px]" style={{ color: 'var(--text-muted)' }}>
        {hoveredTile ? (
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <strong className="font-bold" style={{ color: 'var(--text)' }}>
              {hoveredTile.symbol}
            </strong>
            {hoveredTile.name && (
              <span className="truncate max-w-[140px]" style={{ color: 'var(--text-secondary)' }}>
                {hoveredTile.name}
              </span>
            )}
            {hoveredTile.lastPrice !== null && <span>{fmtPrice(hoveredTile.lastPrice)}</span>}
            <span className="font-semibold" style={{ color: directionColor(hoveredTile.dayPct) }}>
              {fmtPct(hoveredTile.dayPct)}
            </span>
            <span>
              · 市值 {fmtCompactMoney(hoveredTile.marketValue, privacy)} ({hoveredTile.weight.toFixed(1)}%)
            </span>
          </span>
        ) : (
          <span>共 {pricedCount} 只持仓 · 悬停查看详情，点击直达投研</span>
        )}
        <div className="flex items-center gap-1.5 shrink-0">
          <span>-3%</span>
          <span className="h-2.5 w-5 rounded-sm" style={{ backgroundColor: strongLegendBg('var(--market-down)') }} />
          <span
            className="h-2.5 w-5 rounded-sm"
            style={{ backgroundColor: softLegendBg('var(--market-down)'), boxShadow: 'inset 0 0 0 1px var(--border)' }}
          />
          <span className="h-2.5 w-4 rounded-sm" style={{ backgroundColor: 'var(--surface-hover)' }} />
          <span
            className="h-2.5 w-5 rounded-sm"
            style={{ backgroundColor: softLegendBg('var(--market-up)'), boxShadow: 'inset 0 0 0 1px var(--border)' }}
          />
          <span className="h-2.5 w-5 rounded-sm" style={{ backgroundColor: strongLegendBg('var(--market-up)') }} />
          <span>+3%</span>
        </div>
      </div>
    </div>
  );
});
