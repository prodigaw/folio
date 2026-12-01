import React, { useMemo, useState } from 'react';
import type { KlineBar } from '../../types/api';
import { fmtPct, fmtPrice } from '../../utils/format';

/**
 * Lightweight interactive SVG mini price chart for QuickPeekDrawer.
 * Renders recent 5m intraday or daily trend with optional avg-cost dashed reference line
 * and hover/touch inspection without spawning a full KLineChart canvas instance.
 */
const sparkDayFmt =
  typeof Intl !== 'undefined'
    ? new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        month: '2-digit',
        day: '2-digit',
      })
    : null;

const sparkIntraFmt =
  typeof Intl !== 'undefined'
    ? new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
    : null;

export const MiniSparklineChart: React.FC<{
  bars: KlineBar[];
  loading?: boolean;
  mode: '5m' | 'day';
  onModeChange: (m: '5m' | 'day') => void;
  avgCost?: number | null;
  privacy?: boolean;
}> = React.memo(({ bars, loading, mode, onModeChange, avgCost, privacy = false }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const series = useMemo(() => {
    if (!bars || bars.length === 0) return [];
    const cap = mode === '5m' ? 78 : 60;
    return bars.length > cap ? bars.slice(bars.length - cap) : bars;
  }, [bars, mode]);

  const geometry = useMemo(() => {
    if (series.length < 2) return null;
    const W = 380;
    const H = 104;
    const padX = 4;
    const padY = 8;
    const closes = series.map((b) => b.c);
    let min = Math.min(...closes);
    let max = Math.max(...closes);
    if (!privacy && avgCost && avgCost > 0) {
      // Only include avgCost inside scale if reasonably close so it doesn't flatten the curve
      if (avgCost >= min * 0.85 && avgCost <= max * 1.15) {
        min = Math.min(min, avgCost);
        max = Math.max(max, avgCost);
      }
    }
    const span = Math.max(1e-6, max - min);
    const toX = (i: number) => padX + (i / (series.length - 1)) * (W - padX * 2);
    const toY = (v: number) => padY + (1 - (v - min) / span) * (H - padY * 2);

    const pts = series.map((b, i) => ({ x: toX(i), y: toY(b.c), bar: b }));
    const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaPath = `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${(H - padY).toFixed(1)} L${pts[0].x.toFixed(1)},${(H - padY).toFixed(1)} Z`;

    const firstClose = series[0].c;
    const lastClose = series[series.length - 1].c;
    const changePct = firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : 0;
    const isUp = changePct >= 0;

    let costY: number | null = null;
    if (!privacy && avgCost && avgCost >= min && avgCost <= max) {
      costY = toY(avgCost);
    }

    return { W, H, pts, linePath, areaPath, changePct, isUp, min, max, costY };
  }, [series, avgCost, privacy]);

  const activePoint =
    geometry && hoverIdx !== null && geometry.pts[hoverIdx] ? geometry.pts[hoverIdx] : null;
  const strokeColor = geometry?.isUp ? 'var(--market-up)' : 'var(--market-down)';
  const gradId = `mini-spark-${mode}`;

  const handlePointer = (clientX: number, rect: DOMRect) => {
    if (!geometry || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (geometry.pts.length - 1));
    setHoverIdx(idx);
  };

  const fmtHoverTime = (tsSec: number) => {
    try {
      const fmt = mode === '5m' ? sparkIntraFmt : sparkDayFmt;
      return fmt ? fmt.format(new Date(tsSec * 1000)) : '';
    } catch {
      return '';
    }
  };

  return (
    <div
      data-testid="quick-peek-mini-chart"
      className="rounded-2xl p-3 space-y-2"
      style={{
        backgroundColor: 'var(--surface-subtle)',
        boxShadow: 'inset 0 0 0 1px var(--border)',
      }}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0 num">
          {activePoint ? (
            <>
              <span className="font-semibold">{fmtPrice(activePoint.bar.c)}</span>
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {fmtHoverTime(activePoint.bar.t)}
              </span>
            </>
          ) : geometry ? (
            <>
              <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                {mode === '5m' ? '近期分时' : '近 60 日走势'}
              </span>
              <span className="font-semibold" style={{ color: strokeColor }}>
                {fmtPct(geometry.changePct)}
              </span>
            </>
          ) : (
            <span style={{ color: 'var(--text-muted)' }}>走势缩略图</span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {(['5m', 'day'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                setHoverIdx(null);
                onModeChange(m);
              }}
              className="press h-6 rounded-full px-2 text-[11px] font-semibold cursor-pointer"
              style={
                mode === m
                  ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                  : { color: 'var(--text-muted)' }
              }
            >
              {m === '5m' ? '5分' : '日K'}
            </button>
          ))}
        </div>
      </div>

      {loading && !geometry ? (
        <div className="h-[104px] rounded-xl animate-pulse" style={{ backgroundColor: 'var(--surface-inset)' }} />
      ) : !geometry ? (
        <div
          className="h-[88px] flex items-center justify-center rounded-xl text-[11.5px]"
          style={{ color: 'var(--text-muted)' }}
        >
          暂无走势数据
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${geometry.W} ${geometry.H}`}
          className="w-full h-[104px] block select-none touch-none cursor-crosshair"
          onMouseMove={(e) => handlePointer(e.clientX, e.currentTarget.getBoundingClientRect())}
          onMouseLeave={() => setHoverIdx(null)}
          onTouchMove={(e) => {
            if (e.touches[0]) handlePointer(e.touches[0].clientX, e.currentTarget.getBoundingClientRect());
          }}
          onTouchEnd={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={strokeColor} stopOpacity="0.26" />
              <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
            </linearGradient>
          </defs>
          <path d={geometry.areaPath} fill={`url(#${gradId})`} />
          {geometry.costY !== null && (
            <line
              x1={4}
              x2={geometry.W - 4}
              y1={geometry.costY}
              y2={geometry.costY}
              stroke="var(--status-info)"
              strokeWidth={1}
              strokeDasharray="3 3"
              opacity={0.75}
            />
          )}
          <path d={geometry.linePath} fill="none" stroke={strokeColor} strokeWidth={1.75} strokeLinejoin="round" />
          {activePoint && (
            <>
              <line
                x1={activePoint.x}
                x2={activePoint.x}
                y1={4}
                y2={geometry.H - 4}
                stroke="var(--text-muted)"
                strokeWidth={1}
                strokeDasharray="2 2"
                opacity={0.7}
              />
              <circle cx={activePoint.x} cy={activePoint.y} r={3.5} fill={strokeColor} stroke="var(--surface)" strokeWidth={1.5} />
            </>
          )}
        </svg>
      )}
    </div>
  );
});
