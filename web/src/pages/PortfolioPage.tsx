import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Briefcase,
  CandlestickChart,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Coins,
  Layers,
  Plus,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { usePreferences } from '../context/PreferencesContext';
import { useWorkspaceLayout, type WidgetInstance, type WidgetSpan } from '../context/WorkspaceLayoutContext';
import { useInvalidatePortfolio, useTradeOrdersQuery, useXRayQuery } from '../hooks/useAppQueries';
import type { StateResponse, SymbolSearchItem, TradeOrder } from '../types/api';
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from '../utils/format';
import { matchesPositionFuzzy } from '../utils/fuzzySearch';
import { AllocationDonut } from '../components/charts/AllocationDonut';
import { DividendBarChart } from '../components/charts/DividendBarChart';
import { HoldingsHeatmap } from '../components/charts/HoldingsHeatmap';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { CustomWidgetRenderer } from '../components/workspace/CustomWidgets';
import { resolveWidgetChartHeight, WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import {
  Badge,
  Button,
  Card,
  DeltaPill,
  EmptyState,
  PageHeaderCard,
  SegmentedControl,
  Skeleton,
} from '../components/ui/Primitives';

type PortfolioTab = 'holdings' | 'xray' | 'dividends' | 'orders';
const PORTFOLIO_TABS: PortfolioTab[] = ['holdings', 'xray', 'dividends', 'orders'];
type MatrixView = 'overview' | 'momentum' | 'valuation';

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

  const rawTab = searchParams.get('tab') as PortfolioTab | null;
  const tab: PortfolioTab = rawTab && PORTFOLIO_TABS.includes(rawTab) ? rawTab : 'holdings';
  const [brokerFilter, setBrokerFilter] = useState<'ALL' | 'schwab' | 'ibkr'>('ALL');
  const [viewMode, setViewMode] = useState<MatrixView>('overview');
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

  const filteredPositions = useMemo(() => {
    return positions.filter((p) => {
      if (acctQuery) {
        const hitLot = p.lots.some((l) => l.account === acctQuery || l.account_id === acctQuery);
        if (!hitLot) return false;
      }
      if (brokerFilter !== 'ALL') {
        const hitBroker = (p.brokers ?? []).includes(brokerFilter) || p.lots.some((l) => l.broker === brokerFilter);
        if (!hitBroker) return false;
      }
      return matchesPositionFuzzy(p, search);
    });
  }, [positions, acctQuery, brokerFilter, search]);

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
          <Card
            title={widget.title || '多券商聚合持仓矩阵'}
            subtitle={
              widget.subtitle ||
              (acctQuery ? `当前账户筛选：${acctQuery}` : '支持 Schwab 整股 + IBKR 碎股合分账展示（点击行直达个股投研）')
            }
            action={
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="代码 / 中文 / 拼音"
                    className="h-8 w-40 sm:w-48 rounded-lg pl-8 pr-2.5 text-xs outline-none"
                    style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                  />
                </div>
                <SegmentedControl<'ALL' | 'schwab' | 'ibkr'>
                  size="xs"
                  value={brokerFilter}
                  onChange={setBrokerFilter}
                  options={[
                    { value: 'ALL', label: '全券商' },
                    { value: 'schwab', label: 'Schwab' },
                    { value: 'ibkr', label: 'IBKR' },
                  ]}
                />
                <SegmentedControl<MatrixView>
                  size="xs"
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
                          size="xs"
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
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full dense-table text-left border-collapse">
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--border)' }}>
                        <th>标的</th>
                        <th>券商账户</th>
                        <th className="text-right">数量</th>
                        <th className="text-right">均价 / HIFO首批</th>
                        <th className="text-right">现价</th>
                        {viewMode === 'overview' && (
                          <>
                            <th className="text-right">市值</th>
                            <th className="text-right">当日涨跌</th>
                            <th className="text-right">总浮盈</th>
                            <th className="text-right">权重</th>
                          </>
                        )}
                        {viewMode === 'momentum' && (
                          <>
                            <th className="text-right">今日</th>
                            <th className="text-right">5日</th>
                            <th className="text-right">20日</th>
                            <th className="text-right">YTD</th>
                          </>
                        )}
                        {viewMode === 'valuation' && (
                          <>
                            <th className="text-right">PE (TTM)</th>
                            <th className="text-right">股息率</th>
                            <th className="text-right">年化派息</th>
                            <th className="text-right">融券状态</th>
                          </>
                        )}
                        <th className="text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredPositions.map((p) => {
                        const isExp = Boolean(expanded[p.symbol]);
                        const multiLots = p.lots.length > 1;
                        return (
                          <React.Fragment key={p.symbol}>
                            <tr
                              onClick={() => onQuickPeek(p.symbol)}
                              className="cursor-pointer transition-colors hover:bg-[var(--surface-hover)]"
                              style={{ borderBottom: '1px solid var(--border)' }}
                            >
                              <td>
                                <div className="flex items-center gap-1.5">
                                  {multiLots ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setExpanded((prev) => ({ ...prev, [p.symbol]: !prev[p.symbol] }));
                                      }}
                                      className="p-0.5 rounded hover:bg-[var(--surface-subtle)]"
                                    >
                                      {isExp ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                                    </button>
                                  ) : (
                                    <span className="w-4 inline-block" />
                                  )}
                                  <div>
                                    <div className="num font-bold flex items-center gap-1.5">
                                      <span>{p.symbol}</span>
                                      {p.asset_type === 'ETF' && <Badge tone="info">ETF</Badge>}
                                    </div>
                                    <div className="text-[11px] truncate max-w-[160px]" style={{ color: 'var(--text-muted)' }}>
                                      {p.cn_name || p.description}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td>
                                <div className="flex flex-wrap gap-1">
                                  {(p.brokers ?? []).map((b) => (
                                    <Badge key={b} tone={b === 'ibkr' ? 'info' : 'neutral'}>
                                      {b.toUpperCase()}
                                    </Badge>
                                  ))}
                                </div>
                              </td>
                              <td className="num text-right font-semibold">{fmtQty(p.quantity)}</td>
                              <td className="num text-right">
                                <div>{fmtPrice(p.avg_cost)}</div>
                                {p.hifo_next_cost && (
                                  <div className="text-[10px]" style={{ color: 'var(--status-warning)' }}>
                                    HIFO {fmtPrice(p.hifo_next_cost)}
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
                                    <div style={{ color: (p.unrealized_pl ?? 0) >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
                                      {fmtMoney(p.unrealized_pl, privacy, true)}
                                    </div>
                                    <div
                                      className="text-[10px]"
                                      style={{ color: (p.unrealized_pct ?? 0) >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                                    >
                                      {fmtPct(p.unrealized_pct)}
                                    </div>
                                  </td>
                                  <td className="num text-right">{p.weight !== null ? `${p.weight.toFixed(1)}%` : '—'}</td>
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
                                  <td className="num text-right">{p.fund?.pe ? Number(p.fund.pe).toFixed(1) : '—'}</td>
                                  <td className="num text-right">
                                    {p.dividend_yield !== null ? `${p.dividend_yield.toFixed(2)}%` : '—'}
                                  </td>
                                  <td className="num text-right">{fmtMoney(p.annual_dividend, privacy)}</td>
                                  <td className="text-right">
                                    {p.fund?.is_htb ? (
                                      <Badge tone="warning">HTB</Badge>
                                    ) : p.fund?.is_shortable === false ? (
                                      <Badge tone="neutral">不可融</Badge>
                                    ) : (
                                      <Badge tone="success">可融券</Badge>
                                    )}
                                  </td>
                                </>
                              )}

                              <td className="text-right" onClick={(e) => e.stopPropagation()}>
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => navigate(`/research/${encodeURIComponent(p.symbol)}`)}
                                    title="深度投研"
                                    className="rounded-lg p-1.5 hover:bg-[var(--surface-subtle)] cursor-pointer"
                                    style={{ color: 'var(--accent)' }}
                                  >
                                    <CandlestickChart className="h-3.5 w-3.5" />
                                  </button>
                                  {canTrade && (
                                    <button
                                      type="button"
                                      onClick={() => onOpenTrade({ symbol: p.symbol, side: 'BUY', account_hash: p.lots[0]?.account_id })}
                                      className="rounded-lg px-2 py-1 text-[11px] font-medium cursor-pointer"
                                      style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                                    >
                                      交易
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>

                            {isExp &&
                              p.lots.map((lot) => (
                                <tr
                                  key={`${p.symbol}-${lot.account_id}`}
                                  style={{ backgroundColor: 'var(--surface-subtle)', borderBottom: '1px solid var(--border)' }}
                                >
                                  <td className="pl-9 text-[11px]" colSpan={2}>
                                    <span className="font-semibold">{lot.account}</span>
                                    <span className="ml-2 text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                                      ({lot.broker || 'schwab'})
                                    </span>
                                  </td>
                                  <td className="num text-right text-[11px]">{fmtQty(lot.quantity)}</td>
                                  <td className="num text-right text-[11px]">{fmtPrice(lot.avg_cost)}</td>
                                  <td />
                                  <td className="num text-right text-[11px]">{fmtMoney(lot.market_value, privacy)}</td>
                                  <td colSpan={3} className="num text-right text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                    占该标的比例 {lot.share_pct.toFixed(1)}%
                                  </td>
                                  <td className="text-right">
                                    {canTrade && (
                                      <button
                                        type="button"
                                        onClick={() => onOpenTrade({ symbol: p.symbol, side: 'SELL', account_hash: lot.account_id })}
                                        className="rounded px-2 py-0.5 text-[10px] cursor-pointer"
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

                <div className="md:hidden space-y-2.5">
                  {filteredPositions.map((p) => (
                    <div
                      key={p.symbol}
                      onClick={() => onQuickPeek(p.symbol)}
                      className="rounded-xl p-3 space-y-2 cursor-pointer"
                      style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="num font-bold text-sm flex items-center gap-1.5">
                            <span>{p.symbol}</span>
                            <span className="text-[11px] font-normal" style={{ color: 'var(--text-muted)' }}>
                              {fmtQty(p.quantity)} 股
                            </span>
                          </div>
                          <div className="text-[11px] truncate max-w-[180px]" style={{ color: 'var(--text-muted)' }}>
                            {p.cn_name || p.description}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="num font-bold text-sm">{fmtMoney(p.market_value, privacy)}</div>
                          <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        );

      case 'portfolio_allocation':
      case 'allocation_donut':
        return (
          <Card title={widget.title || '资产与账户分布占比'} subtitle={widget.subtitle}>
            {portfolio ? <AllocationDonut portfolio={portfolio} privacy={privacy} /> : <Skeleton className="h-40" />}
          </Card>
        );

      case 'portfolio_sectors': {
        const limit = Number(widget.config?.itemLimit ?? 10);
        return (
          <Card title={widget.title || 'GICS 行业穿透暴露'} subtitle={widget.subtitle || '含直接持仓 + VOO / SCHD 底层穿透汇总'}>
            {xrayLoading ? (
              <Skeleton className="h-44" />
            ) : (
              <div className="space-y-2 text-xs">
                {(xrayData?.sectors ?? []).slice(0, limit).map((sec) => (
                  <div key={sec.sector} className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">{sec.sector}</span>
                      <span className="num" style={{ color: 'var(--text-secondary)' }}>
                        {fmtMoney(sec.amount, privacy)} ({sec.weight_pct.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="h-full rounded-full" style={{ width: `${Math.min(100, sec.weight_pct)}%`, backgroundColor: 'var(--accent)' }} />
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
        return (
          <Card
            title={widget.title || '底层股票真实暴露 (X-Ray)'}
            subtitle={
              widget.subtitle ||
              (xrayData ? `重叠持股 ${xrayData.overlap_count} 只 · 穿透基金 ${xrayData.penetrated_count} 支` : '')
            }
          >
            {xrayLoading ? (
              <Skeleton className="h-64" />
            ) : (
              <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                <table className="w-full dense-table text-left">
                  <thead className="sticky top-0 z-10">
                    <tr style={{ borderBottom: '1px solid var(--border)' }}>
                      <th>底层股票</th>
                      <th>穿透来源</th>
                      <th className="text-right">直接持有</th>
                      <th className="text-right">ETF 穿透</th>
                      <th className="text-right">合并权重</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(xrayData?.stocks ?? []).slice(0, limit).map((s) => (
                      <tr
                        key={s.symbol}
                        onClick={() => navigate(`/research/${encodeURIComponent(s.symbol)}`)}
                        className="cursor-pointer hover:bg-[var(--surface-hover)]"
                        style={{ borderBottom: '1px solid var(--border)' }}
                      >
                        <td>
                          <div className="num font-bold">{s.symbol}</div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {s.name}
                          </div>
                        </td>
                        <td>
                          <div className="flex flex-wrap gap-1">
                            <Badge tone={s.kind === 'mixed' ? 'warning' : s.kind === 'direct' ? 'info' : 'neutral'}>
                              {s.kind === 'mixed' ? '双重重叠' : s.kind === 'direct' ? '直持' : 'ETF 持有'}
                            </Badge>
                            {s.via?.slice(0, 2).map((v) => (
                              <span key={v.fund} className="text-[10px] num" style={{ color: 'var(--text-muted)' }}>
                                {v.fund}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="num text-right">{fmtMoney(s.direct, privacy)}</td>
                        <td className="num text-right">{fmtMoney(s.indirect, privacy)}</td>
                        <td className="num text-right font-bold">{s.weight_pct.toFixed(2)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        );
      }

      case 'portfolio_orders':
        return (
          <Card
            title={widget.title || '活动与历史委托工作台'}
            subtitle={
              widget.subtitle ||
              (canTrade ? `当前模式：${ordersData?.mode || state?.status?.trading?.mode}` : '当前未启用交易权限')
            }
            action={
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl<'ALL' | 'ACTIVE' | 'FILLED' | 'CLOSED'>
                  size="xs"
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
                  value={orderDays}
                  onChange={(e) => setOrderDays(Number(e.target.value))}
                  className="h-7 rounded-lg px-2 text-xs outline-none"
                  style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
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
              <Skeleton className="h-44" />
            ) : filteredOrders.length === 0 ? (
              <EmptyState
                title="暂无符合条件的委托"
                description="点击右上角「新建美股/碎股委托」下单，或切换筛选窗口"
                action={
                  <Button variant="primary" size="sm" onClick={() => onOpenTrade()}>
                    立即下单
                  </Button>
                }
              />
            ) : (
              <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                <table className="w-full dense-table text-left">
                  <thead className="sticky top-0 z-10">
                    <tr style={{ borderBottom: '1px solid var(--border)' }}>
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
                      <tr key={o.order_id} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td>
                          <div className="num font-semibold">{o.order_id}</div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {o.account} · {o.broker?.toUpperCase() || 'SCHWAB'}
                          </div>
                        </td>
                        <td>
                          <div className="flex items-center gap-1.5">
                            <Badge tone={o.side === 'BUY' ? 'up' : 'down'}>{o.side}</Badge>
                            <span className="num font-bold">{o.symbol}</span>
                          </div>
                        </td>
                        <td className="text-xs">
                          <span>{o.order_type}</span>
                          <Badge tone="neutral" className="ml-1">
                            {o.order_mode === 'DOLLARS' ? '按金额' : '按股数'}
                          </Badge>
                        </td>
                        <td className="num text-right">
                          {o.order_mode === 'DOLLARS' && o.cash_amount
                            ? fmtMoney(o.cash_amount, privacy)
                            : `${fmtQty(o.quantity)} 股`}
                        </td>
                        <td className="num text-right">{o.price ? fmtPrice(o.price) : '市价'}</td>
                        <td>
                          <Badge tone={o.status === 'FILLED' ? 'success' : o.status === 'CANCELED' ? 'neutral' : 'info'}>
                            {o.status_label}
                          </Badge>
                        </td>
                        <td className="text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {o.editable && (
                              <Button
                                variant="secondary"
                                size="xs"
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
                                size="xs"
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
            )}
          </Card>
        );

      case 'heatmap': {
        const h = resolveWidgetChartHeight(widget, { sm: 220, md: 300, lg: 380, xl: 480, auto: 300 });
        return (
          <Card title={widget.title || '持仓市值热力图'} subtitle={widget.subtitle}>
            <HoldingsHeatmap positions={filteredPositions} height={h} />
          </Card>
        );
      }

      case 'dividend_bars': {
        const h = resolveWidgetChartHeight(widget, { sm: 150, md: 184, lg: 240, xl: 300, auto: 184 });
        return (
          <Card title={widget.title || '近 12 个月派息现金流'} subtitle={widget.subtitle}>
            <DividendBarChart positions={filteredPositions} privacy={privacy} height={h} />
          </Card>
        );
      }

      default:
        return null;
    }
  };

  return (
    <WorkspaceGrid
      page="portfolio"
      filterWidget={filterWidget}
      resolveWidgetSpan={resolveWidgetSpan}
      headerSlot={
        <PageHeaderCard<PortfolioTab>
          title="持仓组合"
          badge={acctQuery ? <Badge tone="info">{acctQuery}</Badge> : <Badge tone="neutral">{positions.length} 只标的</Badge>}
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
              <Button variant="primary" size="sm" onClick={() => onOpenTrade()}>
                <Plus className="h-3.5 w-3.5" /> 新建美股/碎股委托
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
  );
};
