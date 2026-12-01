import React, { useEffect, useMemo, useState } from 'react';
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
  Layers,
  PieChart,
  Plus,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { usePreferences } from '../context/PreferencesContext';
import { useWorkspaceLayout, type WidgetInstance, type WidgetSpan } from '../context/WorkspaceLayoutContext';
import { useInvalidatePortfolio, useTradeOrdersQuery, useXRayQuery } from '../hooks/useAppQueries';
import type { AggregatedPosition, StateResponse, SymbolSearchItem, TradeOrder } from '../types/api';
import { directionColor, fmtCompactMoney, fmtMoney, fmtPct, fmtPrice, fmtQty } from '../utils/format';
import { matchesPositionFuzzy } from '../utils/fuzzySearch';
import { AllocationDonut } from '../components/charts/AllocationDonut';
import { DividendBarChart } from '../components/charts/DividendBarChart';
import { HoldingsHeatmap } from '../components/charts/HoldingsHeatmap';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { QuickPeekDrawer } from '../components/drawers/QuickPeekDrawer';
import { CustomWidgetRenderer } from '../components/workspace/CustomWidgets';
import { resolveWidgetChartHeight, WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import {
  Badge,
  Button,
  Card,
  DeltaPill,
  EmptyState,
  IconButton,
  PageHeaderCard,
  SegmentedControl,
  Skeleton,
  StatTile,
} from '../components/ui/Primitives';
import { TickerBadge } from '../components/ui/TickerBadge';
import { useSymbolPrefetch } from '../hooks/useSymbolPrefetch';

type PortfolioTab = 'holdings' | 'xray' | 'dividends' | 'orders';
const PORTFOLIO_TABS: PortfolioTab[] = ['holdings', 'xray', 'dividends', 'orders'];
type MatrixView = 'overview' | 'momentum' | 'valuation';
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
  return (
    <span
      className={`inline-block h-1.5 rounded-full overflow-hidden align-middle ${className}`}
      style={{ backgroundColor: 'var(--surface-inset)' }}
    >
      <span
        className="block h-full rounded-full"
        style={{ width: `${clamped}%`, backgroundColor: 'var(--accent)' }}
      />
    </span>
  );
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

  const { filteredPositions, slicedTotalMV, slicedCash } = useMemo(() => {
    const isScoped = Boolean(acctQuery || brokerFilter !== 'ALL');
    const rawMatched: AggregatedPosition[] = [];
    let mvSum = 0;

    for (const p of positions) {
      if (!matchesPositionFuzzy(p, search)) continue;
      if (!isScoped) {
        rawMatched.push(p);
        mvSum += p.market_value ?? 0;
        continue;
      }
      const matchedLots = (p.lots ?? []).filter((l) => {
        if (acctQuery && l.account !== acctQuery && l.account_id !== acctQuery) return false;
        if (brokerFilter !== 'ALL' && (l.broker || 'schwab') !== brokerFilter) return false;
        return true;
      });
      if (matchedLots.length === 0) continue;
      const lotQty = matchedLots.reduce((s, l) => s + l.quantity, 0);
      const lotCost = matchedLots.reduce((s, l) => s + l.cost_basis, 0);
      const lotMV = matchedLots.reduce(
        (s, l) => s + (l.market_value ?? (p.last_price ? l.quantity * p.last_price : 0)),
        0
      );
      const ratio = p.quantity > 0 ? lotQty / p.quantity : 0;
      const dayChg = p.day_change !== null ? p.day_change * ratio : null;
      const unPl = p.last_price !== null ? lotMV - lotCost : null;
      const unPct = unPl !== null && lotCost > 0 ? (unPl / lotCost) * 100 : null;
      const annualDiv = (p.annual_dividend ?? 0) * ratio;
      mvSum += lotMV;
      rawMatched.push({
        ...p,
        brokers: Array.from(new Set(matchedLots.map((l) => l.broker || 'schwab'))),
        quantity: lotQty,
        cost_basis: lotCost,
        avg_cost: lotQty > 0 ? lotCost / lotQty : p.avg_cost,
        market_value: p.last_price !== null ? lotMV : p.market_value,
        unrealized_pl: unPl,
        unrealized_pct: unPct,
        day_change: dayChg,
        annual_dividend: annualDiv,
        lots: matchedLots.map((l) => ({
          ...l,
          share_pct: lotQty > 0 ? (l.quantity / lotQty) * 100 : l.share_pct,
        })),
      });
    }

    const withWeights = !isScoped
      ? rawMatched
      : rawMatched.map((p) => ({
          ...p,
          weight: mvSum > 0 && p.market_value !== null ? Math.round((p.market_value / mvSum) * 10000) / 100 : p.weight,
        }));

    let cash = portfolio?.cash ?? 0;
    if (isScoped) {
      const details = portfolio?.account_details ?? [];
      if (details.length > 0) {
        cash = details
          .filter(
            (d) =>
              (!acctQuery || d.account_label === acctQuery || d.account_id === acctQuery) &&
              (brokerFilter === 'ALL' || d.broker === brokerFilter)
          )
          .reduce((s, d) => s + d.cash, 0);
      } else if (acctQuery && portfolio?.cash_detail?.by_account) {
        cash = portfolio.cash_detail.by_account[acctQuery] ?? 0;
      } else {
        cash = 0;
      }
    }
    return { filteredPositions: withWeights, slicedTotalMV: mvSum, slicedCash: cash };
  }, [positions, acctQuery, brokerFilter, search, portfolio]);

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
    const isFiltered = Boolean(acctQuery || brokerFilter !== 'ALL' || search.trim());
    if (!isFiltered && portfolio) {
      return {
        isFiltered: false,
        mv: portfolio.market_value ?? 0,
        dayChange: portfolio.day_change ?? 0,
        dayPct: portfolio.day_change_pct ?? null,
        unrealizedPl: portfolio.unrealized_pl ?? 0,
        unrealizedPct: portfolio.unrealized_pct ?? null,
        cash: portfolio.cash ?? 0,
        top5: portfolio.top5_concentration ?? 0,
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
  }, [acctQuery, brokerFilter, search, portfolio, filteredPositions, slicedCash]);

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

  const { data: xrayData, isLoading: xrayLoading } = useXRayQuery(
    acctQuery,
    Boolean(portfolio && (tab === 'xray' || editMode))
  );
  const { data: ordersData, isLoading: ordersLoading } = useTradeOrdersQuery(
    orderDays,
    Boolean(canTrade && (tab === 'orders' || editMode))
  );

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
      message: `确认撤销 ${o.account} 中的 ${o.side} ${fmtQty(o.remaining_quantity)} 股 ${o.symbol}？`,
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
      return ['portfolio_allocation', 'portfolio_sectors', 'portfolio_xray_stocks', 'allocation_donut'].includes(widget.type);
    }
    if (tab === 'dividends') {
      return ['dividend_bars', 'heatmap'].includes(widget.type);
    }
    if (tab === 'orders') {
      return widget.type === 'portfolio_orders';
    }
    return true;
  };

  const resolveWidgetSpan = (widget: WidgetInstance): WidgetSpan => {
    if (tab === 'holdings' && widget.type === 'portfolio_holdings') return 12;
    if (tab === 'xray') {
      if (widget.type === 'portfolio_allocation' || widget.type === 'portfolio_sectors' || widget.type === 'allocation_donut') {
        return 6;
      }
      if (widget.type === 'portfolio_xray_stocks') return 12;
    }
    if (tab === 'dividends' && (widget.type === 'dividend_bars' || widget.type === 'heatmap')) {
      return 12;
    }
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
                      {fmtMoney(filteredStats.mv, privacy)}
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
                  <div className="relative flex-1 min-w-0">
                    <Search
                      className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                      style={{ color: 'var(--text-muted)' }}
                    />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="搜代码 / 中文 / 拼音"
                      aria-label="移动端持仓搜索"
                      className="h-8 w-full rounded-full pl-8 pr-7 text-[12px] outline-none transition-shadow focus:shadow-[0_0_0_2px_var(--accent-soft)]"
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        border: '1px solid var(--border)',
                        color: 'var(--text)',
                      }}
                    />
                    {search && (
                      <button
                        type="button"
                        aria-label="清除移动端搜索"
                        onClick={() => setSearch('')}
                        className="press absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center rounded-full cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>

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
                          boxShadow: mobileScrolledX ? '6px 0 10px -8px rgba(0,0,0,0.45)' : undefined,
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
                                boxShadow: mobileScrolledX ? '6px 0 10px -8px rgba(0,0,0,0.45)' : undefined,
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
              (acctQuery ? `当前账户筛选：${acctQuery}` : '支持 Schwab 整股 + IBKR 碎股合分账展示（点击行直达个股投研）')
            }
            action={
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <div className="relative flex-1 sm:flex-none sm:w-52">
                  <Search
                    className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    style={{ color: 'var(--text-muted)' }}
                  />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="代码 / 中文 / 拼音"
                    className="h-9 w-full rounded-full pl-8 pr-8 text-[12.5px] outline-none transition-shadow focus:shadow-[0_0_0_3px_var(--accent-soft)]"
                    style={{
                      backgroundColor: 'var(--surface-inset)',
                      border: '1px solid var(--border)',
                      color: 'var(--text)',
                    }}
                  />
                  {search && (
                    <button
                      type="button"
                      aria-label="清除搜索"
                      onClick={() => setSearch('')}
                      className="press absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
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
              </div>
            }
          >
            {/* Hero Summary Banner */}
            {positions.length > 0 && (
              <div className="hero-surface p-4 sm:p-5 mb-4 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="eyebrow flex items-center gap-2">
                      <span>{filteredStats.isFiltered ? '筛选持仓净市值' : '组合持仓净市值'}</span>
                      <Badge tone="accent">{filteredPositions.length} 只标的</Badge>
                    </div>
                    <div className="flex flex-wrap items-baseline gap-3">
                      <span className="num text-[28px] sm:text-[36px] font-semibold tracking-tight leading-none">
                        {fmtMoney(filteredStats.mv, privacy)}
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

                  <div className="grid grid-cols-3 gap-3 sm:gap-6 pt-3 lg:pt-0" style={{ borderTop: undefined }}>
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

                {filteredPositions.length > 0 && (
                  <div className="space-y-1.5">
                    <div
                      className="flex h-2 w-full overflow-hidden rounded-full gap-[2px]"
                      style={{ backgroundColor: 'var(--surface-inset)' }}
                    >
                      {filteredPositions.slice(0, 8).map((p, i) => {
                        const w =
                          filteredStats.mv > 0
                            ? Math.max(2, ((p.market_value ?? 0) / filteredStats.mv) * 100)
                            : 0;
                        const opacity = Math.max(0.32, 1 - i * 0.09);
                        return (
                          <div
                            key={p.symbol}
                            title={`${p.symbol}: ${p.weight?.toFixed(1) ?? w.toFixed(1)}%`}
                            className="h-full first:rounded-l-full last:rounded-r-full transition-all"
                            style={{
                              width: `${w}%`,
                              backgroundColor: `color-mix(in srgb, var(--accent) ${Math.round(opacity * 100)}%, transparent)`,
                            }}
                          />
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                      {filteredPositions.slice(0, 5).map((p) => (
                        <span key={p.symbol} className="inline-flex items-center gap-1 num">
                          <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                            {p.symbol}
                          </span>
                          <span>{p.weight !== null ? `${p.weight.toFixed(1)}%` : '—'}</span>
                        </span>
                      ))}
                    </div>
                  </div>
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
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full dense-table text-left">
                    <thead>
                      <tr>
                        <th>{renderSortBtn('symbol', '标的', 'left')}</th>
                        <th>券商账户</th>
                        <th className="text-right">{renderSortBtn('quantity', '数量')}</th>
                        <th className="text-right">{renderSortBtn('avg_cost', '成本价')}</th>
                        <th className="text-right">{renderSortBtn('last_price', '现价')}</th>
                        {viewMode === 'overview' && (
                          <>
                            <th className="text-right">{renderSortBtn('market_value', '市值')}</th>
                            <th className="text-right">{renderSortBtn('day_change_pct', '当日涨跌')}</th>
                            <th className="text-right">{renderSortBtn('unrealized_pl', '总浮盈')}</th>
                            <th className="text-right">{renderSortBtn('weight', '权重')}</th>
                          </>
                        )}
                        {viewMode === 'momentum' && (
                          <>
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
                      {sortedPositions.map((p) => {
                        const isExp = Boolean(expanded[p.symbol]);
                        const multiLots = p.lots.length > 1;
                        return (
                          <React.Fragment key={p.symbol}>
                            <tr
                              {...getPrefetchHandlers(p.symbol)}
                              onClick={() => onQuickPeek(p.symbol)}
                              className="cursor-pointer"
                            >
                              <td>
                                <div className="flex items-center gap-2.5">
                                  {multiLots ? (
                                    <button
                                      type="button"
                                      aria-label={isExp ? `收起 ${p.symbol} 分户明细` : `展开 ${p.symbol} 分户明细`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setExpanded((prev) => ({ ...prev, [p.symbol]: !prev[p.symbol] }));
                                      }}
                                      className="press inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg cursor-pointer hover:bg-[var(--surface-subtle)]"
                                      style={{ color: 'var(--text-secondary)' }}
                                    >
                                      {isExp ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                                    </button>
                                  ) : (
                                    <span className="w-7 shrink-0 inline-block" />
                                  )}
                                  <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} />
                                  <div className="min-w-0">
                                    <div className="num text-[13.5px] font-bold flex items-center gap-1.5">
                                      <span>{p.symbol}</span>
                                      {p.asset_type === 'ETF' && <Badge tone="accent">ETF</Badge>}
                                    </div>
                                    <div className="text-xs truncate max-w-[170px]" style={{ color: 'var(--text-muted)' }}>
                                      {p.cn_name || p.description}
                                    </div>
                                  </div>
                                </div>
                              </td>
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
                              <td className="num text-right font-semibold">{fmtQty(p.quantity, privacy)}</td>
                              <td className="num text-right">
                                <div className="font-medium">{fmtPrice(p.avg_cost, privacy)}</div>
                                {p.hifo_next_cost && (
                                  <div className="text-[11px] font-medium mt-0.5" style={{ color: 'var(--status-warning)' }}>
                                    HIFO {fmtPrice(p.hifo_next_cost, privacy)}
                                  </div>
                                )}
                              </td>
                              <td className="num text-right font-semibold">{fmtPrice(p.last_price)}</td>

                              {viewMode === 'overview' && (
                                <>
                                  <td className="num text-right font-semibold">{fmtMoney(p.market_value, privacy)}</td>
                                  <td className="num text-right">
                                    <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                                  </td>
                                  <td className="num text-right">
                                    <div className="font-semibold" style={{ color: directionColor(p.unrealized_pl) }}>
                                      {fmtMoney(p.unrealized_pl, privacy, true)}
                                    </div>
                                    <div className="text-[11.5px]" style={{ color: directionColor(p.unrealized_pct) }}>
                                      {fmtPct(p.unrealized_pct)}
                                    </div>
                                  </td>
                                  <td className="num text-right">
                                    <div className="inline-flex flex-col items-end gap-1">
                                      <span className="font-medium">
                                        {p.weight !== null ? `${p.weight.toFixed(1)}%` : '—'}
                                      </span>
                                      <WeightBar pct={p.weight} />
                                    </div>
                                  </td>
                                </>
                              )}

                              {viewMode === 'momentum' && (
                                <>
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

                              <td className="text-right" onClick={(e) => e.stopPropagation()}>
                                <div className="inline-flex items-center gap-1.5">
                                  <IconButton
                                    size="sm"
                                    label="深度投研"
                                    active
                                    onClick={() => navigate(`/research/${encodeURIComponent(p.symbol)}`)}
                                  >
                                    <CandlestickChart className="h-3.5 w-3.5" />
                                  </IconButton>
                                  {canTrade && (
                                    <Button
                                      variant="soft"
                                      size="xs"
                                      className="rounded-full px-3"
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
                                  <td className="pl-12 text-xs" colSpan={2}>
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
                                  <td className="num text-right text-xs font-medium">{fmtQty(lot.quantity, privacy)}</td>
                                  <td className="num text-right text-xs">{fmtPrice(lot.avg_cost, privacy)}</td>
                                  <td />
                                  <td className="num text-right text-xs font-medium">{fmtMoney(lot.market_value, privacy)}</td>
                                  <td colSpan={3} className="num text-right text-xs" style={{ color: 'var(--text-muted)' }}>
                                    占该标的比例 {lot.share_pct.toFixed(1)}%
                                  </td>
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
                </div>
              </>
            )}
          </Card>
            </div>
          </>
        );

      case 'portfolio_allocation':
      case 'allocation_donut': {
        const donutPortfolio =
          portfolio && (acctQuery || brokerFilter !== 'ALL')
            ? {
                ...portfolio,
                market_value: slicedTotalMV,
                cash: slicedCash,
                total_assets: slicedTotalMV + slicedCash,
                cash_detail: {
                  ...portfolio.cash_detail,
                  total: slicedCash,
                  by_account: acctQuery ? { [acctQuery]: slicedCash } : portfolio.cash_detail.by_account,
                },
                positions: filteredPositions,
              }
            : portfolio;
        return (
          <Card
            icon={<PieChart className="h-4 w-4" />}
            title={widget.title || '资产与账户分布占比'}
            subtitle={widget.subtitle || '按标的、资产类型与多券商账户透视仓位'}
          >
            {donutPortfolio ? <AllocationDonut portfolio={donutPortfolio} privacy={privacy} /> : <Skeleton className="h-44" />}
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
            {xrayLoading ? (
              <Skeleton className="h-48" />
            ) : (xrayData?.sectors ?? []).length === 0 ? (
              <EmptyState title="暂无行业暴露数据" />
            ) : (
              <div className="space-y-2.5">
                {(xrayData?.sectors ?? []).slice(0, limit).map((sec, idx) => (
                  <div
                    key={sec.sector}
                    className="rounded-xl px-3.5 py-2.5 space-y-1.5"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      boxShadow: 'inset 0 0 0 1px var(--border)',
                    }}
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
                      <div className="num flex items-center gap-2 shrink-0 text-xs">
                        <span style={{ color: 'var(--text-secondary)' }}>{fmtMoney(sec.amount, privacy)}</span>
                        <Badge tone={idx === 0 ? 'accent' : 'neutral'}>{sec.weight_pct.toFixed(1)}%</Badge>
                      </div>
                    </div>
                    <div
                      className="h-1.5 w-full rounded-full overflow-hidden"
                      style={{ backgroundColor: 'var(--surface-inset)' }}
                    >
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.min(100, sec.weight_pct)}%`,
                          backgroundColor: 'var(--accent)',
                        }}
                      />
                    </div>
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
            {xrayLoading ? (
              <Skeleton className="h-64" />
            ) : (
              <div className="space-y-4">
                {xrayData && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div
                      className="rounded-2xl p-3.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                    >
                      <StatTile label="穿透总市值" value={fmtMoney(xrayData.total_value, privacy)} />
                    </div>
                    <div
                      className="rounded-2xl p-3.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                    >
                      <StatTile label="直接持仓暴露" value={fmtMoney(xrayData.direct_value, privacy)} />
                    </div>
                    <div
                      className="rounded-2xl p-3.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                    >
                      <StatTile
                        label="ETF 底层穿透"
                        value={fmtMoney(xrayData.indirect_value, privacy)}
                        valueColor="var(--accent)"
                      />
                    </div>
                    <div
                      className="rounded-2xl p-3.5"
                      style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                    >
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
                <select
                  aria-label="委托时间窗口"
                  value={orderDays}
                  onChange={(e) => setOrderDays(Number(e.target.value))}
                  className="h-9 rounded-full px-3.5 text-[12.5px] font-medium outline-none cursor-pointer"
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    border: '1px solid var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  <option value={7}>近 7 天</option>
                  <option value={14}>近 14 天</option>
                  <option value={30}>近 30 天</option>
                  <option value={60}>近 60 天</option>
                </select>
              </div>
            }
          >
            {!canTrade ? (
              <EmptyState
                icon={<ShieldAlert className="h-6 w-6" />}
                title="交易工作台未激活"
                description={state?.status?.trading?.reason || '请以管理员身份运行 --mock 或开启 trading.enabled 后管理多券商委托'}
              />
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
                              : `${fmtQty(o.quantity)} 股`}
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
                              : `${fmtQty(o.quantity)} 股`}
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
        return (
          <Card
            icon={<Coins className="h-4 w-4" />}
            title={widget.title || '近 12 个月派息现金流'}
            subtitle={widget.subtitle || '基于当前持仓回溯月度现金分红节奏'}
          >
            <DividendBarChart positions={filteredPositions} privacy={privacy} height={h} />
          </Card>
        );
      }

      default:
        return null;
    }
  };

  const peekPosition = useMemo(
    () => (peekSymbol ? positions.find((p) => p.symbol === peekSymbol) : undefined),
    [peekSymbol, positions]
  );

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
              <Badge tone="neutral">{positions.length} 只标的</Badge>
            )
          }
          metrics={[
            { label: '持仓市值', value: fmtMoney(portfolio?.market_value ?? 0, privacy) },
            {
              label: '累计浮盈',
              value: `${fmtMoney(portfolio?.unrealized_pl ?? 0, privacy, true)}${
                portfolio?.unrealized_pct !== null && portfolio?.unrealized_pct !== undefined
                  ? ` (${fmtPct(portfolio.unrealized_pct)})`
                  : ''
              }`,
              tone: (portfolio?.unrealized_pl ?? 0) >= 0 ? 'up' : 'down',
            },
            { label: '预计年化股息', value: fmtMoney(portfolio?.annual_dividend ?? 0, privacy), tone: 'accent' },
            {
              label: '组合股息率',
              value: portfolio?.portfolio_yield ? `${portfolio.portfolio_yield.toFixed(2)}%` : '0.00%',
            },
          ]}
          action={
            canTrade ? (
              <Button variant="primary" size="md" className="h-9 rounded-full px-4" onClick={() => onOpenTrade()}>
                <Plus className="h-4 w-4" /> 新建美股/碎股委托
              </Button>
            ) : undefined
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

      <QuickPeekDrawer
        symbol={peekSymbol}
        position={peekPosition}
        canTrade={canTrade}
        onClose={() => setPeekSymbol(null)}
        onOpenTrade={onOpenTrade}
      />
    </>
  );
};
