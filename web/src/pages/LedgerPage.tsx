import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Coins,
  Download,
  FileSpreadsheet,
  ListOrdered,
  RefreshCw,
  Scissors,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { usePreferences } from '../context/PreferencesContext';
import { useWorkspaceEditState, type WidgetInstance, type WidgetSpan } from '../context/WorkspaceLayoutContext';
import {
  useInvalidatePortfolio,
  useLedgerDividendsQuery,
  useLedgerTaxLotsQuery,
  useLedgerTransactionsQuery,
} from '../hooks/useAppQueries';
import { useSymbolPrefetch } from '../hooks/useSymbolPrefetch';
import type { BrokerTransaction, CostBasisMethod, StateResponse } from '../types/api';
import { directionColor, fmtMoney, fmtPct, fmtPrice, fmtQty, maskMoneyInText } from '../utils/format';
import { scopePortfolio } from '../utils/portfolioScope';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { LazyCustomWidget } from '../components/workspace/LazyCustomWidget';
import { resolveWidgetChartHeight, WorkspaceGrid } from '../components/workspace/WorkspaceGrid';

const DividendBarChart = lazy(() =>
  import('../components/charts/DividendBarChart').then((m) => ({ default: m.DividendBarChart }))
);
const DividendTimelinePanel = lazy(() =>
  import('../components/portfolio/DividendTimelinePanel').then((m) => ({ default: m.DividendTimelinePanel }))
);
const DividendTaxBreakdownBar = lazy(() =>
  import('../components/tax/DividendTaxBreakdownBar').then((m) => ({ default: m.DividendTaxBreakdownBar }))
);
const TaxHarvestPanel = lazy(() =>
  import('../components/tax/TaxHarvestPanel').then((m) => ({ default: m.TaxHarvestPanel }))
);
const SymbolSearchInput = lazy(() =>
  import('../components/ui/SymbolSearchInput').then((m) => ({ default: m.SymbolSearchInput }))
);
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  DeltaPill,
  EmptyState,
  PageHeaderCard,
  ProgressBar,
  QueryErrorPanel,
  SectionHeader,
  SegmentedControl,
  SelectPopover,
  Skeleton,
  StatTile,
} from '../components/ui/Primitives';
import { TickerBadge } from '../components/ui/TickerBadge';

type LedgerTab = 'tax_lots' | 'harvest' | 'dividends' | 'transactions';
const LEDGER_TABS: LedgerTab[] = ['tax_lots', 'harvest', 'dividends', 'transactions'];

function txBadgeTone(t: BrokerTransaction): 'up' | 'down' | 'accent' | 'info' | 'warning' | 'neutral' {
  if (t.side === 'BUY') return 'up';
  if (t.side === 'SELL') return 'down';
  if (t.tx_type === 'DIVIDEND') return 'accent';
  if (t.tx_type === 'DEPOSIT') return 'info';
  if (t.tx_type === 'INTEREST') return 'warning';
  return 'neutral';
}

export const LedgerPage: React.FC<{
  state?: StateResponse;
  isDemo: boolean;
  canTrade?: boolean;
  onQuickPeek?: (symbol: string) => void;
  onOpenTrade?: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = ({ state, isDemo, canTrade = false, onQuickPeek, onOpenTrade, onSync }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { privacy, accountScope, ledgerMethod, setLedgerMethod, toast } = usePreferences();
  const { editMode } = useWorkspaceEditState();
  const invalidate = useInvalidatePortfolio();
  const { getPrefetchHandlers } = useSymbolPrefetch(Boolean(state?.portfolio), canTrade);

  const rawTab = searchParams.get('tab') as LedgerTab | null;
  const tab: LedgerTab = rawTab && LEDGER_TABS.includes(rawTab) ? rawTab : 'tax_lots';
  const [days, setDays] = useState(0);
  const [txType, setTxType] = useState('ALL');
  const [txSymbol, setTxSymbol] = useState('');
  const [debouncedTxSymbol, setDebouncedTxSymbol] = useState('');
  const [expandedTrade, setExpandedTrade] = useState<Record<string, boolean>>({});
  const [syncingTx, setSyncingTx] = useState(false);

  useEffect(() => {
    const trimmed = txSymbol.trim();
    if (!trimmed) {
      setDebouncedTxSymbol('');
      return;
    }
    const timer = window.setTimeout(() => setDebouncedTxSymbol(trimmed), 250);
    return () => window.clearTimeout(timer);
  }, [txSymbol]);

  const scopedPositions = useMemo(
    () => scopePortfolio(state?.portfolio, { accountScope })?.positions ?? [],
    [state?.portfolio, accountScope]
  );

  const changeTab = (next: LedgerTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'tax_lots') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  const {
    data: lotsData,
    isLoading: lotsLoading,
    isError: lotsError,
    error: lotsErrObj,
    refetch: refetchLots,
  } = useLedgerTaxLotsQuery(
    ledgerMethod,
    accountScope,
    days,
    true
  );
  const {
    data: txData,
    isLoading: txLoading,
    isError: txError,
    error: txErrObj,
    refetch: refetchTx,
  } = useLedgerTransactionsQuery(
    { type: txType, symbol: debouncedTxSymbol, account: accountScope, days },
    tab === 'transactions' || editMode
  );
  const {
    data: divData,
    isLoading: divLoading,
    isError: divError,
    error: divErrObj,
    refetch: refetchDiv,
  } = useLedgerDividendsQuery(
    accountScope,
    tab === 'dividends' || editMode
  );

  const curMonth = new Date().getMonth() + 1;
  const inCnFilingWindow = curMonth >= 3 && curMonth <= 6;
  const prevTaxYear = new Date().getFullYear() - 1;

  const handleExportTaxCsv = async () => {
    const { buildAnnualTaxSummaryCsv } = await import('../components/tax/DividendTaxBreakdownBar');
    const csv = buildAnnualTaxSummaryCsv({
      summary: lotsData?.summary,
      divData,
      method: ledgerMethod,
      accountScope,
      year: inCnFilingWindow ? prevTaxYear : new Date().getFullYear(),
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `folio-cn-tax-summary-${inCnFilingWindow ? prevTaxYear : new Date().getFullYear()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
    toast('已导出 CN 年度报税汇总 CSV（含 20% 利得税与 10% 预扣/补缴估算）', 'success');
  };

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
    return widget.span;
  };

  const renderTermBadge = (term: 'SHORT' | 'LONG' | 'MIXED') => {
    if (term === 'LONG') return <Badge tone="success" dot>LONG</Badge>;
    if (term === 'MIXED') return <Badge tone="accent">MIXED</Badge>;
    return <Badge tone="neutral">SHORT</Badge>;
  };

  const renderWidget = (widget: WidgetInstance): React.ReactNode => {
    if (widget.type.startsWith('custom_')) {
      return (
        <LazyCustomWidget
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
      case 'ledger_kpis': {
        const winRate =
          summary?.win_rate_pct !== null && summary?.win_rate_pct !== undefined ? summary.win_rate_pct : null;
        const totalRealized = summary?.total_realized_pl ?? 0;
        const estCnCapGainsTax = Math.max(0, totalRealized) * 0.2;
        return (
          <section className="metric-ribbon grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 overflow-hidden">
            {/* Hero Realized P&L */}
            <div className="p-4 sm:p-5 flex flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="eyebrow">已实现总盈亏 ({ledgerMethod.toUpperCase()})</span>
                <Badge tone="accent">{ledgerMethod.toUpperCase()}</Badge>
              </div>
              <div
                className="num text-[28px] sm:text-[32px] font-semibold tracking-tight leading-none"
                style={{ color: directionColor(summary?.total_realized_pl) }}
              >
                {fmtMoney(totalRealized, privacy, true)}
              </div>
              <div className="space-y-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="num">已平仓 {summary?.total_trades ?? 0} 笔</span>
                  {summary && summary.total_trades > 0 && (
                    <span className="num">
                      · {summary.win_count} 盈 / {summary.loss_count} 亏
                    </span>
                  )}
                </div>
                <div className="num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  CN 20% 预计利得税参考：{fmtMoney(estCnCapGainsTax, privacy)}
                </div>
              </div>
            </div>

            {/* Short vs Long Term Capital Gains */}
            <div
              className="p-4 sm:p-5 flex flex-col justify-between gap-2.5 border-t sm:border-t-0 sm:border-l"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="eyebrow">短期 vs 长期资本利得</div>
              <div className="grid grid-cols-2 gap-3 pt-0.5">
                <div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    短期 (&le;365d)
                  </div>
                  <div
                    className="num text-[17px] font-semibold tracking-tight mt-0.5 truncate"
                    style={{ color: directionColor(summary?.short_term_pl) }}
                  >
                    {fmtMoney(summary?.short_term_pl ?? 0, privacy, true)}
                  </div>
                </div>
                <div className="pl-3" style={{ borderLeft: '1px solid var(--border)' }}>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    长期 (&gt;365d)
                  </div>
                  <div
                    className="num text-[17px] font-semibold tracking-tight mt-0.5 truncate"
                    style={{ color: directionColor(summary?.long_term_pl) }}
                  >
                    {fmtMoney(summary?.long_term_pl ?? 0, privacy, true)}
                  </div>
                </div>
              </div>
            </div>

            {/* Win Rate & Profit Factor */}
            <div
              className="p-4 sm:p-5 flex flex-col justify-between gap-2.5 border-t xl:border-t-0 xl:border-l"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="eyebrow">交易胜率 / 盈亏比</span>
                <span className="num text-[11.5px] font-semibold" style={{ color: 'var(--accent)' }}>
                  PF {summary?.profit_factor?.toFixed(2) ?? '—'}
                </span>
              </div>
              <div className="num text-[26px] sm:text-[28px] font-semibold tracking-tight leading-none">
                {winRate !== null ? `${winRate.toFixed(1)}%` : '—'}
              </div>
              <div className="space-y-1.5">
                <ProgressBar value={winRate !== null ? Math.max(0, Math.min(100, winRate)) : 0} height="xs" />
                <div className="flex items-center justify-between text-[11.5px] num" style={{ color: 'var(--text-muted)' }}>
                  <span>均盈 {fmtMoney(summary?.avg_win ?? 0, privacy)}</span>
                  <span>均亏 {fmtMoney(summary?.avg_loss ?? 0, privacy)}</span>
                </div>
              </div>
            </div>

            {/* Fees & Margin Interest */}
            <div
              className="p-4 sm:p-5 flex flex-col justify-between gap-2.5 border-t sm:border-l xl:border-t-0"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="eyebrow">手续费 & 融资利息支出</div>
              <div className="num text-[26px] sm:text-[28px] font-semibold tracking-tight leading-none">
                {fmtMoney(summary?.total_fees ?? 0, privacy)}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs num" style={{ color: 'var(--text-muted)' }}>
                <span>利息 {fmtMoney(summary?.margin_interest ?? 0, privacy)}</span>
                <span>· 净入金 {fmtMoney(summary?.net_deposits ?? 0, privacy)}</span>
              </div>
            </div>
          </section>
        );
      }

      case 'ledger_realized': {
        const realizedTrades = lotsData?.realized_trades ?? [];
        return (
          <Card
            icon={<FileSpreadsheet className="h-4 w-4" />}
            title={widget.title || '已实现交易配对明细'}
            subtitle={widget.subtitle || `按分账户隔离计算，当前配对算法：${ledgerMethod.toUpperCase()}（同价位优先旧仓）`}
          >
            {lotsError && !lotsData ? (
              <QueryErrorPanel title="已实现交易加载失败" error={lotsErrObj} onRetry={refetchLots} />
            ) : lotsLoading ? (
              <Skeleton className="h-56" />
            ) : realizedTrades.length === 0 ? (
              <EmptyState title="当前窗口暂无已平仓卖出记录" />
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto max-h-[460px] overflow-y-auto">
                  <table className="w-full dense-table text-left">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        <th>标的 / 日期</th>
                        <th>账户</th>
                        <th className="text-right">卖出股数</th>
                        <th className="text-right">卖价 / 匹配成本</th>
                        <th className="text-right">已实现盈亏</th>
                        <th className="text-right">税期</th>
                      </tr>
                    </thead>
                    <tbody>
                      {realizedTrades.map((tr) => {
                        const isExp = Boolean(expandedTrade[tr.tx_id]);
                        return (
                          <React.Fragment key={tr.tx_id}>
                            <tr
                              tabIndex={0}
                              onClick={() => setExpandedTrade((p) => ({ ...p, [tr.tx_id]: !p[tr.tx_id] }))}
                              onKeyDown={(e) => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setExpandedTrade((p) => ({ ...p, [tr.tx_id]: !p[tr.tx_id] }));
                                }
                              }}
                              className="cursor-pointer"
                            >
                              <td>
                                <div className="flex items-center gap-2">
                                  <span
                                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg"
                                    style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
                                  >
                                    {isExp ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                                  </span>
                                  <TickerBadge symbol={tr.symbol} size="sm" />
                                  <div>
                                    <button
                                      type="button"
                                      {...getPrefetchHandlers(tr.symbol)}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        navigate(`/research/${encodeURIComponent(tr.symbol)}`);
                                      }}
                                      className="num text-[13.5px] font-bold cursor-pointer hover:underline"
                                    >
                                      {tr.symbol}
                                    </button>
                                    <div className="num text-xs whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                                      {tr.trade_date}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                                {tr.account_label}
                              </td>
                              <td className="num text-right font-semibold">{privacy ? '••••' : tr.quantity_text}</td>
                              <td className="num text-right text-xs">
                                <div className="font-semibold text-[13px]">{fmtPrice(tr.sell_price)}</div>
                                <div style={{ color: 'var(--text-muted)' }}>成本 {fmtPrice(tr.avg_cost_basis, privacy)}</div>
                              </td>
                              <td className="num text-right">
                                <div className="font-semibold" style={{ color: directionColor(tr.realized_pl) }}>
                                  {fmtMoney(tr.realized_pl, privacy, true)}
                                </div>
                                <div className="mt-0.5">
                                  <DeltaPill value={tr.realized_pct} text={fmtPct(tr.realized_pct)} />
                                </div>
                              </td>
                              <td className="text-right">{renderTermBadge(tr.term)}</td>
                            </tr>
                            {isExp &&
                              tr.matched_lots.map((ml) => (
                                <tr
                                  key={`${tr.tx_id}-${ml.lot_id}`}
                                  data-expanded-sub="true"
                                  style={{ backgroundColor: 'var(--surface-subtle)' }}
                                >
                                  <td
                                    colSpan={2}
                                    className="pl-11 num text-xs"
                                    style={{
                                      color: 'var(--text-secondary)',
                                      boxShadow: 'inset 2.5px 0 0 var(--accent)',
                                    }}
                                  >
                                    <span className="inline-flex items-center gap-2">
                                      <span
                                        className="h-1.5 w-1.5 rounded-full shrink-0"
                                        style={{ backgroundColor: 'var(--accent)' }}
                                      />
                                      <span>
                                        抵扣批次开仓：{ml.open_date} · 持有 {ml.holding_days} 天 ({ml.term})
                                      </span>
                                    </span>
                                  </td>
                                  <td className="num text-right text-xs font-medium">{fmtQty(ml.quantity, privacy)}</td>
                                  <td className="num text-right text-xs" style={{ color: 'var(--text-muted)' }}>
                                    成本 {fmtPrice(ml.unit_cost, privacy)}
                                  </td>
                                  <td
                                    className="num text-right text-xs font-semibold"
                                    style={{ color: directionColor(ml.realized_pl) }}
                                  >
                                    {fmtMoney(ml.realized_pl, privacy, true)}
                                  </td>
                                  <td className="text-right">{renderTermBadge(ml.term)}</td>
                                </tr>
                              ))}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Editorial Hairline List */}
                <div className="md:hidden divide-y border-t -mx-2">
                  {realizedTrades.map((tr) => {
                    const isExp = Boolean(expandedTrade[tr.tx_id]);
                    return (
                      <div key={tr.tx_id} className="px-2.5 py-3.5 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <TickerBadge symbol={tr.symbol} size="sm" />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  {...getPrefetchHandlers(tr.symbol)}
                                  onClick={() => navigate(`/research/${encodeURIComponent(tr.symbol)}`)}
                                  className="num text-[15px] font-bold cursor-pointer hover:underline"
                                >
                                  {tr.symbol}
                                </button>
                                {renderTermBadge(tr.term)}
                              </div>
                              <div className="num text-xs truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                {tr.trade_date} · {tr.account_label}
                              </div>
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <div
                              className="num text-[16px] font-semibold tracking-tight"
                              style={{ color: directionColor(tr.realized_pl) }}
                            >
                              {fmtMoney(tr.realized_pl, privacy, true)}
                            </div>
                            <div className="mt-1 flex justify-end">
                              <DeltaPill value={tr.realized_pct} text={fmtPct(tr.realized_pct)} />
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
                          <div>
                            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              卖出股数
                            </div>
                            <div className="num font-semibold mt-0.5">{privacy ? '••••' : tr.quantity_text}</div>
                          </div>
                          <div>
                            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              卖出均价
                            </div>
                            <div className="num font-semibold mt-0.5">{fmtPrice(tr.sell_price)}</div>
                          </div>
                          <div className="text-right">
                            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              匹配成本
                            </div>
                            <div className="num font-semibold mt-0.5">{fmtPrice(tr.avg_cost_basis, privacy)}</div>
                          </div>
                        </div>

                        {tr.matched_lots.length > 0 && (
                          <div>
                            <button
                              type="button"
                              onClick={() => setExpandedTrade((p) => ({ ...p, [tr.tx_id]: !p[tr.tx_id] }))}
                              className="press w-full flex items-center justify-between h-8 px-3 rounded-[var(--radius-control)] text-xs font-semibold cursor-pointer bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text)] transition-colors"
                              style={{
                                boxShadow: 'inset 0 0 0 1px var(--border)',
                              }}
                            >
                              <span>配对税批明细 ({tr.matched_lots.length} 批)</span>
                              {isExp ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                            </button>

                            {isExp && (
                              <div
                                className="mt-2 rounded-[var(--radius-control)] divide-y overflow-hidden"
                                style={{
                                  backgroundColor: 'var(--surface-subtle)',
                                  boxShadow: 'inset 2.5px 0 0 var(--accent), inset 0 0 0 1px var(--border)',
                                }}
                              >
                                {tr.matched_lots.map((ml) => (
                                  <div
                                    key={`${tr.tx_id}-${ml.lot_id}`}
                                    className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs"
                                  >
                                    <div className="space-y-0.5">
                                      <div className="num font-medium">
                                        开仓 {ml.open_date} · 持有 {ml.holding_days} 天
                                      </div>
                                      <div className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                                        {fmtQty(ml.quantity, privacy)} 股 @ 成本 {fmtPrice(ml.unit_cost, privacy)}
                                      </div>
                                    </div>
                                    <div className="text-right shrink-0 space-y-1">
                                      <div
                                        className="num font-semibold"
                                        style={{ color: directionColor(ml.realized_pl) }}
                                      >
                                        {fmtMoney(ml.realized_pl, privacy, true)}
                                      </div>
                                      {renderTermBadge(ml.term)}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </Card>
        );
      }

      case 'ledger_open_lots': {
        const openLots = lotsData?.open_lots ?? [];
        return (
          <Card
            icon={<CalendarClock className="h-4 w-4" />}
            title={widget.title || '未平仓库存税务批次 (Open Tax Lots)'}
            subtitle={widget.subtitle || '按当前算法排出下一笔卖出将最先扣减的批次'}
            action={
              <Button variant="soft" size="xs" onClick={() => changeTab('harvest')}>
                <Scissors className="h-3.5 w-3.5" /> 税损收割与洗售扫描 →
              </Button>
            }
          >
            {lotsError && !lotsData ? (
              <QueryErrorPanel title="未平仓税务批次加载失败" error={lotsErrObj} onRetry={refetchLots} />
            ) : lotsLoading ? (
              <Skeleton className="h-56" />
            ) : openLots.length === 0 ? (
              <EmptyState title="暂无未平仓税务批次" />
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto max-h-[460px] overflow-y-auto">
                  <table className="w-full dense-table text-left">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        <th>标的 / 开仓日</th>
                        <th className="text-right">余量</th>
                        <th className="text-right">单位成本</th>
                        <th className="text-right">税期</th>
                      </tr>
                    </thead>
                    <tbody>
                      {openLots.map((l) => (
                        <tr
                          key={l.lot_id}
                          {...getPrefetchHandlers(l.symbol)}
                          onClick={() => navigate(`/research/${encodeURIComponent(l.symbol)}`)}
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget) return;
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              navigate(`/research/${encodeURIComponent(l.symbol)}`);
                            }
                          }}
                          className="cursor-pointer"
                        >
                          <td>
                            <div className="flex items-center gap-2.5">
                              <TickerBadge symbol={l.symbol} size="sm" />
                              <div className="min-w-0">
                                <div className="num text-[13.5px] font-bold">{l.symbol}</div>
                                <div className="num text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                                  {l.account_label} · {l.open_date} ({l.holding_days}天)
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="num text-right font-semibold">{privacy ? '••••' : l.quantity_text}</td>
                          <td className="num text-right">
                            <div className="font-semibold">{fmtPrice(l.unit_cost, privacy)}</div>
                            <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                              总成本 {fmtMoney(l.total_cost, privacy)}
                            </div>
                          </td>
                          <td className="text-right">{renderTermBadge(l.term)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Editorial Hairline List */}
                <div className="md:hidden divide-y border-t -mx-2">
                  {openLots.map((l) => (
                    <div
                      key={l.lot_id}
                      {...getPrefetchHandlers(l.symbol)}
                      onClick={() => navigate(`/research/${encodeURIComponent(l.symbol)}`)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          navigate(`/research/${encodeURIComponent(l.symbol)}`);
                        }
                      }}
                      className="row-hover px-2.5 py-3 space-y-1.5 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <TickerBadge symbol={l.symbol} size="sm" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="num text-[14.5px] font-bold">{l.symbol}</span>
                              {renderTermBadge(l.term)}
                            </div>
                            <div className="num text-xs truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              {l.account_label}
                            </div>
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div className="num text-[15px] font-semibold">{fmtPrice(l.unit_cost, privacy)}</div>
                          <div className="num text-xs" style={{ color: 'var(--text-muted)' }}>
                            余量 {privacy ? '••••' : l.quantity_text} 股
                          </div>
                        </div>
                      </div>

                      <div
                        className="flex items-center justify-between text-xs num"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <span>
                          开仓 {l.open_date} · 持有 {l.holding_days} 天
                        </span>
                        <span>总成本 {fmtMoney(l.total_cost, privacy)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        );
      }

      case 'ledger_transactions': {
        const items = txData?.items ?? [];
        return (
          <Card
            icon={<ListOrdered className="h-4 w-4" />}
            title={widget.title || '全券商流水总账'}
            subtitle={widget.subtitle || '统一聚合 Schwab + IBKR 买卖成交、派息、ACH 出入金与融资利息'}
            action={
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <Suspense fallback={<Skeleton className="h-9 flex-1 sm:flex-none sm:w-48 rounded-xl" />}>
                  <SymbolSearchInput
                    value={txSymbol}
                    onChange={setTxSymbol}
                    onSelect={(sym) => setTxSymbol(sym)}
                    size="md"
                    alignRight
                    className="flex-1 sm:flex-none sm:w-48"
                    placeholder="筛选代码 / 中文名"
                  />
                </Suspense>
                <SegmentedControl<string>
                  size="sm"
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
            {txError && !txData ? (
              <QueryErrorPanel title="成交流水加载失败" error={txErrObj} onRetry={refetchTx} />
            ) : txLoading ? (
              <Skeleton className="h-60" />
            ) : items.length === 0 ? (
              <EmptyState title="暂无流水记录" />
            ) : (
              <>
                {/* Desktop Transactions Table */}
                <div className="hidden md:block overflow-x-auto max-h-[480px] overflow-y-auto">
                  <table className="w-full dense-table text-left">
                    <thead className="sticky top-0 z-10">
                      <tr>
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
                      {items.map((t) => (
                        <tr key={t.tx_id}>
                          <td className="num whitespace-nowrap font-medium">{t.trade_date}</td>
                          <td className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                            {t.account_label}
                          </td>
                          <td>
                            <Badge tone={txBadgeTone(t)}>{t.side || t.tx_type}</Badge>
                          </td>
                          <td>
                            {t.symbol ? (
                              <button
                                type="button"
                                {...getPrefetchHandlers(t.symbol)}
                                onClick={() => navigate(`/research/${encodeURIComponent(t.symbol)}`)}
                                className="inline-flex items-center gap-2 num font-bold text-[13.5px] cursor-pointer hover:underline"
                              >
                                <TickerBadge symbol={t.symbol} size="xs" />
                                <span>{t.symbol}</span>
                              </button>
                            ) : (
                              <span style={{ color: 'var(--text-muted)' }}>—</span>
                            )}
                          </td>
                          <td className="num text-right font-medium">
                            {t.quantity > 0 ? `${fmtQty(t.quantity, privacy)} @ ${fmtPrice(t.price)}` : '—'}
                          </td>
                          <td
                            className="num text-right font-semibold"
                            style={{ color: directionColor(t.net_amount) }}
                          >
                            {fmtMoney(t.net_amount, privacy, true)}
                          </td>
                          <td className="text-xs truncate max-w-[280px]" style={{ color: 'var(--text-muted)' }}>
                            {maskMoneyInText(t.description, privacy)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Transactions Editorial Hairline List */}
                <div className="md:hidden divide-y border-t -mx-2">
                  {items.map((t) => (
                    <div key={t.tx_id} className="px-2.5 py-3 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {t.symbol && <TickerBadge symbol={t.symbol} size="sm" />}
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <Badge tone={txBadgeTone(t)}>{t.side || t.tx_type}</Badge>
                              {t.symbol ? (
                                <button
                                  type="button"
                                  {...getPrefetchHandlers(t.symbol)}
                                  onClick={() => navigate(`/research/${encodeURIComponent(t.symbol)}`)}
                                  className="num text-[14.5px] font-bold cursor-pointer hover:underline"
                                >
                                  {t.symbol}
                                </button>
                              ) : (
                                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                                  现金与账户流水
                                </span>
                              )}
                            </div>
                            <div className="num text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                              {t.trade_date} · {t.account_label}
                            </div>
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div
                            className="num text-[16px] font-semibold tracking-tight"
                            style={{ color: directionColor(t.net_amount) }}
                          >
                            {fmtMoney(t.net_amount, privacy, true)}
                          </div>
                          {t.quantity > 0 && (
                            <div className="num text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                              {fmtQty(t.quantity, privacy)} @ {fmtPrice(t.price)}
                            </div>
                          )}
                        </div>
                      </div>

                      {t.description && (
                        <div className="text-xs leading-snug" style={{ color: 'var(--text-muted)' }}>
                          {maskMoneyInText(t.description, privacy)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        );
      }

      case 'ledger_dividends': {
        const received = divData?.received ?? [];
        const upcoming = divData?.upcoming_45d ?? [];
        return (
          <Card
            icon={<Coins className="h-4 w-4" />}
            title={widget.title || '股息入账与未来 45 天预计派息'}
            subtitle={widget.subtitle || '真实到账现金分红、税后净到手拆解与持仓除息日程跟踪'}
          >
            <div className="space-y-5">
              {/* De-cardified 4-Column Hairline Dividend KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 border-b pb-4">
                <div className="pr-3 py-1.5">
                  <StatTile
                    size="lg"
                    label="已真实入账股息"
                    value={fmtMoney(divData?.received_total ?? 0, privacy)}
                    valueColor="var(--accent)"
                    hint={`共 ${received.length} 笔入账记录`}
                  />
                </div>
                <div className="px-3 py-1.5 border-l">
                  <StatTile
                    size="lg"
                    label="未来 45 天税前预计"
                    value={fmtMoney(divData?.projected_45d ?? 0, privacy)}
                    valueColor="var(--accent)"
                    hint={`${upcoming.length} 笔除息预告`}
                  />
                </div>
                <div className="pr-3 lg:px-3 py-1.5 border-t lg:border-t-0 lg:border-l">
                  <StatTile
                    size="lg"
                    label="预估年化税前股息"
                    value={fmtMoney(divData?.projected_annual ?? 0, privacy)}
                    hint="按当前持股推算"
                  />
                </div>
                <div className="px-3 py-1.5 border-t lg:border-t-0 border-l">
                  <StatTile
                    size="lg"
                    label="组合税前股息率"
                    value={`${(divData?.portfolio_yield ?? 0).toFixed(2)}%`}
                    hint={
                      divData?.est_net_yield_pct != null
                        ? `税后净 ≈ ${divData.est_net_yield_pct.toFixed(2)}%`
                        : 'TTM 加权股息率'
                    }
                  />
                </div>
              </div>

              <Suspense fallback={<Skeleton className="h-24" />}>
                <DividendTaxBreakdownBar data={divData} privacy={privacy} />
              </Suspense>

              {divError && !divData ? (
                <QueryErrorPanel title="股息账本加载失败" error={divErrObj} onRetry={refetchDiv} />
              ) : divLoading ? (
                <Skeleton className="h-48" />
              ) : (
                <div className="space-y-6">
                  {/* Monthly Dividend Calendar & Cashflow Timeline */}
                  <div className="pb-5" style={{ borderBottom: '1px solid var(--border)' }}>
                    <Suspense fallback={<Skeleton className="h-48" />}>
                      <DividendTimelinePanel
                        data={divData}
                        privacy={privacy}
                        onSelectSymbol={(sym) =>
                          onQuickPeek ? onQuickPeek(sym) : navigate(`/research/${encodeURIComponent(sym)}`)
                        }
                      />
                    </Suspense>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {/* Received Dividends Panel (de-cardified hairline column) */}
                  <div className="space-y-3">
                    <SectionHeader
                      title="已收股息流水（真实入账）"
                      action={<Badge tone="neutral">{received.length} 笔</Badge>}
                    />
                    {received.length === 0 ? (
                      <EmptyState title="暂无已到账股息流水" />
                    ) : (
                      <>
                        <div className="hidden md:block overflow-x-auto max-h-[340px] overflow-y-auto">
                          <table className="w-full dense-table text-left">
                            <thead className="sticky top-0 z-10">
                              <tr>
                                <th>到账日</th>
                                <th>标的</th>
                                <th>账户</th>
                                <th className="text-right">净金额</th>
                              </tr>
                            </thead>
                            <tbody>
                              {received.map((d) => {
                                const sym = d.symbol.trim();
                                return (
                                  <tr key={d.tx_id}>
                                    <td className="num font-medium">{d.date}</td>
                                    <td>
                                      {sym ? (
                                        <button
                                          type="button"
                                          {...getPrefetchHandlers(sym)}
                                          onClick={() => navigate(`/research/${encodeURIComponent(sym)}`)}
                                          title={maskMoneyInText(d.description || sym, privacy)}
                                          className="num font-bold cursor-pointer hover:underline"
                                        >
                                          {sym}
                                        </button>
                                      ) : (
                                        <span
                                          className="text-xs font-medium"
                                          style={{ color: 'var(--text-secondary)' }}
                                          title={d.description ? maskMoneyInText(d.description, privacy) : undefined}
                                        >
                                          {maskMoneyInText(d.description || '—', privacy)}
                                        </span>
                                      )}
                                    </td>
                                    <td className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                                      {d.account_label}
                                    </td>
                                    <td
                                      className="num text-right font-semibold"
                                      style={{ color: 'var(--accent)' }}
                                    >
                                      {fmtMoney(d.net_amount, privacy, true)}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        <div className="md:hidden space-y-2">
                          {received.map((d) => {
                            const sym = d.symbol.trim();
                            return (
                              <div
                                key={d.tx_id}
                                {...(sym ? getPrefetchHandlers(sym) : {})}
                                role={sym ? 'button' : undefined}
                                tabIndex={sym ? 0 : undefined}
                                onClick={sym ? () => navigate(`/research/${encodeURIComponent(sym)}`) : undefined}
                                onKeyDown={
                                  sym
                                    ? (e) => {
                                        if (e.target !== e.currentTarget) return;
                                        if (e.key === 'Enter' || e.key === ' ') {
                                          e.preventDefault();
                                          navigate(`/research/${encodeURIComponent(sym)}`);
                                        }
                                      }
                                    : undefined
                                }
                                className={`bg-[var(--surface)] rounded-xl p-3 flex items-center justify-between gap-2 ${sym ? 'row-hover cursor-pointer' : ''}`}
                                style={{
                                  boxShadow: 'inset 0 0 0 1px var(--border)',
                                }}
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  {sym && <TickerBadge symbol={sym} size="sm" />}
                                  <div className="min-w-0">
                                    <div className="num text-[14px] font-bold truncate">
                                      {sym || maskMoneyInText(d.description || '现金股息', privacy)}
                                    </div>
                                    <div className="num text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                                      {d.date} · {d.account_label}
                                    </div>
                                  </div>
                                </div>
                                <div
                                  className="num text-[15px] font-semibold shrink-0"
                                  style={{ color: 'var(--accent)' }}
                                >
                                  {fmtMoney(d.net_amount, privacy, true)}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>

                  {/* Upcoming Ex-Dividend Panel (de-cardified hairline column) */}
                  <div
                    className="space-y-3 lg:pl-6 lg:border-l"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <SectionHeader
                      title="未来 45 天预计除息"
                      action={<Badge tone="accent">{upcoming.length} 笔</Badge>}
                    />
                    {upcoming.length === 0 ? (
                      <EmptyState title="未来 45 天内暂无持仓除息安排" />
                    ) : (
                      <>
                        <div className="hidden md:block overflow-x-auto max-h-[340px] overflow-y-auto">
                          <table className="w-full dense-table text-left">
                            <thead className="sticky top-0 z-10">
                              <tr>
                                <th>除息日</th>
                                <th>标的</th>
                                <th className="text-right">持股数</th>
                                <th className="text-right">每股派息</th>
                                <th className="text-right">税前预计</th>
                              </tr>
                            </thead>
                            <tbody>
                              {upcoming.map((u, idx) => (
                                <tr key={`${u.symbol}-${u.ex_date}-${idx}`}>
                                  <td className="num font-medium">{u.ex_date}</td>
                                  <td>
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        {...getPrefetchHandlers(u.symbol)}
                                        onClick={() => navigate(`/research/${encodeURIComponent(u.symbol)}`)}
                                        className="num font-bold cursor-pointer hover:underline"
                                      >
                                        {u.symbol}
                                      </button>
                                      {u.estimated && <Badge tone="neutral">预估</Badge>}
                                    </div>
                                  </td>
                                  <td className="num text-right font-medium">{fmtQty(u.shares_held, privacy)}</td>
                                  <td className="num text-right">{fmtPrice(u.per_share)}</td>
                                  <td className="num text-right">
                                    <div className="font-semibold" style={{ color: 'var(--accent)' }}>
                                      {fmtMoney(u.projected_cash, privacy)}
                                    </div>
                                    <div className="text-[10.5px] whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                                      券商实收 ≈ {fmtMoney(u.projected_cash * 0.9, privacy)} · 税后净 ≈{' '}
                                      {fmtMoney(u.projected_cash * 0.8, privacy)}
                                    </div>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        <div className="md:hidden space-y-2">
                          {upcoming.map((u, idx) => (
                            <div
                              key={`${u.symbol}-${u.ex_date}-${idx}`}
                              {...getPrefetchHandlers(u.symbol)}
                              role="button"
                              tabIndex={0}
                              onClick={() => navigate(`/research/${encodeURIComponent(u.symbol)}`)}
                              onKeyDown={(e) => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  navigate(`/research/${encodeURIComponent(u.symbol)}`);
                                }
                              }}
                              className="bg-[var(--surface)] row-hover rounded-xl p-3 flex items-center justify-between gap-2 cursor-pointer"
                              style={{
                                boxShadow: 'inset 0 0 0 1px var(--border)',
                              }}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <TickerBadge symbol={u.symbol} size="sm" />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="num text-[14px] font-bold">{u.symbol}</span>
                                    {u.estimated && <Badge tone="neutral">预估</Badge>}
                                  </div>
                                  <div className="num text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                                    除息 {u.ex_date} · {fmtQty(u.shares_held, privacy)} 股 × {fmtPrice(u.per_share)}
                                  </div>
                                  <div className="num text-[10.5px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                    券商实收 ≈ {fmtMoney(u.projected_cash * 0.9, privacy)} · 税后净 ≈{' '}
                                    {fmtMoney(u.projected_cash * 0.8, privacy)}
                                  </div>
                                </div>
                              </div>
                              <div className="text-right shrink-0">
                                <div className="num text-[15px] font-semibold" style={{ color: 'var(--accent)' }}>
                                  {fmtMoney(u.projected_cash, privacy)}
                                </div>
                                <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                  税前预计
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                </div>
                </div>
              )}
            </div>
          </Card>
        );
      }

      case 'dividend_bars': {
        const h = resolveWidgetChartHeight(widget, { sm: 150, md: 190, lg: 250, xl: 310, auto: 184 });
        return (
          <Card
            icon={<Coins className="h-4 w-4" />}
            title={widget.title || '近 12 个月派息现金流柱图'}
            subtitle={widget.subtitle || '按月度汇总持仓历史与预估现金派息'}
          >
            <Suspense fallback={<Skeleton className="h-44" />}>
              <DividendBarChart positions={scopedPositions} privacy={privacy} height={h} />
            </Suspense>
          </Card>
        );
      }

      default:
        return null;
    }
  };

  const showBasisAndDays = tab !== 'dividends' && tab !== 'harvest';

  const headerNode = (
    <div className="space-y-3">
    <PageHeaderCard<LedgerTab>
      title="账本与分红"
      badge={
        <Badge tone="accent" dot>
          {ledgerMethod.toUpperCase()} 税务算法
        </Badge>
      }
      metrics={
        summary && tab !== 'tax_lots'
          ? [
              {
                label: '已实现总盈亏',
                value: fmtMoney(summary.total_realized_pl ?? 0, privacy, true),
                tone:
                  (summary.total_realized_pl ?? 0) > 0
                    ? 'up'
                    : (summary.total_realized_pl ?? 0) < 0
                      ? 'down'
                      : 'default',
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
          {showBasisAndDays && (
            <>
              <SegmentedControl<CostBasisMethod>
                size="sm"
                value={ledgerMethod}
                onChange={setLedgerMethod}
                options={[
                  { value: 'hifo', label: 'HIFO' },
                  { value: 'fifo', label: 'FIFO' },
                  { value: 'avg', label: '均价' },
                ]}
              />
              <SelectPopover<string>
                ariaLabel="统计时间窗口"
                size="sm"
                align="right"
                popoverMinWidth={140}
                value={String(days)}
                onChange={(v) => setDays(Number(v))}
                options={[
                  { value: '0', label: '全部历史' },
                  { value: '30', label: '近 30 天' },
                  { value: '90', label: '近 90 天' },
                  { value: '365', label: '近 1 年' },
                ]}
              />
            </>
          )}
          {(tab === 'tax_lots' || tab === 'dividends') && (
            <Button variant="secondary" size="sm" className="h-9 px-3" onClick={handleExportTaxCsv}>
              <Download className="h-3.5 w-3.5" /> 导出年度报税汇总 CSV
            </Button>
          )}
          {!isDemo && (
            <Button variant="secondary" size="sm" className="h-9 px-3.5" loading={syncingTx} onClick={handleSyncTx}>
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
          value: 'harvest',
          label: '税损收割',
          icon: <Scissors className="h-3.5 w-3.5" />,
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
    {inCnFilingWindow && (
      <AlertBanner tone="info" title={`境外所得申报窗口提醒（3 月 1 日 – 6 月 30 日）`}>
        当前处于 {prevTaxYear} 年度中国大陆境外所得自行申报期，建议提前导出券商 Activity Statement 与 Form 1042-S 税单，并核对股息 10% 预扣抵免与 20% 资本利得税。
      </AlertBanner>
    )}
    {tab === 'harvest' && editMode && (
      <AlertBanner tone="accent">
        「税损收割」为内置全宽扫描工具视图，不参与卡片拖拽；你仍可在下方编辑其余账本标签页的卡片布局，退出编辑模式后将自动恢复税损收割面板。
      </AlertBanner>
    )}
    </div>
  );

  if (tab === 'harvest' && !editMode) {
    return (
      <div className="space-y-4 pb-10">
        {headerNode}
        <Suspense fallback={<Skeleton className="h-72 rounded-[var(--radius-card)]" />}>
          <TaxHarvestPanel
            enabled
            hasPortfolio={Boolean(state?.portfolio)}
            canTrade={canTrade}
            onOpenTrade={onOpenTrade}
          />
        </Suspense>
      </div>
    );
  }

  return (
    <WorkspaceGrid
      page="ledger"
      filterWidget={filterWidget}
      resolveWidgetSpan={resolveWidgetSpan}
      headerSlot={headerNode}
      renderWidget={renderWidget}
    />
  );
};
