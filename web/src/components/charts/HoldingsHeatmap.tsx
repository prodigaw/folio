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
  clickable: boolean;
}

export const HoldingsHeatmap: React.FC<{ positions: AggregatedPosition[]; height?: number }> = ({ positions, height }) => {
  const navigate = useNavigate();
  const { updown, resolvedTheme } = usePreferences();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 640, h: height ?? 310 });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const w = Math.max(260, Math.floor(el.clientWidth));
      const h = height ? Math.max(180, Math.min(720, height)) : window.innerWidth <= 859 ? 250 : 320;
      setSize({ w, h });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [height]);

  const rects = useMemo(() => {
    const priced = positions
      .filter((p) => p.market_value !== null && p.market_value > 0)
      .sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0));

    const top24 = priced.slice(0, 24);
    const rest = priced.slice(24);
    const items = top24.map((p) => ({
      id: p.symbol,
      value: p.market_value ?? 0,
      data: {
        symbol: p.symbol,
        dayPct: p.day_change_pct ?? 0,
        weight: p.weight ?? 0,
        clickable: true,
      } as TileData,
    }));

    if (rest.length > 0) {
      const restMV = rest.reduce((acc, p) => acc + (p.market_value ?? 0), 0);
      const restWeight = rest.reduce((acc, p) => acc + (p.weight ?? 0), 0);
      items.push({
        id: '__OTHER__',
        value: restMV,
        data: { symbol: `其他 (${rest.length})`, dayPct: 0, weight: restWeight, clickable: false },
      });
    }
    return layoutTreemap(items, size.w, size.h);
  }, [positions, size]);

  // High-contrast accessible color ramp respecting both theme and US/CN updown scheme!
  const tileStyle = (d: TileData): { bg: string; fg: string } => {
    if (!d.clickable) {
      return {
        bg: resolvedTheme === 'dark' ? '#242b38' : '#dde1e8',
        fg: resolvedTheme === 'dark' ? '#cbd5e1' : '#334155',
      };
    }
    const pct = d.dayPct;
    const t = Math.min(1, Math.abs(pct) / 3.0);
    const isGreen = (updown === 'us' && pct >= 0) || (updown === 'cn' && pct < 0);
    if (Math.abs(pct) < 0.05) {
      return {
        bg: resolvedTheme === 'dark' ? '#1e2532' : '#e5e7eb',
        fg: resolvedTheme === 'dark' ? '#e2e8f0' : '#1f2937',
      };
    }
    if (isGreen) {
      // Emerald ramp with guaranteed >= 4.5:1 white text contrast in dark & saturated states
      const light = resolvedTheme === 'dark' ? 28 - t * 8 : 42 - t * 14;
      const sat = 52 + t * 24;
      return { bg: `hsl(156, ${sat.toFixed(0)}%, ${light.toFixed(0)}%)`, fg: '#ffffff' };
    }
    const light = resolvedTheme === 'dark' ? 34 - t * 8 : 48 - t * 12;
    const sat = 60 + t * 22;
    return { bg: `hsl(354, ${sat.toFixed(0)}%, ${light.toFixed(0)}%)`, fg: '#ffffff' };
  };

  if (rects.length === 0) {
    return (
      <div
        className="flex h-[250px] items-center justify-center rounded-xl text-xs"
        style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
      >
        暂无已报价持仓用于渲染热力图
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="relative w-full overflow-hidden rounded-xl" style={{ height: size.h }}>
      {rects.map((r) => {
        const st = tileStyle(r.data);
        const showPct = r.w >= 54 && r.h >= 38;
        const showWeight = r.w >= 88 && r.h >= 62;
        return (
          <button
            key={r.id}
            type="button"
            disabled={!r.data.clickable}
            onClick={() => r.data.clickable && navigate(`/research/${encodeURIComponent(r.data.symbol)}`)}
            title={`${r.data.symbol} · 权重 ${r.data.weight.toFixed(1)}% · 今日 ${fmtPct(r.data.dayPct)}`}
            style={{
              left: r.x + 1.5,
              top: r.y + 1.5,
              width: Math.max(0, r.w - 3),
              height: Math.max(0, r.h - 3),
              backgroundColor: st.bg,
              color: st.fg,
            }}
            className="absolute flex flex-col items-center justify-center rounded-lg px-1 text-center transition-transform hover:brightness-110 disabled:cursor-default cursor-pointer overflow-hidden"
          >
            {r.w >= 34 && r.h >= 22 && (
              <span className="font-semibold tracking-tight leading-none text-xs sm:text-sm truncate max-w-full">
                {r.data.symbol}
              </span>
            )}
            {showPct && (
              <span className="num text-[11px] opacity-95 mt-0.5 leading-none">
                {r.data.clickable ? fmtPct(r.data.dayPct) : `${r.data.weight.toFixed(1)}%`}
              </span>
            )}
            {showWeight && r.data.clickable && (
              <span className="num text-[10px] opacity-80 mt-0.5 leading-none">{r.data.weight.toFixed(1)}%</span>
            )}
          </button>
        );
      })}
    </div>
  );
};
