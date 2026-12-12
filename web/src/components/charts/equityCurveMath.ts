import type { BenchmarkSymbol } from '../../context/PreferencesContext';
import type { CurveRange, EquityMetrics, EquitySnapshot } from '../../types/api';

export const RANGES: Array<{ key: CurveRange; label: string; desc: string }> = [
  { key: '1d', label: '1日', desc: '近 24 小时 10 分钟级涨跌幅（期初基准）' },
  { key: '1w', label: '1周', desc: '近 7 日 1 小时级含现金总资产轨迹' },
  { key: '1m', label: '1月', desc: '近 30 日含现金总资产轨迹' },
  { key: '6m', label: '6月', desc: '近半年含现金总资产轨迹' },
  { key: 'ytd', label: '今年', desc: '今年以来 (YTD) 净值轨迹' },
];

export const VIEW_MODES: Array<{ key: BenchmarkSymbol; label: string; shortLabel: string }> = [
  { key: '', label: '含现金总资产 ($)', shortLabel: '总资产 ($)' },
  { key: 'SPY', label: '对比标普 SPY (%)', shortLabel: 'vs SPY' },
  { key: 'QQQ', label: '对比纳指 QQQ (%)', shortLabel: 'vs QQQ' },
];

export type SubChartMode = 'underwater' | 'delta' | 'cash' | 'monthly';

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
  marketSession?: string;
}

export interface ChartPoint {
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
export function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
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

export function formatPointLabel(r: EquitySnapshot, range: CurveRange): { full: string; short: string } {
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

export function formatAxisDollar(val: number, spread: number, privacy: boolean): string {
  if (privacy) return '••••';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) {
    return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  }
  if (abs >= 1_000) {
    const decimals = spread < 3_000 ? 2 : 1;
    return `${sign}$${(abs / 1_000).toFixed(decimals)}K`;
  }
  return `${sign}$${abs.toFixed(0)}`;
}

export interface ComputeEquityCurveParams {
  rows: EquitySnapshot[];
  benchSeries: NonNullable<EquityMetrics['benchmark_series']>;
  compareMode: boolean;
  intradayPctMode: boolean;
  liveSummary?: LivePortfolioSummary;
  isSubAccountScoped: boolean;
  range: CurveRange;
  showComposition: boolean;
  showCostLine: boolean;
  padL: number;
  padT: number;
  plotW: number;
  plotH: number;
  isMobile: boolean;
}

export function computeEquityCurve({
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
}: ComputeEquityCurveParams) {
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
    const isOffMarket =
      liveSummary?.marketSession === 'closed' || liveSummary?.marketSession === 'holiday';
    if (liveSummary && liveSummary.total > 0) {
      const last = series[series.length - 1];
      if (!liveSummary.accountScope || liveSummary.accountScope === 'ALL') {
        // During closed/holiday sessions, liveSummary reflects regular-close settlement prices while
        // the last recorded snapshot holds the final after-hours close (matching SPY/QQQ extended bars).
        // Avoid overwriting the tail so the chart never renders a synthetic drop at market close.
        if (!isOffMarket) {
          last.total = liveSummary.total;
          last.market_value = liveSummary.mv;
          last.cash = liveSummary.cash;
          if (liveSummary.cost > 0) {
            last.cost_basis = liveSummary.cost;
            last.unrealized_pl = liveSummary.mv - liveSummary.cost;
          }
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
}

export type ComputedEquityCurve = NonNullable<ReturnType<typeof computeEquityCurve>>;
