import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Briefcase, ChevronDown, ChevronUp, ExternalLink, ShieldCheck } from 'lucide-react';
import { useKlinePreferences, usePreferences, type KlineRange } from '../context/PreferencesContext';
import {
  useWorkspaceEditState,
  type WidgetInstance,
  type WidgetSpan,
} from '../context/WorkspaceLayoutContext';
import {
  isIntradayKlineRange,
  KLINE_RANGE_MAP,
  KlineChart,
  type KlineCorporateEvent,
} from '../components/charts/KlineChart';
import {
  useAlertsQuery,
  useKlinesQuery,
  useResearchExecutionsQuery,
  useResearchFinancialsQuery,
  useResearchNewsQuery,
  useResearchOrderBookQuery,
  useResearchOverviewQuery,
  useResearchSignalsQuery,
  useResearchSmartMoneyQuery,
  useTradeOrdersQuery,
  useUSWatchlistQuery,
} from '../hooks/useAppQueries';
import { ACTIVE_ORDER_STATUSES, type KlineBar, type StateResponse } from '../types/api';
import { directionBg, directionColor, fmtCompactMoney, fmtInt, fmtMoney, fmtPct, fmtPrice, fmtQty } from '../utils/format';
import { isConstrainedNetwork, prefetchSymbolKlineRange } from '../utils/routePrefetch';
import { safeExternalUrl } from '../utils/url';
import { useSymbolPrefetch } from '../hooks/useSymbolPrefetch';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { LazyCustomWidget } from '../components/workspace/LazyCustomWidget';
import { resolveWidgetChartHeight, WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import { Badge, Button, Card, DeltaPill, EmptyState, hasOpenOverlay, ProgressBar, QueryErrorPanel, SegmentedControl, Skeleton } from '../components/ui/Primitives';
import { TickerBadge } from '../components/ui/TickerBadge';
import {
  fmtShareCount,
  RESEARCH_SECTIONS,
  ResearchHeroHeader,
  type ResearchSection,
} from '../components/research/ResearchHeroHeader';

// Lazy-load heavy non-initial Research tabs (81KB) so first-fold K-line & order book paint immediately.
const loadResearchTabPanels = () => import('../components/research/ResearchTabPanels');
const FundamentalsPanel = lazy(() => loadResearchTabPanels().then((m) => ({ default: m.FundamentalsPanel })));
const CapitalSignalsPanel = lazy(() => loadResearchTabPanels().then((m) => ({ default: m.CapitalSignalsPanel })));
const NewsPanel = lazy(() => loadResearchTabPanels().then((m) => ({ default: m.NewsPanel })));
const CompanyExtrasPanel = lazy(() => loadResearchTabPanels().then((m) => ({ default: m.CompanyExtrasPanel })));
const PositionExtrasPanel = lazy(() => loadResearchTabPanels().then((m) => ({ default: m.PositionExtrasPanel })));
const EMPTY_BARS: KlineBar[] = [];

export const ResearchPage: React.FC<{
  state?: StateResponse;
  canTrade: boolean;
  sseConnected?: boolean;
  onOpenTrade: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = ({ state, canTrade, sseConnected, onOpenTrade, onSync }) => {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const params = useParams<{ symbol?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { privacy } = usePreferences();
  const {
    klineRange,
    klineExtendedHours,
    setKlineExtendedHours,
    klineCompare,
    klineSettings,
  } = useKlinePreferences();
  const { editMode } = useWorkspaceEditState();

  const positions = useMemo(() => state?.portfolio?.positions ?? [], [state?.portfolio]);
  const heldSymKey = positions.map((p) => p.symbol.toUpperCase()).join(',');
  const heldSymSet = useMemo(
    () => new Set(heldSymKey ? heldSymKey.split(',') : []),
    [heldSymKey]
  );
  const symbol = (params.symbol || positions[0]?.symbol || 'NVDA').toUpperCase();
  const heldPos = positions.find((p) => p.symbol.toUpperCase() === symbol);
  const { getPrefetchHandlers } = useSymbolPrefetch(Boolean(state?.portfolio || symbol), canTrade);

  const rawTabParam = searchParams.get('tab') as ResearchSection | null;
  const activeSection: ResearchSection =
    rawTabParam && RESEARCH_SECTIONS.includes(rawTabParam) ? rawTabParam : 'market';

  const [jumpInput, setJumpInput] = useState('');
  const [descExpanded, setDescExpanded] = useState(false);
  const [quoteDetailsOpen, setQuoteDetailsOpen] = useState(false);
  const [mobileFullDepth, setMobileFullDepth] = useState(false);
  const [dockTab, setDockTab] = useState<'book' | 'position' | 'valuation' | 'watchlist'>('book');
  const [railSource, setRailSource] = useState<'held' | 'watch'>('held');
  const {
    data: railWatchlist,
    isLoading: railWatchLoading,
    isError: railWatchError,
    error: railWatchErrObj,
    refetch: refetchRailWatch,
  } = useUSWatchlistQuery(dockTab === 'watchlist' && railSource === 'watch');

  const changeSection = useCallback(
    (next: ResearchSection) => {
      const p = new URLSearchParams(searchParams);
      if (next === 'market') p.delete('tab');
      else p.set('tab', next);
      setSearchParams(p, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  const handleSelectSymbol = useCallback(
    (sym: string) => {
      const s = sym.trim().toUpperCase();
      if (!s) return;
      setJumpInput('');
      setDescExpanded(false);
      const qs = activeSection !== 'market' ? `?tab=${activeSection}` : '';
      navigate(`/research/${encodeURIComponent(s)}${qs}`);
    },
    [activeSection, navigate]
  );

  const handleToggleExtendedHours = useCallback(() => {
    setKlineExtendedHours(!klineExtendedHours);
  }, [klineExtendedHours, setKlineExtendedHours]);

  const handlePrefetchKlineRange = useCallback(
    (nextRange: KlineRange) => {
      prefetchSymbolKlineRange(qc, symbol, nextRange, klineExtendedHours, state?.is_demo);
    },
    [qc, symbol, klineExtendedHours, state?.is_demo]
  );

  // Obsidian Pro keyboard synergy: `[` and `]` step smoothly through held positions without leaving Research.
  // Keep symbol order in a ref so live SSE price ticks never detach/re-attach the window keydown listener.
  const heldOrderRef = useRef<string[]>([]);
  heldOrderRef.current = positions.map((p) => p.symbol.toUpperCase());
  const hasMultipleHeld = positions.length >= 2;
  useEffect(() => {
    if (!hasMultipleHeld) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || hasOpenOverlay()) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (e.key !== '[' && e.key !== ']') return;
      const syms = heldOrderRef.current;
      if (syms.length < 2) return;
      const curIdx = syms.indexOf(symbol);
      const nextIdx =
        e.key === ']'
          ? curIdx === -1 ? 0 : (curIdx + 1) % syms.length
          : curIdx === -1 ? syms.length - 1 : (curIdx - 1 + syms.length) % syms.length;
      e.preventDefault();
      handleSelectSymbol(syms[nextIdx]);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasMultipleHeld, symbol, handleSelectSymbol]);

  const ktype = KLINE_RANGE_MAP[klineRange].ktype;
  const isIntraday = isIntradayKlineRange(klineRange);
  const sseLive = Boolean(
    state && !state.is_demo && (sseConnected !== undefined ? sseConnected : (state.status?.sse_clients ?? 0) > 0)
  );
  const sortedHeldRailItems = useMemo(() => {
    if (dockTab !== 'watchlist') return [];
    return [...positions]
      .sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0))
      .map((p) => ({
        symbol: p.symbol,
        name: p.cn_name || p.description || '',
        isEtf: p.asset_type === 'ETF',
        price: p.last_price,
        dayPct: p.day_change_pct,
        sub: p.weight != null ? `权重 ${p.weight.toFixed(1)}%` : undefined,
      }));
  }, [dockTab, positions]);

  const watchRailItems = useMemo(
    () =>
      (railWatchlist?.items ?? []).map((it) => ({
        symbol: it.symbol,
        name: it.name || '',
        isEtf: false,
        price: it.last_price,
        dayPct: it.day_chg_pct,
        sub: it.in_portfolio ? '持仓中' : undefined,
      })),
    [railWatchlist?.items]
  );

  const marketSession = state?.status?.market_session;
  const isOffMarket = marketSession === 'closed' || marketSession === 'holiday';
  const activeCompare = klineCompare && klineCompare !== symbol ? klineCompare : '';
  const klineExtended = isIntraday && klineExtendedHours;
  const klineEnabled = Boolean(symbol) && (activeSection === 'market' || editMode);

  // Two-stage progressive K-line loading:
  // Stage 1 fetches recent ~1.4Y daily (360) or ~3Y weekly (160) bars for instant paint;
  // Stage 2 seamlessly backfills full IPO-to-date history on idle, left pan, or 5Y/全景 zoom.
  const stage1Num = ktype === 2 ? 360 : ktype === 3 ? 160 : 0;
  const klineWindowKey = `${symbol}:${ktype}:${klineExtended ? '1' : '0'}`;
  const [fullHistoryKey, setFullHistoryKey] = useState<string>('');
  const fullHistoryRequested = stage1Num > 0 && fullHistoryKey === klineWindowKey;

  const requestFullHistory = useCallback(() => {
    if (stage1Num > 0) {
      setFullHistoryKey(klineWindowKey);
    }
  }, [stage1Num, klineWindowKey]);

  const {
    data: overview,
    isLoading: ovLoading,
    isError: ovError,
    error: ovErrObj,
    refetch: refetchOverview,
  } = useResearchOverviewQuery(symbol, Boolean(symbol), isOffMarket);

  const q = overview?.quote;
  const fund = overview?.fund;

  const isETF = useMemo(() => {
    return (
      Boolean(overview?.is_etf) ||
      (fund?.holdings && fund.holdings.length > 0) ||
      heldPos?.asset_type === 'ETF' ||
      Boolean(fund?.style) ||
      Boolean(fund?.aum) ||
      symbol === 'VOO' ||
      symbol === 'SCHD' ||
      symbol === 'QQQ' ||
      symbol === 'SPY'
    );
  }, [overview?.is_etf, fund?.holdings, fund?.style, fund?.aum, heldPos?.asset_type, symbol]);

  // Stage 2: Full historical K-lines (num=0 -> complete IPO-to-date history seamlessly merged)
  const {
    data: fullKlinesData,
    isLoading: fullKlineLoading,
    isPlaceholderData: fullKlinesPlaceholder,
    refetch: refetchFullKlines,
  } = useKlinesQuery(
    symbol,
    ktype,
    klineEnabled && fullHistoryRequested,
    klineExtended,
    0,
    '',
    sseLive,
    isOffMarket
  );

  const hasFullKlines = stage1Num > 0 && Boolean(fullKlinesData?.bars?.length);

  // Stage 1: Instant recent K-line slice — automatically paused once full Stage-2 history is loaded
  const {
    data: stage1KlinesData,
    isLoading: stage1KlineLoading,
    isPlaceholderData: stage1KlinesPlaceholder,
    isError: klineError,
    error: klineErrObj,
    refetch: refetchStage1Klines,
  } = useKlinesQuery(
    symbol,
    ktype,
    klineEnabled && !hasFullKlines,
    klineExtended,
    stage1Num,
    '',
    sseLive,
    isOffMarket
  );

  const klineLoading = stage1KlineLoading || (!stage1KlinesData && fullKlineLoading);
  const refetchKlines = hasFullKlines ? refetchFullKlines : refetchStage1Klines;

  const stage1BarCount = stage1KlinesData?.bars?.length ?? 0;
  const stage1MayHaveMore = stage1Num > 0 && stage1BarCount >= stage1Num;

  // Automatically backfill full historical depth once Stage 1 paints and browser is idle
  // (skipped automatically on metered/save-data connections; still triggers immediately on left-pan or 5Y/全景 zoom).
  useEffect(() => {
    if (!klineEnabled || !stage1MayHaveMore || fullHistoryRequested || isConstrainedNetwork()) return;
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(() => setFullHistoryKey(klineWindowKey), { timeout: 2400 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => setFullHistoryKey(klineWindowKey), 1500);
    return () => window.clearTimeout(timer);
  }, [klineEnabled, stage1MayHaveMore, fullHistoryRequested, klineWindowKey]);

  const useFullKlines =
    stage1Num > 0 && fullKlinesData && (fullKlinesData.bars?.length ?? 0) >= stage1BarCount;
  const klinesData = useFullKlines ? fullKlinesData : stage1KlinesData;
  const klinesIsPlaceholder = Boolean(useFullKlines ? fullKlinesPlaceholder : stage1KlinesPlaceholder);
  const hasMoreHistory = stage1MayHaveMore && !fullKlinesData;

  // Idle-warm the complementary primary timeframe (day <-> intraday) for the active symbol
  // so toggling between 日K and 分时图 responds in 0ms without a network roundtrip.
  const hasActiveBars = Boolean(klinesData?.bars?.length);
  useEffect(() => {
    if (!klineEnabled || !hasActiveBars || isConstrainedNetwork()) return;
    const companionRange: KlineRange | null =
      klineRange === 'day' ? 'intraday' : isIntraday ? 'day' : null;
    if (!companionRange) return;
    const timer = window.setTimeout(() => {
      prefetchSymbolKlineRange(qc, symbol, companionRange, klineExtendedHours, state?.is_demo);
    }, 750);
    return () => window.clearTimeout(timer);
  }, [klineEnabled, hasActiveBars, klineRange, isIntraday, qc, symbol, klineExtendedHours, state?.is_demo]);

  // Optional benchmark overlay comparison (SPY / QQQ) aligned with active history depth
  const { data: compareKlinesData } = useKlinesQuery(
    activeCompare,
    ktype,
    Boolean(activeCompare) && (activeSection === 'market' || editMode),
    klineExtended,
    stage1Num > 0 && !fullKlinesData ? stage1Num : 0,
    '',
    sseLive,
    isOffMarket
  );
  const {
    data: bookData,
    isLoading: bookLoading,
    isError: bookError,
    error: bookErrObj,
    refetch: refetchBook,
  } = useResearchOrderBookQuery(
    symbol,
    Boolean(symbol) && ((activeSection === 'market' && dockTab === 'book') || editMode),
    isOffMarket
  );
  const {
    data: execData,
    isLoading: execLoading,
    isError: execError,
    error: execErrObj,
    refetch: refetchExec,
  } = useResearchExecutionsQuery(
    symbol,
    Boolean(symbol) && (activeSection === 'market' || activeSection === 'position' || editMode)
  );
  const { data: ordersData } = useTradeOrdersQuery(
    14,
    Boolean(symbol) && canTrade && klineSettings.orders && activeSection === 'market'
  );
  const { data: alertsData } = useAlertsQuery(
    Boolean(symbol) && klineSettings.alerts && activeSection === 'market'
  );
  const {
    data: finData,
    isLoading: finLoading,
    isError: finError,
    error: finErrObj,
    refetch: refetchFin,
  } = useResearchFinancialsQuery(
    symbol,
    !ovLoading &&
      !isETF &&
      (activeSection === 'fundamentals' ||
        editMode ||
        (activeSection === 'market' && klineSettings.events && Boolean(klinesData)))
  );

  const symbolActiveOrders = useMemo(
    () =>
      (ordersData?.orders ?? []).filter(
        (o) => o.symbol.toUpperCase() === symbol && ACTIVE_ORDER_STATUSES.has(o.status)
      ),
    [ordersData?.orders, symbol]
  );

  const symbolPriceAlerts = useMemo(
    () =>
      (alertsData?.rules ?? []).filter(
        (r) =>
          r.enabled &&
          r.symbol.toUpperCase() === symbol &&
          (r.kind === 'PRICE_ABOVE' || r.kind === 'PRICE_BELOW')
      ),
    [alertsData?.rules, symbol]
  );

  const corporateEvents = useMemo<KlineCorporateEvent[]>(() => {
    const evs: KlineCorporateEvent[] = [];
    for (const d of fund?.div_history ?? []) {
      if (d.ex) {
        evs.push({
          date: d.ex.slice(0, 10),
          kind: 'dividend',
          label: `除息 $${d.ps.toFixed(2)}`,
        });
      }
    }
    for (const sp of fund?.splits ?? []) {
      if (sp.ex) {
        evs.push({
          date: sp.ex.slice(0, 10),
          kind: 'split',
          label: `拆股 ${sp.rate}`,
        });
      }
    }
    for (const er of finData?.estimates?.historical ?? []) {
      if (er.date) {
        const surp = Number.isFinite(er.surprise) ? ` (${er.surprise >= 0 ? '+' : ''}${er.surprise.toFixed(1)}%)` : '';
        evs.push({
          date: er.date.slice(0, 10),
          kind: 'earnings',
          label: `财报 EPS ${er.eps_act.toFixed(2)}${surp}`,
        });
      }
    }
    return evs;
  }, [fund?.div_history, fund?.splits, finData?.estimates?.historical]);
  const {
    data: smartData,
    isLoading: smartLoading,
    isError: smartError,
    error: smartErrObj,
    refetch: refetchSmart,
  } = useResearchSmartMoneyQuery(
    symbol,
    activeSection === 'capital' || editMode
  );
  const {
    data: sigData,
    isLoading: sigLoading,
    isError: sigError,
    error: sigErrObj,
    refetch: refetchSig,
  } = useResearchSignalsQuery(
    symbol,
    activeSection === 'capital' || activeSection === 'company' || editMode
  );
  const {
    data: newsData,
    isLoading: newsLoading,
    isError: newsError,
    error: newsErrObj,
    refetch: refetchNews,
  } = useResearchNewsQuery(
    symbol,
    activeSection === 'news' || editMode
  );

  const dailyFallbackBars = ktype === 2 ? klinesData?.bars ?? [] : [];
  const klineLastClose =
    dailyFallbackBars.length > 0 ? dailyFallbackBars[dailyFallbackBars.length - 1].c : null;
  const klinePrevClose =
    dailyFallbackBars.length > 1 ? dailyFallbackBars[dailyFallbackBars.length - 2].c : null;
  const lastPx = q?.last ?? heldPos?.last_price ?? klineLastClose ?? null;
  const prevPx = q?.prev_close ?? heldPos?.prev_close ?? klinePrevClose ?? null;
  const dayPct = lastPx && prevPx && prevPx > 0 ? ((lastPx / prevPx) - 1) * 100 : heldPos?.day_change_pct ?? null;

  const w52L = Number(fund?.w52l || 0);
  const w52H = Number(fund?.w52h || 0);
  const w52Pct = w52H > w52L && lastPx ? Math.max(0, Math.min(100, ((lastPx - w52L) / (w52H - w52L)) * 100)) : null;

  // Multi-period momentum (prefer overview.fund, fallback to heldPos.momentum)
  const momentumItems = useMemo(() => {
    const pairs: Array<{ label: string; val?: number }> = [
      { label: '5D', val: (fund?.chg_5d as number | undefined) ?? heldPos?.momentum?.['5d'] },
      { label: '20D', val: (fund?.chg_20d as number | undefined) ?? heldPos?.momentum?.['20d'] },
      { label: '60D', val: (fund?.chg_60d as number | undefined) ?? heldPos?.momentum?.['60d'] },
      { label: 'YTD', val: (fund?.chg_ytd as number | undefined) ?? heldPos?.momentum?.['ytd'] },
      { label: '1Y', val: (fund?.chg_1y as number | undefined) ?? heldPos?.momentum?.['1y'] },
    ];
    return pairs.filter((p) => p.val !== undefined && Number.isFinite(p.val)) as Array<{ label: string; val: number }>;
  }, [fund, heldPos?.momentum]);

  // Order book microstructure metrics (Bid/Ask imbalance, NBBO spread, max depth volume)
  const bookMetrics = useMemo(() => {
    const bids = bookData?.bids?.slice(0, 10) ?? [];
    const asks = bookData?.asks?.slice(0, 10) ?? [];
    if (bids.length === 0 && asks.length === 0) return null;
    const totalBidVol = bids.reduce((acc, b) => acc + (b.volume || 0), 0);
    const totalAskVol = asks.reduce((acc, a) => acc + (a.volume || 0), 0);
    const totalVol = totalBidVol + totalAskVol;
    const bidRatioPct = totalVol > 0 ? (totalBidVol / totalVol) * 100 : 50;
    const maxVol = Math.max(1, ...bids.map((b) => b.volume || 0), ...asks.map((a) => a.volume || 0));
    const bestBid = bids[0]?.price ?? 0;
    const bestAsk = asks[0]?.price ?? 0;
    const spread = bestBid > 0 && bestAsk >= bestBid ? bestAsk - bestBid : null;
    const mid = bestBid > 0 && bestAsk >= bestBid ? (bestBid + bestAsk) / 2 : null;
    const spreadBps = spread !== null && mid && mid > 0 ? (spread / mid) * 10000 : null;
    return {
      bids,
      asks,
      totalBidVol,
      totalAskVol,
      bidRatioPct,
      askRatioPct: 100 - bidRatioPct,
      maxVol,
      bestBid,
      bestAsk,
      spread,
      spreadBps,
    };
  }, [bookData]);

  // Section-driven widget filtering (WorkspaceGrid bypasses this in Layout Edit Mode!)
  const filterWidget = (widget: WidgetInstance): boolean => {
    if (activeSection === 'market') {
      return (
        widget.type === 'research_chart' ||
        widget.type === 'research_orderbook' ||
        widget.type.startsWith('custom_')
      );
    }
    if (activeSection === 'fundamentals' || activeSection === 'capital' || activeSection === 'news') {
      return widget.type === 'research_analysis';
    }
    if (activeSection === 'company') {
      return widget.type === 'research_profile' || widget.type === 'research_analysis';
    }
    if (activeSection === 'position') {
      return widget.type === 'research_position' || widget.type === 'research_analysis';
    }
    return true;
  };

  // Expand focused cards cleanly to full 12-col width when viewed inside their dedicated tab
  const resolveWidgetSpan = (widget: WidgetInstance): WidgetSpan => {
    if (activeSection === 'company' && widget.type === 'research_profile') return 12;
    if (activeSection === 'position' && widget.type === 'research_position') return 12;
    if (widget.type === 'research_analysis') return 12;
    return widget.span;
  };

  const renderWidget = (widget: WidgetInstance): React.ReactNode => {
    if (widget.type.startsWith('custom_')) {
      return (
        <LazyCustomWidget
          page="research"
          widget={widget}
          state={state}
          canTrade={canTrade}
          onOpenTrade={onOpenTrade}
          onSync={onSync}
        />
      );
    }

    switch (widget.type) {
      case 'research_chart': {
        const klineH = resolveWidgetChartHeight(widget, { sm: 250, md: 320, lg: 385, xl: 490, auto: 372 });
        const mcapVal = isETF ? fund?.aum : fund?.mcap || fund?.mv;
        const peVal = overview?.valuation?.current ?? (fund?.pe ? Number(fund.pe) : null);
        const divyVal = fund?.divy ? Number(fund.divy) : heldPos?.dividend_yield ?? null;

        const coreQuoteStats: Array<{ label: string; value: string }> = [
          ...(fund?.open !== undefined ? [{ label: '今开', value: fmtPrice(Number(fund.open)) }] : []),
          ...(fund?.high !== undefined ? [{ label: '最高', value: fmtPrice(Number(fund.high)) }] : []),
          ...(fund?.low !== undefined ? [{ label: '最低', value: fmtPrice(Number(fund.low)) }] : []),
          ...(fund?.vol !== undefined ? [{ label: '成交量', value: fmtShareCount(Number(fund.vol)) }] : []),
          ...(fund?.turnover ? [{ label: '成交额', value: fmtCompactMoney(Number(fund.turnover), false) }] : []),
          ...(fund?.tr ? [{ label: '换手率', value: `${Number(fund.tr).toFixed(2)}%` }] : []),
        ];

        const extraQuoteStats: Array<{ label: string; value: string }> = [
          ...(fund?.amp !== undefined ? [{ label: '振幅', value: `${Number(fund.amp).toFixed(2)}%` }] : []),
          ...(fund?.vr ? [{ label: '量比', value: Number(fund.vr).toFixed(2) }] : []),
          ...(fund?.pb ? [{ label: '市净率 PB', value: Number(fund.pb).toFixed(2) }] : []),
          ...(mcapVal ? [{ label: isETF ? '基金规模' : '总市值', value: fmtCompactMoney(Number(mcapVal), false) }] : []),
          ...(!isETF && peVal && Number.isFinite(peVal) && peVal > 0
            ? [{ label: 'PE (TTM)', value: `${peVal.toFixed(1)}x` }]
            : isETF && (fund?.style || fund?.style_size)
            ? [
                {
                  label: '投资风格',
                  value:
                    fund?.style_size && fund?.style_tone
                      ? `${fund.style_size}·${fund.style_tone}`
                      : String(fund?.style || ''),
                },
              ]
            : []),
          ...(divyVal !== null && Number.isFinite(divyVal) && divyVal > 0
            ? [{ label: '股息率', value: `${divyVal.toFixed(2)}%` }]
            : []),
        ];

        const hasQuoteSummary =
          coreQuoteStats.length > 0 || extraQuoteStats.length > 0 || momentumItems.length > 0 || w52Pct !== null;

        return (
          <Card>
            {/* Chart FIRST — immediately visible above the fold on mobile & desktop */}
            {klineError && !(klinesData?.bars?.length) ? (
              <QueryErrorPanel
                title={`${symbol} K 线行情加载失败`}
                error={klineErrObj}
                onRetry={() => void refetchKlines()}
              />
            ) : (
            <KlineChart
              title={widget.title || '交互 K 线与盘中动量'}
              subtitle={widget.subtitle}
              symbol={symbol}
              bars={klinesData?.bars ?? EMPTY_BARS}
              source={klinesData?.source}
              prevClose={prevPx}
              avgCost={heldPos?.avg_cost ?? null}
              hifoNextCost={execData?.hifo_next_cost ?? heldPos?.hifo_next_cost ?? null}
              analystTargetAvg={overview?.analyst?.avg ?? null}
              executions={execData?.markers}
              activeOrders={symbolActiveOrders}
              priceAlerts={symbolPriceAlerts}
              corporateEvents={corporateEvents}
              compareBars={compareKlinesData?.bars}
              loading={klineLoading}
              isPlaceholderData={klinesIsPlaceholder}
              extendedHours={klineExtendedHours}
              onToggleExtendedHours={handleToggleExtendedHours}
              hasMoreHistory={hasMoreHistory}
              onRequestFullHistory={requestFullHistory}
              onPrefetchRange={handlePrefetchKlineRange}
              mainHeight={klineH}
              timezone={state?.server?.display_tz || 'Asia/Shanghai'}
            />
            )}

            {/* Cleanly organized Robinhood-style Key Stats & Momentum BELOW the chart */}
            {hasQuoteSummary && (
              <div className="mt-4 pt-4 space-y-3.5" style={{ borderTop: '1px solid var(--border)' }}>
                {momentumItems.length > 0 && (
                  <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
                    <span className="eyebrow shrink-0 pr-1">区间涨幅</span>
                    {momentumItems.map((m) => (
                      <span
                        key={m.label}
                        className="num shrink-0 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold"
                        style={{
                          backgroundColor: directionBg(m.val),
                          color: directionColor(m.val),
                        }}
                      >
                        <span className="opacity-80">{m.label}</span>
                        <span>{fmtPct(m.val)}</span>
                      </span>
                    ))}
                  </div>
                )}

                {coreQuoteStats.length > 0 && (
                  <div
                    className="grid grid-cols-3 lg:grid-cols-6 rounded-xl overflow-hidden num"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      boxShadow: 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    {coreQuoteStats.map((st, idx) => (
                      <div
                        key={st.label}
                        className={`px-3 py-2 ${idx >= 3 ? 'border-t lg:border-t-0' : ''} ${
                          idx % 3 !== 0 ? 'border-l' : idx > 0 ? 'lg:border-l' : ''
                        }`}
                      >
                        <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                          {st.label}
                        </div>
                        <div className="text-[13.5px] md:text-[14px] font-semibold tracking-tight mt-0.5 truncate">{st.value}</div>
                      </div>
                    ))}
                  </div>
                )}

                {(extraQuoteStats.length > 0 || w52Pct !== null) && (
                  <div className={extraQuoteStats.length === 0 ? 'space-y-3 sm:hidden' : 'space-y-3'}>
                    <button
                      type="button"
                      onClick={() => setQuoteDetailsOpen((v) => !v)}
                      className="press inline-flex items-center gap-1.5 h-8 rounded-full px-3.5 text-xs font-semibold cursor-pointer bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text)] transition-colors"
                      style={{
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      {quoteDetailsOpen ? (
                        <>
                          收起更多指标 <ChevronUp className="h-3.5 w-3.5" />
                        </>
                      ) : (
                        <>
                          {w52Pct !== null ? '展开更多指标与 52W 区间' : '展开更多指标'} <ChevronDown className="h-3.5 w-3.5" />
                        </>
                      )}
                    </button>

                    {quoteDetailsOpen && (
                      <div className="space-y-2.5 anim-fade">
                        {extraQuoteStats.length > 0 && (
                          <div
                            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 rounded-xl overflow-hidden num"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              boxShadow: 'inset 0 0 0 1px var(--border)',
                            }}
                          >
                            {extraQuoteStats.map((st, idx) => (
                              <div
                                key={st.label}
                                className={`px-3 py-2 ${
                                  idx >= 3
                                    ? 'border-t lg:border-t-0'
                                    : idx === 2
                                    ? 'border-t sm:border-t-0'
                                    : ''
                                } ${
                                  idx % 2 === 1 ? 'border-l' : ''
                                } ${idx % 3 === 0 ? 'sm:border-l-0' : 'sm:border-l'} ${
                                  idx > 0 ? 'lg:border-l' : ''
                                }`}
                              >
                                <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                                  {st.label}
                                </div>
                                <div className="text-[13.5px] md:text-[14px] font-semibold tracking-tight mt-0.5 truncate">
                                  {st.value}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                        {w52Pct !== null && (
                          <div
                            className="sm:hidden rounded-2xl px-4 py-3 text-xs"
                            style={{ backgroundColor: 'var(--surface-subtle)' }}
                          >
                            <div className="flex justify-between num mb-2" style={{ color: 'var(--text-muted)' }}>
                              <span>52W 最低 {fmtPrice(w52L)}</span>
                              <span>最高 {fmtPrice(w52H)}</span>
                            </div>
                            <div className="h-2 rounded-full relative" style={{ backgroundColor: 'var(--surface-inset)' }}>
                              <div
                                className="h-full rounded-full"
                                style={{ width: `${w52Pct}%`, backgroundColor: 'var(--accent)' }}
                              />
                              <span
                                className="absolute top-1/2 -translate-y-1/2 h-3 w-3 rounded-full shadow-sm"
                                style={{
                                  left: `calc(${w52Pct}% - 6px)`,
                                  backgroundColor: 'var(--text)',
                                  border: '2px solid var(--surface-raised)',
                                }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </Card>
        );
      }

      case 'research_orderbook': {
        const dockTitle =
          dockTab === 'book'
            ? widget.title || '实时十档盘口 / NBBO 深度阶梯'
            : dockTab === 'position'
            ? `${symbol} 持仓与 HIFO`
            : dockTab === 'watchlist'
            ? '持仓与自选标的轨'
            : `${symbol} 估值与动量快照`;
        const dockSubtitle =
          dockTab === 'book'
            ? widget.subtitle || '点击买/卖档位带入限价单'
            : dockTab === 'position'
            ? '跨券商持仓成本与首抵税批'
            : dockTab === 'watchlist'
            ? '单击即切标的，键盘 [ / ] 快速上下翻阅'
            : '关键估值指标、分析师目标价与区间表现';
        const mcapVal = isETF ? fund?.aum : fund?.mcap || fund?.mv;
        const peVal = overview?.valuation?.current ?? (fund?.pe ? Number(fund.pe) : null);
        const divyVal = fund?.divy ? Number(fund.divy) : heldPos?.dividend_yield ?? null;
        const targetAvg = overview?.analyst?.avg ?? null;
        const upsidePct =
          targetAvg && lastPx && lastPx > 0 ? ((targetAvg - lastPx) / lastPx) * 100 : null;
        const hifoNext = execData?.hifo_next_cost ?? heldPos?.hifo_next_cost ?? null;

        return (
          <Card
            title={dockTitle}
            subtitle={dockSubtitle}
            headerDivider
            action={
              <SegmentedControl<'book' | 'position' | 'valuation' | 'watchlist'>
                size="xs"
                ariaLabel="投研侧栏切换"
                value={dockTab}
                onChange={setDockTab}
                options={[
                  { value: 'book', label: '盘口' },
                  { value: 'position', label: '持仓', badge: heldPos ? fmtQty(heldPos.quantity, privacy) : undefined },
                  { value: 'valuation', label: '估值' },
                  { value: 'watchlist', label: '标的轨' },
                ]}
              />
            }
          >
            {dockTab === 'book' ? (
              bookError && !bookData ? (
                <QueryErrorPanel title="盘口报价加载失败" error={bookErrObj} onRetry={() => void refetchBook()} compact />
              ) : bookLoading && !bookData ? (
                <Skeleton className="h-52" />
              ) : !bookMetrics ? (
                <EmptyState compact title="当前暂无盘口报价" />
              ) : (
                <div className="space-y-3 text-xs">
                  {/* Imbalance & Spread Compact Strip */}
                  <div className="space-y-2 pb-2.5" style={{ borderBottom: '1px solid var(--border)' }}>
                    <div className="flex items-center justify-between gap-2 num text-xs">
                      <span style={{ color: 'var(--text-secondary)' }}>
                        价差：
                        <strong className="font-semibold" style={{ color: 'var(--text)' }}>
                          {bookMetrics.spread !== null ? fmtPrice(bookMetrics.spread) : '—'}
                        </strong>
                        {bookMetrics.spreadBps !== null ? ` (${bookMetrics.spreadBps.toFixed(1)} bps)` : ''}
                      </span>
                      <Badge tone="neutral">{bookData?.source || 'NBBO'}</Badge>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex justify-between num text-[11.5px] font-semibold">
                        <span style={{ color: 'var(--market-up)' }}>
                          买 {bookMetrics.bidRatioPct.toFixed(0)}% ({fmtInt(bookMetrics.totalBidVol)})
                        </span>
                        <span style={{ color: 'var(--market-down)' }}>
                          卖 {bookMetrics.askRatioPct.toFixed(0)}% ({fmtInt(bookMetrics.totalAskVol)})
                        </span>
                      </div>
                      <div
                        className="h-2 rounded-full overflow-hidden flex gap-0.5"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <div
                          className="h-full rounded-l-full transition-all"
                          style={{ width: `${bookMetrics.bidRatioPct}%`, backgroundColor: 'var(--market-up)' }}
                        />
                        <div
                          className="h-full flex-1 rounded-r-full transition-all"
                          style={{ backgroundColor: 'var(--market-down)' }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Column Headers */}
                  <div className="grid grid-cols-2 gap-2 px-0.5 text-[11px] font-semibold">
                    <span style={{ color: 'var(--market-up)' }}>买盘 BID</span>
                    <span className="text-right" style={{ color: 'var(--market-down)' }}>
                      卖盘 ASK
                    </span>
                  </div>

                  {/* Interactive Depth Ladder */}
                  <div className="grid grid-cols-2 gap-1.5">
                    <div className="space-y-1">
                      {bookMetrics.bids.map((b, i) => {
                        const depthPct = Math.min(100, Math.max(8, (b.volume / bookMetrics.maxVol) * 100));
                        return (
                          <button
                            key={`bid-${i}`}
                            type="button"
                            disabled={!canTrade}
                            onClick={() => onOpenTrade({ symbol, side: 'BUY', order_type: 'LIMIT', price: b.price })}
                            className={`press relative overflow-hidden w-full min-h-[30px] md:min-h-[32px] items-center justify-between gap-1 rounded-lg px-2 py-1 num text-[11.5px] cursor-pointer hover:brightness-110 disabled:cursor-default ${
                              i >= 5 && !mobileFullDepth ? 'hidden md:flex' : 'flex'
                            }`}
                            style={{ backgroundColor: 'var(--surface-subtle)' }}
                          >
                            <div
                              className="absolute inset-y-0 right-0 pointer-events-none rounded-l-md"
                              style={{ width: `${depthPct}%`, backgroundColor: 'var(--market-up-soft)' }}
                            />
                            <span className="relative z-10 font-semibold" style={{ color: 'var(--market-up)' }}>
                              {fmtPrice(b.price)}
                            </span>
                            <span className="relative z-10 truncate" style={{ color: 'var(--text-secondary)' }}>
                              {fmtInt(b.volume)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="space-y-1">
                      {bookMetrics.asks.map((a, i) => {
                        const depthPct = Math.min(100, Math.max(8, (a.volume / bookMetrics.maxVol) * 100));
                        return (
                          <button
                            key={`ask-${i}`}
                            type="button"
                            disabled={!canTrade}
                            onClick={() => onOpenTrade({ symbol, side: 'SELL', order_type: 'LIMIT', price: a.price })}
                            className={`press relative overflow-hidden w-full min-h-[30px] md:min-h-[32px] items-center justify-between gap-1 rounded-lg px-2 py-1 num text-[11.5px] cursor-pointer hover:brightness-110 disabled:cursor-default ${
                              i >= 5 && !mobileFullDepth ? 'hidden md:flex' : 'flex'
                            }`}
                            style={{ backgroundColor: 'var(--surface-subtle)' }}
                          >
                            <div
                              className="absolute inset-y-0 left-0 pointer-events-none rounded-r-md"
                              style={{ width: `${depthPct}%`, backgroundColor: 'var(--market-down-soft)' }}
                            />
                            <span className="relative z-10 font-semibold" style={{ color: 'var(--market-down)' }}>
                              {fmtPrice(a.price)}
                            </span>
                            <span className="relative z-10 truncate" style={{ color: 'var(--text-secondary)' }}>
                              {fmtInt(a.volume)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  {(bookMetrics.bids.length > 5 || bookMetrics.asks.length > 5) && (
                    <button
                      type="button"
                      onClick={() => setMobileFullDepth((v) => !v)}
                      className="md:hidden press w-full h-8 rounded-full text-[11.5px] font-semibold cursor-pointer"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        color: 'var(--text-secondary)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      {mobileFullDepth ? '收起至五档盘口' : '展开全部十档盘口'}
                    </button>
                  )}
                </div>
              )
            ) : dockTab === 'position' ? (
              !heldPos ? (
                <EmptyState
                  compact
                  icon={<Briefcase className="h-5 w-5" />}
                  title={`暂未持有 ${symbol}`}
                  description="建仓后可在此实时查看成本价、浮盈与 HIFO 首抵税批。"
                  action={
                    canTrade ? (
                      <Button
                        variant="market-buy"
                        size="sm"
                        className="rounded-full px-4"
                        onClick={() => onOpenTrade({ symbol, side: 'BUY', price: lastPx ?? undefined })}
                      >
                        买入 {symbol}
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-2.5 num">
                    <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>持有数量</div>
                      <div className="text-[15px] font-bold mt-0.5">{fmtQty(heldPos.quantity, privacy)} 股</div>
                    </div>
                    <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>持仓市值</div>
                      <div className="text-[15px] font-bold mt-0.5">{fmtMoney(heldPos.market_value, privacy)}</div>
                    </div>
                    <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>综合成本</div>
                      <div className="text-[15px] font-semibold mt-0.5">{fmtPrice(heldPos.avg_cost, privacy)}</div>
                    </div>
                    <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>HIFO 首抵成本</div>
                      <div className="text-[15px] font-semibold mt-0.5" style={{ color: 'var(--status-warning)' }}>
                        {hifoNext !== null ? fmtPrice(hifoNext, privacy) : '—'}
                      </div>
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3 flex items-center justify-between gap-2 num"
                    style={{
                      backgroundColor: directionBg(heldPos.unrealized_pl),
                    }}
                  >
                    <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      未实现浮盈 ({heldPos.weight !== null ? `权重 ${heldPos.weight.toFixed(1)}%` : '—'})
                    </span>
                    <span className="text-[14px] font-bold" style={{ color: directionColor(heldPos.unrealized_pl) }}>
                      {fmtMoney(heldPos.unrealized_pl, privacy, true)} ({fmtPct(heldPos.unrealized_pct)})
                    </span>
                  </div>

                  {heldPos.lots.length > 0 && (
                    <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                      {heldPos.lots.map((lot) => (
                        <div
                          key={lot.account_id}
                          className="py-2 flex items-center justify-between gap-2 num"
                          style={{ borderColor: 'var(--border)' }}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Badge tone={lot.broker === 'ibkr' ? 'info' : 'neutral'}>
                              {(lot.broker || 'schwab').toUpperCase()}
                            </Badge>
                            <span className="truncate font-medium">{lot.account}</span>
                          </div>
                          <span className="shrink-0 font-semibold">
                            {fmtQty(lot.quantity, privacy)} 股 · {fmtPrice(lot.avg_cost, privacy)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <Button variant="ghost" size="xs" block onClick={() => changeSection('position')}>
                    查看完整 HIFO 税批与成交明细 →
                  </Button>
                </div>
              )
            ) : dockTab === 'valuation' ? (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2.5 num">
                  <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {isETF ? '基金规模 (AUM)' : '总市值'}
                    </div>
                    <div className="text-[14.5px] font-semibold mt-0.5">
                      {mcapVal ? fmtCompactMoney(Number(mcapVal), false) : '—'}
                    </div>
                  </div>
                  <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {isETF ? '投资风格' : 'PE (TTM) / PB'}
                    </div>
                    <div className="text-[14.5px] font-semibold mt-0.5 truncate">
                      {isETF
                        ? fund?.style || '—'
                        : `${peVal && Number.isFinite(peVal) && peVal > 0 ? `${peVal.toFixed(1)}x` : '—'}${
                            fund?.pb ? ` / ${Number(fund.pb).toFixed(1)}` : ''
                          }`}
                    </div>
                  </div>
                  <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>股息率</div>
                    <div className="text-[14.5px] font-semibold mt-0.5" style={{ color: 'var(--accent)' }}>
                      {divyVal !== null && Number.isFinite(divyVal) && divyVal > 0 ? `${divyVal.toFixed(2)}%` : '—'}
                    </div>
                  </div>
                  <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>分析师均价</div>
                    <div className="text-[14.5px] font-semibold mt-0.5">
                      {targetAvg ? fmtPrice(targetAvg) : '—'}
                      {upsidePct !== null && (
                        <span className="ml-1 text-[11px]" style={{ color: directionColor(upsidePct) }}>
                          {fmtPct(upsidePct)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {w52Pct !== null && (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex justify-between num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      <span>52W 低 {fmtPrice(w52L)}</span>
                      <span className="font-semibold" style={{ color: 'var(--text)' }}>
                        当前分位 {w52Pct.toFixed(0)}%
                      </span>
                      <span>高 {fmtPrice(w52H)}</span>
                    </div>
                    <ProgressBar value={w52Pct} height="xs" />
                  </div>
                )}

                {momentumItems.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="eyebrow">多周期动量</div>
                    <div className="grid grid-cols-2 gap-1.5 num">
                      {momentumItems.slice(0, 6).map((m) => (
                        <div
                          key={m.label}
                          className="flex items-center justify-between rounded-lg px-2.5 py-1.5"
                          style={{ backgroundColor: 'var(--surface-subtle)' }}
                        >
                          <span style={{ color: 'var(--text-muted)' }}>{m.label}</span>
                          <span className="font-semibold" style={{ color: directionColor(m.val) }}>
                            {fmtPct(m.val)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <Button variant="ghost" size="xs" block onClick={() => changeSection('fundamentals')}>
                  查看完整{isETF ? ' ETF 穿透与持仓' : '财报与估值模型'} →
                </Button>
              </div>
            ) : dockTab === 'watchlist' ? (
              <div className="space-y-2.5" data-testid="research-watchlist-rail">
                <div className="flex items-center justify-between gap-2">
                  <SegmentedControl<'held' | 'watch'>
                    size="xs"
                    ariaLabel="标的轨来源"
                    value={railSource}
                    onChange={setRailSource}
                    options={[
                      { value: 'held', label: `我的持仓 (${positions.length})` },
                      { value: 'watch', label: '美股自选池' },
                    ]}
                  />
                  <span className="hidden sm:inline text-[11px]" style={{ color: 'var(--text-faint)' }}>
                    <kbd className="kbd">[</kbd> <kbd className="kbd">]</kbd>
                  </span>
                </div>

                {railSource === 'watch' && railWatchLoading ? (
                  <div className="space-y-2 py-1">
                    <Skeleton className="h-11" />
                    <Skeleton className="h-11" />
                    <Skeleton className="h-11" />
                  </div>
                ) : railSource === 'watch' && railWatchError ? (
                  <QueryErrorPanel
                    compact
                    title="美股自选池加载失败"
                    error={railWatchErrObj}
                    onRetry={() => void refetchRailWatch()}
                  />
                ) : (() => {
                  const railItems = railSource === 'held' ? sortedHeldRailItems : watchRailItems;

                  if (railItems.length === 0) {
                    return <EmptyState compact title={railSource === 'held' ? '暂无持仓标的' : '美股自选池暂无标的'} />;
                  }

                  return (
                    <div className="max-h-[420px] overflow-y-auto divide-y -mx-2">
                      {railItems.map((it) => {
                        const isCur = it.symbol.toUpperCase() === symbol;
                        return (
                          <button
                            key={it.symbol}
                            type="button"
                            {...(!isCur ? getPrefetchHandlers(it.symbol) : {})}
                            onClick={() => handleSelectSymbol(it.symbol)}
                            className="press row-hover w-full flex items-center justify-between gap-2.5 pl-3.5 pr-2.5 py-2 text-left cursor-pointer transition-colors"
                            style={{
                              backgroundColor: isCur ? 'var(--accent-soft)' : undefined,
                              boxShadow: isCur ? 'inset 3px 0 0 var(--accent)' : undefined,
                            }}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <TickerBadge symbol={it.symbol} isEtf={it.isEtf} size="xs" />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="num text-[13px] font-bold">{it.symbol}</span>
                                  {it.sub && (
                                    <span className="num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                      {it.sub}
                                    </span>
                                  )}
                                </div>
                                {it.name && (
                                  <div className="text-[11px] truncate max-w-[125px]" style={{ color: 'var(--text-muted)' }}>
                                    {it.name}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="num text-[12.5px] font-semibold">{fmtPrice(it.price)}</div>
                              <DeltaPill value={it.dayPct} text={fmtPct(it.dayPct)} pill={false} className="text-[11px]" />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            ) : null}
          </Card>
        );
      }

      case 'research_position':
        return (
          <Card
            title={widget.title || '我的持仓与 HIFO 税批成本'}
            subtitle={widget.subtitle}
            action={
              heldPos ? (
                <Badge tone="info">
                  <ShieldCheck className="h-3 w-3" /> 持有中
                </Badge>
              ) : (
                <Badge tone="neutral">未持有</Badge>
              )
            }
          >
            {!heldPos ? (
              <EmptyState
                icon={<Briefcase className="h-5 w-5" />}
                title={`当前账户未持有 ${symbol}`}
                description="买入建仓后，这里将展示你的跨券商聚合持仓、综合成本、HIFO 首抵批次与浮动盈亏。"
                action={
                  canTrade ? (
                    <Button
                      variant="market-buy"
                      size="md"
                      className="rounded-full px-5"
                      onClick={() => onOpenTrade({ symbol, side: 'BUY', price: lastPx ?? undefined })}
                    >
                      立即买入 {symbol}
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      持有数量
                    </div>
                    <div className="num font-semibold tracking-tight mt-1 text-[18px]">
                      {fmtQty(heldPos.quantity, privacy)} 股
                    </div>
                  </div>
                  <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      持仓市值
                    </div>
                    <div className="num font-semibold tracking-tight mt-1 text-[18px]">
                      {fmtMoney(heldPos.market_value, privacy)}
                    </div>
                  </div>
                  <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      组合权重
                    </div>
                    <div className="num font-semibold tracking-tight mt-1 text-[18px]">
                      {heldPos.weight !== null ? `${heldPos.weight.toFixed(2)}%` : '—'}
                    </div>
                  </div>
                  <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      综合持仓成本
                    </div>
                    <div className="num font-semibold tracking-tight mt-1 text-[18px]">
                      {fmtPrice(heldPos.avg_cost, privacy)}
                    </div>
                  </div>
                  <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      HIFO 首卖批次
                    </div>
                    <div
                      className="num font-semibold tracking-tight mt-1 text-[18px]"
                      style={{ color: 'var(--status-warning)' }}
                    >
                      {fmtPrice(execData?.hifo_next_cost ?? heldPos.hifo_next_cost ?? heldPos.avg_cost, privacy)}
                    </div>
                  </div>
                  <div
                    className="rounded-2xl p-3.5"
                    style={{
                      backgroundColor: directionBg(heldPos.unrealized_pl),
                    }}
                  >
                    <div className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                      浮动盈亏
                    </div>
                    <div
                      className="num font-semibold tracking-tight mt-1 text-[17px] truncate"
                      style={{ color: directionColor(heldPos.unrealized_pl) }}
                    >
                      {fmtMoney(heldPos.unrealized_pl, privacy, true)}
                    </div>
                    {heldPos.unrealized_pct !== null && heldPos.unrealized_pct !== undefined && (
                      <div
                        className="num text-xs font-semibold mt-0.5"
                        style={{ color: directionColor(heldPos.unrealized_pl) }}
                      >
                        {fmtPct(heldPos.unrealized_pct)}
                      </div>
                    )}
                  </div>
                </div>

                {/* Multi-Broker Account Breakdown */}
                {heldPos.lots && heldPos.lots.length > 0 && (
                  <div className="space-y-2.5 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
                    <div className="eyebrow">分券商账户持仓分布</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {heldPos.lots.map((lot) => (
                        <div
                          key={lot.account_id}
                          className="rounded-2xl p-3.5 space-y-2 num"
                          style={{
                            backgroundColor: 'var(--surface-subtle)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-[13px] font-semibold truncate">{lot.account}</div>
                              <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                占比 {lot.share_pct.toFixed(1)}% · 成本 {fmtPrice(lot.avg_cost, privacy)}
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="text-[13.5px] font-semibold">
                                {privacy ? '••••' : lot.quantity_text} 股
                              </div>
                              <div className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                                {fmtMoney(lot.market_value, privacy)}
                              </div>
                            </div>
                          </div>
                          <ProgressBar value={Math.min(100, lot.share_pct)} height="xs" />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </Card>
        );

      case 'research_profile': {
        const desc = overview?.profile?.description || '';
        const isLongDesc = desc.length > 280;
        const safeWebsite = safeExternalUrl(overview?.profile?.website, true);
        return (
          <Card
            title={widget.title || (isETF ? '基金与证券基本档案' : '公司与证券基本档案')}
            subtitle={widget.subtitle}
            action={
              safeWebsite ? (
                <a
                  href={safeWebsite}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="press inline-flex items-center gap-1.5 h-8 rounded-full px-3 text-xs font-semibold"
                  style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                >
                  官网主页 <ExternalLink className="h-3.5 w-3.5" />
                </a>
              ) : undefined
            }
          >
            {ovError && !overview ? (
              <QueryErrorPanel title="基本档案加载失败" error={ovErrObj} onRetry={() => void refetchOverview()} compact />
            ) : ovLoading && !overview ? (
              <Skeleton className="h-36" />
            ) : !overview?.profile ? (
              <div
                className="rounded-2xl py-8 px-4 text-center text-[13px]"
                style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
              >
                暂无公司与证券档案信息
              </div>
            ) : (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                  <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      所属行业
                    </div>
                    <div className="text-[14px] font-semibold mt-1 truncate">
                      {overview.profile.sector || fund?.sector || '—'}
                    </div>
                  </div>
                  <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      细分领域
                    </div>
                    <div className="text-[14px] font-semibold mt-1 truncate">
                      {overview.profile.industry || fund?.industry || '—'}
                    </div>
                  </div>
                  <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      总市值 / 流通市值
                    </div>
                    <div className="num text-[14px] font-semibold mt-1 truncate">
                      {fund?.mcap || fund?.mv ? fmtCompactMoney(Number(fund.mcap || fund.mv), false) : '—'}
                      {fund?.cmcap ? ` / ${fmtCompactMoney(Number(fund.cmcap), false)}` : ''}
                    </div>
                  </div>
                  {overview.profile.ceo ? (
                    <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                        首席执行官 (CEO)
                      </div>
                      <div className="text-[14px] font-semibold mt-1 truncate">{overview.profile.ceo}</div>
                    </div>
                  ) : null}
                  <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                    <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      员工规模
                    </div>
                    <div className="num text-[14px] font-semibold mt-1 truncate">{overview.profile.employees || '—'}</div>
                  </div>
                  {overview.profile.founded && (
                    <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                        成立时间
                      </div>
                      <div className="num text-[14px] font-semibold mt-1 truncate">{overview.profile.founded}</div>
                    </div>
                  )}
                  {overview.profile.listed && (
                    <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                        上市日期
                      </div>
                      <div className="num text-[14px] font-semibold mt-1 truncate">{overview.profile.listed}</div>
                    </div>
                  )}
                  {overview.profile.market && (
                    <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                        交易市场
                      </div>
                      <div className="text-[14px] font-semibold mt-1 truncate">{overview.profile.market}</div>
                    </div>
                  )}
                  {overview.profile.isin && (
                    <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                        ISIN 代码
                      </div>
                      <div className="num text-[14px] font-semibold mt-1 truncate">{overview.profile.isin}</div>
                    </div>
                  )}
                </div>

                {desc && (
                  <div
                    className="rounded-2xl p-4 space-y-2"
                    style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                  >
                    <div className="eyebrow">{isETF ? '基金简介' : '公司主营业务简介'}</div>
                    <p
                      className={`text-[13.5px] leading-relaxed ${isLongDesc && !descExpanded ? 'line-clamp-4' : ''}`}
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {desc}
                    </p>
                    {isLongDesc && (
                      <button
                        type="button"
                        onClick={() => setDescExpanded((prev) => !prev)}
                        className="press inline-flex items-center h-7 rounded-full px-3 text-xs font-semibold cursor-pointer"
                        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        {descExpanded ? '收起简介' : '展开全文'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </Card>
        );
      }

      case 'research_analysis': {
        const effectivePanel: Exclude<ResearchSection, 'market'> =
          activeSection === 'market' ? 'fundamentals' : activeSection;

        return (
          <div role="tabpanel" data-research-panel={effectivePanel}>
            <Suspense fallback={<Skeleton className="h-64 rounded-[var(--radius-card)]" />}>
              {effectivePanel === 'fundamentals' && (
                <FundamentalsPanel
                  symbol={symbol}
                  isETF={isETF}
                  overview={overview}
                  ovLoading={ovLoading}
                  ovError={ovError}
                  ovErrObj={ovErrObj}
                  onRetryOv={() => void refetchOverview()}
                  finData={finData}
                  finLoading={finLoading || (ovLoading && !isETF)}
                  finError={finError}
                  finErrObj={finErrObj}
                  onRetryFin={() => void refetchFin()}
                  lastPx={lastPx}
                  heldSymSet={heldSymSet}
                  onSelectSymbol={handleSelectSymbol}
                />
              )}
              {effectivePanel === 'capital' && (
                <CapitalSignalsPanel
                  isETF={isETF}
                  overview={overview}
                  smartData={smartData}
                  smartLoading={smartLoading}
                  smartError={smartError}
                  smartErrObj={smartErrObj}
                  onRetrySmart={() => void refetchSmart()}
                  sigData={sigData}
                  sigLoading={sigLoading}
                  sigError={sigError}
                  sigErrObj={sigErrObj}
                  onRetrySig={() => void refetchSig()}
                  privacy={privacy}
                />
              )}
              {effectivePanel === 'news' && (
                <NewsPanel
                  symbol={symbol}
                  overview={overview}
                  newsData={newsData}
                  newsLoading={newsLoading}
                  newsError={newsError}
                  newsErrObj={newsErrObj}
                  onRetryNews={() => void refetchNews()}
                />
              )}
              {effectivePanel === 'company' && (
                <CompanyExtrasPanel
                  overview={overview}
                  heldPos={heldPos}
                  sigData={sigData}
                  sigLoading={sigLoading}
                  sigError={sigError}
                  sigErrObj={sigErrObj}
                  onRetrySig={() => void refetchSig()}
                  privacy={privacy}
                />
              )}
              {effectivePanel === 'position' && (
                <PositionExtrasPanel
                  symbol={symbol}
                  execData={execData}
                  execLoading={execLoading}
                  execError={execError}
                  execErrObj={execErrObj}
                  onRetryExec={() => void refetchExec()}
                  lastPx={lastPx}
                  privacy={privacy}
                />
              )}
            </Suspense>
          </div>
        );
      }

      default:
        return null;
    }
  };

  return (
    <div className={canTrade ? 'pb-20 md:pb-0' : undefined}>
      <WorkspaceGrid
        page="research"
        filterWidget={filterWidget}
        resolveWidgetSpan={resolveWidgetSpan}
        headerSlot={
          <ResearchHeroHeader
            symbol={symbol}
            isETF={isETF}
            positions={positions}
            heldPos={heldPos}
            overview={overview}
            marketSession={state?.status?.market_session}
            lastPx={lastPx}
            dayPct={dayPct}
            w52L={w52L}
            w52H={w52H}
            w52Pct={w52Pct}
            privacy={privacy}
            canTrade={canTrade}
            section={activeSection}
            onChangeSection={changeSection}
            jumpInput={jumpInput}
            onJumpInputChange={setJumpInput}
            onSelectSymbol={handleSelectSymbol}
            getPrefetchHandlers={getPrefetchHandlers}
            onOpenTrade={onOpenTrade}
            newsCount={newsData?.items?.length}
            openLotCount={execData?.open_lots?.length}
          />
        }
        renderWidget={renderWidget}
      />

      {/* Scheme A Mobile Thumb Trade Bar (floats cleanly above preserved existing Bottom Dock) */}
      {canTrade && (
        <div
          data-testid="mobile-research-tradebar"
          className="md:hidden fixed left-3 right-3 bottom-[calc(var(--dock-h)+env(safe-area-inset-bottom)+18px+var(--update-banner-offset))] z-20 glass-dock rounded-2xl p-1.5 grid grid-cols-2 gap-2"
        >
          <Button
            variant="market-buy"
            size="sm"
            className="h-10 rounded-xl text-[13.5px]"
            onClick={() => onOpenTrade({ symbol, side: 'BUY', price: lastPx ?? undefined })}
          >
            买入 {symbol}
          </Button>
          <Button
            variant="market-sell"
            size="sm"
            className="h-10 rounded-xl text-[13.5px]"
            onClick={() => onOpenTrade({ symbol, side: 'SELL', price: lastPx ?? undefined })}
          >
            卖出 {symbol}
          </Button>
        </div>
      )}
    </div>
  );
};
