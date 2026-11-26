import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  dispose,
  init,
  type Chart,
  type DeepPartial,
  type KLineData,
  type Period,
  type Styles,
} from 'klinecharts';
import {
  Calendar,
  Maximize2,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type { KlineBar, SymbolExecutionsResponse } from '../../types/api';
import {
  usePreferences,
  type KlineRange,
  type SubIndicator,
} from '../../context/PreferencesContext';
import { fmtCompactMoney, fmtPrice } from '../../utils/format';
import {
  ChartIndicatorModal,
  countActiveKlineIndicators,
} from './ChartIndicatorModal';
import {
  ensureKLineExtensionsRegistered,
  type CostLineExtendData,
  type ExecMarkerExtendData,
} from './klineExtensions';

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

const BOTTOM_SUB_OPTIONS: Array<{ value: SubIndicator; label: string }> = [
  { value: 'macd', label: 'MACD' },
  { value: 'rsi', label: 'RSI' },
  { value: 'kdj', label: 'KDJ' },
  { value: 'atr', label: 'ATR' },
  { value: 'none', label: '无' },
];

const DRAWING_TOOLS: Array<{ id: string; label: string }> = [
  { id: 'straightLine', label: '趋势线' },
  { id: 'rayLine', label: '射线' },
  { id: 'segment', label: '线段' },
  { id: 'horizontalStraightLine', label: '水平支撑线' },
  { id: 'parallelStraightLine', label: '平行通道' },
  { id: 'fibonacciLine', label: '斐波那契' },
  { id: 'priceLine', label: '价格标' },
  { id: 'brush', label: '画笔' },
];

function toISODateLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fmtBarTimestamp(tsMs: number, range: KlineRange): string {
  const d = new Date(tsMs);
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

function toKLinePeriod(range: KlineRange): Period {
  switch (range) {
    case '5m':
      return { type: 'minute', span: 5 };
    case 'week':
      return { type: 'week', span: 1 };
    case 'month':
      return { type: 'month', span: 1 };
    case 'quarter':
      return { type: 'month', span: 3 };
    case 'year':
      return { type: 'year', span: 1 };
    default:
      return { type: 'day', span: 1 };
  }
}

/**
 * Moomoo / TradingView-style comfortable initial visible bar count per timeframe.
 * Full historical bars (e.g. 1999–2026) remain loaded in KLineChart so users can pan left,
 * wheel-zoom out, pick any date range, or click "全景" at zero latency.
 */
export function resolveDefaultVisibleBars(range: KlineRange, isMobile: boolean): number | null {
  switch (range) {
    case 'day':
      return isMobile ? 72 : 120;
    case 'week':
      return isMobile ? 64 : 104;
    case 'month':
      return isMobile ? 48 : 84;
    case 'quarter':
      return isMobile ? 32 : 48;
    case 'year':
      return null;
    case '5m':
      return isMobile ? 56 : 96;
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

const CANDLE_PANE_ID = 'candle_pane';
const VOL_PANE_ID = 'folio_vol_pane';
const SUB_PANE_ID = 'folio_sub_pane';
const REF_OVERLAY_GROUP = 'folio_refs';
const EXEC_OVERLAY_GROUP = 'folio_execs';
const USER_DRAW_GROUP = 'folio_user_drawings';

export const KlineChart: React.FC<{
  symbol?: string;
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
  symbol = '',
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
    setSubInd,
    klineSettings,
    updateKlineSettings,
  } = usePreferences();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<Chart | null>(null);
  const barsRef = useRef<KLineData[]>([]);
  const klineRangeRef = useRef<KlineRange>(klineRange);
  klineRangeRef.current = klineRange;

  const [indicatorModalOpen, setIndicatorModalOpen] = useState(false);
  const [drawBarOpen, setDrawBarOpen] = useState(false);
  const [activeDrawTool, setActiveDrawTool] = useState<string | null>(null);
  const [drawingCount, setDrawingCount] = useState(0);
  const [logScale, setLogScale] = useState(false);
  const [internalDateRange, setInternalDateRange] = useState<KlineDateRange>({ start: '', end: '' });

  const dateRange = controlledDateRange ?? internalDateRange;
  const setDateRange = (next: KlineDateRange) => {
    if (onDateRangeChange) onDateRangeChange(next);
    else setInternalDateRange(next);
  };

  const isIntraday = klineRange === '5m';
  const activeIndicatorCount = countActiveKlineIndicators(klineSettings, subInd);

  const klineData = useMemo<KLineData[]>(
    () =>
      bars.map((b) => ({
        timestamp: b.t * 1000,
        open: b.o,
        high: b.h,
        low: b.l,
        close: b.c,
        volume: b.v,
      })),
    [bars]
  );
  barsRef.current = klineData;

  const earliestBarDate = bars.length > 0 ? toISODateLocal(new Date(bars[0].t * 1000)) : '';
  const latestBarDate = bars.length > 0 ? toISODateLocal(new Date(bars[bars.length - 1].t * 1000)) : '';
  const sourceLabel = fmtKlineSourceLabel(source);

  const isMobileViewport = typeof window !== 'undefined' && window.innerWidth <= 640;
  const baseMainHeight = isMobileViewport
    ? 276
    : customMainHeight
    ? Math.max(240, Math.min(640, customMainHeight))
    : 368;
  const volPaneH = klineSettings.volume ? (isMobileViewport ? 68 : 82) : 0;
  const subPaneH = subInd !== 'none' ? (isMobileViewport ? 88 : 104) : 0;
  const totalChartHeight = baseMainHeight + volPaneH + subPaneH;

  // Apply comfortable default visible bar count (or exact custom date window)
  const applyViewportWindow = (
    chart: Chart | null,
    range: KlineDateRange,
    seriesBars: KlineBar[],
    period: KlineRange
  ) => {
    if (!chart || seriesBars.length === 0) return;
    const size = chart.getSize(CANDLE_PANE_ID, 'main');
    const plotW = Math.max(240, size?.width || containerRef.current?.clientWidth || 720);
    const mobile = typeof window !== 'undefined' && window.innerWidth <= 640;
    const rightPadPx = mobile ? 30 : 48;

    const startUnix = range.start ? dateStrToStartUnix(range.start) : null;
    const endUnix = range.end ? dateStrToEndUnix(range.end) : null;

    if (startUnix === null && endUnix === null) {
      const defBars = resolveDefaultVisibleBars(period, mobile);
      const count = defBars === null ? seriesBars.length : Math.min(seriesBars.length, defBars);
      const targetBarSpace = Math.max(0.08, Math.min(36, (plotW - rightPadPx) / Math.max(12, count)));
      chart.setOffsetRightDistance(rightPadPx);
      chart.setBarSpace(targetBarSpace);
      chart.scrollToRealTime(0);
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

    const spanCount = Math.max(8, toIdx - fromIdx + 1);
    const targetBarSpace = Math.max(0.06, Math.min(36, (plotW - 24) / (spanCount + 2)));
    chart.setOffsetRightDistance(16);
    chart.setBarSpace(targetBarSpace);
    chart.scrollToDataIndex(toIdx, 0);
  };

  // Helper: read current CSS semantic colors (respects light/dark & US/CN updown decoupling)
  const readPalette = () => {
    const cs = getComputedStyle(document.documentElement);
    const readVar = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
    const isDark = resolvedTheme === 'dark';
    return {
      isDark,
      upColor: readVar('--market-up', 'rgb(34, 211, 154)'),
      downColor: readVar('--market-down', 'rgb(255, 92, 108)'),
      textColor: readVar('--text', isDark ? '#e6eaf2' : '#0f172a'),
      textMuted: readVar('--text-muted', isDark ? '#7d8699' : '#64748b'),
      textSecondary: readVar('--text-secondary', isDark ? '#a3a9b6' : '#475569'),
      surfaceRaised: readVar('--surface-raised', isDark ? '#151820' : '#ffffff'),
      borderStrong: readVar('--border-strong', isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.14)'),
      accentColor: readVar('--accent', '#8b7dff'),
      warningColor: readVar('--status-warning', '#ffb224'),
      infoColor: readVar('--status-info', '#5eb0ff'),
      fontFamily: readVar('--font-num', 'Inter, system-ui, sans-serif'),
      gridColor: isDark ? 'rgba(255, 255, 255, 0.065)' : 'rgba(15, 23, 42, 0.075)',
      axisBorderColor: isDark ? 'rgba(255, 255, 255, 0.11)' : 'rgba(15, 23, 42, 0.13)',
      sepColor: isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(15, 23, 42, 0.12)',
    };
  };

  const buildStyles = (): DeepPartial<Styles> => {
    const p = readPalette();
    return {
      grid: {
        show: true,
        horizontal: { show: true, size: 1, color: p.gridColor, style: 'solid' },
        vertical: { show: true, size: 1, color: p.gridColor, style: 'solid' },
      },
      candle: {
        type: 'candle_solid',
        bar: {
          compareRule: 'current_open',
          upColor: p.upColor,
          downColor: p.downColor,
          noChangeColor: p.textMuted,
          upBorderColor: p.upColor,
          downBorderColor: p.downColor,
          noChangeBorderColor: p.textMuted,
          upWickColor: p.upColor,
          downWickColor: p.downColor,
          noChangeWickColor: p.textMuted,
        },
        priceMark: {
          show: true,
          high: { show: true, color: p.textSecondary, textSize: 10, textFamily: p.fontFamily },
          low: { show: true, color: p.textSecondary, textSize: 10, textFamily: p.fontFamily },
          last: {
            show: true,
            upColor: p.upColor,
            downColor: p.downColor,
            noChangeColor: p.textMuted,
            line: { show: true, style: 'dashed', dashedValue: [4, 4], size: 1 },
            text: {
              show: true,
              size: 10.5,
              paddingLeft: 5,
              paddingTop: 2,
              paddingRight: 5,
              paddingBottom: 2,
              color: '#0b0e14',
              family: p.fontFamily,
              weight: 700,
              borderRadius: 3,
            },
          },
        },
        // Futu / Broker immersive floating detail card on crosshair hover
        tooltip: {
          showRule: 'follow_cross',
          showType: 'rect',
          offsetLeft: 8,
          offsetTop: 24,
          rect: {
            position: 'fixed',
            paddingLeft: 8,
            paddingRight: 8,
            paddingTop: 6,
            paddingBottom: 6,
            offsetLeft: 8,
            offsetTop: 24,
            offsetRight: 8,
            offsetBottom: 8,
            borderRadius: 8,
            borderSize: 1,
            borderColor: p.borderStrong,
            color: colorWithAlpha(p.surfaceRaised, p.isDark ? 0.94 : 0.96),
          },
          title: { show: false, template: '' },
          legend: {
            size: 11,
            family: p.fontFamily,
            weight: 600,
            color: p.textColor,
            marginLeft: 0,
            marginTop: 3,
            marginRight: 0,
            marginBottom: 3,
            defaultValue: '—',
            template: ({ prev, current }) => {
              if (!current) return [];
              const prevClose = prev?.close ?? current.open;
              const chgPct = prevClose > 0 ? ((current.close - prevClose) / prevClose) * 100 : 0;
              const chgColor = chgPct >= 0 ? p.upColor : p.downColor;
              const chgSign = chgPct >= 0 ? '+' : '';
              return [
                {
                  title: { text: '时间 ', color: p.textMuted },
                  value: { text: fmtBarTimestamp(current.timestamp, klineRangeRef.current), color: p.textColor },
                },
                {
                  title: { text: '开盘 ', color: p.textMuted },
                  value: { text: fmtPrice(current.open), color: p.textColor },
                },
                {
                  title: { text: '最高 ', color: p.textMuted },
                  value: { text: fmtPrice(current.high), color: p.upColor },
                },
                {
                  title: { text: '最低 ', color: p.textMuted },
                  value: { text: fmtPrice(current.low), color: p.downColor },
                },
                {
                  title: { text: '收盘 ', color: p.textMuted },
                  value: { text: fmtPrice(current.close), color: chgColor },
                },
                {
                  title: { text: '涨跌 ', color: p.textMuted },
                  value: { text: `${chgSign}${chgPct.toFixed(2)}%`, color: chgColor },
                },
                {
                  title: { text: '成交 ', color: p.textMuted },
                  value: {
                    text: current.volume ? fmtCompactMoney(current.volume, false).replace(/^\$/, '') : '—',
                    color: p.textSecondary,
                  },
                },
              ];
            },
          },
        },
      },
      indicator: {
        ohlc: { upColor: p.upColor, downColor: p.downColor, noChangeColor: p.textMuted },
        bars: [
          {
            style: 'fill',
            borderStyle: 'solid',
            borderSize: 1,
            borderDashedValue: [2, 2],
            upColor: colorWithAlpha(p.upColor, 0.72),
            downColor: colorWithAlpha(p.downColor, 0.72),
            noChangeColor: colorWithAlpha(p.textMuted, 0.5),
          },
        ],
        lines: [
          { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.warningColor },
          { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.accentColor },
          { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.infoColor },
          { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: '#ec4899' },
          { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: '#14b8a6' },
        ],
        tooltip: {
          showRule: 'always',
          showType: 'standard',
          offsetLeft: 6,
          offsetTop: 4,
          title: { show: true, showName: true, showParams: true, color: p.textMuted, size: 10.5, family: p.fontFamily },
          legend: { size: 10.5, family: p.fontFamily, weight: 600, color: p.textSecondary, defaultValue: '—' },
        },
      },
      xAxis: {
        show: true,
        axisLine: { show: true, color: p.axisBorderColor, size: 1 },
        tickLine: { show: true, size: 1, length: 3, color: p.axisBorderColor },
        tickText: { show: true, color: p.textMuted, size: 10.5, family: p.fontFamily },
      },
      yAxis: {
        show: true,
        axisLine: { show: true, color: p.axisBorderColor, size: 1 },
        tickLine: { show: true, size: 1, length: 3, color: p.axisBorderColor },
        tickText: { show: true, color: p.textMuted, size: 10.5, family: p.fontFamily },
      },
      separator: {
        size: 1,
        color: p.sepColor,
        fill: true,
        activeBackgroundColor: colorWithAlpha(p.accentColor, 0.2),
      },
      crosshair: {
        show: true,
        horizontal: {
          show: true,
          line: { show: true, style: 'dashed', dashedValue: [4, 3], size: 1, color: p.borderStrong },
          text: {
            show: true,
            size: 10.5,
            family: p.fontFamily,
            weight: 600,
            color: p.textColor,
            backgroundColor: p.surfaceRaised,
            borderColor: p.borderStrong,
            borderSize: 1,
            borderRadius: 4,
            paddingLeft: 5,
            paddingRight: 5,
            paddingTop: 2,
            paddingBottom: 2,
          },
        },
        vertical: {
          show: true,
          line: { show: true, style: 'dashed', dashedValue: [4, 3], size: 1, color: p.borderStrong },
          text: {
            show: true,
            size: 10.5,
            family: p.fontFamily,
            weight: 600,
            color: p.textColor,
            backgroundColor: p.surfaceRaised,
            borderColor: p.borderStrong,
            borderSize: 1,
            borderRadius: 4,
            paddingLeft: 5,
            paddingRight: 5,
            paddingTop: 2,
            paddingBottom: 2,
          },
        },
      },
      overlay: {
        line: { style: 'solid', smooth: false, color: '#38bdf8', size: 1.5, dashedValue: [4, 3] },
        point: {
          color: '#38bdf8',
          borderColor: 'rgba(56, 189, 248, 0.35)',
          borderSize: 2,
          radius: 4,
          activeColor: p.accentColor,
          activeBorderColor: colorWithAlpha(p.accentColor, 0.35),
          activeBorderSize: 2,
          activeRadius: 5,
        },
        text: {
          color: p.textColor,
          backgroundColor: colorWithAlpha(p.surfaceRaised, 0.9),
          borderColor: '#38bdf8',
          borderSize: 1,
          borderRadius: 4,
          size: 10.5,
          family: p.fontFamily,
        },
      },
    };
  };

  // 1. Initialize KLineChart v10 instance once when canvas container mounts
  useEffect(() => {
    const el = containerRef.current;
    if (!el || bars.length === 0) return;

    ensureKLineExtensionsRegistered();

    const chart = init(el, {
      locale: 'zh-CN',
      styles: buildStyles(),
      layout: {
        barSpaceLimit: { min: 0.05, max: 40 },
      },
    });
    if (!chart) return;
    chartRef.current = chart;

    chart.setDataLoader({
      getBars: ({ type, callback }) => {
        if (type === 'init') {
          callback(barsRef.current, false);
        } else {
          callback([], false);
        }
      },
    });

    const ro = new ResizeObserver(() => {
      chartRef.current?.resize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chartRef.current = null;
      dispose(el);
    };
    // Only recreate chart instance if transitioning between empty <-> non-empty bars
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bars.length > 0]);

  // 2. Sync symbol, period, and bars into the live KLineChart instance without full teardown
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;
    const latestPrice = bars[bars.length - 1]?.c ?? 100;
    const pricePrecision = latestPrice < 2 ? 4 : 2;
    chart.setSymbol({
      ticker: symbol || 'US',
      pricePrecision,
      volumePrecision: 0,
    });
    chart.setPeriod(toKLinePeriod(klineRange));
    chart.resetData();
    applyViewportWindow(chart, dateRange, bars, klineRange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, klineRange, klineData]);

  // Clear user drawings when switching to another ticker
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.removeOverlay({ groupId: USER_DRAW_GROUP });
    setDrawingCount(0);
    setActiveDrawTool(null);
  }, [symbol]);

  // 3. Smoothly apply date range zoom when user edits start/end date
  useEffect(() => {
    applyViewportWindow(chartRef.current, dateRange, bars, klineRange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateRange.start, dateRange.end]);

  // 4. Sync theme & updown semantic colors dynamically
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setStyles(buildStyles());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedTheme, updown]);

  // 5. Sync Y-Axis Linear / Logarithmic mode dynamically
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.overrideYAxis({
      paneId: CANDLE_PANE_ID,
      name: logScale ? 'logarithm' : 'normal',
    });
  }, [logScale, bars.length > 0]);

  // 6. Sync main-pane indicators (MA/EMA/BOLL/VWAP), Volume pane, and Sub-pane (MACD/RSI/KDJ/ATR)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;

    const p = readPalette();

    // Clear existing indicators cleanly before re-applying enabled set
    chart.removeIndicator({ paneId: CANDLE_PANE_ID });
    chart.removeIndicator({ paneId: VOL_PANE_ID });
    chart.removeIndicator({ paneId: SUB_PANE_ID });

    // Main pane: Moving Averages (MA5/10/20/50/120/200)
    const maSpecs: Array<{ on: boolean; period: number; color: string }> = [
      { on: klineSettings.ma5, period: 5, color: p.warningColor },
      { on: klineSettings.ma10, period: 10, color: '#06b6d4' },
      { on: klineSettings.ma20, period: 20, color: p.accentColor },
      { on: klineSettings.ma50, period: 50, color: p.infoColor },
      { on: klineSettings.ma120, period: 120, color: '#ec4899' },
      { on: klineSettings.ma200, period: 200, color: p.textSecondary },
    ];
    const activeMa = maSpecs.filter((m) => m.on);
    if (activeMa.length > 0) {
      chart.createIndicator(
        {
          name: 'MA',
          paneId: CANDLE_PANE_ID,
          calcParams: activeMa.map((m) => m.period),
          styles: {
            lines: activeMa.map((m) => ({
              style: 'solid' as const,
              smooth: false,
              size: m.period === 200 ? 1.8 : 1.2,
              dashedValue: [2, 2],
              color: m.color,
            })),
          },
        },
        true
      );
    }

    // Main pane: Exponential MAs (EMA12/26)
    const emaSpecs: Array<{ on: boolean; period: number; color: string }> = [
      { on: klineSettings.ema12, period: 12, color: '#14b8a6' },
      { on: klineSettings.ema26, period: 26, color: '#f97316' },
    ];
    const activeEma = emaSpecs.filter((e) => e.on);
    if (activeEma.length > 0) {
      chart.createIndicator(
        {
          name: 'EMA',
          paneId: CANDLE_PANE_ID,
          calcParams: activeEma.map((e) => e.period),
          styles: {
            lines: activeEma.map((e) => ({
              style: 'solid' as const,
              smooth: false,
              size: 1.2,
              dashedValue: [2, 2],
              color: e.color,
            })),
          },
        },
        true
      );
    }

    // Main pane: BOLL(20, 2)
    if (klineSettings.boll) {
      chart.createIndicator(
        {
          name: 'BOLL',
          paneId: CANDLE_PANE_ID,
          calcParams: [20, 2],
          styles: {
            lines: [
              { style: 'dashed', smooth: false, size: 1.1, dashedValue: [4, 3], color: colorWithAlpha('#38bdf8', 0.85) },
              { style: 'dashed', smooth: false, size: 1, dashedValue: [2, 3], color: colorWithAlpha('#38bdf8', 0.5) },
              { style: 'dashed', smooth: false, size: 1.1, dashedValue: [4, 3], color: colorWithAlpha('#38bdf8', 0.85) },
            ],
          },
        },
        true
      );
    }

    // Main pane: VWAP
    if (klineSettings.vwap) {
      chart.createIndicator(
        {
          name: 'VWAP',
          paneId: CANDLE_PANE_ID,
          extendData: isIntraday,
          styles: {
            lines: [
              { style: 'dashed', smooth: false, size: 1.2, dashedValue: [2, 3], color: '#eab308' },
            ],
          },
        },
        true
      );
    }

    // Dedicated Volume Pane (cleanly separated from candles, resizable via drag)
    if (klineSettings.volume) {
      chart.createIndicator(
        {
          name: 'VOL',
          paneId: VOL_PANE_ID,
          calcParams: [5, 10],
          styles: {
            bars: [
              {
                style: 'fill',
                borderStyle: 'solid',
                borderSize: 1,
                borderDashedValue: [2, 2],
                upColor: colorWithAlpha(p.upColor, 0.65),
                downColor: colorWithAlpha(p.downColor, 0.65),
                noChangeColor: colorWithAlpha(p.textMuted, 0.45),
              },
            ],
          },
        },
        false
      );
      chart.setPaneOptions({
        id: VOL_PANE_ID,
        height: volPaneH,
        minHeight: 54,
        dragEnabled: true,
      });
    }

    // Dedicated Sub-Pane (MACD / RSI / KDJ / ATR)
    if (subInd !== 'none') {
      if (subInd === 'macd') {
        chart.createIndicator(
          {
            name: 'MACD',
            paneId: SUB_PANE_ID,
            calcParams: [12, 26, 9],
            styles: {
              lines: [
                { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.warningColor },
                { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.accentColor },
              ],
            },
          },
          false
        );
      } else if (subInd === 'rsi') {
        chart.createIndicator(
          {
            name: 'RSI',
            paneId: SUB_PANE_ID,
            calcParams: [14],
            styles: {
              lines: [
                { style: 'solid', smooth: false, size: 1.5, dashedValue: [2, 2], color: p.accentColor },
              ],
            },
          },
          false
        );
      } else if (subInd === 'kdj') {
        chart.createIndicator(
          {
            name: 'KDJ',
            paneId: SUB_PANE_ID,
            calcParams: [9, 3, 3],
            styles: {
              lines: [
                { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.warningColor },
                { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.infoColor },
                { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.accentColor },
              ],
            },
          },
          false
        );
      } else if (subInd === 'atr') {
        chart.createIndicator(
          {
            name: 'ATR',
            paneId: SUB_PANE_ID,
            calcParams: [14],
            styles: {
              lines: [
                { style: 'solid', smooth: false, size: 1.5, dashedValue: [2, 2], color: '#14b8a6' },
              ],
            },
          },
          false
        );
      }
      chart.setPaneOptions({
        id: SUB_PANE_ID,
        height: subPaneH,
        minHeight: 72,
        dragEnabled: true,
      });
    }

    chart.resize();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [klineSettings, subInd, isIntraday, resolvedTheme, updown, totalChartHeight, bars.length > 0]);

  // 7. Sync Position Cost Lines (Avg Cost / HIFO Cost / Analyst Target) & Execution Markers
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;

    const p = readPalette();
    chart.removeOverlay({ groupId: REF_OVERLAY_GROUP });
    chart.removeOverlay({ groupId: EXEC_OVERLAY_GROUP });

    const refOverlays: Array<{
      name: string;
      paneId: string;
      groupId: string;
      lock: boolean;
      points: Array<{ value: number }>;
      extendData: CostLineExtendData;
    }> = [];

    if (klineSettings.avgCost && !privacy && avgCost && avgCost > 0) {
      refOverlays.push({
        name: 'folioCostLine',
        paneId: CANDLE_PANE_ID,
        groupId: REF_OVERLAY_GROUP,
        lock: true,
        points: [{ value: avgCost }],
        extendData: {
          label: '均价成本',
          priceText: fmtPrice(avgCost),
          color: p.infoColor,
          dashedValue: [5, 4],
        },
      });
    }
    if (
      klineSettings.hifoCost &&
      !privacy &&
      hifoNextCost &&
      hifoNextCost > 0 &&
      (!klineSettings.avgCost || !avgCost || Math.abs(hifoNextCost - avgCost) > 0.05)
    ) {
      refOverlays.push({
        name: 'folioCostLine',
        paneId: CANDLE_PANE_ID,
        groupId: REF_OVERLAY_GROUP,
        lock: true,
        points: [{ value: hifoNextCost }],
        extendData: {
          label: 'HIFO首抵',
          priceText: fmtPrice(hifoNextCost),
          color: p.warningColor,
          dashedValue: [2, 3],
        },
      });
    }
    if (klineSettings.targetLine && analystTargetAvg && analystTargetAvg > 0) {
      refOverlays.push({
        name: 'folioCostLine',
        paneId: CANDLE_PANE_ID,
        groupId: REF_OVERLAY_GROUP,
        lock: true,
        points: [{ value: analystTargetAvg }],
        extendData: {
          label: '一致目标',
          priceText: fmtPrice(analystTargetAvg),
          color: p.accentColor,
          dashedValue: [5, 4],
        },
      });
    }

    if (refOverlays.length > 0) {
      chart.createOverlay(refOverlays);
    }

    // Execution BUY / SELL markers
    if (klineSettings.executions && !privacy && executions && executions.length > 0) {
      const firstT = bars[0].t - 7 * 86400;
      const lastT = bars[bars.length - 1].t + 7 * 86400;
      const execOverlays: Array<{
        name: string;
        paneId: string;
        groupId: string;
        lock: boolean;
        points: Array<{ timestamp: number; value: number }>;
        extendData: ExecMarkerExtendData;
      }> = [];

      for (const ex of executions) {
        if (ex.ts < firstT || ex.ts > lastT) continue;
        let bestBar = bars[0];
        let minDiff = Math.abs(bars[0].t - ex.ts);
        for (const b of bars) {
          const diff = Math.abs(b.t - ex.ts);
          if (diff < minDiff) {
            minDiff = diff;
            bestBar = b;
          }
        }
        const isBuy = ex.side === 'BUY';
        execOverlays.push({
          name: 'folioExecMarker',
          paneId: CANDLE_PANE_ID,
          groupId: EXEC_OVERLAY_GROUP,
          lock: true,
          points: [{ timestamp: bestBar.t * 1000, value: isBuy ? bestBar.l : bestBar.h }],
          extendData: {
            side: isBuy ? 'BUY' : 'SELL',
            text: `${isBuy ? 'B' : 'S'} $${ex.price.toFixed(0)}`,
            color: isBuy ? p.upColor : p.downColor,
          },
        });
      }

      if (execOverlays.length > 0) {
        chart.createOverlay(execOverlays);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    bars,
    avgCost,
    hifoNextCost,
    analystTargetAvg,
    executions,
    privacy,
    klineSettings.avgCost,
    klineSettings.hifoCost,
    klineSettings.targetLine,
    klineSettings.executions,
    resolvedTheme,
    updown,
  ]);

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

  const handleStartDrawing = (toolId: string) => {
    const chart = chartRef.current;
    if (!chart) return;
    setActiveDrawTool(toolId);
    chart.createOverlay({
      name: toolId,
      paneId: CANDLE_PANE_ID,
      groupId: USER_DRAW_GROUP,
      mode: 'weak_magnet',
      onDrawEnd: () => {
        setActiveDrawTool(null);
        setDrawingCount(chart.getOverlays({ groupId: USER_DRAW_GROUP }).length);
      },
      onRemoved: () => {
        setDrawingCount(chart.getOverlays({ groupId: USER_DRAW_GROUP }).length);
      },
    });
  };

  const handleClearDrawings = () => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.removeOverlay({ groupId: USER_DRAW_GROUP });
    setDrawingCount(0);
    setActiveDrawTool(null);
  };

  const handleZoomOut = () => {
    chartRef.current?.zoomAtCoordinate(-0.28, undefined, 160);
  };

  const handleZoomIn = () => {
    chartRef.current?.zoomAtCoordinate(0.35, undefined, 160);
  };

  const handleFitAllHistory = () => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;
    const size = chart.getSize(CANDLE_PANE_ID, 'main');
    const plotW = Math.max(240, size?.width || containerRef.current?.clientWidth || 720);
    const barSpace = Math.max(0.06, Math.min(36, (plotW - 24) / (bars.length + 6)));
    chart.setOffsetRightDistance(12);
    chart.setBarSpace(barSpace);
    chart.scrollToRealTime(0);
  };

  const handleResetDefaultView = () => {
    if (dateRange.start || dateRange.end) {
      setDateRange({ start: '', end: '' });
    }
    applyViewportWindow(chartRef.current, { start: '', end: '' }, bars, klineRange);
  };

  const hasCustomDate = Boolean(dateRange.start || dateRange.end);
  const startBeforeEarliest = Boolean(
    dateRange.start && earliestBarDate && dateRange.start < earliestBarDate
  );

  return (
    <div className="space-y-2">
      {/* Unified Compact Top Toolbar: 日/周/月/季/年/5分 + Direct Dates + Drawing + Indicator Manager */}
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

          {/* Collapsible Drawing Tool Drawer Toggle */}
          <button
            type="button"
            onClick={() => setDrawBarOpen((v) => !v)}
            data-testid="kline-draw-toggle-btn"
            style={chipStyle(drawBarOpen || Boolean(activeDrawTool) || drawingCount > 0)}
            className="press shrink-0 inline-flex items-center gap-1 h-7 rounded-full px-2.5 text-[11.5px] font-semibold whitespace-nowrap cursor-pointer"
          >
            <Pencil className="h-3 w-3" />
            <span>画线</span>
            {drawingCount > 0 && (
              <span
                className="num inline-flex items-center justify-center rounded-full px-1.5 text-[10px] font-bold leading-[15px]"
                style={{ backgroundColor: 'color-mix(in srgb, var(--accent) 22%, transparent)' }}
              >
                {drawingCount}
              </span>
            )}
          </button>

          {/* Dedicated Indicator & Cost-Line Manager Trigger */}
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

      {/* Expandable Pro Drawing Tool Strip (hidden by default for clean canvas) */}
      {drawBarOpen && (
        <div
          data-testid="kline-draw-toolbar"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 anim-fade"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          <div className="flex flex-wrap items-center gap-1">
            {DRAWING_TOOLS.map((tool) => {
              const active = activeDrawTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => handleStartDrawing(tool.id)}
                  style={
                    active
                      ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                      : { color: 'var(--text-secondary)' }
                  }
                  className="press h-6 rounded-full px-2.5 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                >
                  {tool.label}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            {activeDrawTool && (
              <span style={{ color: 'var(--accent)' }}>在图表点击选点绘制…</span>
            )}
            <button
              type="button"
              disabled={drawingCount === 0}
              onClick={handleClearDrawings}
              className="press inline-flex items-center gap-1 h-6 rounded-full px-2 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)] disabled:opacity-40 disabled:cursor-default"
              style={{ color: 'var(--status-danger)' }}
            >
              <Trash2 className="h-3 w-3" />
              清空画线
            </button>
          </div>
        </div>
      )}

      {startBeforeEarliest && (
        <div className="text-[11px] px-1" style={{ color: 'var(--text-muted)' }}>
          提示：当前周期数据最早至 {earliestBarDate}（最晚至 {latestBarDate}）；如需更早历史可切换「日」「周」「月」「季」或「年」。
        </div>
      )}

      {/* Style C: Immersive Futu/Broker Single-Canvas Multi-Pane Frame + Bottom Direct Strip */}
      {loading && bars.length === 0 ? (
        <div
          className="h-[340px] sm:h-[440px] animate-pulse rounded-2xl"
          style={{ backgroundColor: 'var(--surface-subtle)' }}
        />
      ) : bars.length === 0 ? (
        <div
          className="flex h-[260px] sm:h-[320px] items-center justify-center rounded-2xl px-4 text-center text-[13px]"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            color: 'var(--text-muted)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          当前通道暂无历史 K 线数据（需启用嘉信 Schwab / moomoo 行情通道或在演示模式下查看）
        </div>
      ) : (
        <div
          className="rounded-xl overflow-hidden"
          style={{
            backgroundColor:
              resolvedTheme === 'dark' ? 'rgba(255, 255, 255, 0.015)' : 'rgba(15, 23, 42, 0.015)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          {/* Main Multi-Pane KLineChart Canvas */}
          <div className="relative w-full">
            {(sourceLabel || earliestBarDate) && (
              <div
                data-testid="kline-source-span"
                className="pointer-events-none absolute top-1.5 right-16 z-10 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium num backdrop-blur-sm"
                style={{
                  backgroundColor:
                    resolvedTheme === 'dark' ? 'rgba(21, 24, 32, 0.72)' : 'rgba(255, 255, 255, 0.8)',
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
              </div>
            )}

            <div
              ref={containerRef}
              className="w-full"
              style={{ height: `${totalChartHeight}px` }}
            />
          </div>

          {/* Style C Signature Bottom Strip: Direct Sub-Pane Switcher + Zoom / Panorama / Log Scale */}
          <div
            data-testid="kline-bottom-strip"
            className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
            style={{
              backgroundColor: 'var(--surface-subtle)',
              borderTop: '1px solid var(--border)',
            }}
          >
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              <span className="font-semibold pr-0.5 shrink-0" style={{ color: 'var(--text-muted)' }}>
                副图
              </span>
              <button
                type="button"
                aria-pressed={klineSettings.volume}
                onClick={() => updateKlineSettings({ volume: !klineSettings.volume })}
                className="press h-6 rounded-full px-2 text-[11px] font-semibold whitespace-nowrap cursor-pointer"
                style={
                  klineSettings.volume
                    ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                VOL
              </button>
              <span className="mx-0.5 h-3.5 w-px shrink-0" style={{ backgroundColor: 'var(--border-strong)' }} />
              {BOTTOM_SUB_OPTIONS.map((opt) => {
                const active = subInd === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setSubInd(opt.value)}
                    className="press h-6 rounded-full px-2 text-[11px] font-semibold whitespace-nowrap cursor-pointer hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                    style={
                      active
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : { color: 'var(--text-secondary)' }
                    }
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1 num">
              <button
                type="button"
                aria-label="缩小K线"
                title="缩小（查看更多历史）"
                onClick={handleZoomOut}
                className="press inline-flex items-center justify-center h-6 w-6 rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{
                  backgroundColor: 'var(--surface)',
                  color: 'var(--text-secondary)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                }}
              >
                <Minus className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label="放大K线"
                title="放大（查看近期细节）"
                onClick={handleZoomIn}
                className="press inline-flex items-center justify-center h-6 w-6 rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{
                  backgroundColor: 'var(--surface)',
                  color: 'var(--text-secondary)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                }}
              >
                <Plus className="h-3 w-3" />
              </button>
              <button
                type="button"
                title="一键查看自上市以来的全部历史走势"
                onClick={handleFitAllHistory}
                className="press inline-flex items-center gap-1 h-6 rounded-full px-2 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{
                  backgroundColor: 'var(--surface)',
                  color: 'var(--text-secondary)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                }}
              >
                <Maximize2 className="h-2.5 w-2.5" />
                全景
              </button>
              <button
                type="button"
                title="恢复默认舒适视角"
                onClick={handleResetDefaultView}
                className="press inline-flex items-center gap-1 h-6 rounded-full px-2 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{
                  backgroundColor: 'var(--surface)',
                  color: 'var(--text-secondary)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                }}
              >
                <RotateCcw className="h-2.5 w-2.5" />
                最新
              </button>
              <button
                type="button"
                aria-pressed={logScale}
                title="切换对数坐标（适合长周期多倍涨幅观察）"
                onClick={() => setLogScale((v) => !v)}
                className="press h-6 rounded-full px-2 text-[11px] font-semibold cursor-pointer"
                style={
                  logScale
                    ? {
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent)',
                        boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 40%, transparent)',
                      }
                    : {
                        backgroundColor: 'var(--surface)',
                        color: 'var(--text-secondary)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }
                }
              >
                对数
              </button>
            </div>
          </div>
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
