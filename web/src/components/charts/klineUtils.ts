import type { Period } from 'klinecharts';
import {
  KLINE_BAR_SPACE_MIN,
  clampKlineBarSpace,
  type KlineRange,
} from '../../context/PreferencesContext';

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

export const KLINE_PERIOD_BUTTONS: Array<{ value: KlineRange; label: string }> = [
  { value: 'intraday', label: '分时' },
  { value: 'day', label: '日' },
  { value: 'week', label: '周' },
  { value: 'month', label: '月' },
  { value: 'quarter', label: '季' },
  { value: 'year', label: '年' },
];

export const ALL_MINUTE_OPTIONS: Array<{ value: KlineRange; label: string }> = [
  { value: '1m', label: '1分' },
  { value: '5m', label: '5分' },
  { value: '15m', label: '15分' },
  { value: '30m', label: '30分' },
  { value: '60m', label: '60分' },
];

export const QUICK_ZOOM_WINDOWS: Array<{ id: string; label: string; days: number | 'ytd' | 'all' }> = [
  { id: '1m', label: '1M', days: 30 },
  { id: '3m', label: '3M', days: 90 },
  { id: '6m', label: '6M', days: 180 },
  { id: 'ytd', label: 'YTD', days: 'ytd' },
  { id: '1y', label: '1Y', days: 365 },
  { id: '5y', label: '5Y', days: 1825 },
  { id: 'all', label: '全景', days: 'all' },
];

export const DRAWING_TOOLS: Array<{ id: string; label: string; isMeasure?: boolean }> = [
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

export function toKLinePeriod(range: KlineRange): Period {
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

export function fmtSignedPct(val: number): string {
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

export interface PersistedDrawing {
  name: string;
  points: Array<{ timestamp?: number; value?: number }>;
}

const DRAWINGS_LS_PREFIX = 'folio.klineDrawings.v1.';
const ALLOWED_DRAWING_TOOLS = new Set(DRAWING_TOOLS.map((t) => t.id));

function isValidDrawingPoint(pt: unknown): pt is { timestamp?: number; value?: number } {
  if (!pt || typeof pt !== 'object') return false;
  const { timestamp, value } = pt as { timestamp?: unknown; value?: unknown };
  if (timestamp === undefined && value === undefined) return false;
  if (timestamp !== undefined && (typeof timestamp !== 'number' || !Number.isFinite(timestamp))) {
    return false;
  }
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
    return false;
  }
  return true;
}

export function loadPersistedDrawings(symbol: string): PersistedDrawing[] {
  if (!symbol || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(DRAWINGS_LS_PREFIX + symbol.toUpperCase());
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: PersistedDrawing[] = [];
    for (const d of parsed) {
      if (
        !d ||
        typeof d !== 'object' ||
        typeof d.name !== 'string' ||
        !ALLOWED_DRAWING_TOOLS.has(d.name) ||
        !Array.isArray(d.points) ||
        d.points.length === 0
      ) {
        continue;
      }
      if (!d.points.every(isValidDrawingPoint)) continue;
      valid.push({
        name: d.name,
        points: d.points.map((pt: { timestamp?: number; value?: number }) => ({
          ...(pt.timestamp !== undefined ? { timestamp: pt.timestamp } : {}),
          ...(pt.value !== undefined ? { value: pt.value } : {}),
        })),
      });
    }
    return valid;
  } catch {
    return [];
  }
}

export function savePersistedDrawings(symbol: string, drawings: PersistedDrawing[]) {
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

export function clearPersistedDrawings() {
  if (typeof localStorage === 'undefined') return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(DRAWINGS_LS_PREFIX)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore storage errors
  }
}

export const CANDLE_PANE_ID = 'candle_pane';
export const VOL_PANE_ID = 'folio_vol_pane';
export const SUB_PANE_ID = 'folio_sub_pane';
export const SUB_PANE_2_ID = 'folio_sub_pane_2';
export const REF_OVERLAY_GROUP = 'folio_refs';
export const EXEC_OVERLAY_GROUP = 'folio_execs';
export const EVENT_OVERLAY_GROUP = 'folio_events';
export const SESSION_OVERLAY_GROUP = 'folio_sessions';
export const USER_DRAW_GROUP = 'folio_user_drawings';
