import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dispose, init, type Chart, type Crosshair, type KLineData } from 'klinecharts';
import { ArrowRight } from 'lucide-react';
import type { AlertRule, KlineBar, SymbolExecutionsResponse, TradeOrder } from '../../types/api';
import {
  KLINE_BAR_SPACE_MAX,
  KLINE_BAR_SPACE_MIN,
  clampKlineBarSpace,
  countActiveKlineIndicators,
  useKlinePreferences,
  useKlineZoom,
  usePreferences,
  type KlineCompareSymbol,
  type KlineRange,
  type KlineScaleType,
  type KlineZoomScaleMap,
  type SubIndicator,
} from '../../context/PreferencesContext';
import { subscribeLiveQuote } from '../../hooks/useLiveStream';
import { colorWithAlpha, readNovaChartPalette } from '../../utils/themeTokens';
import {
  EmptyState,
  Skeleton,
  acquireBodyScrollLock,
  hasOpenOverlay,
  isTopOverlayToken,
  popOverlayToken,
  pushOverlayToken,
  releaseBodyScrollLock,
} from '../ui/Primitives';
import {
  ensureKLineExtensionsRegistered,
  findNearestBarIndex,
  type MeasureExtendData,
} from './klineExtensions';
import {
  ALL_MINUTE_OPTIONS,
  CANDLE_PANE_ID,
  DEFAULT_KLINE_TIMEZONE,
  QUICK_ZOOM_WINDOWS,
  SUB_PANE_2_ID,
  SUB_PANE_ID,
  USER_DRAW_GROUP,
  VOL_PANE_ID,
  computeCrosshairPctFromLatest,
  isIntradayKlineRange,
  loadPersistedDrawings,
  resolveChartViewportPlan,
  resolveTimezoneLabel,
  savePersistedDrawings,
  toKLinePeriod,
  type KlineCorporateEvent,
  type PersistedDrawing,
} from './klineUtils';
import {
  CrosshairPctBadge,
  HoverOhlcStrip,
  type CrosshairPctBadgeHandle,
  type HoverOhlcSnapshot,
  type HoverOhlcStripHandle,
} from './KlineChartOverlays';
import { buildKlineChartStyles, syncKlineIndicators } from './klineStyleBuilder';
import { syncKlineChartOverlays } from './klineOverlaySync';
import { KlineToolbar } from './KlineToolbar';

export {
  DEFAULT_KLINE_TIMEZONE,
  KLINE_RANGE_MAP,
  computeCrosshairPctFromLatest,
  fmtBarTimestamp,
  isIntradayKlineRange,
  resolveChartViewportPlan,
  resolveDefaultVisibleBars,
  resolveTimezoneLabel,
  type ChartViewportPlan,
  type CrosshairPctFromLatest,
  type KlineCorporateEvent,
} from './klineUtils';

const ChartIndicatorModal = lazy(() =>
  import('./ChartIndicatorModal').then((m) => ({ default: m.ChartIndicatorModal }))
);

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
  isPlaceholderData?: boolean;
  extendedHours?: boolean;
  onToggleExtendedHours?: () => void;
  hasMoreHistory?: boolean;
  onRequestFullHistory?: () => void;
  onPrefetchRange?: (range: KlineRange) => void;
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
  isPlaceholderData = false,
  extendedHours,
  onToggleExtendedHours,
  hasMoreHistory = false,
  onRequestFullHistory,
  onPrefetchRange,
  mainHeight: customMainHeight,
  timezone = DEFAULT_KLINE_TIMEZONE,
}) => {
  const {
    resolvedTheme,
    activeSkin,
    accentPreset,
    updown,
    privacy,
  } = usePreferences();
  const {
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
  } = useKlinePreferences();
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
  const lastWasPlaceholderRef = useRef<boolean>(false);
  const fullscreenOverlayTokenRef = useRef<symbol | null>(null);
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
  const suppressDrawingPersistRef = useRef<boolean>(false);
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
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 640 : false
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
        const cutoffSec =
          days === 'ytd'
            ? Math.floor(Date.UTC(new Date(lastSec * 1000).getUTCFullYear(), 0, 1) / 1000)
            : lastSec - days * 86400;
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

  // Helper: deterministic Folio "Nova" palette synced with index.css tokens (memoized per theme/skin/accent/updown)
  const palette = useMemo(
    () => readNovaChartPalette(resolvedTheme, updown),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resolvedTheme, activeSkin, accentPreset, updown]
  );
  const readPalette = () => palette;

  const buildStyles = () =>
    buildKlineChartStyles({
      palette: readPalette(),
      isTimeShare,
      klineStyle,
      latestClose,
      prevClose,
      fixedYAxisWidth,
      getRange: () => klineRangeRef.current,
      getTimezone: () => timezoneRef.current,
    });

  // Helper: persist all completed user drawings for the active symbol
  const persistCurrentDrawings = useCallback(
    (chart: Chart | null, sym: string, excludeId?: string) => {
      if (!chart || !sym) return;
      const list = chart.getOverlays({ groupId: USER_DRAW_GROUP });
      const serializable: PersistedDrawing[] = [];
      for (const ov of list) {
        if (excludeId && ov.id === excludeId) continue;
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
    const stripHandle = ohlcStripRef.current;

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
    let cachedRect: DOMRect | null = null;

    const onContainerMouseEnter = () => {
      cachedRect = el.getBoundingClientRect();
    };

    const onContainerMouseLeave = () => {
      cachedRect = null;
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
        const rect = cachedRect ?? el.getBoundingClientRect();
        cachedRect = rect;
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
    el.addEventListener('mouseenter', onContainerMouseEnter, { passive: true });
    el.addEventListener('mouseleave', onContainerMouseLeave, { passive: true });
    el.addEventListener('mousemove', onContainerMouseMove, { passive: true });
    window.addEventListener('pagehide', flushPendingZoomSave);

    // Single ResizeObserver handles both chart resize and mobile viewport breakpoint (<= 640px)
    const syncViewportBreakpoint = () => {
      const w = el.clientWidth || window.innerWidth;
      if (w > 0) setIsMobileViewport(w <= 640);
    };
    syncViewportBreakpoint();
    let roRaf: number | null = null;
    let ro: ResizeObserver | null = null;
    const onWindowResizeFallback = () => {
      cachedRect = null;
      syncViewportBreakpoint();
    };
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        cachedRect = null;
        if (roRaf !== null) return;
        roRaf = window.requestAnimationFrame(() => {
          roRaf = null;
          syncViewportBreakpoint();
          if (chartRef.current === chart) {
            chart.resize();
            scheduleCrosshairPctRefresh();
          }
        });
      });
      ro.observe(el);
    } else {
      window.addEventListener('resize', onWindowResizeFallback, { passive: true });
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
      else window.removeEventListener('resize', onWindowResizeFallback);
      if (roRaf !== null) window.cancelAnimationFrame(roRaf);
      el.removeEventListener('mouseenter', onContainerMouseEnter);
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
      stripHandle?.update(null);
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
    const transitionedFromPlaceholder = lastWasPlaceholderRef.current && !isPlaceholderData;
    const shouldResetViewport = viewportChanged || transitionedFromPlaceholder;
    if (shouldResetViewport) {
      flushPendingZoomSave();
      syncCrosshairPctBadge(null);
    }
    const prevFirstT = lastFirstTsRef.current;
    const prevLen = lastBarLenRef.current;
    const canIncrementalUpdate =
      !shouldResetViewport &&
      liveUpdateCbRef.current !== null &&
      prevFirstT === bars[0].t &&
      bars.length >= prevLen &&
      bars.length - prevLen <= 3;
    const isHistoryBackfill =
      !shouldResetViewport &&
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
    lastWasPlaceholderRef.current = isPlaceholderData;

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
    if (shouldResetViewport) {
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
  }, [symbol, klineRange, extendedHours, klineData, hasMoreHistory, isPlaceholderData]);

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
      // Mutate tail element in-place on our private klineData array (O(1) per SSE tick vs O(N) slice copy)
      list[list.length - 1] = updated;
      cb(updated);
      if (activeCrosshairYRef.current !== null) {
        scheduleCrosshairPctRefresh();
      }
    });
  }, [symbol, scheduleCrosshairPctRefresh]);

  // 2c. Restore persisted user drawings when switching symbol or mounting canvas
  const hasBars = bars.length > 0;

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !hasBars) return;
    suppressDrawingPersistRef.current = true;
    try {
      chart.removeOverlay({ groupId: USER_DRAW_GROUP });
    } finally {
      suppressDrawingPersistRef.current = false;
    }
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
        onRemoved: ({ overlay }) => {
          if (suppressDrawingPersistRef.current) return;
          persistCurrentDrawings(chart, symbol, overlay?.id);
        },
      });
    }
    setDrawingCount(saved.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, hasBars]);

  // 2d. Toggle visibility of user drawings cleanly
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.overrideOverlay({ groupId: USER_DRAW_GROUP, visible: !drawingsHidden });
  }, [drawingsHidden]);

  useEffect(() => {
    if (!isFullscreen) return;
    const token = pushOverlayToken('kline-fullscreen');
    fullscreenOverlayTokenRef.current = token;
    acquireBodyScrollLock();
    return () => {
      popOverlayToken(token);
      if (fullscreenOverlayTokenRef.current === token) {
        fullscreenOverlayTokenRef.current = null;
      }
      releaseBodyScrollLock();
    };
  }, [isFullscreen]);

  // 2e. Keyboard shortcuts: Esc cancels active drawing or exits fullscreen; Delete/Backspace removes selected drawing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (e.key === 'Escape') {
        const fsToken = fullscreenOverlayTokenRef.current;
        if (indicatorModalOpen || (hasOpenOverlay() && !(isFullscreen && fsToken && isTopOverlayToken(fsToken)))) return;
        if (pendingDrawIdRef.current && chartRef.current) {
          suppressDrawingPersistRef.current = true;
          try {
            chartRef.current.removeOverlay({ id: pendingDrawIdRef.current });
          } finally {
            suppressDrawingPersistRef.current = false;
          }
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
        suppressDrawingPersistRef.current = true;
        try {
          chartRef.current.removeOverlay({ id });
        } finally {
          suppressDrawingPersistRef.current = false;
        }
        persistCurrentDrawings(chartRef.current, symbol, id);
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

  // Only rebuild canvas styles for prevClose when in Time-Sharing mode AND the up/down direction actually flips.
  const timeShareTone = isTimeShare
    ? latestClose >= (prevClose ?? latestClose)
      ? 'up'
      : 'down'
    : 'na';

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
  }, [resolvedTheme, activeSkin, accentPreset, updown, fixedYAxisWidth, resolvedTimezone, klineStyle, isTimeShare, effectiveScale, timeShareTone]);


  // VWAP is the only indicator whose config depends on intraday vs daily; avoid tearing down MA/EMA/VOL/MACD on day<->5m switches when VWAP is off.
  const vwapIntradayKey = klineSettings.vwap ? isIntraday : false;

  // 4. Sync main-pane indicators (MA/EMA/BOLL/VWAP/COMPARE), Volume pane, Sub-pane 1, and optional Sub-pane 2
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !hasBars) return;
    syncKlineIndicators({
      chart,
      palette: readPalette(),
      klineSettings,
      klineParams,
      isIntraday,
      isTimeShare,
      activeCompareSymbol,
      compareBars,
      volPaneH,
      subInd,
      subPaneH,
      effectiveSubInd2,
      subPane2H,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    klineSettings.ma5,
    klineSettings.ma10,
    klineSettings.ma20,
    klineSettings.ma50,
    klineSettings.ma120,
    klineSettings.ma200,
    klineSettings.ema12,
    klineSettings.ema26,
    klineSettings.boll,
    klineSettings.vwap,
    klineSettings.volume,
    klineParams,
    subInd,
    effectiveSubInd2,
    vwapIntradayKey,
    isTimeShare,
    activeCompareSymbol,
    compareBars,
    resolvedTheme,
    activeSkin,
    accentPreset,
    updown,
    hasBars,
  ]);

  // Stable bar structural signature so reference overlays & execution markers don't thrash on every quote tick
  const barStructureSig =
    bars.length > 0 ? `${bars.length}:${bars[0].t}:${bars[bars.length - 1].t}` : 'empty';

  // 5. Sync Cost Lines (with % delta), Active Orders, Price Alerts, Prev-Close, Aggregated Execution Markers,
  //    Corporate Events (E/D/S), and Extended-Hours Session Bands
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !hasBars) return;
    syncKlineChartOverlays({
      chart,
      palette: readPalette(),
      bars,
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
      klineSettings,
    });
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
    activeSkin,
    accentPreset,
    updown,
  ]);

  const handleStartDrawing = (toolId: string) => {
    const chart = chartRef.current;
    if (!chart) return;
    // Always clean up any unfinished pending overlay before cancelling or switching directly to another tool
    if (pendingDrawIdRef.current) {
      suppressDrawingPersistRef.current = true;
      try {
        chart.removeOverlay({ id: pendingDrawIdRef.current });
      } finally {
        suppressDrawingPersistRef.current = false;
      }
      pendingDrawIdRef.current = null;
      if (activeDrawTool === toolId) {
        setActiveDrawTool(null);
        return;
      }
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
      onRemoved: ({ overlay }) => {
        if (suppressDrawingPersistRef.current) return;
        persistCurrentDrawings(chart, symbol, overlay?.id);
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
    suppressDrawingPersistRef.current = true;
    try {
      chart.removeOverlay({ id: lastOv.id });
    } finally {
      suppressDrawingPersistRef.current = false;
    }
    if (pendingDrawIdRef.current === lastOv.id) {
      pendingDrawIdRef.current = null;
      setActiveDrawTool(null);
    }
    persistCurrentDrawings(chart, symbol, lastOv.id);
  };

  const handleClearDrawings = () => {
    const chart = chartRef.current;
    if (!chart) return;
    suppressDrawingPersistRef.current = true;
    try {
      chart.removeOverlay({ groupId: USER_DRAW_GROUP });
    } finally {
      suppressDrawingPersistRef.current = false;
    }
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
      role={isFullscreen ? 'dialog' : undefined}
      aria-modal={isFullscreen ? true : undefined}
      aria-label={isFullscreen ? '全屏 K 线图表' : undefined}
      style={isFullscreen ? { backgroundColor: 'var(--surface)' } : undefined}
    >
      <KlineToolbar
        title={title}
        subtitle={subtitle}
        klineRange={klineRange}
        setKlineRange={setKlineRange}
        onPrefetchRange={onPrefetchRange}
        activeExtraMinute={activeExtraMinute}
        minuteMenuOpen={minuteMenuOpen}
        setMinuteMenuOpen={setMinuteMenuOpen}
        isIntraday={isIntraday}
        extendedHours={extendedHours}
        onToggleExtendedHours={onToggleExtendedHours}
        effectiveScale={effectiveScale}
        scaleLabel={scaleLabel}
        handleCycleScale={handleCycleScale}
        activeCompareSymbol={activeCompareSymbol}
        setKlineCompare={setKlineCompare}
        drawBarOpen={drawBarOpen}
        setDrawBarOpen={setDrawBarOpen}
        activeDrawTool={activeDrawTool}
        drawingCount={drawingCount}
        drawingsHidden={drawingsHidden}
        setDrawingsHidden={setDrawingsHidden}
        handleStartDrawing={handleStartDrawing}
        handleUndoDrawing={handleUndoDrawing}
        handleClearDrawings={handleClearDrawings}
        activeIndicatorCount={activeIndicatorCount}
        setIndicatorModalOpen={setIndicatorModalOpen}
        isFullscreen={isFullscreen}
        setIsFullscreen={setIsFullscreen}
      />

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
                className="press h-6 rounded-full px-2 text-[11px] font-semibold whitespace-nowrap cursor-pointer text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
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
