import React, { Suspense, lazy, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Layers,
  RotateCcw,
} from 'lucide-react';
import type { BenchmarkSymbol } from '../../context/PreferencesContext';
import type { CurveRange, EquityMetrics, EquitySnapshot } from '../../types/api';
import { AnimatedNumber, DeltaPill, EmptyState, SegmentedControl, Skeleton } from '../ui/Primitives';
import { directionBg, directionColor, fmtCompactMoney, fmtMoney, fmtPct } from '../../utils/format';
import {
  computeEquityCurve,
  formatAxisDollar,
  RANGES,
  VIEW_MODES,
  type ChartPoint,
  type LivePortfolioSummary,
  type SubChartMode,
} from './equityCurveMath';
const loadEquityCurveSubCharts = () => import('./EquityCurveSubCharts');
const EquityCurveSubChartPanel = lazy(() =>
  loadEquityCurveSubCharts().then((m) => ({ default: m.EquityCurveSubChartPanel }))
);
const EquityCurveAttributionCards = lazy(() =>
  loadEquityCurveSubCharts().then((m) => ({ default: m.EquityCurveAttributionCards }))
);

export type { LivePortfolioSummary } from './equityCurveMath';

export const EquityCurveChart: React.FC<{
  rows: EquitySnapshot[];
  metrics?: EquityMetrics | null;
  range: CurveRange;
  onRangeChange: (r: CurveRange) => void;
  benchmark?: BenchmarkSymbol;
  onBenchmarkChange?: (b: BenchmarkSymbol) => void;
  privacy: boolean;
  loading?: boolean;
  liveSummary?: LivePortfolioSummary;
  chartHeight?: number;
  compactHero?: boolean;
  showSubChart?: boolean;
  showAttribution?: boolean;
  mobileStream?: boolean;
}> = React.memo(({
  rows,
  metrics,
  range,
  onRangeChange,
  benchmark = '',
  onBenchmarkChange,
  privacy,
  loading,
  liveSummary,
  chartHeight,
  compactHero = false,
  showSubChart = true,
  showAttribution = true,
  mobileStream = false,
}) => {
  const uid = useId().replace(/:/g, '');
  const gradTotalId = `folioTotalAssetGrad-${uid}`;
  const gradCashId = `folioCashBandGrad-${uid}`;
  const gradIntradayUpId = `folioIntradayUpGrad-${uid}`;
  const gradIntradayDownId = `folioIntradayDownGrad-${uid}`;
  const clipUpId = `folioIntradayUpClip-${uid}`;
  const clipDownId = `folioIntradayDownClip-${uid}`;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [boxWidth, setBoxWidth] = useState<number>(960);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [showComposition, setShowComposition] = useState<boolean>(!mobileStream);
  const [showCostLine, setShowCostLine] = useState<boolean>(false);
  const [showExtrema, setShowExtrema] = useState<boolean>(!mobileStream);
  const [subMode, setSubMode] = useState<SubChartMode>('underwater');
  const [detailsExpanded, setDetailsExpanded] = useState<boolean>(false);

  // Measure actual DOM width for 1:1 native pixel rendering across desktop & mobile
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let raf: number | null = null;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 120) {
        setBoxWidth(w);
      }
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (raf !== null) return;
        raf = window.requestAnimationFrame(() => {
          raf = null;
          measure();
        });
      });
      ro.observe(el);
      return () => {
        ro.disconnect();
        if (raf !== null) window.cancelAnimationFrame(raf);
      };
    }
  }, []);

  // Reset hover index when range, mode, or row count changes
  useEffect(() => {
    setHoverIdx(null);
  }, [range, benchmark, rows.length]);

  const isMobile = mobileStream || boxWidth < 560;
  const isTablet = !mobileStream && boxWidth >= 560 && boxWidth < 900;
  const isWideHero = !mobileStream && boxWidth >= 820;
  const attrColsClass = boxWidth >= 780 ? 'grid-cols-4' : 'grid-cols-2';
  const width = Math.max(300, boxWidth);
  const height = mobileStream
    ? 176
    : chartHeight
    ? Math.max(180, Math.min(680, chartHeight))
    : isMobile
    ? 232
    : isTablet
    ? 275
    : 310;
  const subHeight = isMobile ? 58 : 70;
  const padL = mobileStream ? 6 : isMobile ? 10 : 18;
  const padR = mobileStream ? 54 : isMobile ? 62 : 82;
  const padT = mobileStream ? 14 : isMobile ? 26 : 32;
  const padB = mobileStream ? 22 : isMobile ? 28 : 32;
  const plotW = Math.max(120, width - padL - padR);
  const plotH = Math.max(110, height - padT - padB);

  const benchSeries = useMemo(() => metrics?.benchmark_series ?? [], [metrics?.benchmark_series]);
  const compareMode = Boolean(benchmark && benchSeries.length >= 2);
  const intradayPctMode = range === '1d' && !compareMode;
  const activeBenchSym = benchmark || metrics?.benchmark_symbol || 'SPY';
  const isSubAccountScoped = Boolean(liveSummary?.accountScope && liveSummary.accountScope !== 'ALL');

  const computed = useMemo(
    () =>
      computeEquityCurve({
        rows,
        benchSeries,
        compareMode,
        intradayPctMode,
        liveSummary,
        isSubAccountScoped,
        range,
        showComposition,
        showCostLine,
        padL,
        padT,
        plotW,
        plotH,
        isMobile,
      }),
    [
      rows,
      benchSeries,
      compareMode,
      intradayPctMode,
      liveSummary,
      isSubAccountScoped,
      range,
      showComposition,
      showCostLine,
      padL,
      padT,
      plotW,
      plotH,
      isMobile,
    ]
  );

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

  const handlePointer = (clientX: number, targetSvg?: SVGSVGElement | null) => {
    const el = targetSvg ?? svgRef.current;
    if (!el || !computed) return;
    const rect =
      targetSvg && targetSvg !== svgRef.current
        ? targetSvg.getBoundingClientRect()
        : (svgRectRef.current ?? el.getBoundingClientRect());
    if (!targetSvg || targetSvg === svgRef.current) {
      svgRectRef.current = rect;
    }
    if (rect.width <= 0) return;
    const relX = ((clientX - rect.left) / rect.width) * width;
    const ratio = Math.max(0, Math.min(1, (relX - padL) / plotW));
    const idx = Math.round(ratio * (computed.pts.length - 1));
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

  const activePt = useMemo(() => {
    if (!computed) return null;
    if (hoverIdx !== null && computed.pts[hoverIdx]) {
      return computed.pts[hoverIdx];
    }
    return computed.lastPt;
  }, [computed, hoverIdx]);

  const isHovering = hoverIdx !== null && Boolean(computed?.pts[hoverIdx]);
  const strokeColor = computed?.isUp ? 'var(--market-up)' : 'var(--market-down)';
  const softFillColor = computed?.isUp ? 'var(--market-up-soft)' : 'var(--market-down-soft)';
  const activePointUp = intradayPctMode
    ? (activePt?.periodDeltaPct ?? 0) >= 0
    : Boolean(computed?.isUp);
  const activePointColor = activePointUp ? 'var(--market-up)' : 'var(--market-down)';
  const activePointSoftFill = activePointUp ? 'var(--market-up-soft)' : 'var(--market-down-soft)';
  const getPointY = (p: ChartPoint) => (compareMode ? p.yPortPct : intradayPctMode ? p.yIntradayPct : p.yTotal);

  const periodReturnAmt = computed ? computed.lastPt.periodDeltaAmt : (metrics?.total_return_amt ?? 0);
  const periodReturnPct = computed ? computed.lastPt.periodDeltaPct : (metrics?.total_return_pct ?? 0);
  const twrPct = isSubAccountScoped
    ? (computed ? computed.lastPt.portPct : periodReturnPct)
    : (metrics?.twr_pct ?? periodReturnPct);
  const benchRetPct = metrics?.benchmark_return_pct ?? (computed ? computed.lastPt.benchPct : null);
  const alphaPct = benchRetPct !== null ? twrPct - benchRetPct : (metrics?.alpha_pct ?? null);

  const activeRangeMeta = RANGES.find((r) => r.key === range) ?? RANGES[2];
  const monthlyList = metrics?.monthly ?? [];

  const cashAccountEntries = useMemo(() => {
    const map = liveSummary?.cashByAccount;
    if (!map) return [];
    return Object.entries(map).filter(([, val]) => val > 0);
  }, [liveSummary?.cashByAccount]);

  return (
    <div ref={containerRef} className={mobileStream ? 'space-y-2' : 'space-y-4'}>
      {/* 1. Nova Hero Header: Big Confident NAV + Soft Composition Card (desktop/card mode) */}
      {!mobileStream && (
      <div className={`flex ${isWideHero ? 'flex-row items-stretch justify-between gap-6' : 'flex-col gap-4'}`}>
        {/* Left: Primary NAV & Period Return */}
        <div className="min-w-0 flex flex-col justify-center space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className="inline-flex items-center gap-1.5 font-medium"
              style={{ color: isHovering ? 'var(--accent)' : 'var(--text-secondary)' }}
            >
              <span
                className={`h-2 w-2 rounded-full ${isHovering ? '' : 'pulse-dot'}`}
                style={{ backgroundColor: isHovering ? 'var(--accent)' : 'var(--status-success)' }}
              />
              {isHovering ? `历史快照 · ${activePt?.label}` : '含现金总资产 (Total NAV)'}
            </span>

            {isSubAccountScoped && (
              <span
                className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {liveSummary?.accountScope}
              </span>
            )}

            <span className="num text-xs" style={{ color: 'var(--text-muted)' }}>
              {isHovering
                ? `较${activeRangeMeta.label}期初 (${computed?.firstPt.shortLabel})`
                : computed
                ? `${computed.firstPt.shortLabel} → ${computed.lastPt.shortLabel}`
                : activeRangeMeta.desc}
            </span>

            {isHovering && (
              <button
                type="button"
                onClick={() => setHoverIdx(null)}
                className="press inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer hover:opacity-85"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <RotateCcw className="h-3 w-3" /> 复位
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1.5">
            <div
              className={`num font-semibold tracking-[-0.03em] leading-none ${
                compactHero ? 'text-[30px] sm:text-[34px]' : 'text-[34px] sm:text-[42px]'
              }`}
              style={{ color: 'var(--text)' }}
            >
              <AnimatedNumber
                value={activePt ? activePt.total : liveSummary ? liveSummary.total : null}
                format={(v) => fmtMoney(v, privacy)}
                fallback={privacy ? '••••' : '—'}
                disabled={privacy || isHovering}
              />
            </div>

            {activePt && (
              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const shownAmt = isHovering ? activePt.periodDeltaAmt : periodReturnAmt;
                  const shownPct = isHovering ? activePt.periodDeltaPct : periodReturnPct;
                  const shownAlpha = isHovering ? activePt.alphaPct : alphaPct;
                  return (
                    <>
                      <span
                        className="num text-[15px] font-semibold inline-flex items-center gap-0.5"
                        style={{ color: directionColor(shownAmt) }}
                      >
                        {shownAmt >= 0 ? (
                          <ArrowUpRight className="h-4 w-4 shrink-0" />
                        ) : (
                          <ArrowDownRight className="h-4 w-4 shrink-0" />
                        )}
                        {fmtMoney(shownAmt, privacy, true)}
                      </span>

                      <DeltaPill value={shownPct} text={fmtPct(shownPct)} />

                      {!isHovering && Math.abs(twrPct - periodReturnPct) >= 0.05 && (
                        <span
                          className="num rounded-full px-2 py-0.5 text-[11px] font-medium"
                          style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
                        >
                          TWR {fmtPct(twrPct)}
                        </span>
                      )}

                      {shownAlpha !== null && (
                        <span
                          className="num rounded-full px-2 py-0.5 text-[11px] font-semibold"
                          style={{
                            backgroundColor: directionBg(shownAlpha),
                            color: directionColor(shownAlpha),
                          }}
                        >
                          α vs {activeBenchSym} {fmtPct(shownAlpha)}
                        </span>
                      )}
                    </>
                  );
                })()}
              </div>
            )}
          </div>
        </div>

        {/* Right: De-cardified Hairline Asset Composition Strip (Holdings MV + Cash) */}
        {activePt && (
          <div
            className={`${
              isWideHero ? 'w-[360px] xl:w-[400px] shrink-0 pl-5' : 'w-full pt-3'
            } space-y-2.5`}
            style={{
              borderLeft: isWideHero ? '1px solid var(--border)' : undefined,
              borderTop: !isWideHero ? '1px solid var(--border)' : undefined,
            }}
          >
            <div className="flex items-center justify-between gap-3 text-xs num">
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: strokeColor }} />
                <span style={{ color: 'var(--text-muted)' }}>持仓</span>
                <strong className="truncate font-semibold">{fmtMoney(activePt.marketValue, privacy)}</strong>
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {activePt.mvRatioPct.toFixed(1)}%
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: 'var(--accent)' }} />
                <span style={{ color: 'var(--text-muted)' }}>现金</span>
                <strong className="truncate font-semibold" style={{ color: 'var(--accent)' }}>
                  {fmtMoney(activePt.cash, privacy)}
                </strong>
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {activePt.cashRatioPct.toFixed(1)}%
                </span>
              </span>
            </div>

            <div
              className="h-2 w-full rounded-full overflow-hidden flex gap-0.5 p-[1px]"
              style={{ backgroundColor: 'var(--surface-inset)' }}
            >
              <div
                className="h-full rounded-l-full transition-all duration-150"
                style={{
                  width: `${Math.max(3, Math.min(97, activePt.mvRatioPct))}%`,
                  backgroundColor: strokeColor,
                }}
                title={`证券持仓市值占比 ${activePt.mvRatioPct.toFixed(1)}%`}
              />
              <div
                className="h-full rounded-r-full flex-1 transition-all duration-150"
                style={{ backgroundColor: 'var(--accent)' }}
                title={`账户现金占比 ${activePt.cashRatioPct.toFixed(1)}%`}
              />
            </div>

            <div
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs num"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>
                成本 {fmtCompactMoney(activePt.costBasis, privacy)} · 浮盈{' '}
                <strong style={{ color: directionColor(activePt.unrealizedPL) }}>
                  {fmtMoney(activePt.unrealizedPL, privacy, true)}
                </strong>
              </span>
              {!isSubAccountScoped && cashAccountEntries.length > 1 && (
                <span
                  className="truncate text-[11px]"
                  title={cashAccountEntries.map(([k, v]) => `${k}: ${fmtMoney(v, privacy)}`).join(' | ')}
                >
                  {cashAccountEntries.length} 户现金汇总
                </span>
              )}
            </div>
          </div>
        )}
      </div>
      )}

      {/* 2. Pill Control Bar: Ranges | View Mode + Filter Chips (desktop/card mode) */}
      {!mobileStream && (
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex items-center overflow-x-auto no-scrollbar -mx-1 px-1">
          <div
            className="grid grid-cols-5 sm:inline-flex items-center gap-0.5 rounded-[10px] p-[3px] w-full sm:w-auto shrink-0"
            style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            {RANGES.map((r) => {
              const active = r.key === range;
              return (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => onRangeChange(r.key)}
                  title={r.desc}
                  style={active ? { boxShadow: 'var(--shadow-thumb)' } : undefined}
                  className={`press rounded-[7.5px] px-3.5 sm:px-4 min-w-[50px] h-7.5 text-[12.5px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[var(--surface-raised)] text-[var(--text)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {r.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onBenchmarkChange && (
            <SegmentedControl<BenchmarkSymbol>
              size="xs"
              ariaLabel="净值对比基准"
              value={benchmark}
              onChange={onBenchmarkChange}
              options={VIEW_MODES.map((m) => ({
                value: m.key,
                label: m.key === '' && range === '1d' ? '日内涨跌 (%)' : m.shortLabel,
              }))}
            />
          )}

          {!compareMode && (
            <div className="flex flex-wrap items-center gap-1.5">
              {!intradayPctMode && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowComposition(!showComposition)}
                    style={
                      showComposition
                        ? undefined
                        : { boxShadow: 'inset 0 0 0 1px var(--border)' }
                    }
                    className={`press inline-flex items-center gap-1.5 rounded-full px-3 h-8 text-xs font-semibold transition-colors cursor-pointer ${
                      showComposition
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] hover:brightness-105'
                        : 'bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                    }`}
                    title="叠加展示持仓市值曲线与现金安全垫分层"
                  >
                    <Layers className="h-3.5 w-3.5" />
                    <span>持仓/现金</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowCostLine(!showCostLine)}
                    style={
                      showCostLine
                        ? undefined
                        : { boxShadow: 'inset 0 0 0 1px var(--border)' }
                    }
                    className={`press inline-flex items-center gap-1 rounded-full px-3 h-8 text-xs font-semibold transition-colors cursor-pointer ${
                      showCostLine
                        ? 'bg-[var(--status-warning-soft)] text-[var(--status-warning)] hover:brightness-105'
                        : 'bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                    }`}
                    title="叠加展示含现金总成本基准线"
                  >
                    <span>成本线</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setShowExtrema(!showExtrema)}
                style={{
                  boxShadow: showExtrema
                    ? 'inset 0 0 0 1px var(--border-strong)'
                    : 'inset 0 0 0 1px var(--border)',
                }}
                className={`press hidden sm:inline-flex items-center gap-1 rounded-full px-3 h-8 text-xs font-semibold transition-colors cursor-pointer ${
                  showExtrema
                    ? 'bg-[var(--surface-raised)] text-[var(--text)] hover:bg-[var(--surface-hover)]'
                    : 'bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                }`}
                title="显示区间最高与最低净值标记"
              >
                <span>极值</span>
              </button>
            </div>
          )}
        </div>
      </div>
      )}

      {/* 3. Interactive SVG Curve Canvas */}
      {loading && !computed ? (
        <div style={{ height: `${height}px` }}>
          <Skeleton className="h-full w-full rounded-2xl" />
        </div>
      ) : !computed ? (
        <div
          className="subtle-surface flex items-center justify-center rounded-2xl"
          style={{ height: `${height}px` }}
        >
          <EmptyState
            compact
            icon={<Activity className="h-4 w-4" />}
            title="净值快照累积中（需要至少 2 个采样点绘制曲线）"
          />
        </div>
      ) : (
        <div className={`relative ${mobileStream ? 'space-y-2' : 'space-y-3'}`}>
          {/* Minimal Inline Legend */}
          {(!mobileStream || compareMode || intradayPctMode) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            {compareMode ? (
              <>
                <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: strokeColor }} />
                  组合收益 (TWR)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block w-3.5 border-t-2 border-dashed" style={{ borderColor: 'var(--text-muted)' }} />
                  {benchmark} 基准
                </span>
              </>
            ) : intradayPctMode ? (
              <>
                <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
                  <span className="inline-flex items-center gap-0.5">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: 'var(--market-up)' }} />
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: 'var(--market-down)' }} />
                  </span>
                  日内涨跌幅 (%)
                </span>
                <span className="inline-flex items-center gap-1.5 num">
                  <span className="inline-block w-3.5 border-t-2 border-dashed" style={{ borderColor: 'var(--text-secondary)' }} />
                  0.00% 期初基准 ({computed.firstPt.shortLabel})
                </span>
              </>
            ) : (
              <>
                <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: strokeColor }} />
                  总资产
                </span>
                {showComposition && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block w-3.5 border-t-2 border-dashed" style={{ borderColor: 'var(--accent)' }} />
                    持仓市值（阴影为现金）
                  </span>
                )}
                {showCostLine && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block w-3.5 border-t-2 border-dashed" style={{ borderColor: 'var(--status-warning)' }} />
                    含现总成本
                  </span>
                )}
              </>
            )}
          </div>
          )}

          {/* Mobile Touch Scrubbing Live Pill Bar */}
          {isMobile && isHovering && activePt && (
            <div className="popover-surface rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs num">
              <div className="flex items-center gap-2">
                <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {activePt.shortLabel}
                </span>
                <span className="font-bold text-sm">{fmtMoney(activePt.total, privacy)}</span>
              </div>
              <div className="flex items-center gap-2">
                <span style={{ color: 'var(--text-muted)' }}>
                  持仓 {fmtCompactMoney(activePt.marketValue, privacy)} + 现金 {fmtCompactMoney(activePt.cash, privacy)}
                </span>
                <DeltaPill value={activePt.periodDeltaPct} text={fmtPct(activePt.periodDeltaPct)} />
              </div>
            </div>
          )}

          <svg
            ref={svgRef}
            viewBox={`0 0 ${width} ${height}`}
            style={{ height: `${height}px` }}
            className="w-full select-none touch-pan-y overflow-visible cursor-crosshair"
            onMouseEnter={() => {
              svgRectRef.current = svgRef.current?.getBoundingClientRect() ?? null;
            }}
            onMouseMove={(e) => handlePointer(e.clientX)}
            onMouseLeave={clearHover}
            onTouchStart={(e) => {
              svgRectRef.current = svgRef.current?.getBoundingClientRect() ?? null;
              if (e.touches[0]) handlePointer(e.touches[0].clientX);
            }}
            onTouchMove={(e) => {
              if (e.touches[0]) handlePointer(e.touches[0].clientX);
            }}
            onTouchEnd={clearHover}
            onTouchCancel={clearHover}
          >
            <defs>
              <linearGradient id={gradTotalId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={strokeColor} stopOpacity="0.26" />
                <stop offset="68%" stopColor={strokeColor} stopOpacity="0.06" />
                <stop offset="100%" stopColor={strokeColor} stopOpacity="0.00" />
              </linearGradient>
              <linearGradient id={gradCashId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.05" />
              </linearGradient>
              <linearGradient
                id={gradIntradayUpId}
                gradientUnits="userSpaceOnUse"
                x1="0"
                y1={padT}
                x2="0"
                y2={Math.max(padT + 1, computed.zeroIntraPctY)}
              >
                <stop offset="0%" stopColor="var(--market-up)" stopOpacity="0.38" />
                <stop offset="65%" stopColor="var(--market-up)" stopOpacity="0.16" />
                <stop offset="100%" stopColor="var(--market-up)" stopOpacity="0.04" />
              </linearGradient>
              <linearGradient
                id={gradIntradayDownId}
                gradientUnits="userSpaceOnUse"
                x1="0"
                y1={computed.zeroIntraPctY}
                x2="0"
                y2={Math.max(computed.zeroIntraPctY + 1, padT + plotH)}
              >
                <stop offset="0%" stopColor="var(--market-down)" stopOpacity="0.04" />
                <stop offset="35%" stopColor="var(--market-down)" stopOpacity="0.16" />
                <stop offset="100%" stopColor="var(--market-down)" stopOpacity="0.38" />
              </linearGradient>
              <clipPath id={clipUpId}>
                <rect x={padL - 4} y={0} width={plotW + 8} height={Math.max(0, computed.zeroIntraPctY)} />
              </clipPath>
              <clipPath id={clipDownId}>
                <rect
                  x={padL - 4}
                  y={computed.zeroIntraPctY}
                  width={plotW + 8}
                  height={Math.max(0, height - computed.zeroIntraPctY)}
                />
              </clipPath>
            </defs>

            {/* Horizontal Grid Lines & Right Y-Axis Labels */}
            {[0, 0.3333, 0.6667, 1].map((t, idx) => {
              const y = padT + t * plotH;
              const val = compareMode
                ? computed.maxPct - t * computed.pctSpan
                : intradayPctMode
                ? computed.maxIntraPct - t * computed.intraPctSpan
                : computed.maxDollar - t * computed.dollarSpan;
              const labelColor = intradayPctMode
                ? val > 0.005
                  ? 'var(--market-up)'
                  : val < -0.005
                  ? 'var(--market-down)'
                  : 'var(--text-muted)'
                : 'var(--text-muted)';
              const hideNearZeroBadge =
                intradayPctMode && Math.abs(y - computed.zeroIntraPctY) < 15;
              return (
                <g key={idx}>
                  <line
                    x1={padL}
                    x2={padL + plotW}
                    y1={y}
                    y2={y}
                    stroke="var(--border)"
                    strokeDasharray={idx === 3 ? undefined : '3 5'}
                    strokeWidth="1"
                  />
                  {!hideNearZeroBadge && (
                    <text
                      x={padL + plotW + 8}
                      y={y + 4}
                      fontSize={isMobile ? '11' : '11.5'}
                      fill={labelColor}
                      className="num"
                    >
                      {compareMode || intradayPctMode ? fmtPct(val) : formatAxisDollar(val, computed.dollarSpan, privacy)}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Vertical Time Ticks & Bottom X-Axis Labels */}
            {computed.xTicks.map((tk, i) => {
              const anchor = i === 0 ? 'start' : i === computed.xTicks.length - 1 ? 'end' : 'middle';
              return (
                <g key={`xtick-${tk.idx}-${i}`}>
                  <line
                    x1={tk.x}
                    x2={tk.x}
                    y1={padT}
                    y2={padT + plotH}
                    stroke="var(--border)"
                    strokeDasharray="2 6"
                    strokeWidth="0.75"
                    opacity="0.55"
                  />
                  <text
                    x={tk.x}
                    y={height - 6}
                    textAnchor={anchor}
                    fontSize={isMobile ? '11' : '11.5'}
                    fill="var(--text-muted)"
                    className="num"
                  >
                    {tk.shortLabel}
                  </text>
                </g>
              );
            })}

            {/* Period Start Baseline Reference */}
            {computed.startBaselineY >= padT && computed.startBaselineY <= padT + plotH && (
              <g>
                <line
                  x1={padL}
                  x2={padL + plotW}
                  y1={computed.startBaselineY}
                  y2={computed.startBaselineY}
                  stroke={intradayPctMode ? 'var(--text-secondary)' : 'var(--border-strong)'}
                  strokeDasharray={intradayPctMode ? '4 3' : '4 4'}
                  strokeWidth={intradayPctMode ? '1.35' : '1.2'}
                  opacity={intradayPctMode ? '0.85' : '1'}
                />
                {intradayPctMode && (
                  <g>
                    <rect
                      x={padL + plotW + 4}
                      y={computed.startBaselineY - 9}
                      width={isMobile ? 44 : 48}
                      height={18}
                      rx={9}
                      fill="var(--surface-raised)"
                      stroke="var(--border-strong)"
                      strokeWidth="1"
                    />
                    <text
                      x={padL + plotW + (isMobile ? 26 : 28)}
                      y={computed.startBaselineY + 3.5}
                      textAnchor="middle"
                      fontSize="10.5"
                      fontWeight="700"
                      fill="var(--text-secondary)"
                      className="num"
                    >
                      0.00%
                    </text>
                  </g>
                )}
              </g>
            )}

            {/* Main Curves */}
            {compareMode ? (
              <>
                <path d={computed.portPctAreaPath} fill={`url(#${gradTotalId})`} />
                <path
                  d={computed.benchPctPath}
                  fill="none"
                  stroke="var(--text-muted)"
                  strokeWidth="2"
                  strokeDasharray="5 4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d={computed.portPctPath}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </>
            ) : intradayPctMode ? (
              <>
                {/* Dual-zone area fill split at 0.00% baseline for strong intraday visual contrast */}
                <path
                  d={computed.intradayPctAreaPath}
                  fill={`url(#${gradIntradayUpId})`}
                  clipPath={`url(#${clipUpId})`}
                />
                <path
                  d={computed.intradayPctAreaPath}
                  fill={`url(#${gradIntradayDownId})`}
                  clipPath={`url(#${clipDownId})`}
                />

                {/* Dual-colored smooth curve split at 0.00% */}
                <path
                  d={computed.intradayPctLinePath}
                  fill="none"
                  stroke="var(--market-up)"
                  strokeWidth={isMobile ? '2.8' : '3.2'}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  clipPath={`url(#${clipUpId})`}
                />
                <path
                  d={computed.intradayPctLinePath}
                  fill="none"
                  stroke="var(--market-down)"
                  strokeWidth={isMobile ? '2.8' : '3.2'}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  clipPath={`url(#${clipDownId})`}
                />

                {/* Initial 0.00% anchor marker */}
                <circle
                  cx={computed.firstPt.x}
                  cy={computed.zeroIntraPctY}
                  r="3.2"
                  fill="var(--surface)"
                  stroke="var(--text-secondary)"
                  strokeWidth="1.6"
                />

                {showExtrema && computed.peakPt.idx !== computed.troughPt.idx && (
                  <>
                    {(() => {
                      const p = computed.peakPt;
                      const clampX = Math.max(padL + 48, Math.min(padL + plotW - 48, p.x));
                      const badgeY = Math.max(padT + 12, p.yIntradayPct - 12);
                      const col = p.periodDeltaPct >= 0 ? 'var(--market-up)' : 'var(--market-down)';
                      return (
                        <g>
                          <circle cx={p.x} cy={p.yIntradayPct} r="4" fill={col} stroke="var(--surface)" strokeWidth="1.8" />
                          <text
                            x={clampX}
                            y={badgeY}
                            textAnchor="middle"
                            fontSize="11"
                            fontWeight="600"
                            fill={col}
                            className="num"
                          >
                            最高 {fmtPct(p.periodDeltaPct)}
                          </text>
                        </g>
                      );
                    })()}

                    {(() => {
                      const p = computed.troughPt;
                      const clampX = Math.max(padL + 48, Math.min(padL + plotW - 48, p.x));
                      const badgeY = Math.min(padT + plotH - 4, p.yIntradayPct + 17);
                      const col = p.periodDeltaPct >= 0 ? 'var(--market-up)' : 'var(--market-down)';
                      return (
                        <g>
                          <circle cx={p.x} cy={p.yIntradayPct} r="4" fill={col} stroke="var(--surface)" strokeWidth="1.8" />
                          <text
                            x={clampX}
                            y={badgeY}
                            textAnchor="middle"
                            fontSize="11"
                            fontWeight="600"
                            fill={col}
                            className="num"
                          >
                            最低 {fmtPct(p.periodDeltaPct)}
                          </text>
                        </g>
                      );
                    })()}
                  </>
                )}
              </>
            ) : (
              <>
                <path d={computed.totalAreaPath} fill={`url(#${gradTotalId})`} />

                {showComposition && (
                  <>
                    <path d={computed.cashBandPath} fill={`url(#${gradCashId})`} />
                    <path
                      d={computed.mvLinePath}
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth="1.8"
                      strokeDasharray="5 3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity="0.92"
                    />
                  </>
                )}

                {showCostLine && (
                  <path
                    d={computed.costLinePath}
                    fill="none"
                    stroke="var(--status-warning)"
                    strokeWidth="1.8"
                    strokeDasharray="6 4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}

                <path
                  d={computed.totalLinePath}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={isMobile ? '2.6' : '3'}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />

                {showExtrema && !privacy && computed.peakPt.idx !== computed.troughPt.idx && (
                  <>
                    {(() => {
                      const p = computed.peakPt;
                      const clampX = Math.max(padL + 48, Math.min(padL + plotW - 48, p.x));
                      const badgeY = Math.max(padT + 12, p.yTotal - 12);
                      return (
                        <g>
                          <circle cx={p.x} cy={p.yTotal} r="4" fill="var(--market-up)" stroke="var(--surface)" strokeWidth="1.8" />
                          <text
                            x={clampX}
                            y={badgeY}
                            textAnchor="middle"
                            fontSize="11"
                            fontWeight="600"
                            fill="var(--market-up)"
                            className="num"
                          >
                            最高 {fmtCompactMoney(p.total, privacy)}
                          </text>
                        </g>
                      );
                    })()}

                    {(() => {
                      const p = computed.troughPt;
                      const clampX = Math.max(padL + 48, Math.min(padL + plotW - 48, p.x));
                      const badgeY = Math.min(padT + plotH - 4, p.yTotal + 17);
                      return (
                        <g>
                          <circle cx={p.x} cy={p.yTotal} r="4" fill="var(--market-down)" stroke="var(--surface)" strokeWidth="1.8" />
                          <text
                            x={clampX}
                            y={badgeY}
                            textAnchor="middle"
                            fontSize="11"
                            fontWeight="600"
                            fill="var(--market-down)"
                            className="num"
                          >
                            最低 {fmtCompactMoney(p.total, privacy)}
                          </text>
                        </g>
                      );
                    })()}
                  </>
                )}
              </>
            )}

            {/* Latest Live Point Anchor */}
            {!isHovering && (
              <g>
                <circle
                  cx={computed.lastPt.x}
                  cy={getPointY(computed.lastPt)}
                  r="9"
                  fill={softFillColor}
                />
                <circle
                  cx={computed.lastPt.x}
                  cy={getPointY(computed.lastPt)}
                  r="4.5"
                  fill={strokeColor}
                  stroke="var(--surface)"
                  strokeWidth="2"
                />
              </g>
            )}

            {/* Interactive Crosshair & Active Point Dots */}
            {isHovering && activePt && (
              <g>
                <line
                  x1={activePt.x}
                  x2={activePt.x}
                  y1={padT}
                  y2={padT + plotH}
                  stroke="var(--text-secondary)"
                  strokeDasharray="3 3"
                  strokeWidth="1.2"
                />
                <line
                  x1={padL}
                  x2={padL + plotW}
                  y1={getPointY(activePt)}
                  y2={getPointY(activePt)}
                  stroke="var(--text-muted)"
                  strokeDasharray="2 4"
                  strokeWidth="1"
                  opacity="0.7"
                />

                {compareMode ? (
                  <circle
                    cx={activePt.x}
                    cy={activePt.yBenchPct}
                    r="4"
                    fill="var(--text-muted)"
                    stroke="var(--surface)"
                    strokeWidth="1.8"
                  />
                ) : (
                  !intradayPctMode &&
                  showComposition && (
                    <circle
                      cx={activePt.x}
                      cy={activePt.yMV}
                      r="4"
                      fill="var(--accent)"
                      stroke="var(--surface)"
                      strokeWidth="1.8"
                    />
                  )
                )}

                <circle
                  cx={activePt.x}
                  cy={getPointY(activePt)}
                  r="11"
                  fill={activePointSoftFill}
                />
                <circle
                  cx={activePt.x}
                  cy={getPointY(activePt)}
                  r="5"
                  fill={activePointColor}
                  stroke="var(--surface)"
                  strokeWidth="2.2"
                />
              </g>
            )}
          </svg>

          {/* Desktop/Tablet Floating HUD Inspector Card */}
          {isHovering && activePt && !isMobile && (
            <div
              className="popover-surface pointer-events-none absolute top-10 z-10 rounded-2xl px-4 py-3.5 text-xs space-y-2 transition-opacity duration-100"
              style={{
                left:
                  activePt.x > width * 0.54
                    ? `${Math.max(16, activePt.x - 270)}px`
                    : `${Math.min(width - 278, activePt.x + 18)}px`,
                width: '256px',
              }}
            >
              <div className="flex items-center justify-between font-semibold pb-1.5" style={{ borderBottom: '1px solid var(--border)' }}>
                <span className="num">{activePt.label}</span>
                <DeltaPill value={activePt.periodDeltaPct} text={fmtPct(activePt.periodDeltaPct)} />
              </div>

              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--text-muted)' }}>含现金总资产</span>
                <span className="num font-bold text-[13.5px]">{fmtMoney(activePt.total, privacy)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--text-muted)' }}>持仓市值 ({activePt.mvRatioPct.toFixed(1)}%)</span>
                <span className="num font-semibold">{fmtMoney(activePt.marketValue, privacy)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--text-muted)' }}>现金余额 ({activePt.cashRatioPct.toFixed(1)}%)</span>
                <span className="num font-semibold" style={{ color: 'var(--accent)' }}>
                  {fmtMoney(activePt.cash, privacy)}
                </span>
              </div>

              {compareMode ? (
                <div className="pt-1.5 flex items-center justify-between" style={{ borderTop: '1px solid var(--border)' }}>
                  <span style={{ color: 'var(--text-muted)' }}>{benchmark} 同期 / Alpha</span>
                  <span className="num font-bold" style={{ color: directionColor(activePt.alphaPct) }}>
                    {fmtPct(activePt.benchPct)} / {fmtPct(activePt.alphaPct)}
                  </span>
                </div>
              ) : (
                <div className="pt-1.5 flex items-center justify-between" style={{ borderTop: '1px solid var(--border)' }}>
                  <span style={{ color: 'var(--text-muted)' }}>较期初净值增减</span>
                  <span
                    className="num font-bold"
                    style={{ color: directionColor(activePt.periodDeltaAmt) }}
                  >
                    {fmtMoney(activePt.periodDeltaAmt, privacy, true)}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Mobile Stream Sleek Range & Benchmark Strip directly beneath the curve */}
          {mobileStream && (
            <div className="space-y-2 pt-0.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex-1 min-w-0 grid grid-cols-5 gap-1">
                  {RANGES.map((r) => {
                    const active = r.key === range;
                    return (
                      <button
                        key={r.key}
                        type="button"
                        onClick={() => onRangeChange(r.key)}
                        title={r.desc}
                        className="press rounded-full px-1.5 h-8 text-[12.5px] font-semibold whitespace-nowrap cursor-pointer transition-colors text-center"
                        style={
                          active
                            ? {
                                backgroundColor: computed.isUp ? 'var(--market-up-soft)' : 'var(--market-down-soft)',
                                color: computed.isUp ? 'var(--market-up)' : 'var(--market-down)',
                              }
                            : { color: 'var(--text-muted)' }
                        }
                      >
                        {r.label}
                      </button>
                    );
                  })}
                </div>
                {onBenchmarkChange && (
                  <button
                    type="button"
                    onClick={() => onBenchmarkChange(benchmark === '' ? 'SPY' : benchmark === 'SPY' ? 'QQQ' : '')}
                    className="press shrink-0 rounded-full px-3 h-8 text-[12px] font-semibold cursor-pointer whitespace-nowrap"
                    style={
                      benchmark
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : {
                            backgroundColor: 'var(--surface-subtle)',
                            color: 'var(--text-secondary)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }
                    }
                  >
                    {benchmark ? `vs ${benchmark}` : '对比基准'}
                  </button>
                )}
              </div>

              {(showSubChart || showAttribution) && (
                <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <span className="num">
                    {activeRangeMeta.label}收益{' '}
                    <strong style={{ color: directionColor(periodReturnAmt) }}>
                      {fmtMoney(periodReturnAmt, privacy, true)} ({fmtPct(periodReturnPct)})
                    </strong>
                    {alphaPct !== null && (
                      <>
                        {' · '}α{' '}
                        <strong style={{ color: directionColor(alphaPct) }}>
                          {fmtPct(alphaPct)}
                        </strong>
                      </>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => setDetailsExpanded((v) => !v)}
                    className="press inline-flex items-center gap-0.5 font-semibold cursor-pointer shrink-0"
                    style={{ color: 'var(--accent)' }}
                  >
                    <span>{detailsExpanded ? '收起归因' : '归因详情'}</span>
                    {detailsExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 4. Synchronized Sub-Chart Strip inside Soft Container */}
          {showSubChart && (!mobileStream || detailsExpanded) && (
            <Suspense fallback={null}>
              <EquityCurveSubChartPanel
                computed={computed}
                metrics={metrics}
                monthlyList={monthlyList}
                subMode={subMode}
                setSubMode={setSubMode}
                width={width}
                subHeight={subHeight}
                padL={padL}
                plotW={plotW}
                isHovering={isHovering}
                hoverIdx={hoverIdx}
                activePt={activePt}
                privacy={privacy}
                handlePointer={handlePointer}
                setHoverIdx={setHoverIdx}
              />
            </Suspense>
          )}
        </div>
      )}

      {/* 5. Soft Bento Analytical Attribution Cards */}
      {computed && showAttribution && (!mobileStream || detailsExpanded) && (
        <Suspense fallback={null}>
          <EquityCurveAttributionCards
            computed={computed}
            metrics={metrics}
            attrColsClass={attrColsClass}
            activeRangeMeta={activeRangeMeta}
            twrPct={twrPct}
            alphaPct={alphaPct}
            benchRetPct={benchRetPct}
            activeBenchSym={activeBenchSym}
            isSubAccountScoped={isSubAccountScoped}
            privacy={privacy}
          />
        </Suspense>
      )}
    </div>
  );
});
