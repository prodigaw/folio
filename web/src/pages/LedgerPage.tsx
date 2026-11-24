import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronRight, Coins, FileSpreadsheet, ListOrdered, RefreshCw } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { usePreferences } from '../context/PreferencesContext';
import { useWorkspaceLayout, type WidgetInstance, type WidgetSpan } from '../context/WorkspaceLayoutContext';
import {
  useInvalidatePortfolio,
  useLedgerDividendsQuery,
  useLedgerTaxLotsQuery,
  useLedgerTransactionsQuery,
} from '../hooks/useAppQueries';
import type { CostBasisMethod, StateResponse } from '../types/api';
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from '../utils/format';
import { DividendBarChart } from '../components/charts/DividendBarChart';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { CustomWidgetRenderer } from '../components/workspace/CustomWidgets';
import { resolveWidgetChartHeight, WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import { Badge, Button, Card, EmptyState, PageHeaderCard, SegmentedControl, Skeleton } from '../components/ui/Primitives';
import { SymbolSearchInput } from '../components/ui/SymbolSearchInput';

type LedgerTab = 'tax_lots' | 'dividends' | 'transactions';
const LEDGER_TABS: LedgerTab[] = ['tax_lots', 'dividends', 'transactions'];

export const LedgerPage: React.FC<{
  state?: StateResponse;
  isDemo: boolean;
  canTrade?: boolean;
  onOpenTrade?: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = ({ state, isDemo, canTrade = false, onOpenTrade, onSync }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { privacy, accountScope, ledgerMethod, setLedgerMethod, toast } = usePreferences();
  const { editMode } = useWorkspaceLayout();
  const invalidate = useInvalidatePortfolio();

  const rawTab = searchParams.get('tab') as LedgerTab | null;
  const tab: LedgerTab = rawTab && LEDGER_TABS.includes(rawTab) ? rawTab : 'tax_lots';
  const [days, setDays] = useState(0);
  const [txType, setTxType] = useState('ALL');
  const [txSymbol, setTxSymbol] = useState('');
  const [expandedTrade, setExpandedTrade] = useState<Record<string, boolean>>({});
  const [syncingTx, setSyncingTx] = useState(false);

  const changeTab = (next: LedgerTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'tax_lots') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  const { data: lotsData, isLoading: lotsLoading } = useLedgerTaxLotsQuery(
    ledgerMethod,
    accountScope,
    days,
    tab === 'tax_lots' || editMode
  );
  const { data: txData, isLoading: txLoading } = useLedgerTransactionsQuery(
    { type: txType, symbol: txSymbol, account: accountScope, days },
    tab === 'transactions' || editMode
  );
  const { data: divData, isLoading: divLoading } = useLedgerDividendsQuery(
    accountScope,
    tab === 'dividends' || editMode
  );

  const handleSyncTx = async () => {
    setSyncingTx(true);
    try {
      await api.ledgerSync(90);
      invalidate();
      toast('券商交易流水、派息与出入金账本已同步', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '流水同步失败', 'danger');
    } finally {
      setSyncingTx(false);
    }
  };

  const summary = lotsData?.summary;

  const filterWidget = (widget: WidgetInstance): boolean => {
    if (tab === 'tax_lots') {
      return ['ledger_kpis', 'ledger_realized', 'ledger_open_lots'].includes(widget.type) || widget.type.startsWith('custom_');
    }
    if (tab === 'transactions') {
      return widget.type === 'ledger_transactions';
    }
    if (tab === 'dividends') {
      return ['ledger_dividends', 'dividend_bars'].includes(widget.type);
    }
    return true;
  };

  const resolveWidgetSpan = (widget: WidgetInstance): WidgetSpan => {
    if (tab === 'transactions' && widget.type === 'ledger_transactions') return 12;
    if (tab === 'dividends' && (widget.type === 'ledger_dividends' || widget.type === 'dividend_bars')) return 12;
    return widget.span;
  };

  const renderWidget = (widget: WidgetInstance): React.ReactNode => {
    if (widget.type.startsWith('custom_')) {
      return (
        <CustomWidgetRenderer
          page="ledger"
          widget={widget}
          state={state}
          canTrade={canTrade}
          onOpenTrade={onOpenTrade}
          onSync={onSync}
        />
      );
    }

    switch (widget.type) {
      case 'ledger_kpis':
        return (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="workstation-panel p-3.5">
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                已实现总盈亏 ({ledgerMethod.toUpperCase()})
              </div>
              <div
                className="num text-xl font-bold mt-1"
                style={{ color: (summary?.total_realized_pl ?? 0) >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
              >
                {fmtMoney(summary?.total_realized_pl ?? 0, privacy, true)}
              </div>
              <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                已平仓 {summary?.total_trades ?? 0} 笔
              </div>
            </div>

            <div className="workstation-panel p-3.5">
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                短期 vs 长期资本利得
              </div>
              <div className="num text-sm font-bold mt-1">短 {fmtMoney(summary?.short_term_pl ?? 0, privacy, true)}</div>
              <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                长 (&gt;365d) {fmtMoney(summary?.long_term_pl ?? 0, privacy, true)}
              </div>
            </div>

            <div className="workstation-panel p-3.5">
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                交易胜率 / 盈亏比
              </div>
              <div className="num text-xl font-bold mt-1">
                {summary?.win_rate_pct !== null && summary?.win_rate_pct !== undefined
                  ? `${summary.win_rate_pct.toFixed(1)}%`
                  : '—'}
              </div>
              <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Profit Factor {summary?.profit_factor?.toFixed(2) ?? '—'}
              </div>
            </div>

            <div className="workstation-panel p-3.5">
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                手续费 & 融资利息支出
              </div>
              <div className="num text-sm font-bold mt-1">{fmtMoney(summary?.total_fees ?? 0, privacy)}</div>
              <div className="num text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                利息 {fmtMoney(summary?.margin_interest ?? 0, privacy)} · 净入金 {fmtMoney(summary?.net_deposits ?? 0, privacy)}
              </div>
            </div>
          </div>
        );

      case 'ledger_realized':
        return (
          <Card
            title={widget.title || '已实现交易配对明细'}
            subtitle={widget.subtitle || `按分账户隔离计算，当前配对算法：${ledgerMethod.toUpperCase()}（同价位优先旧仓）`}
          >
            {lotsLoading ? (
              <Skeleton className="h-56" />
            ) : (lotsData?.realized_trades ?? []).length === 0 ? (
              <EmptyState title="当前窗口暂无已平仓卖出记录" />
            ) : (
              <div className="overflow-x-auto max-h-[440px] overflow-y-auto">
                <table className="w-full dense-table text-left">
                  <thead className="sticky top-0 z-10">
                    <tr style={{ borderBottom: '1px solid var(--border)' }}>
                      <th>标的 / 日期</th>
                      <th>账户</th>
                      <th className="text-right">卖出股数</th>
                      <th className="text-right">卖价 / 匹配成本</th>
                      <th className="text-right">已实现盈亏</th>
                      <th className="text-right">税期</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lotsData!.realized_trades.map((tr) => {
                      const isExp = Boolean(expandedTrade[tr.tx_id]);
                      return (
                        <React.Fragment key={tr.tx_id}>
                          <tr
                            onClick={() => setExpandedTrade((p) => ({ ...p, [tr.tx_id]: !p[tr.tx_id] }))}
                            className="cursor-pointer hover:bg-[var(--surface-hover)]"
                            style={{ borderBottom: '1px solid var(--border)' }}
                          >
                            <td>
                              <div className="flex items-center gap-1.5">
                                {isExp ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                                <span className="num font-bold">{tr.symbol}</span>
                                <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                  {tr.trade_date}
                                </span>
                              </div>
                            </td>
                            <td className="text-xs">{tr.account_label}</td>
                            <td className="num text-right">{tr.quantity_text}</td>
                            <td className="num text-right">
                              {fmtPrice(tr.sell_price)} / {fmtPrice(tr.avg_cost_basis)}
                            </td>
                            <td
                              className="num text-right font-bold"
                              style={{ color: tr.realized_pl >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                            >
                              {fmtMoney(tr.realized_pl, privacy, true)} ({fmtPct(tr.realized_pct)})
                            </td>
                            <td className="text-right">
                              <Badge tone={tr.term === 'LONG' ? 'success' : 'neutral'}>{tr.term}</Badge>
                            </td>
                          </tr>
                          {isExp &&
                            tr.matched_lots.map((ml) => (
                              <tr
                                key={`${tr.tx_id}-${ml.lot_id}`}
                                style={{ backgroundColor: 'var(--surface-subtle)', borderBottom: '1px solid var(--border)' }}
                              >
                                <td colSpan={2} className="pl-8 num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                  抵扣批次开仓：{ml.open_date} · 持有 {ml.holding_days} 天 ({ml.term})
                                </td>
                                <td className="num text-right text-[11px]">{fmtQty(ml.quantity)}</td>
                                <td className="num text-right text-[11px]">成本 {fmtPrice(ml.unit_cost)}</td>
                                <td
                                  className="num text-right text-[11px]"
                                  style={{ color: ml.realized_pl >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                                >
                                  {fmtMoney(ml.realized_pl, privacy, true)}
                                </td>
                                <td />
                              </tr>
                            ))}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        );

      case 'ledger_open_lots':
        return (
          <Card
            title={widget.title || '未平仓库存税务批次 (Open Tax Lots)'}
            subtitle={widget.subtitle || '按当前算法排出下一笔卖出将最先扣减的批次'}
          >
            {lotsLoading ? (
              <Skeleton className="h-56" />
            ) : (lotsData?.open_lots ?? []).length === 0 ? (
              <EmptyState title="暂无未平仓税务批次" />
            ) : (
              <div className="overflow-x-auto max-h-[440px] overflow-y-auto">
                <table className="w-full dense-table text-left">
                  <thead className="sticky top-0 z-10">
                    <tr style={{ borderBottom: '1px solid var(--border)' }}>
                      <th>标的 / 开仓日</th>
                      <th className="text-right">余量</th>
                      <th className="text-right">单位成本</th>
                      <th className="text-right">税期</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lotsData!.open_lots.map((l) => (
                      <tr
                        key={l.lot_id}
                        onClick={() => navigate(`/research/${encodeURIComponent(l.symbol)}`)}
                        className="cursor-pointer hover:bg-[var(--surface-hover)]"
                        style={{ borderBottom: '1px solid var(--border)' }}
                      >
                        <td>
                          <div className="num font-bold">{l.symbol}</div>
                          <div className="num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {l.account_label} · {l.open_date} ({l.holding_days}天)
                          </div>
                        </td>
                        <td className="num text-right">{l.quantity_text}</td>
                        <td className="num text-right font-semibold">{fmtPrice(l.unit_cost)}</td>
                        <td className="text-right">
                          <Badge tone={l.term === 'LONG' ? 'success' : 'neutral'}>{l.term}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        );

      case 'ledger_transactions':
        return (
          <Card
            title={widget.title || '全券商流水总账'}
            subtitle={widget.subtitle || '统一聚合 Schwab + IBKR 买卖成交、派息、ACH 出入金与融资利息'}
            action={
              <div className="flex flex-wrap items-center gap-2">
                <SymbolSearchInput
                  value={txSymbol}
                  onChange={setTxSymbol}
                  onSelect={(sym) => setTxSymbol(sym)}
                  alignRight
                  className="w-36 sm:w-44"
                  placeholder="筛选代码 / 中文名"
                />
                <SegmentedControl<string>
                  size="xs"
                  value={txType}
                  onChange={setTxType}
                  options={[
                    { value: 'ALL', label: '全部' },
                    { value: 'TRADE', label: '交易' },
                    { value: 'DIVIDEND', label: '分红' },
                    { value: 'DEPOSIT', label: '入金' },
                    { value: 'INTEREST', label: '利息' },
                  ]}
                />
              </div>
            }
          >
            {txLoading ? (
              <Skeleton className="h-60" />
            ) : (txData?.items ?? []).length === 0 ? (
              <EmptyState title="暂无流水记录" />
            ) : (
              <div className="overflow-x-auto max-h-[440px] overflow-y-auto">
                <table className="w-full dense-table text-left">
                  <thead className="sticky top-0 z-10">
                    <tr style={{ borderBottom: '1px solid var(--border)' }}>
                      <th>日期</th>
                      <th>账户</th>
                      <th>类型</th>
                      <th>标的</th>
                      <th className="text-right">数量 / 价格</th>
                      <th className="text-right">净现金流</th>
                      <th>描述</th>
                    </tr>
                  </thead>
                  <tbody>
                    {txData!.items.map((t) => (
                      <tr key={t.tx_id} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td className="num whitespace-nowrap">{t.trade_date}</td>
                        <td className="text-xs">{t.account_label}</td>
                        <td>
                          <Badge tone={t.tx_type === 'DIVIDEND' ? 'success' : t.tx_type === 'INTEREST' ? 'warning' : 'neutral'}>
                            {t.side || t.tx_type}
                          </Badge>
                        </td>
                        <td className="num font-bold">{t.symbol || '—'}</td>
                        <td className="num text-right">{t.quantity > 0 ? `${fmtQty(t.quantity)} @ ${fmtPrice(t.price)}` : '—'}</td>
                        <td
                          className="num text-right font-semibold"
                          style={{ color: t.net_amount >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                        >
                          {fmtMoney(t.net_amount, privacy, true)}
                        </td>
                        <td className="text-xs truncate max-w-[260px]" style={{ color: 'var(--text-muted)' }}>
                          {t.description}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        );

      case 'ledger_dividends':
        return (
          <Card title={widget.title || '股息入账与未来 45 天预计派息'} subtitle={widget.subtitle}>
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>已真实入账股息</div>
                  <div className="num text-base font-bold mt-0.5" style={{ color: 'var(--status-success)' }}>
                    {fmtMoney(divData?.received_total ?? 0, privacy)}
                  </div>
                </div>
                <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>未来 45 天预计派息</div>
                  <div className="num text-base font-bold mt-0.5" style={{ color: 'var(--accent)' }}>
                    {fmtMoney(divData?.projected_45d ?? 0, privacy)}
                  </div>
                </div>
                <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>预估年化现金股息</div>
                  <div className="num text-base font-bold mt-0.5">{fmtMoney(divData?.projected_annual ?? 0, privacy)}</div>
                </div>
                <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>组合综合股息率</div>
                  <div className="num text-base font-bold mt-0.5">{(divData?.portfolio_yield ?? 0).toFixed(2)}%</div>
                </div>
              </div>

              {divLoading ? (
                <Skeleton className="h-44" />
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div>
                    <div className="text-xs font-semibold mb-2">已收股息流水（真实入账）</div>
                    {(divData?.received ?? []).length === 0 ? (
                      <EmptyState title="暂无已到账股息流水" />
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full dense-table text-left">
                          <thead>
                            <tr style={{ borderBottom: '1px solid var(--border)' }}>
                              <th>到账日</th>
                              <th>标的</th>
                              <th>账户</th>
                              <th className="text-right">净金额</th>
                            </tr>
                          </thead>
                          <tbody>
                            {divData!.received.map((d) => (
                              <tr key={d.tx_id} style={{ borderBottom: '1px solid var(--border)' }}>
                                <td className="num">{d.date}</td>
                                <td className="num font-bold">{d.symbol}</td>
                                <td className="text-xs">{d.account_label}</td>
                                <td className="num text-right font-semibold" style={{ color: 'var(--market-up)' }}>
                                  {fmtMoney(d.net_amount, privacy, true)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="text-xs font-semibold mb-2">未来 45 天预计除息</div>
                    {(divData?.upcoming_45d ?? []).length === 0 ? (
                      <EmptyState title="未来 45 天内暂无持仓除息安排" />
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full dense-table text-left">
                          <thead>
                            <tr style={{ borderBottom: '1px solid var(--border)' }}>
                              <th>除息日</th>
                              <th>标的</th>
                              <th className="text-right">持股数</th>
                              <th className="text-right">每股派息</th>
                              <th className="text-right">预计到账</th>
                            </tr>
                          </thead>
                          <tbody>
                            {divData!.upcoming_45d.map((u, idx) => (
                              <tr key={`${u.symbol}-${u.ex_date}-${idx}`} style={{ borderBottom: '1px solid var(--border)' }}>
                                <td className="num">{u.ex_date}</td>
                                <td className="num font-bold">
                                  {u.symbol} {u.estimated && <Badge tone="neutral">预估</Badge>}
                                </td>
                                <td className="num text-right">{fmtQty(u.shares_held)}</td>
                                <td className="num text-right">{fmtPrice(u.per_share)}</td>
                                <td className="num text-right font-semibold" style={{ color: 'var(--accent)' }}>
                                  {fmtMoney(u.projected_cash, privacy)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </Card>
        );

      case 'dividend_bars': {
        const h = resolveWidgetChartHeight(widget, { sm: 150, md: 190, lg: 250, xl: 310, auto: 184 });
        return (
          <Card title={widget.title || '近 12 个月派息现金流柱图'} subtitle={widget.subtitle}>
            <DividendBarChart positions={state?.portfolio?.positions ?? []} privacy={privacy} height={h} />
          </Card>
        );
      }

      default:
        return null;
    }
  };

  return (
    <WorkspaceGrid
      page="ledger"
      filterWidget={filterWidget}
      resolveWidgetSpan={resolveWidgetSpan}
      headerSlot={
        <PageHeaderCard<LedgerTab>
          title="账本与分红"
          badge={<Badge tone="info">{ledgerMethod.toUpperCase()} 税务算法</Badge>}
          metrics={
            summary
              ? [
                  {
                    label: '已实现总盈亏',
                    value: fmtMoney(summary.total_realized_pl ?? 0, privacy, true),
                    tone: (summary.total_realized_pl ?? 0) >= 0 ? 'up' : 'down',
                  },
                  {
                    label: '交易胜率',
                    value:
                      summary.win_rate_pct !== null && summary.win_rate_pct !== undefined
                        ? `${summary.win_rate_pct.toFixed(1)}%`
                        : '—',
                  },
                  { label: '现金股息入账', value: fmtMoney(summary.dividends_cash ?? 0, privacy), tone: 'accent' },
                  { label: '累计手续费', value: fmtMoney(summary.total_fees ?? 0, privacy) },
                ]
              : undefined
          }
          action={
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl<CostBasisMethod>
                size="xs"
                value={ledgerMethod}
                onChange={setLedgerMethod}
                options={[
                  { value: 'hifo', label: 'HIFO' },
                  { value: 'fifo', label: 'FIFO' },
                  { value: 'avg', label: '均价' },
                ]}
              />
              <select
                aria-label="统计时间窗口"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
                className="h-8 rounded-lg px-2.5 text-xs outline-none cursor-pointer"
                style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border)' }}
              >
                <option value={0}>全部历史</option>
                <option value={30}>近 30 天</option>
                <option value={90}>近 90 天</option>
                <option value={365}>近 1 年</option>
              </select>
              {!isDemo && (
                <Button variant="secondary" size="sm" loading={syncingTx} onClick={handleSyncTx}>
                  <RefreshCw className="h-3.5 w-3.5" /> 同步流水
                </Button>
              )}
            </div>
          }
          activeTab={tab}
          onTabChange={changeTab}
          tabAriaLabel="账本视图切换"
          tabs={[
            {
              value: 'tax_lots',
              label: '已实现与税批',
              icon: <FileSpreadsheet className="h-3.5 w-3.5" />,
              badge: lotsData?.open_lots?.length || undefined,
            },
            {
              value: 'dividends',
              label: '股息账本',
              icon: <Coins className="h-3.5 w-3.5" />,
              badge: divData?.upcoming_45d?.length ? `${divData.upcoming_45d.length}笔预告` : undefined,
              badgeTone: 'accent',
            },
            {
              value: 'transactions',
              label: '成交流水',
              icon: <ListOrdered className="h-3.5 w-3.5" />,
              badge: txData?.items?.length || undefined,
            },
          ]}
        />
      }
      renderWidget={renderWidget}
    />
  );
};
