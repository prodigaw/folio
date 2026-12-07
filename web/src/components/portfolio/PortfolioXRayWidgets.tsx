import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, Layers } from 'lucide-react';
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
};
