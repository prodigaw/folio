import React from 'react';
import type { EquityMetrics } from '../../types/api';
import { SegmentedControl } from '../ui/Primitives';
import { directionBg, directionColor, fmtCompactMoney, fmtMoney, fmtPct } from '../../utils/format';
import {
  buildSmoothPath,
  type ChartPoint,
  type ComputedEquityCurve,
  type SubChartMode,
} from './equityCurveMath';

export interface EquityCurveSubChartProps {
  computed: ComputedEquityCurve;
  metrics?: EquityMetrics | null;
  monthlyList: NonNullable<EquityMetrics['monthly']>;
  subMode: SubChartMode;
  setSubMode: (mode: SubChartMode) => void;
  width: number;
  subHeight: number;
  padL: number;
  plotW: number;
  isHovering: boolean;
  hoverIdx: number | null;
  activePt: ChartPoint | null;
  privacy: boolean;
  handlePointer: (clientX: number, targetSvg?: SVGSVGElement | null) => void;
  setHoverIdx: (idx: number | null) => void;
}

export const EquityCurveSubChartPanel: React.FC<EquityCurveSubChartProps> = ({
  computed,
  metrics,
  monthlyList,
  subMode,
  setSubMode,
  width,
  subHeight,
  padL,
  plotW,
  isHovering,
  hoverIdx,
  activePt,
  privacy,
  handlePointer,
  setHoverIdx,
}) => {
  const effectiveSubMode: SubChartMode =
    subMode === 'monthly' && monthlyList.length === 0 ? 'underwater' : subMode;

  return (
            <div
              className="rounded-2xl p-3 sm:p-3.5 space-y-2.5"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                boxShadow: 'inset 0 0 0 1px var(--border)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SegmentedControl<SubChartMode>
                  size="xs"
                  ariaLabel="子图分析指标"
                  value={effectiveSubMode}
                  onChange={setSubMode}
                  options={[
                    { value: 'underwater', label: '回撤深度' },
                    { value: 'delta', label: '单期变动' },
                    { value: 'cash', label: '现金水位' },
                    ...(monthlyList.length > 0 ? [{ value: 'monthly' as const, label: '月度归因' }] : []),
                  ]}
                />

                <div className="num text-xs" style={{ color: 'var(--text-muted)' }}>
                  {effectiveSubMode === 'underwater' && (
                    <span>
                      {isHovering && activePt ? `该点 ${fmtPct(activePt.drawdownPct)} · ` : ''}
                      当前 <strong style={{ color: 'var(--text-secondary)' }}>{fmtPct(metrics?.current_drawdown_pct ?? computed.lastPt.drawdownPct)}</strong>
                      {' · '}最大回撤 <strong style={{ color: 'var(--market-down)' }}>{fmtPct(metrics?.max_drawdown_pct ?? computed.minDD)}</strong>
                    </span>
                  )}
                  {effectiveSubMode === 'delta' && activePt && (
                    <span>
                      {isHovering ? `${activePt.shortLabel} ` : '最新 '}
                      <strong style={{ color: directionColor(activePt.stepDeltaAmt) }}>
                        {fmtMoney(activePt.stepDeltaAmt, privacy, true)} ({fmtPct(activePt.stepDeltaPct)})
                      </strong>
                    </span>
                  )}
                  {effectiveSubMode === 'cash' && activePt && (
                    <span>
                      现金占比 <strong style={{ color: 'var(--accent)' }}>{activePt.cashRatioPct.toFixed(1)}%</strong>
                      {' · '}均值 <strong style={{ color: 'var(--text-secondary)' }}>{computed.avgCashPct.toFixed(1)}%</strong>
                    </span>
                  )}
                  {effectiveSubMode === 'monthly' && monthlyList.length > 0 && (
                    <span>
                      近 <strong style={{ color: 'var(--text-secondary)' }}>{Math.min(12, monthlyList.length)}</strong> 个月收益
                    </span>
                  )}
                </div>
              </div>

              {effectiveSubMode === 'monthly' && monthlyList.length > 0 ? (
                <div className="grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-12 gap-1.5 pt-0.5">
                  {monthlyList.slice(-12).map((m) => (
                    <div
                      key={m.month}
                      title={`${m.month}: ${fmtPct(m.pct)}`}
                      className="min-w-0 rounded-lg px-1.5 py-2 text-center num overflow-hidden"
                      style={{
                        backgroundColor: directionBg(m.pct),
                        boxShadow: 'inset 0 0 0 1px color-mix(in srgb, currentColor 10%, var(--border))',
                      }}
                    >
                      <div className="text-[10.5px] font-medium truncate" style={{ color: 'var(--text-secondary)' }}>
                        {m.month.length >= 7 ? m.month.slice(2) : m.month}
                      </div>
                      <div
                        className="text-[11.5px] font-bold mt-0.5 truncate"
                        style={{ color: directionColor(m.pct) }}
                      >
                        {fmtPct(m.pct)}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <svg
                  viewBox={`0 0 ${width} ${subHeight}`}
                  style={{ height: `${subHeight}px` }}
                  className="w-full overflow-hidden select-none touch-pan-y cursor-crosshair"
                  onMouseMove={(e) => handlePointer(e.clientX, e.currentTarget)}
                  onMouseLeave={() => setHoverIdx(null)}
                  onTouchStart={(e) => {
                    if (e.touches[0]) handlePointer(e.touches[0].clientX, e.currentTarget);
                  }}
                  onTouchMove={(e) => {
                    if (e.touches[0]) handlePointer(e.touches[0].clientX, e.currentTarget);
                  }}
                  onTouchEnd={() => setHoverIdx(null)}
                  onTouchCancel={() => setHoverIdx(null)}
                >
                  {effectiveSubMode === 'underwater' &&
                    (() => {
                      const subPlotH = subHeight - 10;
                      const safeMinDD = computed.minDD < -1e-6 ? computed.minDD : -1;
                      const coords = computed.pts.map((p) => {
                        const y = 3 + (p.drawdownPct / safeMinDD) * (subPlotH - 4);
                        return { x: p.x, y: Math.max(3, Math.min(subPlotH, Number.isFinite(y) ? y : 3)) };
                      });
                      const lineD = buildSmoothPath(coords);
                      const areaD = `${lineD} L${coords[coords.length - 1].x.toFixed(1)},3 L${coords[0].x.toFixed(1)},3 Z`;
                      return (
                        <g>
                          <line x1={padL} x2={padL + plotW} y1={3} y2={3} stroke="var(--border-strong)" strokeWidth="1" />
                          <path d={areaD} fill="var(--market-down-soft)" />
                          <path d={lineD} fill="none" stroke="var(--market-down)" strokeWidth="1.7" />
                          <text x={padL + plotW + 8} y={11} fontSize="10.5" fill="var(--text-muted)" className="num">
                            0.0%
                          </text>
                          <text x={padL + plotW + 8} y={subPlotH} fontSize="10.5" fill="var(--market-down)" className="num">
                            {fmtPct(computed.minDD)}
                          </text>
                        </g>
                      );
                    })()}

                  {effectiveSubMode === 'delta' &&
                    (() => {
                      const midY = subHeight / 2;
                      const halfH = (subHeight - 10) / 2;
                      const barW = Math.max(2, Math.min(12, plotW / computed.pts.length - 1.5));
                      return (
                        <g>
                          <line x1={padL} x2={padL + plotW} y1={midY} y2={midY} stroke="var(--border-strong)" strokeWidth="1" />
                          {computed.pts.map((p) => {
                            const ratio = Math.min(1, Math.abs(p.stepDeltaAmt) / computed.maxStepAbs);
                            const bh = Math.max(1.5, ratio * halfH);
                            const up = p.stepDeltaAmt >= 0;
                            return (
                              <rect
                                key={p.idx}
                                x={p.x - barW / 2}
                                y={up ? midY - bh : midY}
                                width={barW}
                                height={bh}
                                rx="1.5"
                                fill={up ? 'var(--market-up)' : 'var(--market-down)'}
                                opacity={hoverIdx === p.idx ? 1 : 0.78}
                              />
                            );
                          })}
                          <text x={padL + plotW + 8} y={midY + 3} fontSize="10.5" fill="var(--text-muted)" className="num">
                            $0
                          </text>
                        </g>
                      );
                    })()}

                  {effectiveSubMode === 'cash' &&
                    (() => {
                      const subPlotH = subHeight - 10;
                      const span = Math.max(5, computed.maxCashPct - computed.minCashPct + 4);
                      const baseMin = Math.max(0, computed.minCashPct - 2);
                      const coords = computed.pts.map((p) => {
                        const y = 4 + (1 - (p.cashRatioPct - baseMin) / span) * (subPlotH - 4);
                        return { x: p.x, y: Math.max(4, Math.min(subPlotH, y)) };
                      });
                      const lineD = buildSmoothPath(coords);
                      const areaD = `${lineD} L${coords[coords.length - 1].x.toFixed(1)},${subPlotH} L${coords[0].x.toFixed(1)},${subPlotH} Z`;
                      return (
                        <g>
                          <path d={areaD} fill="var(--accent-soft)" />
                          <path d={lineD} fill="none" stroke="var(--accent)" strokeWidth="1.8" />
                          <text x={padL + plotW + 8} y={12} fontSize="10.5" fill="var(--accent)" className="num">
                            {computed.maxCashPct.toFixed(1)}%
                          </text>
                          <text x={padL + plotW + 8} y={subPlotH} fontSize="10.5" fill="var(--text-muted)" className="num">
                            {baseMin.toFixed(0)}%
                          </text>
                        </g>
                      );
                    })()}

                  {isHovering && activePt && (
                    <line
                      x1={activePt.x}
                      x2={activePt.x}
                      y1={0}
                      y2={subHeight}
                      stroke="var(--text-secondary)"
                      strokeDasharray="2 2"
                      strokeWidth="1.2"
                    />
                  )}
                </svg>
              )}
            </div>
  );
};

export interface EquityCurveAttributionCardsProps {
  computed: ComputedEquityCurve;
  metrics?: EquityMetrics | null;
  attrColsClass: string;
  activeRangeMeta: { label: string };
  twrPct: number;
  alphaPct: number | null;
  benchRetPct: number | null;
  activeBenchSym: string;
  isSubAccountScoped: boolean;
  privacy: boolean;
}

export const EquityCurveAttributionCards: React.FC<EquityCurveAttributionCardsProps> = ({
  computed,
  metrics,
  attrColsClass,
  activeRangeMeta,
  twrPct,
  alphaPct,
  benchRetPct,
  activeBenchSym,
  isSubAccountScoped,
  privacy,
}) => (
        <div
          className={`grid ${attrColsClass} rounded-[var(--radius-control)] overflow-hidden`}
          style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
        >
          {/* 1. TWR & Benchmark Alpha */}
          <div className="min-w-0 p-3 sm:p-3.5 space-y-1">
            <div className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
              {activeRangeMeta.label} TWR / 超额 α
            </div>
            <div className="num text-[16.5px] sm:text-[17.5px] font-semibold tracking-tight flex items-baseline gap-1.5 truncate">
              <span style={{ color: directionColor(twrPct) }}>{fmtPct(twrPct)}</span>
              {alphaPct !== null && (
                <span className="text-xs font-semibold" style={{ color: directionColor(alphaPct) }}>
                  (α {fmtPct(alphaPct)})
                </span>
              )}
            </div>
            <div className="num text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
              {benchRetPct !== null
                ? `${activeBenchSym} ${fmtPct(benchRetPct)}`
                : !isSubAccountScoped && metrics?.mwr_pct !== null && metrics?.mwr_pct !== undefined
                  ? `MWR ${fmtPct(metrics.mwr_pct)} · ${fmtCompactMoney(computed.firstPt.total, privacy)} → ${fmtCompactMoney(computed.lastPt.total, privacy)}`
                  : `${fmtCompactMoney(computed.firstPt.total, privacy)} → ${fmtCompactMoney(computed.lastPt.total, privacy)}`}
            </div>
          </div>

          {/* 2. Period High / Low Corridor */}
          <div className="min-w-0 p-3 sm:p-3.5 space-y-1 border-l">
            <div className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
              区间高 / 低净值
            </div>
            <div className="num text-[16.5px] sm:text-[17.5px] font-semibold tracking-tight truncate">
              <span style={{ color: 'var(--market-up)' }}>{fmtCompactMoney(computed.peakPt.total, privacy)}</span>
              <span className="mx-1 font-normal" style={{ color: 'var(--text-muted)' }}>
                /
              </span>
              <span style={{ color: 'var(--market-down)' }}>{fmtCompactMoney(computed.troughPt.total, privacy)}</span>
            </div>
            <div className="num text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
              振幅{' '}
              {computed.troughPt.total > 0
                ? `${(((computed.peakPt.total - computed.troughPt.total) / computed.troughPt.total) * 100).toFixed(2)}%`
                : '—'}{' '}
              · 均现 {computed.avgCashPct.toFixed(1)}%
            </div>
          </div>

          {/* 3. Max Drawdown & Recovery */}
          <div
            className={`min-w-0 p-3 sm:p-3.5 space-y-1 ${
              attrColsClass === 'grid-cols-4' ? 'border-l' : 'border-t'
            }`}
          >
            <div className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
              最大回撤
            </div>
            <div
              className="num text-[16.5px] sm:text-[17.5px] font-semibold tracking-tight truncate"
              style={{ color: 'var(--market-down)' }}
            >
              {fmtPct(isSubAccountScoped ? computed.minDD : (metrics?.max_drawdown_pct ?? computed.minDD))}
            </div>
            <div className="num text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
              当前 {fmtPct(isSubAccountScoped ? computed.lastPt.drawdownPct : (metrics?.current_drawdown_pct ?? computed.lastPt.drawdownPct))}
              {metrics?.recovered_day ? ' · 已创新高' : ''}
            </div>
          </div>

          {/* 4. Annualized Volatility / Win Rate */}
          <div
            className={`min-w-0 p-3 sm:p-3.5 space-y-1 border-l ${
              attrColsClass === 'grid-cols-4' ? '' : 'border-t'
            }`}
          >
            <div className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
              年化波动 / 胜率
            </div>
            <div className="num text-[16.5px] sm:text-[17.5px] font-semibold tracking-tight truncate">
              {metrics?.annualized_volatility !== null && metrics?.annualized_volatility !== undefined
                ? `${metrics.annualized_volatility.toFixed(1)}%`
                : '—'}
              <span className="mx-1 font-normal" style={{ color: 'var(--text-muted)' }}>
                /
              </span>
              <span style={{ color: 'var(--accent)' }}>
                {metrics?.win_rate_pct !== null && metrics?.win_rate_pct !== undefined
                  ? `${metrics.win_rate_pct.toFixed(1)}%`
                  : '—'}
              </span>
            </div>
            <div className="num text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
              {!isSubAccountScoped && metrics?.sharpe_ratio !== null && metrics?.sharpe_ratio !== undefined ? (
                <>
                  夏普 {metrics.sharpe_ratio.toFixed(2)}
                  {metrics.sortino_ratio !== null && metrics.sortino_ratio !== undefined
                    ? ` · 索提诺 ${metrics.sortino_ratio.toFixed(2)}`
                    : ''}
                </>
              ) : (
                <>
                  {metrics?.best_day ? `佳 ${fmtPct(metrics.best_day.pct)}` : `涨 ${metrics?.winning_days ?? 0}`}
                  {metrics?.worst_day ? ` · 差 ${fmtPct(metrics.worst_day.pct)}` : ` · 跌 ${metrics?.losing_days ?? 0}`}
                </>
              )}
            </div>
          </div>
        </div>
);
