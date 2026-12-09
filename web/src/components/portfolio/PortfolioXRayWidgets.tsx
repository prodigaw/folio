import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, ChevronDown, ChevronUp, Layers, ShieldAlert } from 'lucide-react';
import type { WidgetInstance } from '../../context/WorkspaceLayoutContext';
import type { XRayReport } from '../../types/api';
import { fmtMoney } from '../../utils/format';
import { Badge, Card, EmptyState, ProgressBar, QueryErrorPanel, Skeleton, StatTile } from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';
import { WeightBar } from './portfolioTypes';

export interface PortfolioXRayWidgetProps {
  widget: WidgetInstance;
  xrayData?: XRayReport;
  xrayLoading: boolean;
  xrayError: boolean;
  xrayErrObj: unknown;
  refetchXRay: () => unknown;
  privacy: boolean;
}

type XRayFilterKind = 'all' | 'mixed' | 'direct' | 'via' | 'asset' | 'residual';

function formatSourceLabel(source?: string, asOf?: string, holdingsCount?: number): string {
  if (source === 'sec_nport') {
    return asOf ? `SEC N-PORT · ${asOf}` : 'SEC N-PORT 全量';
  }
  if (source === 'moomoo' || (!source && (holdingsCount ?? 0) > 0)) {
    return 'Moomoo 重仓';
  }
  return '基础披露';
}

function getKindMeta(kind: XRayReport['stocks'][number]['kind']): {
  label: string;
  tone: 'warning' | 'info' | 'neutral' | 'success' | 'danger';
} {
  switch (kind) {
    case 'mixed':
      return { label: '双重重叠', tone: 'warning' };
    case 'direct':
      return { label: '直持', tone: 'info' };
    case 'via':
      return { label: 'ETF 穿透', tone: 'neutral' };
    case 'asset':
      return { label: '固收/非股', tone: 'success' };
    case 'residual':
    default:
      return { label: '未披露残余', tone: 'danger' };
  }
}

function formatStockCodeDisplay(symbol: string, kind: XRayReport['stocks'][number]['kind']): string {
  if (kind !== 'asset') return symbol;
  switch (symbol.toUpperCase()) {
    case 'BOND:UST':
      return 'UST';
    case 'BOND:CORP':
      return 'BOND';
    case 'CASH:MMF':
      return 'CASH';
    case 'INTL:EQ':
      return 'INTL';
    case 'DERIV:STRAT':
      return 'STRAT';
    default:
      return symbol.replace(/^[A-Z]+:/, '') || symbol;
  }
}

export const PortfolioSectorsWidget: React.FC<PortfolioXRayWidgetProps> = ({
  widget,
  xrayData,
  xrayLoading,
  xrayError,
  xrayErrObj,
  refetchXRay,
  privacy,
}) => {
  const limit = Number(widget.config?.itemLimit ?? 10);
  const dynamicSubtitle = useMemo(() => {
    if (widget.subtitle) return widget.subtitle;
    const funds = xrayData?.funds ?? [];
    if (funds.length === 0) return '基于直接持仓 GICS 行业分类汇总';
    const names = funds.slice(0, 3).map((f) => f.symbol).join(' / ');
    return funds.length > 3
      ? `含直接持仓 + ${names} 等 ${funds.length} 支基金底层穿透汇总`
      : `含直接持仓 + ${names} 底层穿透汇总`;
  }, [widget.subtitle, xrayData?.funds]);

  return (
    <Card
      icon={<Layers className="h-4 w-4" />}
      title={widget.title || 'GICS 行业穿透暴露'}
      subtitle={dynamicSubtitle}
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
};

export const PortfolioXRayStocksWidget: React.FC<PortfolioXRayWidgetProps> = ({
  widget,
  xrayData,
  xrayLoading,
  xrayError,
  xrayErrObj,
  refetchXRay,
  privacy,
}) => {
  const navigate = useNavigate();
  const baseLimit = Number(widget.config?.itemLimit ?? 20);
  const [kindFilter, setKindFilter] = useState<XRayFilterKind>('all');
  const [showAll, setShowAll] = useState(false);
  const [expandFees, setExpandFees] = useState(false);

  const allStocks = useMemo(() => xrayData?.stocks ?? [], [xrayData?.stocks]);

  const kindCounts = useMemo(() => {
    const counts: Record<XRayFilterKind, number> = {
      all: allStocks.length,
      mixed: 0,
      direct: 0,
      via: 0,
      asset: 0,
      residual: 0,
    };
    for (const s of allStocks) {
      if (s.kind in counts) {
        counts[s.kind as XRayFilterKind] += 1;
      }
    }
    return counts;
  }, [allStocks]);

  const effectiveFilter: XRayFilterKind =
    kindFilter === 'all' || (kindCounts[kindFilter] ?? 0) > 0 ? kindFilter : 'all';

  const filteredStocks = useMemo(() => {
    if (effectiveFilter === 'all') return allStocks;
    return allStocks.filter((s) => s.kind === effectiveFilter);
  }, [allStocks, effectiveFilter]);

  const visibleStocks = showAll ? filteredStocks : filteredStocks.slice(0, baseLimit);
  const funds = xrayData?.funds ?? [];
  const unpenetrated = xrayData?.unpenetrated ?? [];

  const rawFilterChips: Array<{ key: XRayFilterKind; label: string; count: number }> = [
    { key: 'all', label: '全部', count: kindCounts.all },
    { key: 'mixed', label: '双重重叠', count: kindCounts.mixed },
    { key: 'direct', label: '仅直持', count: kindCounts.direct },
    { key: 'via', label: 'ETF 穿透', count: kindCounts.via },
    { key: 'asset', label: '固收/非股', count: kindCounts.asset },
    { key: 'residual', label: '未披露残余', count: kindCounts.residual },
  ];
  const filterChips = rawFilterChips.filter((c) => c.key === 'all' || c.count > 0);

  const canNavigateRow = (s: XRayReport['stocks'][number]) => s.kind !== 'asset' && !s.symbol.includes(':');

  const residualHint = useMemo(() => {
    if (!xrayData || xrayData.total_value <= 0) return undefined;
    if (xrayData.residual_value <= 0.01) return '穿透覆盖完整';
    const pct = (xrayData.residual_value / xrayData.total_value) * 100;
    return `未披露残余 ${fmtMoney(xrayData.residual_value, privacy)} (${pct.toFixed(1)}%)`;
  }, [xrayData, privacy]);

  return (
    <Card
      icon={<Layers className="h-4 w-4" />}
      title={widget.title || '底层股票真实暴露 (X-Ray)'}
      subtitle={
        widget.subtitle ||
        (xrayData
          ? `重叠持股 ${xrayData.overlap_count} 只 · 已穿透 ${xrayData.penetrated_count}/${funds.length} 支基金`
          : '')
      }
    >
      {xrayError && !xrayData ? (
        <QueryErrorPanel title="底层持仓穿透加载失败" error={xrayErrObj} onRetry={refetchXRay} />
      ) : xrayLoading ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="space-y-4">
          {xrayData && (
            <div className="grid grid-cols-2 sm:grid-cols-4 border-b pb-3">
              <div className="pr-3 py-1.5">
                <StatTile
                  label="穿透总市值"
                  value={fmtMoney(xrayData.total_value, privacy)}
                  hint={residualHint}
                />
              </div>
              <div className="px-3 py-1.5 border-l">
                <StatTile label="直接持仓暴露" value={fmtMoney(xrayData.direct_value, privacy)} />
              </div>
              <div className="pr-3 sm:px-3 py-1.5 border-t sm:border-t-0 sm:border-l">
                <StatTile
                  label="ETF 底层穿透"
                  value={fmtMoney(xrayData.indirect_value, privacy)}
                  valueColor="var(--accent)"
                />
              </div>
              <div className="px-3 py-1.5 border-t sm:border-t-0 border-l">
                <StatTile
                  label="直持/ETF 重叠"
                  value={`${xrayData.overlap_count} 只`}
                  hint={
                    unpenetrated.length > 0
                      ? `已穿透 ${xrayData.penetrated_count} 支 · 未穿透 ${unpenetrated.length} 支`
                      : `已穿透 ${xrayData.penetrated_count} 支基金`
                  }
                />
              </div>
            </div>
          )}

          {funds.length > 0 && (
            <div className="border-b pb-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[13px] font-semibold">ETF / 基金穿透覆盖与数据源明细</div>
                  <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    优先接入 SEC EDGAR N-PORT 官方全量持仓，自动回退 Moomoo 头部重仓披露
                  </div>
                </div>
                <span className="num text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  共 {funds.length} 支基金 · 已穿透 {xrayData?.penetrated_count ?? 0} 支
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                {funds.map((f) => (
                  <button
                    key={f.symbol}
                    type="button"
                    onClick={() => navigate(`/research/${encodeURIComponent(f.symbol)}`)}
                    className="press rounded-[var(--radius-control)] p-3 text-left space-y-2 transition-colors cursor-pointer bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)]"
                    style={{ boxShadow: 'inset 0 0 0 1px var(--border)' }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="num text-[13.5px] font-bold">{f.symbol}</span>
                          <Badge tone={f.penetrated ? 'success' : 'warning'} dot>
                            {f.penetrated ? '已穿透' : '未穿透'}
                          </Badge>
                          <Badge tone={f.holdings_source === 'sec_nport' ? 'info' : 'neutral'}>
                            {formatSourceLabel(f.holdings_source, f.holdings_as_of, f.holdings_count)}
                          </Badge>
                        </div>
                        <div className="text-[11.5px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {f.description}
                        </div>
                      </div>
                      <div className="num text-right shrink-0">
                        <div className="text-xs font-semibold">{f.weight_pct.toFixed(1)}%</div>
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {fmtMoney(f.market_value, privacy)}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] num">
                        <span style={{ color: 'var(--text-secondary)' }}>
                          成分覆盖率 <strong>{f.coverage_pct.toFixed(1)}%</strong>
                          {f.holdings_count > 0 ? ` · ${f.holdings_count} 项` : ''}
                        </span>
                        {f.expense_ratio_pct != null && (
                          <span style={{ color: 'var(--text-muted)' }}>费率 {f.expense_ratio_pct.toFixed(2)}%</span>
                        )}
                      </div>
                      <ProgressBar value={Math.min(100, f.coverage_pct)} height="xs" />
                    </div>
                  </button>
                ))}
              </div>

              {unpenetrated.length > 0 && (
                <div
                  className="rounded-xl px-3 py-2 flex items-start gap-2 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--status-warning-soft)',
                    color: 'var(--status-warning)',
                    boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--status-warning) 24%, transparent)',
                  }}
                >
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">未达 30% 穿透门槛：</span>
                    <span className="num font-semibold">{unpenetrated.join('、')}</span>
                    <span>
                      （可能为非 N-PORT 披露架构或尚未完成同步，暂按未披露残余计入，可触发全量刷新以补齐 SEC 持仓）。
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {xrayData && (xrayData.health_check || xrayData.fee_summary) && (
            <div className="grid grid-cols-1 lg:grid-cols-12 border-b pb-4 gap-5 lg:gap-0">
              {xrayData.health_check && (() => {
                const hc = xrayData.health_check;
                const scoreColor =
                  hc.score >= 80
                    ? 'var(--status-success)'
                    : hc.score >= 65
                      ? 'var(--status-warning)'
                      : 'var(--status-danger)';
                const scoreTone = hc.score >= 80 ? 'success' : hc.score >= 65 ? 'warning' : 'danger';
                const radius = 17;
                const circ = 2 * Math.PI * radius;
                const pct = Math.max(0, Math.min(100, hc.score)) / 100;
                return (
                  <div
                    className={`${
                      xrayData.fee_summary ? 'lg:col-span-7 lg:pr-5' : 'lg:col-span-12'
                    } space-y-2.5`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-semibold">组合健康度体检评分</div>
                        <p className="text-[11.5px] mt-0.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                          {hc.summary}
                        </p>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <svg width="42" height="42" viewBox="0 0 42 42" aria-hidden="true" className="-rotate-90 shrink-0">
                          <circle
                            cx="21"
                            cy="21"
                            r={radius}
                            fill="none"
                            stroke="var(--surface-inset)"
                            strokeWidth="3.5"
                          />
                          <circle
                            cx="21"
                            cy="21"
                            r={radius}
                            fill="none"
                            stroke={scoreColor}
                            strokeWidth="3.5"
                            strokeLinecap="round"
                            strokeDasharray={circ}
                            strokeDashoffset={circ * (1 - pct)}
                          />
                        </svg>
                        <div className="flex items-baseline gap-1">
                          <span className="num text-[22px] font-bold tracking-tight" style={{ color: scoreColor }}>
                            {hc.score}
                          </span>
                          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                            / 100
                          </span>
                        </div>
                        <Badge tone={scoreTone}>{hc.grade}</Badge>
                      </div>
                    </div>

                    <div className="divide-y border-t">
                      {hc.checks.map((ck) => {
                        const tone =
                          ck.status === 'good' ? 'success' : ck.status === 'warn' ? 'warning' : 'danger';
                        return (
                          <div
                            key={ck.key}
                            className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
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
                );
              })()}

              {xrayData.fee_summary && (
                <div
                  className={`${
                    xrayData.health_check
                      ? 'lg:col-span-5 border-t pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5'
                      : 'lg:col-span-12'
                  } space-y-3 flex flex-col justify-between`}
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

                    <div
                      className="grid grid-cols-2 divide-x rounded-[var(--radius-control)]"
                      style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                    >
                      <div className="p-3">
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          预估年管理费
                        </div>
                        <div className="num text-[17px] font-semibold mt-0.5">
                          {fmtMoney(xrayData.fee_summary.est_annual_fee_usd, privacy)}
                        </div>
                      </div>
                      <div className="p-3">
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          组合综合费率
                        </div>
                        <div className="num text-[17px] font-semibold mt-0.5">
                          {xrayData.fee_summary.portfolio_weighted_fee_pct.toFixed(3)}%
                        </div>
                      </div>
                    </div>

                    {(() => {
                      const feeFunds = [...funds]
                        .filter((f) => f.expense_ratio_pct != null)
                        .sort((a, b) => (b.annual_fee_usd ?? 0) - (a.annual_fee_usd ?? 0));
                      if (feeFunds.length === 0) return null;
                      const shownFeeFunds = expandFees ? feeFunds : feeFunds.slice(0, 6);
                      return (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                              单只 ETF 费率明细（按年费降序）
                            </span>
                            {feeFunds.length > 6 && (
                              <button
                                type="button"
                                onClick={() => setExpandFees((v) => !v)}
                                className="text-[11px] font-semibold cursor-pointer hover:underline"
                                style={{ color: 'var(--accent)' }}
                              >
                                {expandFees ? '收起' : `展开全部 ${feeFunds.length} 只`}
                              </button>
                            )}
                          </div>
                          <div className="divide-y border-t">
                            {shownFeeFunds.map((f) => (
                              <div
                                key={f.symbol}
                                className="flex items-center justify-between gap-2 text-xs py-1.5"
                              >
                                <span className="num font-semibold">{f.symbol}</span>
                                <span className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                                  {f.expense_ratio_pct!.toFixed(2)}% · 约 {fmtMoney(f.annual_fee_usd ?? 0, privacy)}/年
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {(xrayData.fee_summary.optimization_tips ?? []).length > 0 && (
                    <div
                      className="rounded-xl p-3 space-y-1 text-[11.5px]"
                      style={{
                        backgroundColor: 'var(--status-warning-soft)',
                        color: 'var(--status-warning)',
                        boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--status-warning) 24%, transparent)',
                      }}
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

          {allStocks.length === 0 ? (
            <EmptyState title="暂无底层股票穿透数据" />
          ) : (
            <div className="space-y-3">
              {/* Filter chips */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按穿透类型筛选">
                  {filterChips.map((chip) => {
                    const active = effectiveFilter === chip.key;
                    return (
                      <button
                        key={chip.key}
                        type="button"
                        aria-pressed={active}
                        data-active={active ? 'true' : undefined}
                        onClick={() => {
                          setKindFilter(chip.key);
                          setShowAll(false);
                        }}
                        className="filter-chip"
                      >
                        {chip.label}{' '}
                        <span
                          className="num text-[10px] rounded-full px-1.5 leading-[15px]"
                          style={
                            active
                              ? {
                                  backgroundColor: 'color-mix(in srgb, var(--cta-text) 18%, transparent)',
                                  color: 'var(--cta-text)',
                                }
                              : { backgroundColor: 'var(--surface-hover)', color: 'var(--text-muted)' }
                          }
                        >
                          {chip.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {filteredStocks.length > baseLimit && (
                  <button
                    type="button"
                    onClick={() => setShowAll((v) => !v)}
                    className="press inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      color: 'var(--accent)',
                      boxShadow: 'inset 0 0 0 1px var(--border)',
                    }}
                  >
                    {showAll ? (
                      <>
                        收起至前 {baseLimit} 项 <ChevronUp className="h-3.5 w-3.5" />
                      </>
                    ) : (
                      <>
                        展开全部 {filteredStocks.length} 项 <ChevronDown className="h-3.5 w-3.5" />
                      </>
                    )}
                  </button>
                )}
              </div>

              {filteredStocks.length === 0 ? (
                <EmptyState compact title="当前筛选条件下暂无穿透标的" />
              ) : (
                <>
              {/* Desktop X-Ray Table */}
              <div className="hidden md:block overflow-x-auto max-h-[480px] overflow-y-auto">
                <table className="w-full dense-table text-left">
                  <thead className="sticky top-0 z-[1]">
                    <tr>
                      <th>底层标的 / 资产</th>
                      <th>穿透来源</th>
                      <th className="text-right">直接持有</th>
                      <th className="text-right">ETF 穿透</th>
                      <th className="text-right">合并权重</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleStocks.map((s) => {
                      const km = getKindMeta(s.kind);
                      const dispCode = formatStockCodeDisplay(s.symbol, s.kind);
                      const clickable = canNavigateRow(s);
                      return (
                        <tr
                          key={`${s.kind}:${s.symbol}`}
                          tabIndex={clickable ? 0 : undefined}
                          aria-label={clickable ? `查看 ${dispCode} 深度投研` : undefined}
                          onClick={() => clickable && navigate(`/research/${encodeURIComponent(s.symbol)}`)}
                          onKeyDown={
                            clickable
                              ? (e) => {
                                  if (e.target !== e.currentTarget) return;
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    navigate(`/research/${encodeURIComponent(s.symbol)}`);
                                  }
                                }
                              : undefined
                          }
                          className={clickable ? 'cursor-pointer' : ''}
                        >
                          <td>
                            <div className="flex items-center gap-2.5">
                              <TickerBadge symbol={dispCode} />
                              <div className="min-w-0">
                                <div className="num text-[13.5px] font-bold flex items-center gap-1">
                                  <span>{dispCode}</span>
                                  {clickable && <ArrowUpRight className="h-3 w-3 opacity-50" />}
                                </div>
                                <div className="text-xs truncate max-w-[220px]" style={{ color: 'var(--text-muted)' }}>
                                  {s.name}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge tone={km.tone}>{km.label}</Badge>
                              {s.via?.slice(0, 3).map((v) => (
                                <span
                                  key={v.fund}
                                  className="num rounded-full px-2 py-0.5 text-[11px] font-medium"
                                  style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
                                >
                                  {v.fund}
                                </span>
                              ))}
                              {(s.via?.length ?? 0) > 3 && (
                                <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                  +{s.via.length - 3}
                                </span>
                              )}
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
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile X-Ray Editorial Hairline Rows */}
              <div className="md:hidden divide-y border-t -mx-2">
                {visibleStocks.map((s) => {
                  const km = getKindMeta(s.kind);
                  const dispCode = formatStockCodeDisplay(s.symbol, s.kind);
                  const clickable = canNavigateRow(s);
                  return (
                    <div
                      key={`${s.kind}:${s.symbol}`}
                      role={clickable ? 'button' : undefined}
                      tabIndex={clickable ? 0 : undefined}
                      onClick={() => clickable && navigate(`/research/${encodeURIComponent(s.symbol)}`)}
                      onKeyDown={
                        clickable
                          ? (e) => {
                              if (e.target !== e.currentTarget) return;
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                navigate(`/research/${encodeURIComponent(s.symbol)}`);
                              }
                            }
                          : undefined
                      }
                      className={`px-2.5 py-3 space-y-2 ${clickable ? 'row-hover cursor-pointer' : ''}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <TickerBadge symbol={dispCode} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="num text-[14px] font-bold">{dispCode}</span>
                              <Badge tone={km.tone}>{km.label}</Badge>
                            </div>
                            <div className="text-xs truncate max-w-[180px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              {s.name}
                            </div>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="num text-[15px] font-bold">{s.weight_pct.toFixed(2)}%</div>
                          <WeightBar pct={s.weight_pct} className="w-14" />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <span style={{ color: 'var(--text-muted)' }}>直持 </span>
                          <span className="num font-semibold">{fmtMoney(s.direct, privacy)}</span>
                        </div>
                        <div>
                          <span style={{ color: 'var(--text-muted)' }}>ETF穿透 </span>
                          <span className="num font-semibold">{fmtMoney(s.indirect, privacy)}</span>
                        </div>
                      </div>

                      {s.via && s.via.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {s.via.slice(0, 3).map((v) => (
                            <span
                              key={v.fund}
                              className="num rounded-full px-2 py-0.5 text-[11px] font-medium"
                              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
                            >
                              来自 {v.fund}
                            </span>
                          ))}
                          {s.via.length > 3 && (
                            <span
                              className="num rounded-full px-2 py-0.5 text-[11px] font-medium"
                              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                            >
                              +{s.via.length - 3}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
};
