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
  Pencil,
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

export const DEFAULT_KLINE_TIMEZONE = 'Asia/Shanghai';

export function resolveTimezoneLabel(timezone: string): string {
  const tz = timezone.trim();
  if (!tz || tz === 'Asia/Shanghai' || tz === 'Asia/Hong_Kong' || tz === 'Asia/Chongqing') {
    return '北京时间 (UTC+8)';
  }
  if (tz === 'America/New_York' || tz === 'US/Eastern') {
    return '美东时间 (ET)';
  }
  return tz;
}

export function fmtBarTimestamp(
  tsMs: number,
  range: KlineRange,
  timezone: string = DEFAULT_KLINE_TIMEZONE
): string {
  const tz = timezone?.trim() || DEFAULT_KLINE_TIMEZONE;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(tsMs));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    const y = get('year');
    const m = get('month');
    const day = get('day');
    const hh = get('hour') === '24' ? '00' : get('hour');
    const mm = get('minute');
    if (range === 'year') return `${y}年`;
    if (range === 'quarter') return `${y} Q${Math.floor((Number(m) - 1) / 3) + 1}`;
    if (range === 'month') return `${y}-${m}`;
    if (range === '5m') return `${y}-${m}-${day} ${hh}:${mm}`;
    return `${y}-${m}-${day}`;
  } catch {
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
  title?: string;
  subtitle?: string;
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
  timezone?: string;
}> = ({
  title,
  subtitle,
  symbol = '',
  bars,
  avgCost,
  hifoNextCost,
  analystTargetAvg,
  executions,
  loading,
  extendedHours,
  onToggleExtendedHours,
  mainHeight: customMainHeight,
  timezone = DEFAULT_KLINE_TIMEZONE,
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

  const resolvedTimezone = timezone?.trim() || DEFAULT_KLINE_TIMEZONE;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<Chart | null>(null);
  const barsRef = useRef<KLineData[]>([]);
  const klineRangeRef = useRef<KlineRange>(klineRange);
  klineRangeRef.current = klineRange;
  const timezoneRef = useRef<string>(resolvedTimezone);
  timezoneRef.current = resolvedTimezone;
  const lastViewportKeyRef = useRef<string>('');
  const lastDataSigRef = useRef<string>('');

  const [indicatorModalOpen, setIndicatorModalOpen] = useState(false);
  const [drawBarOpen, setDrawBarOpen] = useState(false);
  const [activeDrawTool, setActiveDrawTool] = useState<string | null>(null);
  const [drawingCount, setDrawingCount] = useState(0);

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

  const isMobileViewport = typeof window !== 'undefined' && window.innerWidth <= 640;
  const latestClose = bars[bars.length - 1]?.c ?? 100;
  // Lock Y-axis width so tick label length changes (e.g. 99.5 <-> 100.0, 900K <-> 1.2M)
  // never resize the main plot width and shake candles horizontally while pinching/panning.
  const fixedYAxisWidth = latestClose >= 10000 ? 72 : isMobileViewport ? 56 : 64;
  const baseMainHeight = isMobileViewport
    ? 276
    : customMainHeight
    ? Math.max(240, Math.min(640, customMainHeight))
    : 368;
  const volPaneH = klineSettings.volume ? (isMobileViewport ? 68 : 82) : 0;
  const subPaneH = subInd !== 'none' ? (isMobileViewport ? 88 : 104) : 0;
  const totalChartHeight = baseMainHeight + volPaneH + subPaneH;

  // Apply comfortable default visible bar count per timeframe (moomoo/TradingView style)
  const applyDefaultViewport = (
    chart: Chart | null,
    seriesBars: KlineBar[],
    period: KlineRange
  ) => {
    if (!chart || seriesBars.length === 0) return;
    const size = chart.getSize(CANDLE_PANE_ID, 'main');
    const plotW = Math.max(240, size?.width || containerRef.current?.clientWidth || 720);
    const mobile = typeof window !== 'undefined' && window.innerWidth <= 640;
    const rightPadPx = mobile ? 30 : 48;

    const defBars = resolveDefaultVisibleBars(period, mobile);
    const count = defBars === null ? seriesBars.length : Math.min(seriesBars.length, defBars);
    const targetBarSpace = Math.max(0.08, Math.min(36, (plotW - rightPadPx) / Math.max(12, count)));
    chart.setOffsetRightDistance(rightPadPx);
    chart.setBarSpace(targetBarSpace);
    chart.scrollToRealTime(0);
  };

  // Helper: deterministic Folio "Nova" palette directly from React theme + updown state
  // Matches pre-migration lightweight-charts & index.css tokens while avoiding stale CSS var reads
  // and keeping market direction colors strictly decoupled from system status colors.
  const readPalette = () => {
    const isDark = resolvedTheme === 'dark';
    const isCN = updown === 'cn';
    // Exact Nova --market-up / --market-down tokens from web/src/styles/index.css
    const marketGreen = isDark ? '#22d39a' : '#0ea56a';
    const marketRed = isDark ? '#ff5c6c' : '#e5484d';
    const upColor = isCN ? marketRed : marketGreen;
    const downColor = isCN ? marketGreen : marketRed;

    // Exact Nova --accent / --status-warning / --status-info tokens (aligned with ChartIndicatorModal)
    const accentColor = isDark ? '#8b7dff' : '#5b4dff';
    const warningColor = isDark ? '#ffb224' : '#d88a0b';
    const infoColor = isDark ? '#5eb0ff' : '#3b82f6';
    const textSecondary = isDark ? '#a3a9b6' : '#4a5162';

    return {
      isDark,
      upColor,
      downColor,
      lastBadgeText: isDark ? '#0b0d12' : '#ffffff',
      textColor: isDark ? '#f4f5f7' : '#0b0d12',
      textMuted: isDark ? '#6c7383' : '#8a91a0',
      textSecondary,
      surfaceRaised: isDark ? '#151820' : '#ffffff',
      borderStrong: isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 18, 30, 0.15)',
      // Clean TradingView / Nova crosshair — clearly visible without harshness
      crosshairLine: isDark ? 'rgba(163, 169, 182, 0.58)' : 'rgba(74, 81, 98, 0.5)',
      crosshairBadgeBg: isDark ? '#232836' : '#1f2430',
      crosshairBadgeBorder: isDark ? 'rgba(255, 255, 255, 0.14)' : '#1f2430',
      crosshairBadgeText: isDark ? '#f4f5f7' : '#ffffff',
      // Pre-migration Nova moving average & reference line colors
      ma5Color: warningColor,
      ma10Color: '#06b6d4',
      ma20Color: accentColor,
      ma50Color: infoColor,
      ma120Color: '#ec4899',
      ma200Color: colorWithAlpha(textSecondary, 0.88),
      avgCostColor: infoColor,
      avgCostText: isDark ? '#0b0d12' : '#ffffff',
      avgCostLabelBg: colorWithAlpha(infoColor, isDark ? 0.16 : 0.11),
      avgCostLabelBorder: colorWithAlpha(infoColor, isDark ? 0.42 : 0.32),
      hifoCostColor: warningColor,
      hifoCostText: isDark ? '#0b0d12' : '#ffffff',
      hifoCostLabelBg: colorWithAlpha(warningColor, isDark ? 0.16 : 0.11),
      hifoCostLabelBorder: colorWithAlpha(warningColor, isDark ? 0.42 : 0.32),
      targetColor: accentColor,
      targetText: '#ffffff',
      targetLabelBg: colorWithAlpha(accentColor, isDark ? 0.18 : 0.11),
      targetLabelBorder: colorWithAlpha(accentColor, isDark ? 0.44 : 0.32),
      accentColor,
      warningColor,
      infoColor,
      fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
      gridColor: isDark ? 'rgba(255, 255, 255, 0.065)' : 'rgba(15, 23, 42, 0.075)',
      axisBorderColor: isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(15, 23, 42, 0.12)',
      sepColor: isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.1)',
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
              color: p.lastBadgeText,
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
                  value: {
                    text: fmtBarTimestamp(current.timestamp, klineRangeRef.current, timezoneRef.current),
                    color: p.textColor,
                  },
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
            upColor: colorWithAlpha(p.upColor, 0.8),
            downColor: colorWithAlpha(p.downColor, 0.8),
            noChangeColor: colorWithAlpha(p.textMuted, 0.45),
          },
        ],
        lines: [
          { style: 'solid', smooth: false, size: 1.3, dashedValue: [2, 2], color: p.ma5Color },
          { style: 'solid', smooth: false, size: 1.3, dashedValue: [2, 2], color: p.ma20Color },
          { style: 'solid', smooth: false, size: 1.3, dashedValue: [2, 2], color: p.ma50Color },
          { style: 'solid', smooth: false, size: 1.3, dashedValue: [2, 2], color: p.ma120Color },
          { style: 'solid', smooth: false, size: 1.3, dashedValue: [2, 2], color: '#14b8a6' },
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
        size: fixedYAxisWidth,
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
          line: { show: true, style: 'dashed', dashedValue: [4, 4], size: 1, color: p.crosshairLine },
          text: {
            show: true,
            size: 10.5,
            family: p.fontFamily,
            weight: 600,
            color: p.crosshairBadgeText,
            backgroundColor: p.crosshairBadgeBg,
            borderColor: p.crosshairBadgeBorder,
            borderSize: 1,
            borderRadius: 4,
            paddingLeft: 6,
            paddingRight: 6,
            paddingTop: 2,
            paddingBottom: 2,
          },
        },
        vertical: {
          show: true,
          line: { show: true, style: 'dashed', dashedValue: [4, 4], size: 1, color: p.crosshairLine },
          text: {
            show: true,
            size: 10.5,
            family: p.fontFamily,
            weight: 600,
            color: p.crosshairBadgeText,
            backgroundColor: p.crosshairBadgeBg,
            borderColor: p.crosshairBadgeBorder,
            borderSize: 1,
            borderRadius: 4,
            paddingLeft: 6,
            paddingRight: 6,
            paddingTop: 2,
            paddingBottom: 2,
          },
        },
      },
      overlay: {
        line: { style: 'solid', smooth: false, color: p.infoColor, size: 1.4, dashedValue: [4, 3] },
        point: {
          color: p.infoColor,
          borderColor: colorWithAlpha(p.infoColor, 0.35),
          borderSize: 2,
          radius: 4,
          activeColor: p.accentColor,
          activeBorderColor: colorWithAlpha(p.accentColor, 0.35),
          activeBorderSize: 2,
          activeRadius: 5,
        },
        text: {
          color: p.textColor,
          backgroundColor: colorWithAlpha(p.surfaceRaised, 0.92),
          borderColor: p.infoColor,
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
      timezone: resolvedTimezone,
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

    // Smooth, jitter-free mobile pinch-zoom interception (capture phase on container):
    // 1. Replaces KLineChart's noisy 5x incremental pinch with direct EMA-filtered proportional scaling.
    // 2. Coalesces zoom updates to 1 requestAnimationFrame + 1.8px / 0.8% dead-zone to remove finger tremor.
    // 3. Keeps scroll locked through the 2->1 finger lift transition so releasing a pinch never drifts/flings.
    let pinching = false;
    let suppressSyntheticCancel = false;
    let startDist = 0;
    let smoothedDist = 0;
    let lastAppliedDist = 0;
    let startBarSpace = 8;
    let anchorX = 0;
    let rafId: number | null = null;
    let cooldownTimer: number | null = null;
    let cooldownUntil = 0;

    const getTouchDist = (t0: Touch, t1: Touch) =>
      Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);

    const beginPinchAnchor = (t0: Touch, t1: Touch) => {
      const rect = el.getBoundingClientRect();
      const rawDist = getTouchDist(t0, t1);
      startDist = Math.max(16, rawDist);
      smoothedDist = rawDist;
      lastAppliedDist = rawDist;
      startBarSpace = chart.getBarSpace().bar || 8;
      const mainWidth = chart.getSize(CANDLE_PANE_ID, 'main')?.width || Math.max(120, rect.width - 64);
      const plotMaxX = Math.max(24, mainWidth - 12);
      const midX = (t0.clientX + t1.clientX) / 2 - rect.left;
      anchorX = Math.max(12, Math.min(plotMaxX, midX));
    };

    const cancelPendingChartSingleTouch = () => {
      const target = el.firstElementChild ?? el;
      suppressSyntheticCancel = true;
      try {
        const cancelEv = new Event('touchcancel', { bubbles: true, cancelable: false });
        Object.defineProperty(cancelEv, 'changedTouches', { value: [] });
        Object.defineProperty(cancelEv, 'touches', { value: [] });
        target.dispatchEvent(cancelEv);
      } finally {
        suppressSyntheticCancel = false;
      }
    };

    const flushPinchFrame = () => {
      rafId = null;
      if (!pinching || chartRef.current !== chart) return;
      if (Math.abs(smoothedDist - lastAppliedDist) < 1.8) return;
      const targetBarSpace = Math.max(0.12, Math.min(36, startBarSpace * (smoothedDist / startDist)));
      const curBarSpace = chart.getBarSpace().bar;
      if (!curBarSpace || curBarSpace <= 0) return;
      const stepRatio = targetBarSpace / curBarSpace;
      if (Math.abs(stepRatio - 1) < 0.008) return;
      lastAppliedDist = smoothedDist;
      chart.zoomAtCoordinate(stepRatio, { x: anchorX, y: 0 }, 0);
    };

    const onTouchStartCapture = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        if (cooldownTimer !== null) {
          window.clearTimeout(cooldownTimer);
          cooldownTimer = null;
        }
        if (!pinching) {
          cancelPendingChartSingleTouch();
          pinching = true;
          chart.setScrollEnabled(false);
        }
        if (e.touches.length === 2) {
          beginPinchAnchor(e.touches[0], e.touches[1]);
        }
        e.stopPropagation();
        return;
      }
      if (pinching || Date.now() < cooldownUntil) {
        e.stopPropagation();
      }
    };

    const onTouchMoveCapture = (e: TouchEvent) => {
      if (pinching) {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        if (e.touches.length === 2) {
          const rawDist = getTouchDist(e.touches[0], e.touches[1]);
          smoothedDist = smoothedDist * 0.45 + rawDist * 0.55;
          if (rafId === null) {
            rafId = window.requestAnimationFrame(flushPinchFrame);
          }
        }
        return;
      }
      if (Date.now() < cooldownUntil) {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
      }
    };

    const onTouchEndOrCancelCapture = (e: TouchEvent) => {
      if (suppressSyntheticCancel) return;
      if (!pinching) return;
      e.stopPropagation();
      if (e.touches.length === 2) {
        beginPinchAnchor(e.touches[0], e.touches[1]);
        return;
      }
      if (e.touches.length === 0) {
        pinching = false;
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        cooldownUntil = Date.now() + 90;
        if (cooldownTimer !== null) window.clearTimeout(cooldownTimer);
        cooldownTimer = window.setTimeout(() => {
          cooldownTimer = null;
          chartRef.current?.setScrollEnabled(true);
        }, 90);
      }
    };

    el.addEventListener('touchstart', onTouchStartCapture, { capture: true, passive: true });
    el.addEventListener('touchmove', onTouchMoveCapture, { capture: true, passive: false });
    el.addEventListener('touchend', onTouchEndOrCancelCapture, { capture: true, passive: true });
    el.addEventListener('touchcancel', onTouchEndOrCancelCapture, { capture: true, passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStartCapture, { capture: true });
      el.removeEventListener('touchmove', onTouchMoveCapture, { capture: true });
      el.removeEventListener('touchend', onTouchEndOrCancelCapture, { capture: true });
      el.removeEventListener('touchcancel', onTouchEndOrCancelCapture, { capture: true });
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (cooldownTimer !== null) window.clearTimeout(cooldownTimer);
      chart.setScrollEnabled(true);
      lastViewportKeyRef.current = '';
      lastDataSigRef.current = '';
      chartRef.current = null;
      dispose(el);
    };
    // Only recreate chart instance if transitioning between empty <-> non-empty bars
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bars.length > 0]);

  // 2. Sync symbol, period, and bars into the live KLineChart instance without resetting user zoom on idle refetches
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;
    const viewportKey = `${symbol}:${klineRange}`;
    const lastBar = bars[bars.length - 1];
    const dataSig = `${bars.length}:${bars[0].t}:${lastBar.t}:${lastBar.c}:${lastBar.v ?? 0}`;
    if (viewportKey === lastViewportKeyRef.current && dataSig === lastDataSigRef.current) {
      return;
    }

    const viewportChanged = viewportKey !== lastViewportKeyRef.current;
    lastViewportKeyRef.current = viewportKey;
    lastDataSigRef.current = dataSig;

    const latestPrice = lastBar?.c ?? 100;
    const pricePrecision = latestPrice < 2 ? 4 : 2;
    chart.setSymbol({
      ticker: symbol || 'US',
      pricePrecision,
      volumePrecision: 0,
    });
    chart.setPeriod(toKLinePeriod(klineRange));
    chart.resetData();
    if (viewportChanged) {
      applyDefaultViewport(chart, bars, klineRange);
    }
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

  // 3. Sync theme, updown semantic colors, timezone (default Beijing Time), and static Y-axis width dynamically
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setTimezone(resolvedTimezone);
    chart.setStyles(buildStyles());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedTheme, updown, fixedYAxisWidth, resolvedTimezone]);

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
      { on: klineSettings.ma5, period: 5, color: p.ma5Color },
      { on: klineSettings.ma10, period: 10, color: p.ma10Color },
      { on: klineSettings.ma20, period: 20, color: p.ma20Color },
      { on: klineSettings.ma50, period: 50, color: p.ma50Color },
      { on: klineSettings.ma120, period: 120, color: p.ma120Color },
      { on: klineSettings.ma200, period: 200, color: p.ma200Color },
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
              size: m.period === 200 ? 1.8 : 1.35,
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
              { style: 'dashed', smooth: false, size: 1.1, dashedValue: [4, 3], color: colorWithAlpha('#38bdf8', 0.8) },
              { style: 'dashed', smooth: false, size: 1, dashedValue: [2, 3], color: colorWithAlpha('#38bdf8', 0.45) },
              { style: 'dashed', smooth: false, size: 1.1, dashedValue: [4, 3], color: colorWithAlpha('#38bdf8', 0.8) },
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
                upColor: colorWithAlpha(p.upColor, p.isDark ? 0.5 : 0.46),
                downColor: colorWithAlpha(p.downColor, p.isDark ? 0.5 : 0.46),
                noChangeColor: colorWithAlpha(p.textMuted, 0.35),
              },
            ],
            lines: [
              { style: 'solid', smooth: false, size: 1.1, dashedValue: [2, 2], color: colorWithAlpha(p.ma5Color, 0.88) },
              { style: 'solid', smooth: false, size: 1.1, dashedValue: [2, 2], color: colorWithAlpha(p.ma10Color, 0.88) },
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
          color: p.avgCostColor,
          textColor: p.avgCostText,
          labelBg: p.avgCostLabelBg,
          labelBorder: p.avgCostLabelBorder,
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
          color: p.hifoCostColor,
          textColor: p.hifoCostText,
          labelBg: p.hifoCostLabelBg,
          labelBorder: p.hifoCostLabelBorder,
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
          color: p.targetColor,
          textColor: p.targetText,
          labelBg: p.targetLabelBg,
          labelBorder: p.targetLabelBorder,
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
            textColor: p.lastBadgeText,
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

  return (
    <div className="space-y-2">
      {title && (
        <div data-testid="kline-header-row" className="flex items-center justify-between gap-2 pb-0.5">
          <div className="min-w-0 flex-1">
            <h2 className="text-[14px] font-semibold tracking-tight leading-snug truncate">{title}</h2>
            {subtitle && (
              <p className="text-[11.5px] mt-0.5 leading-snug line-clamp-1" style={{ color: 'var(--text-muted)' }}>
                {subtitle}
              </p>
            )}
          </div>
          {/* Mobile-only header actions: Draw (icon only) on left, Indicator (icon + 指标) on far right */}
          <div className="md:hidden flex items-center gap-1.5 shrink-0 num text-xs">
            <button
              type="button"
              onClick={() => setDrawBarOpen((v) => !v)}
              data-testid="kline-mobile-draw-toggle-btn"
              title="画线"
              aria-label="画线"
              aria-pressed={drawBarOpen}
              style={chipStyle(drawBarOpen || Boolean(activeDrawTool) || drawingCount > 0)}
              className="press shrink-0 inline-flex items-center justify-center h-7 w-7 rounded-full cursor-pointer"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setIndicatorModalOpen(true)}
              data-testid="kline-mobile-indicator-manager-btn"
              title="指标管理"
              aria-label="指标管理"
              style={chipStyle(activeIndicatorCount > 0)}
              className="press shrink-0 inline-flex items-center gap-1 h-7 rounded-full px-2.5 text-[11.5px] font-semibold whitespace-nowrap cursor-pointer"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>指标</span>
            </button>
          </div>
        </div>
      )}

      {/* Unified Compact Top Toolbar: 日/周/月/季/年/5分 + Drawing + Indicator Manager */}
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

        <div className={`${title ? 'hidden md:flex' : 'flex'} flex-wrap items-center gap-1.5 num text-xs`}>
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

      {/* Style C: Immersive Futu/Broker Single-Canvas Multi-Pane Frame + Bottom Direct Sub-Pane Strip */}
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
            <div
              ref={containerRef}
              className="w-full"
              style={{ height: `${totalChartHeight}px` }}
            />
          </div>

          {/* Style C Signature Bottom Strip: Direct Sub-Pane Switcher */}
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
            <span
              data-testid="kline-timezone-label"
              className="shrink-0 text-[10.5px] font-medium whitespace-nowrap"
              style={{ color: 'var(--text-muted)' }}
            >
              {resolveTimezoneLabel(resolvedTimezone)}
            </span>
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
