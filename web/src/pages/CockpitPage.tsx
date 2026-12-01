import React, { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  ChevronRight,
  Coins,
  Flame,
  Layers,
  PieChart,
  Plus,
  ShieldCheck,
  TrendingUp,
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
import { directionBg, directionColor, fmtCompactMoney, fmtMoney, fmtPct, fmtPrice, fmtQty } from '../utils/format';
import { AllocationDonut } from '../components/charts/AllocationDonut';
import { DividendBarChart } from '../components/charts/DividendBarChart';
import { EquityCurveChart } from '../components/charts/EquityCurveChart';
import { HoldingsHeatmap } from '../components/charts/HoldingsHeatmap';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { CustomWidgetRenderer } from '../components/workspace/CustomWidgets';
import { resolveWidgetChartHeight, WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import { Badge, Button, Card, DeltaPill, PageHeaderCard, StatTile } from '../components/ui/Primitives';
import { TickerBadge } from '../components/ui/TickerBadge';
import { useSymbolPrefetch } from '../hooks/useSymbolPrefetch';

type CockpitTab = 'overview' | 'holdings' | 'accounts' | 'activity';
const COCKPIT_TABS: CockpitTab[] = ['overview', 'holdings', 'accounts', 'activity'];
type MobileHoldingMetric = 'day_pct' | 'day_pl' | 'un_pl' | 'mv';
const MOBILE_METRIC_CYCLE: MobileHoldingMetric[] = ['day_pct', 'day_pl', 'un_pl', 'mv'];
const MOBILE_METRIC_LABEL: Record<MobileHoldingMetric, string> = {
  day_pct: '涨跌幅',
  day_pl: '今日盈亏',
  un_pl: '总浮盈',
  mv: '持仓市值',
};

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
  const [mobileMetric, setMobileMetric] = useState<MobileHoldingMetric>('day_pct');
  const { getPrefetchHandlers } = useSymbolPrefetch(Boolean(state?.portfolio), canTrade);

  const cycleMobileMetric = () => {
    setMobileMetric((prev) => {
      const idx = MOBILE_METRIC_CYCLE.indexOf(prev);
      return MOBILE_METRIC_CYCLE[(idx + 1) % MOBILE_METRIC_CYCLE.length];
    });
  };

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
      filtered.push({
        ...p,
        quantity: lotQty,
        market_value: lotMV,
        cost_basis: lotCost,
        avg_cost: lotQty > 0 ? lotCost / lotQty : p.avg_cost,
        annual_dividend: (p.annual_dividend ?? 0) * ratio,
        lots,
      });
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

  const liveSummary = useMemo(
    () => ({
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
    }),
    [
      scoped.total,
      scoped.mv,
      scoped.cash,
      scoped.cost,
      scoped.dayChg,
      scoped.dayPct,
      scoped.unPl,
      scoped.unPct,
      accountScope,
      portfolio?.cash_detail?.by_account,
    ]
  );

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
        const heroKpi = activeKpis.find((k) => k.key === 'total_assets');
        const secondaryKpis = heroKpi ? activeKpis.filter((k) => k.key !== 'total_assets') : activeKpis;

        const secondaryColsClass =
          secondaryKpis.length <= 2
            ? 'grid-cols-2'
            : secondaryKpis.length === 3
            ? 'grid-cols-1 @[480px]:grid-cols-3'
            : secondaryKpis.length === 4
            ? 'grid-cols-2 @[760px]:grid-cols-4'
            : 'grid-cols-2 @[560px]:grid-cols-3 @[980px]:grid-cols-5';

        const renderKpiCard = (kpi: (typeof activeKpis)[number]) => {
          const tileCls = 'card-surface rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between min-w-0';

          if (kpi.key === 'day_pl') {
            return (
              <div key={kpi.key} className={tileCls}>
                <StatTile
                  size="lg"
                  label={kpi.label}
                  value={fmtMoney(scoped.dayChg, privacy, true)}
                  valueColor={directionColor(scoped.dayChg)}
                  hint={<DeltaPill value={scoped.dayPct} text={fmtPct(scoped.dayPct)} />}
                />
              </div>
            );
          }

          if (kpi.key === 'unrealized_pl') {
            return (
              <div key={kpi.key} className={tileCls}>
                <StatTile
                  size="lg"
                  label={kpi.label}
                  value={fmtMoney(scoped.unPl, privacy, true)}
                  valueColor={directionColor(scoped.unPl)}
                  hint={<DeltaPill value={scoped.unPct} text={fmtPct(scoped.unPct)} />}
                />
              </div>
            );
          }

          if (kpi.key === 'realized_pl') {
            const realizedVal = ledgerData?.summary?.total_realized_pl ?? 0;
            return (
              <button
                key={kpi.key}
                type="button"
                onClick={() => navigate('/ledger')}
                className={`${tileCls} press text-left cursor-pointer hover:border-[var(--border-strong)]`}
              >
                <StatTile
                  size="lg"
                  label={
                    <span className="inline-flex items-center justify-between w-full gap-1">
                      <span className="truncate">
                        {kpi.label} ({ledgerMethod.toUpperCase()})
                      </span>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                    </span>
                  }
                  value={fmtMoney(realizedVal, privacy, true)}
                  valueColor={directionColor(realizedVal)}
                  hint={
                    <span className="num">
                      胜率{' '}
                      {ledgerData?.summary?.win_rate_pct !== null && ledgerData?.summary?.win_rate_pct !== undefined
                        ? `${ledgerData.summary.win_rate_pct.toFixed(1)}%`
                        : '—'}{' '}
                      · {ledgerData?.summary?.total_trades ?? 0} 笔
                    </span>
                  }
                />
              </button>
            );
          }

          if (kpi.key === 'cash_bp') {
            return (
              <div key={kpi.key} className={tileCls}>
                <StatTile
                  size="lg"
                  label={kpi.label}
                  value={fmtMoney(scoped.cash, privacy)}
                  hint={<span className="num">BP {fmtMoney(totalBP > 0 ? totalBP : scoped.cash, privacy)}</span>}
                />
              </div>
            );
          }

          if (kpi.key === 'beta_yield') {
            let scopedBeta = portfolio?.portfolio_beta ?? null;
            let scopedDiv = portfolio?.annual_dividend ?? 0;
            let scopedYield = portfolio?.portfolio_yield ?? 0;
            if (accountScope && accountScope !== 'ALL') {
              scopedDiv = scoped.positions.reduce((s, p) => s + (p.annual_dividend ?? 0), 0);
              scopedYield = scoped.mv > 0 ? (scopedDiv / scoped.mv) * 100 : 0;
              let bSum = 0;
              let bW = 0;
              for (const p of scoped.positions) {
                const mv = p.market_value ?? 0;
                const bVal = p.fund?.beta;
                if (mv > 0 && typeof bVal === 'number' && Number.isFinite(bVal) && bVal > 0) {
                  bSum += mv * bVal;
                  bW += mv;
                }
              }
              scopedBeta = bW > 0 ? bSum / bW : null;
            }
            return (
              <div key={kpi.key} className={tileCls}>
                <StatTile
                  size="lg"
                  label={kpi.label}
                  value={scopedBeta ? scopedBeta.toFixed(2) : '1.08'}
                  hint={
                    <span className="num">
                      股息 {scopedYield ? `${scopedYield.toFixed(2)}%` : '0.00%'} · 年{' '}
                      {fmtMoney(scopedDiv, privacy)}
                    </span>
                  }
                />
              </div>
            );
          }

          if (kpi.key === 'holding_count') {
            return (
              <button
                key={kpi.key}
                type="button"
                onClick={() => navigate('/portfolio')}
                className={`${tileCls} press text-left cursor-pointer hover:border-[var(--border-strong)]`}
              >
                <StatTile
                  size="lg"
                  label={
                    <span className="inline-flex items-center justify-between w-full gap-1">
                      <span className="truncate">{kpi.label}</span>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                    </span>
                  }
                  value={`${scoped.positions.length} 只`}
                  hint={
                    <span className="num">
                      账户 {portfolio?.account_details?.length || portfolio?.accounts?.length || 1} 个
                    </span>
                  }
                />
              </button>
            );
          }

          return (
            <div key={kpi.key} className={tileCls}>
              <StatTile
                size="lg"
                label={kpi.label}
                value={`${cashRatioPct.toFixed(1)}%`}
                valueColor="var(--accent)"
                hint={<span className="num">持仓仓位 {(100 - cashRatioPct).toFixed(1)}%</span>}
              />
            </div>
          );
        };

        const isMobileOverviewReplaced = !editMode && tab === 'overview';
        return (
          <div className={isMobileOverviewReplaced ? 'hidden md:block space-y-3' : 'space-y-3'}>
            {heroKpi && (
              <div className="hero-surface p-4 sm:p-5">
                <div className="flex flex-col @[680px]:flex-row @[680px]:items-end justify-between gap-4">
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="eyebrow">
                        {heroKpi.label}
                      </span>
                      {accountScope !== 'ALL' ? (
                        <Badge tone="accent" dot>
                          {accountScope}
                        </Badge>
                      ) : (
                        <Badge tone="neutral">{scoped.positions.length} 只美股与 ETF</Badge>
                      )}
                    </div>

                    <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1.5">
                      <div className="num text-[32px] sm:text-[40px] font-bold tracking-[-0.025em] leading-none">
                        {fmtMoney(scoped.total, privacy)}
                      </div>
                      <div
                        className="flex items-center gap-2"
                        title={
                          scoped.total - scoped.dayChg > 0
                            ? `持仓日涨跌幅 ${fmtPct(scoped.dayPct)}（含现金总资产口径 ${fmtPct((scoped.dayChg / (scoped.total - scoped.dayChg)) * 100)}）`
                            : undefined
                        }
                      >
                        <span
                          className="num text-sm sm:text-[15px] font-semibold"
                          style={{ color: directionColor(scoped.dayChg) }}
                        >
                          今日持仓 {fmtMoney(scoped.dayChg, privacy, true)}
                        </span>
                        <DeltaPill value={scoped.dayPct} text={fmtPct(scoped.dayPct)} />
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 shrink-0">
                    <div
                      className="rounded-xl px-3.5 py-2 min-w-[126px]"
                      style={{
                        backgroundColor: 'color-mix(in srgb, var(--surface) 76%, transparent)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        证券持仓市值
                      </div>
                      <div className="num text-sm font-semibold mt-0.5">{fmtMoney(scoped.mv, privacy)}</div>
                    </div>

                    <div
                      className="rounded-xl px-3.5 py-2 min-w-[126px]"
                      style={{
                        backgroundColor: 'color-mix(in srgb, var(--surface) 76%, transparent)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        现金安全垫 ({cashRatioPct.toFixed(1)}%)
                      </div>
                      <div className="num text-sm font-semibold mt-0.5" style={{ color: 'var(--accent)' }}>
                        {fmtMoney(scoped.cash, privacy)}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {secondaryKpis.length > 0 && (
              <div className={`grid ${secondaryColsClass} gap-2.5 sm:gap-3`}>
                {secondaryKpis.map(renderKpiCard)}
              </div>
            )}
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
        const isMobileOverviewReplaced = !editMode && tab === 'overview';
        return (
          <div className={isMobileOverviewReplaced ? 'hidden md:block h-full' : 'h-full'}>
          <Card
            title={widget.title || '含现金总资产曲线与净值归因'}
            subtitle={widget.subtitle}
            icon={<Activity className="h-4 w-4" />}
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
              liveSummary={liveSummary}
            />
          </Card>
          </div>
        );
      }

      case 'margin_health':
        return (
          <Card
            title={widget.title || '多券商账户与保证金健康'}
            subtitle={widget.subtitle || 'Schwab 整股 · IBKR 碎股规则已对齐'}
            icon={<ShieldCheck className="h-4 w-4" />}
          >
            <div className="space-y-3 text-xs">
              {margins.length === 0 ? (
                <div
                  className="rounded-2xl py-8 px-4 text-center"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    color: 'var(--text-muted)',
                    boxShadow: 'inset 0 0 0 1px var(--border)',
                  }}
                >
                  当前无保证金快照（CSV 或未关联账户）
                </div>
              ) : (
                margins.map((m) => {
                  const cap = portfolio?.account_details?.find((a) => a.account_id === m.account_id)?.capabilities;
                  const cushionHealthy = m.cushion_pct > 30;
                  return (
                    <div
                      key={m.account_id}
                      className="rounded-2xl p-4 space-y-3"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        boxShadow: m.is_in_call
                          ? 'inset 0 0 0 1px var(--status-danger)'
                          : 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[13.5px] font-semibold tracking-tight truncate">
                          {m.account_label || m.account_id}
                        </span>
                        <div className="flex items-center gap-1.5">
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

                      <div className="grid grid-cols-3 gap-2 num">
                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            净值
                          </div>
                          <div className="text-[14px] sm:text-[15px] font-semibold mt-0.5 truncate">
                            {fmtMoney(m.equity, privacy)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            购买力
                          </div>
                          <div className="text-[14px] sm:text-[15px] font-semibold mt-0.5 truncate">
                            {fmtMoney(m.buying_power, privacy)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            缓冲率
                          </div>
                          <div
                            className="text-[14px] sm:text-[15px] font-semibold mt-0.5"
                            style={{ color: cushionHealthy ? 'var(--status-success)' : 'var(--status-warning)' }}
                          >
                            {m.cushion_pct.toFixed(1)}%
                          </div>
                        </div>
                      </div>

                      <div
                        className="h-2 w-full rounded-full overflow-hidden p-[1px]"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(4, Math.min(100, m.cushion_pct))}%`,
                            backgroundColor: cushionHealthy ? 'var(--status-success)' : 'var(--status-warning)',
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
            icon={<CalendarClock className="h-4 w-4" />}
            action={
              <Button variant="ghost" size="xs" onClick={() => navigate('/radar')}>
                全部雷达 →
              </Button>
            }
          >
            {list.length === 0 ? (
              <div
                className="rounded-2xl py-8 px-4 text-center text-xs"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  color: 'var(--text-muted)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                }}
              >
                未来 14 天暂无持仓财报/除息事件
              </div>
            ) : (
              <ul className="space-y-2 text-xs">
                {list.map((c, idx) => (
                  <li key={`${c.symbol}-${c.date}-${idx}`}>
                    <button
                      type="button"
                      {...getPrefetchHandlers(c.symbol)}
                      onClick={() => onQuickPeek(c.symbol)}
                      className="press row-hover w-full flex items-center justify-between gap-3 rounded-xl px-3.5 min-h-[44px] py-2.5 cursor-pointer text-left"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          <CalendarClock className="h-3.5 w-3.5" />
                        </span>
                        <span className="num text-[13px] font-bold shrink-0">{c.symbol}</span>
                        <span className="text-[12.5px] truncate" style={{ color: 'var(--text-secondary)' }}>
                          {c.detail || c.title}
                        </span>
                      </div>
                      <span
                        className="num rounded-full px-2.5 py-1 text-[11px] font-medium shrink-0"
                        style={{ backgroundColor: 'var(--surface)', color: 'var(--text-muted)' }}
                      >
                        {c.date}
                      </span>
                    </button>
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
            icon={<Flame className="h-4 w-4" />}
            action={
              <Button variant="ghost" size="xs" onClick={() => navigate('/portfolio')}>
                持仓矩阵 →
              </Button>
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
            icon={<TrendingUp className="h-4 w-4" />}
          >
            <div className="grid grid-cols-1 @[380px]:grid-cols-2 gap-3.5 text-xs">
              <div className="space-y-2">
                <div className="flex items-center justify-between px-0.5">
                  <Badge tone="up" dot>
                    涨幅前列
                  </Badge>
                  <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {topGainers.length} 只
                  </span>
                </div>
                <div className="space-y-1.5">
                  {topGainers.length === 0 ? (
                    <div
                      className="rounded-xl py-5 text-center text-xs"
                      style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                    >
                      暂无上涨标的
                    </div>
                  ) : (
                    topGainers.map((p) => (
                      <button
                        key={p.symbol}
                        type="button"
                        {...getPrefetchHandlers(p.symbol)}
                        onClick={() => onQuickPeek(p.symbol)}
                        className="press row-hover w-full flex items-center justify-between gap-2 rounded-xl px-3 min-h-[42px] py-2 cursor-pointer"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
                      >
                        <div className="min-w-0 text-left flex items-center gap-2">
                          <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} size="xs" />
                          <div className="min-w-0 flex items-baseline gap-1.5">
                            <span className="num text-[13px] font-bold">{p.symbol}</span>
                            {p.last_price !== null && (
                              <span className="num text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                                {fmtPrice(p.last_price)}
                              </span>
                            )}
                          </div>
                        </div>
                        <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                      </button>
                    ))
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between px-0.5">
                  <Badge tone="down" dot>
                    回调前列
                  </Badge>
                  <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {topLosers.length} 只
                  </span>
                </div>
                <div className="space-y-1.5">
                  {topLosers.length === 0 ? (
                    <div
                      className="rounded-xl py-5 text-center text-xs"
                      style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                    >
                      暂无回调标的
                    </div>
                  ) : (
                    topLosers.map((p) => (
                      <button
                        key={p.symbol}
                        type="button"
                        {...getPrefetchHandlers(p.symbol)}
                        onClick={() => onQuickPeek(p.symbol)}
                        className="press row-hover w-full flex items-center justify-between gap-2 rounded-xl px-3 min-h-[42px] py-2 cursor-pointer"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
                      >
                        <div className="min-w-0 text-left flex items-center gap-2">
                          <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} size="xs" />
                          <div className="min-w-0 flex items-baseline gap-1.5">
                            <span className="num text-[13px] font-bold">{p.symbol}</span>
                            {p.last_price !== null && (
                              <span className="num text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                                {fmtPrice(p.last_price)}
                              </span>
                            )}
                          </div>
                        </div>
                        <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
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
            icon={<Layers className="h-4 w-4" />}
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
              <div
                className="rounded-2xl p-4 text-xs space-y-3"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                  color: 'var(--text-secondary)',
                }}
              >
                <p className="leading-relaxed">{state?.status?.trading?.reason || '当前模式下暂未开放下单功能'}</p>
                <Button variant="secondary" size="sm" onClick={() => navigate('/ledger')}>
                  <Layers className="h-3.5 w-3.5" /> 查看 120 天模拟交易与 HIFO 账本
                </Button>
              </div>
            ) : (ordersData?.orders ?? []).length === 0 ? (
              <div
                className="rounded-2xl py-8 px-4 text-center text-xs"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  color: 'var(--text-muted)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                }}
              >
                最近 14 天暂无活动或历史委托
              </div>
            ) : (
              <ul className="space-y-2 text-xs">
                {(ordersData?.orders ?? []).slice(0, limit).map((o) => (
                  <li
                    key={o.order_id}
                    className="flex items-center justify-between gap-3 rounded-xl px-3.5 min-h-[44px] py-2.5"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      boxShadow: 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Badge tone={o.side === 'BUY' ? 'up' : 'down'}>{o.side}</Badge>
                      <span className="num text-[13px] font-bold">{o.symbol}</span>
                      <span className="num text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                        {fmtQty(o.quantity, privacy)}股 · {o.price ? fmtPrice(o.price) : '市价'}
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

      case 'allocation_donut': {
        const donutPortfolio =
          portfolio && accountScope && accountScope !== 'ALL'
            ? {
                ...portfolio,
                market_value: scoped.mv,
                cost_basis: scoped.cost,
                cash: scoped.cash,
                total_assets: scoped.total,
                cash_detail: {
                  ...portfolio.cash_detail,
                  total: scoped.cash,
                  by_account: { [accountScope]: scoped.cash },
                },
                positions: scoped.positions,
              }
            : portfolio;
        return (
          <Card
            title={widget.title || '资产与账户分布占比'}
            subtitle={widget.subtitle || '点击切片可下钻标的或分账户'}
            icon={<PieChart className="h-4 w-4" />}
          >
            {donutPortfolio ? (
              <AllocationDonut portfolio={donutPortfolio} privacy={privacy} />
            ) : (
              <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                暂无持仓分布数据
              </div>
            )}
          </Card>
        );
      }

      case 'dividend_bars': {
        const h = resolveWidgetChartHeight(widget, { sm: 150, md: 190, lg: 250, xl: 310, auto: 184 });
        return (
          <Card
            title={widget.title || '近 12 个月派息现金流'}
            subtitle={widget.subtitle}
            icon={<Coins className="h-4 w-4" />}
          >
            <DividendBarChart positions={scoped.positions} privacy={privacy} height={h} />
          </Card>
        );
      }

      case 'top_holdings': {
        const limit = Number(widget.config?.itemLimit ?? 8);
        const topList = sortedByWeight.slice(0, limit);
        return (
          <Card
            title={widget.title || '核心重仓速览表'}
            subtitle={widget.subtitle || '按当前市值降序排列（点击行直达个股投研）'}
            icon={<Layers className="h-4 w-4" />}
            action={
              <Button variant="ghost" size="xs" onClick={() => navigate('/portfolio')}>
                完整持仓 →
              </Button>
            }
          >
            {topList.length === 0 ? (
              <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                暂无持仓数据
              </div>
            ) : (
              <>
                {/* Mobile-first stacked holding cards (no horizontal squeeze) */}
                <div className="md:hidden space-y-2">
                  {topList.map((p) => (
                    <button
                      key={p.symbol}
                      type="button"
                      {...getPrefetchHandlers(p.symbol)}
                      onClick={() => onQuickPeek(p.symbol)}
                      className="press row-hover w-full flex items-center justify-between gap-3 rounded-2xl px-3.5 py-3 text-left cursor-pointer"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} size="md" />
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="num text-[14px] font-bold">{p.symbol}</span>
                            {p.weight !== null && (
                              <span
                                className="num rounded-full px-2 py-0.5 text-[11px] font-semibold"
                                style={{ backgroundColor: 'var(--surface)', color: 'var(--text-secondary)' }}
                              >
                                {p.weight.toFixed(1)}%
                              </span>
                            )}
                          </div>
                          <div className="num text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                            成本 {fmtPrice(p.avg_cost, privacy)} · 现价 {fmtPrice(p.last_price)} · 浮盈{' '}
                            <span style={{ color: directionColor(p.unrealized_pl) }}>
                              {fmtMoney(p.unrealized_pl, privacy, true)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0 flex items-center gap-2.5">
                        <div className="text-right space-y-1">
                          <div className="num text-[14px] font-semibold">{fmtMoney(p.market_value, privacy)}</div>
                          <div>
                            <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                          </div>
                        </div>
                        <ChevronRight className="h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                      </div>
                    </button>
                  ))}
                </div>

                {/* Desktop high-clarity table */}
                <div className="hidden md:block overflow-x-auto max-h-[380px] overflow-y-auto">
                  <table className="w-full dense-table text-left">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        <th>标的</th>
                        <th className="text-right">成本价</th>
                        <th className="text-right">现价</th>
                        <th className="text-right">今日</th>
                        <th className="text-right">市值</th>
                        <th className="text-right">总浮盈</th>
                        <th className="text-right">权重</th>
                      </tr>
                    </thead>
                    <tbody>
                      {topList.map((p) => (
                        <tr
                          key={p.symbol}
                          {...getPrefetchHandlers(p.symbol)}
                          onClick={() => onQuickPeek(p.symbol)}
                          className="cursor-pointer"
                        >
                          <td>
                            <div className="flex items-center gap-2.5">
                              <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} size="sm" />
                              <span className="num text-[13.5px] font-bold">{p.symbol}</span>
                              {p.description && (
                                <span className="text-xs truncate max-w-[160px]" style={{ color: 'var(--text-muted)' }}>
                                  {p.description}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="num text-right font-medium" style={{ color: 'var(--text-secondary)' }}>
                            {fmtPrice(p.avg_cost, privacy)}
                          </td>
                          <td className="num text-right font-medium">{fmtPrice(p.last_price)}</td>
                          <td className="num text-right">
                            <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                          </td>
                          <td className="num text-right font-semibold">{fmtMoney(p.market_value, privacy)}</td>
                          <td
                            className="num text-right font-medium"
                            style={{ color: directionColor(p.unrealized_pl) }}
                          >
                            {fmtMoney(p.unrealized_pl, privacy, true)}
                          </td>
                          <td className="num text-right">
                            {p.weight !== null ? (
                              <div className="inline-flex items-center justify-end gap-2 min-w-[84px]">
                                <div
                                  className="h-1.5 w-10 rounded-full overflow-hidden hidden lg:block"
                                  style={{ backgroundColor: 'var(--surface-subtle)' }}
                                >
                                  <div
                                    className="h-full rounded-full"
                                    style={{
                                      width: `${Math.min(100, Math.max(6, p.weight))}%`,
                                      backgroundColor: 'var(--accent)',
                                    }}
                                  />
                                </div>
                                <span className="font-semibold">{p.weight.toFixed(1)}%</span>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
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

  const realizedVal = ledgerData?.summary?.total_realized_pl ?? 0;
  const mobileCorePositions = sortedByWeight.slice(0, 6);

  return (
    <WorkspaceGrid
      page="cockpit"
      filterWidget={filterWidget}
      resolveWidgetSpan={resolveWidgetSpan}
      headerSlot={
        <div className="space-y-2 md:space-y-4">
          <PageHeaderCard<CockpitTab>
            compactMobile={!editMode}
            title="资产驾驶舱"
            badge={
              accountScope !== 'ALL' ? (
                <Badge tone="accent" dot>
                  {accountScope}
                </Badge>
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
                  <Plus className="h-4 w-4" /> 快捷下单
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

          {/* Scheme A Mobile Native Stream First Screen (< md, Overview Tab) */}
          {!editMode && tab === 'overview' && (
            <section
              data-testid="mobile-cockpit-stream"
              className="md:hidden -mx-3"
            >
              {/* 1. Edge-to-Edge Asset Hero */}
              <div className="px-3.5 pt-1.5 pb-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    含现金总资产 · {scoped.positions.length} 只标的
                  </span>
                  <div className="flex items-center gap-1.5">
                    {accountScope !== 'ALL' && (
                      <Badge tone="accent" dot>
                        {accountScope}
                      </Badge>
                    )}
                    <Badge tone="accent">现金 {cashRatioPct.toFixed(1)}%</Badge>
                  </div>
                </div>

                <div className="num text-[32px] font-bold tracking-[-0.03em] leading-[1.08]">
                  {fmtMoney(scoped.total, privacy)}
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className="num text-[13.5px] font-semibold"
                    style={{ color: directionColor(scoped.dayChg) }}
                  >
                    今日 {fmtMoney(scoped.dayChg, privacy, true)}
                  </span>
                  <DeltaPill value={scoped.dayPct} text={fmtPct(scoped.dayPct)} />
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    · 持仓 {fmtCompactMoney(scoped.mv, privacy)}
                  </span>
                </div>
              </div>

              {/* 2. Bare-Canvas Equity Curve + Inline Period Selector */}
              <div className="px-3 pb-3" style={{ borderBottom: '1px solid var(--border)' }}>
                <EquityCurveChart
                  mobileStream
                  rows={curveData?.rows ?? []}
                  metrics={metrics}
                  range={curveRange}
                  onRangeChange={setCurveRange}
                  benchmark={benchmark}
                  onBenchmarkChange={setBenchmark}
                  privacy={privacy}
                  loading={curveLoading}
                  liveSummary={liveSummary}
                />
              </div>

              {/* 3. 3-Column Compact KPI Strip */}
              <div
                className="grid grid-cols-3 divide-x"
                style={{
                  borderBottom: '1px solid var(--border)',
                  borderColor: 'var(--border)',
                }}
              >
                <div className="px-3 py-2.5 min-w-0">
                  <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                    累计浮盈
                  </div>
                  <div
                    className="num text-[14px] font-bold mt-0.5 truncate"
                    style={{ color: directionColor(scoped.unPl) }}
                  >
                    {fmtCompactMoney(scoped.unPl, privacy, true)}
                  </div>
                  <div
                    className="num text-[11px] font-semibold truncate"
                    style={{ color: directionColor(scoped.unPct) }}
                  >
                    {fmtPct(scoped.unPct)}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => navigate('/ledger')}
                  className="press px-3 py-2.5 min-w-0 text-left cursor-pointer hover:bg-[var(--surface-hover)]"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div className="text-[11px] font-medium truncate flex items-center justify-between gap-1" style={{ color: 'var(--text-muted)' }}>
                    <span className="truncate">已实现 {ledgerMethod.toUpperCase()}</span>
                    <ArrowUpRight className="h-3 w-3 shrink-0" />
                  </div>
                  <div
                    className="num text-[14px] font-bold mt-0.5 truncate"
                    style={{ color: directionColor(realizedVal) }}
                  >
                    {fmtCompactMoney(realizedVal, privacy, true)}
                  </div>
                  <div className="num text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                    胜率{' '}
                    {ledgerData?.summary?.win_rate_pct !== null && ledgerData?.summary?.win_rate_pct !== undefined
                      ? `${ledgerData.summary.win_rate_pct.toFixed(0)}%`
                      : '—'}
                  </div>
                </button>

                <div className="px-3 py-2.5 min-w-0" style={{ borderColor: 'var(--border)' }}>
                  <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
                    现金 / BP
                  </div>
                  <div className="num text-[14px] font-bold mt-0.5 truncate">
                    {fmtCompactMoney(scoped.cash, privacy)}
                  </div>
                  <div className="num text-[11px] truncate" style={{ color: 'var(--accent)' }}>
                    BP {fmtCompactMoney(totalBP > 0 ? totalBP : scoped.cash, privacy)}
                  </div>
                </div>
              </div>

              {/* 4. Core Holdings Quick Rows */}
              {mobileCorePositions.length > 0 && (
                <div className="pt-2.5">
                  <div className="px-3.5 pb-1.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[12.5px] font-bold tracking-tight">核心持仓</span>
                      <button
                        type="button"
                        onClick={cycleMobileMetric}
                        className="press rounded-full px-2 py-0.5 text-[10.5px] font-semibold cursor-pointer"
                        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        {MOBILE_METRIC_LABEL[mobileMetric]} ⇅
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('/portfolio')}
                      className="press text-[11.5px] font-semibold cursor-pointer"
                      style={{ color: 'var(--accent)' }}
                    >
                      全部 {scoped.positions.length} 只 →
                    </button>
                  </div>

                  <div style={{ borderTop: '1px solid var(--border)' }}>
                    {mobileCorePositions.map((p) => {
                      const metricText =
                        mobileMetric === 'day_pct'
                          ? fmtPct(p.day_change_pct)
                          : mobileMetric === 'day_pl'
                          ? fmtCompactMoney(p.day_change, privacy, true)
                          : mobileMetric === 'un_pl'
                          ? fmtCompactMoney(p.unrealized_pl, privacy, true)
                          : fmtCompactMoney(p.market_value, privacy);
                      const metricVal =
                        mobileMetric === 'day_pct'
                          ? p.day_change_pct
                          : mobileMetric === 'day_pl'
                          ? p.day_change
                          : mobileMetric === 'un_pl'
                          ? p.unrealized_pl
                          : null;

                      return (
                        <div
                          key={p.symbol}
                          {...getPrefetchHandlers(p.symbol)}
                          onClick={() => onQuickPeek(p.symbol)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onQuickPeek(p.symbol);
                            }
                          }}
                          className="row-hover px-3.5 py-2.5 flex items-center justify-between gap-2.5 cursor-pointer"
                          style={{ borderBottom: '1px solid var(--border)' }}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <TickerBadge symbol={p.symbol} isEtf={p.asset_type === 'ETF'} size="sm" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="num text-[14px] font-bold tracking-tight">{p.symbol}</span>
                                {p.asset_type === 'ETF' ? (
                                  <Badge tone="accent">ETF</Badge>
                                ) : (p.brokers ?? []).length > 1 ? (
                                  <Badge tone="neutral">{p.lots.length}户</Badge>
                                ) : p.brokers?.[0] ? (
                                  <Badge tone={p.brokers[0] === 'ibkr' ? 'info' : 'neutral'}>
                                    {p.brokers[0].toUpperCase()}
                                  </Badge>
                                ) : null}
                              </div>
                              <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                {p.cn_name || p.description || `${fmtQty(p.quantity, privacy)} 股`}
                                {' · '}
                                <span className="num">{fmtQty(p.quantity, privacy)}股</span>
                              </div>
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <div className="num text-[13.5px] font-semibold">{fmtPrice(p.last_price)}</div>
                            <div className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              {fmtCompactMoney(p.market_value, privacy)}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              cycleMobileMetric();
                            }}
                            aria-label={`切换指标显示（当前 ${MOBILE_METRIC_LABEL[mobileMetric]}）`}
                            className="press num min-w-[70px] text-center rounded-lg px-2 py-1.5 text-[12px] font-bold shrink-0 cursor-pointer"
                            style={
                              metricVal !== null
                                ? {
                                    backgroundColor: directionBg(metricVal),
                                    color: directionColor(metricVal),
                                  }
                                : {
                                    backgroundColor: 'var(--surface-subtle)',
                                    color: 'var(--text)',
                                    boxShadow: 'inset 0 0 0 1px var(--border)',
                                  }
                            }
                          >
                            {metricText}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      }
      renderWidget={renderWidget}
    />
  );
};
