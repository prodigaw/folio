import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Briefcase,
  ClipboardList,
  Coins,
  Layers,
  PieChart,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { usePreferences } from '../context/PreferencesContext';
import { useWorkspaceEditState, type WidgetInstance, type WidgetSpan } from '../context/WorkspaceLayoutContext';
import {
  useCalendarQuery,
  useInvalidatePortfolio,
  useLedgerDividendsQuery,
  useTradeOrdersQuery,
  useXRayQuery,
} from '../hooks/useAppQueries';
import type { StateResponse, SymbolSearchItem, TradeOrder } from '../types/api';
import {
  directionColor,
  fmtCompactMoney,
  fmtMoney,
  fmtPct,
  fmtPrice,
  fmtQty,
} from '../utils/format';
import { matchesPositionFuzzy } from '../utils/fuzzySearch';
import { scopePortfolio } from '../utils/portfolioScope';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { LazyCustomWidget } from '../components/workspace/LazyCustomWidget';
import { PortfolioPulseCard } from '../components/workspace/PortfolioPulseCard';

const AllocationDonut = lazy(() =>
  import('../components/charts/AllocationDonut').then((m) => ({ default: m.AllocationDonut }))
);
const DividendBarChart = lazy(() =>
  import('../components/charts/DividendBarChart').then((m) => ({ default: m.DividendBarChart }))
);
const HoldingsHeatmap = lazy(() =>
  import('../components/charts/HoldingsHeatmap').then((m) => ({ default: m.HoldingsHeatmap }))
);
import { resolveWidgetChartHeight, WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import {
  Badge,
  Button,
  Card,
  PageHeaderCard,
  QueryErrorPanel,
  Skeleton,
} from '../components/ui/Primitives';
import { TickerBadge } from '../components/ui/TickerBadge';
import {
  usePersistedColumns,
} from '../components/ui/DataTable';
import {
  CompareTrayBar,
  MAX_COMPARE_SYMBOLS,
  snapshotFromPosition,
  type CompareSymbolSnapshot,
} from '../components/portfolio/compareHelpers';

const CompareSymbolsDrawer = lazy(() =>
  import('../components/portfolio/CompareSymbolsDrawer').then((m) => ({ default: m.CompareSymbolsDrawer }))
);
const DividendTimelinePanel = lazy(() =>
  import('../components/portfolio/DividendTimelinePanel').then((m) => ({ default: m.DividendTimelinePanel }))
);
const DividendTaxBreakdownBar = lazy(() =>
  import('../components/tax/DividendTaxBreakdownBar').then((m) => ({ default: m.DividendTaxBreakdownBar }))
);
const loadXRayWidgets = () => import('../components/portfolio/PortfolioXRayWidgets');
const PortfolioSectorsWidget = lazy(() =>
  loadXRayWidgets().then((m) => ({ default: m.PortfolioSectorsWidget }))
);
const PortfolioXRayStocksWidget = lazy(() =>
  loadXRayWidgets().then((m) => ({ default: m.PortfolioXRayStocksWidget }))
);
const PortfolioOrdersWidget = lazy(() =>
  import('../components/portfolio/PortfolioOrdersWidget').then((m) => ({ default: m.PortfolioOrdersWidget }))
);
import { useIsDesktop } from '../hooks/useIsDesktop';
import { useSymbolPrefetch } from '../hooks/useSymbolPrefetch';
import { useTableKeyboardNav } from '../hooks/useTableKeyboardNav';
import {
  DEFAULT_MOBILE_COLS,
  DESKTOP_COL_ALL,
  DESKTOP_COL_DEFAULT,
  DESKTOP_COL_STORAGE_KEY,
  loadMobileColOrder,
  MOBILE_COL_STORAGE_KEY,
  PORTFOLIO_TABS,
  type DesktopColId,
  type MatrixView,
  type MobileColGroup,
  type MobileColId,
  type PortfolioTab,
  type PositionSortKey,
  type QuickFilterKey,
  type SortDir,
} from '../components/portfolio/portfolioTypes';
import { PortfolioMobileMatrix } from '../components/portfolio/PortfolioMobileMatrix';
import { PortfolioDesktopHoldingsCard } from '../components/portfolio/PortfolioDesktopHoldingsCard';

const PortfolioLoadingSkeleton: React.FC = () => (
  <div data-testid="portfolio-loading-skeleton" aria-busy="true" className="space-y-3 py-2">
    <div className="flex items-center gap-2">
      <Skeleton className="h-9 flex-1 rounded-xl" />
      <Skeleton className="h-9 w-24 rounded-xl" />
    </div>
    <div className="flex items-center gap-1.5">
      <Skeleton className="h-7 w-16 rounded-full" />
      <Skeleton className="h-7 w-16 rounded-full" />
      <Skeleton className="h-7 w-16 rounded-full" />
      <Skeleton className="h-7 w-16 rounded-full" />
    </div>
    <div className="rounded-[var(--radius-card)] p-3 space-y-2.5" style={{ backgroundColor: 'var(--surface)', boxShadow: 'inset 0 0 0 1px var(--border)' }}>
      {[0, 1, 2, 3, 4, 5, 6].map((idx) => (
        <div key={idx} className="flex items-center justify-between py-2" style={{ borderBottom: idx < 6 ? '1px solid var(--border)' : undefined }}>
          <div className="flex items-center gap-2.5">
            <Skeleton className="h-8 w-8 rounded-xl shrink-0" />
            <div className="space-y-1.5">
              <Skeleton className="h-3.5 w-16" />
              <Skeleton className="h-3 w-28" />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-6 w-16 rounded-lg" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

export const PortfolioPage: React.FC<{
  state?: StateResponse;
  canTrade: boolean;
  loadingData?: boolean;
  liveDataReady?: boolean;
  onQuickPeek: (symbol: string) => void;
  onOpenTrade: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = ({ state, canTrade, loadingData = false, liveDataReady = true, onQuickPeek, onOpenTrade, onSync }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { privacy, accountScope, toast, confirm } = usePreferences();
  const { editMode } = useWorkspaceEditState();
  const invalidate = useInvalidatePortfolio();
  const { getPrefetchHandlers } = useSymbolPrefetch(Boolean(state?.portfolio), canTrade);

  const rawTab = searchParams.get('tab') as PortfolioTab | null;
  const tab: PortfolioTab = rawTab && PORTFOLIO_TABS.includes(rawTab) ? rawTab : 'holdings';
  const [brokerFilter, setBrokerFilter] = useState<'ALL' | 'schwab' | 'ibkr'>('ALL');
  const [quickFilter, setQuickFilter] = useState<QuickFilterKey>('ALL');
  const [viewMode, setViewMode] = useState<MatrixView>('overview');
  const [mobileColGroup, setMobileColGroup] = useState<MobileColGroup>('pl');
  const [mobileColOrder, setMobileColOrder] = useState<Record<MobileColGroup, MobileColId[]>>(loadMobileColOrder);
  const [colOrderOpen, setColOrderOpen] = useState(false);
  const [mobileScrolledX, setMobileScrolledX] = useState(false);
  const [sortKey, setSortKey] = useState<PositionSortKey>('market_value');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [search, setSearch] = useState('');
  const [remoteSuggestions, setRemoteSuggestions] = useState<SymbolSearchItem[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [compareSymbols, setCompareSymbols] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [desktopCols, toggleDesktopCol, resetDesktopCols, isDesktopColsCustom] = usePersistedColumns<DesktopColId>(
    DESKTOP_COL_STORAGE_KEY,
    DESKTOP_COL_DEFAULT,
    DESKTOP_COL_ALL
  );
  const [orderStatus, setOrderStatus] = useState<'ALL' | 'ACTIVE' | 'FILLED' | 'CLOSED'>('ALL');
  const [orderDays, setOrderDays] = useState(14);
  const [cancelingId, setCancelingId] = useState('');
  const isNarrowMobile = !useIsDesktop();

  const acctQuery = searchParams.get('acct') || (accountScope !== 'ALL' ? accountScope : '');
  const portfolio = state?.portfolio;
  const positions = useMemo(() => portfolio?.positions ?? [], [portfolio]);

  const changeTab = (next: PortfolioTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'holdings') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  const acctScopedView = useMemo(
    () =>
      scopePortfolio(portfolio, {
        accountScope: acctQuery || 'ALL',
      }),
    [portfolio, acctQuery]
  );

  const scopedView = useMemo(
    () =>
      brokerFilter === 'ALL'
        ? acctScopedView
        : scopePortfolio(portfolio, {
            accountScope: acctQuery || 'ALL',
            brokerFilter,
          }),
    [acctScopedView, portfolio, acctQuery, brokerFilter]
  );

  const acctScopedPositions = useMemo(() => acctScopedView?.positions ?? positions, [acctScopedView, positions]);
  const dividendPayers = useMemo(
    () =>
      [...acctScopedPositions]
        .filter((p) => (p.annual_dividend ?? 0) > 0 || (p.dividend_yield ?? 0) > 0)
        .sort((a, b) => (b.annual_dividend ?? 0) - (a.annual_dividend ?? 0)),
    [acctScopedPositions]
  );
  const scopedPositions = scopedView?.positions ?? positions;
  const slicedCash = scopedView?.cash ?? 0;

  const quickFilterCounts = useMemo(() => {
    let up = 0;
    let down = 0;
    let gain = 0;
    let loss = 0;
    let div = 0;
    let etf = 0;
    for (const p of scopedPositions) {
      if ((p.day_change_pct ?? 0) > 0) up++;
      if ((p.day_change_pct ?? 0) < 0) down++;
      if ((p.unrealized_pl ?? 0) > 0) gain++;
      if ((p.unrealized_pl ?? 0) < 0) loss++;
      if ((p.dividend_yield ?? 0) >= 2) div++;
      if (p.asset_type === 'ETF') etf++;
    }
    return { ALL: scopedPositions.length, UP: up, DOWN: down, GAIN: gain, LOSS: loss, DIV: div, ETF: etf };
  }, [scopedPositions]);

  const filteredPositions = useMemo(() => {
    let list = scopedPositions;
    if (quickFilter === 'UP') list = list.filter((p) => (p.day_change_pct ?? 0) > 0);
    else if (quickFilter === 'DOWN') list = list.filter((p) => (p.day_change_pct ?? 0) < 0);
    else if (quickFilter === 'GAIN') list = list.filter((p) => (p.unrealized_pl ?? 0) > 0);
    else if (quickFilter === 'LOSS') list = list.filter((p) => (p.unrealized_pl ?? 0) < 0);
    else if (quickFilter === 'DIV') list = list.filter((p) => (p.dividend_yield ?? 0) >= 2);
    else if (quickFilter === 'ETF') list = list.filter((p) => p.asset_type === 'ETF');

    if (!search.trim()) return list;
    return list.filter((p) => matchesPositionFuzzy(p, search));
  }, [scopedPositions, quickFilter, search]);

  const toggleSort = (key: PositionSortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'symbol' ? 'asc' : 'desc');
    }
  };

  const activeMobileCols = mobileColOrder[mobileColGroup] ?? DEFAULT_MOBILE_COLS[mobileColGroup];

  const moveMobileCol = (group: MobileColGroup, idx: number, delta: -1 | 1) => {
    setMobileColOrder((prev) => {
      const current = [...(prev[group] ?? DEFAULT_MOBILE_COLS[group])];
      const target = idx + delta;
      if (target < 0 || target >= current.length) return prev;
      [current[idx], current[target]] = [current[target], current[idx]];
      const next = { ...prev, [group]: current };
      try {
        window.localStorage.setItem(MOBILE_COL_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const resetMobileCols = (group: MobileColGroup) => {
    setMobileColOrder((prev) => {
      const next = { ...prev, [group]: [...DEFAULT_MOBILE_COLS[group]] };
      try {
        window.localStorage.setItem(MOBILE_COL_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const sortedPositions = useMemo(() => {
    const getNumericVal = (p: (typeof filteredPositions)[number], key: PositionSortKey): number | null => {
      switch (key) {
        case 'quantity':
          return Number.isFinite(p.quantity) ? p.quantity : null;
        case 'avg_cost':
          return Number.isFinite(p.avg_cost) ? p.avg_cost : null;
        case 'hifo_next_cost':
          return p.hifo_next_cost ?? null;
        case 'last_price':
          return p.last_price ?? null;
        case 'market_value':
          return p.market_value ?? null;
        case 'day_change_pct':
          return p.day_change_pct ?? null;
        case 'unrealized_pl':
          return p.unrealized_pl ?? null;
        case 'w52': {
          const price = p.last_price;
          const low = p.fund?.w52l;
          const high = p.fund?.w52h;
          if (
            price === null ||
            price === undefined ||
            low === null ||
            low === undefined ||
            high === null ||
            high === undefined ||
            !Number.isFinite(price) ||
            !Number.isFinite(low) ||
            !Number.isFinite(high) ||
            high <= low ||
            low <= 0
          ) {
            return null;
          }
          return Math.max(0, Math.min(100, ((price - low) / (high - low)) * 100));
        }
        case 'weight':
          return p.weight ?? null;
        case 'mom_5d':
          return p.momentum?.['5d'] ?? null;
        case 'mom_20d':
          return p.momentum?.['20d'] ?? null;
        case 'mom_ytd':
          return p.momentum?.['ytd'] ?? null;
        case 'pe': {
          const raw = p.fund?.pe;
          return raw !== undefined && raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : null;
        }
        case 'dividend_yield':
          return p.dividend_yield ?? null;
        case 'annual_dividend':
          return Number.isFinite(p.annual_dividend) ? p.annual_dividend : null;
        default:
          return null;
      }
    };

    const list = [...filteredPositions];
    list.sort((a, b) => {
      if (sortKey === 'symbol') {
        const cmp = a.symbol.localeCompare(b.symbol);
        return sortDir === 'asc' ? cmp : -cmp;
      }
      const av = getNumericVal(a, sortKey);
      const bv = getNumericVal(b, sortKey);
      if (av === null && bv === null) return a.symbol.localeCompare(b.symbol);
      if (av === null) return 1;
      if (bv === null) return -1;
      const diff = sortDir === 'desc' ? bv - av : av - bv;
      return diff !== 0 ? diff : a.symbol.localeCompare(b.symbol);
    });
    return list;
  }, [filteredPositions, sortKey, sortDir]);

  const maxAbsUnrealized = useMemo(() => {
    let maxVal = 0;
    for (const p of sortedPositions) {
      const v = Math.abs(p.unrealized_pl ?? 0);
      if (v > maxVal) maxVal = v;
    }
    return maxVal;
  }, [sortedPositions]);

  const kbNav = useTableKeyboardNav({
    items: sortedPositions,
    getKey: (p) => p.symbol,
    enabled: tab === 'holdings' && !editMode,
    onQuickPeek: (p) => onQuickPeek(p.symbol),
    onOpenResearch: (p) => navigate(`/research/${encodeURIComponent(p.symbol)}`),
    onBuy: canTrade
      ? (p) => onOpenTrade({ symbol: p.symbol, side: 'BUY', account_hash: p.lots[0]?.account_id })
      : undefined,
    onSell: canTrade
      ? (p) => onOpenTrade({ symbol: p.symbol, side: 'SELL', account_hash: p.lots[0]?.account_id })
      : undefined,
  });

  const renderMobileCell = (colId: MobileColId, p: (typeof sortedPositions)[number]) => {
    switch (colId) {
      case 'last_price':
        return <div className="text-right text-[12.5px] font-semibold truncate">{fmtPrice(p.last_price)}</div>;
      case 'market_value':
        return <div className="text-right text-[12.5px] font-semibold truncate">{fmtCompactMoney(p.market_value, privacy)}</div>;
      case 'day_change_pct':
        return (
          <div
            className="text-right text-[12px] font-semibold truncate"
            style={{ color: directionColor(p.day_change_pct) }}
          >
            {fmtPct(p.day_change_pct)}
          </div>
        );
      case 'unrealized_pl':
        return (
          <div className="text-right min-w-0">
            <div
              className="text-[12px] font-semibold truncate"
              style={{ color: directionColor(p.unrealized_pl) }}
            >
              {fmtCompactMoney(p.unrealized_pl, privacy, true)}
            </div>
            <div
              className="text-[10px] truncate"
              style={{ color: directionColor(p.unrealized_pct) }}
            >
              {fmtPct(p.unrealized_pct)}
            </div>
          </div>
        );
      case 'avg_cost':
        return (
          <div className="text-right text-[12px] font-medium truncate" style={{ color: 'var(--text-secondary)' }}>
            {fmtPrice(p.avg_cost, privacy)}
          </div>
        );
      case 'hifo_next_cost':
        return (
          <div
            className="text-right text-[12px] font-semibold truncate"
            style={{ color: p.hifo_next_cost ? 'var(--status-warning)' : 'var(--text-muted)' }}
          >
            {p.hifo_next_cost ? fmtPrice(p.hifo_next_cost, privacy) : '—'}
          </div>
        );
      case 'mom_5d':
        return (
          <div
            className="text-right text-[12px] font-semibold truncate"
            style={{ color: directionColor(p.momentum?.['5d']) }}
          >
            {fmtPct(p.momentum?.['5d'])}
          </div>
        );
      case 'mom_20d':
        return (
          <div
            className="text-right text-[12px] font-semibold truncate"
            style={{ color: directionColor(p.momentum?.['20d']) }}
          >
            {fmtPct(p.momentum?.['20d'])}
          </div>
        );
      case 'pe':
        return (
          <div className="text-right text-[12px] font-medium truncate" style={{ color: 'var(--text-secondary)' }}>
            {p.fund?.pe ? Number(p.fund.pe).toFixed(1) : '—'}
          </div>
        );
      case 'dividend_yield':
        return (
          <div className="text-right min-w-0">
            <div className="text-[12px] font-semibold truncate" style={{ color: 'var(--accent)' }}>
              {p.dividend_yield !== null ? `${p.dividend_yield.toFixed(2)}%` : '—'}
            </div>
            <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
              {fmtCompactMoney(p.annual_dividend, privacy)}
            </div>
          </div>
        );
    }
  };

  const renderSortBtn = (key: PositionSortKey, label: string, align: 'left' | 'right' = 'right') => {
    const active = sortKey === key;
    return (
      <button
        type="button"
        onClick={() => toggleSort(key)}
        aria-label={`按${label}排序`}
        className={`group inline-flex items-center gap-0.5 cursor-pointer select-none transition-colors ${
          active ? 'text-[var(--accent)]' : 'text-inherit hover:text-[var(--text)]'
        } ${
          align === 'right' ? 'justify-end w-full' : 'justify-start'
        }`}
      >
        <span>{label}</span>
        <span
          aria-hidden="true"
          className={`text-[9.5px] leading-none transition-opacity ${
            active ? 'opacity-100' : 'opacity-35 group-hover:opacity-75'
          }`}
        >
          {active ? (sortDir === 'desc' ? '↓' : '↑') : '⇅'}
        </span>
      </button>
    );
  };

  const filteredStats = useMemo(() => {
    const isFiltered = Boolean(acctQuery || brokerFilter !== 'ALL' || quickFilter !== 'ALL' || search.trim());
    if (!search.trim() && quickFilter === 'ALL' && scopedView) {
      return {
        isFiltered,
        mv: scopedView.mv,
        dayChange: scopedView.dayChg,
        dayPct: scopedView.dayPct,
        unrealizedPl: scopedView.unPl ?? 0,
        unrealizedPct: scopedView.unPct,
        cash: scopedView.cash,
        top5: scopedView.top5,
      };
    }
    let mv = 0;
    let cost = 0;
    let dayChange = 0;
    let unrealizedPl = 0;
    for (const p of filteredPositions) {
      mv += p.market_value ?? 0;
      cost += p.cost_basis ?? 0;
      dayChange += p.day_change ?? 0;
      unrealizedPl += p.unrealized_pl ?? 0;
    }
    const prevMv = mv - dayChange;
    const dayPct = prevMv > 0 ? (dayChange / prevMv) * 100 : null;
    const unrealizedPct = cost > 0 ? (unrealizedPl / cost) * 100 : null;
    const sortedWeights = [...filteredPositions]
      .sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0))
      .slice(0, 5)
      .reduce((acc, p) => acc + (mv > 0 ? ((p.market_value ?? 0) / mv) * 100 : 0), 0);
    return {
      isFiltered: true,
      mv,
      dayChange,
      dayPct,
      unrealizedPl,
      unrealizedPct,
      cash: slicedCash,
      top5: sortedWeights,
    };
  }, [acctQuery, brokerFilter, quickFilter, search, filteredPositions, slicedCash, scopedView]);

  useEffect(() => {
    const q = search.trim();
    if (!q || filteredPositions.length > 0) {
      setRemoteSuggestions([]);
      return;
    }
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      void api
        .searchSymbols(q, 5, ac.signal)
        .then((res) => {
          if (!ac.signal.aborted) setRemoteSuggestions(res.items ?? []);
        })
        .catch(() => {
          if (!ac.signal.aborted) setRemoteSuggestions([]);
        });
    }, 180);
    return () => {
      ac.abort();
      window.clearTimeout(timer);
    };
  }, [search, filteredPositions.length]);

  const canQueryLive = Boolean(portfolio && liveDataReady);
  const {
    data: xrayData,
    isLoading: xrayLoading,
    isError: xrayError,
    error: xrayErrObj,
    refetch: refetchXRay,
  } = useXRayQuery(acctQuery, Boolean(canQueryLive && (tab === 'xray' || editMode)));
  const { data: calData } = useCalendarQuery(14, Boolean(canQueryLive && (tab === 'xray' || editMode)));
  const {
    data: divLedgerData,
    isLoading: divLedgerLoading,
    isError: divLedgerError,
    error: divLedgerErrObj,
    refetch: refetchDivLedger,
  } = useLedgerDividendsQuery(
    acctQuery || 'ALL',
    Boolean(canQueryLive && (tab === 'dividends' || editMode))
  );

  const toggleCompareSymbol = (symbol: string) => {
    const sym = symbol.trim().toUpperCase();
    setCompareSymbols((prev) => {
      if (prev.includes(sym)) return prev.filter((s) => s !== sym);
      if (prev.length >= MAX_COMPARE_SYMBOLS) {
        toast(`最多支持同时对比 ${MAX_COMPARE_SYMBOLS} 只标的，请先移除 1 只`, 'info');
        return prev;
      }
      return [...prev, sym];
    });
  };

  const compareSnapshots = useMemo(() => {
    if (compareSymbols.length === 0) return {};
    const map: Record<string, CompareSymbolSnapshot> = {};
    for (const p of positions) {
      map[p.symbol.toUpperCase()] = snapshotFromPosition(p);
    }
    return map;
  }, [positions, compareSymbols.length]);
  const {
    data: ordersData,
    isLoading: ordersLoading,
    isError: ordersError,
    error: ordersErrObj,
    refetch: refetchOrders,
  } = useTradeOrdersQuery(orderDays, Boolean(canQueryLive && canTrade && (tab === 'orders' || editMode)));

  const filteredOrders = useMemo(() => {
    const raw = ordersData?.orders ?? [];
    if (orderStatus === 'ALL') return raw;
    if (orderStatus === 'ACTIVE') return raw.filter((o) => !['FILLED', 'CANCELED', 'REPLACED', 'REJECTED', 'EXPIRED'].includes(o.status));
    if (orderStatus === 'FILLED') return raw.filter((o) => o.status === 'FILLED');
    return raw.filter((o) => ['CANCELED', 'REPLACED', 'REJECTED', 'EXPIRED'].includes(o.status));
  }, [ordersData, orderStatus]);

  const handleCancelOrder = async (o: TradeOrder) => {
    const ok = await confirm({
      title: `撤销委托 ${o.order_id}`,
      message: `确认撤销 ${o.account} 中的 ${o.side} ${fmtQty(o.remaining_quantity, privacy)} 股 ${o.symbol}？`,
      confirmLabel: '确认撤单',
      danger: true,
    });
    if (!ok) return;
    setCancelingId(o.order_id);
    try {
      await api.tradeCancelOrder(o.order_id, o.account_id);
      invalidate();
      toast(`委托 ${o.order_id} 撤单指令已发送`, 'info');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '撤单失败', 'danger');
    } finally {
      setCancelingId('');
    }
  };

  const filterWidget = (widget: WidgetInstance): boolean => {
    if (tab === 'holdings') {
      return widget.type === 'portfolio_holdings' || widget.type.startsWith('custom_');
    }
    if (tab === 'xray') {
      return [
        'portfolio_allocation',
        'portfolio_sectors',
        'portfolio_xray_stocks',
        'allocation_donut',
        'portfolio_pulse',
        'heatmap',
      ].includes(widget.type);
    }
    if (tab === 'dividends') {
      return widget.type === 'dividend_bars';
    }
    if (tab === 'orders') {
      return widget.type === 'portfolio_orders';
    }
    return true;
  };

  const resolveWidgetSpan = (widget: WidgetInstance): WidgetSpan => {
    if (tab === 'holdings' && widget.type === 'portfolio_holdings') return 12;
    if (tab === 'xray') {
      if (widget.type === 'portfolio_xray_stocks') return 12;
      if (
        (widget.type === 'portfolio_allocation' || widget.type === 'portfolio_sectors' || widget.type === 'allocation_donut') &&
        widget.span === 4
      ) {
        return 6;
      }
    }
    if (tab === 'dividends' && (widget.type === 'dividend_bars' || widget.type === 'heatmap')) return 12;
    if (tab === 'orders' && widget.type === 'portfolio_orders') return 12;
    return widget.span;
  };

  const renderShortBadge = (isHtb?: boolean, isShortable?: boolean) => {
    if (isHtb) return <Badge tone="warning" dot>HTB</Badge>;
    if (isShortable === false) return <Badge tone="neutral">不可融</Badge>;
    if (isShortable == null) {
      return (
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
          —
        </span>
      );
    }
    return <Badge tone="success" dot>可融券</Badge>;
  };

  const renderWidget = (widget: WidgetInstance): React.ReactNode => {
    if (widget.type.startsWith('custom_')) {
      return (
        <LazyCustomWidget
          page="portfolio"
          widget={widget}
          state={state}
          canTrade={canTrade}
          onQuickPeek={onQuickPeek}
          onOpenTrade={onOpenTrade}
          onSync={onSync}
        />
      );
    }

    switch (widget.type) {
      case 'portfolio_holdings':
        return (
          <>
            <PortfolioMobileMatrix
              positions={positions}
              filteredPositions={filteredPositions}
              sortedPositions={sortedPositions}
              filteredStats={filteredStats}
              search={search}
              setSearch={setSearch}
              brokerFilter={brokerFilter}
              setBrokerFilter={setBrokerFilter}
              quickFilter={quickFilter}
              setQuickFilter={setQuickFilter}
              quickFilterCounts={quickFilterCounts}
              compareSymbols={compareSymbols}
              toggleCompareSymbol={toggleCompareSymbol}
              colOrderOpen={colOrderOpen}
              setColOrderOpen={setColOrderOpen}
              mobileColGroup={mobileColGroup}
              setMobileColGroup={setMobileColGroup}
              activeMobileCols={activeMobileCols}
              moveMobileCol={moveMobileCol}
              resetMobileCols={resetMobileCols}
              remoteSuggestions={remoteSuggestions}
              mobileScrolledX={mobileScrolledX}
              setMobileScrolledX={setMobileScrolledX}
              onQuickPeek={onQuickPeek}
              privacy={privacy}
              renderSortBtn={renderSortBtn}
              renderMobileCell={renderMobileCell}
            />

            {!isNarrowMobile && (
              <PortfolioDesktopHoldingsCard
                widget={widget}
                state={state}
                acctQuery={acctQuery}
                positions={positions}
                scopedPositions={scopedPositions}
                filteredPositions={filteredPositions}
                sortedPositions={sortedPositions}
                filteredStats={filteredStats}
                maxAbsUnrealized={maxAbsUnrealized}
                search={search}
                setSearch={setSearch}
                brokerFilter={brokerFilter}
                setBrokerFilter={setBrokerFilter}
                viewMode={viewMode}
                setViewMode={setViewMode}
                quickFilter={quickFilter}
                setQuickFilter={setQuickFilter}
                quickFilterCounts={quickFilterCounts}
                desktopCols={desktopCols}
                toggleDesktopCol={toggleDesktopCol}
                resetDesktopCols={resetDesktopCols}
                isDesktopColsCustom={isDesktopColsCustom}
                expanded={expanded}
                setExpanded={setExpanded}
                compareSymbols={compareSymbols}
                toggleCompareSymbol={toggleCompareSymbol}
                remoteSuggestions={remoteSuggestions}
                kbNav={kbNav}
                canTrade={canTrade}
                privacy={privacy}
                onQuickPeek={onQuickPeek}
                onOpenTrade={onOpenTrade}
                getPrefetchHandlers={getPrefetchHandlers}
                renderSortBtn={renderSortBtn}
                renderShortBadge={renderShortBadge}
              />
            )}
          </>
        );

      case 'portfolio_allocation':
      case 'allocation_donut': {
        return (
          <Card
            icon={<PieChart className="h-4 w-4" />}
            title={widget.title || '资产与账户分布占比'}
            subtitle={widget.subtitle || '按标的、资产类型与多券商账户透视仓位'}
          >
            {acctScopedView?.portfolio ? (
              <Suspense fallback={<Skeleton className="h-44" />}>
                <AllocationDonut portfolio={acctScopedView.portfolio} privacy={privacy} />
              </Suspense>
            ) : (
              <Skeleton className="h-44" />
            )}
          </Card>
        );
      }

      case 'portfolio_sectors':
        return (
          <Suspense fallback={<Skeleton className="h-56 rounded-[var(--radius-card)]" />}>
            <PortfolioSectorsWidget
              widget={widget}
              xrayData={xrayData}
              xrayLoading={xrayLoading}
              xrayError={xrayError}
              xrayErrObj={xrayErrObj}
              refetchXRay={refetchXRay}
              privacy={privacy}
            />
          </Suspense>
        );

      case 'portfolio_xray_stocks':
        return (
          <Suspense fallback={<Skeleton className="h-56 rounded-[var(--radius-card)]" />}>
            <PortfolioXRayStocksWidget
              widget={widget}
              xrayData={xrayData}
              xrayLoading={xrayLoading}
              xrayError={xrayError}
              xrayErrObj={xrayErrObj}
              refetchXRay={refetchXRay}
              privacy={privacy}
            />
          </Suspense>
        );

      case 'portfolio_orders':
        return (
          <Suspense fallback={<Skeleton className="h-64 rounded-[var(--radius-card)]" />}>
            <PortfolioOrdersWidget
              widget={widget}
              state={state}
              canTrade={canTrade}
              privacy={privacy}
              orderStatus={orderStatus}
              setOrderStatus={setOrderStatus}
              orderDays={orderDays}
              setOrderDays={setOrderDays}
              ordersData={ordersData}
              ordersLoading={ordersLoading}
              ordersError={ordersError}
              ordersErrObj={ordersErrObj}
              refetchOrders={refetchOrders}
              filteredOrders={filteredOrders}
              cancelingId={cancelingId}
              handleCancelOrder={handleCancelOrder}
              onOpenTrade={onOpenTrade}
              getPrefetchHandlers={getPrefetchHandlers}
            />
          </Suspense>
        );

      case 'heatmap': {
        const h = resolveWidgetChartHeight(widget, { sm: 220, md: 300, lg: 380, xl: 480, auto: 300 });
        return (
          <Card
            icon={<Layers className="h-4 w-4" />}
            title={widget.title || '持仓市值热力图'}
            subtitle={widget.subtitle || '面积代表仓位权重，色彩映射当日涨跌表现'}
          >
            <Suspense fallback={<Skeleton className="h-[260px]" />}>
              <HoldingsHeatmap positions={acctScopedPositions} height={h} />
            </Suspense>
          </Card>
        );
      }

      case 'dividend_bars': {
        const h = resolveWidgetChartHeight(widget, { sm: 150, md: 184, lg: 240, xl: 300, auto: 184 });
        return (
          <Card
            icon={<Coins className="h-4 w-4" />}
            title={widget.title || '近 12 个月派息现金流'}
            subtitle={widget.subtitle || '基于当前账户持仓回溯月度现金分红节奏、税后净到手拆解与单标年化股息明细'}
            action={
              <Button variant="ghost" size="xs" onClick={() => navigate('/ledger?tab=dividends')}>
                股息总账与除息预告 →
              </Button>
            }
          >
            <div className="space-y-5">
              <Suspense fallback={<Skeleton className="h-24" />}>
                <DividendTaxBreakdownBar data={divLedgerData} privacy={privacy} compact />
              </Suspense>

              <Suspense fallback={<Skeleton className="h-44" />}>
                <DividendBarChart positions={acctScopedPositions} privacy={privacy} height={h} />
              </Suspense>

              <div className="pt-4 space-y-2.5" style={{ borderTop: '1px solid var(--border)' }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="eyebrow">月度派息日历与现金流时间轴</span>
                </div>
                {divLedgerError && !divLedgerData ? (
                  <QueryErrorPanel
                    title="股息日历加载失败"
                    error={divLedgerErrObj}
                    onRetry={() => void refetchDivLedger()}
                    compact
                  />
                ) : divLedgerLoading && !divLedgerData ? (
                  <Skeleton className="h-48" />
                ) : (
                  <Suspense fallback={<Skeleton className="h-48" />}>
                    <DividendTimelinePanel
                      data={divLedgerData}
                      privacy={privacy}
                      onSelectSymbol={onQuickPeek}
                    />
                  </Suspense>
                )}
              </div>

              {dividendPayers.length > 0 && (
                <div className="pt-4 space-y-2.5" style={{ borderTop: '1px solid var(--border)' }}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="eyebrow">持仓年化派息贡献排行</span>
                    <span className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                      {dividendPayers.length} 只派息标的
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full dense-table text-left">
                      <thead>
                        <tr>
                          <th>标的</th>
                          <th className="text-right">持股数</th>
                          <th className="text-right">股息率</th>
                          <th className="text-right">预估月均</th>
                          <th className="text-right">预估年化派息</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dividendPayers.slice(0, 12).map((p) => (
                          <tr
                            key={p.symbol}
                            tabIndex={0}
                            {...getPrefetchHandlers(p.symbol)}
                            onClick={() => onQuickPeek(p.symbol)}
                            onDoubleClick={() => navigate(`/research/${encodeURIComponent(p.symbol)}`)}
                            onKeyDown={(e) => {
                              if (e.target !== e.currentTarget) return;
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                onQuickPeek(p.symbol);
                              }
                            }}
                            className="cursor-pointer"
                          >
                            <td>
                              <div className="flex items-center gap-2">
                                <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} size="xs" />
                                <span className="num font-bold text-[13px]">{p.symbol}</span>
                                {(p.cn_name || p.description) && (
                                  <span
                                    className="hidden sm:inline text-xs truncate max-w-[160px]"
                                    style={{ color: 'var(--text-muted)' }}
                                  >
                                    {p.cn_name || p.description}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="num text-right" style={{ color: 'var(--text-secondary)' }}>
                              {fmtQty(p.quantity, privacy)}
                            </td>
                            <td className="num text-right font-medium" style={{ color: 'var(--accent)' }}>
                              {p.dividend_yield != null ? `${p.dividend_yield.toFixed(2)}%` : '—'}
                            </td>
                            <td className="num text-right" style={{ color: 'var(--text-secondary)' }}>
                              {fmtMoney((p.annual_dividend ?? 0) / 12, privacy)}
                            </td>
                            <td className="num text-right font-semibold" style={{ color: 'var(--text)' }}>
                              {fmtMoney(p.annual_dividend ?? 0, privacy)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </Card>
        );
      }

      case 'portfolio_pulse': {
        const nextCat = calData?.days?.[0]?.items?.[0] ?? null;
        const cashVal = acctScopedView?.cash ?? 0;
        const totalVal = acctScopedView?.total ?? 0;
        const cashRatio = totalVal > 0 ? (cashVal / totalVal) * 100 : 0;
        const allMargins = state?.margin_snapshots ?? [];
        const margins = acctQuery
          ? allMargins.filter((m) => m.account_label === acctQuery || m.account_id === acctQuery)
          : allMargins;
        const bp = margins.reduce((s, m) => s + m.buying_power, 0);
        return (
          <PortfolioPulseCard
            title={widget.title}
            subtitle={widget.subtitle}
            top5Pct={acctScopedView?.top5 ?? 0}
            cashRatioPct={cashRatio}
            cash={cashVal}
            buyingPower={bp > 0 ? bp : cashVal}
            monthlyDiv={acctScopedView?.monthlyDiv ?? 0}
            annualDiv={acctScopedView?.annualDiv ?? 0}
            yieldPct={acctScopedView?.yieldPct ?? 0}
            weightedBeta={acctScopedView?.weightedBeta ?? null}
            nextCatalyst={nextCat}
            privacy={privacy}
            onQuickPeek={onQuickPeek}
          />
        );
      }

      default:
        return null;
    }
  };

  const headerView = tab === 'holdings' ? scopedView : acctScopedView;
  const headerPositions = tab === 'holdings' ? scopedPositions : acctScopedPositions;
  const headerUnPl = headerView?.unPl ?? null;
  const headerUnPct = headerView?.unPct ?? null;

  if (loadingData && !portfolio) {
    return <PortfolioLoadingSkeleton />;
  }

  return (
    <>
      <WorkspaceGrid
        page="portfolio"
        filterWidget={filterWidget}
        resolveWidgetSpan={resolveWidgetSpan}
        headerSlot={
          <PageHeaderCard<PortfolioTab>
            compactMobile={!editMode}
            tabSize="lg"
            title="持仓组合"
          badge={
            acctQuery ? (
              <Badge tone="accent" dot>
                {acctQuery}
              </Badge>
            ) : (
              <Badge tone="neutral">{headerPositions.length} 只标的</Badge>
            )
          }
          metrics={
            tab === 'holdings'
              ? undefined
              : [
                  { label: '持仓市值', value: fmtMoney(headerView?.mv ?? 0, privacy) },
                  {
                    label: '累计浮盈',
                    value: `${fmtMoney(headerUnPl, privacy, true)}${
                      headerUnPct !== null && headerUnPct !== undefined ? ` (${fmtPct(headerUnPct)})` : ''
                    }`,
                    tone:
                      headerUnPl !== null && headerUnPl > 0
                        ? 'up'
                        : headerUnPl !== null && headerUnPl < 0
                          ? 'down'
                          : 'default',
                  },
                  { label: '预计年化股息', value: fmtMoney(headerView?.annualDiv ?? 0, privacy), tone: 'accent' },
                  {
                    label: '组合股息率',
                    value: headerView?.yieldPct ? `${headerView.yieldPct.toFixed(2)}%` : '0.00%',
                  },
                ]
          }
          activeTab={tab}
          onTabChange={changeTab}
          tabAriaLabel="持仓组合视图切换"
          tabs={[
            {
              value: 'holdings',
              label: '持仓矩阵',
              icon: <Briefcase className="h-3.5 w-3.5" />,
              badge: filteredPositions.length,
            },
            { value: 'xray', label: '资产穿透', icon: <Layers className="h-3.5 w-3.5" /> },
            { value: 'dividends', label: '派息现金流', icon: <Coins className="h-3.5 w-3.5" /> },
            {
              value: 'orders',
              label: '委托工作台',
              icon: <ClipboardList className="h-3.5 w-3.5" />,
              badge: canTrade && ordersData?.orders?.length ? ordersData.orders.length : undefined,
              badgeTone: 'accent',
            },
          ]}
        />
      }
        renderWidget={renderWidget}
      />

      {tab === 'holdings' && (
        <CompareTrayBar
          symbols={compareSymbols}
          onRemove={(sym) => setCompareSymbols((prev) => prev.filter((s) => s !== sym))}
          onClear={() => {
            setCompareSymbols([]);
            setCompareOpen(false);
          }}
          onOpenDrawer={() => setCompareOpen(true)}
        />
      )}

      {compareOpen && compareSymbols.length >= 2 && (
        <Suspense fallback={null}>
          <CompareSymbolsDrawer
            open
            symbols={compareSymbols}
            snapshots={compareSnapshots}
            privacy={privacy}
            canTrade={canTrade}
            onClose={() => setCompareOpen(false)}
            onRemoveSymbol={(sym) =>
              setCompareSymbols((prev) => {
                const next = prev.filter((s) => s !== sym);
                if (next.length < 2) setCompareOpen(false);
                return next;
              })
            }
            onOpenTrade={onOpenTrade}
          />
        </Suspense>
      )}
    </>
  );
};
