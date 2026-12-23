import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KlineBar } from '../../types/api';
import { directionColor, fmtPct, fmtPrice } from '../../utils/format';
import { EmptyState, Skeleton } from '../ui/Primitives';

/**
 * Lightweight interactive SVG mini price chart for QuickPeekDrawer.
 * Renders recent 5m intraday or daily trend with optional avg-cost dashed reference line
 * and hover/touch inspection without spawning a full KLineChart canvas instance.
 */
function createFormatter(mode: '5m' | 'day', timeZone: string): Intl.DateTimeFormat | null {
  if (typeof Intl === 'undefined') return null;
  try {
    return mode === '5m'
      ? new Intl.DateTimeFormat('zh-CN', {
          timeZone,
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        })
      : new Intl.DateTimeFormat('zh-CN', {
          timeZone,
          month: '2-digit',
          day: '2-digit',
        });
  } catch {
    return null;
  }
}

export const MiniSparklineChart: React.FC<{
  bars: KlineBar[];
  loading?: boolean;
  mode: '5m' | 'day';
  onModeChange: (m: '5m' | 'day') => void;
  avgCost?: number | null;
  privacy?: boolean;
  timezone?: string;
}> = React.memo(({ bars, loading, mode, onModeChange, avgCost, privacy = false, timezone = 'Asia/Shanghai' }) => {
  const uid = useId().replace(/:/g, '');
  const svgWrapRef = useRef<HTMLDivElement | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState(380);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const series = useMemo(() => {
    if (!bars || bars.length === 0) return [];
    const cap = mode === '5m' ? 78 : 60;
    return bars.length > cap ? bars.slice(bars.length - cap) : bars;
  }, [bars, mode]);

  useEffect(() => {
    setHoverIdx(null);
  }, [bars, mode]);

  const hasSeries = series.length > 0;

  useEffect(() => {
    const el = svgWrapRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 120) setMeasuredWidth(w);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasSeries]);

  const timeFormatter = useMemo(() => createFormatter(mode, timezone), [mode, timezone]);

  const geometry = useMemo(() => {
    if (series.length < 2) return null;
    const W = measuredWidth;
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

    let costY: number | null = null;
    if (!privacy && avgCost && avgCost >= min && avgCost <= max) {
      costY = toY(avgCost);
    }

    return { W, H, pts, linePath, areaPath, changePct, min, max, costY };
  }, [series, measuredWidth, avgCost, privacy]);

  const activePoint =
    geometry && hoverIdx !== null && geometry.pts[hoverIdx] ? geometry.pts[hoverIdx] : null;
  const strokeColor = directionColor(geometry?.changePct);
  const gradId = `mini-spark-${uid}-${mode}`;

  const svgRectRef = useRef<DOMRect | null>(null);
  const hoverRafRef = useRef<number>(0);

  useEffect(() => {
    const clearRect = () => {
      svgRectRef.current = null;
    };
    window.addEventListener('scroll', clearRect, { passive: true, capture: true });
    window.addEventListener('resize', clearRect, { passive: true });
    return () => {
      window.removeEventListener('scroll', clearRect, { capture: true });
      window.removeEventListener('resize', clearRect);
      if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
    };
  }, []);

  const handlePointer = (clientX: number, targetSvg: SVGSVGElement) => {
    if (!geometry) return;
    const rect = svgRectRef.current ?? targetSvg.getBoundingClientRect();
    svgRectRef.current = rect;
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (geometry.pts.length - 1));
    if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
    hoverRafRef.current = requestAnimationFrame(() => {
      hoverRafRef.current = 0;
      setHoverIdx((prev) => (prev === idx ? prev : idx));
    });
  };

  const clearHover = () => {
    svgRectRef.current = null;
    if (hoverRafRef.current) {
      cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = 0;
    }
    setHoverIdx((prev) => (prev === null ? prev : null));
  };

  const fmtHoverTime = (tsSec: number) => {
    try {
      return timeFormatter ? timeFormatter.format(new Date(tsSec * 1000)) : '';
    } catch {
      return '';
    }
  };

  return (
    <div
      data-testid="quick-peek-mini-chart"
      className="subtle-surface rounded-2xl p-3 space-y-2"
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
              aria-pressed={mode === m}
              onClick={() => {
                setHoverIdx(null);
                onModeChange(m);
              }}
              data-active={mode === m ? 'true' : undefined}
              className="kline-period-btn press h-6 rounded-full px-2 text-[11px] font-semibold cursor-pointer"
            >
              {m === '5m' ? '5分' : '日K'}
            </button>
          ))}
        </div>
      </div>

      <div ref={svgWrapRef} className="w-full">
        {loading && !geometry ? (
          <Skeleton className="h-[104px] w-full rounded-xl" />
        ) : !geometry ? (
          <div className="h-[104px] flex items-center justify-center rounded-xl">
            <EmptyState compact title="暂无走势数据" />
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${geometry.W} ${geometry.H}`}
            role="img"
            aria-label={mode === '5m' ? '近期 5 分钟分时走势图' : '近 60 日价格走势图'}
            className="w-full h-[104px] block select-none touch-none cursor-crosshair"
            onMouseEnter={(e) => {
              svgRectRef.current = e.currentTarget.getBoundingClientRect();
            }}
            onMouseMove={(e) => handlePointer(e.clientX, e.currentTarget)}
            onMouseLeave={clearHover}
            onTouchStart={(e) => {
              svgRectRef.current = e.currentTarget.getBoundingClientRect();
              if (e.touches[0]) handlePointer(e.touches[0].clientX, e.currentTarget);
            }}
            onTouchMove={(e) => {
              if (e.touches[0]) handlePointer(e.touches[0].clientX, e.currentTarget);
            }}
            onTouchEnd={clearHover}
            onTouchCancel={clearHover}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={strokeColor} stopOpacity="0.26" />
                <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
              </linearGradient>
            </defs>
            <path d={geometry.areaPath} fill={`url(#${gradId})`} />
            {geometry.costY !== null && (
              <g>
                <line
                  x1={4}
                  x2={geometry.W - 4}
                  y1={geometry.costY}
                  y2={geometry.costY}
                  stroke="var(--status-info)"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                  opacity={0.78}
                />
                <text
                  x={geometry.W - 6}
                  y={geometry.costY > 18 ? geometry.costY - 3 : geometry.costY + 10}
                  textAnchor="end"
                  fontSize="9.5"
                  fontWeight="600"
                  fill="var(--status-info)"
                  className="num"
                >
                  均价 {fmtPrice(avgCost)}
                </text>
              </g>
            )}
            <path d={geometry.linePath} fill="none" stroke={strokeColor} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
            {!activePoint && geometry.pts.length > 0 && (
              <g>
                <circle
                  cx={geometry.pts[geometry.pts.length - 1].x}
                  cy={geometry.pts[geometry.pts.length - 1].y}
                  r={5}
                  fill={strokeColor}
                  opacity={0.2}
                />
                <circle
                  cx={geometry.pts[geometry.pts.length - 1].x}
                  cy={geometry.pts[geometry.pts.length - 1].y}
                  r={2.5}
                  fill={strokeColor}
                />
              </g>
            )}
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
    </div>
  );
});
