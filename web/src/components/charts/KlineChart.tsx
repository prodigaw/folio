import React, { Suspense, lazy, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  dispose,
  init,
  type Chart,
  type Crosshair,
  type DeepPartial,
  type KLineData,
  type Period,
  type Styles,
} from 'klinecharts';
import {
  ArrowRight,
  Calendar,
  ChevronDown,
  Eye,
  EyeOff,
  Maximize2,
  Minimize2,
  Pencil,
  Ruler,
  SlidersHorizontal,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { AlertRule, KlineBar, SymbolExecutionsResponse, TradeOrder } from '../../types/api';
import {
  KLINE_BAR_SPACE_MAX,
  KLINE_BAR_SPACE_MIN,
  clampKlineBarSpace,
  countActiveKlineIndicators,
  useKlineZoom,
  usePreferences,
  type KlineCompareSymbol,
  type KlineRange,
  type KlineScaleType,
  type KlineZoomScaleMap,
  type SubIndicator,
} from '../../context/PreferencesContext';
import { subscribeLiveQuote } from '../../hooks/useLiveStream';
import { fmtCompactNumber, fmtPrice } from '../../utils/format';
import { colorWithAlpha, readNovaChartPalette } from '../../utils/themeTokens';
import { EmptyState, Skeleton, hasOpenOverlay } from '../ui/Primitives';
import {
  aggregateExecutionsByBar,
  computeSessionBands,
  ensureKLineExtensionsRegistered,
  findNearestBarIndex,
  type CompareExtendData,
  type CostLineExtendData,
  type EventMarkerExtendData,
  type ExecMarkerExtendData,
  type MeasureExtendData,
  type SessionBandExtendData,
} from './klineExtensions';

const ChartIndicatorModal = lazy(() =>
  import('./ChartIndicatorModal').then((m) => ({ default: m.ChartIndicatorModal }))
);

export const KLINE_RANGE_MAP: Record<KlineRange, { ktype: number; label: string }> = {
  intraday: { ktype: 1, label: '分时' },
  '1m': { ktype: 1, label: '1分' },
  '5m': { ktype: 6, label: '5分' },
  '15m': { ktype: 7, label: '15分' },
  '30m': { ktype: 10, label: '30分' },
  '60m': { ktype: 8, label: '60分' },
  day: { ktype: 2, label: '日' },
  week: { ktype: 3, label: '周' },
  month: { ktype: 4, label: '月' },
  quarter: { ktype: 11, label: '季' },
  year: { ktype: 5, label: '年' },
};

export interface KlineCorporateEvent {
  date: string; // YYYY-MM-DD
  kind: 'earnings' | 'dividend' | 'split';
  label: string;
}

const KLINE_PERIOD_BUTTONS: Array<{ value: KlineRange; label: string }> = [
  { value: 'intraday', label: '分时' },
  { value: 'day', label: '日' },
  { value: 'week', label: '周' },
  { value: 'month', label: '月' },
  { value: 'quarter', label: '季' },
  { value: 'year', label: '年' },
];

const ALL_MINUTE_OPTIONS: Array<{ value: KlineRange; label: string }> = [
  { value: '1m', label: '1分' },
  { value: '5m', label: '5分' },
  { value: '15m', label: '15分' },
  { value: '30m', label: '30分' },
  { value: '60m', label: '60分' },
];

const QUICK_ZOOM_WINDOWS: Array<{ id: string; label: string; days: number | 'ytd' | 'all' }> = [
  { id: '1m', label: '1M', days: 30 },
  { id: '3m', label: '3M', days: 90 },
  { id: '6m', label: '6M', days: 180 },
  { id: 'ytd', label: 'YTD', days: 'ytd' },
  { id: '1y', label: '1Y', days: 365 },
  { id: '5y', label: '5Y', days: 1825 },
  { id: 'all', label: '全景', days: 'all' },
];

const DRAWING_TOOLS: Array<{ id: string; label: string; isMeasure?: boolean }> = [
  { id: 'straightLine', label: '趋势线' },
  { id: 'rayLine', label: '射线' },
  { id: 'segment', label: '线段' },
  { id: 'horizontalStraightLine', label: '水平支撑线' },
  { id: 'parallelStraightLine', label: '平行通道' },
  { id: 'fibonacciLine', label: '斐波那契' },
  { id: 'priceLine', label: '价格标' },
  { id: 'brush', label: '画笔' },
  { id: 'folioMeasure', label: '测距尺', isMeasure: true },
];

export const DEFAULT_KLINE_TIMEZONE = 'Asia/Shanghai';

const tzDateTimeFmtCache = new Map<string, Intl.DateTimeFormat>();

function getTzDateTimeFormatter(tz: string): Intl.DateTimeFormat {
  let fmt = tzDateTimeFmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    if (tzDateTimeFmtCache.size > 16) {
      tzDateTimeFmtCache.clear();
    }
    tzDateTimeFmtCache.set(tz, fmt);
  }
  return fmt;
}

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

export function isIntradayKlineRange(range: KlineRange): boolean {
  return (
    range === 'intraday' ||
    range === '1m' ||
    range === '5m' ||
    range === '15m' ||
    range === '30m' ||
    range === '60m'
  );
}

export function fmtBarTimestamp(
  tsMs: number,
  range: KlineRange,
  timezone: string = DEFAULT_KLINE_TIMEZONE
): string {
  const tz = timezone?.trim() || DEFAULT_KLINE_TIMEZONE;
  try {
    const parts = getTzDateTimeFormatter(tz).formatToParts(new Date(tsMs));
    let y = '';
    let m = '';
    let day = '';
    let hh = '';
    let mm = '';
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.type === 'year') y = p.value;
      else if (p.type === 'month') m = p.value;
      else if (p.type === 'day') day = p.value;
      else if (p.type === 'hour') hh = p.value === '24' ? '00' : p.value;
      else if (p.type === 'minute') mm = p.value;
    }
    if (range === 'year') return `${y}年`;
    if (range === 'quarter') return `${y} Q${Math.floor((Number(m) - 1) / 3) + 1}`;
    if (range === 'month') return `${y}-${m}`;
    if (isIntradayKlineRange(range)) return `${y}-${m}-${day} ${hh}:${mm}`;
    return `${y}-${m}-${day}`;
  } catch {
    const d = new Date(tsMs);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    if (range === 'year') return `${y}年`;
    if (range === 'quarter') return `${y} Q${Math.floor(d.getMonth() / 3) + 1}`;
    if (range === 'month') return `${y}-${m}`;
    if (isIntradayKlineRange(range)) {
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      return `${y}-${m}-${day} ${hh}:${mm}`;
    }
    return `${y}-${m}-${day}`;
  }
}

function toKLinePeriod(range: KlineRange): Period {
  switch (range) {
    case 'intraday':
    case '1m':
      return { type: 'minute', span: 1 };
    case '5m':
      return { type: 'minute', span: 5 };
    case '15m':
      return { type: 'minute', span: 15 };
    case '30m':
      return { type: 'minute', span: 30 };
    case '60m':
      return { type: 'hour', span: 1 };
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
 * Full historical bars remain loaded in KLineChart so users can pan left,
 * wheel-zoom out, or click quick zoom windows at zero latency.
 */
export function resolveDefaultVisibleBars(range: KlineRange, isMobile: boolean): number | null {
  switch (range) {
    case 'intraday':
      return isMobile ? 160 : 390;
    case '1m':
      return isMobile ? 80 : 160;
    case '5m':
      return isMobile ? 56 : 96;
    case '15m':
      return isMobile ? 56 : 96;
    case '30m':
      return isMobile ? 56 : 96;
    case '60m':
      return isMobile ? 56 : 96;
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
    default:
      return isMobile ? 72 : 120;
  }
}

export interface ChartViewportPlan {
  barSpace: number;
  rightPadPx: number;
  usedSavedZoom: boolean;
  shouldRequestFullHistory: boolean;
}

/**
 * Resolves the target barSpace for initial render or timeframe/symbol switch.
 * When `rememberZoom` is enabled and a saved barSpace exists for the active timeframe
 * (e.g., daily / weekly / intraday), restores that zoom level directly while guarding
 * against tiny squished short-history tickers and requesting Stage-2 history when needed.
 */
export function resolveChartViewportPlan(params: {
  period: KlineRange;
  barCount: number;
  plotWidth: number;
  isMobile: boolean;
  rememberZoom: boolean;
  savedBarSpace?: number | null;
  hasMoreHistory?: boolean;
}): ChartViewportPlan {
  const {
    period,
    barCount,
    plotWidth,
    isMobile,
    rememberZoom,
    savedBarSpace,
    hasMoreHistory = false,
  } = params;
  const rightPadPx = isMobile ? 30 : 48;
  const usableW = Math.max(120, plotWidth - rightPadPx);
  const fitAllBarSpace = Math.max(
    KLINE_BAR_SPACE_MIN,
    Math.min(36, usableW / Math.max(12, barCount))
  );

  const validSaved = rememberZoom ? clampKlineBarSpace(savedBarSpace) : null;
  if (validSaved !== null) {
    const estVisibleBars = usableW / validSaved;
    const shouldRequestFullHistory = Boolean(
      hasMoreHistory && barCount > 0 && estVisibleBars >= Math.max(0, barCount - 24)
    );
    const barSpace =
      !hasMoreHistory && barCount > 0 && barCount * validSaved < usableW * 0.35
        ? Math.max(validSaved, fitAllBarSpace)
        : validSaved;
    return {
      barSpace,
      rightPadPx,
      usedSavedZoom: true,
      shouldRequestFullHistory,
    };
  }

  const defBars = resolveDefaultVisibleBars(period, isMobile);
  const count = defBars === null ? barCount : Math.min(barCount, defBars);
  const barSpace = Math.max(0.08, Math.min(36, usableW / Math.max(12, count)));
  return {
    barSpace,
    rightPadPx,
    usedSavedZoom: false,
    shouldRequestFullHistory: false,
  };
}

function fmtSignedPct(val: number): string {
  const sign = val >= 0 ? '+' : '';
  return `${sign}${val.toFixed(1)}%`;
}

export interface CrosshairPctFromLatest {
  pct: number;
  text: string;
  direction: 'up' | 'down' | 'flat';
}

/**
 * Computes percentage change of the crosshair cursor price relative to the latest close price.
 * Positive when cursor is above latest price, negative when below, neutral when within ±0.005%.
 */
export function computeCrosshairPctFromLatest(
  crosshairPrice: number,
  latestPrice: number
): CrosshairPctFromLatest | null {
  if (!Number.isFinite(crosshairPrice) || !Number.isFinite(latestPrice) || latestPrice <= 0) {
    return null;
  }
  const pct = ((crosshairPrice - latestPrice) / latestPrice) * 100;
  if (!Number.isFinite(pct)) return null;
  if (Math.abs(pct) < 0.005) {
    return { pct: 0, text: '0.00%', direction: 'flat' };
  }
  const abs = Math.abs(pct);
  const sign = pct > 0 ? '+' : '-';
  const digits = abs >= 1000 ? 0 : abs >= 100 ? 1 : 2;
  return {
    pct,
    text: `${sign}${abs.toFixed(digits)}%`,
    direction: pct > 0 ? 'up' : 'down',
  };
}

interface CrosshairPctBadgeState {
  top: number;
  left: number;
  maxWidth: number;
  placement: 'below' | 'above';
  text: string;
  direction: 'up' | 'down' | 'flat';
}

interface CrosshairPctBadgeHandle {
  update: (next: CrosshairPctBadgeState | null) => void;
}

const CrosshairPctBadge = React.memo(
  React.forwardRef<CrosshairPctBadgeHandle>((_, ref) => {
    const [state, setState] = useState<CrosshairPctBadgeState | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        update: (next) => {
          setState((prev) => {
            if (prev === null && next === null) return prev;
            if (
              prev &&
              next &&
              prev.top === next.top &&
              prev.left === next.left &&
              prev.maxWidth === next.maxWidth &&
              prev.placement === next.placement &&
              prev.text === next.text &&
              prev.direction === next.direction
            ) {
              return prev;
            }
            return next;
          });
        },
      }),
      []
    );

    if (!state) return null;

    const accentVar =
      state.direction === 'up'
        ? 'var(--market-up)'
        : state.direction === 'down'
        ? 'var(--market-down)'
        : null;

    const badgeStyle: React.CSSProperties = accentVar
      ? {
          top: `${state.top}px`,
          left: `${state.left}px`,
          maxWidth: `${state.maxWidth}px`,
          color: accentVar,
          backgroundColor: `color-mix(in srgb, var(--surface-raised) 94%, ${accentVar} 6%)`,
          boxShadow: `0 1px 4px rgba(0, 0, 0, 0.16), inset 0 0 0 1px color-mix(in srgb, ${accentVar} 45%, var(--border-strong))`,
        }
      : {
          top: `${state.top}px`,
          left: `${state.left}px`,
          maxWidth: `${state.maxWidth}px`,
          color: 'var(--text-secondary)',
          backgroundColor: 'color-mix(in srgb, var(--surface-raised) 94%, transparent)',
          boxShadow: '0 1px 4px rgba(0, 0, 0, 0.16), inset 0 0 0 1px var(--border-strong)',
        };

    return (
      <div
        data-testid="kline-crosshair-pct-badge"
        data-direction={state.direction}
        data-placement={state.placement}
        aria-hidden="true"
        className="pointer-events-none select-none absolute z-10 num inline-flex items-center whitespace-nowrap rounded-[4px] px-[5px] py-[2px] text-[10px] font-semibold leading-[13px] tracking-tight"
        style={badgeStyle}
      >
        {state.text}
      </div>
    );
  })
);
CrosshairPctBadge.displayName = 'CrosshairPctBadge';

// LocalStorage persistence for per-symbol user drawings
interface PersistedDrawing {
  name: string;
  points: Array<{ timestamp?: number; value?: number }>;
}

const DRAWINGS_LS_PREFIX = 'folio.klineDrawings.v1.';

function loadPersistedDrawings(symbol: string): PersistedDrawing[] {
  if (!symbol || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(DRAWINGS_LS_PREFIX + symbol.toUpperCase());
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (d): d is PersistedDrawing =>
        Boolean(d) && typeof d.name === 'string' && Array.isArray(d.points) && d.points.length > 0
    );
  } catch {
    return [];
  }
}

function savePersistedDrawings(symbol: string, drawings: PersistedDrawing[]) {
  if (!symbol || typeof localStorage === 'undefined') return;
  try {
    const key = DRAWINGS_LS_PREFIX + symbol.toUpperCase();
    if (drawings.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(drawings.slice(-40)));
    }
  } catch {
    // ignore storage quota errors
  }
}

const CANDLE_PANE_ID = 'candle_pane';
const VOL_PANE_ID = 'folio_vol_pane';
const SUB_PANE_ID = 'folio_sub_pane';
const SUB_PANE_2_ID = 'folio_sub_pane_2';
const REF_OVERLAY_GROUP = 'folio_refs';
const EXEC_OVERLAY_GROUP = 'folio_execs';
const EVENT_OVERLAY_GROUP = 'folio_events';
const SESSION_OVERLAY_GROUP = 'folio_sessions';
const USER_DRAW_GROUP = 'folio_user_drawings';

interface HoverOhlcSnapshot {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose: number;
  volume: number;
}

interface HoverOhlcStripHandle {
  update: (next: HoverOhlcSnapshot | null) => void;
}

const HoverOhlcStrip = React.memo(
  React.forwardRef<
    HoverOhlcStripHandle,
    { fallback: HoverOhlcSnapshot | null; range: KlineRange; timezone: string }
  >(({ fallback, range, timezone }, ref) => {
    const [hover, setHover] = useState<HoverOhlcSnapshot | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        update: (next) => {
          setHover((prev) => {
            if (prev === null && next === null) return prev;
            if (
              prev &&
              next &&
              prev.ts === next.ts &&
              prev.close === next.close &&
              prev.volume === next.volume
            ) {
              return prev;
            }
            return next;
          });
        },
      }),
      []
    );

    const stripOhlc = hover ?? fallback;
    if (!stripOhlc) return null;

    const stripDelta = stripOhlc.close - stripOhlc.prevClose;
    const stripPct = stripOhlc.prevClose > 0 ? (stripDelta / stripOhlc.prevClose) * 100 : 0;
    const stripAmp =
      stripOhlc.prevClose > 0 ? ((stripOhlc.high - stripOhlc.low) / stripOhlc.prevClose) * 100 : 0;

    return (
      <div
        data-testid="kline-ohlc-strip"
        className="hidden sm:flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1 text-[11px] num"
        style={{
          borderBottom: '1px solid var(--border)',
          backgroundColor: 'var(--surface-subtle)',
          color: 'var(--text-secondary)',
        }}
      >
        <span style={{ color: 'var(--text-muted)' }}>
          {fmtBarTimestamp(stripOhlc.ts, range, timezone)}
        </span>
        <span>
          开 <strong style={{ color: 'var(--text)' }}>{fmtPrice(stripOhlc.open)}</strong>
        </span>
        <span>
          高 <strong style={{ color: 'var(--market-up)' }}>{fmtPrice(stripOhlc.high)}</strong>
        </span>
        <span>
          低 <strong style={{ color: 'var(--market-down)' }}>{fmtPrice(stripOhlc.low)}</strong>
        </span>
        <span>
          收{' '}
          <strong style={{ color: stripDelta >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
            {fmtPrice(stripOhlc.close)}
          </strong>
        </span>
        <span style={{ color: stripDelta >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
          {stripDelta >= 0 ? '+' : ''}
          {stripDelta.toFixed(2)} ({stripPct >= 0 ? '+' : ''}
          {stripPct.toFixed(2)}%)
        </span>
        <span>
          振幅 <strong style={{ color: 'var(--text)' }}>{stripAmp.toFixed(2)}%</strong>
        </span>
        {stripOhlc.volume > 0 && (
          <span>
            量 <strong style={{ color: 'var(--text)' }}>{fmtCompactNumber(stripOhlc.volume)}</strong>
          </span>
        )}
      </div>
    );
  })
);
HoverOhlcStrip.displayName = 'HoverOhlcStrip';

export const KlineChart: React.FC<{
  title?: string;
  subtitle?: string;
  symbol?: string;
  bars: KlineBar[];
  source?: string;
  prevClose?: number | null;
  avgCost?: number | null;
  hifoNextCost?: number | null;
  analystTargetAvg?: number | null;
  executions?: SymbolExecutionsResponse['markers'];
  activeOrders?: TradeOrder[];
  priceAlerts?: AlertRule[];
  corporateEvents?: KlineCorporateEvent[];
  compareBars?: KlineBar[];
  loading?: boolean;
  extendedHours?: boolean;
  onToggleExtendedHours?: () => void;
  hasMoreHistory?: boolean;
  onRequestFullHistory?: () => void;
  mainHeight?: number;
  timezone?: string;
}> = React.memo(({
  title,
  subtitle,
  symbol = '',
  bars,
  source,
  prevClose,
  avgCost,
  hifoNextCost,
  analystTargetAvg,
  executions,
  activeOrders,
  priceAlerts,
  corporateEvents,
  compareBars,
  loading,
  extendedHours,
  onToggleExtendedHours,
  hasMoreHistory = false,
  onRequestFullHistory,
  mainHeight: customMainHeight,
  timezone = DEFAULT_KLINE_TIMEZONE,
}) => {
  const {
    resolvedTheme,
    updown,
    privacy,
    klineRange,
    setKlineRange,
    klineScale,
    setKlineScale,
    klineStyle,
    klineCompare,
    setKlineCompare,
    klineRememberZoom,
    klineParams,
    subInd,
    subInd2,
    klineSettings,
  } = usePreferences();
  const {
    klineZoomScales,
    setKlineZoomScale,
    clearKlineZoomScale,
    klineZoomResetSeq,
  } = useKlineZoom();

  const resolvedTimezone = timezone?.trim() || DEFAULT_KLINE_TIMEZONE;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<Chart | null>(null);
  const barsRef = useRef<KLineData[]>([]);
  const liveUpdateCbRef = useRef<((bar: KLineData) => void) | null>(null);
  const klineRangeRef = useRef<KlineRange>(klineRange);
  klineRangeRef.current = klineRange;
  const timezoneRef = useRef<string>(resolvedTimezone);
  timezoneRef.current = resolvedTimezone;
  const klineRememberZoomRef = useRef<boolean>(klineRememberZoom);
  klineRememberZoomRef.current = klineRememberZoom;
  const klineZoomScalesRef = useRef<KlineZoomScaleMap>(klineZoomScales);
  klineZoomScalesRef.current = klineZoomScales;
  const setKlineZoomScaleRef = useRef(setKlineZoomScale);
  setKlineZoomScaleRef.current = setKlineZoomScale;
  const liveZoomByRangeRef = useRef<KlineZoomScaleMap>({ ...klineZoomScales });
  const zoomSaveTimerRef = useRef<number | null>(null);
  const pendingZoomSaveRef = useRef<{ range: KlineRange; barSpace: number } | null>(null);
  const lastZoomResetSeqRef = useRef<number>(klineZoomResetSeq);
  const lastViewportKeyRef = useRef<string>('');
  const lastDataSigRef = useRef<string>('');
  const lastFirstTsRef = useRef<number>(0);
  const lastBarLenRef = useRef<number>(0);
  const suppressDataLoadRef = useRef<boolean>(false);
  const appliedSymbolKeyRef = useRef<string>('');
  const appliedPeriodKeyRef = useRef<string>('');
  const hasMoreHistoryRef = useRef<boolean>(hasMoreHistory);
  hasMoreHistoryRef.current = hasMoreHistory;
  const onRequestFullHistoryRef = useRef<(() => void) | undefined>(onRequestFullHistory);
  onRequestFullHistoryRef.current = onRequestFullHistory;
  const pendingZoomRef = useRef<number | 'ytd' | 'all' | null>(null);
  const selectedDrawingIdRef = useRef<string | null>(null);
  const pendingDrawIdRef = useRef<string | null>(null);
  const styleEffectInitializedRef = useRef<boolean>(false);
  const crosshairPctBadgeRef = useRef<CrosshairPctBadgeHandle | null>(null);
  const ohlcStripRef = useRef<HoverOhlcStripHandle | null>(null);
  const activeCrosshairYRef = useRef<number | null>(null);
  const crosshairPctRafRef = useRef<number | null>(null);

  const [indicatorModalOpen, setIndicatorModalOpen] = useState(false);
  const [drawBarOpen, setDrawBarOpen] = useState(false);
  const [minuteMenuOpen, setMinuteMenuOpen] = useState(false);
  const [activeDrawTool, setActiveDrawTool] = useState<string | null>(null);
  const [drawingCount, setDrawingCount] = useState(0);
  const [drawingsHidden, setDrawingsHidden] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [scrolledAway, setScrolledAway] = useState(false);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );

  const isIntraday = isIntradayKlineRange(klineRange);
  const isTimeShare = klineRange === 'intraday';
  const isIntradayRef = useRef<boolean>(isIntraday);
  isIntradayRef.current = isIntraday;
  const extendedHoursRef = useRef<boolean>(Boolean(extendedHours));
  extendedHoursRef.current = Boolean(extendedHours);
  const activeCompareSymbol: KlineCompareSymbol =
    klineCompare && klineCompare !== symbol.toUpperCase() && (compareBars?.length ?? 0) > 1
      ? klineCompare
      : '';
  const effectiveScale: KlineScaleType =
    activeCompareSymbol && klineScale === 'normal' ? 'percentage' : klineScale;

  const activeIndicatorCount = countActiveKlineIndicators(klineSettings, subInd, subInd2);
  const activeExtraMinute = ALL_MINUTE_OPTIONS.find((m) => m.value === klineRange);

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

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let raf: number | null = null;
    const onResize = () => {
      if (raf !== null) return;
      raf = window.requestAnimationFrame(() => {
        raf = null;
        setViewportWidth(containerRef.current?.clientWidth || window.innerWidth);
      });
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      window.removeEventListener('resize', onResize);
      if (raf !== null) window.cancelAnimationFrame(raf);
    };
  }, []);

  const isMobileViewport = viewportWidth <= 640;
  const latestClose = bars[bars.length - 1]?.c ?? 100;
  // Lock Y-axis width so tick label length changes never shake candles horizontally
  const fixedYAxisWidth =
    effectiveScale === 'percentage'
      ? isMobileViewport
        ? 58
        : 66
      : latestClose >= 10000
      ? 72
      : isMobileViewport
      ? 56
      : 64;
  const fixedYAxisWidthRef = useRef<number>(fixedYAxisWidth);
  fixedYAxisWidthRef.current = fixedYAxisWidth;

  const syncCrosshairPctBadge = useCallback((y: number | null) => {
    activeCrosshairYRef.current = y;
    const badge = crosshairPctBadgeRef.current;
    if (!badge) return;
    const chart = chartRef.current;
    if (y === null || !chart || !Number.isFinite(y)) {
      badge.update(null);
      return;
    }
    const list = barsRef.current;
    const latestPrice = list.length > 0 ? list[list.length - 1]?.close : NaN;
    if (!Number.isFinite(latestPrice) || latestPrice <= 0) {
      badge.update(null);
      return;
    }
    if (typeof chart.convertFromPixel !== 'function') {
      badge.update(null);
      return;
    }
    try {
      const mainSize = chart.getSize(CANDLE_PANE_ID, 'main');
      const paneHeight = mainSize?.height ?? 0;
      if (paneHeight <= 0 || y < 0 || y > paneHeight) {
        badge.update(null);
        return;
      }
      const rawPoint = chart.convertFromPixel([{ y }], { paneId: CANDLE_PANE_ID });
      const pt = Array.isArray(rawPoint) ? rawPoint[0] : rawPoint;
      const value = typeof pt?.value === 'number' ? pt.value : NaN;
      const computed = computeCrosshairPctFromLatest(value, latestPrice);
      if (!computed) {
        badge.update(null);
        return;
      }
      const rootSize = chart.getSize(CANDLE_PANE_ID, 'root');
      const yAxisSize = chart.getSize(CANDLE_PANE_ID, 'yAxis');
      const paneTop = rootSize?.top ?? 0;
      const yAxisWidth =
        yAxisSize && yAxisSize.width > 0 ? yAxisSize.width : fixedYAxisWidthRef.current;
      const yAxisLeft =
        yAxisSize && yAxisSize.left > 0 ? yAxisSize.left : mainSize?.width ?? 0;
      // Place directly underneath KLineChart's Y-axis crosshair price pill (~18px tall centered at y);
      // flip cleanly above when cursor nears the bottom border of the candle pane.
      const pricePillHalfH = 10;
      const pctPillH = 17;
      const belowY = y + pricePillHalfH;
      const fitsBelow = belowY + pctPillH <= paneHeight - 1;
      const resolvedY = fitsBelow ? belowY : Math.max(2, y - pricePillHalfH - pctPillH);
      badge.update({
        top: Math.round(paneTop + resolvedY),
        left: Math.round(yAxisLeft),
        maxWidth: Math.max(40, Math.round(yAxisWidth - 2)),
        placement: fitsBelow ? 'below' : 'above',
        text: computed.text,
        direction: computed.direction,
      });
    } catch {
      badge.update(null);
    }
  }, []);

  const scheduleCrosshairPctRefresh = useCallback(() => {
    if (activeCrosshairYRef.current === null) return;
    if (crosshairPctRafRef.current !== null) return;
    crosshairPctRafRef.current = window.requestAnimationFrame(() => {
      crosshairPctRafRef.current = null;
      if (activeCrosshairYRef.current !== null) {
        syncCrosshairPctBadge(activeCrosshairYRef.current);
      }
    });
  }, [syncCrosshairPctBadge]);

  const effectiveSubInd2: SubIndicator = subInd2 !== 'none' && subInd2 !== subInd ? subInd2 : 'none';
  const volPaneH = klineSettings.volume ? (isMobileViewport ? 64 : 78) : 0;
  const subPaneH = subInd !== 'none' ? (isMobileViewport ? 84 : 100) : 0;
  const subPane2H = effectiveSubInd2 !== 'none' ? (isMobileViewport ? 80 : 94) : 0;

  const baseMainHeight = isFullscreen
    ? Math.max(
        320,
        (typeof window !== 'undefined' ? window.innerHeight : 800) - 170 - volPaneH - subPaneH - subPane2H
      )
    : isMobileViewport
    ? 276
    : customMainHeight
    ? Math.max(240, Math.min(640, customMainHeight))
    : 368;
  const totalChartHeight = baseMainHeight + volPaneH + subPaneH + subPane2H;

  const commitZoomScale = useCallback((range: KlineRange, barSpace: number) => {
    if (!klineRememberZoomRef.current) return;
    const clamped = clampKlineBarSpace(barSpace);
    if (clamped === null) return;
    if (zoomSaveTimerRef.current !== null) {
      window.clearTimeout(zoomSaveTimerRef.current);
      zoomSaveTimerRef.current = null;
    }
    pendingZoomSaveRef.current = null;
    liveZoomByRangeRef.current = { ...liveZoomByRangeRef.current, [range]: clamped };
    setKlineZoomScaleRef.current(range, clamped);
  }, []);

  const flushPendingZoomSave = useCallback(() => {
    if (zoomSaveTimerRef.current !== null) {
      window.clearTimeout(zoomSaveTimerRef.current);
      zoomSaveTimerRef.current = null;
    }
    const pending = pendingZoomSaveRef.current;
    pendingZoomSaveRef.current = null;
    if (pending && klineRememberZoomRef.current) {
      setKlineZoomScaleRef.current(pending.range, pending.barSpace);
    }
  }, []);

  const scheduleZoomPersist = useCallback((range: KlineRange, barSpace: number) => {
    if (!klineRememberZoomRef.current) return;
    const clamped = clampKlineBarSpace(barSpace);
    if (clamped === null) return;
    liveZoomByRangeRef.current = { ...liveZoomByRangeRef.current, [range]: clamped };
    pendingZoomSaveRef.current = { range, barSpace: clamped };
    if (zoomSaveTimerRef.current !== null) {
      window.clearTimeout(zoomSaveTimerRef.current);
    }
    zoomSaveTimerRef.current = window.setTimeout(() => {
      zoomSaveTimerRef.current = null;
      const pending = pendingZoomSaveRef.current;
      pendingZoomSaveRef.current = null;
      if (pending && klineRememberZoomRef.current) {
        setKlineZoomScaleRef.current(pending.range, pending.barSpace);
      }
    }, 180);
  }, []);

  // Apply saved per-timeframe zoom scale (when enabled) or comfortable default visible bar count
  const applyViewport = useCallback(
    (chart: Chart | null, seriesBars: KlineBar[], period: KlineRange, forceDefault = false) => {
      if (!chart || seriesBars.length === 0) return;
      const size = chart.getSize(CANDLE_PANE_ID, 'main');
      const plotW = Math.max(240, size?.width || containerRef.current?.clientWidth || 720);
      const mobile = (containerRef.current?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280)) <= 640;
      const savedBarSpace = forceDefault
        ? null
        : liveZoomByRangeRef.current[period] ?? klineZoomScalesRef.current[period] ?? null;

      const plan = resolveChartViewportPlan({
        period,
        barCount: seriesBars.length,
        plotWidth: plotW,
        isMobile: mobile,
        rememberZoom: klineRememberZoomRef.current,
        savedBarSpace,
        hasMoreHistory: hasMoreHistoryRef.current,
      });

      chart.setBarSpace(plan.barSpace);
      chart.setOffsetRightDistance(plan.rightPadPx);
      chart.scrollToRealTime(0);
      setScrolledAway(false);
      if (plan.shouldRequestFullHistory) {
        onRequestFullHistoryRef.current?.();
      }
    },
    []
  );

  // Quick range zoom (1M / 3M / 6M / YTD / 1Y / 5Y / 全景)
  const applyQuickZoom = useCallback(
    (chart: Chart, seriesBars: KlineBar[], days: number | 'ytd' | 'all', animateMs = 160): number | null => {
      if (seriesBars.length === 0) return null;
      const size = chart.getSize(CANDLE_PANE_ID, 'main');
      const plotW = Math.max(240, size?.width || containerRef.current?.clientWidth || 720);
      const rightPadPx = isMobileViewport ? 28 : 44;

      let count = seriesBars.length;
      if (days !== 'all') {
        const lastSec = seriesBars[seriesBars.length - 1].t;
        let cutoffSec = lastSec;
        if (days === 'ytd') {
          const yr = new Date(lastSec * 1000).getUTCFullYear();
          cutoffSec = Math.floor(Date.UTC(yr, 0, 1) / 1000);
        } else {
          cutoffSec = lastSec - days * 86400;
        }
        const startIdx = findNearestBarIndex(seriesBars, cutoffSec);
        count = Math.max(10, seriesBars.length - startIdx);
      }
      const targetBarSpace = Math.max(0.06, Math.min(36, (plotW - rightPadPx) / Math.max(8, count)));
      chart.setBarSpace(targetBarSpace);
      chart.setOffsetRightDistance(rightPadPx);
      chart.scrollToRealTime(animateMs);
      setScrolledAway(false);
      return targetBarSpace;
    },
    [isMobileViewport]
  );

  const handleQuickZoom = (days: number | 'ytd' | 'all') => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;
    const needsBackfill = hasMoreHistory && (days === 'all' || (typeof days === 'number' && days > 365));
    if (needsBackfill) {
      pendingZoomRef.current = days;
      onRequestFullHistory?.();
    } else {
      pendingZoomRef.current = null;
    }
    const targetBarSpace = applyQuickZoom(chart, bars, days, 160);
    if (targetBarSpace !== null && klineRememberZoomRef.current) {
      commitZoomScale(klineRangeRef.current, targetBarSpace);
    }
  };

  // Helper: deterministic Folio "Nova" palette synced with index.css tokens
  const readPalette = () => readNovaChartPalette(resolvedTheme, updown);

  const buildStyles = (): DeepPartial<Styles> => {
    const p = readPalette();
    const resolvedCandleType = isTimeShare ? 'area' : klineStyle;
    const areaLineColor = isTimeShare
      ? latestClose >= (prevClose ?? latestClose)
        ? p.upColor
        : p.downColor
      : p.accentColor;
    const reducedMotion =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false;

    return {
      grid: {
        show: true,
        horizontal: { show: true, size: 1, color: p.gridColor, style: 'solid' },
        vertical: { show: true, size: 1, color: p.gridColor, style: 'solid' },
      },
      candle: {
        type: resolvedCandleType,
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
        area: {
          lineSize: 1.8,
          lineColor: areaLineColor,
          value: 'close',
          smooth: false,
          backgroundColor: [
            { offset: 0, color: colorWithAlpha(areaLineColor, 0.02) },
            { offset: 1, color: colorWithAlpha(areaLineColor, p.isDark ? 0.24 : 0.18) },
          ],
          point: {
            show: true,
            color: areaLineColor,
            radius: 3.5,
            rippleColor: colorWithAlpha(areaLineColor, 0.28),
            rippleRadius: 7,
            animation: !reducedMotion,
            animationDuration: 1200,
          },
        },
        priceMark: {
          show: true,
          high: { show: !isTimeShare, color: p.textSecondary, textSize: 10, textFamily: p.fontFamily },
          low: { show: !isTimeShare, color: p.textSecondary, textSize: 10, textFamily: p.fontFamily },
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
        // Floating detail card on crosshair hover (enriched with Δ$ & Amplitude%)
        tooltip: {
          showRule: 'follow_cross',
          showType: 'rect',
          offsetLeft: 8,
          offsetTop: 24,
          rect: {
            position: 'pointer',
            paddingLeft: 8,
            paddingRight: 8,
            paddingTop: 6,
            paddingBottom: 6,
            offsetLeft: 10,
            offsetTop: 22,
            offsetRight: 10,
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
            marginTop: 2.5,
            marginRight: 0,
            marginBottom: 2.5,
            defaultValue: '—',
            template: ({ prev, current }) => {
              if (!current) return [];
              const refPrev = prev?.close ?? current.open;
              const chgAmt = current.close - refPrev;
              const chgPct = refPrev > 0 ? (chgAmt / refPrev) * 100 : 0;
              const ampPct = refPrev > 0 ? ((current.high - current.low) / refPrev) * 100 : 0;
              const chgColor = chgAmt >= 0 ? p.upColor : p.downColor;
              const chgSign = chgAmt >= 0 ? '+' : '';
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
                  value: {
                    text: `${chgSign}${chgAmt.toFixed(2)} (${chgSign}${chgPct.toFixed(2)}%)`,
                    color: chgColor,
                  },
                },
                {
                  title: { text: '振幅 ', color: p.textMuted },
                  value: { text: `${ampPct.toFixed(2)}%`, color: p.textSecondary },
                },
                {
                  title: { text: '成交 ', color: p.textMuted },
                  value: {
                    text: current.volume ? fmtCompactNumber(current.volume) : '—',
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
          { style: 'solid', smooth: false, size: 1.3, dashedValue: [2, 2], color: p.ema12Color },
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

  // Helper: persist all completed user drawings for the active symbol
  const persistCurrentDrawings = useCallback(
    (chart: Chart | null, sym: string) => {
      if (!chart || !sym) return;
      const list = chart.getOverlays({ groupId: USER_DRAW_GROUP });
      const serializable: PersistedDrawing[] = [];
      for (const ov of list) {
        if (!ov.points || ov.points.length === 0) continue;
        // Skip unfinished drawing in progress
        if (ov.id === pendingDrawIdRef.current) continue;
        const pts = ov.points
          .filter((pt) => pt.timestamp !== undefined || pt.value !== undefined)
          .map((pt) => ({ timestamp: pt.timestamp, value: pt.value }));
        if (pts.length > 0) {
          serializable.push({ name: ov.name, points: pts });
        }
      }
      setDrawingCount(serializable.length);
      savePersistedDrawings(sym, serializable);
    },
    []
  );

  // 1. Initialize KLineChart v10 instance ONCE on mount (never dispose/re-init across symbol or timeframe switches!)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    ensureKLineExtensionsRegistered();

    let chart: Chart | null = null;
    try {
      chart = init(el, {
        locale: 'zh-CN',
        timezone: resolvedTimezone,
        styles: buildStyles(),
        layout: {
          barSpaceLimit: { min: KLINE_BAR_SPACE_MIN, max: KLINE_BAR_SPACE_MAX },
        },
      });
    } catch {
      return;
    }
    if (!chart) return;
    chartRef.current = chart;
    styleEffectInitializedRef.current = false;

    chart.setDataLoader({
      getBars: ({ type, callback }) => {
        if (suppressDataLoadRef.current) {
          return;
        }
        if (type === 'init') {
          callback(barsRef.current, false);
        } else {
          callback([], false);
        }
      },
      subscribeBar: ({ callback }) => {
        liveUpdateCbRef.current = callback;
      },
      unsubscribeBar: () => {
        liveUpdateCbRef.current = null;
      },
    });

    // Track crosshair for desktop top OHLC strip + right-side % vs latest price badge (zero main-component re-renders)
    const onCrosshair = (raw: unknown) => {
      const ch = raw as Crosshair | undefined;
      if (ch && ch.paneId === CANDLE_PANE_ID && typeof ch.y === 'number' && Number.isFinite(ch.y)) {
        syncCrosshairPctBadge(ch.y);
      } else {
        syncCrosshairPctBadge(null);
      }
      if (!ch || !ch.kLineData) {
        ohlcStripRef.current?.update(null);
        return;
      }
      const d = ch.kLineData;
      const idx = ch.dataIndex ?? -1;
      const prevBar = idx > 0 ? barsRef.current[idx - 1] : undefined;
      ohlcStripRef.current?.update({
        ts: d.timestamp,
        open: d.open,
        high: d.high,
        low: d.low,
        close: d.close,
        prevClose: prevBar?.close ?? d.open,
        volume: d.volume ?? 0,
      });
    };

    // Hide right-side crosshair % badge immediately when cursor leaves candle plot area (e.g. moves to Y-axis or outside chart)
    const onContainerMouseLeave = () => {
      syncCrosshairPctBadge(null);
    };

    const onContainerMouseMove = (e: MouseEvent) => {
      if (activeCrosshairYRef.current === null) return;
      try {
        const mainSize = chart.getSize(CANDLE_PANE_ID, 'main');
        if (!mainSize || mainSize.width <= 0 || mainSize.height <= 0) {
          syncCrosshairPctBadge(null);
          return;
        }
        const rect = el.getBoundingClientRect();
        const rootTop = chart.getSize(CANDLE_PANE_ID, 'root')?.top ?? 0;
        const relX = e.clientX - rect.left;
        const relY = e.clientY - rect.top - rootTop;
        if (relX < 0 || relX >= mainSize.width || relY < 0 || relY >= mainSize.height) {
          syncCrosshairPctBadge(null);
        }
      } catch {
        syncCrosshairPctBadge(null);
      }
    };

    // Track visible range to show/hide "回到最新" jump-to-realtime pill and trigger Stage-2 history backfill on left pan
    const onRangeChange = () => {
      try {
        const vr = chart.getVisibleRange();
        const total = barsRef.current.length;
        setScrolledAway(total > 12 && vr.to < total - 3);
        if (hasMoreHistoryRef.current && total > 0 && vr.from <= 24) {
          onRequestFullHistoryRef.current?.();
        }
        scheduleCrosshairPctRefresh();
      } catch {
        // ignore if chart disposing
      }
    };

    // Persist user zoom scale per timeframe (wheel / trackpad / pinch / x-axis drag / hotkey)
    const onZoom = () => {
      scheduleCrosshairPctRefresh();
      if (!klineRememberZoomRef.current) return;
      try {
        const barSpace = chart.getBarSpace().bar;
        if (!Number.isFinite(barSpace) || barSpace <= 0) return;
        scheduleZoomPersist(klineRangeRef.current, barSpace);
      } catch {
        // ignore if chart disposing
      }
    };

    chart.subscribeAction('onCrosshairChange', onCrosshair);
    chart.subscribeAction('onVisibleRangeChange', onRangeChange);
    chart.subscribeAction('onZoom', onZoom);
    el.addEventListener('mouseleave', onContainerMouseLeave, { passive: true });
    el.addEventListener('mousemove', onContainerMouseMove, { passive: true });
    window.addEventListener('pagehide', flushPendingZoomSave);

    // ResizeObserver for sidebar collapse, window resize, workspace card span change, orientation change
    let roRaf: number | null = null;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (roRaf !== null) return;
        roRaf = window.requestAnimationFrame(() => {
          roRaf = null;
          if (chartRef.current === chart) {
            chart.resize();
            scheduleCrosshairPctRefresh();
          }
        });
      });
      ro.observe(el);
    }

    // Smooth, jitter-free mobile pinch-zoom interception (capture phase on container)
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
        syncCrosshairPctBadge(null);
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
      flushPendingZoomSave();
      window.removeEventListener('pagehide', flushPendingZoomSave);
      chart.unsubscribeAction('onCrosshairChange', onCrosshair);
      chart.unsubscribeAction('onVisibleRangeChange', onRangeChange);
      chart.unsubscribeAction('onZoom', onZoom);
      if (ro) ro.disconnect();
      if (roRaf !== null) window.cancelAnimationFrame(roRaf);
      el.removeEventListener('mouseleave', onContainerMouseLeave);
      el.removeEventListener('mousemove', onContainerMouseMove);
      el.removeEventListener('touchstart', onTouchStartCapture, { capture: true });
      el.removeEventListener('touchmove', onTouchMoveCapture, { capture: true });
      el.removeEventListener('touchend', onTouchEndOrCancelCapture, { capture: true });
      el.removeEventListener('touchcancel', onTouchEndOrCancelCapture, { capture: true });
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (crosshairPctRafRef.current !== null) {
        window.cancelAnimationFrame(crosshairPctRafRef.current);
        crosshairPctRafRef.current = null;
      }
      syncCrosshairPctBadge(null);
      if (cooldownTimer !== null) window.clearTimeout(cooldownTimer);
      chart.setScrollEnabled(true);
      liveUpdateCbRef.current = null;
      lastViewportKeyRef.current = '';
      lastDataSigRef.current = '';
      lastFirstTsRef.current = 0;
      lastBarLenRef.current = 0;
      suppressDataLoadRef.current = false;
      appliedSymbolKeyRef.current = '';
      appliedPeriodKeyRef.current = '';
      styleEffectInitializedRef.current = false;
      ohlcStripRef.current?.update(null);
      chartRef.current = null;
      dispose(el);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 1b. Cancel pending zoom save if user disables remember-zoom, and snap back to default on explicit reset
  useEffect(() => {
    if (!klineRememberZoom) {
      if (zoomSaveTimerRef.current !== null) {
        window.clearTimeout(zoomSaveTimerRef.current);
        zoomSaveTimerRef.current = null;
      }
      pendingZoomSaveRef.current = null;
    }
  }, [klineRememberZoom]);

  useEffect(() => {
    if (klineZoomResetSeq === lastZoomResetSeqRef.current) return;
    lastZoomResetSeqRef.current = klineZoomResetSeq;
    if (zoomSaveTimerRef.current !== null) {
      window.clearTimeout(zoomSaveTimerRef.current);
      zoomSaveTimerRef.current = null;
    }
    pendingZoomSaveRef.current = null;
    liveZoomByRangeRef.current = { ...klineZoomScales };
    const chart = chartRef.current;
    if (chart && barsRef.current.length > 0 && klineZoomScales[klineRange] === undefined) {
      applyViewport(chart, bars, klineRange, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [klineZoomResetSeq]);

  // 2. Sync symbol, period, and bars into live KLineChart:
  //    - Incremental update via subscribeBar callback when only the tail bar(s) changed (zero flicker / zero resetData!)
  //    - Full resetData + saved/default viewport on symbol/period switch or history backfill.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) {
      syncCrosshairPctBadge(null);
      return;
    }
    const viewportKey = `${symbol}:${klineRange}:${extendedHours ? 'ext' : 'reg'}`;
    const lastBar = bars[bars.length - 1];
    const dataSig = `${bars.length}:${bars[0].t}:${lastBar.t}:${lastBar.c}:${lastBar.v ?? 0}`;
    if (viewportKey === lastViewportKeyRef.current && dataSig === lastDataSigRef.current) {
      if (pendingZoomRef.current !== null && !hasMoreHistory) {
        const pz = pendingZoomRef.current;
        pendingZoomRef.current = null;
        const targetBarSpace = applyQuickZoom(chart, bars, pz, 0);
        if (targetBarSpace !== null && klineRememberZoomRef.current) {
          commitZoomScale(klineRange, targetBarSpace);
        }
      }
      return;
    }

    const viewportChanged = viewportKey !== lastViewportKeyRef.current;
    if (viewportChanged) {
      flushPendingZoomSave();
      syncCrosshairPctBadge(null);
    }
    const prevFirstT = lastFirstTsRef.current;
    const prevLen = lastBarLenRef.current;
    const canIncrementalUpdate =
      !viewportChanged &&
      liveUpdateCbRef.current !== null &&
      prevFirstT === bars[0].t &&
      bars.length >= prevLen &&
      bars.length - prevLen <= 3;
    const isHistoryBackfill =
      !viewportChanged &&
      prevLen > 0 &&
      bars.length > prevLen &&
      prevFirstT > bars[0].t;

    let preservedBarSpace = 0;
    let preservedRightOffset = 0;
    let wasAtLatest = true;
    if (isHistoryBackfill) {
      try {
        preservedBarSpace = chart.getBarSpace().bar;
        const vr = chart.getVisibleRange();
        wasAtLatest = vr.to >= prevLen - 2;
        preservedRightOffset = Math.max(0, prevLen - 1 - vr.to);
      } catch {
        // ignore
      }
    }

    lastViewportKeyRef.current = viewportKey;
    lastDataSigRef.current = dataSig;
    lastFirstTsRef.current = bars[0].t;
    lastBarLenRef.current = bars.length;

    if (canIncrementalUpdate && liveUpdateCbRef.current) {
      const startIdx = Math.max(0, prevLen - 1);
      for (let i = startIdx; i < klineData.length; i++) {
        liveUpdateCbRef.current(klineData[i]);
      }
      scheduleCrosshairPctRefresh();
      return;
    }

    const latestPrice = lastBar?.c ?? 100;
    const pricePrecision = latestPrice < 2 ? 4 : 2;
    const nextTicker = symbol || 'US';
    const nextSymbolKey = `${nextTicker}:${pricePrecision}`;
    const nextPeriod = toKLinePeriod(klineRange);
    const nextPeriodKey = `${nextPeriod.type}:${nextPeriod.span}`;
    const symbolChanged = appliedSymbolKeyRef.current !== nextSymbolKey;
    const periodChanged = appliedPeriodKeyRef.current !== nextPeriodKey;

    // Suppress intermediate getBars('init') triggers inside setSymbol / setPeriod so KLineChart
    // performs exactly ONE data ingestion, indicator calculation, and canvas repaint (3x faster!).
    if (symbolChanged || periodChanged) {
      suppressDataLoadRef.current = true;
      try {
        if (symbolChanged) {
          chart.setSymbol({
            ticker: nextTicker,
            pricePrecision,
            volumePrecision: 0,
          });
          appliedSymbolKeyRef.current = nextSymbolKey;
        }
        if (periodChanged) {
          chart.setPeriod(nextPeriod);
          appliedPeriodKeyRef.current = nextPeriodKey;
        }
      } finally {
        suppressDataLoadRef.current = false;
      }
    }
    chart.resetData();
    if (viewportChanged) {
      ohlcStripRef.current?.update(null);
      pendingZoomRef.current = null;
      applyViewport(chart, bars, klineRange);
    } else if (isHistoryBackfill) {
      const pendingZoom = pendingZoomRef.current;
      if (pendingZoom !== null) {
        pendingZoomRef.current = null;
        const targetBarSpace = applyQuickZoom(chart, bars, pendingZoom, 0);
        if (targetBarSpace !== null && klineRememberZoomRef.current) {
          commitZoomScale(klineRange, targetBarSpace);
        }
      } else {
        if (preservedBarSpace > 0) {
          chart.setBarSpace(preservedBarSpace);
        }
        if (wasAtLatest) {
          chart.scrollToRealTime(0);
        } else {
          const targetIdx = Math.max(0, bars.length - 1 - preservedRightOffset);
          chart.scrollToDataIndex(targetIdx, 0);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, klineRange, extendedHours, klineData, hasMoreHistory]);

  // 2b. Direct SSE real-time tick streaming into the forming last candle (zero React re-renders)
  useEffect(() => {
    if (!symbol) return;
    return subscribeLiveQuote(symbol, (tick) => {
      const cb = liveUpdateCbRef.current;
      const list = barsRef.current;
      if (!cb || list.length === 0) return;
      const px = tick.last_price;
      if (!Number.isFinite(px) || px <= 0) return;
      const src = tick.source ?? '';
      const isExtendedTick =
        src.includes('夜盘') || src.includes('盘前') || src.includes('盘后');
      if (isIntradayRef.current && !extendedHoursRef.current && isExtendedTick) {
        return;
      }
      const last = list[list.length - 1];
      const updated: KLineData = {
        ...last,
        close: px,
        high: Math.max(last.high, px),
        low: last.low > 0 ? Math.min(last.low, px) : px,
      };
      list[list.length - 1] = updated;
      cb(updated);
      if (activeCrosshairYRef.current !== null) {
        syncCrosshairPctBadge(activeCrosshairYRef.current);
      }
    });
  }, [symbol, syncCrosshairPctBadge]);

  // 2c. Restore persisted user drawings when switching symbol or mounting canvas
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;
    chart.removeOverlay({ groupId: USER_DRAW_GROUP });
    selectedDrawingIdRef.current = null;
    pendingDrawIdRef.current = null;
    setActiveDrawTool(null);

    const saved = loadPersistedDrawings(symbol);
    if (saved.length === 0) {
      setDrawingCount(0);
      return;
    }
    const p = readPalette();
    for (const item of saved) {
      const isMeasure = item.name === 'folioMeasure';
      chart.createOverlay({
        name: item.name,
        paneId: CANDLE_PANE_ID,
        groupId: USER_DRAW_GROUP,
        visible: !drawingsHidden,
        points: item.points,
        extendData: isMeasure
          ? ({
              upColor: p.upColor,
              downColor: p.downColor,
              textColor: p.textColor,
              bgColor: colorWithAlpha(p.surfaceRaised, 0.95),
              borderColor: p.borderStrong,
              fontFamily: p.fontFamily,
            } satisfies MeasureExtendData)
          : undefined,
        onSelected: ({ overlay }) => {
          selectedDrawingIdRef.current = overlay.id;
        },
        onDeselected: () => {
          selectedDrawingIdRef.current = null;
        },
        onPressedMoveEnd: () => {
          persistCurrentDrawings(chart, symbol);
        },
        onRemoved: () => {
          persistCurrentDrawings(chart, symbol);
        },
      });
    }
    setDrawingCount(saved.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, bars.length > 0]);

  // 2d. Toggle visibility of user drawings cleanly
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.overrideOverlay({ groupId: USER_DRAW_GROUP, visible: !drawingsHidden });
  }, [drawingsHidden]);

  // 2e. Keyboard shortcuts: Esc cancels active drawing or exits fullscreen; Delete/Backspace removes selected drawing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (e.key === 'Escape') {
        if (indicatorModalOpen || hasOpenOverlay()) return;
        if (pendingDrawIdRef.current && chartRef.current) {
          chartRef.current.removeOverlay({ id: pendingDrawIdRef.current });
          pendingDrawIdRef.current = null;
          setActiveDrawTool(null);
          return;
        }
        if (minuteMenuOpen) {
          setMinuteMenuOpen(false);
          return;
        }
        if (isFullscreen) {
          setIsFullscreen(false);
        }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedDrawingIdRef.current && chartRef.current) {
        const id = selectedDrawingIdRef.current;
        selectedDrawingIdRef.current = null;
        chartRef.current.removeOverlay({ id });
        persistCurrentDrawings(chartRef.current, symbol);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [indicatorModalOpen, isFullscreen, minuteMenuOpen, persistCurrentDrawings, symbol]);

  // Trigger lightweight pane height update & resize when toggling fullscreen or viewport height changes
  // (avoids tearing down and recalculating MA/EMA/BOLL/VOL/MACD indicators on resize)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || barsRef.current.length === 0) return;
    if (klineSettings.volume) {
      chart.setPaneOptions({ id: VOL_PANE_ID, height: volPaneH, minHeight: 54, dragEnabled: true });
    }
    if (subInd !== 'none') {
      chart.setPaneOptions({ id: SUB_PANE_ID, height: subPaneH, minHeight: 70, dragEnabled: true });
    }
    if (effectiveSubInd2 !== 'none') {
      chart.setPaneOptions({ id: SUB_PANE_2_ID, height: subPane2H, minHeight: 68, dragEnabled: true });
    }
    const raf = window.requestAnimationFrame(() => chart.resize());
    return () => window.cancelAnimationFrame(raf);
  }, [isFullscreen, totalChartHeight, volPaneH, subPaneH, subPane2H, klineSettings.volume, subInd, effectiveSubInd2]);

  // 3. Sync theme, updown semantic colors, timezone, candle style, static Y-axis width, and Y-axis scale (linear/log/%)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const isInitialPass = !styleEffectInitializedRef.current;
    styleEffectInitializedRef.current = true;
    if (!isInitialPass) {
      chart.setTimezone(resolvedTimezone);
      chart.setStyles(buildStyles());
      const p = readPalette();
      const userOverlays = chart.getOverlays({ groupId: USER_DRAW_GROUP });
      for (const ov of userOverlays) {
        if (ov.name === 'folioMeasure') {
          chart.overrideOverlay({
            id: ov.id,
            extendData: {
              upColor: p.upColor,
              downColor: p.downColor,
              textColor: p.textColor,
              bgColor: colorWithAlpha(p.surfaceRaised, 0.95),
              borderColor: p.borderStrong,
              fontFamily: p.fontFamily,
            } satisfies MeasureExtendData,
          });
        }
      }
    }
    // Apply Y-axis scale type on candle pane (normal | logarithm | percentage)
    if (!isInitialPass || effectiveScale !== 'normal') {
      const chartWithAxis = chart as Chart & {
        overrideYAxis?: (yAxis: { paneId?: string; name?: string }) => void;
      };
      if (typeof chartWithAxis.overrideYAxis === 'function') {
        try {
          chartWithAxis.overrideYAxis({ paneId: CANDLE_PANE_ID, name: effectiveScale });
        } catch {
          // ignore if unsupported in mocked test environment
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedTheme, updown, fixedYAxisWidth, resolvedTimezone, klineStyle, isTimeShare, effectiveScale, prevClose]);

  // 4. Sync main-pane indicators (MA/EMA/BOLL/VWAP/COMPARE), Volume pane, Sub-pane 1, and optional Sub-pane 2
  const applySubIndicator = (chart: Chart, paneId: string, ind: SubIndicator, height: number, minHeight: number) => {
    const p = readPalette();
    const guideColor = p.isDark ? 'rgba(163, 169, 182, 0.36)' : 'rgba(74, 81, 98, 0.34)';
    const bandFill = p.isDark ? 'rgba(139, 125, 255, 0.055)' : 'rgba(91, 77, 255, 0.045)';

    if (ind === 'macd') {
      chart.createIndicator(
        {
          name: 'MACD',
          paneId,
          calcParams: [...klineParams.macd],
          styles: {
            lines: [
              { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.warningColor },
              { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.accentColor },
            ],
          },
        },
        false
      );
    } else if (ind === 'rsi') {
      chart.createIndicator(
        {
          name: 'FOLIO_RSI',
          paneId,
          calcParams: [klineParams.rsi],
          extendData: { guideColor, bandFill },
          styles: {
            lines: [{ style: 'solid', smooth: false, size: 1.5, dashedValue: [2, 2], color: p.accentColor }],
          },
        },
        false
      );
    } else if (ind === 'kdj') {
      chart.createIndicator(
        {
          name: 'FOLIO_KDJ',
          paneId,
          calcParams: [...klineParams.kdj],
          extendData: { guideColor, bandFill },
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
    } else if (ind === 'atr') {
      chart.createIndicator(
        {
          name: 'ATR',
          paneId,
          calcParams: [klineParams.atr],
          styles: {
            lines: [{ style: 'solid', smooth: false, size: 1.5, dashedValue: [2, 2], color: p.atrColor }],
          },
        },
        false
      );
    }
    chart.setPaneOptions({ id: paneId, height, minHeight, dragEnabled: true });
  };

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;

    const p = readPalette();

    chart.removeIndicator({ paneId: CANDLE_PANE_ID });
    chart.removeIndicator({ paneId: VOL_PANE_ID });
    chart.removeIndicator({ paneId: SUB_PANE_ID });
    chart.removeIndicator({ paneId: SUB_PANE_2_ID });

    // Main pane: Moving Averages (hidden on Time-sharing to keep intraday curve clean)
    if (!isTimeShare) {
      const maSpecs: Array<{ on: boolean; period: number; color: string }> = [
        { on: klineSettings.ma5, period: klineParams.ma[0], color: p.ma5Color },
        { on: klineSettings.ma10, period: klineParams.ma[1], color: p.ma10Color },
        { on: klineSettings.ma20, period: klineParams.ma[2], color: p.ma20Color },
        { on: klineSettings.ma50, period: klineParams.ma[3], color: p.ma50Color },
        { on: klineSettings.ma120, period: klineParams.ma[4], color: p.ma120Color },
        { on: klineSettings.ma200, period: klineParams.ma[5], color: p.ma200Color },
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
                size: m.period >= 200 ? 1.8 : 1.35,
                dashedValue: [2, 2],
                color: m.color,
              })),
            },
          },
          true
        );
      }

      const emaSpecs: Array<{ on: boolean; period: number; color: string }> = [
        { on: klineSettings.ema12, period: klineParams.ema[0], color: p.ema12Color },
        { on: klineSettings.ema26, period: klineParams.ema[1], color: p.ema26Color },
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

      if (klineSettings.boll) {
        chart.createIndicator(
          {
            name: 'BOLL',
            paneId: CANDLE_PANE_ID,
            calcParams: [...klineParams.boll],
            styles: {
              lines: [
                { style: 'dashed', smooth: false, size: 1.1, dashedValue: [4, 3], color: colorWithAlpha(p.bollColor, 0.8) },
                { style: 'dashed', smooth: false, size: 1, dashedValue: [2, 3], color: colorWithAlpha(p.bollColor, 0.45) },
                { style: 'dashed', smooth: false, size: 1.1, dashedValue: [4, 3], color: colorWithAlpha(p.bollColor, 0.8) },
              ],
            },
          },
          true
        );
      }
    }

    // VWAP: strictly follows user's indicator toggle (keeps 分时 Y-axis uncluttered unless explicitly enabled)
    if (klineSettings.vwap) {
      chart.createIndicator(
        {
          name: 'VWAP',
          paneId: CANDLE_PANE_ID,
          extendData: isIntraday,
          styles: {
            lines: [
              {
                style: isTimeShare ? 'solid' : 'dashed',
                smooth: false,
                size: isTimeShare ? 1.3 : 1.2,
                dashedValue: [2, 3],
                color: p.vwapColor,
              },
            ],
          },
        },
        true
      );
    }

    // Main pane: Optional Benchmark Overlay Comparison (SPY / QQQ)
    if (activeCompareSymbol && compareBars && compareBars.length > 1) {
      const cmpExt: CompareExtendData = {
        symbol: activeCompareSymbol,
        bars: compareBars,
        color: p.compareColor,
      };
      chart.createIndicator(
        {
          name: 'FOLIO_COMPARE',
          paneId: CANDLE_PANE_ID,
          extendData: cmpExt,
          styles: {
            lines: [{ style: 'solid', smooth: false, size: 1.5, dashedValue: [2, 2], color: p.compareColor }],
          },
        },
        true
      );
    }

    // Dedicated Volume Pane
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
      chart.setPaneOptions({ id: VOL_PANE_ID, height: volPaneH, minHeight: 54, dragEnabled: true });
    }

    // Sub-Pane 1
    if (subInd !== 'none') {
      applySubIndicator(chart, SUB_PANE_ID, subInd, subPaneH, 70);
    }

    // Sub-Pane 2 (optional dual sub-pane)
    if (effectiveSubInd2 !== 'none') {
      applySubIndicator(chart, SUB_PANE_2_ID, effectiveSubInd2, subPane2H, 68);
    }

    chart.resize();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    klineSettings,
    klineParams,
    subInd,
    effectiveSubInd2,
    isIntraday,
    isTimeShare,
    activeCompareSymbol,
    compareBars,
    resolvedTheme,
    updown,
    bars.length > 0,
  ]);

  // Stable bar structural signature so reference overlays & execution markers don't thrash on every quote tick
  const barStructureSig =
    bars.length > 0 ? `${bars.length}:${bars[0].t}:${bars[bars.length - 1].t}` : 'empty';

  // 5. Sync Cost Lines (with % delta), Active Orders, Price Alerts, Prev-Close, Aggregated Execution Markers,
  //    Corporate Events (E/D/S), and Extended-Hours Session Bands
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;

    const p = readPalette();
    chart.removeOverlay({ groupId: REF_OVERLAY_GROUP });
    chart.removeOverlay({ groupId: EXEC_OVERLAY_GROUP });
    chart.removeOverlay({ groupId: EVENT_OVERLAY_GROUP });
    chart.removeOverlay({ groupId: SESSION_OVERLAY_GROUP });

    const refPrice = bars[bars.length - 1]?.c ?? 0;
    const refOverlays: Array<{
      name: string;
      paneId: string;
      groupId: string;
      lock: boolean;
      points: Array<{ value: number }>;
      extendData: CostLineExtendData;
    }> = [];

    // Time-sharing: optional yesterday's close reference line (controlled via indicator modal)
    if (isTimeShare && klineSettings.prevCloseLine && prevClose && prevClose > 0) {
      refOverlays.push({
        name: 'folioCostLine',
        paneId: CANDLE_PANE_ID,
        groupId: REF_OVERLAY_GROUP,
        lock: true,
        points: [{ value: prevClose }],
        extendData: {
          label: '昨收',
          priceText: fmtPrice(prevClose),
          color: p.textMuted,
          textColor: p.lastBadgeText,
          labelBg: colorWithAlpha(p.surfaceRaised, 0.9),
          labelBorder: p.borderStrong,
          dashedValue: [3, 3],
          kind: 'prev_close',
        },
      });
    }

    // Avg Cost line with relative % distance
    if (klineSettings.avgCost && !privacy && avgCost && avgCost > 0) {
      const deltaText = refPrice > 0 ? fmtSignedPct(((refPrice - avgCost) / avgCost) * 100) : undefined;
      refOverlays.push({
        name: 'folioCostLine',
        paneId: CANDLE_PANE_ID,
        groupId: REF_OVERLAY_GROUP,
        lock: true,
        points: [{ value: avgCost }],
        extendData: {
          label: '均价成本',
          priceText: fmtPrice(avgCost),
          deltaText,
          color: p.avgCostColor,
          textColor: p.avgCostText,
          labelBg: p.avgCostLabelBg,
          labelBorder: p.avgCostLabelBorder,
          dashedValue: [5, 4],
          kind: 'cost',
        },
      });
    }

    // HIFO Next Lot Cost line
    if (
      klineSettings.hifoCost &&
      !privacy &&
      hifoNextCost &&
      hifoNextCost > 0 &&
      (!klineSettings.avgCost || !avgCost || Math.abs(hifoNextCost - avgCost) > 0.05)
    ) {
      const deltaText = refPrice > 0 ? fmtSignedPct(((refPrice - hifoNextCost) / hifoNextCost) * 100) : undefined;
      refOverlays.push({
        name: 'folioCostLine',
        paneId: CANDLE_PANE_ID,
        groupId: REF_OVERLAY_GROUP,
        lock: true,
        points: [{ value: hifoNextCost }],
        extendData: {
          label: 'HIFO首抵',
          priceText: fmtPrice(hifoNextCost),
          deltaText,
          color: p.hifoCostColor,
          textColor: p.hifoCostText,
          labelBg: p.hifoCostLabelBg,
          labelBorder: p.hifoCostLabelBorder,
          dashedValue: [2, 3],
          kind: 'cost',
        },
      });
    }

    // Analyst Consensus Target line with upside/downside %
    if (klineSettings.targetLine && analystTargetAvg && analystTargetAvg > 0) {
      const deltaText = refPrice > 0 ? fmtSignedPct(((analystTargetAvg - refPrice) / refPrice) * 100) : undefined;
      refOverlays.push({
        name: 'folioCostLine',
        paneId: CANDLE_PANE_ID,
        groupId: REF_OVERLAY_GROUP,
        lock: true,
        points: [{ value: analystTargetAvg }],
        extendData: {
          label: '一致目标',
          priceText: fmtPrice(analystTargetAvg),
          deltaText,
          color: p.targetColor,
          textColor: p.targetText,
          labelBg: p.targetLabelBg,
          labelBorder: p.targetLabelBorder,
          dashedValue: [5, 4],
          kind: 'target',
        },
      });
    }

    // Active Limit / Stop Orders on this symbol
    if (klineSettings.orders && !privacy && activeOrders && activeOrders.length > 0) {
      for (const ord of activeOrders.slice(0, 6)) {
        const ordPx = ord.price && ord.price > 0 ? ord.price : ord.stop_price && ord.stop_price > 0 ? ord.stop_price : 0;
        if (ordPx <= 0) continue;
        const isBuy = ord.side === 'BUY';
        const clr = isBuy ? p.upColor : p.downColor;
        const kindLabel = ord.order_type === 'STOP' || ord.order_type === 'STOP_LIMIT' ? '止损' : '限价';
        const qtyTag = ord.quantity > 0 ? ` · ${ord.quantity}股` : '';
        refOverlays.push({
          name: 'folioCostLine',
          paneId: CANDLE_PANE_ID,
          groupId: REF_OVERLAY_GROUP,
          lock: true,
          points: [{ value: ordPx }],
          extendData: {
            label: `${isBuy ? '买' : '卖'}${kindLabel}${qtyTag}`,
            priceText: fmtPrice(ordPx),
            color: clr,
            textColor: p.lastBadgeText,
            labelBg: colorWithAlpha(clr, p.isDark ? 0.16 : 0.1),
            labelBorder: colorWithAlpha(clr, 0.45),
            dashedValue: [6, 3],
            kind: 'order',
          },
        });
      }
    }

    // Enabled Price Alerts on this symbol
    if (klineSettings.alerts && priceAlerts && priceAlerts.length > 0) {
      for (const al of priceAlerts.slice(0, 6)) {
        if (!al.enabled || al.threshold <= 0) continue;
        const arrow = al.kind === 'PRICE_BELOW' ? '≤' : '≥';
        refOverlays.push({
          name: 'folioCostLine',
          paneId: CANDLE_PANE_ID,
          groupId: REF_OVERLAY_GROUP,
          lock: true,
          points: [{ value: al.threshold }],
          extendData: {
            label: `预警 ${arrow}`,
            priceText: fmtPrice(al.threshold),
            color: p.warningColor,
            textColor: p.hifoCostText,
            labelBg: p.hifoCostLabelBg,
            labelBorder: p.hifoCostLabelBorder,
            dashedValue: [3, 3],
            kind: 'alert',
          },
        });
      }
    }

    if (refOverlays.length > 0) {
      chart.createOverlay(refOverlays);
    }

    // Aggregated Execution BUY / SELL markers (O(M log N) + deduplicated per candlestick)
    if (klineSettings.executions && !privacy && executions && executions.length > 0) {
      const grouped = aggregateExecutionsByBar(bars, executions);
      if (grouped.length > 0) {
        const execOverlays = grouped.map((g) => ({
          name: 'folioExecMarker',
          paneId: CANDLE_PANE_ID,
          groupId: EXEC_OVERLAY_GROUP,
          lock: true,
          points: [{ timestamp: g.barTime * 1000, value: g.anchorPrice }],
          extendData: {
            side: g.side,
            text: g.text,
            color: g.side === 'BUY' ? p.upColor : p.downColor,
            textColor: p.lastBadgeText,
            count: g.count,
            avgPrice: g.avgPrice,
            totalQty: g.totalQty,
          } satisfies ExecMarkerExtendData,
        }));
        chart.createOverlay(execOverlays);
      }
    }

    // Corporate Action Event Markers (Earnings / Ex-Dividend / Split) on daily/weekly/monthly charts
    if (
      klineSettings.events &&
      !isIntraday &&
      corporateEvents &&
      corporateEvents.length > 0
    ) {
      const firstT = bars[0].t - 7 * 86400;
      const lastT = bars[bars.length - 1].t + 7 * 86400;
      const seenEventKeys = new Set<string>();
      const eventOverlays: Array<{
        name: string;
        paneId: string;
        groupId: string;
        lock: boolean;
        points: Array<{ timestamp: number; value: number }>;
        extendData: EventMarkerExtendData;
      }> = [];

      for (const ev of corporateEvents) {
        const parsedMs = Date.parse(`${ev.date}T16:00:00Z`);
        if (!Number.isFinite(parsedMs)) continue;
        const sec = Math.floor(parsedMs / 1000);
        if (sec < firstT || sec > lastT) continue;
        const idx = findNearestBarIndex(bars, sec);
        if (idx < 0) continue;
        const dedupeKey = `${idx}:${ev.kind}`;
        if (seenEventKeys.has(dedupeKey)) continue;
        seenEventKeys.add(dedupeKey);

        const bar = bars[idx];
        const badge = ev.kind === 'earnings' ? 'E' : ev.kind === 'dividend' ? 'D' : 'S';
        const color =
          ev.kind === 'earnings'
            ? p.accentColor
            : ev.kind === 'dividend'
            ? p.infoColor
            : p.warningColor;
        eventOverlays.push({
          name: 'folioEventMarker',
          paneId: CANDLE_PANE_ID,
          groupId: EVENT_OVERLAY_GROUP,
          lock: true,
          points: [{ timestamp: bar.t * 1000, value: bar.l }],
          extendData: {
            kind: ev.kind,
            badge,
            label: ev.label,
            color,
            textColor: '#ffffff',
          },
        });
      }
      if (eventOverlays.length > 0) {
        chart.createOverlay(eventOverlays);
      }
    }

    // Extended-Hours Background Session Bands (Pre-market / After-hours / Overnight visual shading)
    if (isIntraday && extendedHours && klineSettings.sessionBands) {
      const bands = computeSessionBands(bars);
      if (bands.length > 0) {
        const bandOverlays = bands.map((b) => ({
          name: 'folioSessionBand',
          paneId: CANDLE_PANE_ID,
          groupId: SESSION_OVERLAY_GROUP,
          lock: true,
          points: [{ timestamp: b.startMs }, { timestamp: b.endMs }],
          extendData: {
            session: b.session,
            fillColor:
              b.session === 'pre'
                ? p.sessionPreBg
                : b.session === 'overnight'
                ? p.sessionNightBg
                : p.sessionPostBg,
            label: b.session === 'pre' ? '盘前' : b.session === 'overnight' ? '夜盘' : '盘后',
            labelColor: p.textMuted,
          } satisfies SessionBandExtendData,
        }));
        chart.createOverlay(bandOverlays);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    barStructureSig,
    isIntraday,
    isTimeShare,
    extendedHours,
    prevClose,
    avgCost,
    hifoNextCost,
    analystTargetAvg,
    executions,
    activeOrders,
    priceAlerts,
    corporateEvents,
    privacy,
    klineSettings.avgCost,
    klineSettings.hifoCost,
    klineSettings.targetLine,
    klineSettings.executions,
    klineSettings.orders,
    klineSettings.alerts,
    klineSettings.events,
    klineSettings.sessionBands,
    klineSettings.prevCloseLine,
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
    // If clicking same active tool again, cancel it
    if (activeDrawTool === toolId && pendingDrawIdRef.current) {
      chart.removeOverlay({ id: pendingDrawIdRef.current });
      pendingDrawIdRef.current = null;
      setActiveDrawTool(null);
      return;
    }
    setDrawingsHidden(false);
    setActiveDrawTool(toolId);
    const p = readPalette();
    const isMeasure = toolId === 'folioMeasure';
    const createdId = chart.createOverlay({
      name: toolId,
      paneId: CANDLE_PANE_ID,
      groupId: USER_DRAW_GROUP,
      mode: 'weak_magnet',
      extendData: isMeasure
        ? ({
            upColor: p.upColor,
            downColor: p.downColor,
            textColor: p.textColor,
            bgColor: colorWithAlpha(p.surfaceRaised, 0.95),
            borderColor: p.borderStrong,
            fontFamily: p.fontFamily,
          } satisfies MeasureExtendData)
        : undefined,
      onDrawEnd: () => {
        pendingDrawIdRef.current = null;
        setActiveDrawTool(null);
        persistCurrentDrawings(chart, symbol);
      },
      onSelected: ({ overlay }) => {
        selectedDrawingIdRef.current = overlay.id;
      },
      onDeselected: () => {
        selectedDrawingIdRef.current = null;
      },
      onPressedMoveEnd: () => {
        persistCurrentDrawings(chart, symbol);
      },
      onRemoved: () => {
        persistCurrentDrawings(chart, symbol);
      },
    });
    pendingDrawIdRef.current = typeof createdId === 'string' ? createdId : null;
  };

  const handleUndoDrawing = () => {
    const chart = chartRef.current;
    if (!chart) return;
    const list = chart.getOverlays({ groupId: USER_DRAW_GROUP });
    if (list.length === 0) return;
    const lastOv = list[list.length - 1];
    chart.removeOverlay({ id: lastOv.id });
    if (pendingDrawIdRef.current === lastOv.id) {
      pendingDrawIdRef.current = null;
      setActiveDrawTool(null);
    }
    persistCurrentDrawings(chart, symbol);
  };

  const handleClearDrawings = () => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.removeOverlay({ groupId: USER_DRAW_GROUP });
    pendingDrawIdRef.current = null;
    selectedDrawingIdRef.current = null;
    setDrawingCount(0);
    setActiveDrawTool(null);
    savePersistedDrawings(symbol, []);
  };

  const handleCycleScale = () => {
    const next: KlineScaleType =
      klineScale === 'normal' ? 'logarithm' : klineScale === 'logarithm' ? 'percentage' : 'normal';
    setKlineScale(next);
  };

  const scaleLabel =
    effectiveScale === 'logarithm' ? '对数' : effectiveScale === 'percentage' ? '%' : '线性';

  const latestBarSnapshot = useMemo<HoverOhlcSnapshot | null>(() => {
    if (bars.length === 0) return null;
    const cur = bars[bars.length - 1];
    const prev = bars.length > 1 ? bars[bars.length - 2] : undefined;
    return {
      ts: cur.t * 1000,
      open: cur.o,
      high: cur.h,
      low: cur.l,
      close: cur.c,
      prevClose: prev?.c ?? cur.o,
      volume: cur.v ?? 0,
    };
  }, [bars]);

  const degradedSourceHint =
    source === 'moomoo'
      ? '降级源 · 370根上限'
      : source === 'cache'
      ? '离线缓存'
      : null;

  const rootClass = isFullscreen
    ? 'fixed inset-0 z-50 flex flex-col p-3 sm:p-5 overflow-y-auto space-y-2'
    : 'space-y-2';

  return (
    <div
      className={rootClass}
      style={isFullscreen ? { backgroundColor: 'var(--surface)' } : undefined}
    >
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
              onClick={() =>
                setDrawBarOpen((v) => {
                  const next = !v;
                  if (next) setMinuteMenuOpen(false);
                  return next;
                })
              }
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

      {/* Unified Compact Top Toolbar: 分时/日/周/月/季/年/5分 + 分钟展开 + 对数/画线/指标/全屏 */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-2.5 py-1.5"
        style={{
          backgroundColor: 'var(--surface-subtle)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        }}
      >
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0">
          <span
            className="inline-flex items-center gap-1 text-[11px] font-semibold shrink-0 pr-0.5"
            style={{ color: 'var(--text-muted)' }}
          >
            <Calendar className="h-3.5 w-3.5" />
            周期
          </span>
          {KLINE_PERIOD_BUTTONS.map((p) => {
            const active = klineRange === p.value;
            return (
              <button
                key={p.value}
                type="button"
                onClick={() => {
                  setMinuteMenuOpen(false);
                  setKlineRange(p.value);
                }}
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
                className="press shrink-0 h-6 rounded-full px-2.5 text-[11px] font-semibold whitespace-nowrap cursor-pointer hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
              >
                {p.label}
              </button>
            );
          })}

          {/* Responsive Minute Panel Trigger (opens dedicated full-width bar below, never clipped on mobile) */}
          <button
            type="button"
            data-testid="kline-more-minutes-btn"
            aria-expanded={minuteMenuOpen}
            onClick={() => {
              setMinuteMenuOpen((v) => {
                const next = !v;
                if (next) setDrawBarOpen(false);
                return next;
              });
            }}
            style={
              activeExtraMinute || minuteMenuOpen
                ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                : { color: 'var(--text-secondary)' }
            }
            className="press shrink-0 inline-flex items-center gap-0.5 h-6 rounded-full px-2 text-[11px] font-semibold whitespace-nowrap cursor-pointer hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
          >
            <span>{activeExtraMinute ? activeExtraMinute.label : '分钟'}</span>
            <ChevronDown
              className={`h-3 w-3 transition-transform ${minuteMenuOpen ? 'rotate-180' : ''}`}
            />
          </button>

          {isIntraday && onToggleExtendedHours && (
            <button
              type="button"
              data-testid="kline-extended-hours-btn"
              onClick={onToggleExtendedHours}
              title="切换盘前、盘后与夜盘（24小时）分时/分钟 K 线"
              style={chipStyle(Boolean(extendedHours))}
              className="press shrink-0 inline-flex items-center h-6 rounded-full px-2.5 text-[11px] font-semibold whitespace-nowrap cursor-pointer"
            >
              {extendedHours ? '盘前/夜盘' : '仅盘中'}
            </button>
          )}
        </div>

        <div className={`${title ? 'hidden md:flex' : 'flex'} flex-wrap items-center gap-1.5 num text-xs`}>
          {/* Quick Scale Toggle (线性 / 对数 / %) */}
          <button
            type="button"
            data-testid="kline-scale-toggle-btn"
            onClick={handleCycleScale}
            title="切换 Y 轴坐标（线性 / 对数 / 百分比）"
            style={chipStyle(effectiveScale !== 'normal')}
            className="press shrink-0 inline-flex items-center h-7 rounded-full px-2.5 text-[11.5px] font-semibold whitespace-nowrap cursor-pointer"
          >
            {scaleLabel}
          </button>

          {/* Active Compare Badge (click to clear) */}
          {activeCompareSymbol && (
            <button
              type="button"
              onClick={() => setKlineCompare('')}
              title="点击取消叠加对比"
              style={chipStyle(true)}
              className="press shrink-0 inline-flex items-center gap-1 h-7 rounded-full px-2.5 text-[11px] font-semibold whitespace-nowrap cursor-pointer"
            >
              <span>对比 {activeCompareSymbol} ×</span>
            </button>
          )}

          {/* Collapsible Drawing Tool Drawer Toggle */}
          <button
            type="button"
            onClick={() =>
              setDrawBarOpen((v) => {
                const next = !v;
                if (next) setMinuteMenuOpen(false);
                return next;
              })
            }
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

          {/* Fullscreen Toggle */}
          <button
            type="button"
            data-testid="kline-fullscreen-btn"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? '退出全屏 (Esc)' : '全屏看盘'}
            aria-label={isFullscreen ? '退出全屏' : '全屏看盘'}
            style={chipStyle(isFullscreen)}
            className="press shrink-0 inline-flex items-center justify-center h-7 w-7 rounded-full cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Responsive Full-Width Minute Selector Strip (cleanly adapted for mobile touch & desktop, zero overflow clipping) */}
      {minuteMenuOpen && (
        <div
          data-testid="kline-minute-dropdown"
          className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-xl px-2.5 py-2 anim-fade"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          <div className="grid grid-cols-5 sm:flex sm:flex-wrap items-center gap-1.5">
            {ALL_MINUTE_OPTIONS.map((opt) => {
              const active = klineRange === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setKlineRange(opt.value);
                    setMinuteMenuOpen(false);
                  }}
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--accent-soft)',
                          color: 'var(--accent)',
                          boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 42%, transparent)',
                        }
                      : {
                          backgroundColor: 'var(--surface-raised)',
                          color: 'var(--text-secondary)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }
                  }
                  className="press h-8 sm:h-6 rounded-lg sm:rounded-full px-2 sm:px-3 text-xs sm:text-[11px] font-semibold whitespace-nowrap cursor-pointer text-center hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {onToggleExtendedHours && (
            <button
              type="button"
              onClick={onToggleExtendedHours}
              style={chipStyle(Boolean(extendedHours))}
              className="press self-end sm:self-auto shrink-0 inline-flex items-center h-6 rounded-full px-2.5 text-[11px] font-semibold whitespace-nowrap cursor-pointer"
            >
              盘前/盘后/夜盘：{extendedHours ? '已开启' : '关闭'}
            </button>
          )}
        </div>
      )}

      {/* Expandable Pro Drawing Tool Strip (with Measure Ruler, Undo, Hide/Show, Clear & Persistence) */}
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
                  className="press inline-flex items-center gap-1 h-6 rounded-full px-2.5 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                >
                  {tool.isMeasure && <Ruler className="h-3 w-3" />}
                  {tool.label}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {activeDrawTool && (
              <span style={{ color: 'var(--accent)' }}>点击选点绘制 (Esc 取消)</span>
            )}
            <button
              type="button"
              disabled={drawingCount === 0}
              onClick={handleUndoDrawing}
              title="撤销上一条画线"
              className="press inline-flex items-center gap-1 h-6 rounded-full px-2 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)] disabled:opacity-40 disabled:cursor-default"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Undo2 className="h-3 w-3" />
              撤销
            </button>
            <button
              type="button"
              disabled={drawingCount === 0}
              onClick={() => setDrawingsHidden((v) => !v)}
              title={drawingsHidden ? '显示全部画线' : '暂时隐藏画线'}
              className="press inline-flex items-center gap-1 h-6 rounded-full px-2 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)] disabled:opacity-40 disabled:cursor-default"
              style={{ color: drawingsHidden ? 'var(--accent)' : 'var(--text-secondary)' }}
            >
              {drawingsHidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
              {drawingsHidden ? '显示' : '隐藏'}
            </button>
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

      {/* Main Multi-Pane KLineChart Frame — canvas container stays mounted across symbol/timeframe switches */}
      <div
        className="rounded-xl overflow-hidden flex flex-col"
        style={{
          backgroundColor:
            resolvedTheme === 'dark' ? 'rgba(255, 255, 255, 0.015)' : 'rgba(15, 23, 42, 0.015)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        }}
      >
        {/* Desktop Permanent Compact OHLC / Delta / Amplitude Strip (imperative zero-re-render crosshair tracking) */}
        <HoverOhlcStrip
          ref={ohlcStripRef}
          fallback={latestBarSnapshot}
          range={klineRange}
          timezone={resolvedTimezone}
        />

        {/* Main Multi-Pane KLineChart Canvas */}
        <div className="relative w-full">
          <div
            ref={containerRef}
            className={`w-full transition-opacity duration-150 ${bars.length === 0 ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
            style={{ height: `${totalChartHeight}px` }}
          />
          {bars.length > 0 && <CrosshairPctBadge ref={crosshairPctBadgeRef} />}
          {bars.length === 0 && (
            loading ? (
              <div data-testid="kline-loading-skeleton" className="absolute inset-0">
                <Skeleton className="h-full w-full rounded-none" />
              </div>
            ) : (
              <div
                className="absolute inset-0 flex items-center justify-center"
                style={{ backgroundColor: 'var(--surface-subtle)' }}
              >
                <EmptyState
                  compact
                  title="暂无历史 K 线数据"
                  description="当前通道暂无历史 K 线数据（需启用嘉信 Schwab / moomoo 行情通道或在演示模式下查看）"
                />
              </div>
            )
          )}
          {/* Jump Back to Real-time Floating Pill (only shown when panned left into history) */}
          {scrolledAway && bars.length > 0 && (
            <button
              type="button"
              data-testid="kline-jump-latest-btn"
              onClick={() => {
                chartRef.current?.scrollToRealTime(220);
                setScrolledAway(false);
              }}
              className="press absolute bottom-8 right-16 z-20 inline-flex items-center gap-1 h-7 rounded-full px-3 text-[11px] font-semibold cursor-pointer shadow-md anim-fade"
              style={{
                backgroundColor: 'var(--surface-raised)',
                color: 'var(--accent)',
                boxShadow: '0 4px 14px rgba(0,0,0,0.22), inset 0 0 0 1px var(--border-strong)',
              }}
            >
              <span>回到最新</span>
              <ArrowRight className="h-3 w-3" />
            </button>
          )}
        </div>

        {/* Desktop-only Compact Quick Time-Horizon Zoom Bar (sub-pane & timezone live inside Indicator Manager modal) */}
        {!isIntraday && bars.length > 0 && (
          <div
            data-testid="kline-quick-zoom-strip"
            className="hidden lg:flex items-center gap-1 px-2.5 py-1 text-[11px] num"
            style={{
              backgroundColor: 'var(--surface-subtle)',
              borderTop: '1px solid var(--border)',
            }}
          >
            <span className="font-semibold pr-1 shrink-0" style={{ color: 'var(--text-muted)' }}>
              视野
            </span>
            {QUICK_ZOOM_WINDOWS.map((win) => (
              <button
                key={win.id}
                type="button"
                onClick={() => handleQuickZoom(win.days)}
                className="press h-6 rounded-full px-2 text-[11px] font-semibold whitespace-nowrap cursor-pointer hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                style={{ color: 'var(--text-muted)' }}
              >
                {win.label}
              </button>
            ))}
            {klineRememberZoom && clampKlineBarSpace(klineZoomScales[klineRange]) !== null && (
              <button
                type="button"
                data-testid="kline-reset-zoom-btn"
                onClick={() => clearKlineZoomScale(klineRange)}
                title="恢复当前周期默认缩放比例"
                className="press ml-auto h-6 rounded-full px-2.5 text-[11px] font-semibold whitespace-nowrap cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{ color: 'var(--accent)' }}
              >
                默认缩放
              </button>
            )}
          </div>
        )}
      </div>

      {/* Dedicated Chart Indicator, Scale, Compare, Sub-Pane, Timezone & Cost Line Manager Modal (lazy-loaded) */}
      {indicatorModalOpen && (
        <Suspense fallback={null}>
          <ChartIndicatorModal
            open={indicatorModalOpen}
            onClose={() => setIndicatorModalOpen(false)}
            prevClose={prevClose}
            avgCost={avgCost}
            hifoNextCost={hifoNextCost}
            analystTargetAvg={analystTargetAvg}
            executionsCount={executions?.length ?? 0}
            activeOrdersCount={activeOrders?.length ?? 0}
            priceAlertsCount={priceAlerts?.length ?? 0}
            eventsCount={corporateEvents?.length ?? 0}
            extendedHours={extendedHours}
            onToggleExtendedHours={onToggleExtendedHours}
            timezoneLabel={resolveTimezoneLabel(resolvedTimezone)}
            degradedSourceHint={degradedSourceHint}
          />
        </Suspense>
      )}
    </div>
  );
});
