import React from 'react';
import { Flame, ShieldAlert } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import { useStressTestQuery } from '../../hooks/useAppQueries';
import { MonteCarloFanChart } from '../charts/MonteCarloFanChart';
import { fmtMoney, fmtPct } from '../../utils/format';
import { Badge, Card, ProgressBar, QueryErrorPanel, Skeleton } from '../ui/Primitives';

export const LabStressPanel: React.FC<{
  accountScope: string;
  enabled: boolean;
}> = ({ accountScope, enabled }) => {
  const { privacy } = usePreferences();
  const {
    data: stress,
    isLoading: stressLoading,
    isError: stressError,
    error: stressErrObj,
    refetch: refetchStress,
  } = useStressTestQuery(accountScope, enabled);

  return (
        <div className="space-y-4">
          {stressLoading ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
                <Skeleton className="h-24" />
                <Skeleton className="h-24" />
                <Skeleton className="h-24" />
                <Skeleton className="h-24" />
                <Skeleton className="h-24" />
              </div>
              <Skeleton className="h-64" />
              <div className="text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                正在计算组合 Beta、VaR/CVaR 与 12 个月蒙特卡洛分位数…
              </div>
            </div>
          ) : stressError || !stress ? (
            <Card icon={<ShieldAlert className="h-4 w-4" />} title="压测与蒙特卡洛计算失败">
              <QueryErrorPanel
                title="无法加载组合压力测试数据"
                message={stressErrObj instanceof Error ? stressErrObj.message : '接口请求异常，请稍后重试'}
                onRetry={() => void refetchStress()}
              />
            </Card>
          ) : (
            <>
              <div className="metric-ribbon grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 overflow-hidden">
                <div className="px-4 py-3.5">
                  <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>组合加权 Beta</div>
                  <div className="num text-[24px] font-bold tracking-tight mt-1">{stress.portfolio_beta.toFixed(2)}</div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>相对标普 500 基准</div>
                </div>
                <div className="px-4 py-3.5" style={{ borderLeft: '1px solid var(--border)' }}>
                  <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>估算年化波动率</div>
                  <div className="num text-[24px] font-bold tracking-tight mt-1">{stress.est_annual_vol_pct.toFixed(1)}%</div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>按行业 Beta 加权估算</div>
                </div>
                <div
                  className="px-4 py-3.5 border-t sm:border-t-0 sm:border-l"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>月度 95% VaR</div>
                  <div className="num text-[24px] font-bold tracking-tight mt-1" style={{ color: 'var(--market-down)' }}>
                    {privacy ? '••••' : `-${fmtMoney(stress.monthly_var_95, false)}`}
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>95% 置信度单月在险价值</div>
                </div>
                <div
                  className="px-4 py-3.5 border-t lg:border-t-0 border-l sm:border-l-0 lg:border-l"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>月度 95% CVaR</div>
                  <div className="num text-[24px] font-bold tracking-tight mt-1" style={{ color: 'var(--market-down)' }}>
                    {privacy ? '••••' : `-${fmtMoney(stress.monthly_cvar_95, false)}`}
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>极端 5% 尾部平均亏损</div>
                </div>
                <div
                  className="px-4 py-3.5 border-t lg:border-t-0 sm:border-l col-span-2 sm:col-span-1"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>前三大集中度 / HHI</div>
                  <div
                    className="num text-[24px] font-bold tracking-tight mt-1"
                    style={{ color: stress.top3_weight_pct > 55 ? 'var(--status-warning)' : 'var(--text)' }}
                  >
                    {stress.top3_weight_pct.toFixed(1)}%
                  </div>
                  <div className="text-[11px] mt-0.5 num" style={{ color: 'var(--text-muted)' }}>
                    HHI {Math.round(stress.concentration_hhi)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                <div className="lg:col-span-7">
                  <Card
                    icon={<ShieldAlert className="h-4 w-4" />}
                    title="极端历史危机压力测试"
                    subtitle="按 GICS 行业敏感度与个股 Beta 测算组合冲击与 Margin Call 预警（条形图比例尺 0% → -50%+）"
                  >
                    <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                      {stress.scenarios.map((sc) => {
                        const shockWidth = Math.min(100, Math.max(6, Math.round(Math.abs(sc.portfolio_impact_pct) * 2)));
                        return (
                          <div
                            key={sc.id}
                            className="py-3.5 first:pt-1 last:pb-1 space-y-2.5"
                            style={{ borderColor: 'var(--border)' }}
                          >
                            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5">
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-[14.5px] font-semibold tracking-tight">{sc.name}</span>
                                  <Badge tone="neutral" className="num">
                                    大盘 {fmtPct(sc.market_shock_pct)}
                                  </Badge>
                                  {sc.margin_call_risk ? (
                                    <Badge tone="danger" dot>
                                      <ShieldAlert className="h-3 w-3" /> Margin Call 风险
                                    </Badge>
                                  ) : (
                                    <Badge tone="success" dot>
                                      保证金安全
                                    </Badge>
                                  )}
                                </div>
                                <div className="text-[12px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                                  {sc.description} · 最大拖累：{sc.worst_symbol || '—'} ({fmtPct(sc.worst_symbol_pct)})
                                </div>
                              </div>
                              <div className="sm:text-right num shrink-0">
                                <div className="text-[16px] font-bold tracking-tight" style={{ color: 'var(--market-down)' }}>
                                  {fmtPct(sc.portfolio_impact_pct)} ({fmtMoney(sc.impact_dollar, privacy)})
                                </div>
                                <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                                  冲击后净值 {fmtMoney(sc.projected_nav, privacy)}
                                </div>
                              </div>
                            </div>
                            <ProgressBar value={shockWidth} color="var(--market-down)" height="xs" />
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                </div>

                <div className="lg:col-span-5">
                  <Card
                    icon={<Flame className="h-4 w-4" />}
                    title="12 个月蒙特卡洛分位预测带 (P10 – P90)"
                    subtitle="GBM 几何布朗运动 · 基于组合加权 Beta 与估算年化波动率"
                  >
                    <div className="space-y-3.5">
                      <div
                        className="rounded-2xl p-3"
                        style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <MonteCarloFanChart points={stress.monte_carlo} privacy={privacy} />
                      </div>
                      <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                        {stress.monte_carlo_note}
                      </p>
                      {stress.monte_carlo.length > 0 && (
                        <div
                          className="grid grid-cols-3 divide-x pt-3"
                          style={{ borderTop: '1px solid var(--border)', borderColor: 'var(--border)' }}
                        >
                          <div className="pr-2.5" style={{ borderColor: 'var(--border)' }}>
                            <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                              悲观 P10 (12M)
                            </div>
                            <div className="num text-[15px] font-semibold mt-1 truncate" style={{ color: 'var(--market-down)' }}>
                              {fmtMoney(stress.monte_carlo[stress.monte_carlo.length - 1].p10, privacy)}
                            </div>
                          </div>
                          <div className="px-2.5" style={{ borderColor: 'var(--border)' }}>
                            <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                              中位 P50 (12M)
                            </div>
                            <div className="num text-[15px] font-semibold mt-1 truncate">
                              {fmtMoney(stress.monte_carlo[stress.monte_carlo.length - 1].p50, privacy)}
                            </div>
                          </div>
                          <div className="pl-2.5" style={{ borderColor: 'var(--border)' }}>
                            <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                              乐观 P90 (12M)
                            </div>
                            <div className="num text-[15px] font-semibold mt-1 truncate" style={{ color: 'var(--market-up)' }}>
                              {fmtMoney(stress.monte_carlo[stress.monte_carlo.length - 1].p90, privacy)}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </Card>
                </div>
              </div>
            </>
          )}
        </div>
  );
};
