import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  type IChartApi,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import { Calendar, Maximize2, Minus, Plus, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import type { KlineBar, SymbolExecutionsResponse } from '../../types/api';
import { usePreferences, type KlineRange } from '../../context/PreferencesContext';
import { directionColor, fmtCompactMoney, fmtPct, fmtPrice } from '../../utils/format';
import {
  computeATR,
  computeBOLL,
  computeEMA,
  computeKDJ,
  computeMACD,
  computeRSI,
  computeSMA,
  computeVWAP,
  type LinePoint,
} from '../../utils/indicators';
import {
  ChartIndicatorModal,
  countActiveKlineIndicators,
  OVERLAY_INDICATORS,
  SUB_INDICATOR_OPTIONS,
  type OverlayLineKey,
} from './ChartIndicatorModal';

export const KLINE_RANGE_MAP: Record<KlineRange, { ktype: number; label: string }> = {
  day: { ktype: 2, label: '日' },
  week: { ktype: 3, label: '周' },
  month: { ktype: 4, label: '月' },
  quarter: { ktype: 11, label: '季' },
  year: { ktype: 5, label: '年' },
  '5m': { ktype: 6, label: '5分' },
};

export interface KlineDateRange {
  start: string;
  end: string;
}

const KLINE_PERIOD_BUTTONS: Array<{ value: KlineRange; label: string }> = [
  { value: 'day', label: '日' },
  { value: 'week', label: '周' },
  { value: 'month', label: '月' },
  { value: 'quarter', label: '季' },
  { value: 'year', label: '年' },
  { value: '5m', label: '5分' },
];

function toISODateLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fmtBarTimestamp(ts: number, range: KlineRange): string {
  const d = new Date(ts * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  if (range === 'year') return `${y}年`;
  if (range === 'quarter') return `${y} Q${Math.floor(d.getMonth() / 3) + 1}`;
  if (range === 'month') return `${y}-${m}`;
  if (range === '5m') {
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${y}-${m}-${day} ${hh}:${mm}`;
  }
  return `${y}-${m}-${day}`;
}

function dateStrToStartUnix(dateStr: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d, 0, 0, 0) / 1000);
}

function dateStrToEndUnix(dateStr: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d, 23, 59, 59) / 1000);
}

/**
 * Converts a resolved CSS color (hex or rgb/rgba) into an rgba() string with custom alpha.
 * Falls back cleanly to the original string if unparseable.
 */
function colorWithAlpha(rawColor: string, alpha: number): string {
  const c = rawColor.trim();
  if (c.startsWith('#')) {
    const hex = c.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    if (hex.length >= 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  const rgbMatch = c.match(/rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)/i);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${alpha})`;
  }
  return c;
}

/**
 * Moomoo / TradingView-style comfortable initial visible bar count per timeframe.
 * Full historical bars (e.g. 1999–2026) remain loaded in the chart so users can pan left,
 * wheel-zoom out, pick any date range, or click "全景" at zero latency.
 */
export function resolveDefaultVisibleBars(range: KlineRange, isMobile: boolean): number | null {
  switch (range) {
    case 'day':
      return isMobile ? 72 : 120; // ~6 months of daily candles on desktop
    case 'week':
      return isMobile ? 64 : 104; // ~2 years of weekly candles
    case 'month':
      return isMobile ? 48 : 84; // ~7 years of monthly candles
    case 'quarter':
      return isMobile ? 32 : 48; // ~12 years of quarterly candles
    case 'year':
      return null; // ~25-30 yearly candles: fit all natively
    case '5m':
      return isMobile ? 56 : 96; // ~1.2 trading sessions of 5m candles
    default:
      return isMobile ? 72 : 120;
  }
}

function fmtKlineSourceLabel(source?: string): string {
  if (!source) return '';
  const s = source.toLowerCase();
  if (s === 'schwab') return '嘉信';
  if (s === 'moomoo') return 'moomoo(兜底)';
  if (s === 'demo') return '演示';
  if (s === 'mock') return '模拟';
  return source;
}

export const KlineChart: React.FC<{
  bars: KlineBar[];
  source?: string;
  avgCost?: number | null;
  hifoNextCost?: number | null;
  analystTargetAvg?: number | null;
  executions?: SymbolExecutionsResponse['markers'];
  loading?: boolean;
  extendedHours?: boolean;
  onToggleExtendedHours?: () => void;
  mainHeight?: number;
  dateRange?: KlineDateRange;
  onDateRangeChange?: (next: KlineDateRange) => void;
}> = ({
  bars,
  source,
  avgCost,
  hifoNextCost,
  analystTargetAvg,
  executions,
  loading,
  extendedHours = false,
  onToggleExtendedHours,
  mainHeight: customMainHeight,
  dateRange: controlledDateRange,
  onDateRangeChange,
}) => {
  const {
    resolvedTheme,
    updown,
    privacy,
    klineRange,
    setKlineRange,
    subInd,
    klineSettings,
    updateKlineSettings,
  } = usePreferences();

  const mainRef = useRef<HTMLDivElement | null>(null);
  const subRef = useRef<HTMLDivElement | null>(null);
  const mainChartRef = useRef<IChartApi | null>(null);
  const subChartRef = useRef<IChartApi | null>(null);

  const [legend, setLegend] = useState<KlineBar | null>(null);
  const [indicatorModalOpen, setIndicatorModalOpen] = useState(false);
  const [internalDateRange, setInternalDateRange] = useState<KlineDateRange>({ start: '', end: '' });
  const [logScale, setLogScale] = useState(false);

  const dateRange = controlledDateRange ?? internalDateRange;
  const setDateRange = (next: KlineDateRange) => {
    if (onDateRangeChange) onDateRangeChange(next);
    else setInternalDateRange(next);
  };

  const isIntraday = klineRange === '5m';
  const activeIndicatorCount = countActiveKlineIndicators(klineSettings, subInd);

  // Precompute enabled main-pane overlay series for both rendering and live crosshair readout
  const computedOverlays = useMemo(() => {
    const lineMaps: Partial<Record<Exclude<OverlayLineKey, 'boll'>, { pts: LinePoint[]; map: Map<number, number> }>> =
      {};
    const toEntry = (pts: LinePoint[]) => ({ pts, map: new Map(pts.map((p) => [p.t, p.v])) });

    if (klineSettings.ma5) lineMaps.ma5 = toEntry(computeSMA(bars, 5));
    if (klineSettings.ma10) lineMaps.ma10 = toEntry(computeSMA(bars, 10));
    if (klineSettings.ma20) lineMaps.ma20 = toEntry(computeSMA(bars, 20));
    if (klineSettings.ma50) lineMaps.ma50 = toEntry(computeSMA(bars, 50));
    if (klineSettings.ma120) lineMaps.ma120 = toEntry(computeSMA(bars, 120));
    if (klineSettings.ma200) lineMaps.ma200 = toEntry(computeSMA(bars, 200));
    if (klineSettings.ema12) lineMaps.ema12 = toEntry(computeEMA(bars, 12));
    if (klineSettings.ema26) lineMaps.ema26 = toEntry(computeEMA(bars, 26));
    if (klineSettings.vwap) lineMaps.vwap = toEntry(computeVWAP(bars, isIntraday));

    const boll = klineSettings.boll ? computeBOLL(bars, 20, 2) : null;
    const bollUpperMap = boll ? new Map(boll.upper.map((p) => [p.t, p.v])) : null;
    const bollMidMap = boll ? new Map(boll.mid.map((p) => [p.t, p.v])) : null;
    const bollLowerMap = boll ? new Map(boll.lower.map((p) => [p.t, p.v])) : null;

    return { lineMaps, boll, bollUpperMap, bollMidMap, bollLowerMap };
  }, [bars, klineSettings, isIntraday]);

  const earliestBarDate = bars.length > 0 ? toISODateLocal(new Date(bars[0].t * 1000)) : '';
  const latestBarDate = bars.length > 0 ? toISODateLocal(new Date(bars[bars.length - 1].t * 1000)) : '';

  const applyDefaultComfortableWindow = (
    chart: IChartApi | null,
    subChart: IChartApi | null,
    seriesBars: KlineBar[],
    range: KlineRange
  ) => {
    if (!chart || seriesBars.length === 0) return;
    const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;
    const rightPad = isMobile ? 4 : 6;
    const defaultCount = resolveDefaultVisibleBars(range, isMobile);

    if (defaultCount === null || seriesBars.length <= defaultCount) {
      chart.timeScale().fitContent();
      subChart?.timeScale().fitContent();
      return;
    }

    const logicalRange = {
      from: Math.max(0, seriesBars.length - defaultCount),
      to: seriesBars.length - 1 + rightPad,
    };
    try {
      chart.timeScale().setVisibleLogicalRange(logicalRange);
      subChart?.timeScale().setVisibleLogicalRange(logicalRange);
    } catch {
      chart.timeScale().fitContent();
      subChart?.timeScale().fitContent();
    }
  };

  const applyVisibleDateWindow = (
    chart: IChartApi | null,
    subChart: IChartApi | null,
    range: KlineDateRange,
    seriesBars: KlineBar[],
    period: KlineRange
  ) => {
    if (!chart || seriesBars.length === 0) return;
    const startUnix = range.start ? dateStrToStartUnix(range.start) : null;
    const endUnix = range.end ? dateStrToEndUnix(range.end) : null;

    if (startUnix === null && endUnix === null) {
      applyDefaultComfortableWindow(chart, subChart, seriesBars, period);
      return;
    }

    let fromIdx = 0;
    let toIdx = seriesBars.length - 1;
    if (startUnix !== null) {
      const idx = seriesBars.findIndex((b) => b.t >= startUnix);
      fromIdx = idx === -1 ? Math.max(0, seriesBars.length - 10) : idx;
    }
    if (endUnix !== null) {
      let found = -1;
      for (let i = seriesBars.length - 1; i >= 0; i--) {
        if (seriesBars[i].t <= endUnix) {
          found = i;
          break;
        }
      }
      toIdx = found === -1 ? Math.min(seriesBars.length - 1, 9) : found;
    }
    if (fromIdx >= toIdx) {
      fromIdx = Math.max(0, toIdx - 10);
    }

    const logicalRange = { from: fromIdx, to: toIdx + 2 };
    try {
      chart.timeScale().setVisibleLogicalRange(logicalRange);
      subChart?.timeScale().setVisibleLogicalRange(logicalRange);
    } catch {
      chart.timeScale().fitContent();
      subChart?.timeScale().fitContent();
    }
  };

  useEffect(() => {
    const el = mainRef.current;
    if (!el || bars.length === 0) {
      mainChartRef.current = null;
      subChartRef.current = null;
      setLegend(null);
      return;
    }

    const cs = getComputedStyle(document.documentElement);
    const readVar = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;

    const upColor = readVar('--market-up', 'rgb(34, 211, 154)');
    const downColor = readVar('--market-down', 'rgb(255, 92, 108)');
    const textColor = readVar('--text-muted', 'rgb(108, 115, 131)');
    const textSecondary = readVar('--text-secondary', 'rgb(163, 169, 182)');
    const borderStrong = readVar('--border-strong', 'rgba(255, 255, 255, 0.14)');
    const surfaceRaised = readVar('--surface-raised', 'rgb(21, 24, 32)');
    const accentColor = readVar('--accent', 'rgb(139, 125, 255)');
    const warningColor = readVar('--status-warning', 'rgb(255, 178, 36)');
    const infoColor = readVar('--status-info', 'rgb(94, 176, 255)');
    const fontFamily = readVar('--font-num', 'Inter, system-ui, sans-serif');

    const lineColors: Record<Exclude<OverlayLineKey, 'boll'>, string> = {
      ma5: warningColor,
      ma10: '#06b6d4',
      ma20: accentColor,
      ma50: infoColor,
      ma120: '#ec4899',
      ma200: colorWithAlpha(textSecondary, 0.88),
      ema12: '#14b8a6',
      ema26: '#f97316',
      vwap: '#eab308',
    };

    // TradingView / Futu-style crisp square grid (both solid vertical & horizontal lines)
    const gridLineColor =
      resolvedTheme === 'dark' ? 'rgba(255, 255, 255, 0.065)' : 'rgba(15, 23, 42, 0.075)';
    const axisBorderColor =
      resolvedTheme === 'dark' ? 'rgba(255, 255, 255, 0.1)' : 'rgba(15, 23, 42, 0.12)';
    const crosshairColor = colorWithAlpha(borderStrong, 0.9);

    const isMobileViewport = typeof window !== 'undefined' && window.innerWidth <= 640;
    const mainHeight = isMobileViewport
      ? 268
      : customMainHeight
      ? Math.max(220, Math.min(680, customMainHeight))
      : 372;

    const chart: IChartApi = createChart(el, {
      width: el.clientWidth,
      height: mainHeight,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor,
        fontFamily,
        fontSize: 11,
      },
      grid: {
        vertLines: { visible: true, color: gridLineColor, style: LineStyle.Solid },
        horzLines: { visible: true, color: gridLineColor, style: LineStyle.Solid },
      },
      rightPriceScale: {
        borderVisible: true,
        borderColor: axisBorderColor,
        mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
        scaleMargins: {
          top: 0.08,
          bottom: klineSettings.volume ? 0.21 : 0.06,
        },
      },
      timeScale: {
        borderVisible: true,
        borderColor: axisBorderColor,
        timeVisible: isIntraday,
        rightOffset: isMobileViewport ? 4 : 6,
        fixLeftEdge: true,
        minBarSpacing: 0.02,
        maxBarSpacing: 36,
      },
      crosshair: {
        mode: 1,
        vertLine: {
          color: crosshairColor,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: surfaceRaised,
        },
        horzLine: {
          color: crosshairColor,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: surfaceRaised,
        },
      },
    });
    mainChartRef.current = chart;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor,
      downColor,
      borderVisible: false,
      wickUpColor: upColor,
      wickDownColor: downColor,
    });

    const candleData = bars.map((b) => ({
      time: b.t as Time,
      open: b.o,
      high: b.h,
      low: b.l,
      close: b.c,
    }));
    candleSeries.setData(candleData);

    // Volume histogram overlay in the bottom 22% of the main chart pane
    if (klineSettings.volume) {
      const volSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'vol_overlay',
        priceLineVisible: false,
        lastValueVisible: false,
      });
      chart.priceScale('vol_overlay').applyOptions({
        scaleMargins: { top: 0.82, bottom: 0 },
      });
      volSeries.setData(
        bars.map((b) => ({
          time: b.t as Time,
          value: b.v || 0,
          color: colorWithAlpha(b.c >= b.o ? upColor : downColor, 0.26),
        }))
      );
    }

    // Map BUY / SELL executions onto nearest visible candlestick using lightweight-charts v5 createSeriesMarkers
    if (klineSettings.executions && !privacy && executions && executions.length > 0 && bars.length > 0) {
      const firstT = bars[0].t - 7 * 86400;
      const lastT = bars[bars.length - 1].t + 7 * 86400;
      const markers: SeriesMarker<Time>[] = [];
      for (const ex of executions) {
        if (ex.ts < firstT || ex.ts > lastT) continue;
        let bestBar = bars[0];
        let minDiff = Math.abs(bars[0].t - ex.ts);
        for (const b of bars) {
          const d = Math.abs(b.t - ex.ts);
          if (d < minDiff) {
            minDiff = d;
            bestBar = b;
          }
        }
        const isBuy = ex.side === 'BUY';
        markers.push({
          time: bestBar.t as Time,
          position: isBuy ? 'belowBar' : 'aboveBar',
          color: isBuy ? upColor : downColor,
          shape: isBuy ? 'arrowUp' : 'arrowDown',
          text: `${isBuy ? 'B' : 'S'} $${ex.price.toFixed(0)}`,
        });
      }
      markers.sort((a, b) => Number(a.time) - Number(b.time));
      if (markers.length > 0) {
        createSeriesMarkers(candleSeries, markers);
      }
    }

    // Configurable Moving Averages (MA5/10/20/50/120/200, EMA12/26) & VWAP
    const lineOrder: Array<Exclude<OverlayLineKey, 'boll'>> = [
      'ma5',
      'ma10',
      'ma20',
      'ma50',
      'ma120',
      'ma200',
      'ema12',
      'ema26',
      'vwap',
    ];
    for (const key of lineOrder) {
      const entry = computedOverlays.lineMaps[key];
      if (!entry || entry.pts.length === 0) continue;
      const s = chart.addSeries(LineSeries, {
        color: lineColors[key],
        lineWidth: key === 'ma200' ? 2 : 1,
        lineStyle: key === 'vwap' ? LineStyle.Dotted : LineStyle.Solid,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      s.setData(entry.pts.map((p) => ({ time: p.t as Time, value: p.v })));
    }

    // Optional BOLL(20, 2)
    if (klineSettings.boll && computedOverlays.boll && computedOverlays.boll.upper.length > 0) {
      const bollColor = colorWithAlpha('#38bdf8', 0.8);
      const midColor = colorWithAlpha('#38bdf8', 0.45);
      const upS = chart.addSeries(LineSeries, {
        color: bollColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      const midS = chart.addSeries(LineSeries, {
        color: midColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      const loS = chart.addSeries(LineSeries, {
        color: bollColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      upS.setData(computedOverlays.boll.upper.map((p) => ({ time: p.t as Time, value: p.v })));
      midS.setData(computedOverlays.boll.mid.map((p) => ({ time: p.t as Time, value: p.v })));
      loS.setData(computedOverlays.boll.lower.map((p) => ({ time: p.t as Time, value: p.v })));
    }

    // Configurable Position Cost Basis & HIFO Next Sell Lot & Analyst Target Lines
    if (klineSettings.avgCost && !privacy && avgCost && avgCost > 0) {
      candleSeries.createPriceLine({
        price: avgCost,
        color: infoColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: '均价成本',
      });
    }
    if (
      klineSettings.hifoCost &&
      !privacy &&
      hifoNextCost &&
      hifoNextCost > 0 &&
      (!klineSettings.avgCost || !avgCost || Math.abs(hifoNextCost - avgCost) > 0.05)
    ) {
      candleSeries.createPriceLine({
        price: hifoNextCost,
        color: warningColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'HIFO首抵成本',
      });
    }
    if (klineSettings.targetLine && analystTargetAvg && analystTargetAvg > 0) {
      candleSeries.createPriceLine({
        price: analystTargetAvg,
        color: accentColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: '一致目标价',
      });
    }

    // Optional Sub-Pane (MACD / RSI / KDJ / ATR)
    let subChart: IChartApi | null = null;
    if (subInd !== 'none' && subRef.current) {
      const subEl = subRef.current;
      subChart = createChart(subEl, {
        width: subEl.clientWidth,
        height: 118,
        layout: {
          background: { type: ColorType.Solid, color: 'transparent' },
          textColor,
          fontFamily,
          fontSize: 10,
        },
        grid: {
          vertLines: { visible: true, color: gridLineColor, style: LineStyle.Solid },
          horzLines: { visible: true, color: gridLineColor, style: LineStyle.Solid },
        },
        rightPriceScale: { borderVisible: true, borderColor: axisBorderColor },
        timeScale: {
          borderVisible: false,
          visible: false,
          rightOffset: isMobileViewport ? 4 : 6,
          fixLeftEdge: true,
          minBarSpacing: 0.02,
          maxBarSpacing: 36,
        },
      });
      subChartRef.current = subChart;

      if (subInd === 'macd') {
        const m = computeMACD(bars);
        const hist = subChart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false });
        hist.setData(
          m.hist.map((p) => ({
            time: p.t as Time,
            value: p.v,
            color: colorWithAlpha(p.v >= 0 ? upColor : downColor, 0.8),
          }))
        );
        const dif = subChart.addSeries(LineSeries, {
          color: warningColor,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        const dea = subChart.addSeries(LineSeries, {
          color: accentColor,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        dif.setData(m.dif.map((p) => ({ time: p.t as Time, value: p.v })));
        dea.setData(m.dea.map((p) => ({ time: p.t as Time, value: p.v })));
      } else if (subInd === 'rsi') {
        const rsi = computeRSI(bars, 14);
        const rs = subChart.addSeries(LineSeries, {
          color: accentColor,
          lineWidth: 2,
          priceLineVisible: false,
        });
        rs.setData(rsi.map((p) => ({ time: p.t as Time, value: p.v })));
        rs.createPriceLine({
          price: 70,
          color: colorWithAlpha(downColor, 0.65),
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: false,
          title: '',
        });
        rs.createPriceLine({
          price: 30,
          color: colorWithAlpha(upColor, 0.65),
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: false,
          title: '',
        });
      } else if (subInd === 'kdj') {
        const kdj = computeKDJ(bars, 9, 3, 3);
        const ks = subChart.addSeries(LineSeries, {
          color: warningColor,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        const ds = subChart.addSeries(LineSeries, {
          color: infoColor,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        const js = subChart.addSeries(LineSeries, {
          color: accentColor,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        ks.setData(kdj.k.map((p) => ({ time: p.t as Time, value: p.v })));
        ds.setData(kdj.d.map((p) => ({ time: p.t as Time, value: p.v })));
        js.setData(kdj.j.map((p) => ({ time: p.t as Time, value: p.v })));
        ks.createPriceLine({
          price: 80,
          color: colorWithAlpha(downColor, 0.55),
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: false,
          title: '',
        });
        ks.createPriceLine({
          price: 20,
          color: colorWithAlpha(upColor, 0.55),
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: false,
          title: '',
        });
      } else if (subInd === 'atr') {
        const atr = computeATR(bars, 14);
        const as = subChart.addSeries(LineSeries, {
          color: '#14b8a6',
          lineWidth: 2,
          priceLineVisible: false,
        });
        as.setData(atr.map((p) => ({ time: p.t as Time, value: p.v })));
      }

      // Keep main and sub-pane time axes synchronized on zoom/pan via logical range
      let syncing = false;
      chart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
        if (syncing || !r || !subChart) return;
        syncing = true;
        try {
          subChart.timeScale().setVisibleLogicalRange(r);
        } catch {
          // ignore transient sync edge cases
        } finally {
          syncing = false;
        }
      });
    } else {
      subChartRef.current = null;
    }

    // Apply requested date window (or moomoo/TradingView-style comfortable recent window)
    applyVisibleDateWindow(chart, subChart, dateRange, bars, klineRange);

    const byTime = new Map(bars.map((b) => [b.t, b]));
    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setLegend(bars[bars.length - 1] ?? null);
        return;
      }
      const hit = byTime.get(Number(param.time));
      if (hit) setLegend(hit);
    });
    setLegend(bars[bars.length - 1] ?? null);

    const ro = new ResizeObserver(() => {
      if (mainRef.current) chart.applyOptions({ width: mainRef.current.clientWidth });
      if (subChart && subRef.current) subChart.applyOptions({ width: subRef.current.clientWidth });
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      mainChartRef.current = null;
      subChartRef.current = null;
      chart.remove();
      subChart?.remove();
    };
    // Note: dateRange zoom updates are handled both here and in the dedicated light effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    bars,
    avgCost,
    hifoNextCost,
    analystTargetAvg,
    executions,
    klineSettings,
    computedOverlays,
    resolvedTheme,
    updown,
    privacy,
    klineRange,
    isIntraday,
    subInd,
    customMainHeight,
  ]);

  // Smoothly update visible window when user changes dates without tearing down the chart
  useEffect(() => {
    applyVisibleDateWindow(mainChartRef.current, subChartRef.current, dateRange, bars, klineRange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateRange.start, dateRange.end, bars, klineRange]);

  // Smoothly toggle Linear / Logarithmic price scale without tearing down the chart
  useEffect(() => {
    mainChartRef.current?.priceScale('right').applyOptions({
      mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
    });
  }, [logScale]);

  const handleZoomByFactor = (factor: number) => {
    const chart = mainChartRef.current;
    if (!chart || bars.length === 0) return;
    const cur = chart.timeScale().getVisibleLogicalRange();
    if (!cur) return;
    const span = Math.max(10, cur.to - cur.from);
    const nextSpan = Math.max(14, Math.min(bars.length + 12, span * factor));
    const rightAnchor = cur.to;
    const nextRange = {
      from: Math.max(0, rightAnchor - nextSpan),
      to: rightAnchor,
    };
    chart.timeScale().setVisibleLogicalRange(nextRange);
    subChartRef.current?.timeScale().setVisibleLogicalRange(nextRange);
  };

  const handleFitAllHistory = () => {
    const chart = mainChartRef.current;
    if (!chart) return;
    chart.timeScale().fitContent();
    subChartRef.current?.timeScale().fitContent();
  };

  const handleResetDefaultView = () => {
    if (dateRange.start || dateRange.end) {
      setDateRange({ start: '', end: '' });
    }
    applyDefaultComfortableWindow(mainChartRef.current, subChartRef.current, bars, klineRange);
  };

  const chipStyle = (active: boolean): React.CSSProperties =>
    active
      ? {
          backgroundColor: 'var(--accent-soft)',
          color: 'var(--accent)',
          boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 38%, transparent)',
        }
      : {
          backgroundColor: 'var(--surface-subtle)',
          color: 'var(--text-secondary)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        };

  const handleStartDateChange = (val: string) => {
    if (val && dateRange.end && val > dateRange.end) {
      setDateRange({ start: val, end: val });
    } else {
      setDateRange({ ...dateRange, start: val });
    }
  };

  const handleEndDateChange = (val: string) => {
    if (val && dateRange.start && val < dateRange.start) {
      setDateRange({ start: val, end: val });
    } else {
      setDateRange({ ...dateRange, end: val });
    }
  };

  const hasCustomDate = Boolean(dateRange.start || dateRange.end);
  const sourceLabel = fmtKlineSourceLabel(source);
  const startBeforeEarliest = Boolean(
    dateRange.start && earliestBarDate && dateRange.start < earliestBarDate
  );

  const barChgPct = legend && legend.o > 0 ? ((legend.c - legend.o) / legend.o) * 100 : null;
  const activeSubMeta = SUB_INDICATOR_OPTIONS.find((o) => o.value === subInd);

  const activeOverlayItems = OVERLAY_INDICATORS.filter((item) => klineSettings[item.key]);
  const showAvgCostBadge = Boolean(klineSettings.avgCost && !privacy && avgCost && avgCost > 0);
  const showHifoCostBadge = Boolean(
    klineSettings.hifoCost &&
      !privacy &&
      hifoNextCost &&
      hifoNextCost > 0 &&
      (!klineSettings.avgCost || !avgCost || Math.abs(hifoNextCost - avgCost) > 0.05)
  );
  const showTargetBadge = Boolean(klineSettings.targetLine && analystTargetAvg && analystTargetAvg > 0);

  return (
    <div className="space-y-2.5">
      {/* Unified Compact Date Selector + Indicator Manager Bar */}
      <div className="space-y-2">
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-2.5 py-1.5"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <span
              className="inline-flex items-center gap-1 text-[11px] font-semibold shrink-0 pr-0.5"
              style={{ color: 'var(--text-muted)' }}
            >
              <Calendar className="h-3.5 w-3.5" />
              日期
            </span>
            {KLINE_PERIOD_BUTTONS.map((p) => {
              const active = klineRange === p.value;
              return (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => setKlineRange(p.value)}
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--accent-soft)',
                          color: 'var(--accent)',
                        }
                      : {
                          color: 'var(--text-secondary)',
                        }
                  }
                  className="press h-6 rounded-full px-2.5 text-[11px] font-semibold whitespace-nowrap cursor-pointer hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 num text-xs">
            <input
              type="date"
              aria-label="开始日期"
              value={dateRange.start}
              max={dateRange.end || toISODateLocal(new Date())}
              onChange={(e) => handleStartDateChange(e.target.value)}
              className="h-7 rounded-lg px-2 text-[11.5px] font-medium outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--surface)',
                color: 'var(--text)',
                boxShadow: 'inset 0 0 0 1px var(--border-strong)',
              }}
            />
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              至
            </span>
            <input
              type="date"
              aria-label="结束日期"
              value={dateRange.end}
              min={dateRange.start || undefined}
              max={toISODateLocal(new Date())}
              onChange={(e) => handleEndDateChange(e.target.value)}
              className="h-7 rounded-lg px-2 text-[11.5px] font-medium outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--surface)',
                color: 'var(--text)',
                boxShadow: 'inset 0 0 0 1px var(--border-strong)',
              }}
            />
            {hasCustomDate && (
              <button
                type="button"
                aria-label="重置日期区间"
                onClick={() => setDateRange({ start: '', end: '' })}
                className="press inline-flex items-center gap-1 h-7 rounded-lg px-2 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <RotateCcw className="h-3 w-3" />
                重置
              </button>
            )}

            {/* Dedicated Indicator & Cost-Line Manager Trigger (placed to the right of Date Selector) */}
            <button
              type="button"
              onClick={() => setIndicatorModalOpen(true)}
              data-testid="kline-indicator-manager-btn"
              style={chipStyle(activeIndicatorCount > 0)}
              className="press shrink-0 inline-flex items-center gap-1.5 h-7 rounded-full px-2.5 text-[11.5px] font-semibold whitespace-nowrap cursor-pointer"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>指标管理</span>
              <span
                className="num inline-flex items-center justify-center rounded-full px-1.5 text-[10px] font-bold leading-[15px]"
                style={{
                  backgroundColor:
                    activeIndicatorCount > 0
                      ? 'color-mix(in srgb, var(--accent) 22%, transparent)'
                      : 'var(--surface-hover)',
                }}
              >
                {activeIndicatorCount}
              </span>
            </button>
          </div>
        </div>

        {startBeforeEarliest && (
          <div className="text-[11px] px-1" style={{ color: 'var(--text-muted)' }}>
            提示：当前周期数据最早至 {earliestBarDate}（最晚至 {latestBarDate}）；如需更早历史可切换「日」「周」「月」「季」或「年」。
          </div>
        )}

        {/* Live Crosshair OHLCV + Active Indicator Readout Bar */}
        {legend && (
          <div
            className="num flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-xl px-3 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold" style={{ color: 'var(--text)' }}>
                {fmtBarTimestamp(legend.t, klineRange)}
              </span>
              <span>
                <span style={{ color: 'var(--text-muted)' }}>开 </span>
                <strong className="font-semibold" style={{ color: 'var(--text)' }}>
                  {fmtPrice(legend.o)}
                </strong>
              </span>
              <span>
                <span style={{ color: 'var(--text-muted)' }}>高 </span>
                <strong className="font-semibold" style={{ color: 'var(--text)' }}>
                  {fmtPrice(legend.h)}
                </strong>
              </span>
              <span>
                <span style={{ color: 'var(--text-muted)' }}>低 </span>
                <strong className="font-semibold" style={{ color: 'var(--text)' }}>
                  {fmtPrice(legend.l)}
                </strong>
              </span>
              <span>
                <span style={{ color: 'var(--text-muted)' }}>收 </span>
                <strong className="font-semibold" style={{ color: directionColor(barChgPct) }}>
                  {fmtPrice(legend.c)}
                </strong>
              </span>
              {barChgPct !== null && (
                <span className="font-semibold" style={{ color: directionColor(barChgPct) }}>
                  {fmtPct(barChgPct)}
                </span>
              )}
              {legend.v > 0 && (
                <span>
                  <span style={{ color: 'var(--text-muted)' }}>量 </span>
                  <strong className="font-semibold" style={{ color: 'var(--text)' }}>
                    {fmtCompactMoney(legend.v, false).replace(/^\$/, '')}
                  </strong>
                </span>
              )}
              {(sourceLabel || earliestBarDate) && (
                <span
                  data-testid="kline-source-span"
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                  style={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--text-muted)',
                    boxShadow: 'inset 0 0 0 1px var(--border)',
                  }}
                >
                  {sourceLabel ? <span>{sourceLabel}</span> : null}
                  {sourceLabel && earliestBarDate ? <span>·</span> : null}
                  {earliestBarDate ? (
                    <span>
                      {earliestBarDate} 起 ({bars.length.toLocaleString()}根)
                    </span>
                  ) : null}
                </span>
              )}
            </div>

            {/* Active Overlay & Cost Line Chips (each with quick × hide button) */}
            {(activeOverlayItems.length > 0 || showAvgCostBadge || showHifoCostBadge || showTargetBadge) && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                {activeOverlayItems.map((item) => {
                  let valText = '';
                  if (item.key === 'boll') {
                    const up = computedOverlays.bollUpperMap?.get(legend.t);
                    const lo = computedOverlays.bollLowerMap?.get(legend.t);
                    if (up !== undefined && lo !== undefined) {
                      valText = ` ${lo.toFixed(1)}–${up.toFixed(1)}`;
                    }
                  } else {
                    const v = computedOverlays.lineMaps[item.key]?.map.get(legend.t);
                    if (v !== undefined) valText = ` ${v.toFixed(2)}`;
                  }
                  return (
                    <span
                      key={item.key}
                      className="inline-flex items-center gap-1 rounded-full pl-2 pr-1 py-0.5"
                      style={{
                        color: item.cssColor,
                        backgroundColor: 'var(--surface)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-current" />
                      <span>
                        {item.shortLabel}
                        {valText}
                      </span>
                      <button
                        type="button"
                        aria-label={`隐藏 ${item.shortLabel}`}
                        title={`隐藏 ${item.shortLabel}`}
                        onClick={() => updateKlineSettings({ [item.key]: false })}
                        className="inline-flex items-center justify-center rounded-full p-0.5 opacity-60 hover:opacity-100 cursor-pointer"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  );
                })}

                {showAvgCostBadge && avgCost && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full pl-2 pr-1 py-0.5"
                    style={{
                      color: 'var(--status-info)',
                      backgroundColor: 'var(--surface)',
                      boxShadow: 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    <span>均价 {fmtPrice(avgCost)}</span>
                    <button
                      type="button"
                      aria-label="隐藏均价成本线"
                      title="隐藏均价成本线"
                      onClick={() => updateKlineSettings({ avgCost: false })}
                      className="inline-flex items-center justify-center rounded-full p-0.5 opacity-60 hover:opacity-100 cursor-pointer"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                )}

                {showHifoCostBadge && hifoNextCost && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full pl-2 pr-1 py-0.5"
                    style={{
                      color: 'var(--status-warning)',
                      backgroundColor: 'var(--surface)',
                      boxShadow: 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    <span>首抵 {fmtPrice(hifoNextCost)}</span>
                    <button
                      type="button"
                      aria-label="隐藏HIFO首抵成本线"
                      title="隐藏HIFO首抵成本线"
                      onClick={() => updateKlineSettings({ hifoCost: false })}
                      className="inline-flex items-center justify-center rounded-full p-0.5 opacity-60 hover:opacity-100 cursor-pointer"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                )}

                {showTargetBadge && analystTargetAvg && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full pl-2 pr-1 py-0.5"
                    style={{
                      color: 'var(--accent)',
                      backgroundColor: 'var(--surface)',
                      boxShadow: 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    <span>目标 {fmtPrice(analystTargetAvg)}</span>
                    <button
                      type="button"
                      aria-label="隐藏一致目标价线"
                      title="隐藏一致目标价线"
                      onClick={() => updateKlineSettings({ targetLine: false })}
                      className="inline-flex items-center justify-center rounded-full p-0.5 opacity-60 hover:opacity-100 cursor-pointer"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {loading && bars.length === 0 ? (
        <div
          className="h-[280px] sm:h-[372px] animate-pulse rounded-2xl"
          style={{ backgroundColor: 'var(--surface-subtle)' }}
        />
      ) : bars.length === 0 ? (
        <div
          className="flex h-[260px] sm:h-[300px] items-center justify-center rounded-2xl px-4 text-center text-[13px]"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            color: 'var(--text-muted)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          当前通道暂无历史 K 线数据（需启用嘉信 Schwab / moomoo 行情通道或在演示模式下查看）
        </div>
      ) : (
        <div className="space-y-3">
          <div
            className="relative rounded-xl overflow-hidden"
            style={{
              backgroundColor: resolvedTheme === 'dark' ? 'rgba(255, 255, 255, 0.015)' : 'rgba(15, 23, 42, 0.015)',
              boxShadow: 'inset 0 0 0 1px var(--border)',
            }}
          >
            <div ref={mainRef} className="w-full" />

            {/* Subtle TradingView-style floating zoom / panorama / log-scale controls */}
            <div
              data-testid="kline-floating-controls"
              className="absolute bottom-8 left-1/2 -translate-x-1/2 z-10 inline-flex items-center gap-0.5 rounded-full px-1.5 py-1 backdrop-blur-md opacity-75 hover:opacity-100 transition-opacity"
              style={{
                backgroundColor:
                  resolvedTheme === 'dark' ? 'rgba(21, 24, 32, 0.82)' : 'rgba(255, 255, 255, 0.88)',
                boxShadow: 'inset 0 0 0 1px var(--border-strong), 0 4px 12px rgba(0,0,0,0.18)',
              }}
            >
              <button
                type="button"
                aria-label="缩小K线"
                title="缩小（查看更多历史）"
                onClick={() => handleZoomByFactor(1.45)}
                className="press inline-flex items-center justify-center h-6 w-6 rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Minus className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label="放大K线"
                title="放大（查看近期细节）"
                onClick={() => handleZoomByFactor(0.68)}
                className="press inline-flex items-center justify-center h-6 w-6 rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Plus className="h-3 w-3" />
              </button>
              <span className="mx-0.5 h-3.5 w-px" style={{ backgroundColor: 'var(--border-strong)' }} />
              <button
                type="button"
                title="一键查看全部历史走势"
                onClick={handleFitAllHistory}
                className="press inline-flex items-center gap-1 h-6 rounded-full px-2 text-[10.5px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Maximize2 className="h-2.5 w-2.5" />
                全景
              </button>
              <button
                type="button"
                title="恢复默认舒适视角"
                onClick={handleResetDefaultView}
                className="press inline-flex items-center gap-1 h-6 rounded-full px-2 text-[10.5px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <RotateCcw className="h-2.5 w-2.5" />
                最新
              </button>
              <span className="mx-0.5 h-3.5 w-px" style={{ backgroundColor: 'var(--border-strong)' }} />
              <button
                type="button"
                aria-pressed={logScale}
                title="切换对数坐标（适合长周期多倍涨幅观察）"
                onClick={() => setLogScale((v) => !v)}
                className="press h-6 rounded-full px-2 text-[10.5px] font-semibold cursor-pointer"
                style={
                  logScale
                    ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                对数
              </button>
            </div>
          </div>
          {subInd !== 'none' && (
            <div
              className="rounded-2xl px-2 pt-2 pb-1"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="eyebrow px-2 mb-1">{activeSubMeta?.label || subInd.toUpperCase()}</div>
              <div ref={subRef} className="w-full" />
            </div>
          )}
        </div>
      )}

      {/* Dedicated Chart Indicator & Cost Line Manager Modal */}
      <ChartIndicatorModal
        open={indicatorModalOpen}
        onClose={() => setIndicatorModalOpen(false)}
        avgCost={avgCost}
        hifoNextCost={hifoNextCost}
        analystTargetAvg={analystTargetAvg}
        executionsCount={executions?.length ?? 0}
        extendedHours={extendedHours}
        onToggleExtendedHours={onToggleExtendedHours}
      />
    </div>
  );
};
