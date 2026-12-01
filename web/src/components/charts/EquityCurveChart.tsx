import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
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
import { DeltaPill } from '../ui/Primitives';
import { fmtCompactMoney, fmtMoney, fmtPct } from '../../utils/format';

const RANGES: Array<{ key: CurveRange; label: string; desc: string }> = [
  { key: '1d', label: '1日', desc: '近 24 小时 10 分钟级涨跌幅（期初基准）' },
  { key: '1w', label: '1周', desc: '近 7 日 1 小时级含现金总资产轨迹' },
  { key: '1m', label: '1月', desc: '近 30 日含现金总资产轨迹' },
  { key: '6m', label: '6月', desc: '近半年含现金总资产轨迹' },
  { key: 'ytd', label: '今年', desc: '今年以来 (YTD) 净值轨迹' },
];

const VIEW_MODES: Array<{ key: BenchmarkSymbol; label: string; shortLabel: string }> = [
  { key: '', label: '含现金总资产 ($)', shortLabel: '总资产 ($)' },
  { key: 'SPY', label: '对比标普 SPY (%)', shortLabel: 'vs SPY' },
  { key: 'QQQ', label: '对比纳指 QQQ (%)', shortLabel: 'vs QQQ' },
];

type SubChartMode = 'underwater' | 'delta' | 'cash' | 'monthly';

export interface LivePortfolioSummary {
  total: number;
  mv: number;
  cash: number;
  cost: number;
  dayChg: number;
  dayPct: number | null;
  unPl: number | null;
  unPct: number | null;
  accountScope?: string;
  cashByAccount?: Record<string, number>;
}

interface ChartPoint {
  idx: number;
  x: number;
  yTotal: number;
  yMV: number;
  yCost: number;
  yPortPct: number;
  yBenchPct: number;
  yIntradayPct: number;
  label: string;
  shortLabel: string;
  day: string;
  ts: number;
  granularity: 'intraday' | 'daily';
  total: number;
  marketValue: number;
  cash: number;
  costBasis: number;
  totalCostWithCash: number;
  unrealizedPL: number;
  unrealizedPct: number | null;
  periodDeltaAmt: number;
  periodDeltaPct: number;
  stepDeltaAmt: number;
  stepDeltaPct: number;
  cashRatioPct: number;
  mvRatioPct: number;
  drawdownPct: number;
  portPct: number;
  benchPct: number;
  alphaPct: number;
}

/**
 * Monotone cubic Hermite spline path generator (Fritsch-Carlson algorithm).
 * Produces silky-smooth curves without ever overshooting local data extrema.
 */
function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  const n = points.length;
  if (n === 0) return '';
  if (n === 1) return `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;
  if (n === 2) {
    return `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)} L${points[1].x.toFixed(1)},${points[1].y.toFixed(1)}`;
  }

  const dx: number[] = new Array(n - 1);
  const dy: number[] = new Array(n - 1);
  const m: number[] = new Array(n - 1);

  for (let i = 0; i < n - 1; i++) {
    dx[i] = points[i + 1].x - points[i].x;
    dy[i] = points[i + 1].y - points[i].y;
    m[i] = dx[i] !== 0 ? dy[i] / dx[i] : 0;
  }

  const tangents: number[] = new Array(n);
  tangents[0] = m[0];
  tangents[n - 1] = m[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / m[i - 1] + w2 / m[i]);
    }
  }

  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / m[i];
      const b = tangents[i + 1] / m[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const t = 3 / h;
        tangents[i] = t * a * m[i];
        tangents[i + 1] = t * b * m[i];
      }
    }
  }

  let d = `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const seg = dx[i] / 3;
    const cp1x = p0.x + seg;
    const cp1y = p0.y + tangents[i] * seg;
    const cp2x = p1.x - seg;
    const cp2y = p1.y - tangents[i + 1] * seg;
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p1.x.toFixed(1)},${p1.y.toFixed(1)}`;
  }
  return d;
}

function formatPointLabel(r: EquitySnapshot, range: CurveRange): { full: string; short: string } {
  if (r.granularity === 'intraday' && r.ts > 0) {
    const dt = new Date(r.ts * 1000);
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    const hh = String(dt.getHours()).padStart(2, '0');
    const mi = String(dt.getMinutes()).padStart(2, '0');
    return {
      full: `${dt.getFullYear()}-${mm}-${dd} ${hh}:${mi}`,
      short: range === '1d' ? `${hh}:${mi}` : `${mm}-${dd} ${hh}:${mi}`,
    };
  }
  const day = r.day || r.bucket_key || '';
  if (/^\d{4}-\d{2}-\d{2}/.test(day)) {
    const clean = day.slice(0, 10);
    return {
      full: clean,
      short: range === '1y' ? clean.slice(0, 7) : clean.slice(5),
    };
  }
  return { full: day, short: day };
}

function formatAxisDollar(val: number, spread: number, privacy: boolean): string {
  if (privacy) return '••••';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) {
    return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  }
  if (abs >= 1_000) {
    const decimals = spread < 3_000 ? 2 : 1;
    return `${sign}$${(abs / 1_000).toFixed(decimals)}k`;
  }
  return `${sign}$${abs.toFixed(0)}`;
}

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
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 120) {
        setBoxWidth(w);
      }
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, []);

  // Reset hover index when range or mode changes
  useEffect(() => {
    setHoverIdx(null);
  }, [range, benchmark]);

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

  const benchSeries = metrics?.benchmark_series ?? [];
  const compareMode = Boolean(benchmark && benchSeries.length >= 2);
  const intradayPctMode = range === '1d' && !compareMode;
  const activeBenchSym = benchmark || metrics?.benchmark_symbol || 'SPY';
  const isSubAccountScoped = Boolean(liveSummary?.accountScope && liveSummary.accountScope !== 'ALL');

  const computed = useMemo(() => {
    const valid = rows
      .map((r) => {
        const mv = Number.isFinite(r.market_value) ? r.market_value : 0;
        const cash = Number.isFinite(r.cash) ? r.cash : 0;
        const tot = r.total > 0 ? r.total : mv + cash;
        return { ...r, market_value: mv, cash, total: tot };
      })
      .filter((r) => r.total > 0);

    if (valid.length < 2) return null;

    const series = valid.map((r) => ({ ...r }));
    if (liveSummary && liveSummary.total > 0) {
      const last = series[series.length - 1];
      if (!liveSummary.accountScope || liveSummary.accountScope === 'ALL') {
        last.total = liveSummary.total;
        last.market_value = liveSummary.mv;
        last.cash = liveSummary.cash;
        if (liveSummary.cost > 0) {
          last.cost_basis = liveSummary.cost;
          last.unrealized_pl = liveSummary.mv - liveSummary.cost;
        }
      } else {
        const baseLastMV = last.market_value > 0 ? last.market_value : last.total;
        const mvRatio = baseLastMV > 0 ? liveSummary.mv / baseLastMV : 0;
        for (let i = 0; i < series.length; i++) {
          const scaledMV = Math.round(series[i].market_value * mvRatio * 100) / 100;
          const acctCash = Math.round(liveSummary.cash * 100) / 100;
          series[i].market_value = i === series.length - 1 ? liveSummary.mv : scaledMV;
          series[i].cash = acctCash;
          series[i].total = Math.round((series[i].market_value + acctCash) * 100) / 100;
          series[i].cost_basis = liveSummary.cost;
          series[i].unrealized_pl = Math.round((series[i].market_value - liveSummary.cost) * 100) / 100;
          series[i].net_cash_flow = Math.round((series[i].net_cash_flow || 0) * mvRatio * 100) / 100;
          if (i > 0) {
            series[i].day_change = Math.round((series[i].market_value - series[i - 1].market_value) * 100) / 100;
          }
        }
      }
    }

    const benchByDay = new Map<string, { portPct: number; benchPct: number }>();
    for (const b of benchSeries) {
      benchByDay.set(b.day, { portPct: b.portfolio_pct, benchPct: b.benchmark_pct });
    }

    const startTotal = series[0].total;
    let runningPeak = series[0].total;
    let peakIdx = 0;
    let troughIdx = 0;

    for (let i = 0; i < series.length; i++) {
      if (series[i].total > series[peakIdx].total) peakIdx = i;
      if (series[i].total < series[troughIdx].total) troughIdx = i;
    }

    const dollarCandidates: number[] = [];
    for (const r of series) {
      dollarCandidates.push(r.total);
      if (showComposition && r.market_value > 0 && r.cash > 0) {
        dollarCandidates.push(r.market_value);
      }
      if (showCostLine && r.cost_basis > 0) {
        dollarCandidates.push(r.cost_basis + r.cash);
      }
    }
    let minDollar = Math.min(...dollarCandidates);
    let maxDollar = Math.max(...dollarCandidates);
    if (maxDollar - minDollar < 10) {
      const pad = Math.max(25, maxDollar * 0.01);
      minDollar -= pad;
      maxDollar += pad;
    } else {
      const margin = (maxDollar - minDollar) * 0.11;
      minDollar -= margin;
      maxDollar += margin;
    }
    const dollarSpan = Math.max(1, maxDollar - minDollar);

    const pctCandidates: number[] = [0];
    const pointBenchPcts: Array<{ portPct: number; benchPct: number }> = [];
    let twrRunning = 1.0;

    for (let i = 0; i < series.length; i++) {
      const r = series[i];
      if (i > 0 && series[i - 1].total > 0) {
        twrRunning *= (r.total - (r.net_cash_flow || 0)) / series[i - 1].total;
      }
      const computedPortPct = (twrRunning - 1) * 100;
      const byDay = benchByDay.get(r.day);
      let portPct = computedPortPct;
      let benchPct = 0;
      if (benchSeries.length === series.length && benchSeries[i]) {
        if (!isSubAccountScoped) portPct = benchSeries[i].portfolio_pct;
        benchPct = benchSeries[i].benchmark_pct;
      } else if (byDay) {
        if (!isSubAccountScoped && r.granularity !== 'intraday') portPct = byDay.portPct;
        benchPct = byDay.benchPct;
      } else if (benchSeries.length >= 2) {
        const mappedIdx = Math.min(
          benchSeries.length - 1,
          Math.round((i / (series.length - 1)) * (benchSeries.length - 1))
        );
        benchPct = benchSeries[mappedIdx].benchmark_pct;
      }
      pointBenchPcts.push({ portPct, benchPct });
      pctCandidates.push(portPct, benchPct);
    }

    let minPct = Math.min(...pctCandidates);
    let maxPct = Math.max(...pctCandidates);
    if (maxPct - minPct < 0.6) {
      minPct -= 0.8;
      maxPct += 0.8;
    } else {
      const margin = (maxPct - minPct) * 0.12;
      minPct -= margin;
      maxPct += margin;
    }
    const pctSpan = Math.max(0.1, maxPct - minPct);

    // 1D intraday percentage-change scale anchored at initial point (0.00%) with tight
    // vertical padding so subtle intraday fluctuations fill ~85% of the plot height.
    const intradayPcts = series.map((r) => (startTotal > 0 ? ((r.total / startTotal) - 1) * 100 : 0));
    const rawMinIntraPct = Math.min(...intradayPcts);
    const rawMaxIntraPct = Math.max(...intradayPcts);
    const rawIntraSpan = rawMaxIntraPct - rawMinIntraPct;
    let minIntraPct: number;
    let maxIntraPct: number;
    if (rawIntraSpan < 0.02) {
      minIntraPct = -0.15;
      maxIntraPct = 0.15;
    } else {
      const margin = Math.max(rawIntraSpan * 0.09, 0.02);
      minIntraPct = rawMinIntraPct - margin;
      maxIntraPct = rawMaxIntraPct + margin;
    }
    const intraPctSpan = Math.max(0.04, maxIntraPct - minIntraPct);

    const toYDollar = (v: number) => {
      const clamped = Math.max(minDollar, Math.min(maxDollar, v));
      return padT + (1 - (clamped - minDollar) / dollarSpan) * plotH;
    };
    const toYPct = (v: number) => {
      const clamped = Math.max(minPct, Math.min(maxPct, v));
      return padT + (1 - (clamped - minPct) / pctSpan) * plotH;
    };
    const toYIntraPct = (v: number) => {
      const clamped = Math.max(minIntraPct, Math.min(maxIntraPct, v));
      return padT + (1 - (clamped - minIntraPct) / intraPctSpan) * plotH;
    };

    const pts: ChartPoint[] = series.map((r, i) => {
      const x = padL + (i / (series.length - 1)) * plotW;
      if (r.total > runningPeak) runningPeak = r.total;
      const ddPct = runningPeak > 0 ? ((r.total / runningPeak) - 1) * 100 : 0;

      const prevTotal = i > 0 ? series[i - 1].total : r.total;
      const cf = i > 0 ? r.net_cash_flow || 0 : 0;
      const stepDeltaAmt = i > 0 ? r.total - prevTotal - cf : r.day_change || 0;
      const stepDeltaPct = i > 0 && prevTotal > 0 ? (stepDeltaAmt / prevTotal) * 100 : 0;

      const periodDeltaAmt = r.total - startTotal;
      const periodDeltaPct = startTotal > 0 ? ((r.total / startTotal) - 1) * 100 : 0;

      const costBasis = r.cost_basis > 0 ? r.cost_basis : r.market_value - r.unrealized_pl;
      const totalCostWithCash = costBasis + r.cash;
      const unPL = costBasis > 0 ? r.market_value - costBasis : r.unrealized_pl;
      const unPct = costBasis > 0 ? (unPL / costBasis) * 100 : null;

      const cashRatioPct = r.total > 0 ? (r.cash / r.total) * 100 : 0;
      const mvRatioPct = r.total > 0 ? (r.market_value / r.total) * 100 : 0;

      const lbl = formatPointLabel(r, range);
      const { portPct, benchPct } = pointBenchPcts[i];

      return {
        idx: i,
        x,
        yTotal: toYDollar(r.total),
        yMV: toYDollar(r.market_value),
        yCost: toYDollar(totalCostWithCash),
        yPortPct: toYPct(portPct),
        yBenchPct: toYPct(benchPct),
        yIntradayPct: toYIntraPct(periodDeltaPct),
        label: lbl.full,
        shortLabel: lbl.short,
        day: r.day,
        ts: r.ts,
        granularity: r.granularity,
        total: r.total,
        marketValue: r.market_value,
        cash: r.cash,
        costBasis,
        totalCostWithCash,
        unrealizedPL: unPL,
        unrealizedPct: unPct,
        periodDeltaAmt,
        periodDeltaPct,
        stepDeltaAmt,
        stepDeltaPct,
        cashRatioPct,
        mvRatioPct,
        drawdownPct: ddPct,
        portPct,
        benchPct,
        alphaPct: portPct - benchPct,
      };
    });

    const bottomY = padT + plotH;
    const totalLinePath = buildSmoothPath(pts.map((p) => ({ x: p.x, y: p.yTotal })));
    const totalAreaPath = `${totalLinePath} L${pts[pts.length - 1].x.toFixed(1)},${bottomY.toFixed(1)} L${pts[0].x.toFixed(1)},${bottomY.toFixed(1)} Z`;

    const mvLinePath = buildSmoothPath(pts.map((p) => ({ x: p.x, y: p.yMV })));
    const mvAreaPath = `${mvLinePath} L${pts[pts.length - 1].x.toFixed(1)},${bottomY.toFixed(1)} L${pts[0].x.toFixed(1)},${bottomY.toFixed(1)} Z`;

    const mvReversePts = [...pts].reverse().map((p) => `L${p.x.toFixed(1)},${p.yMV.toFixed(1)}`).join(' ');
    const cashBandPath = `${totalLinePath} ${mvReversePts} Z`;

    const costLinePath = buildSmoothPath(pts.map((p) => ({ x: p.x, y: p.yCost })));

    const portPctPath = buildSmoothPath(pts.map((p) => ({ x: p.x, y: p.yPortPct })));
    const benchPctPath = buildSmoothPath(pts.map((p) => ({ x: p.x, y: p.yBenchPct })));
    const zeroPctY = toYPct(0);
    const portPctAreaPath = `${portPctPath} L${pts[pts.length - 1].x.toFixed(1)},${zeroPctY.toFixed(1)} L${pts[0].x.toFixed(1)},${zeroPctY.toFixed(1)} Z`;

    const intradayPctLinePath = buildSmoothPath(pts.map((p) => ({ x: p.x, y: p.yIntradayPct })));
    const zeroIntraPctY = toYIntraPct(0);
    const intradayPctAreaPath = `${intradayPctLinePath} L${pts[pts.length - 1].x.toFixed(1)},${zeroIntraPctY.toFixed(1)} L${pts[0].x.toFixed(1)},${zeroIntraPctY.toFixed(1)} Z`;

    const lastPt = pts[pts.length - 1];
    const firstPt = pts[0];
    const isUp = compareMode
      ? lastPt.portPct >= 0
      : intradayPctMode
      ? lastPt.periodDeltaPct >= 0
      : lastPt.total >= firstPt.total;
    const startBaselineY = compareMode
      ? zeroPctY
      : intradayPctMode
      ? zeroIntraPctY
      : toYDollar(firstPt.total);

    const tickCount = isMobile ? 3 : 5;
    const xTicks: ChartPoint[] = [];
    for (let t = 0; t < tickCount; t++) {
      const idx = Math.round((t / (tickCount - 1)) * (pts.length - 1));
      xTicks.push(pts[idx]);
    }

    const minDD = Math.min(...pts.map((p) => p.drawdownPct), -0.5);
    const maxStepAbs = Math.max(...pts.map((p) => Math.abs(p.stepDeltaAmt)), 1);
    const maxCashPct = Math.max(...pts.map((p) => p.cashRatioPct), 10);
    const minCashPct = Math.min(...pts.map((p) => p.cashRatioPct), 0);
    const avgCashPct = pts.reduce((acc, p) => acc + p.cashRatioPct, 0) / pts.length;

    return {
      pts,
      firstPt,
      lastPt,
      peakPt: pts[peakIdx],
      troughPt: pts[troughIdx],
      minDollar,
      maxDollar,
      dollarSpan,
      minPct,
      maxPct,
      pctSpan,
      minIntraPct,
      maxIntraPct,
      intraPctSpan,
      totalLinePath,
      totalAreaPath,
      mvLinePath,
      mvAreaPath,
      cashBandPath,
      costLinePath,
      portPctPath,
      portPctAreaPath,
      benchPctPath,
      intradayPctLinePath,
      intradayPctAreaPath,
      startBaselineY,
      zeroPctY,
      zeroIntraPctY,
      isUp,
      xTicks,
      minDD,
      maxStepAbs,
      maxCashPct,
      minCashPct,
      avgCashPct,
    };
  }, [rows, benchSeries, compareMode, intradayPctMode, liveSummary, isSubAccountScoped, range, showComposition, showCostLine, padL, padT, plotW, plotH, isMobile]);

  const handlePointer = (clientX: number) => {
    if (!svgRef.current || !computed) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((clientX - rect.left) / rect.width) * width;
    const ratio = Math.max(0, Math.min(1, (relX - padL) / plotW));
    setHoverIdx(Math.round(ratio * (computed.pts.length - 1)));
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
              className={`num font-bold tracking-[-0.025em] leading-none ${
                compactHero ? 'text-[28px] sm:text-[32px]' : 'text-[32px] sm:text-[40px]'
              }`}
              style={{ color: 'var(--text)' }}
            >
              {activePt ? fmtMoney(activePt.total, privacy) : liveSummary ? fmtMoney(liveSummary.total, privacy) : '—'}
            </div>

            {activePt && (
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="num text-[15px] font-semibold inline-flex items-center gap-0.5"
                  style={{
                    color:
                      (isHovering ? activePt.periodDeltaAmt : periodReturnAmt) >= 0
                        ? 'var(--market-up)'
                        : 'var(--market-down)',
                  }}
                >
                  {(isHovering ? activePt.periodDeltaAmt : periodReturnAmt) >= 0 ? (
                    <ArrowUpRight className="h-4 w-4 shrink-0" />
                  ) : (
                    <ArrowDownRight className="h-4 w-4 shrink-0" />
                  )}
                  {fmtMoney(isHovering ? activePt.periodDeltaAmt : periodReturnAmt, privacy, true)}
                </span>

                <DeltaPill
                  value={isHovering ? activePt.periodDeltaPct : periodReturnPct}
                  text={fmtPct(isHovering ? activePt.periodDeltaPct : periodReturnPct)}
                />

                {!isHovering && Math.abs(twrPct - periodReturnPct) >= 0.05 && (
                  <span
                    className="num rounded-full px-2 py-0.5 text-[11px] font-medium"
                    style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
                  >
                    TWR {fmtPct(twrPct)}
                  </span>
                )}

                {alphaPct !== null && (
                  <span
                    className="num rounded-full px-2 py-0.5 text-[11px] font-semibold"
                    style={{
                      backgroundColor:
                        (isHovering ? activePt.alphaPct : alphaPct) >= 0 ? 'var(--market-up-soft)' : 'var(--market-down-soft)',
                      color: (isHovering ? activePt.alphaPct : alphaPct) >= 0 ? 'var(--market-up)' : 'var(--market-down)',
                    }}
                  >
                    α vs {activeBenchSym} {fmtPct(isHovering ? activePt.alphaPct : alphaPct)}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right: Soft Inset Asset Composition Card (Holdings MV + Cash) */}
        {activePt && (
          <div
            className={`${isWideHero ? 'w-[360px] xl:w-[410px] shrink-0' : 'w-full'} rounded-2xl p-3.5 space-y-2.5`}
            style={{
              backgroundColor: 'var(--surface-subtle)',
              boxShadow: 'inset 0 0 0 1px var(--border)',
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
                <strong style={{ color: activePt.unrealizedPL >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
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
            className="grid grid-cols-5 sm:inline-flex items-center gap-1 rounded-full p-1 w-full sm:w-auto shrink-0"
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
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--surface-raised)',
                          color: 'var(--text)',
                          boxShadow: '0 1px 3px rgba(0,0,0,0.18), inset 0 0 0 1px var(--border-strong)',
                        }
                      : { color: 'var(--text-muted)' }
                  }
                  className="press rounded-full px-4 sm:px-4.5 min-w-[54px] h-8 text-[13px] font-semibold transition-all cursor-pointer whitespace-nowrap hover:text-[var(--text)]"
                >
                  {r.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onBenchmarkChange && (
            <div
              className="inline-flex items-center gap-[2px] rounded-full p-[3px]"
              style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              {VIEW_MODES.map((m) => {
                const active = m.key === benchmark;
                return (
                  <button
                    key={m.key || 'nav'}
                    type="button"
                    onClick={() => onBenchmarkChange(m.key)}
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--surface-raised)',
                            color: m.key ? 'var(--accent)' : 'var(--text)',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.18), inset 0 0 0 1px var(--border-strong)',
                          }
                        : { color: 'var(--text-muted)' }
                    }
                    className="press rounded-full px-3 h-7 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap hover:text-[var(--text)]"
                  >
                    {m.key === '' && range === '1d' ? '日内涨跌 (%)' : m.shortLabel}
                  </button>
                );
              })}
            </div>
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
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : {
                            backgroundColor: 'var(--surface-subtle)',
                            color: 'var(--text-muted)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }
                    }
                    className="press inline-flex items-center gap-1.5 rounded-full px-3 h-8 text-xs font-semibold transition-colors cursor-pointer hover:text-[var(--text)]"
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
                        ? { backgroundColor: 'var(--status-warning-soft)', color: 'var(--status-warning)' }
                        : {
                            backgroundColor: 'var(--surface-subtle)',
                            color: 'var(--text-muted)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }
                    }
                    className="press inline-flex items-center gap-1 rounded-full px-3 h-8 text-xs font-semibold transition-colors cursor-pointer hover:text-[var(--text)]"
                    title="叠加展示含现金总成本基准线"
                  >
                    <span>成本线</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setShowExtrema(!showExtrema)}
                style={
                  showExtrema
                    ? {
                        backgroundColor: 'var(--surface-raised)',
                        color: 'var(--text)',
                        boxShadow: 'inset 0 0 0 1px var(--border-strong)',
                      }
                    : {
                        backgroundColor: 'var(--surface-subtle)',
                        color: 'var(--text-muted)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }
                }
                className="press hidden sm:inline-flex items-center gap-1 rounded-full px-3 h-8 text-xs font-semibold transition-colors cursor-pointer hover:text-[var(--text)]"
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
        <div
          className="animate-pulse rounded-2xl"
          style={{ height: `${height}px`, backgroundColor: 'var(--surface-subtle)' }}
        />
      ) : !computed ? (
        <div
          className="flex flex-col items-center justify-center rounded-2xl text-xs gap-2"
          style={{
            height: `${height}px`,
            backgroundColor: 'var(--surface-subtle)',
            color: 'var(--text-muted)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          <Activity className="h-5 w-5 opacity-60" />
          <span>净值快照累积中（需要至少 2 个采样点绘制曲线）</span>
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
            onMouseMove={(e) => handlePointer(e.clientX)}
            onMouseLeave={() => setHoverIdx(null)}
            onTouchStart={(e) => {
              if (e.touches[0]) handlePointer(e.touches[0].clientX);
            }}
            onTouchMove={(e) => {
              if (e.touches[0]) handlePointer(e.touches[0].clientX);
            }}
            onTouchEnd={() => setHoverIdx(null)}
            onTouchCancel={() => setHoverIdx(null)}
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
              className="popover-surface pointer-events-none absolute top-10 z-10 rounded-2xl px-4 py-3.5 text-xs space-y-2 backdrop-blur-md transition-all"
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
                  <span className="num font-bold" style={{ color: activePt.alphaPct >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
                    {fmtPct(activePt.benchPct)} / {fmtPct(activePt.alphaPct)}
                  </span>
                </div>
              ) : (
                <div className="pt-1.5 flex items-center justify-between" style={{ borderTop: '1px solid var(--border)' }}>
                  <span style={{ color: 'var(--text-muted)' }}>较期初净值增减</span>
                  <span
                    className="num font-bold"
                    style={{ color: activePt.periodDeltaAmt >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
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
                    <strong style={{ color: periodReturnAmt >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
                      {fmtMoney(periodReturnAmt, privacy, true)} ({fmtPct(periodReturnPct)})
                    </strong>
                    {alphaPct !== null && (
                      <>
                        {' · '}α{' '}
                        <strong style={{ color: alphaPct >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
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
            <div
              className="rounded-2xl p-3 sm:p-3.5 space-y-2.5"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                boxShadow: 'inset 0 0 0 1px var(--border)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="inline-flex flex-wrap items-center gap-[2px] rounded-full p-[3px]"
                  style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  {(
                    [
                      ['underwater', '回撤深度'],
                      ['delta', '单期变动'],
                      ['cash', '现金水位'],
                      ...(monthlyList.length > 0 ? ([['monthly', '月度归因']] as Array<[SubChartMode, string]>) : []),
                    ] as Array<[SubChartMode, string]>
                  ).map(([key, lbl]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSubMode(key)}
                      style={
                        subMode === key
                          ? {
                              backgroundColor: 'var(--surface-raised)',
                              color: 'var(--text)',
                              boxShadow: '0 1px 3px rgba(0,0,0,0.18), inset 0 0 0 1px var(--border-strong)',
                            }
                          : { color: 'var(--text-muted)' }
                      }
                      className="press rounded-full px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer hover:text-[var(--text)]"
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                <div className="num text-xs" style={{ color: 'var(--text-muted)' }}>
                  {subMode === 'underwater' && (
                    <span>
                      {isHovering && activePt ? `该点 ${fmtPct(activePt.drawdownPct)} · ` : ''}
                      当前 <strong style={{ color: 'var(--text-secondary)' }}>{fmtPct(metrics?.current_drawdown_pct ?? computed.lastPt.drawdownPct)}</strong>
                      {' · '}最大回撤 <strong style={{ color: 'var(--market-down)' }}>{fmtPct(metrics?.max_drawdown_pct ?? computed.minDD)}</strong>
                    </span>
                  )}
                  {subMode === 'delta' && activePt && (
                    <span>
                      {isHovering ? `${activePt.shortLabel} ` : '最新 '}
                      <strong style={{ color: activePt.stepDeltaAmt >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
                        {fmtMoney(activePt.stepDeltaAmt, privacy, true)} ({fmtPct(activePt.stepDeltaPct)})
                      </strong>
                    </span>
                  )}
                  {subMode === 'cash' && activePt && (
                    <span>
                      现金占比 <strong style={{ color: 'var(--accent)' }}>{activePt.cashRatioPct.toFixed(1)}%</strong>
                      {' · '}均值 <strong style={{ color: 'var(--text-secondary)' }}>{computed.avgCashPct.toFixed(1)}%</strong>
                    </span>
                  )}
                  {subMode === 'monthly' && monthlyList.length > 0 && (
                    <span>
                      近 <strong style={{ color: 'var(--text-secondary)' }}>{Math.min(12, monthlyList.length)}</strong> 个月收益
                    </span>
                  )}
                </div>
              </div>

              {subMode === 'monthly' && monthlyList.length > 0 ? (
                <div className="grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-12 gap-2 pt-0.5">
                  {monthlyList.slice(-12).map((m) => {
                    const up = m.pct >= 0;
                    return (
                      <div
                        key={m.month}
                        className="rounded-xl px-2.5 py-2 text-center num"
                        style={{
                          backgroundColor: up ? 'var(--market-up-soft)' : 'var(--market-down-soft)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
                      >
                        <div className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                          {m.month}
                        </div>
                        <div
                          className="text-xs sm:text-sm font-bold mt-0.5"
                          style={{ color: up ? 'var(--market-up)' : 'var(--market-down)' }}
                        >
                          {fmtPct(m.pct)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <svg
                  viewBox={`0 0 ${width} ${subHeight}`}
                  style={{ height: `${subHeight}px` }}
                  className="w-full overflow-hidden select-none"
                >
                  {subMode === 'underwater' &&
                    (() => {
                      const subPlotH = subHeight - 10;
                      const coords = computed.pts.map((p) => {
                        const y = 3 + (p.drawdownPct / computed.minDD) * (subPlotH - 4);
                        return { x: p.x, y: Math.max(3, Math.min(subPlotH, y)) };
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

                  {subMode === 'delta' &&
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

                  {subMode === 'cash' &&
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
          )}
        </div>
      )}

      {/* 5. Soft Bento Analytical Attribution Cards */}
      {computed && showAttribution && (!mobileStream || detailsExpanded) && (
        <div className={`grid ${attrColsClass} gap-2.5 sm:gap-3`}>
          {/* 1. TWR & Benchmark Alpha */}
          <div
            className="min-w-0 rounded-2xl p-3.5 space-y-1"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <div className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
              {activeRangeMeta.label} TWR / 超额 α
            </div>
            <div className="num text-[17px] sm:text-[18px] font-semibold tracking-tight flex items-baseline gap-1.5 truncate">
              <span style={{ color: twrPct >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>{fmtPct(twrPct)}</span>
              {alphaPct !== null && (
                <span className="text-xs font-semibold" style={{ color: alphaPct >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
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
          <div
            className="min-w-0 rounded-2xl p-3.5 space-y-1"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <div className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
              区间高 / 低净值
            </div>
            <div className="num text-[17px] sm:text-[18px] font-semibold tracking-tight truncate">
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
            className="min-w-0 rounded-2xl p-3.5 space-y-1"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <div className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
              最大回撤
            </div>
            <div
              className="num text-[17px] sm:text-[18px] font-semibold tracking-tight truncate"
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
            className="min-w-0 rounded-2xl p-3.5 space-y-1"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <div className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
              年化波动 / 胜率
            </div>
            <div className="num text-[17px] sm:text-[18px] font-semibold tracking-tight truncate">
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
      )}
    </div>
  );
});
