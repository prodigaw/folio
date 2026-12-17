import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CostBasisMethod, CurveRange } from '../types/api';

export type ThemeMode = 'light' | 'dark' | 'system';
export type LightSkin = 'paper' | 'porcelain';
export type DarkSkin = 'graphite' | 'midnight';
export type SurfaceSkin = LightSkin | DarkSkin;
export type AccentPreset = 'bronze' | 'obsidian' | 'cobalt' | 'emerald';
export type UpDownMode = 'us' | 'cn';
export type TableViewMode = 'detail' | 'value' | 'income';
export type KlineRange =
  | 'intraday'
  | '1m'
  | '5m'
  | '15m'
  | '30m'
  | '60m'
  | 'day'
  | 'week'
  | 'month'
  | 'quarter'
  | 'year';
export type SubIndicator = 'none' | 'macd' | 'rsi' | 'kdj' | 'atr';
export type KlineScaleType = 'normal' | 'logarithm' | 'percentage';
export type KlineCandleStyle = 'candle_solid' | 'candle_up_stroke' | 'ohlc' | 'area';
export type KlineCompareSymbol = '' | 'SPY' | 'QQQ';
export type BenchmarkSymbol = '' | 'SPY' | 'QQQ';
export type KlineZoomScaleMap = Partial<Record<KlineRange, number>>;

export const KLINE_BAR_SPACE_MIN = 0.05;
export const KLINE_BAR_SPACE_MAX = 40;

export function clampKlineBarSpace(val: unknown): number | null {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return null;
  const clamped = Math.max(KLINE_BAR_SPACE_MIN, Math.min(KLINE_BAR_SPACE_MAX, n));
  return Math.round(clamped * 1000) / 1000;
}

export interface KlineIndicatorParams {
  ma: [number, number, number, number, number, number];
  ema: [number, number];
  boll: [number, number];
  macd: [number, number, number];
  rsi: number;
  kdj: [number, number, number];
  atr: number;
}

export const DEFAULT_KLINE_PARAMS: KlineIndicatorParams = {
  ma: [5, 10, 20, 50, 120, 200],
  ema: [12, 26],
  boll: [20, 2],
  macd: [12, 26, 9],
  rsi: 14,
  kdj: [9, 3, 3],
  atr: 14,
};

export interface KlineChartSettings {
  ma5: boolean;
  ma10: boolean;
  ma20: boolean;
  ma50: boolean;
  ma120: boolean;
  ma200: boolean;
  ema12: boolean;
  ema26: boolean;
  boll: boolean;
  vwap: boolean;
  avgCost: boolean;
  hifoCost: boolean;
  targetLine: boolean;
  executions: boolean;
  orders: boolean;
  alerts: boolean;
  events: boolean;
  sessionBands: boolean;
  prevCloseLine: boolean;
  volume: boolean;
}

export type KlineIndicatorPreset = 'clean' | 'classic' | 'institutional' | 'position';

export const DEFAULT_KLINE_SETTINGS: KlineChartSettings = {
  ma5: true,
  ma10: false,
  ma20: true,
  ma50: false,
  ma120: false,
  ma200: false,
  ema12: false,
  ema26: false,
  boll: false,
  vwap: false,
  avgCost: true,
  hifoCost: true,
  targetLine: true,
  executions: true,
  orders: true,
  alerts: true,
  events: true,
  sessionBands: true,
  prevCloseLine: false,
  volume: true,
};

export const KLINE_INDICATOR_PRESETS: Record<
  KlineIndicatorPreset,
  { label: string; desc: string; settings: KlineChartSettings; subInd: SubIndicator }
> = {
  clean: {
    label: '极简裸K',
    desc: '去除全部均线、成本线与副图，仅保留纯净 K 线',
    settings: {
      ma5: false,
      ma10: false,
      ma20: false,
      ma50: false,
      ma120: false,
      ma200: false,
      ema12: false,
      ema26: false,
      boll: false,
      vwap: false,
      avgCost: false,
      hifoCost: false,
      targetLine: false,
      executions: false,
      orders: false,
      alerts: false,
      events: false,
      sessionBands: false,
      prevCloseLine: false,
      volume: false,
    },
    subInd: 'none',
  },
  classic: {
    label: '经典均线',
    desc: 'MA5/MA20 + 成交量 + 持仓成本线 + MACD',
    settings: { ...DEFAULT_KLINE_SETTINGS },
    subInd: 'macd',
  },
  institutional: {
    label: '机构趋势',
    desc: 'MA20/MA50/MA200 + BOLL + VWAP + 目标价 + RSI',
    settings: {
      ma5: false,
      ma10: false,
      ma20: true,
      ma50: true,
      ma120: false,
      ma200: true,
      ema12: false,
      ema26: false,
      boll: true,
      vwap: true,
      avgCost: false,
      hifoCost: false,
      targetLine: true,
      executions: false,
      orders: false,
      alerts: true,
      events: true,
      sessionBands: true,
      prevCloseLine: true,
      volume: true,
    },
    subInd: 'rsi',
  },
  position: {
    label: '持仓复盘',
    desc: '均价成本 + HIFO 首抵 + 买卖点 + 挂单/预警 + MA20',
    settings: {
      ma5: false,
      ma10: false,
      ma20: true,
      ma50: false,
      ma120: false,
      ma200: false,
      ema12: false,
      ema26: false,
      boll: false,
      vwap: false,
      avgCost: true,
      hifoCost: true,
      targetLine: true,
      executions: true,
      orders: true,
      alerts: true,
      events: true,
      sessionBands: true,
      prevCloseLine: false,
      volume: true,
    },
    subInd: 'macd',
  },
};

export function countActiveKlineIndicators(
  settings: KlineChartSettings,
  subInd: SubIndicator,
  subInd2: SubIndicator = 'none'
): number {
  let count = 0;
  const keys = Object.keys(settings) as Array<keyof KlineChartSettings>;
  for (const k of keys) {
    if (settings[k]) count++;
  }
  if (subInd !== 'none') count++;
  if (subInd2 !== 'none' && subInd2 !== subInd) count++;
  return count;
}

export interface ToastItem {
  id: number;
  tone: 'success' | 'danger' | 'warning' | 'info';
  message: string;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface ConfirmState extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

interface PreferencesContextValue {
  theme: ThemeMode;
  resolvedTheme: 'light' | 'dark';
  setTheme: (m: ThemeMode) => void;
  cycleTheme: () => void;

  lightSkin: LightSkin;
  darkSkin: DarkSkin;
  activeSkin: SurfaceSkin;
  setSurfaceSkin: (skin: SurfaceSkin) => void;

  accentPreset: AccentPreset;
  setAccentPreset: (a: AccentPreset) => void;

  editorialSerif: boolean;
  setEditorialSerif: (v: boolean) => void;

  updown: UpDownMode;
  setUpdown: (m: UpDownMode) => void;

  privacy: boolean;
  setPrivacy: (v: boolean) => void;
  togglePrivacy: () => void;

  refreshSec: number;
  setRefreshSec: (s: number) => void;

  tableView: TableViewMode;
  setTableView: (v: TableViewMode) => void;

  posLayout: 'table' | 'cards';
  setPosLayout: (v: 'table' | 'cards') => void;

  curveRange: CurveRange;
  setCurveRange: (r: CurveRange) => void;

  benchmark: BenchmarkSymbol;
  setBenchmark: (b: BenchmarkSymbol) => void;

  setKlineZoomScale: (range: KlineRange, barSpace: number) => void;
  clearKlineZoomScale: (range: KlineRange) => void;
  resetKlineZoomScales: () => void;

  accountScope: string;
  setAccountScope: (scope: string) => void;

  sidebarCollapsed: boolean;
  setSidebarCollapsed: (c: boolean) => void;

  ledgerMethod: CostBasisMethod;
  setLedgerMethod: (m: CostBasisMethod) => void;

  toast: (message: string, tone?: ToastItem['tone']) => void;
  dismissToast: (id: number) => void;

  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;
}

export interface KlinePreferencesContextValue {
  klineRange: KlineRange;
  setKlineRange: (r: KlineRange) => void;

  klineExtendedHours: boolean;
  setKlineExtendedHours: (v: boolean) => void;

  klineScale: KlineScaleType;
  setKlineScale: (s: KlineScaleType) => void;

  klineStyle: KlineCandleStyle;
  setKlineStyle: (s: KlineCandleStyle) => void;

  klineCompare: KlineCompareSymbol;
  setKlineCompare: (c: KlineCompareSymbol) => void;

  klineRememberZoom: boolean;
  setKlineRememberZoom: (v: boolean) => void;

  klineParams: KlineIndicatorParams;
  updateKlineParams: (patch: Partial<KlineIndicatorParams>) => void;
  resetKlineParams: () => void;

  subInd: SubIndicator;
  setSubInd: (s: SubIndicator) => void;

  subInd2: SubIndicator;
  setSubInd2: (s: SubIndicator) => void;

  showBoll: boolean;
  setShowBoll: (b: boolean) => void;

  klineSettings: KlineChartSettings;
  updateKlineSettings: (patch: Partial<KlineChartSettings>) => void;
  resetKlineSettings: () => void;
  applyKlinePreset: (preset: KlineIndicatorPreset) => void;
}

interface OverlayNotificationsContextValue {
  toasts: ToastItem[];
  dismissToast: (id: number) => void;
  confirmState: ConfirmState | null;
  resolveConfirm: (ok: boolean) => void;
}

interface KlineZoomContextValue {
  klineZoomScales: KlineZoomScaleMap;
  setKlineZoomScale: (range: KlineRange, barSpace: number) => void;
  clearKlineZoomScale: (range: KlineRange) => void;
  resetKlineZoomScales: () => void;
  klineZoomResetSeq: number;
}

export interface PreferencesActionsValue {
  toast: (message: string, tone?: ToastItem['tone']) => void;
  dismissToast: (id: number) => void;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;
  setTheme: (t: ThemeMode) => void;
  cycleTheme: () => void;
  setSurfaceSkin: (skin: SurfaceSkin) => void;
  setAccentPreset: (a: AccentPreset) => void;
  setEditorialSerif: (v: boolean) => void;
  setUpdown: (m: UpDownMode) => void;
  setPrivacy: (v: boolean) => void;
  togglePrivacy: () => void;
  setAccountScope: (scope: string) => void;
  setSidebarCollapsed: (c: boolean) => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);
const KlinePreferencesContext = createContext<KlinePreferencesContextValue | null>(null);
const PreferencesActionsContext = createContext<PreferencesActionsValue | null>(null);
const OverlayNotificationsContext = createContext<OverlayNotificationsContextValue | null>(null);
const KlineZoomContext = createContext<KlineZoomContextValue | null>(null);

// Imperative snapshot of current K-line prefetch settings so Shell / prefetchers never
// subscribe to KlinePreferencesContext and never re-render on indicator/timeframe changes.
let latestKlinePrefetchPrefs: { klineRange: KlineRange; klineExtendedHours: boolean } = {
  klineRange: 'day',
  klineExtendedHours: true,
};

export function getKlinePrefetchPrefs(): { klineRange: KlineRange; klineExtendedHours: boolean } {
  return latestKlinePrefetchPrefs;
}

function readLS<T extends string>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return (v !== null ? (v as T) : fallback);
  } catch {
    return fallback;
  }
}

function writeLS(key: string, val: string) {
  try {
    localStorage.setItem(key, val);
  } catch {
    // ignore storage errors
  }
}

const KLINE_SETTINGS_LS_KEY = 'folio.klineSettings.v1';
const KLINE_PARAMS_LS_KEY = 'folio.klineParams.v1';
const KLINE_REMEMBER_ZOOM_LS_KEY = 'folio.klineRememberZoom';
const KLINE_ZOOM_SCALES_LS_KEY = 'folio.klineZoomScales.v1';

const ALL_KLINE_RANGES: KlineRange[] = [
  'intraday',
  '1m',
  '5m',
  '15m',
  '30m',
  '60m',
  'day',
  'week',
  'month',
  'quarter',
  'year',
];

function readKlineZoomScales(): KlineZoomScaleMap {
  try {
    const raw = localStorage.getItem(KLINE_ZOOM_SCALES_LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: KlineZoomScaleMap = {};
    for (const r of ALL_KLINE_RANGES) {
      const v = clampKlineBarSpace(parsed[r]);
      if (v !== null) out[r] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function readKlineParams(): KlineIndicatorParams {
  try {
    const raw = localStorage.getItem(KLINE_PARAMS_LS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<KlineIndicatorParams>;
      const ma = Array.isArray(p.ma) && p.ma.length === 6
        ? ([
            clampInt(p.ma[0], 2, 500, DEFAULT_KLINE_PARAMS.ma[0]),
            clampInt(p.ma[1], 2, 500, DEFAULT_KLINE_PARAMS.ma[1]),
            clampInt(p.ma[2], 2, 500, DEFAULT_KLINE_PARAMS.ma[2]),
            clampInt(p.ma[3], 2, 500, DEFAULT_KLINE_PARAMS.ma[3]),
            clampInt(p.ma[4], 2, 500, DEFAULT_KLINE_PARAMS.ma[4]),
            clampInt(p.ma[5], 2, 500, DEFAULT_KLINE_PARAMS.ma[5]),
          ] as [number, number, number, number, number, number])
        : DEFAULT_KLINE_PARAMS.ma;
      const ema = Array.isArray(p.ema) && p.ema.length === 2
        ? ([
            clampInt(p.ema[0], 2, 200, DEFAULT_KLINE_PARAMS.ema[0]),
            clampInt(p.ema[1], 2, 200, DEFAULT_KLINE_PARAMS.ema[1]),
          ] as [number, number])
        : DEFAULT_KLINE_PARAMS.ema;
      const boll = Array.isArray(p.boll) && p.boll.length === 2
        ? ([
            clampInt(p.boll[0], 5, 100, DEFAULT_KLINE_PARAMS.boll[0]),
            Math.max(1, Math.min(5, Number(p.boll[1]) || DEFAULT_KLINE_PARAMS.boll[1])),
          ] as [number, number])
        : DEFAULT_KLINE_PARAMS.boll;
      const macd = Array.isArray(p.macd) && p.macd.length === 3
        ? ([
            clampInt(p.macd[0], 2, 100, DEFAULT_KLINE_PARAMS.macd[0]),
            clampInt(p.macd[1], 3, 200, DEFAULT_KLINE_PARAMS.macd[1]),
            clampInt(p.macd[2], 2, 100, DEFAULT_KLINE_PARAMS.macd[2]),
          ] as [number, number, number])
        : DEFAULT_KLINE_PARAMS.macd;
      const kdj = Array.isArray(p.kdj) && p.kdj.length === 3
        ? ([
            clampInt(p.kdj[0], 2, 100, DEFAULT_KLINE_PARAMS.kdj[0]),
            clampInt(p.kdj[1], 1, 30, DEFAULT_KLINE_PARAMS.kdj[1]),
            clampInt(p.kdj[2], 1, 30, DEFAULT_KLINE_PARAMS.kdj[2]),
          ] as [number, number, number])
        : DEFAULT_KLINE_PARAMS.kdj;
      return {
        ma,
        ema,
        boll,
        macd,
        rsi: clampInt(p.rsi, 2, 100, DEFAULT_KLINE_PARAMS.rsi),
        kdj,
        atr: clampInt(p.atr, 2, 100, DEFAULT_KLINE_PARAMS.atr),
      };
    }
  } catch {
    // ignore invalid stored json
  }
  return { ...DEFAULT_KLINE_PARAMS };
}

function readKlineSettings(): KlineChartSettings {
  try {
    const raw = localStorage.getItem(KLINE_SETTINGS_LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<KlineChartSettings>;
      return {
        ma5: typeof parsed.ma5 === 'boolean' ? parsed.ma5 : DEFAULT_KLINE_SETTINGS.ma5,
        ma10: typeof parsed.ma10 === 'boolean' ? parsed.ma10 : DEFAULT_KLINE_SETTINGS.ma10,
        ma20: typeof parsed.ma20 === 'boolean' ? parsed.ma20 : DEFAULT_KLINE_SETTINGS.ma20,
        ma50: typeof parsed.ma50 === 'boolean' ? parsed.ma50 : DEFAULT_KLINE_SETTINGS.ma50,
        ma120: typeof parsed.ma120 === 'boolean' ? parsed.ma120 : DEFAULT_KLINE_SETTINGS.ma120,
        ma200: typeof parsed.ma200 === 'boolean' ? parsed.ma200 : DEFAULT_KLINE_SETTINGS.ma200,
        ema12: typeof parsed.ema12 === 'boolean' ? parsed.ema12 : DEFAULT_KLINE_SETTINGS.ema12,
        ema26: typeof parsed.ema26 === 'boolean' ? parsed.ema26 : DEFAULT_KLINE_SETTINGS.ema26,
        boll: typeof parsed.boll === 'boolean' ? parsed.boll : DEFAULT_KLINE_SETTINGS.boll,
        vwap: typeof parsed.vwap === 'boolean' ? parsed.vwap : DEFAULT_KLINE_SETTINGS.vwap,
        avgCost: typeof parsed.avgCost === 'boolean' ? parsed.avgCost : DEFAULT_KLINE_SETTINGS.avgCost,
        hifoCost: typeof parsed.hifoCost === 'boolean' ? parsed.hifoCost : DEFAULT_KLINE_SETTINGS.hifoCost,
        targetLine: typeof parsed.targetLine === 'boolean' ? parsed.targetLine : DEFAULT_KLINE_SETTINGS.targetLine,
        executions: typeof parsed.executions === 'boolean' ? parsed.executions : DEFAULT_KLINE_SETTINGS.executions,
        orders: typeof parsed.orders === 'boolean' ? parsed.orders : DEFAULT_KLINE_SETTINGS.orders,
        alerts: typeof parsed.alerts === 'boolean' ? parsed.alerts : DEFAULT_KLINE_SETTINGS.alerts,
        events: typeof parsed.events === 'boolean' ? parsed.events : DEFAULT_KLINE_SETTINGS.events,
        sessionBands: typeof parsed.sessionBands === 'boolean' ? parsed.sessionBands : DEFAULT_KLINE_SETTINGS.sessionBands,
        prevCloseLine: typeof parsed.prevCloseLine === 'boolean' ? parsed.prevCloseLine : DEFAULT_KLINE_SETTINGS.prevCloseLine,
        volume: typeof parsed.volume === 'boolean' ? parsed.volume : DEFAULT_KLINE_SETTINGS.volume,
      };
    }
  } catch {
    // ignore invalid stored json
  }
  const legacyBoll = readLS<string>('folio.boll', '0') === '1';
  return { ...DEFAULT_KLINE_SETTINGS, boll: legacyBoll };
}

export const PreferencesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    const saved = readLS<ThemeMode>('folio.theme', 'light');
    return (['light', 'dark', 'system'] as ThemeMode[]).includes(saved) ? saved : 'light';
  });
  const [lightSkin, setLightSkinState] = useState<LightSkin>(() =>
    readLS<string>('folio.lightSkin', 'paper') === 'porcelain' ? 'porcelain' : 'paper'
  );
  const [darkSkin, setDarkSkinState] = useState<DarkSkin>(() =>
    readLS<string>('folio.darkSkin', 'graphite') === 'midnight' ? 'midnight' : 'graphite'
  );
  const [accentPreset, setAccentPresetState] = useState<AccentPreset>(() => {
    const saved = readLS<AccentPreset>('folio.accent', 'bronze');
    return (['bronze', 'obsidian', 'cobalt', 'emerald'] as AccentPreset[]).includes(saved) ? saved : 'bronze';
  });
  const [editorialSerif, setEditorialSerifState] = useState<boolean>(
    () => readLS<string>('folio.editorialSerif', '1') !== '0'
  );
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  );
  const [updown, setUpdownState] = useState<UpDownMode>(() => {
    const saved = readLS<UpDownMode>('folio.updown', 'us');
    return saved === 'cn' ? 'cn' : 'us';
  });
  const [privacy, setPrivacyState] = useState<boolean>(() => readLS<string>('folio.privacy', '0') === '1');
  const [refreshSec, setRefreshSecState] = useState<number>(() => {
    const n = Number(readLS<string>('folio.refreshSec', '10'));
    return [5, 10, 30, 60].includes(n) ? n : 10;
  });
  const [tableView, setTableViewState] = useState<TableViewMode>(() => {
    const saved = readLS<TableViewMode>('folio.tableView', 'detail');
    return (['detail', 'value', 'income'] as TableViewMode[]).includes(saved) ? saved : 'detail';
  });
  const [posLayout, setPosLayoutState] = useState<'table' | 'cards'>(() =>
    readLS<string>('folio.posLayout', 'table') === 'cards' ? 'cards' : 'table'
  );
  const [curveRange, setCurveRangeState] = useState<CurveRange>(() => {
    const saved = readLS<CurveRange>('folio.curveRange', '1m');
    return (['1d', '1w', '1m', '3m', '6m', 'ytd', '1y', 'all'] as CurveRange[]).includes(saved) ? saved : '1m';
  });
  const [benchmark, setBenchmarkState] = useState<BenchmarkSymbol>(() => {
    const saved = readLS<BenchmarkSymbol>('folio.curveBenchmark', '');
    return (['', 'SPY', 'QQQ'] as BenchmarkSymbol[]).includes(saved) ? saved : '';
  });
  const [klineRange, setKlineRangeState] = useState<KlineRange>(() => {
    const saved = readLS<KlineRange>('folio.klineRange', 'day');
    return ALL_KLINE_RANGES.includes(saved) ? saved : 'day';
  });
  const [klineExtendedHours, setKlineExtendedHoursState] = useState<boolean>(
    () => readLS<string>('folio.klineExtendedHours', '1') === '1'
  );
  const [klineScale, setKlineScaleState] = useState<KlineScaleType>(() => {
    const saved = readLS<KlineScaleType>('folio.klineScale', 'normal');
    return (['normal', 'logarithm', 'percentage'] as KlineScaleType[]).includes(saved) ? saved : 'normal';
  });
  const [klineStyle, setKlineStyleState] = useState<KlineCandleStyle>(() => {
    const saved = readLS<KlineCandleStyle>('folio.klineStyle', 'candle_solid');
    return (['candle_solid', 'candle_up_stroke', 'ohlc', 'area'] as KlineCandleStyle[]).includes(saved)
      ? saved
      : 'candle_solid';
  });
  const [klineCompare, setKlineCompareState] = useState<KlineCompareSymbol>(() => {
    const saved = readLS<KlineCompareSymbol>('folio.klineCompare', '');
    return (['', 'SPY', 'QQQ'] as KlineCompareSymbol[]).includes(saved) ? saved : '';
  });
  const [klineRememberZoom, setKlineRememberZoomState] = useState<boolean>(
    () => readLS<string>(KLINE_REMEMBER_ZOOM_LS_KEY, '1') !== '0'
  );
  const [klineZoomScales, setKlineZoomScalesState] = useState<KlineZoomScaleMap>(() => readKlineZoomScales());
  const klineZoomScalesRef = useRef<KlineZoomScaleMap>(klineZoomScales);
  klineZoomScalesRef.current = klineZoomScales;
  const [klineZoomResetSeq, setKlineZoomResetSeq] = useState<number>(0);
  const [klineParams, setKlineParamsState] = useState<KlineIndicatorParams>(() => readKlineParams());
  const [subInd, setSubIndState] = useState<SubIndicator>(() => {
    const saved = readLS<SubIndicator>('folio.subInd', 'macd');
    return (['none', 'macd', 'rsi', 'kdj', 'atr'] as SubIndicator[]).includes(saved) ? saved : 'macd';
  });
  const [subInd2, setSubInd2State] = useState<SubIndicator>(() => {
    const saved = readLS<SubIndicator>('folio.subInd2', 'none');
    return (['none', 'macd', 'rsi', 'kdj', 'atr'] as SubIndicator[]).includes(saved) ? saved : 'none';
  });
  const [klineSettings, setKlineSettingsState] = useState<KlineChartSettings>(() => readKlineSettings());
  const showBoll = klineSettings.boll;
  const [accountScope, setAccountScopeState] = useState<string>(() => readLS<string>('folio.accountScope', 'ALL'));
  const [sidebarCollapsed, setSidebarCollapsedState] = useState<boolean>(() => readLS<string>('folio.sidebarCollapsed', '0') === '1');
  const [ledgerMethod, setLedgerMethodState] = useState<CostBasisMethod>(() => {
    const saved = readLS<CostBasisMethod>('folio.ledgerMethod', 'hifo');
    return (['hifo', 'fifo', 'avg'] as CostBasisMethod[]).includes(saved) ? saved : 'hifo';
  });

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const confirmStateRef = useRef<ConfirmState | null>(null);
  confirmStateRef.current = confirmState;
  const toastSeqRef = useRef(0);
  const toastTimersRef = useRef<Map<number, number>>(new Map());

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
      if (confirmStateRef.current) {
        confirmStateRef.current.resolve(false);
        confirmStateRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const resolvedTheme: 'light' | 'dark' = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;
  const activeSkin: SurfaceSkin = resolvedTheme === 'dark' ? darkSkin : lightSkin;

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
    document.documentElement.setAttribute('data-skin', activeSkin);
    document.documentElement.setAttribute('data-accent', accentPreset);
    document.documentElement.setAttribute('data-editorial-serif', editorialSerif ? '1' : '0');
    document.documentElement.setAttribute('data-updown', updown);

    const barColor =
      resolvedTheme === 'light'
        ? lightSkin === 'porcelain'
          ? '#f5f7fa'
          : '#f7f6f2'
        : darkSkin === 'midnight'
        ? '#0b1120'
        : '#0e0e0d';
    const isLightSurface = resolvedTheme === 'light';
    const metas = document.querySelectorAll('meta[name="theme-color"]');
    if (metas.length > 0) {
      metas.forEach((meta) => {
        meta.removeAttribute('media');
        meta.setAttribute('content', barColor);
      });
    } else {
      const meta = document.createElement('meta');
      meta.name = 'theme-color';
      meta.content = barColor;
      document.head.appendChild(meta);
    }

    try {
      window.FolioApp?.setSystemBars?.(barColor, isLightSurface);
    } catch {
      // Older Android APK builds may not expose setSystemBars
    }
  }, [resolvedTheme, activeSkin, lightSkin, darkSkin, accentPreset, editorialSerif, updown]);

  useEffect(() => {
    try {
      window.FolioApp?.setBootPrefs?.(curveRange, benchmark || 'SPY');
    } catch {
      // Older Android APK builds may not expose setBootPrefs
    }
  }, [curveRange, benchmark]);

  useEffect(() => {
    try {
      window.FolioApp?.setDisplayPrefs?.(privacy, updown, accentPreset);
    } catch {
      // Older Android APK builds may not expose setDisplayPrefs
    }
  }, [privacy, updown, accentPreset]);

  const setTheme = useCallback((m: ThemeMode) => { setThemeState(m); writeLS('folio.theme', m); }, []);
  const setSurfaceSkin = useCallback((skin: SurfaceSkin) => {
    if (skin === 'paper' || skin === 'porcelain') {
      setLightSkinState(skin);
      writeLS('folio.lightSkin', skin);
      setThemeState('light');
      writeLS('folio.theme', 'light');
    } else {
      setDarkSkinState(skin);
      writeLS('folio.darkSkin', skin);
      setThemeState('dark');
      writeLS('folio.theme', 'dark');
    }
  }, []);
  const resolvedThemeRef = useRef(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;
  const klineParamsRef = useRef(klineParams);
  klineParamsRef.current = klineParams;
  const klineSettingsRef = useRef(klineSettings);
  klineSettingsRef.current = klineSettings;

  const setAccentPreset = useCallback((a: AccentPreset) => { setAccentPresetState(a); writeLS('folio.accent', a); }, []);
  const setEditorialSerif = useCallback((v: boolean) => { setEditorialSerifState(v); writeLS('folio.editorialSerif', v ? '1' : '0'); }, []);
  const cycleTheme = useCallback(() => { setTheme(resolvedThemeRef.current === 'dark' ? 'light' : 'dark'); }, [setTheme]);
  const setUpdown = useCallback((m: UpDownMode) => { setUpdownState(m); writeLS('folio.updown', m); }, []);
  const setPrivacy = useCallback((v: boolean) => { setPrivacyState(v); writeLS('folio.privacy', v ? '1' : '0'); }, []);
  const togglePrivacy = useCallback(() => {
    setPrivacyState((prev) => {
      const next = !prev;
      writeLS('folio.privacy', next ? '1' : '0');
      return next;
    });
  }, []);
  const setRefreshSec = useCallback((s: number) => { setRefreshSecState(s); writeLS('folio.refreshSec', String(s)); }, []);
  const setTableView = useCallback((v: TableViewMode) => { setTableViewState(v); writeLS('folio.tableView', v); }, []);
  const setPosLayout = useCallback((v: 'table' | 'cards') => { setPosLayoutState(v); writeLS('folio.posLayout', v); }, []);
  const setCurveRange = useCallback((r: CurveRange) => { setCurveRangeState(r); writeLS('folio.curveRange', r); }, []);
  const setBenchmark = useCallback((b: BenchmarkSymbol) => { setBenchmarkState(b); writeLS('folio.curveBenchmark', b); }, []);
  const setKlineRange = useCallback((r: KlineRange) => { setKlineRangeState(r); writeLS('folio.klineRange', r); }, []);
  const setKlineExtendedHours = useCallback((v: boolean) => { setKlineExtendedHoursState(v); writeLS('folio.klineExtendedHours', v ? '1' : '0'); }, []);
  const setKlineScale = useCallback((s: KlineScaleType) => { setKlineScaleState(s); writeLS('folio.klineScale', s); }, []);
  const setKlineStyle = useCallback((s: KlineCandleStyle) => { setKlineStyleState(s); writeLS('folio.klineStyle', s); }, []);
  const setKlineCompare = useCallback((c: KlineCompareSymbol) => { setKlineCompareState(c); writeLS('folio.klineCompare', c); }, []);
  const setKlineRememberZoom = useCallback((v: boolean) => {
    setKlineRememberZoomState(v);
    writeLS(KLINE_REMEMBER_ZOOM_LS_KEY, v ? '1' : '0');
  }, []);
  const setKlineZoomScale = useCallback((range: KlineRange, barSpace: number) => {
    if (!ALL_KLINE_RANGES.includes(range)) return;
    const clamped = clampKlineBarSpace(barSpace);
    if (clamped === null) return;
    const cur = klineZoomScalesRef.current;
    if (cur[range] === clamped) return;
    const next = { ...cur, [range]: clamped };
    klineZoomScalesRef.current = next;
    writeLS(KLINE_ZOOM_SCALES_LS_KEY, JSON.stringify(next));
    setKlineZoomScalesState(next);
  }, []);
  const clearKlineZoomScale = useCallback((range: KlineRange) => {
    const cur = klineZoomScalesRef.current;
    if (cur[range] !== undefined) {
      const next = { ...cur };
      delete next[range];
      klineZoomScalesRef.current = next;
      if (Object.keys(next).length === 0) {
        try {
          localStorage.removeItem(KLINE_ZOOM_SCALES_LS_KEY);
        } catch {
          // ignore storage errors
        }
      } else {
        writeLS(KLINE_ZOOM_SCALES_LS_KEY, JSON.stringify(next));
      }
      setKlineZoomScalesState(next);
    }
    setKlineZoomResetSeq((n) => n + 1);
  }, []);
  const resetKlineZoomScales = useCallback(() => {
    klineZoomScalesRef.current = {};
    try {
      localStorage.removeItem(KLINE_ZOOM_SCALES_LS_KEY);
    } catch {
      // ignore storage errors
    }
    setKlineZoomScalesState({});
    setKlineZoomResetSeq((n) => n + 1);
  }, []);
  const updateKlineParams = useCallback((patch: Partial<KlineIndicatorParams>) => {
    const next = { ...klineParamsRef.current, ...patch };
    klineParamsRef.current = next;
    writeLS(KLINE_PARAMS_LS_KEY, JSON.stringify(next));
    setKlineParamsState(next);
  }, []);
  const resetKlineParams = useCallback(() => {
    const next = { ...DEFAULT_KLINE_PARAMS };
    klineParamsRef.current = next;
    setKlineParamsState(next);
    writeLS(KLINE_PARAMS_LS_KEY, JSON.stringify(next));
  }, []);
  const setSubInd = useCallback((s: SubIndicator) => { setSubIndState(s); writeLS('folio.subInd', s); }, []);
  const setSubInd2 = useCallback((s: SubIndicator) => { setSubInd2State(s); writeLS('folio.subInd2', s); }, []);
  const updateKlineSettings = useCallback((patch: Partial<KlineChartSettings>) => {
    const next = { ...klineSettingsRef.current, ...patch };
    klineSettingsRef.current = next;
    writeLS(KLINE_SETTINGS_LS_KEY, JSON.stringify(next));
    if (typeof patch.boll === 'boolean') writeLS('folio.boll', patch.boll ? '1' : '0');
    setKlineSettingsState(next);
  }, []);
  const setShowBoll = useCallback((b: boolean) => {
    updateKlineSettings({ boll: b });
  }, [updateKlineSettings]);
  const resetKlineSettings = useCallback(() => {
    const next = { ...DEFAULT_KLINE_SETTINGS };
    setKlineSettingsState(next);
    writeLS(KLINE_SETTINGS_LS_KEY, JSON.stringify(next));
    writeLS('folio.boll', '0');
    setSubInd('macd');
    setSubInd2('none');
    setKlineScale('normal');
    setKlineStyle('candle_solid');
    setKlineCompare('');
    setKlineRememberZoom(true);
    resetKlineZoomScales();
    resetKlineParams();
  }, [
    setSubInd,
    setSubInd2,
    setKlineScale,
    setKlineStyle,
    setKlineCompare,
    setKlineRememberZoom,
    resetKlineZoomScales,
    resetKlineParams,
  ]);
  const applyKlinePreset = useCallback((preset: KlineIndicatorPreset) => {
    const p = KLINE_INDICATOR_PRESETS[preset];
    if (!p) return;
    const next = { ...p.settings };
    setKlineSettingsState(next);
    writeLS(KLINE_SETTINGS_LS_KEY, JSON.stringify(next));
    writeLS('folio.boll', next.boll ? '1' : '0');
    setSubInd(p.subInd);
    if (preset === 'clean') {
      setSubInd2('none');
    }
  }, [setSubInd, setSubInd2]);
  const setAccountScope = useCallback((scope: string) => { setAccountScopeState(scope || 'ALL'); writeLS('folio.accountScope', scope || 'ALL'); }, []);
  const setSidebarCollapsed = useCallback((c: boolean) => { setSidebarCollapsedState(c); writeLS('folio.sidebarCollapsed', c ? '1' : '0'); }, []);
  const setLedgerMethod = useCallback((m: CostBasisMethod) => { setLedgerMethodState(m); writeLS('folio.ledgerMethod', m); }, []);

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback((message: string, tone: ToastItem['tone'] = 'info') => {
    toastSeqRef.current += 1;
    const id = Date.now() * 1000 + (toastSeqRef.current % 1000);
    setToasts((prev) => {
      const next = [...prev.slice(-2), { id, tone, message }];
      // Clean up timers for evicted toasts
      const keep = new Set(next.map((item) => item.id));
      for (const [tid, timer] of toastTimersRef.current.entries()) {
        if (!keep.has(tid)) {
          window.clearTimeout(timer);
          toastTimersRef.current.delete(tid);
        }
      }
      return next;
    });
    const timer = window.setTimeout(() => {
      toastTimersRef.current.delete(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
    toastTimersRef.current.set(id, timer);
  }, []);

  const confirm = useCallback((opts: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      setConfirmState((cur) => {
        if (cur) cur.resolve(false);
        return { ...opts, resolve };
      });
    });
  }, []);

  const resolveConfirm = useCallback((ok: boolean) => {
    setConfirmState((cur) => {
      if (cur) cur.resolve(ok);
      return null;
    });
  }, []);

  const notificationsValue = useMemo<OverlayNotificationsContextValue>(
    () => ({ toasts, dismissToast, confirmState, resolveConfirm }),
    [toasts, dismissToast, confirmState, resolveConfirm]
  );

  const klineZoomValue = useMemo<KlineZoomContextValue>(
    () => ({
      klineZoomScales,
      setKlineZoomScale,
      clearKlineZoomScale,
      resetKlineZoomScales,
      klineZoomResetSeq,
    }),
    [klineZoomScales, setKlineZoomScale, clearKlineZoomScale, resetKlineZoomScales, klineZoomResetSeq]
  );

  latestKlinePrefetchPrefs = { klineRange, klineExtendedHours };

  const klinePrefsValue = useMemo<KlinePreferencesContextValue>(
    () => ({
      klineRange, setKlineRange,
      klineExtendedHours, setKlineExtendedHours,
      klineScale, setKlineScale,
      klineStyle, setKlineStyle,
      klineCompare, setKlineCompare,
      klineRememberZoom, setKlineRememberZoom,
      klineParams, updateKlineParams, resetKlineParams,
      subInd, setSubInd,
      subInd2, setSubInd2,
      showBoll, setShowBoll,
      klineSettings, updateKlineSettings, resetKlineSettings, applyKlinePreset,
    }),
    [
      klineRange, setKlineRange,
      klineExtendedHours, setKlineExtendedHours,
      klineScale, setKlineScale, klineStyle, setKlineStyle,
      klineCompare, setKlineCompare,
      klineRememberZoom, setKlineRememberZoom,
      klineParams, updateKlineParams, resetKlineParams,
      subInd, setSubInd, subInd2, setSubInd2, showBoll, setShowBoll,
      klineSettings, updateKlineSettings, resetKlineSettings, applyKlinePreset,
    ]
  );

  const value = useMemo<PreferencesContextValue>(
    () => ({
      theme, resolvedTheme, setTheme, cycleTheme,
      lightSkin, darkSkin, activeSkin, setSurfaceSkin,
      accentPreset, setAccentPreset,
      editorialSerif, setEditorialSerif,
      updown, setUpdown,
      privacy, setPrivacy, togglePrivacy,
      refreshSec, setRefreshSec,
      tableView, setTableView,
      posLayout, setPosLayout,
      curveRange, setCurveRange,
      benchmark, setBenchmark,
      setKlineZoomScale,
      clearKlineZoomScale,
      resetKlineZoomScales,
      accountScope, setAccountScope,
      sidebarCollapsed, setSidebarCollapsed,
      ledgerMethod, setLedgerMethod,
      toast,
      dismissToast,
      confirm,
      resolveConfirm,
    }),
    [
      theme, resolvedTheme, setTheme, cycleTheme,
      lightSkin, darkSkin, activeSkin, setSurfaceSkin,
      accentPreset, setAccentPreset, editorialSerif, setEditorialSerif,
      updown, setUpdown, privacy, setPrivacy, togglePrivacy,
      refreshSec, setRefreshSec, tableView, setTableView,
      posLayout, setPosLayout, curveRange, setCurveRange,
      benchmark, setBenchmark,
      setKlineZoomScale, clearKlineZoomScale, resetKlineZoomScales,
      accountScope, setAccountScope, sidebarCollapsed, setSidebarCollapsed,
      ledgerMethod, setLedgerMethod,
      toast, dismissToast, confirm, resolveConfirm,
    ]
  );

  const actionsValue = useMemo<PreferencesActionsValue>(
    () => ({
      toast,
      dismissToast,
      confirm,
      resolveConfirm,
      setTheme,
      cycleTheme,
      setSurfaceSkin,
      setAccentPreset,
      setEditorialSerif,
      setUpdown,
      setPrivacy,
      togglePrivacy,
      setAccountScope,
      setSidebarCollapsed,
    }),
    [
      toast,
      dismissToast,
      confirm,
      resolveConfirm,
      setTheme,
      cycleTheme,
      setSurfaceSkin,
      setAccentPreset,
      setEditorialSerif,
      setUpdown,
      setPrivacy,
      togglePrivacy,
      setAccountScope,
      setSidebarCollapsed,
    ]
  );

  return (
    <PreferencesActionsContext.Provider value={actionsValue}>
      <PreferencesContext.Provider value={value}>
        <KlinePreferencesContext.Provider value={klinePrefsValue}>
          <KlineZoomContext.Provider value={klineZoomValue}>
            <OverlayNotificationsContext.Provider value={notificationsValue}>{children}</OverlayNotificationsContext.Provider>
          </KlineZoomContext.Provider>
        </KlinePreferencesContext.Provider>
      </PreferencesContext.Provider>
    </PreferencesActionsContext.Provider>
  );
};

export function usePreferences() {
  const ctx = useContext(PreferencesContext);
  if (!ctx) throw new Error('usePreferences must be used within PreferencesProvider');
  return ctx;
}

export function useKlinePreferences() {
  const ctx = useContext(KlinePreferencesContext);
  if (!ctx) throw new Error('useKlinePreferences must be used within PreferencesProvider');
  return ctx;
}

export function usePreferencesActions() {
  const ctx = useContext(PreferencesActionsContext);
  if (!ctx) throw new Error('usePreferencesActions must be used within PreferencesProvider');
  return ctx;
}

export function useOptionalToast() {
  return useContext(PreferencesActionsContext)?.toast;
}

export function useKlineZoom() {
  const ctx = useContext(KlineZoomContext);
  if (!ctx) throw new Error('useKlineZoom must be used within PreferencesProvider');
  return ctx;
}

export function useOverlayNotifications() {
  const ctx = useContext(OverlayNotificationsContext);
  if (!ctx) throw new Error('useOverlayNotifications must be used within PreferencesProvider');
  return ctx;
}
