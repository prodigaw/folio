import React, { useMemo, useState } from 'react';
import { fmtCompactMoney } from '../../utils/format';

export interface MonteCarloFanPoint {
  month: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

function buildNiceTicks(minVal: number, maxVal: number, count = 4): number[] {
  const rawStep = (maxVal - minVal) / Math.max(1, count - 1);
  if (!(rawStep > 0) || !Number.isFinite(rawStep)) return [minVal, maxVal];
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;
  const start = Math.floor(minVal / step) * step;
  const end = Math.ceil(maxVal / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step * 0.01 && ticks.length < 7; v += step) {
    ticks.push(v);
  }
  return ticks.length >= 2 ? ticks : [minVal, maxVal];
}

export const MonteCarloFanChart: React.FC<{
  points: MonteCarloFanPoint[];
  privacy: boolean;
}> = React.memo(({ points, privacy }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const chart = useMemo(() => {
    if (points.length < 2) return null;
    const W = 460;
    const H = 224;
    const padLeft = 58;
    const padRight = 56;
    const padTop = 26;
    const padBot = 26;
    const allVals = points.flatMap((p) => [p.p10, p.p90]);
    const rawMin = Math.min(...allVals) * 0.96;
    const rawMax = Math.max(...allVals) * 1.04;
    const yTicks = buildNiceTicks(rawMin, rawMax, 4);
    const minV = yTicks[0];
    const maxV = yTicks[yTicks.length - 1];
    const span = Math.max(1, maxV - minV);
    const maxMonth = Math.max(12, points[points.length - 1].month || 12);
    const xAt = (m: number) => padLeft + (m / maxMonth) * (W - padLeft - padRight);
    const yAt = (v: number) => H - padBot - ((v - minV) / span) * (H - padTop - padBot);

    const area = (upperKey: 'p90' | 'p75', lowerKey: 'p10' | 'p25') => {
      const top = points.map((p) => `${xAt(p.month).toFixed(1)},${yAt(p[upperKey]).toFixed(1)}`).join(' ');
      const bot = [...points]
        .reverse()
        .map((p) => `${xAt(p.month).toFixed(1)},${yAt(p[lowerKey]).toFixed(1)}`)
        .join(' ');
      return `${top} ${bot}`;
    };

    const medianLine = points.map((p) => `${xAt(p.month).toFixed(1)},${yAt(p.p50).toFixed(1)}`).join(' ');
    const upperLine = points.map((p) => `${xAt(p.month).toFixed(1)},${yAt(p.p90).toFixed(1)}`).join(' ');
    const lowerLine = points.map((p) => `${xAt(p.month).toFixed(1)},${yAt(p.p10).toFixed(1)}`).join(' ');
    const first = points[0];
    const last = points[points.length - 1];
    const lastX = xAt(last.month);
    const baseY = yAt(first.p50);
    const plotW = W - padLeft - padRight;

    const coords = points.map((pt) => ({
      month: pt.month,
      x: xAt(pt.month),
      y90: yAt(pt.p90),
      y50: yAt(pt.p50),
      y10: yAt(pt.p10),
    }));
    const endCoord = coords[coords.length - 1];
    const endLabels = [
      { key: 'P90', color: 'var(--market-up)', y: endCoord.y90 },
      { key: 'P50', color: 'var(--accent)', y: endCoord.y50 },
      { key: 'P10', color: 'var(--market-down)', y: endCoord.y10 },
    ].sort((a, b) => a.y - b.y);
    const minGap = 13;
    for (let i = 1; i < endLabels.length; i++) {
      if (endLabels[i].y - endLabels[i - 1].y < minGap) {
        endLabels[i].y = endLabels[i - 1].y + minGap;
      }
    }
    const maxY = H - padBot;
    if (endLabels[endLabels.length - 1].y > maxY) {
      endLabels[endLabels.length - 1].y = maxY;
      for (let i = endLabels.length - 2; i >= 0; i--) {
        if (endLabels[i + 1].y - endLabels[i].y < minGap) {
          endLabels[i].y = Math.max(padTop, endLabels[i + 1].y - minGap);
        }
      }
    }

    return {
      W,
      H,
      padLeft,
      padRight,
      padTop,
      padBot,
      yTicks,
      maxMonth,
      plotW,
      areaP90P10: area('p90', 'p10'),
      areaP75P25: area('p75', 'p25'),
      medianLine,
      upperLine,
      lowerLine,
      first,
      last,
      lastX,
      baseY,
      coords,
      endLabels,
      midX: xAt(maxMonth * 0.5),
      tickLines: yTicks.map((val) => ({ val, y: yAt(val) })),
    };
  }, [points]);

  if (!chart) return null;

  const activePt = hoverIdx != null && points[hoverIdx] ? points[hoverIdx] : null;
  const activeCoord = hoverIdx != null && chart.coords[hoverIdx] ? chart.coords[hoverIdx] : null;

  const handleTouch = (clientX: number, rect: DOMRect) => {
    if (rect.width <= 0 || chart.coords.length === 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * chart.W;
    const norm = Math.max(0, Math.min(1, (svgX - chart.padLeft) / Math.max(1, chart.plotW)));
    setHoverIdx(Math.round(norm * (chart.coords.length - 1)));
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 border-t-2 border-dashed" style={{ borderColor: 'var(--market-up)' }} />
            乐观 P90
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3 rounded" style={{ backgroundColor: 'var(--accent)' }} />
            中位 P50
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 border-t-2 border-dashed" style={{ borderColor: 'var(--market-down)' }} />
            悲观 P10
          </span>
        </div>
        {activePt ? (
          <span className="num" style={{ color: 'var(--text-secondary)' }}>
            M+{activePt.month}: P10 {fmtCompactMoney(activePt.p10, privacy)} · P50{' '}
            <strong style={{ color: 'var(--text)' }}>{fmtCompactMoney(activePt.p50, privacy)}</strong> · P90{' '}
            {fmtCompactMoney(activePt.p90, privacy)}
          </span>
        ) : (
          <span className="num">基准净值: {fmtCompactMoney(chart.first.p50, privacy)}</span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${chart.W} ${chart.H}`}
        className="w-full h-52 select-none touch-pan-y"
        role="img"
        aria-label="12个月蒙特卡洛分位预测图"
        onMouseLeave={() => setHoverIdx(null)}
        onTouchStart={(e) => {
          if (e.touches[0]) handleTouch(e.touches[0].clientX, e.currentTarget.getBoundingClientRect());
        }}
        onTouchMove={(e) => {
          if (e.touches[0]) handleTouch(e.touches[0].clientX, e.currentTarget.getBoundingClientRect());
        }}
        onTouchEnd={() => setHoverIdx(null)}
        onTouchCancel={() => setHoverIdx(null)}
      >
        {chart.tickLines.map((tk, idx) => (
          <g key={idx}>
            <line
              x1={chart.padLeft}
              y1={tk.y}
              x2={chart.W - chart.padRight}
              y2={tk.y}
              stroke="var(--border)"
              strokeDasharray="3 4"
            />
            <text
              x={chart.padLeft - 6}
              y={tk.y + 3.5}
              textAnchor="end"
              fontSize="10"
              fill="var(--text-muted)"
              className="num"
            >
              {fmtCompactMoney(tk.val, privacy)}
            </text>
          </g>
        ))}
        {/* Current NAV horizontal reference baseline */}
        <line
          x1={chart.padLeft}
          y1={chart.baseY}
          x2={chart.W - chart.padRight}
          y2={chart.baseY}
          stroke="var(--text-muted)"
          strokeWidth="1"
          strokeDasharray="2 3"
          opacity="0.55"
        />
        <polygon points={chart.areaP90P10} fill="var(--accent)" opacity="0.11" />
        <polygon points={chart.areaP75P25} fill="var(--accent)" opacity="0.24" />
        <polyline points={chart.upperLine} fill="none" stroke="var(--market-up)" strokeWidth="1.4" strokeDasharray="3 3" opacity="0.85" />
        <polyline points={chart.lowerLine} fill="none" stroke="var(--market-down)" strokeWidth="1.4" strokeDasharray="3 3" opacity="0.85" />
        <polyline points={chart.medianLine} fill="none" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        {activeCoord && (
          <g>
            <line
              x1={activeCoord.x}
              y1={chart.padTop}
              x2={activeCoord.x}
              y2={chart.H - chart.padBot}
              stroke="var(--text-muted)"
              strokeWidth="1"
              strokeDasharray="2 2"
              opacity="0.7"
            />
            <circle cx={activeCoord.x} cy={activeCoord.y90} r="3.6" fill="var(--market-up)" />
            <circle cx={activeCoord.x} cy={activeCoord.y50} r="4.2" fill="var(--accent)" />
            <circle cx={activeCoord.x} cy={activeCoord.y10} r="3.6" fill="var(--market-down)" />
          </g>
        )}
        <circle cx={chart.lastX} cy={chart.coords[chart.coords.length - 1].y90} r="3.2" fill="var(--market-up)" />
        <circle cx={chart.lastX} cy={chart.coords[chart.coords.length - 1].y50} r="3.6" fill="var(--accent)" />
        <circle cx={chart.lastX} cy={chart.coords[chart.coords.length - 1].y10} r="3.2" fill="var(--market-down)" />
        {chart.endLabels.map((lbl) => (
          <text
            key={lbl.key}
            x={chart.lastX + 6}
            y={lbl.y + 3.5}
            fontSize="10"
            fontWeight="600"
            fill={lbl.color}
            className="num"
          >
            {lbl.key}
          </text>
        ))}
        <text x={chart.padLeft} y={chart.H - 6} fontSize="11" fill="var(--text-muted)">
          现在
        </text>
        <text x={chart.midX} y={chart.H - 6} textAnchor="middle" fontSize="11" fill="var(--text-muted)">
          +6M
        </text>
        <text x={chart.lastX} y={chart.H - 6} textAnchor="end" fontSize="11" fill="var(--text-muted)">
          +12M
        </text>
        {/* Interactive hit zones for each month */}
        {chart.coords.map((c, idx) => {
          const stepW = chart.plotW / Math.max(1, chart.coords.length - 1);
          const rx = Math.max(chart.padLeft, c.x - stepW / 2);
          const rw = Math.min(chart.W - chart.padRight, c.x + stepW / 2) - rx;
          return (
            <rect
              key={c.month}
              x={rx}
              y={chart.padTop}
              width={Math.max(4, rw)}
              height={chart.H - chart.padTop - chart.padBot}
              fill="transparent"
              style={{ cursor: 'crosshair' }}
              onMouseEnter={() => setHoverIdx(idx)}
              onClick={() => setHoverIdx((cur) => (cur === idx ? null : idx))}
            />
          );
        })}
      </svg>
    </div>
  );
});
