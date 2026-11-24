import React, { useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Flame,
  Layers,
  PieChart,
  Plus,
  ShieldCheck,
} from 'lucide-react';
import { usePreferences } from '../context/PreferencesContext';
import { useWorkspaceLayout, type WidgetInstance, type WidgetSpan } from '../context/WorkspaceLayoutContext';
import {
  useCalendarQuery,
  useEquityCurveQuery,
  useLedgerTaxLotsQuery,
  useMoversQuery,
  useTradeOrdersQuery,
} from '../hooks/useAppQueries';
import type { StateResponse } from '../types/api';
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from '../utils/format';
import { AllocationDonut } from '../components/charts/AllocationDonut';
import { DividendBarChart } from '../components/charts/DividendBarChart';
import { EquityCurveChart } from '../components/charts/EquityCurveChart';
import { HoldingsHeatmap } from '../components/charts/HoldingsHeatmap';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { CustomWidgetRenderer } from '../components/workspace/CustomWidgets';
import { resolveWidgetChartHeight, WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import { Badge, Button, Card, DeltaPill, PageHeaderCard } from '../components/ui/Primitives';

type CockpitTab = 'overview' | 'holdings' | 'accounts' | 'activity';
const COCKPIT_TABS: CockpitTab[] = ['overview', 'holdings', 'accounts', 'activity'];

export const CockpitPage: React.FC<{
  state?: StateResponse;
  canTrade: boolean;
  onQuickPeek: (symbol: string) => void;
  onOpenTrade: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = ({ state, canTrade, onQuickPeek, onOpenTrade, onSync }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { privacy, accountScope, curveRange, setCurveRange, benchmark, setBenchmark, ledgerMethod } = usePreferences();
  const { layout, editMode } = useWorkspaceLayout();

  const rawTab = searchParams.get('tab') as CockpitTab | null;
  const tab: CockpitTab = rawTab && COCKPIT_TABS.includes(rawTab) ? rawTab : 'overview';

  const changeTab = (next: CockpitTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'overview') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  const portfolio = state?.portfolio;
  const positions = useMemo(() => portfolio?.positions ?? [], [portfolio]);

  const scoped = useMemo(() => {
    if (!portfolio) {
      return {
        mv: 0,
        cost: 0,
        cash: 0,
        total: 0,
        dayChg: 0,
        dayPct: null as number | null,
        unPl: null as number | null,
        unPct: null as number | null,
        positions: [] as typeof positions,
      };
    }
    if (!accountScope || accountScope === 'ALL') {
      return {
        mv: portfolio.market_value,
        cost: portfolio.cost_basis,
        cash: portfolio.cash,
        total: portfolio.total_assets,
        dayChg: portfolio.day_change,
        dayPct: portfolio.day_change_pct,
        unPl: portfolio.unrealized_pl,
        unPct: portfolio.unrealized_pct,
        positions,
      };
    }
    let mv = 0;
    let cost = 0;
    let dayChg = 0;
    const filtered = [];
    for (const p of positions) {
      const lots = p.lots.filter((l) => l.account === accountScope || l.account_id === accountScope);
      if (lots.length === 0) continue;
      const lotQty = lots.reduce((s, l) => s + l.quantity, 0);
      const lotMV = lots.reduce((s, l) => s + (l.market_value ?? 0), 0);
      const lotCost = lots.reduce((s, l) => s + l.cost_basis, 0);
      const ratio = p.quantity > 0 ? lotQty / p.quantity : 0;
      mv += lotMV;
      cost += lotCost;
      dayChg += (p.day_change ?? 0) * ratio;
      filtered.push({ ...p, quantity: lotQty, market_value: lotMV, cost_basis: lotCost });
    }
    const cash = portfolio.cash_detail?.by_account?.[accountScope] ?? 0;
    const total = mv + cash;
    const prevMV = mv - dayChg;
    const dayPct = prevMV > 0 ? (dayChg / prevMV) * 100 : null;
    const unPl = mv - cost;
    const unPct = cost > 0 ? (unPl / cost) * 100 : null;
    return { mv, cost, cash, total, dayChg, dayPct, unPl, unPct, positions: filtered };
  }, [portfolio, positions, accountScope]);

  const { data: curveData, isLoading: curveLoading } = useEquityCurveQuery(
    curveRange,
    benchmark || 'SPY',
    Boolean(portfolio) && (tab === 'overview' || editMode)
  );
  const { data: ledgerData } = useLedgerTaxLotsQuery(
    ledgerMethod,
    accountScope,
    0,
    Boolean(portfolio) && (tab === 'overview' || editMode)
  );
  const { data: calData } = useCalendarQuery(14, Boolean(portfolio) && (tab === 'activity' || editMode));
  const { data: moversData } = useMoversQuery(Boolean(portfolio) && (tab === 'holdings' || editMode));
  const { data: ordersData } = useTradeOrdersQuery(14, Boolean(portfolio && canTrade && (tab === 'activity' || editMode)));

  const margins = useMemo(() => {
    const all = state?.margin_snapshots ?? [];
    if (!accountScope || accountScope === 'ALL') return all;
    return all.filter((m) => m.account_label === accountScope || m.account_id === accountScope);
  }, [state?.margin_snapshots, accountScope]);

  const sortedGainers = useMemo(
    () =>
      [...scoped.positions]
        .filter((p) => (p.day_change_pct ?? 0) > 0)
        .sort((a, b) => (b.day_change_pct ?? 0) - (a.day_change_pct ?? 0)),
    [scoped.positions]
  );
  const sortedLosers = useMemo(
    () =>
      [...scoped.positions]
        .filter((p) => (p.day_change_pct ?? 0) < 0)
        .sort((a, b) => (a.day_change_pct ?? 0) - (b.day_change_pct ?? 0)),
    [scoped.positions]
  );
  const sortedByWeight = useMemo(
    () => [...scoped.positions].sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0)),
    [scoped.positions]
  );

  const allCatalysts = useMemo(() => {
    const out: Array<{ date: string; symbol: string; kind: string; title: string; detail: string }> = [];
    for (const day of calData?.days ?? []) {
      for (const it of day.items) {
        out.push(it);
      }
    }
    return out;
  }, [calData]);

  const metrics = curveData?.metrics;
  const totalBP = margins.reduce((s, m) => s + m.buying_power, 0);
  const cashRatioPct = scoped.total > 0 ? (scoped.cash / scoped.total) * 100 : 0;
  const activeKpis = layout.features.cockpitKpis.filter((k) => k.enabled);

  const renderWidget = (widget: WidgetInstance): React.ReactNode => {
    if (widget.type.startsWith('custom_')) {
      return (
        <CustomWidgetRenderer
          page="cockpit"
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
      case 'kpi_ribbon': {
        const colsClass =
          activeKpis.length <= 2
            ? 'grid-cols-2'
            : activeKpis.length === 3
            ? 'grid-cols-1 @[460px]:grid-cols-3'
            : activeKpis.length === 4
            ? 'grid-cols-2 @[760px]:grid-cols-4'
            : activeKpis.length === 5
            ? 'grid-cols-2 @[520px]:grid-cols-3 @[960px]:grid-cols-5'
            : 'grid-cols-2 @[520px]:grid-cols-3 @[960px]:grid-cols-6';

        return (
          <div className="card-surface overflow-hidden">
            <div
              className={`grid ${colsClass}`}
              style={{ gap: '1px', backgroundColor: 'var(--border)' }}
            >
              {activeKpis.map((kpi) => {
                const cellBase = 'px-3.5 py-3 flex flex-col justify-between min-w-0';
                const cellBg = { backgroundColor: 'var(--surface)' };

                if (kpi.key === 'total_assets') {
                  return (
                    <div key={kpi.key} className={cellBase} style={cellBg}>
                      <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                        {kpi.label} {accountScope !== 'ALL' ? `(${accountScope})` : ''}
                      </div>
                      <div className="num text-[17px] sm:text-[18px] font-extrabold tracking-tight mt-1 truncate">
                        {fmtMoney(scoped.total, privacy)}
                      </div>
                      <div className="num text-[11px] mt-1 truncate" style={{ color: 'var(--text-muted)' }}>
                        持仓 {fmtMoney(scoped.mv, privacy)}
                      </div>
                    </div>
                  );
                }
                if (kpi.key === 'day_pl') {
                  return (
                    <div key={kpi.key} className={cellBase} style={cellBg}>
                      <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                        {kpi.label}
                      </div>
                      <div
                        className="num text-[17px] sm:text-[18px] font-extrabold tracking-tight mt-1 truncate"
                        style={{ color: scoped.dayChg >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                      >
                        {fmtMoney(scoped.dayChg, privacy, true)}
                      </div>
                      <div className="mt-1">
                        <DeltaPill value={scoped.dayPct} text={fmtPct(scoped.dayPct)} />
                      </div>
                    </div>
                  );
                }
                if (kpi.key === 'unrealized_pl') {
                  return (
                    <div key={kpi.key} className={cellBase} style={cellBg}>
                      <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                        {kpi.label}
                      </div>
                      <div
                        className="num text-[17px] sm:text-[18px] font-extrabold tracking-tight mt-1 truncate"
                        style={{ color: (scoped.unPl ?? 0) >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                      >
                        {fmtMoney(scoped.unPl, privacy, true)}
                      </div>
                      <div className="mt-1">
                        <DeltaPill value={scoped.unPct} text={fmtPct(scoped.unPct)} />
                      </div>
                    </div>
                  );
                }
                if (kpi.key === 'realized_pl') {
                  return (
                    <div
                      key={kpi.key}
                      className={`${cellBase} cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]`}
                      style={cellBg}
                      onClick={() => navigate('/ledger')}
                    >
                      <div className="text-[11px] font-medium flex items-center justify-between gap-1" style={{ color: 'var(--text-muted)' }}>
                        <span className="truncate">
                          {kpi.label} ({ledgerMethod.toUpperCase()})
                        </span>
                        <ArrowUpRight className="h-3 w-3 shrink-0" />
                      </div>
                      <div
                        className="num text-[17px] sm:text-[18px] font-extrabold tracking-tight mt-1 truncate"
                        style={{
                          color: (ledgerData?.summary?.total_realized_pl ?? 0) >= 0 ? 'var(--market-up)' : 'var(--market-down)',
                        }}
                      >
                        {fmtMoney(ledgerData?.summary?.total_realized_pl ?? 0, privacy, true)}
                      </div>
                      <div className="num text-[11px] mt-1 truncate" style={{ color: 'var(--text-muted)' }}>
                        胜率{' '}
                        {ledgerData?.summary?.win_rate_pct !== null && ledgerData?.summary?.win_rate_pct !== undefined
                          ? `${ledgerData.summary.win_rate_pct.toFixed(1)}%`
                          : '—'}{' '}
                        · {ledgerData?.summary?.total_trades ?? 0} 笔
                      </div>
                    </div>
                  );
                }
                if (kpi.key === 'cash_bp') {
                  return (
                    <div key={kpi.key} className={cellBase} style={cellBg}>
                      <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                        {kpi.label}
                      </div>
                      <div className="num text-[17px] sm:text-[18px] font-extrabold tracking-tight mt-1 truncate">
                        {fmtMoney(scoped.cash, privacy)}
                      </div>
                      <div className="num text-[11px] mt-1 truncate" style={{ color: 'var(--text-muted)' }}>
                        BP {fmtMoney(totalBP > 0 ? totalBP : scoped.cash, privacy)}
                      </div>
                    </div>
                  );
                }
                if (kpi.key === 'beta_yield') {
                  return (
                    <div key={kpi.key} className={cellBase} style={cellBg}>
                      <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                        {kpi.label}
                      </div>
                      <div className="num text-[17px] sm:text-[18px] font-extrabold tracking-tight mt-1">
                        {portfolio?.portfolio_beta ? portfolio.portfolio_beta.toFixed(2) : '1.08'}
                      </div>
                      <div className="num text-[11px] mt-1 truncate" style={{ color: 'var(--text-muted)' }}>
                        股息 {portfolio?.portfolio_yield ? `${portfolio.portfolio_yield.toFixed(2)}%` : '0.00%'} · 年{' '}
                        {fmtMoney(portfolio?.annual_dividend ?? 0, privacy)}
                      </div>
                    </div>
                  );
                }
                if (kpi.key === 'holding_count') {
                  return (
                    <div
                      key={kpi.key}
                      className={`${cellBase} cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]`}
                      style={cellBg}
                      onClick={() => navigate('/portfolio')}
                    >
                      <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                        {kpi.label}
                      </div>
                      <div className="num text-[17px] sm:text-[18px] font-extrabold tracking-tight mt-1">{scoped.positions.length} 只</div>
                      <div className="num text-[11px] mt-1 truncate" style={{ color: 'var(--text-muted)' }}>
                        账户 {portfolio?.account_details?.length || portfolio?.accounts?.length || 1} 个
                      </div>
                    </div>
                  );
                }
                return (
                  <div key={kpi.key} className={cellBase} style={cellBg}>
                    <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                      {kpi.label}
                    </div>
                    <div className="num text-[17px] sm:text-[18px] font-extrabold tracking-tight mt-1" style={{ color: 'var(--accent)' }}>
                      {cashRatioPct.toFixed(1)}%
                    </div>
                    <div className="num text-[11px] mt-1 truncate" style={{ color: 'var(--text-muted)' }}>
                      持仓仓位 {(100 - cashRatioPct).toFixed(1)}%
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      }

      case 'equity_curve': {
        const chartHeight = resolveWidgetChartHeight(widget, {
          sm: 220,
          md: 275,
          lg: 335,
          xl: 410,
          auto: 285,
        });
        const compactHero = widget.config?.compactHero !== undefined ? Boolean(widget.config.compactHero) : widget.span < 12;
        const showSubChart = widget.config?.showSubChart !== false;
        const showAttribution = widget.config?.showAttribution !== false;
        return (
          <Card
            title={widget.title || '含现金总资产曲线与净值归因'}
            subtitle={widget.subtitle}
          >
            <EquityCurveChart
              rows={curveData?.rows ?? []}
              metrics={metrics}
              range={curveRange}
              onRangeChange={setCurveRange}
              benchmark={benchmark}
              onBenchmarkChange={setBenchmark}
              privacy={privacy}
              loading={curveLoading}
              chartHeight={chartHeight}
              compactHero={compactHero}
              showSubChart={showSubChart}
              showAttribution={showAttribution}
              liveSummary={{
                total: scoped.total,
                mv: scoped.mv,
                cash: scoped.cash,
                cost: scoped.cost,
                dayChg: scoped.dayChg,
                dayPct: scoped.dayPct,
                unPl: scoped.unPl,
                unPct: scoped.unPct,
                accountScope,
                cashByAccount: portfolio?.cash_detail?.by_account,
              }}
            />
          </Card>
        );
      }

      case 'margin_health':
        return (
          <Card
            title={widget.title || '多券商账户与保证金健康'}
            subtitle={widget.subtitle || 'Schwab 整股 · IBKR 碎股规则已对齐'}
          >
            <div className="space-y-2.5 text-xs">
              {margins.length === 0 ? (
                <div className="py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                  当前无保证金快照（CSV 或未关联账户）
                </div>
              ) : (
                margins.map((m) => {
                  const cap = portfolio?.account_details?.find((a) => a.account_id === m.account_id)?.capabilities;
                  return (
                    <div
                      key={m.account_id}
                      className="rounded-xl p-3 space-y-1.5"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        border: m.is_in_call ? '1px solid var(--status-danger)' : '1px solid var(--border)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold truncate">{m.account_label || m.account_id}</span>
                        <div className="flex items-center gap-1">
                          <Badge tone={cap?.fractional_shares ? 'info' : 'neutral'}>
                            {cap?.fractional_shares ? '碎股 / USD' : '整股'}
                          </Badge>
                          {m.is_in_call && (
                            <Badge tone="danger">
                              <AlertTriangle className="h-3 w-3" /> Margin Call
                            </Badge>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-3 gap-1 text-[11px] num">
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>净值</div>
                          <div className="font-semibold">{fmtMoney(m.equity, privacy)}</div>
                        </div>
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>购买力</div>
                          <div className="font-semibold">{fmtMoney(m.buying_power, privacy)}</div>
                        </div>
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>缓冲率</div>
                          <div
                            className="font-semibold"
                            style={{ color: m.cushion_pct > 30 ? 'var(--status-success)' : 'var(--status-warning)' }}
                          >
                            {m.cushion_pct.toFixed(1)}%
                          </div>
                        </div>
                      </div>
                      <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--border)' }}>
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${Math.max(4, Math.min(100, m.cushion_pct))}%`,
                            backgroundColor: m.cushion_pct > 30 ? 'var(--status-success)' : 'var(--status-warning)',
                          }}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </Card>
        );

      case 'catalysts': {
        const limit = Number(widget.config?.itemLimit ?? 6);
        const list = allCatalysts.slice(0, limit);
        return (
          <Card
            title={widget.title || '近期财报与除息催化'}
            subtitle={widget.subtitle}
            action={
              <button
                type="button"
                onClick={() => navigate('/radar')}
                className="text-xs font-medium cursor-pointer"
                style={{ color: 'var(--accent)' }}
              >
                全部雷达 →
              </button>
            }
          >
            {list.length === 0 ? (
              <div className="py-4 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                未来 14 天暂无持仓财报/除息事件
              </div>
            ) : (
              <ul className="space-y-2 text-xs">
                {list.map((c, idx) => (
                  <li
                    key={`${c.symbol}-${c.date}-${idx}`}
                    onClick={() => onQuickPeek(c.symbol)}
                    className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-[var(--surface-hover)]"
                    style={{ backgroundColor: 'var(--surface-subtle)' }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <CalendarClock className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                      <span className="num font-bold">{c.symbol}</span>
                      <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                        {c.detail || c.title}
                      </span>
                    </div>
                    <span className="num text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                      {c.date}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        );
      }

      case 'heatmap': {
        const h = resolveWidgetChartHeight(widget, { sm: 220, md: 300, lg: 380, xl: 480, auto: 310 });
        return (
          <Card
            title={widget.title || '持仓市值热力图'}
            subtitle={widget.subtitle || '面积代表持仓权重，色彩反映今日涨跌幅度（点击标的进入投研）'}
            action={
              <button
                type="button"
                onClick={() => navigate('/portfolio')}
                className="text-xs font-medium cursor-pointer"
                style={{ color: 'var(--accent)' }}
              >
                持仓矩阵 →
              </button>
            }
          >
            <HoldingsHeatmap positions={scoped.positions} height={h} />
          </Card>
        );
      }

      case 'movers': {
        const limit = Number(widget.config?.itemLimit ?? 6);
        const topGainers = sortedGainers.slice(0, limit);
        const topLosers = sortedLosers.slice(0, limit);
        return (
          <Card
            title={widget.title || '今日领涨 / 领跌持仓'}
            subtitle={widget.subtitle || `当前盘别：${moversData?.label || state?.status?.market_label || '美股'}`}
          >
            <div className="grid grid-cols-1 @[340px]:grid-cols-2 gap-3 text-xs">
              <div>
                <div className="text-[11px] font-semibold mb-1.5 flex items-center justify-between" style={{ color: 'var(--market-up)' }}>
                  <span>涨幅前列</span>
                  <span className="num font-normal opacity-75">{topGainers.length} 只</span>
                </div>
                <div className="space-y-1.5">
                  {topGainers.length === 0 ? (
                    <div className="py-3 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>暂无上涨标的</div>
                  ) : (
                    topGainers.map((p) => (
                      <button
                        key={p.symbol}
                        type="button"
                        onClick={() => onQuickPeek(p.symbol)}
                        className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-[var(--surface-hover)] transition-colors"
                        style={{ backgroundColor: 'var(--surface-subtle)' }}
                      >
                        <div className="min-w-0 text-left">
                          <span className="num font-bold">{p.symbol}</span>
                          {p.last_price !== null && (
                            <span className="num text-[10.5px] ml-1.5" style={{ color: 'var(--text-muted)' }}>
                              {fmtPrice(p.last_price)}
                            </span>
                          )}
                        </div>
                        <span className="num font-semibold shrink-0" style={{ color: 'var(--market-up)' }}>
                          {fmtPct(p.day_change_pct)}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-semibold mb-1.5 flex items-center justify-between" style={{ color: 'var(--market-down)' }}>
                  <span>回调前列</span>
                  <span className="num font-normal opacity-75">{topLosers.length} 只</span>
                </div>
                <div className="space-y-1.5">
                  {topLosers.length === 0 ? (
                    <div className="py-3 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>暂无回调标的</div>
                  ) : (
                    topLosers.map((p) => (
                      <button
                        key={p.symbol}
                        type="button"
                        onClick={() => onQuickPeek(p.symbol)}
                        className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-[var(--surface-hover)] transition-colors"
                        style={{ backgroundColor: 'var(--surface-subtle)' }}
                      >
                        <div className="min-w-0 text-left">
                          <span className="num font-bold">{p.symbol}</span>
                          {p.last_price !== null && (
                            <span className="num text-[10.5px] ml-1.5" style={{ color: 'var(--text-muted)' }}>
                              {fmtPrice(p.last_price)}
                            </span>
                          )}
                        </div>
                        <span className="num font-semibold shrink-0" style={{ color: 'var(--market-down)' }}>
                          {fmtPct(p.day_change_pct)}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            </div>
          </Card>
        );
      }

      case 'recent_orders': {
        const limit = Number(widget.config?.itemLimit ?? 4);
        return (
          <Card
            title={widget.title || '最近委托与交易通道'}
            subtitle={widget.subtitle}
            action={
              canTrade ? (
                <Button variant="primary" size="xs" onClick={() => onOpenTrade()}>
                  <Plus className="h-3.5 w-3.5" /> 新建委托
                </Button>
              ) : (
                <Badge tone="neutral">
                  <ShieldCheck className="h-3 w-3" /> 只读预览
                </Badge>
              )
            }
          >
            {!canTrade ? (
              <div className="text-xs space-y-2" style={{ color: 'var(--text-muted)' }}>
                <p>{state?.status?.trading?.reason || '当前模式下暂未开放下单功能'}</p>
                <Button variant="secondary" size="xs" onClick={() => navigate('/ledger')}>
                  <Layers className="h-3.5 w-3.5" /> 查看 120 天模拟交易与 HIFO 账本
                </Button>
              </div>
            ) : (ordersData?.orders ?? []).length === 0 ? (
              <div className="py-3 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                最近 14 天暂无活动或历史委托
              </div>
            ) : (
              <ul className="space-y-1.5 text-xs">
                {(ordersData?.orders ?? []).slice(0, limit).map((o) => (
                  <li
                    key={o.order_id}
                    className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5"
                    style={{ backgroundColor: 'var(--surface-subtle)' }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge tone={o.side === 'BUY' ? 'up' : 'down'}>{o.side}</Badge>
                      <span className="num font-bold">{o.symbol}</span>
                      <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {fmtQty(o.quantity)}股 · {o.price ? fmtPrice(o.price) : '市价'}
                      </span>
                    </div>
                    <Badge tone={o.status === 'FILLED' ? 'success' : o.status === 'CANCELED' ? 'neutral' : 'info'}>
                      {o.status_label}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        );
      }

      case 'allocation_donut':
        return (
          <Card title={widget.title || '资产与账户分布占比'} subtitle={widget.subtitle || '点击切片可下钻标的或分账户'}>
            {portfolio ? (
              <AllocationDonut portfolio={portfolio} privacy={privacy} />
            ) : (
              <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                暂无持仓分布数据
              </div>
            )}
          </Card>
        );

      case 'dividend_bars': {
        const h = resolveWidgetChartHeight(widget, { sm: 150, md: 190, lg: 250, xl: 310, auto: 184 });
        return (
          <Card title={widget.title || '近 12 个月派息现金流'} subtitle={widget.subtitle}>
            <DividendBarChart positions={scoped.positions} privacy={privacy} height={h} />
          </Card>
        );
      }

      case 'top_holdings': {
        const limit = Number(widget.config?.itemLimit ?? 8);
        return (
          <Card
            title={widget.title || '核心重仓速览表'}
            subtitle={widget.subtitle || '按当前市值降序排列（点击行直达个股投研）'}
            action={
              <button
                type="button"
                onClick={() => navigate('/portfolio')}
                className="text-xs font-medium cursor-pointer"
                style={{ color: 'var(--accent)' }}
              >
                完整持仓 →
              </button>
            }
          >
            <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
              <table className="w-full dense-table text-left">
                <thead className="sticky top-0 z-10">
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    <th>标的</th>
                    <th className="text-right">现价</th>
                    <th className="text-right">今日</th>
                    <th className="text-right">市值</th>
                    <th className="text-right">总浮盈</th>
                    <th className="text-right">权重</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedByWeight.slice(0, limit).map((p) => (
                    <tr
                      key={p.symbol}
                      onClick={() => onQuickPeek(p.symbol)}
                      className="cursor-pointer hover:bg-[var(--surface-hover)]"
                      style={{ borderBottom: '1px solid var(--border)' }}
                    >
                      <td className="num font-bold">{p.symbol}</td>
                      <td className="num text-right">{fmtPrice(p.last_price)}</td>
                      <td className="num text-right">
                        <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                      </td>
                      <td className="num text-right font-semibold">{fmtMoney(p.market_value, privacy)}</td>
                      <td
                        className="num text-right"
                        style={{ color: (p.unrealized_pl ?? 0) >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                      >
                        {fmtMoney(p.unrealized_pl, privacy, true)}
                      </td>
                      <td className="num text-right">{p.weight !== null ? `${p.weight.toFixed(1)}%` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        );
      }

      default:
        return null;
    }
  };

  const filterWidget = (widget: WidgetInstance): boolean => {
    if (tab === 'overview') {
      return ['kpi_ribbon', 'equity_curve'].includes(widget.type) || widget.type.startsWith('custom_');
    }
    if (tab === 'holdings') {
      return ['heatmap', 'movers', 'top_holdings'].includes(widget.type);
    }
    if (tab === 'accounts') {
      return ['margin_health', 'allocation_donut', 'dividend_bars'].includes(widget.type);
    }
    if (tab === 'activity') {
      return ['catalysts', 'recent_orders'].includes(widget.type);
    }
    return true;
  };

  const resolveWidgetSpan = (widget: WidgetInstance): WidgetSpan => {
    if (tab === 'overview' && (widget.type === 'kpi_ribbon' || widget.type === 'equity_curve')) {
      return 12;
    }
    if (tab === 'holdings') {
      if (widget.type === 'heatmap') return 7;
      if (widget.type === 'movers') return 5;
      if (widget.type === 'top_holdings') return 12;
    }
    if (tab === 'accounts') {
      if (widget.type === 'margin_health' || widget.type === 'allocation_donut') return 6;
      if (widget.type === 'dividend_bars') return 12;
    }
    if (tab === 'activity') {
      if (widget.type === 'catalysts' || widget.type === 'recent_orders') return 6;
    }
    return widget.span;
  };

  return (
    <WorkspaceGrid
      page="cockpit"
      filterWidget={filterWidget}
      resolveWidgetSpan={resolveWidgetSpan}
      headerSlot={
        <PageHeaderCard<CockpitTab>
          title="资产驾驶舱"
          badge={
            accountScope !== 'ALL' ? (
              <Badge tone="info">{accountScope}</Badge>
            ) : (
              <Badge tone="neutral">{scoped.positions.length} 只持仓</Badge>
            )
          }
          metrics={
            tab === 'overview'
              ? undefined
              : [
                  { label: '含现金总资产', value: fmtMoney(scoped.total, privacy) },
                  {
                    label: '今日盈亏',
                    value: `${fmtMoney(scoped.dayChg, privacy, true)}${scoped.dayPct !== null ? ` (${fmtPct(scoped.dayPct)})` : ''}`,
                    tone: scoped.dayChg >= 0 ? 'up' : 'down',
                  },
                  {
                    label: '浮动盈亏',
                    value: fmtMoney(scoped.unPl, privacy, true),
                    tone: (scoped.unPl ?? 0) >= 0 ? 'up' : 'down',
                  },
                  { label: '现金安全垫', value: `${cashRatioPct.toFixed(1)}%`, tone: 'accent' },
                ]
          }
          action={
            canTrade ? (
              <Button variant="primary" size="sm" onClick={() => onOpenTrade()}>
                <Plus className="h-3.5 w-3.5" /> 快捷下单
              </Button>
            ) : undefined
          }
          activeTab={tab}
          onTabChange={changeTab}
          tabAriaLabel="驾驶舱视图切换"
          tabs={[
            { value: 'overview', label: '净值总览', icon: <Activity className="h-3.5 w-3.5" /> },
            {
              value: 'holdings',
              label: '持仓热度',
              icon: <Flame className="h-3.5 w-3.5" />,
              badge: scoped.positions.length || undefined,
            },
            { value: 'accounts', label: '账户配置', icon: <PieChart className="h-3.5 w-3.5" /> },
            {
              value: 'activity',
              label: '催化委托',
              icon: <CalendarClock className="h-3.5 w-3.5" />,
              badge: allCatalysts.length > 0 ? allCatalysts.length : undefined,
            },
          ]}
        />
      }
      renderWidget={renderWidget}
    />
  );
};
