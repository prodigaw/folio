import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowUpRight,
  Briefcase,
  CandlestickChart,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  Coins,
  GitCompareArrows,
  Layers,
  PieChart,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { usePreferences } from '../context/PreferencesContext';
import { useWorkspaceLayout, type WidgetInstance, type WidgetSpan } from '../context/WorkspaceLayoutContext';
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
  maskMoneyInText,
} from '../utils/format';
import { matchesPositionFuzzy } from '../utils/fuzzySearch';
import { scopePortfolio } from '../utils/portfolioScope';
import { AllocationDonut } from '../components/charts/AllocationDonut';
import { DividendBarChart } from '../components/charts/DividendBarChart';
import { HoldingsHeatmap } from '../components/charts/HoldingsHeatmap';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { CustomWidgetRenderer } from '../components/workspace/CustomWidgets';

const QuickPeekDrawer = lazy(() =>
  import('../components/drawers/QuickPeekDrawer').then((m) => ({ default: m.QuickPeekDrawer }))
);
import { PortfolioPulseCard } from '../components/workspace/PortfolioPulseCard';
import { resolveWidgetChartHeight, WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import {
  AnimatedNumber,
  Badge,
  Button,
  Card,
  DeltaPill,
  EmptyState,
  IconButton,
  PageHeaderCard,
  PriceTick,
  ProgressBar,
  QueryErrorPanel,
  Range52WBar,
  SearchInput,
  SegmentedControl,
  SelectPopover,
  Skeleton,
  StatTile,
} from '../components/ui/Primitives';
import { TickerBadge } from '../components/ui/TickerBadge';
import {
  ColumnVisibilityMenu,
  DataTableContainer,
  usePersistedColumns,
  type DataTableColumnOption,
} from '../components/ui/DataTable';
import { InlineMomentumSparkline, SymmetricPnlBar } from '../components/portfolio/InlineTrendVisuals';
import {
  CompareSymbolsDrawer,
  CompareTrayBar,
  MAX_COMPARE_SYMBOLS,
  snapshotFromPosition,
  type CompareSymbolSnapshot,
} from '../components/portfolio/CompareSymbolsDrawer';
import { DividendTimelinePanel } from '../components/portfolio/DividendTimelinePanel';
import { useSymbolPrefetch } from '../hooks/useSymbolPrefetch';
import { useTableKeyboardNav } from '../hooks/useTableKeyboardNav';

type PortfolioTab = 'holdings' | 'xray' | 'dividends' | 'orders';
const PORTFOLIO_TABS: PortfolioTab[] = ['holdings', 'xray', 'dividends', 'orders'];
type MatrixView = 'overview' | 'momentum' | 'valuation';
type DesktopColId = 'brokers' | 'quantity' | 'avg_cost' | 'sparkline' | 'pnl_bar' | 'w52' | 'weight';
const DESKTOP_COL_STORAGE_KEY = 'folio.desktop.portfolioCols.v1';
const DESKTOP_COL_OPTIONS: Array<DataTableColumnOption<DesktopColId>> = [
  { key: 'brokers', label: '券商账户' },
  { key: 'quantity', label: '持仓数量' },
  { key: 'avg_cost', label: '成本价 / HIFO' },
  { key: 'sparkline', label: '20D 走势' },
  { key: 'pnl_bar', label: '浮盈贡献条' },
  { key: 'w52', label: '52W 区间' },
  { key: 'weight', label: '仓位权重' },
];
const DESKTOP_COL_ALL: DesktopColId[] = ['brokers', 'quantity', 'avg_cost', 'sparkline', 'pnl_bar', 'w52', 'weight'];
const DESKTOP_COL_DEFAULT: DesktopColId[] = ['brokers', 'quantity', 'avg_cost', 'sparkline', 'pnl_bar', 'w52', 'weight'];
type QuickFilterKey = 'ALL' | 'UP' | 'DOWN' | 'GAIN' | 'LOSS' | 'DIV' | 'ETF';
type MobileColGroup = 'pl' | 'hifo' | 'momentum' | 'valuation';
type PositionSortKey =
  | 'symbol'
  | 'quantity'
  | 'avg_cost'
  | 'hifo_next_cost'
  | 'last_price'
  | 'market_value'
  | 'day_change_pct'
  | 'unrealized_pl'
  | 'weight'
  | 'mom_5d'
  | 'mom_20d'
  | 'mom_ytd'
  | 'pe'
  | 'dividend_yield'
  | 'annual_dividend';
type SortDir = 'asc' | 'desc';

type MobileColId =
  | 'last_price'
  | 'day_change_pct'
  | 'unrealized_pl'
  | 'market_value'
  | 'avg_cost'
  | 'hifo_next_cost'
  | 'mom_5d'
  | 'mom_20d'
  | 'pe'
  | 'dividend_yield';

const MOBILE_COL_STORAGE_KEY = 'folio.mobile.portfolioCols.v1';

const DEFAULT_MOBILE_COLS: Record<MobileColGroup, MobileColId[]> = {
  pl: ['last_price', 'day_change_pct', 'unrealized_pl', 'market_value', 'avg_cost'],
  hifo: ['last_price', 'avg_cost', 'hifo_next_cost', 'market_value'],
  momentum: ['day_change_pct', 'mom_5d', 'mom_20d', 'market_value'],
  valuation: ['last_price', 'pe', 'dividend_yield', 'market_value'],
};

const MOBILE_COL_META: Record<MobileColId, { label: string; sortKey: PositionSortKey }> = {
  last_price: { label: '现价', sortKey: 'last_price' },
  day_change_pct: { label: '今日', sortKey: 'day_change_pct' },
  unrealized_pl: { label: '浮盈', sortKey: 'unrealized_pl' },
  market_value: { label: '市值', sortKey: 'market_value' },
  avg_cost: { label: '成本价', sortKey: 'avg_cost' },
  hifo_next_cost: { label: 'HIFO批', sortKey: 'hifo_next_cost' },
  mom_5d: { label: '5日', sortKey: 'mom_5d' },
  mom_20d: { label: '20日', sortKey: 'mom_20d' },
  pe: { label: 'PE', sortKey: 'pe' },
  dividend_yield: { label: '股息率', sortKey: 'dividend_yield' },
};

function loadMobileColOrder(): Record<MobileColGroup, MobileColId[]> {
  try {
    if (typeof window === 'undefined') return { ...DEFAULT_MOBILE_COLS };
    const raw = window.localStorage.getItem(MOBILE_COL_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MOBILE_COLS };
    const parsed = JSON.parse(raw) as Partial<Record<MobileColGroup, unknown>>;
    const result: Record<MobileColGroup, MobileColId[]> = { ...DEFAULT_MOBILE_COLS };
    (['pl', 'hifo', 'momentum', 'valuation'] as MobileColGroup[]).forEach((group) => {
      const def = DEFAULT_MOBILE_COLS[group];
      const saved = parsed[group];
      if (
        Array.isArray(saved) &&
        saved.length === def.length &&
        def.every((id) => saved.includes(id))
      ) {
        result[group] = saved as MobileColId[];
      } else if (
        group === 'pl' &&
        Array.isArray(saved) &&
        saved.length === 4 &&
        (['last_price', 'day_change_pct', 'unrealized_pl', 'market_value'] as MobileColId[]).every((id) =>
          saved.includes(id)
        )
      ) {
        result[group] = [...(saved as MobileColId[]), 'avg_cost'];
      }
    });
    return result;
  } catch {
    return { ...DEFAULT_MOBILE_COLS };
  }
}

const WeightBar: React.FC<{ pct: number | null | undefined; className?: string }> = ({ pct, className = 'w-14' }) => {
  const clamped = pct !== null && pct !== undefined && Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  return <ProgressBar value={clamped} height="xs" className={className} />;
};

export const PortfolioPage: React.FC<{
  state?: StateResponse;
  canTrade: boolean;
  onQuickPeek: (symbol: string) => void;
  onOpenTrade: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = ({ state, canTrade, onQuickPeek, onOpenTrade, onSync }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { privacy, accountScope, toast, confirm } = usePreferences();
  const { editMode } = useWorkspaceLayout();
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
  const [peekSymbol, setPeekSymbol] = useState<string | null>(null);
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

  const acctQuery = searchParams.get('acct') || (accountScope !== 'ALL' ? accountScope : '');
  const portfolio = state?.portfolio;
  const positions = useMemo(() => portfolio?.positions ?? [], [portfolio]);

  const changeTab = (next: PortfolioTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'holdings') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  const scopedView = useMemo(
    () =>
      scopePortfolio(portfolio, {
        accountScope: acctQuery || 'ALL',
        brokerFilter,
      }),
    [portfolio, acctQuery, brokerFilter]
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
        className={`inline-flex items-center gap-0.5 cursor-pointer select-none transition-colors hover:opacity-90 ${
          align === 'right' ? 'justify-end w-full' : 'justify-start'
        }`}
        style={{ color: active ? 'var(--accent)' : 'inherit' }}
      >
        <span>{label}</span>
        <span aria-hidden="true" className="text-[9.5px] leading-none opacity-80">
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
  }, [acctQuery, brokerFilter, quickFilter, search, portfolio, filteredPositions, slicedCash]);

  useEffect(() => {
    const q = search.trim();
    if (!q || filteredPositions.length > 0) {
      setRemoteSuggestions([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api
        .searchSymbols(q, 5)
        .then((res) => {
          if (!cancelled) setRemoteSuggestions(res.items ?? []);
        })
        .catch(() => {
          if (!cancelled) setRemoteSuggestions([]);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [search, filteredPositions.length]);

  const {
    data: xrayData,
    isLoading: xrayLoading,
    isError: xrayError,
    error: xrayErrObj,
    refetch: refetchXRay,
  } = useXRayQuery(acctQuery, Boolean(portfolio && (tab === 'xray' || editMode)));
  const { data: calData } = useCalendarQuery(14, Boolean(portfolio && (tab === 'xray' || editMode)));
  const { data: divLedgerData } = useLedgerDividendsQuery(
    acctQuery || 'ALL',
    Boolean(portfolio && (tab === 'dividends' || editMode))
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
    const map: Record<string, CompareSymbolSnapshot> = {};
    for (const p of positions) {
      map[p.symbol.toUpperCase()] = snapshotFromPosition(p);
    }
    return map;
  }, [positions]);
  const {
    data: ordersData,
    isLoading: ordersLoading,
    isError: ordersError,
    error: ordersErrObj,
    refetch: refetchOrders,
  } = useTradeOrdersQuery(orderDays, Boolean(canTrade && (tab === 'orders' || editMode)));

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
      return ['portfolio_allocation', 'portfolio_sectors', 'portfolio_xray_stocks', 'allocation_donut', 'portfolio_pulse'].includes(widget.type);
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
    return <Badge tone="success" dot>可融券</Badge>;
  };

  const renderOrderStatusBadge = (o: TradeOrder) => {
    if (o.status === 'FILLED') return <Badge tone="success" dot>{o.status_label}</Badge>;
    if (o.status === 'REJECTED') return <Badge tone="danger" dot>{o.status_label}</Badge>;
    if (['CANCELED', 'REPLACED', 'EXPIRED'].includes(o.status)) return <Badge tone="neutral">{o.status_label}</Badge>;
    return <Badge tone="info" dot>{o.status_label}</Badge>;
  };

  const renderWidget = (widget: WidgetInstance): React.ReactNode => {
    if (widget.type.startsWith('custom_')) {
      return (
        <CustomWidgetRenderer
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
            {/* Scheme C Mobile High-Density Portfolio Matrix (< md) */}
            <section
              data-testid="mobile-portfolio-matrix"
              className="md:hidden -mx-3"
            >
              {/* Compact Summary Strip */}
              {positions.length > 0 && (
                <div
                  className="px-3.5 py-2.5 flex items-center justify-between gap-2"
                  style={{
                    background: 'linear-gradient(90deg, var(--accent-soft), transparent 72%)',
                    borderTop: '1px solid var(--border)',
                    borderBottom: '1px solid var(--border)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      <span>{filteredStats.isFiltered ? '筛选净市值' : '持仓净市值'}</span>
                      <span className="num font-semibold" style={{ color: 'var(--accent)' }}>
                        {filteredPositions.length}只
                      </span>
                    </div>
                    <div className="num text-[18px] font-bold tracking-tight leading-tight mt-0.5">
                      <AnimatedNumber
                        value={filteredStats.mv}
                        format={(v) => fmtMoney(v, privacy)}
                        fallback={privacy ? '••••' : '—'}
                        disabled={privacy}
                      />
                    </div>
                  </div>
                  <div className="text-right shrink-0 num">
                    <div className="text-[12px] font-semibold" style={{ color: directionColor(filteredStats.dayChange) }}>
                      今日 {fmtCompactMoney(filteredStats.dayChange, privacy, true)}{' '}
                      {filteredStats.dayPct !== null ? `(${fmtPct(filteredStats.dayPct)})` : ''}
                    </div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      浮盈{' '}
                      <strong style={{ color: directionColor(filteredStats.unrealizedPl) }}>
                        {fmtCompactMoney(filteredStats.unrealizedPl, privacy, true)}
                      </strong>
                      {' · '}Top5 {filteredStats.top5.toFixed(0)}%
                    </div>
                  </div>
                </div>
              )}

              {/* Compact Search + Broker + Column Group Strip */}
              <div
                className="px-3 py-2 space-y-2"
                style={{ borderBottom: '1px solid var(--border)' }}
              >
                <div className="flex items-center gap-1.5">
                  <SearchInput
                    value={search}
                    onChange={setSearch}
                    placeholder="搜代码 / 中文 / 拼音"
                    ariaLabel="移动端持仓搜索"
                    size="sm"
                    pill
                    className="flex-1 min-w-0"
                  />

                  <button
                    type="button"
                    onClick={() =>
                      setBrokerFilter((prev) => (prev === 'ALL' ? 'schwab' : prev === 'schwab' ? 'ibkr' : 'ALL'))
                    }
                    className="press shrink-0 h-8 rounded-full px-2.5 text-[11.5px] font-semibold cursor-pointer"
                    style={
                      brokerFilter !== 'ALL'
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : {
                            backgroundColor: 'var(--surface-subtle)',
                            color: 'var(--text-secondary)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }
                    }
                  >
                    {brokerFilter === 'ALL' ? '全券商' : brokerFilter.toUpperCase()}
                  </button>

                  <button
                    type="button"
                    onClick={() => setColOrderOpen((v) => !v)}
                    aria-label="自定义列顺序"
                    aria-expanded={colOrderOpen}
                    className="press shrink-0 h-8 rounded-full px-2.5 inline-flex items-center gap-1 text-[11.5px] font-semibold cursor-pointer"
                    style={
                      colOrderOpen
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : {
                            backgroundColor: 'var(--surface-subtle)',
                            color: 'var(--text-secondary)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }
                    }
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    <span>列序</span>
                  </button>
                </div>

                <SegmentedControl<MobileColGroup>
                  size="xs"
                  block
                  value={mobileColGroup}
                  onChange={setMobileColGroup}
                  options={[
                    { value: 'pl', label: '盈亏' },
                    { value: 'hifo', label: 'HIFO成本' },
                    { value: 'momentum', label: '动量' },
                    { value: 'valuation', label: '估值' },
                  ]}
                />

                {colOrderOpen && (
                  <div
                    data-testid="mobile-col-order-panel"
                    className="rounded-2xl p-2.5 space-y-2 text-xs"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      boxShadow: 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <span className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                        调整右侧 {activeMobileCols.length} 列顺序（前 3 列默认显示，右侧列横滑可见）
                      </span>
                      <button
                        type="button"
                        onClick={() => resetMobileCols(mobileColGroup)}
                        className="text-[11px] font-semibold shrink-0 cursor-pointer hover:underline"
                        style={{ color: 'var(--accent)' }}
                      >
                        恢复默认
                      </button>
                    </div>
                    <div className="space-y-1">
                      {activeMobileCols.map((colId, idx) => (
                        <div
                          key={colId}
                          className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5"
                          style={{
                            backgroundColor: 'var(--surface)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="num inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10.5px] font-bold"
                              style={
                                idx < 3
                                  ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                                  : { backgroundColor: 'var(--surface-inset)', color: 'var(--text-muted)' }
                              }
                            >
                              {idx + 1}
                            </span>
                            <span className="font-semibold text-[12px]">{MOBILE_COL_META[colId].label}</span>
                            <span
                              className="text-[10px] rounded-full px-1.5 py-0.5"
                              style={
                                idx < 3
                                  ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                                  : { backgroundColor: 'var(--surface-inset)', color: 'var(--text-muted)' }
                              }
                            >
                              {idx < 3 ? '默认显示' : '滑动可见'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              aria-label={`上移${MOBILE_COL_META[colId].label}`}
                              onClick={() => moveMobileCol(mobileColGroup, idx, -1)}
                              className="press inline-flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer disabled:opacity-30 disabled:cursor-default"
                              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text)' }}
                            >
                              <ChevronUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === activeMobileCols.length - 1}
                              aria-label={`下移${MOBILE_COL_META[colId].label}`}
                              onClick={() => moveMobileCol(mobileColGroup, idx, 1)}
                              className="press inline-flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer disabled:opacity-30 disabled:cursor-default"
                              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text)' }}
                            >
                              <ChevronDown className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {filteredPositions.length === 0 ? (
                <div className="px-3 py-4">
                  <EmptyState
                    title="当前持仓中未找到匹配标的"
                    description={
                      remoteSuggestions.length > 0
                        ? '全市场检索到以下相关美股 / ETF，可直接进入投研：'
                        : '可清除筛选条件，或使用顶部搜索全市场美股'
                    }
                    action={
                      remoteSuggestions.length > 0 ? (
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          {remoteSuggestions.map((it) => (
                            <Button
                              key={it.symbol}
                              variant="secondary"
                              size="sm"
                              onClick={() => navigate(`/research/${encodeURIComponent(it.symbol)}`)}
                            >
                              <CandlestickChart className="h-3.5 w-3.5" />
                              <span className="num font-bold">{it.symbol}</span>
                              {it.cn_name && <span>{it.cn_name}</span>}
                            </Button>
                          ))}
                        </div>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <div
                  data-testid="mobile-portfolio-scroller"
                  className="isolate w-full overflow-x-auto no-scrollbar overscroll-x-contain"
                  style={{ backgroundColor: 'var(--bg)' }}
                  onScroll={(e) => setMobileScrolledX(e.currentTarget.scrollLeft > 4)}
                >
                  <div className={activeMobileCols.length >= 5 ? 'w-[142%] min-w-[468px]' : 'w-[121%] min-w-[396px]'}>
                    {/* Sticky-Left + Scrollable-Right Table Header (3 visible + remaining revealed on swipe) */}
                    <div
                      data-testid="mobile-portfolio-header"
                      className={`grid ${
                        activeMobileCols.length >= 5
                          ? 'grid-cols-[43fr_19fr_18fr_20fr_21fr_21fr]'
                          : 'grid-cols-[43fr_19fr_18fr_20fr_21fr]'
                      } items-center text-[10.5px] font-semibold`}
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        color: 'var(--text-muted)',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      <div
                        className="sticky left-0 z-[1] pl-2.5 pr-1.5 py-1.5"
                        style={{
                          backgroundColor: 'var(--surface-inset)',
                          boxShadow: mobileScrolledX ? 'var(--sticky-col-shadow)' : undefined,
                          borderRight: mobileScrolledX ? '1px solid var(--border)' : undefined,
                        }}
                      >
                        {renderSortBtn('symbol', '标的', 'left')}
                      </div>
                      {activeMobileCols.map((colId, idx) => (
                        <div
                          key={colId}
                          className={`py-1.5 px-1 ${
                            idx === activeMobileCols.length - 1 ? 'pr-3' : idx === 2 ? 'pr-2' : ''
                          }`}
                        >
                          {renderSortBtn(MOBILE_COL_META[colId].sortKey, MOBILE_COL_META[colId].label)}
                        </div>
                      ))}
                    </div>

                    {/* Compact Financial Rows — sticky symbol column + horizontally scrollable right metrics */}
                    <div>
                      {sortedPositions.map((p) => {
                        const activeRow = peekSymbol === p.symbol;
                        const displayName = p.cn_name || p.description || '';
                        return (
                          <div
                            key={p.symbol}
                            role="button"
                            tabIndex={0}
                            onClick={() => setPeekSymbol(p.symbol)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setPeekSymbol(p.symbol);
                              }
                            }}
                            className={`row-hover w-full grid ${
                              activeMobileCols.length >= 5
                                ? 'grid-cols-[43fr_19fr_18fr_20fr_21fr_21fr]'
                                : 'grid-cols-[43fr_19fr_18fr_20fr_21fr]'
                            } items-center text-left cursor-pointer num`}
                            style={{
                              borderBottom: '1px solid var(--border)',
                              backgroundColor: activeRow ? 'var(--accent-soft)' : undefined,
                            }}
                          >
                            <div
                              className="sticky left-0 z-[1] min-w-0 pl-2.5 pr-1.5 py-2.5"
                              style={{
                                backgroundColor: activeRow ? 'var(--surface-raised)' : 'var(--bg)',
                                boxShadow: mobileScrolledX ? 'var(--sticky-col-shadow)' : undefined,
                                borderRight: mobileScrolledX ? '1px solid var(--border)' : undefined,
                              }}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} size="sm" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1">
                                    <span className="text-[13px] font-bold tracking-tight truncate">{p.symbol}</span>
                                    {p.asset_type === 'ETF' ? (
                                      <span
                                        className="rounded px-1 text-[9.5px] font-bold leading-[15px] shrink-0"
                                        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                                      >
                                        ETF
                                      </span>
                                    ) : p.lots.length > 1 ? (
                                      <span
                                        className="rounded px-1 text-[9.5px] font-semibold leading-[15px] shrink-0"
                                        style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                                      >
                                        {p.lots.length}户
                                      </span>
                                    ) : p.brokers?.[0] === 'ibkr' ? (
                                      <span
                                        className="rounded px-1 text-[9.5px] font-semibold leading-[15px] shrink-0"
                                        style={{ backgroundColor: 'var(--status-info-soft)', color: 'var(--status-info)' }}
                                      >
                                        IB
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="text-[11px] leading-tight truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                    {displayName || '—'}
                                  </div>
                                </div>
                              </div>
                            </div>

                            {activeMobileCols.map((colId, idx) => (
                              <div
                                key={colId}
                                className={`min-w-0 py-2.5 px-1 ${
                                  idx === activeMobileCols.length - 1 ? 'pr-3' : idx === 2 ? 'pr-2' : ''
                                }`}
                              >
                                {renderMobileCell(colId, p)}
                              </div>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Desktop Full Card & Table (>= md, unchanged) */}
            <div className="hidden md:block h-full">
          <Card
            icon={<Briefcase className="h-4 w-4" />}
            title={widget.title || '多券商聚合持仓矩阵'}
            subtitle={
              widget.subtitle ||
              (acctQuery ? `当前账户筛选：${acctQuery}` : '支持 Schwab 整股 + IBKR 碎股合分账（单击速览，双击直达投研）')
            }
            action={
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <SearchInput
                  value={search}
                  onChange={setSearch}
                  placeholder="代码 / 中文 / 拼音"
                  ariaLabel="搜索持仓代码或名称"
                  size="sm"
                  pill
                  className="flex-1 sm:flex-none sm:w-52"
                />
                <SegmentedControl<'ALL' | 'schwab' | 'ibkr'>
                  size="sm"
                  value={brokerFilter}
                  onChange={setBrokerFilter}
                  options={[
                    { value: 'ALL', label: '全券商' },
                    { value: 'schwab', label: 'Schwab' },
                    { value: 'ibkr', label: 'IBKR' },
                  ]}
                />
                <SegmentedControl<MatrixView>
                  size="sm"
                  value={viewMode}
                  onChange={setViewMode}
                  options={[
                    { value: 'overview', label: '综合' },
                    { value: 'momentum', label: '动量' },
                    { value: 'valuation', label: '估值分红' },
                  ]}
                />
                {viewMode === 'overview' && (
                  <ColumnVisibilityMenu<DesktopColId>
                    columns={DESKTOP_COL_OPTIONS}
                    visibleMap={desktopCols}
                    onToggle={toggleDesktopCol}
                    onReset={resetDesktopCols}
                    isCustomized={isDesktopColsCustom}
                    ariaLabel="自定义持仓表显示列"
                  />
                )}
              </div>
            }
          >
            {/* De-cardified Editorial Summary Band (eliminates card-inside-card) */}
            {positions.length > 0 && (
              <div className="editorial-band pt-1 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="eyebrow flex items-center gap-2">
                      <span>{filteredStats.isFiltered ? '筛选持仓净市值' : '组合持仓净市值'}</span>
                      <Badge tone="accent">{filteredPositions.length} 只标的</Badge>
                    </div>
                    <div className="flex flex-wrap items-baseline gap-3">
                      <span className="num text-[30px] sm:text-[38px] font-semibold tracking-[-0.03em] leading-none">
                        <AnimatedNumber
                          value={filteredStats.mv}
                          format={(v) => fmtMoney(v, privacy)}
                          fallback={privacy ? '••••' : '—'}
                          disabled={privacy}
                        />
                      </span>
                      <div className="inline-flex items-center gap-1.5">
                        <span
                          className="num text-[13px] font-semibold"
                          style={{ color: directionColor(filteredStats.dayChange) }}
                        >
                          {fmtMoney(filteredStats.dayChange, privacy, true)}
                        </span>
                        <DeltaPill value={filteredStats.dayPct} text={fmtPct(filteredStats.dayPct)} />
                      </div>
                    </div>
                  </div>

                  <div
                    className="grid grid-cols-3 gap-4 sm:gap-6 pt-3 lg:pt-0 lg:pl-6"
                    style={{ borderLeft: '1px solid var(--border)' }}
                  >
                    <StatTile
                      label="累计浮盈"
                      value={fmtMoney(filteredStats.unrealizedPl, privacy, true)}
                      valueColor={directionColor(filteredStats.unrealizedPl)}
                      hint={filteredStats.unrealizedPct !== null ? fmtPct(filteredStats.unrealizedPct) : undefined}
                    />
                    <StatTile
                      label="账户可用现金"
                      value={fmtMoney(filteredStats.cash, privacy)}
                      hint={acctQuery || '多账户合计'}
                    />
                    <StatTile
                      label="Top 5 集中度"
                      value={`${filteredStats.top5.toFixed(1)}%`}
                      hint="前五大重仓占比"
                    />
                  </div>
                </div>

                {filteredPositions.length > 0 && (() => {
                  const byMV = [...filteredPositions].sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0));
                  const barColors = [
                    'var(--chart-1)',
                    'var(--chart-2)',
                    'var(--chart-3)',
                    'var(--chart-4)',
                    'var(--chart-5)',
                    'var(--chart-6)',
                    'var(--chart-7)',
                    'var(--text-muted)',
                  ];
                  return (
                    <div className="space-y-1.5">
                      <div
                        className="flex h-[7px] w-full overflow-hidden rounded-full gap-[2px]"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        {byMV.slice(0, 8).map((p, i) => {
                          const w =
                            filteredStats.mv > 0
                              ? Math.max(2, ((p.market_value ?? 0) / filteredStats.mv) * 100)
                              : 0;
                          return (
                            <div
                              key={p.symbol}
                              title={`${p.symbol}: ${p.weight?.toFixed(1) ?? w.toFixed(1)}%`}
                              className="h-full first:rounded-l-full last:rounded-r-full transition-all"
                              style={{
                                width: `${w}%`,
                                backgroundColor: barColors[i % barColors.length],
                              }}
                            />
                          );
                        })}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                        {byMV.slice(0, 5).map((p, i) => (
                          <span key={p.symbol} className="inline-flex items-center gap-1.5 num">
                            <span
                              className="h-2 w-2 rounded-full shrink-0"
                              style={{ backgroundColor: barColors[i % barColors.length] }}
                            />
                            <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                              {p.symbol}
                            </span>
                            <span>{p.weight !== null ? `${p.weight.toFixed(1)}%` : '—'}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Quick Multi-Dimensional Filter Chips */}
            {scopedPositions.length > 0 && (
              <div
                data-testid="portfolio-filter-chips"
                className="flex flex-wrap items-center gap-1.5 mb-3.5"
              >
                {(
                  [
                    { key: 'ALL', label: '全部', count: quickFilterCounts.ALL },
                    { key: 'UP', label: '今日上涨', count: quickFilterCounts.UP },
                    { key: 'DOWN', label: '今日回调', count: quickFilterCounts.DOWN },
                    { key: 'GAIN', label: '浮盈', count: quickFilterCounts.GAIN },
                    { key: 'LOSS', label: '浮亏', count: quickFilterCounts.LOSS },
                    { key: 'DIV', label: '高股息 ≥2%', count: quickFilterCounts.DIV },
                    { key: 'ETF', label: '仅 ETF', count: quickFilterCounts.ETF },
                  ] as Array<{ key: QuickFilterKey; label: string; count: number }>
                ).map((chip) => {
                  const active = quickFilter === chip.key;
                  const disabled = chip.key !== 'ALL' && chip.count === 0;
                  return (
                    <button
                      key={chip.key}
                      type="button"
                      disabled={disabled}
                      onClick={() => setQuickFilter(active && chip.key !== 'ALL' ? 'ALL' : chip.key)}
                      className="press inline-flex items-center gap-1.5 h-7 rounded-full px-2.5 text-[11.5px] font-semibold cursor-pointer transition-colors disabled:opacity-35 disabled:cursor-not-allowed"
                      style={
                        active
                          ? { backgroundColor: 'var(--text)', color: 'var(--bg)' }
                          : {
                              backgroundColor: 'var(--surface-subtle)',
                              color: 'var(--text-secondary)',
                              boxShadow: 'inset 0 0 0 1px var(--border)',
                            }
                      }
                    >
                      <span>{chip.label}</span>
                      <span
                        className="num text-[10px] rounded-full px-1.5 leading-[15px]"
                        style={
                          active
                            ? { backgroundColor: 'color-mix(in srgb, var(--bg) 18%, transparent)', color: 'var(--bg)' }
                            : { backgroundColor: 'var(--surface-hover)', color: 'var(--text-muted)' }
                        }
                      >
                        {chip.count}
                      </span>
                    </button>
                  );
                })}
                {quickFilter !== 'ALL' && (
                  <button
                    type="button"
                    onClick={() => setQuickFilter('ALL')}
                    className="press text-[11.5px] font-semibold px-2 h-7 rounded-full cursor-pointer hover:underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    清除筛选
                  </button>
                )}
              </div>
            )}

            {filteredPositions.length === 0 ? (
              <EmptyState
                title="当前持仓中未找到匹配标的"
                description={
                  remoteSuggestions.length > 0
                    ? '全市场检索到以下相关美股 / ETF，可直接进入投研或下单：'
                    : '可清除筛选条件，或使用顶部 ⌘K 搜索全市场美股'
                }
                action={
                  remoteSuggestions.length > 0 ? (
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {remoteSuggestions.map((it) => (
                        <Button
                          key={it.symbol}
                          variant="secondary"
                          size="sm"
                          onClick={() => navigate(`/research/${encodeURIComponent(it.symbol)}`)}
                        >
                          <CandlestickChart className="h-3.5 w-3.5" />
                          <span className="num font-bold">{it.symbol}</span>
                          {it.cn_name && <span>{it.cn_name}</span>}
                        </Button>
                      ))}
                    </div>
                  ) : undefined
                }
              />
            ) : (
              <>
                {/* Desktop Table */}
                <DataTableContainer className="hidden md:block" keyboardHint canTrade={canTrade}>
                  <table className="w-full dense-table [&_th]:!px-2 [&_td]:!px-2 text-left">
                    <thead>
                      <tr>
                        <th className="sticky-col-first">{renderSortBtn('symbol', '标的', 'left')}</th>
                        {(viewMode !== 'overview' || desktopCols.brokers) && <th>券商账户</th>}
                        {(viewMode !== 'overview' || desktopCols.quantity) && (
                          <th className="text-right">{renderSortBtn('quantity', '数量')}</th>
                        )}
                        {(viewMode !== 'overview' || desktopCols.avg_cost) && (
                          <th className="text-right">{renderSortBtn('avg_cost', '成本价')}</th>
                        )}
                        <th className="text-right">{renderSortBtn('last_price', '现价')}</th>
                        {viewMode === 'overview' && (
                          <>
                            {desktopCols.sparkline && <th className="text-right">20D 走势</th>}
                            <th className="text-right">{renderSortBtn('market_value', '市值')}</th>
                            <th className="text-right">{renderSortBtn('day_change_pct', '当日涨跌')}</th>
                            <th className="text-right">{renderSortBtn('unrealized_pl', '总浮盈')}</th>
                            {desktopCols.w52 && <th className="text-right hidden xl:table-cell">52W 区间</th>}
                            {desktopCols.weight && <th className="text-right">{renderSortBtn('weight', '权重')}</th>}
                          </>
                        )}
                        {viewMode === 'momentum' && (
                          <>
                            <th className="text-right">20D 走势</th>
                            <th className="text-right">{renderSortBtn('day_change_pct', '今日')}</th>
                            <th className="text-right">{renderSortBtn('mom_5d', '5日')}</th>
                            <th className="text-right">{renderSortBtn('mom_20d', '20日')}</th>
                            <th className="text-right">{renderSortBtn('mom_ytd', 'YTD')}</th>
                          </>
                        )}
                        {viewMode === 'valuation' && (
                          <>
                            <th className="text-right">{renderSortBtn('pe', 'PE (TTM)')}</th>
                            <th className="text-right">{renderSortBtn('dividend_yield', '股息率')}</th>
                            <th className="text-right">{renderSortBtn('annual_dividend', '年化派息')}</th>
                            <th className="text-right">融券状态</th>
                          </>
                        )}
                        <th className="text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedPositions.map((p, rowIdx) => {
                        const isExp = Boolean(expanded[p.symbol]);
                        const multiLots = p.lots.length > 1;
                        const isKbFocused = kbNav.activeKey === p.symbol;
                        const overviewTailCols =
                          2 +
                          (desktopCols.w52 ? 1 : 0) +
                          (desktopCols.weight ? 1 : 0);
                        return (
                          <React.Fragment key={p.symbol}>
                            <tr
                              ref={(el) => kbNav.registerRowRef(p.symbol, el)}
                              data-kb-focused={isKbFocused ? 'true' : undefined}
                              {...getPrefetchHandlers(p.symbol)}
                              onClick={() => {
                                kbNav.setActiveIndex(rowIdx);
                                onQuickPeek(p.symbol);
                              }}
                              onDoubleClick={() => navigate(`/research/${encodeURIComponent(p.symbol)}`)}
                              tabIndex={0}
                              onFocus={() => kbNav.setActiveIndex(rowIdx)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  onQuickPeek(p.symbol);
                                }
                              }}
                              className="cursor-pointer"
                            >
                              <td className="sticky-col-first">
                                <div className="flex items-center gap-2">
                                  {multiLots ? (
                                    <button
                                      type="button"
                                      aria-label={isExp ? `收起 ${p.symbol} 分户明细` : `展开 ${p.symbol} 分户明细`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setExpanded((prev) => ({ ...prev, [p.symbol]: !prev[p.symbol] }));
                                      }}
                                      className="press inline-flex h-6 w-5 shrink-0 items-center justify-center rounded-lg cursor-pointer hover:bg-[var(--surface-subtle)]"
                                      style={{ color: 'var(--text-secondary)' }}
                                    >
                                      {isExp ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                                    </button>
                                  ) : (
                                    <span className="w-5 shrink-0 inline-block" />
                                  )}
                                  <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} />
                                  <div className="min-w-0">
                                    <div className="num text-[13.5px] font-bold flex items-center gap-1.5">
                                      <span>{p.symbol}</span>
                                      {p.asset_type === 'ETF' && <Badge tone="accent">ETF</Badge>}
                                    </div>
                                    <div className="text-xs truncate max-w-[126px] 2xl:max-w-[180px]" style={{ color: 'var(--text-muted)' }}>
                                      {p.cn_name || p.description}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              {(viewMode !== 'overview' || desktopCols.brokers) && (
                                <td>
                                  <div className="flex flex-wrap items-center gap-1">
                                    {(p.brokers ?? []).map((b) => (
                                      <Badge key={b} tone={b === 'ibkr' ? 'info' : 'neutral'}>
                                        {b.toUpperCase()}
                                      </Badge>
                                    ))}
                                    {multiLots && (
                                      <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                        {p.lots.length}户
                                      </span>
                                    )}
                                  </div>
                                </td>
                              )}
                              {(viewMode !== 'overview' || desktopCols.quantity) && (
                                <td className="num text-right font-semibold">{fmtQty(p.quantity, privacy)}</td>
                              )}
                              {(viewMode !== 'overview' || desktopCols.avg_cost) && (
                                <td className="num text-right whitespace-nowrap">
                                  <div className="font-medium">{fmtPrice(p.avg_cost, privacy)}</div>
                                  {p.hifo_next_cost && (
                                    <div className="text-[10.5px] font-medium mt-0.5 whitespace-nowrap" style={{ color: 'var(--status-warning)' }}>
                                      HIFO {fmtPrice(p.hifo_next_cost, privacy)}
                                    </div>
                                  )}
                                </td>
                              )}
                              <td className="num text-right font-semibold">
                                <PriceTick value={p.last_price}>{fmtPrice(p.last_price)}</PriceTick>
                              </td>

                              {viewMode === 'overview' && (
                                <>
                                  {desktopCols.sparkline && (
                                    <td className="text-right">
                                      <InlineMomentumSparkline
                                        symbol={p.symbol}
                                        lastPrice={p.last_price}
                                        dayPct={p.day_change_pct}
                                        momentum={p.momentum}
                                        isDemo={Boolean(state?.is_demo)}
                                        width={54}
                                        height={20}
                                      />
                                    </td>
                                  )}
                                  <td className="num text-right font-semibold whitespace-nowrap">{fmtMoney(p.market_value, privacy)}</td>
                                  <td className="num text-right whitespace-nowrap">
                                    <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                                  </td>
                                  <td className="num text-right whitespace-nowrap">
                                    <div className="inline-flex flex-col items-end gap-0.5">
                                      <div className="font-semibold" style={{ color: directionColor(p.unrealized_pl) }}>
                                        {fmtMoney(p.unrealized_pl, privacy, true)}
                                      </div>
                                      <div className="flex items-center gap-1.5">
                                        {desktopCols.pnl_bar && maxAbsUnrealized > 0 && (
                                          <SymmetricPnlBar value={p.unrealized_pl} maxAbs={maxAbsUnrealized} width={40} height={4} />
                                        )}
                                        <span className="text-[11px]" style={{ color: directionColor(p.unrealized_pct) }}>
                                          {fmtPct(p.unrealized_pct)}
                                        </span>
                                      </div>
                                    </div>
                                  </td>
                                  {desktopCols.w52 && (
                                    <td className="text-right hidden xl:table-cell">
                                      <Range52WBar price={p.last_price} low={p.fund?.w52l} high={p.fund?.w52h} className="w-14" />
                                    </td>
                                  )}
                                  {desktopCols.weight && (
                                    <td className="num text-right">
                                      <div className="inline-flex flex-col items-end gap-1">
                                        <span className="font-medium">
                                          {p.weight !== null ? `${p.weight.toFixed(1)}%` : '—'}
                                        </span>
                                        <WeightBar pct={p.weight} />
                                      </div>
                                    </td>
                                  )}
                                </>
                              )}

                              {viewMode === 'momentum' && (
                                <>
                                  <td className="text-right">
                                    <InlineMomentumSparkline
                                      symbol={p.symbol}
                                      lastPrice={p.last_price}
                                      dayPct={p.day_change_pct}
                                      momentum={p.momentum}
                                      isDemo={Boolean(state?.is_demo)}
                                    />
                                  </td>
                                  <td className="num text-right">
                                    <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                                  </td>
                                  <td className="num text-right">
                                    <DeltaPill value={p.momentum?.['5d']} text={fmtPct(p.momentum?.['5d'])} />
                                  </td>
                                  <td className="num text-right">
                                    <DeltaPill value={p.momentum?.['20d']} text={fmtPct(p.momentum?.['20d'])} />
                                  </td>
                                  <td className="num text-right">
                                    <DeltaPill value={p.momentum?.['ytd']} text={fmtPct(p.momentum?.['ytd'])} />
                                  </td>
                                </>
                              )}

                              {viewMode === 'valuation' && (
                                <>
                                  <td className="num text-right font-medium">
                                    {p.fund?.pe ? Number(p.fund.pe).toFixed(1) : '—'}
                                  </td>
                                  <td className="num text-right font-medium">
                                    {p.dividend_yield !== null ? `${p.dividend_yield.toFixed(2)}%` : '—'}
                                  </td>
                                  <td className="num text-right font-medium">{fmtMoney(p.annual_dividend, privacy)}</td>
                                  <td className="text-right">{renderShortBadge(p.fund?.is_htb, p.fund?.is_shortable)}</td>
                                </>
                              )}

                              <td className="text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                <div className="row-actions inline-flex items-center gap-1">
                                  <IconButton
                                    size="sm"
                                    label={compareSymbols.includes(p.symbol) ? `移出对比 ${p.symbol}` : `加入横向对比 ${p.symbol}`}
                                    onClick={() => toggleCompareSymbol(p.symbol)}
                                    style={
                                      compareSymbols.includes(p.symbol)
                                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                                        : undefined
                                    }
                                  >
                                    <GitCompareArrows className="h-3.5 w-3.5" />
                                  </IconButton>
                                  <IconButton
                                    size="sm"
                                    label="深度投研"
                                    onClick={() => navigate(`/research/${encodeURIComponent(p.symbol)}`)}
                                  >
                                    <CandlestickChart className="h-3.5 w-3.5" />
                                  </IconButton>
                                  {canTrade && (
                                    <Button
                                      variant="soft"
                                      size="xs"
                                      className="rounded-full px-2.5"
                                      onClick={() =>
                                        onOpenTrade({ symbol: p.symbol, side: 'BUY', account_hash: p.lots[0]?.account_id })
                                      }
                                    >
                                      交易
                                    </Button>
                                  )}
                                </div>
                              </td>
                            </tr>

                            {isExp &&
                              p.lots.map((lot) => (
                                <tr
                                  key={`${p.symbol}-${lot.account_id}`}
                                  style={{ backgroundColor: 'var(--surface-subtle)' }}
                                >
                                  <td
                                    className="sticky-col-first pl-12 text-xs"
                                    colSpan={viewMode !== 'overview' || desktopCols.brokers ? 2 : 1}
                                  >
                                    <div className="flex items-center gap-2">
                                      <span
                                        className="h-1.5 w-1.5 rounded-full shrink-0"
                                        style={{ backgroundColor: 'var(--accent)' }}
                                      />
                                      <span className="font-semibold">{lot.account}</span>
                                      <Badge tone={lot.broker === 'ibkr' ? 'info' : 'neutral'}>
                                        {(lot.broker || 'schwab').toUpperCase()}
                                      </Badge>
                                    </div>
                                  </td>
                                  {(viewMode !== 'overview' || desktopCols.quantity) && (
                                    <td className="num text-right text-xs font-medium">{fmtQty(lot.quantity, privacy)}</td>
                                  )}
                                  {(viewMode !== 'overview' || desktopCols.avg_cost) && (
                                    <td className="num text-right text-xs">{fmtPrice(lot.avg_cost, privacy)}</td>
                                  )}
                                  <td />
                                  {viewMode === 'overview' ? (
                                    <>
                                      {desktopCols.sparkline && <td />}
                                      <td className="num text-right text-xs font-medium">{fmtMoney(lot.market_value, privacy)}</td>
                                      <td
                                        colSpan={overviewTailCols}
                                        className="num text-right text-xs"
                                        style={{ color: 'var(--text-muted)' }}
                                      >
                                        占该标的比例 {lot.share_pct.toFixed(1)}%
                                      </td>
                                    </>
                                  ) : (
                                    <td
                                      colSpan={viewMode === 'momentum' ? 5 : 4}
                                      className="num text-right text-xs"
                                      style={{ color: 'var(--text-muted)' }}
                                    >
                                      市值 {fmtMoney(lot.market_value, privacy)} · 占该标的比例 {lot.share_pct.toFixed(1)}%
                                    </td>
                                  )}
                                  <td className="text-right">
                                    {canTrade && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onOpenTrade({ symbol: p.symbol, side: 'SELL', account_hash: lot.account_id })
                                        }
                                        className="press rounded-full px-2.5 py-1 text-[11.5px] font-semibold cursor-pointer"
                                        style={{ backgroundColor: 'var(--market-down-soft)', color: 'var(--market-down)' }}
                                      >
                                        从此户卖出
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              ))}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableContainer>
              </>
            )}
          </Card>
            </div>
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
            {scopedView?.portfolio ? (
              <AllocationDonut portfolio={scopedView.portfolio} privacy={privacy} />
            ) : (
              <Skeleton className="h-44" />
            )}
          </Card>
        );
      }

      case 'portfolio_sectors': {
        const limit = Number(widget.config?.itemLimit ?? 10);
        return (
          <Card
            icon={<Layers className="h-4 w-4" />}
            title={widget.title || 'GICS 行业穿透暴露'}
            subtitle={widget.subtitle || '含直接持仓 + VOO / SCHD 底层穿透汇总'}
          >
            {xrayError && !xrayData ? (
              <QueryErrorPanel title="穿透行业分析加载失败" error={xrayErrObj} onRetry={refetchXRay} compact />
            ) : xrayLoading ? (
              <Skeleton className="h-48" />
            ) : (xrayData?.sectors ?? []).length === 0 ? (
              <EmptyState compact title="暂无行业暴露数据" />
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                {(xrayData?.sectors ?? []).slice(0, limit).map((sec, idx) => (
                  <div
                    key={sec.sector}
                    className="py-2.5 first:pt-0.5 last:pb-0.5 space-y-1.5"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center justify-between gap-2 text-[13px]">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="num text-[11px] font-bold w-5 shrink-0"
                          style={{ color: idx < 3 ? 'var(--accent)' : 'var(--text-muted)' }}
                        >
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <span className="font-semibold truncate">{sec.sector}</span>
                      </div>
                      <div className="num flex items-center gap-2.5 shrink-0 text-xs">
                        <span style={{ color: 'var(--text-muted)' }}>{fmtMoney(sec.amount, privacy)}</span>
                        <span
                          className="font-semibold min-w-[42px] text-right"
                          style={{ color: idx === 0 ? 'var(--accent)' : 'var(--text)' }}
                        >
                          {sec.weight_pct.toFixed(1)}%
                        </span>
                      </div>
                    </div>
                    <ProgressBar value={Math.min(100, sec.weight_pct)} height="xs" />
                  </div>
                ))}
              </div>
            )}
          </Card>
        );
      }

      case 'portfolio_xray_stocks': {
        const limit = Number(widget.config?.itemLimit ?? 20);
        const stocks = (xrayData?.stocks ?? []).slice(0, limit);
        return (
          <Card
            icon={<Layers className="h-4 w-4" />}
            title={widget.title || '底层股票真实暴露 (X-Ray)'}
            subtitle={
              widget.subtitle ||
              (xrayData ? `重叠持股 ${xrayData.overlap_count} 只 · 穿透基金 ${xrayData.penetrated_count} 支` : '')
            }
          >
            {xrayError && !xrayData ? (
              <QueryErrorPanel title="底层持仓穿透加载失败" error={xrayErrObj} onRetry={refetchXRay} />
            ) : xrayLoading ? (
              <Skeleton className="h-64" />
            ) : (
              <div className="space-y-4">
                {xrayData && (
                  <div
                    className="grid grid-cols-2 sm:grid-cols-4 pb-3.5"
                    style={{ borderBottom: '1px solid var(--border)' }}
                  >
                    <div className="pr-3 py-1">
                      <StatTile label="穿透总市值" value={fmtMoney(xrayData.total_value, privacy)} />
                    </div>
                    <div className="px-3 py-1" style={{ borderLeft: '1px solid var(--border)' }}>
                      <StatTile label="直接持仓暴露" value={fmtMoney(xrayData.direct_value, privacy)} />
                    </div>
                    <div className="pr-3 sm:px-3 py-1 sm:border-l" style={{ borderColor: 'var(--border)' }}>
                      <StatTile
                        label="ETF 底层穿透"
                        value={fmtMoney(xrayData.indirect_value, privacy)}
                        valueColor="var(--accent)"
                      />
                    </div>
                    <div className="px-3 py-1" style={{ borderLeft: '1px solid var(--border)' }}>
                      <StatTile
                        label="直持/ETF 重叠"
                        value={`${xrayData.overlap_count} 只`}
                        hint={`已穿透 ${xrayData.penetrated_count} 支基金`}
                      />
                    </div>
                  </div>
                )}

                {xrayData && (xrayData.health_check || xrayData.fee_summary) && (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                    {xrayData.health_check && (
                      <div
                        className="lg:col-span-7 rounded-2xl p-4 space-y-3"
                        style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="text-[13px] font-semibold">组合健康度体检评分</div>
                            <p className="text-[11.5px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                              {xrayData.health_check.summary}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className="num text-[22px] font-bold tracking-tight"
                              style={{
                                color:
                                  xrayData.health_check.score >= 80
                                    ? 'var(--status-success)'
                                    : xrayData.health_check.score >= 65
                                      ? 'var(--status-warning)'
                                      : 'var(--status-danger)',
                              }}
                            >
                              {xrayData.health_check.score}
                            </span>
                            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                              / 100
                            </span>
                            <Badge
                              tone={
                                xrayData.health_check.score >= 80
                                  ? 'success'
                                  : xrayData.health_check.score >= 65
                                    ? 'warning'
                                    : 'danger'
                              }
                            >
                              {xrayData.health_check.grade}
                            </Badge>
                          </div>
                        </div>

                        <div className="space-y-2">
                          {xrayData.health_check.checks.map((ck) => {
                            const tone =
                              ck.status === 'good' ? 'success' : ck.status === 'warn' ? 'warning' : 'danger';
                            return (
                              <div
                                key={ck.key}
                                className="rounded-xl px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                                style={{ backgroundColor: 'var(--surface)' }}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <Badge tone={tone} dot>
                                      {ck.title}
                                    </Badge>
                                    <span className="num font-semibold" style={{ color: 'var(--text)' }}>
                                      {ck.value_text}
                                    </span>
                                  </div>
                                  <div className="text-[11.5px] mt-1 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                                    {ck.advice}
                                  </div>
                                </div>
                                <span
                                  className="num text-[11.5px] font-semibold shrink-0 self-end sm:self-center"
                                  style={{ color: 'var(--text-secondary)' }}
                                >
                                  {ck.score}/{ck.max_score}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {xrayData.fee_summary && (
                      <div
                        className="lg:col-span-5 rounded-2xl p-4 space-y-3 flex flex-col justify-between"
                        style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <div className="text-[13px] font-semibold">ETF 隐性管理费透视</div>
                              <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                按当前美股 ETF 持仓市值加权估算
                              </div>
                            </div>
                            <Badge
                              tone={
                                xrayData.fee_summary.weighted_etf_expense_pct <= 0.15
                                  ? 'success'
                                  : xrayData.fee_summary.weighted_etf_expense_pct <= 0.35
                                    ? 'warning'
                                    : 'danger'
                              }
                            >
                              {xrayData.fee_summary.weighted_etf_expense_pct.toFixed(2)}% / 年
                            </Badge>
                          </div>

                          <div className="grid grid-cols-2 gap-2.5">
                            <div className="rounded-xl p-3" style={{ backgroundColor: 'var(--surface)' }}>
                              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                预估年管理费
                              </div>
                              <div className="num text-[17px] font-semibold mt-0.5">
                                {fmtMoney(xrayData.fee_summary.est_annual_fee_usd, privacy)}
                              </div>
                            </div>
                            <div className="rounded-xl p-3" style={{ backgroundColor: 'var(--surface)' }}>
                              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                组合综合费率
                              </div>
                              <div className="num text-[17px] font-semibold mt-0.5">
                                {xrayData.fee_summary.portfolio_weighted_fee_pct.toFixed(3)}%
                              </div>
                            </div>
                          </div>

                          {(xrayData.funds ?? []).filter((f) => f.expense_ratio_pct != null).length > 0 && (
                            <div className="space-y-1.5">
                              <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                                单只 ETF 费率明细
                              </div>
                              {(xrayData.funds ?? [])
                                .filter((f) => f.expense_ratio_pct != null)
                                .slice(0, 6)
                                .map((f) => (
                                  <div
                                    key={f.symbol}
                                    className="flex items-center justify-between gap-2 text-xs rounded-lg px-2.5 py-1.5"
                                    style={{ backgroundColor: 'var(--surface)' }}
                                  >
                                    <span className="num font-semibold">{f.symbol}</span>
                                    <span className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                                      {f.expense_ratio_pct!.toFixed(2)}% · 约 {fmtMoney(f.annual_fee_usd ?? 0, privacy)}/年
                                    </span>
                                  </div>
                                ))}
                            </div>
                          )}
                        </div>

                        {(xrayData.fee_summary.optimization_tips ?? []).length > 0 && (
                          <div
                            className="rounded-xl p-3 space-y-1 text-[11.5px]"
                            style={{ backgroundColor: 'var(--status-warning-soft)', color: 'var(--status-warning)' }}
                          >
                            <div className="font-semibold">低费率替代建议</div>
                            {xrayData.fee_summary.optimization_tips!.map((tip, i) => (
                              <div key={i} className="leading-relaxed">
                                · {tip}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {stocks.length === 0 ? (
                  <EmptyState title="暂无底层股票穿透数据" />
                ) : (
                  <>
                    {/* Desktop X-Ray Table */}
                    <div className="hidden md:block overflow-x-auto max-h-[440px] overflow-y-auto">
                      <table className="w-full dense-table text-left">
                        <thead className="sticky top-0 z-[1]">
                          <tr>
                            <th>底层股票</th>
                            <th>穿透来源</th>
                            <th className="text-right">直接持有</th>
                            <th className="text-right">ETF 穿透</th>
                            <th className="text-right">合并权重</th>
                          </tr>
                        </thead>
                        <tbody>
                          {stocks.map((s) => (
                            <tr
                              key={s.symbol}
                              onClick={() => navigate(`/research/${encodeURIComponent(s.symbol)}`)}
                              className="cursor-pointer"
                            >
                              <td>
                                <div className="flex items-center gap-2.5">
                                  <TickerBadge symbol={s.symbol} />
                                  <div className="min-w-0">
                                    <div className="num text-[13.5px] font-bold flex items-center gap-1">
                                      <span>{s.symbol}</span>
                                      <ArrowUpRight className="h-3 w-3 opacity-50" />
                                    </div>
                                    <div className="text-xs truncate max-w-[200px]" style={{ color: 'var(--text-muted)' }}>
                                      {s.name}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Badge tone={s.kind === 'mixed' ? 'warning' : s.kind === 'direct' ? 'info' : 'neutral'}>
                                    {s.kind === 'mixed' ? '双重重叠' : s.kind === 'direct' ? '直持' : 'ETF 持有'}
                                  </Badge>
                                  {s.via?.slice(0, 3).map((v) => (
                                    <span
                                      key={v.fund}
                                      className="num rounded-full px-2 py-0.5 text-[11px] font-medium"
                                      style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
                                    >
                                      {v.fund}
                                    </span>
                                  ))}
                                </div>
                              </td>
                              <td className="num text-right font-medium">{fmtMoney(s.direct, privacy)}</td>
                              <td className="num text-right font-medium" style={{ color: 'var(--text-secondary)' }}>
                                {fmtMoney(s.indirect, privacy)}
                              </td>
                              <td className="num text-right">
                                <div className="inline-flex flex-col items-end gap-1">
                                  <span className="font-bold">{s.weight_pct.toFixed(2)}%</span>
                                  <WeightBar pct={s.weight_pct} />
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile X-Ray Stacked Cards */}
                    <div className="md:hidden space-y-2.5">
                      {stocks.map((s) => (
                        <div
                          key={s.symbol}
                          onClick={() => navigate(`/research/${encodeURIComponent(s.symbol)}`)}
                          className="rounded-2xl p-3.5 space-y-2.5 cursor-pointer"
                          style={{
                            backgroundColor: 'var(--surface-subtle)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <TickerBadge symbol={s.symbol} />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="num text-[14px] font-bold">{s.symbol}</span>
                                  <Badge tone={s.kind === 'mixed' ? 'warning' : s.kind === 'direct' ? 'info' : 'neutral'}>
                                    {s.kind === 'mixed' ? '双重重叠' : s.kind === 'direct' ? '直持' : 'ETF 持有'}
                                  </Badge>
                                </div>
                                <div className="text-xs truncate max-w-[180px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                  {s.name}
                                </div>
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="num text-[16px] font-bold">{s.weight_pct.toFixed(2)}%</div>
                              <WeightBar pct={s.weight_pct} className="w-14" />
                            </div>
                          </div>

                          <div
                            className="grid grid-cols-2 gap-2 pt-2 text-xs"
                            style={{ borderTop: '1px solid var(--border)' }}
                          >
                            <div>
                              <span style={{ color: 'var(--text-muted)' }}>直持：</span>
                              <span className="num font-semibold">{fmtMoney(s.direct, privacy)}</span>
                            </div>
                            <div className="text-right">
                              <span style={{ color: 'var(--text-muted)' }}>ETF穿透：</span>
                              <span className="num font-semibold">{fmtMoney(s.indirect, privacy)}</span>
                            </div>
                          </div>

                          {s.via && s.via.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {s.via.slice(0, 3).map((v) => (
                                <span
                                  key={v.fund}
                                  className="num rounded-full px-2 py-0.5 text-[11px] font-medium"
                                  style={{ backgroundColor: 'var(--surface)', color: 'var(--text-secondary)' }}
                                >
                                  来自 {v.fund}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </Card>
        );
      }

      case 'portfolio_orders':
        return (
          <Card
            icon={<ClipboardList className="h-4 w-4" />}
            title={widget.title || '活动与历史委托工作台'}
            subtitle={
              widget.subtitle ||
              (canTrade ? `当前模式：${ordersData?.mode || state?.status?.trading?.mode}` : '当前未启用交易权限')
            }
            action={
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl<'ALL' | 'ACTIVE' | 'FILLED' | 'CLOSED'>
                  size="sm"
                  value={orderStatus}
                  onChange={setOrderStatus}
                  options={[
                    { value: 'ALL', label: '全部' },
                    { value: 'ACTIVE', label: '活动中' },
                    { value: 'FILLED', label: '已成交' },
                    { value: 'CLOSED', label: '已结束' },
                  ]}
                />
                <SelectPopover<string>
                  ariaLabel="委托时间窗口"
                  size="sm"
                  align="right"
                  popoverMinWidth={136}
                  value={String(orderDays)}
                  onChange={(v) => setOrderDays(Number(v))}
                  options={[
                    { value: '7', label: '近 7 天' },
                    { value: '14', label: '近 14 天' },
                    { value: '30', label: '近 30 天' },
                    { value: '60', label: '近 60 天' },
                  ]}
                />
              </div>
            }
          >
            {!canTrade ? (
              <EmptyState
                icon={<ShieldAlert className="h-6 w-6" />}
                title="交易工作台未激活"
                description={maskMoneyInText(
                  state?.status?.trading?.reason || '请以管理员身份运行 --mock 或开启 trading.enabled 后管理多券商委托',
                  privacy
                )}
              />
            ) : ordersError && !ordersData ? (
              <QueryErrorPanel title="委托记录加载失败" error={ordersErrObj} onRetry={refetchOrders} />
            ) : ordersLoading ? (
              <Skeleton className="h-48" />
            ) : filteredOrders.length === 0 ? (
              <EmptyState
                title="暂无符合条件的委托"
                description="点击右上角「新建美股/碎股委托」下单，或切换筛选窗口"
                action={
                  <Button variant="primary" size="md" onClick={() => onOpenTrade()}>
                    立即下单
                  </Button>
                }
              />
            ) : (
              <>
                {/* Desktop Orders Table */}
                <div className="hidden md:block overflow-x-auto max-h-[460px] overflow-y-auto">
                  <table className="w-full dense-table text-left">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        <th>委托编号 / 券商</th>
                        <th>标的 / 方向</th>
                        <th>类型 / 计量</th>
                        <th className="text-right">委托数量 / 金额</th>
                        <th className="text-right">价格</th>
                        <th>状态</th>
                        <th className="text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredOrders.map((o) => (
                        <tr key={o.order_id}>
                          <td>
                            <div className="num font-semibold">{o.order_id}</div>
                            <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              {o.account} · {o.broker?.toUpperCase() || 'SCHWAB'}
                            </div>
                          </td>
                          <td>
                            <div className="flex items-center gap-2">
                              <TickerBadge symbol={o.symbol} size="xs" />
                              <Badge tone={o.side === 'BUY' ? 'up' : 'down'}>{o.side}</Badge>
                              <button
                                type="button"
                                {...getPrefetchHandlers(o.symbol)}
                                onClick={() => navigate(`/research/${encodeURIComponent(o.symbol)}`)}
                                className="num font-bold text-[13.5px] cursor-pointer hover:underline"
                              >
                                {o.symbol}
                              </button>
                            </div>
                          </td>
                          <td className="text-xs">
                            <span className="font-medium">{o.order_type}</span>
                            <Badge tone="neutral" className="ml-1.5">
                              {o.order_mode === 'DOLLARS' ? '按金额' : '按股数'}
                            </Badge>
                          </td>
                          <td className="num text-right font-semibold">
                            {o.order_mode === 'DOLLARS' && o.cash_amount
                              ? fmtMoney(o.cash_amount, privacy)
                              : `${fmtQty(o.quantity, privacy)} 股`}
                          </td>
                          <td className="num text-right font-medium">
                            {o.price ? fmtPrice(o.price) : o.stop_price ? `触发 ${fmtPrice(o.stop_price)}` : '市价'}
                          </td>
                          <td>{renderOrderStatusBadge(o)}</td>
                          <td className="text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {o.editable && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  className="rounded-full"
                                  onClick={() =>
                                    onOpenTrade({
                                      symbol: o.symbol,
                                      side: o.side,
                                      account_hash: o.account_id,
                                      order_type: o.order_type,
                                      order_mode: o.order_mode,
                                      quantity: o.quantity,
                                      cash_amount: o.cash_amount ?? undefined,
                                      price: o.price ?? undefined,
                                      stop_price: o.stop_price ?? undefined,
                                      session: o.session,
                                      duration: o.duration,
                                      replace_order_id: o.order_id,
                                    })
                                  }
                                >
                                  改单
                                </Button>
                              )}
                              {o.cancelable && (
                                <Button
                                  variant="danger"
                                  size="sm"
                                  className="rounded-full"
                                  loading={cancelingId === o.order_id}
                                  onClick={() => void handleCancelOrder(o)}
                                >
                                  撤单
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Orders Stacked Cards */}
                <div className="md:hidden space-y-3">
                  {filteredOrders.map((o) => (
                    <div
                      key={o.order_id}
                      className="rounded-2xl p-4 space-y-3"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <TickerBadge symbol={o.symbol} size="sm" />
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge tone={o.side === 'BUY' ? 'up' : 'down'}>{o.side}</Badge>
                              <button
                                type="button"
                                {...getPrefetchHandlers(o.symbol)}
                                onClick={() => navigate(`/research/${encodeURIComponent(o.symbol)}`)}
                                className="num text-[15px] font-bold cursor-pointer hover:underline"
                              >
                                {o.symbol}
                              </button>
                              <Badge tone="neutral">{o.order_mode === 'DOLLARS' ? '按金额' : '按股数'}</Badge>
                            </div>
                            <div className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                              #{o.order_id} · {o.account} ({o.broker?.toUpperCase() || 'SCHWAB'})
                            </div>
                          </div>
                        </div>
                        {renderOrderStatusBadge(o)}
                      </div>

                      <div
                        className="grid grid-cols-3 gap-2 pt-2.5 text-xs"
                        style={{ borderTop: '1px solid var(--border)' }}
                      >
                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            委托类型
                          </div>
                          <div className="font-semibold mt-0.5">{o.order_type}</div>
                        </div>
                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            数量 / 金额
                          </div>
                          <div className="num font-semibold mt-0.5">
                            {o.order_mode === 'DOLLARS' && o.cash_amount
                              ? fmtMoney(o.cash_amount, privacy)
                              : `${fmtQty(o.quantity, privacy)} 股`}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            委托价格
                          </div>
                          <div className="num font-semibold mt-0.5">
                            {o.price ? fmtPrice(o.price) : o.stop_price ? `触发 ${fmtPrice(o.stop_price)}` : '市价'}
                          </div>
                        </div>
                      </div>

                      {(o.editable || o.cancelable) && (
                        <div className="flex items-center justify-end gap-2 pt-1">
                          {o.editable && (
                            <Button
                              variant="secondary"
                              size="sm"
                              className="h-9 px-4 rounded-full"
                              onClick={() =>
                                onOpenTrade({
                                  symbol: o.symbol,
                                  side: o.side,
                                  account_hash: o.account_id,
                                  order_type: o.order_type,
                                  order_mode: o.order_mode,
                                  quantity: o.quantity,
                                  cash_amount: o.cash_amount ?? undefined,
                                  price: o.price ?? undefined,
                                  stop_price: o.stop_price ?? undefined,
                                  session: o.session,
                                  duration: o.duration,
                                  replace_order_id: o.order_id,
                                })
                              }
                            >
                              改单
                            </Button>
                          )}
                          {o.cancelable && (
                            <Button
                              variant="danger"
                              size="sm"
                              className="h-9 px-4 rounded-full"
                              loading={cancelingId === o.order_id}
                              onClick={() => void handleCancelOrder(o)}
                            >
                              撤单
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        );

      case 'heatmap': {
        const h = resolveWidgetChartHeight(widget, { sm: 220, md: 300, lg: 380, xl: 480, auto: 300 });
        return (
          <Card
            icon={<Layers className="h-4 w-4" />}
            title={widget.title || '持仓市值热力图'}
            subtitle={widget.subtitle || '面积代表仓位权重，色彩映射当日涨跌表现'}
          >
            <HoldingsHeatmap positions={filteredPositions} height={h} />
          </Card>
        );
      }

      case 'dividend_bars': {
        const h = resolveWidgetChartHeight(widget, { sm: 150, md: 184, lg: 240, xl: 300, auto: 184 });
        const dividendPayers = [...filteredPositions]
          .filter((p) => (p.annual_dividend ?? 0) > 0 || (p.dividend_yield ?? 0) > 0)
          .sort((a, b) => (b.annual_dividend ?? 0) - (a.annual_dividend ?? 0));
        return (
          <Card
            icon={<Coins className="h-4 w-4" />}
            title={widget.title || '近 12 个月派息现金流'}
            subtitle={widget.subtitle || '基于当前持仓回溯月度现金分红节奏与单标年化股息明细'}
            action={
              <Button variant="ghost" size="xs" onClick={() => navigate('/ledger?tab=dividends')}>
                股息总账与除息预告 →
              </Button>
            }
          >
            <div className="space-y-5">
              <DividendBarChart positions={filteredPositions} privacy={privacy} height={h} />

              <div className="pt-4 space-y-2.5" style={{ borderTop: '1px solid var(--border)' }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="eyebrow">月度派息日历与现金流时间轴</span>
                </div>
                <DividendTimelinePanel
                  data={divLedgerData}
                  privacy={privacy}
                  onSelectSymbol={onQuickPeek}
                />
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
                            {...getPrefetchHandlers(p.symbol)}
                            onClick={() => onQuickPeek(p.symbol)}
                            onDoubleClick={() => navigate(`/research/${encodeURIComponent(p.symbol)}`)}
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
        const cashVal = scopedView?.cash ?? 0;
        const totalVal = scopedView?.total ?? 0;
        const cashRatio = totalVal > 0 ? (cashVal / totalVal) * 100 : 0;
        const margins = state?.margin_snapshots ?? [];
        const bp = margins.reduce((s, m) => s + m.buying_power, 0);
        return (
          <PortfolioPulseCard
            title={widget.title}
            subtitle={widget.subtitle}
            top5Pct={scopedView?.top5 ?? 0}
            cashRatioPct={cashRatio}
            cash={cashVal}
            buyingPower={bp > 0 ? bp : cashVal}
            monthlyDiv={scopedView?.monthlyDiv ?? 0}
            annualDiv={scopedView?.annualDiv ?? 0}
            yieldPct={scopedView?.yieldPct ?? 0}
            weightedBeta={scopedView?.weightedBeta ?? null}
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

  const peekPosition = useMemo(
    () => (peekSymbol ? scopedPositions.find((p) => p.symbol === peekSymbol) : undefined),
    [peekSymbol, scopedPositions]
  );

  const headerUnPl = scopedView?.unPl ?? null;
  const headerUnPct = scopedView?.unPct ?? null;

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
              <Badge tone="neutral">{scopedPositions.length} 只标的</Badge>
            )
          }
          metrics={
            tab === 'holdings'
              ? undefined
              : [
                  { label: '持仓市值', value: fmtMoney(scopedView?.mv ?? 0, privacy) },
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
                  { label: '预计年化股息', value: fmtMoney(scopedView?.annualDiv ?? 0, privacy), tone: 'accent' },
                  {
                    label: '组合股息率',
                    value: scopedView?.yieldPct ? `${scopedView.yieldPct.toFixed(2)}%` : '0.00%',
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

      {peekSymbol && (
        <Suspense fallback={null}>
          <QuickPeekDrawer
            symbol={peekSymbol}
            position={peekPosition}
            canTrade={canTrade}
            onClose={() => setPeekSymbol(null)}
            onOpenTrade={onOpenTrade}
          />
        </Suspense>
      )}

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

      <CompareSymbolsDrawer
        open={compareOpen && compareSymbols.length >= 2}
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
    </>
  );
};
