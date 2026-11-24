import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  Calendar,
  ExternalLink,
  Layers,
  Newspaper,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import type {
  AggregatedPosition,
  ResearchFinancialsResponse,
  ResearchNewsResponse,
  ResearchSignalsResponse,
  ResearchSmartMoneyResponse,
  SymbolDetailResponse,
  SymbolExecutionsResponse,
} from '../../types/api';
import { fmtCompactMoney, fmtMoney, fmtPct, fmtPrice, fmtQty } from '../../utils/format';
import { Badge, Card, DeltaPill, EmptyState, Skeleton } from '../ui/Primitives';
import { fmtShareCount } from './ResearchHeroHeader';

/* -------------------------------------------------------------------------- */
/*  Tab: 财报估值 (Equities) / ETF穿透 (ETFs)                                    */
/* -------------------------------------------------------------------------- */
export const FundamentalsPanel: React.FC<{
  symbol: string;
  isETF: boolean;
  overview?: SymbolDetailResponse;
  ovLoading: boolean;
  finData?: ResearchFinancialsResponse;
  finLoading: boolean;
  lastPx: number | null;
  heldSymSet: Set<string>;
  onSelectSymbol: (sym: string) => void;
}> = ({ symbol, isETF, overview, ovLoading, finData, finLoading, lastPx, heldSymSet, onSelectSymbol }) => {
  const fund = overview?.fund;

  const analystMetrics = useMemo(() => {
    const a = overview?.analyst;
    if (!a || !a.avg) return null;
    const upsidePct = lastPx && lastPx > 0 ? ((a.avg / lastPx) - 1) * 100 : null;
    const minP = Math.min(a.low || a.avg, lastPx || a.avg);
    const maxP = Math.max(a.high || a.avg, lastPx || a.avg);
    const span = maxP > minP ? maxP - minP : 1;
    const curPosPct = lastPx ? Math.max(0, Math.min(100, ((lastPx - minP) / span) * 100)) : null;
    const avgPosPct = Math.max(0, Math.min(100, ((a.avg - minP) / span) * 100));
    return { upsidePct, curPosPct, avgPosPct };
  }, [overview?.analyst, lastPx]);

  if (isETF) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card
          title="ETF 十大重仓股穿透 & 组合交叉持仓"
          subtitle="点击任意成分股直达个股深度投研"
        >
          {(fund?.holdings ?? []).length === 0 ? (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              暂无 ETF 成分股穿透明细
            </div>
          ) : (
            <div className="space-y-1.5 text-xs">
              {fund!.holdings!.slice(0, 10).map((h) => {
                const cleanCode = h.code.replace(/^US\./i, '');
                const isDirectHeld = heldSymSet.has(cleanCode.toUpperCase());
                return (
                  <button
                    key={h.code}
                    type="button"
                    onClick={() => onSelectSymbol(cleanCode)}
                    className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 hover:bg-[var(--surface-hover)] cursor-pointer text-left"
                    style={{ backgroundColor: 'var(--surface-subtle)' }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="num font-bold text-xs shrink-0">{cleanCode}</span>
                      <span className="truncate text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        {h.name}
                      </span>
                      {isDirectHeld && <Badge tone="info">已直持</Badge>}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="w-16 h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--border)' }}>
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.min(100, h.pct * 10)}%`, backgroundColor: 'var(--accent)' }}
                        />
                      </div>
                      <span className="num font-semibold w-12 text-right">{h.pct.toFixed(2)}%</span>
                      <ArrowUpRight className="h-3 w-3" style={{ color: 'var(--text-muted)' }} />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        <Card title="晨星风格箱 (Style Box) & GICS 行业分布">
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div style={{ color: 'var(--text-muted)' }}>投资风格</div>
                <div className="font-bold mt-0.5">
                  {fund?.style_size && fund?.style_tone
                    ? `${fund.style_size} · ${fund.style_tone}`
                    : fund?.style || '大盘核心'}
                </div>
              </div>
              <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div style={{ color: 'var(--text-muted)' }}>基金规模 (AUM)</div>
                <div className="num font-bold mt-0.5">
                  {fund?.aum ? fmtCompactMoney(Number(fund.aum), false) : '—'}
                </div>
              </div>
              <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div style={{ color: 'var(--text-muted)' }}>折溢价率 / Beta</div>
                <div className="num font-bold mt-0.5">
                  {fund?.premium !== undefined ? fmtPct(Number(fund.premium)) : '—'} /{' '}
                  {fund?.beta ? Number(fund.beta).toFixed(2) : '1.00'}
                </div>
              </div>
            </div>

            {(() => {
              const distMap = fund?.etf_dist ?? {};
              const rows = distMap.SECTORS ?? Object.values(distMap)[0] ?? [];
              if (rows.length === 0) return null;
              return (
                <div className="space-y-1.5 pt-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 行业配置权重
                  </div>
                  {rows.slice(0, 7).map((sec) => (
                    <div key={sec.name} className="flex items-center gap-2 text-[11px]">
                      <span className="w-36 truncate">{sec.name}</span>
                      <div className="flex-1 h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.min(100, sec.pct * 2.2)}%`, backgroundColor: 'var(--accent)' }}
                        />
                      </div>
                      <span className="num w-12 text-right font-medium">{sec.pct.toFixed(1)}%</span>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Row 1: Analyst Ratings & Valuation / Short Interest */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card title="华尔街分析师评级与目标价空间">
          {ovLoading ? (
            <Skeleton className="h-36" />
          ) : !overview?.analyst ? (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              当前标的暂无一致目标价
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="flex items-baseline justify-between gap-2">
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>一致目标均价</span>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="num text-xl font-bold">{fmtPrice(overview.analyst.avg)}</span>
                    {analystMetrics?.upsidePct !== null && analystMetrics?.upsidePct !== undefined && (
                      <DeltaPill
                        value={analystMetrics.upsidePct}
                        text={`潜在空间 ${fmtPct(analystMetrics.upsidePct)}`}
                      />
                    )}
                  </div>
                </div>
                <div className="text-right num">
                  <div>
                    综合评分 <strong>{overview.analyst.rating ? overview.analyst.rating.toFixed(2) : '—'}</strong> / 5.0
                  </div>
                  <div style={{ color: 'var(--text-muted)' }}>
                    覆盖 {overview.analyst.total} 位分析师 {overview.analyst.date ? `· ${overview.analyst.date}` : ''}
                  </div>
                </div>
              </div>

              <div className="rounded-xl p-2.5 space-y-1.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="flex justify-between num text-[11px]">
                  <span>最低 {fmtPrice(overview.analyst.low)}</span>
                  <span style={{ color: 'var(--accent)' }}>均价 {fmtPrice(overview.analyst.avg)}</span>
                  <span>最高 {fmtPrice(overview.analyst.high)}</span>
                </div>
                <div className="h-2 rounded-full relative" style={{ backgroundColor: 'var(--border)' }}>
                  {analystMetrics && (
                    <div
                      className="absolute top-0 bottom-0 w-1 rounded-full"
                      style={{ left: `${analystMetrics.avgPosPct}%`, backgroundColor: 'var(--accent)' }}
                      title={`目标均价 ${fmtPrice(overview.analyst.avg)}`}
                    />
                  )}
                  {analystMetrics?.curPosPct !== null && analystMetrics?.curPosPct !== undefined && (
                    <div
                      className="absolute -top-0.5 h-3 w-3 rounded-full border-2 border-white shadow"
                      style={{ left: `calc(${analystMetrics.curPosPct}% - 6px)`, backgroundColor: 'var(--text)' }}
                      title={`当前价 ${fmtPrice(lastPx)}`}
                    />
                  )}
                </div>
              </div>

              {(() => {
                const a = overview.analyst;
                const ratingSum = (a.strong_buy || 0) + (a.buy || 0) + (a.hold || 0) + (a.sell || 0);
                const isPct = ratingSum >= 95 && (a.total || 0) < 95;
                const suf = isPct ? '%' : '';
                return (
                  <div className="grid grid-cols-4 gap-1.5 text-center num text-[11px]">
                    <div className="rounded-lg p-2" style={{ backgroundColor: 'var(--market-up-soft)' }}>
                      <div style={{ color: 'var(--market-up)' }}>强买</div>
                      <div className="font-bold">{a.strong_buy}{suf}</div>
                    </div>
                    <div className="rounded-lg p-2" style={{ backgroundColor: 'var(--market-up-soft)' }}>
                      <div style={{ color: 'var(--market-up)' }}>买入</div>
                      <div className="font-bold">{a.buy}{suf}</div>
                    </div>
                    <div className="rounded-lg p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div style={{ color: 'var(--text-muted)' }}>持有</div>
                      <div className="font-bold">{a.hold}{suf}</div>
                    </div>
                    <div className="rounded-lg p-2" style={{ backgroundColor: 'var(--market-down-soft)' }}>
                      <div style={{ color: 'var(--market-down)' }}>卖出</div>
                      <div className="font-bold">{a.sell}{suf}</div>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </Card>

        <Card title="核心基本面、估值板块分位与做空详情">
          {ovLoading ? (
            <Skeleton className="h-36" />
          ) : (
            <div className="space-y-2.5 text-xs">
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>PE (TTM) / 历史分位</div>
                  <div className="num font-bold mt-0.5">
                    {overview?.valuation
                      ? `${overview.valuation.current.toFixed(1)}x (${overview.valuation.percentile.toFixed(0)}%分位)`
                      : fund?.pe
                        ? `${Number(fund.pe).toFixed(1)}x`
                        : '—'}
                  </div>
                  {overview?.valuation && (
                    <div className="num text-[10px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      均值 {overview.valuation.avg.toFixed(1)} · 中位 {overview.valuation.median.toFixed(1)}
                      {overview.valuation.total > 0 ? ` · 排名 #${overview.valuation.ranking}/${overview.valuation.total}` : ''}
                    </div>
                  )}
                </div>

                <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>
                    {overview?.valuation?.plate_name ? `${overview.valuation.plate_name}对标` : 'PB / EPS (TTM)'}
                  </div>
                  <div className="num font-bold mt-0.5">
                    {overview?.valuation?.plate_avg
                      ? `板块均值 ${overview.valuation.plate_avg.toFixed(1)}x`
                      : `${fund?.pb ? `${Number(fund.pb).toFixed(2)}x` : '—'} / ${fund?.eps ? fmtPrice(Number(fund.eps)) : '—'}`}
                  </div>
                  {overview?.valuation?.plate_ranking ? (
                    <div className="num text-[10px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      板块内估值排名 #{overview.valuation.plate_ranking}
                    </div>
                  ) : null}
                </div>

                <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>Beta / ROE / 毛利率</div>
                  <div className="num font-bold mt-0.5">
                    {fund?.beta ? Number(fund.beta).toFixed(2) : '—'} /{' '}
                    {fund?.roe ? `${Number(fund.roe).toFixed(1)}%` : '—'} /{' '}
                    {fund?.gross_margin ? `${Number(fund.gross_margin).toFixed(1)}%` : '—'}
                  </div>
                </div>

                <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>做空比例 / 股数 / 回补</div>
                  <div className="num font-bold mt-0.5">
                    {overview?.short ? `${overview.short.pct.toFixed(2)}% (${overview.short.days}天)` : '—'}
                  </div>
                  {overview?.short?.shares ? (
                    <div className="num text-[10px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      做空 {fmtShareCount(overview.short.shares)} 股 {overview.short.date ? `· ${overview.short.date}` : ''}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Row 2: Quarterly Financial Statements */}
      <Card title={`${symbol} 季度核心财务报表趋势 (营收 / 营业利润 / 净利润 / 毛利率)`}>
        {finLoading ? (
          <Skeleton className="h-44" />
        ) : !finData || (finData.statements ?? []).length === 0 ? (
          <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            暂无季度财务报表数据
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            {(() => {
              const stmts = finData.statements.slice(0, 6);
              const maxRev = Math.max(1, ...stmts.map((s) => Math.abs(s.revenue || 0)));
              return (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {stmts.slice(0, 4).map((st) => {
                    const opVal = st.operating_profit ?? st.fcf ?? 0;
                    const revW = Math.min(100, (Math.abs(st.revenue) / maxRev) * 100);
                    const opW = Math.min(100, (Math.abs(opVal) / maxRev) * 100);
                    const netW = Math.min(100, (Math.abs(st.net_income) / maxRev) * 100);
                    return (
                      <div key={st.period} className="rounded-xl p-2.5 space-y-1.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="flex items-center justify-between font-semibold">
                          <span>{st.period}</span>
                          <span className="num text-[10px]" style={{ color: 'var(--accent)' }}>
                            毛利 {st.gross_margin.toFixed(1)}%
                          </span>
                        </div>
                        <div className="space-y-1 text-[10px] num">
                          <div>
                            <div className="flex justify-between">
                              <span style={{ color: 'var(--text-muted)' }}>营收</span>
                              <span className="font-semibold">{fmtCompactMoney(st.revenue, false)}</span>
                            </div>
                            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--border)' }}>
                              <div className="h-full rounded-full" style={{ width: `${revW}%`, backgroundColor: 'var(--accent)' }} />
                            </div>
                          </div>
                          <div>
                            <div className="flex justify-between">
                              <span style={{ color: 'var(--text-muted)' }}>营业利润</span>
                              <span className="font-semibold">{fmtCompactMoney(opVal, false)}</span>
                            </div>
                            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--border)' }}>
                              <div className="h-full rounded-full" style={{ width: `${opW}%`, backgroundColor: '#06b6d4' }} />
                            </div>
                          </div>
                          <div>
                            <div className="flex justify-between">
                              <span style={{ color: 'var(--text-muted)' }}>净利润</span>
                              <span className="font-semibold">{fmtCompactMoney(st.net_income, false)}</span>
                            </div>
                            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--border)' }}>
                              <div className="h-full rounded-full" style={{ width: `${netW}%`, backgroundColor: 'var(--market-up)' }} />
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}

            <div className="overflow-x-auto">
              <table className="w-full dense-table text-left">
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    <th>报告期</th>
                    <th className="text-right">营业总收入</th>
                    <th className="text-right">营收同比</th>
                    <th className="text-right">毛利率</th>
                    <th className="text-right">营业利润</th>
                    <th className="text-right">净利润</th>
                    <th className="text-right">净利率</th>
                  </tr>
                </thead>
                <tbody>
                  {finData.statements.slice(0, 8).map((st, i) => {
                    const netMargin = st.revenue > 0 ? (st.net_income / st.revenue) * 100 : null;
                    const opVal = st.operating_profit ?? st.fcf ?? 0;
                    return (
                      <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td className="font-semibold">{st.period}</td>
                        <td className="num text-right">{fmtCompactMoney(st.revenue, false)}</td>
                        <td className="num text-right">{st.revenue_yoy ? fmtPct(st.revenue_yoy) : '—'}</td>
                        <td className="num text-right">{st.gross_margin.toFixed(1)}%</td>
                        <td className="num text-right">{opVal ? fmtCompactMoney(opVal, false) : '—'}</td>
                        <td className="num text-right font-semibold">{fmtCompactMoney(st.net_income, false)}</td>
                        <td className="num text-right">{netMargin !== null ? `${netMargin.toFixed(1)}%` : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Card>

      {/* Row 3: Forward EPS Estimates, Revenue Breakdown & Historical Surprise */}
      <Card title="未来 4 季 EPS 一致预期、历史超预期追踪 & 营收构成">
        {finLoading ? (
          <Skeleton className="h-44" />
        ) : !finData ? (
          <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            暂无财报预期数据
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            {(finData.estimates?.future ?? []).length > 0 && (
              <div className="space-y-1.5">
                <div className="font-semibold flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 华尔街未来季度一致预期 (Forward Estimates)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {finData.estimates.future.slice(0, 4).map((fe, idx) => {
                    const impliedFwdPe = lastPx && fe.eps_est > 0 ? lastPx / (fe.eps_est * 4) : null;
                    return (
                      <div key={idx} className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-bold">{fe.period}</span>
                          <span className="num" style={{ color: 'var(--text-muted)' }}>{fe.date}</span>
                        </div>
                        <div className="num text-base font-bold mt-1" style={{ color: 'var(--accent)' }}>
                          EPS {fmtPrice(fe.eps_est)}
                        </div>
                        {impliedFwdPe && (
                          <div className="num text-[10px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            年化隐含 PE {impliedFwdPe.toFixed(1)}x
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {finData.revenue_breakdown.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-semibold">主营业务与地区营收构成</div>
                {finData.revenue_breakdown.map((rb) => (
                  <div key={rb.name} className="flex items-center gap-3">
                    <span className="w-48 truncate">{rb.name}</span>
                    <div className="flex-1 h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                      <div className="h-full rounded-full" style={{ width: `${Math.min(100, rb.value)}%`, backgroundColor: 'var(--accent)' }} />
                    </div>
                    <span className="num w-32 text-right">
                      {rb.amount && rb.amount > 0
                        ? `${fmtCompactMoney(rb.amount, false)} (${rb.value.toFixed(1)}%)`
                        : rb.yoy
                          ? `${rb.value.toFixed(1)}% (${fmtPct(rb.yoy)})`
                          : `${rb.value.toFixed(1)}%`}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {finData.estimates.historical.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full dense-table text-left">
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border)' }}>
                      <th>历史季度</th>
                      <th>覆盖规模 / 日期</th>
                      <th className="text-right">一致预期 EPS</th>
                      <th className="text-right">实际公布 EPS</th>
                      <th className="text-right">超预期幅度 (Surprise)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {finData.estimates.historical.map((e, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td className="font-semibold">{e.period}</td>
                        <td className="num" style={{ color: 'var(--text-secondary)' }}>{e.date || '—'}</td>
                        <td className="num text-right">{fmtPrice(e.eps_est)}</td>
                        <td className="num text-right font-semibold">{fmtPrice(e.eps_act)}</td>
                        <td className="num text-right">
                          <DeltaPill value={e.surprise} text={fmtPct(e.surprise)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Row 4: Deep Financial Health Ratios */}
      {finData?.ratios && Object.keys(finData.ratios).length > 0 && (
        <Card title="深度财务健康度与增长指标 (Schwab / 财报比率)">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5 text-xs">
            {[
              { label: '毛利率 (TTM)', val: finData.ratios.gross_margin ?? fund?.gross_margin, suffix: '%' },
              { label: '营业利润率', val: finData.ratios.operating_margin, suffix: '%' },
              { label: '净利率 (TTM)', val: finData.ratios.net_margin, suffix: '%' },
              { label: '净资产收益率 ROE', val: finData.ratios.roe ?? fund?.roe, suffix: '%' },
              { label: '总资产收益率 ROA', val: finData.ratios.roa, suffix: '%' },
              { label: '流动比率', val: finData.ratios.current_ratio ?? fund?.current_ratio, suffix: 'x' },
              { label: '速动比率', val: finData.ratios.quick_ratio, suffix: 'x' },
              { label: '负债权益比 D/E', val: finData.ratios.debt_to_equity, suffix: '%' },
              { label: 'EPS 同比增速', val: finData.ratios.eps_growth_ttm, suffix: '%' },
              { label: '股息率 (TTM)', val: finData.ratios.divy ?? fund?.divy, suffix: '%' },
            ]
              .filter((item) => item.val !== undefined && item.val !== null && Number(item.val) !== 0)
              .map((item) => (
                <div key={item.label} className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{item.label}</div>
                  <div className="num font-bold text-sm mt-0.5">
                    {`${Number(item.val).toFixed(2)}${item.suffix}`}
                  </div>
                </div>
              ))}
          </div>
        </Card>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/*  Tab: 资金技术 (Intraday Flow + Technical Signals + 30D Flow + Institutions) */
/* -------------------------------------------------------------------------- */
export const CapitalSignalsPanel: React.FC<{
  isETF: boolean;
  overview?: SymbolDetailResponse;
  smartData?: ResearchSmartMoneyResponse;
  smartLoading: boolean;
  sigData?: ResearchSignalsResponse;
  sigLoading: boolean;
  privacy: boolean;
}> = ({ isETF, overview, smartData, smartLoading, sigData, sigLoading, privacy }) => {
  const [flowMode, setFlowMode] = useState<'main_net' | 'net'>('main_net');

  const flowStats = useMemo(() => {
    const rows = smartData?.history_flow ?? [];
    if (rows.length === 0) return null;
    const vals = rows.map((r) => (flowMode === 'main_net' ? r.main_net : r.net));
    const maxAbs = Math.max(1, ...vals.map((v) => Math.abs(v)));
    const sum5 = vals.slice(-5).reduce((a, b) => a + b, 0);
    const sum20 = vals.slice(-20).reduce((a, b) => a + b, 0);
    const sum30 = vals.reduce((a, b) => a + b, 0);
    const posDays = vals.filter((v) => v > 0).length;
    return { rows, vals, maxAbs, sum5, sum20, sum30, posDays };
  }, [smartData?.history_flow, flowMode]);

  return (
    <div className="space-y-4">
      {/* Row 1: Intraday Capital Distribution + Technical Shape & Backtest */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card title="当日资金流分布 (主力大单 vs 散户)">
          {!overview?.flow ? (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              当前暂无当日资金流分布数据
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              {(() => {
                const f = overview.flow;
                const total = (f.in || 0) + (f.out || 0);
                const inPct = total > 0 ? (f.in / total) * 100 : 50;
                return (
                  <>
                    <div className="space-y-1">
                      <div className="flex justify-between num text-[11px] font-semibold">
                        <span style={{ color: 'var(--market-up)' }}>
                          总流入 {fmtCompactMoney(f.in, privacy)} ({inPct.toFixed(1)}%)
                        </span>
                        <span style={{ color: 'var(--market-down)' }}>
                          总流出 {fmtCompactMoney(f.out, privacy)} ({(100 - inPct).toFixed(1)}%)
                        </span>
                      </div>
                      <div className="h-2.5 rounded-full overflow-hidden flex" style={{ backgroundColor: 'var(--market-down-soft)' }}>
                        <div className="h-full" style={{ width: `${inPct}%`, backgroundColor: 'var(--market-up)' }} />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div style={{ color: 'var(--text-muted)' }}>全天总净流入</div>
                        <div
                          className="num font-bold text-sm mt-0.5"
                          style={{ color: f.net >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                        >
                          {f.net >= 0 ? '+' : ''}
                          {fmtCompactMoney(f.net, privacy)}
                        </div>
                      </div>
                      <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div style={{ color: 'var(--text-muted)' }}>主力/超大单净流入</div>
                        <div
                          className="num font-bold text-sm mt-0.5"
                          style={{ color: f.main_net >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                        >
                          {f.main_net >= 0 ? '+' : ''}
                          {fmtCompactMoney(f.main_net, privacy)}
                        </div>
                      </div>
                    </div>
                  </>
                );
              })()}
            </div>
          )}
        </Card>

        <Card title="K 线形态识别与历史指标回测">
          {sigLoading ? (
            <Skeleton className="h-32" />
          ) : (
            <div className="rounded-xl p-3 space-y-2.5 text-xs" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold flex items-center gap-1.5">
                  <TrendingUp className="h-4 w-4" style={{ color: 'var(--accent)' }} /> 技术形态与信号回测
                </div>
                {sigData?.shape?.direction && (
                  <Badge tone={sigData.shape.direction === 'BULLISH' ? 'up' : 'down'}>
                    {sigData.shape.direction === 'BULLISH' ? '看涨形态' : '看跌形态'}
                  </Badge>
                )}
              </div>
              <div>
                形态识别：<strong>{sigData?.shape?.shape_name || '当前周期均线走平，暂无显著反转形态'}</strong>
                {sigData?.shape?.forecast ? (
                  <span>
                    {' '}
                    (目标预估 <strong>{sigData.shape.forecast}</strong>)
                  </span>
                ) : null}
              </div>
              {sigData?.backtest ? (
                <div className="space-y-1.5 pt-2" style={{ borderTop: '1px solid var(--border)' }}>
                  <div className="num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    <strong>{sigData.backtest.indicator || 'MACD 趋势信号'}</strong>：历史触发{' '}
                    <strong>{sigData.backtest.occurs_total}</strong> 次 · 上涨胜率{' '}
                    <strong style={{ color: 'var(--market-up)' }}>
                      {sigData.backtest.probability_up !== undefined
                        ? `${Number(sigData.backtest.probability_up).toFixed(1)}%`
                        : '—'}
                    </strong>{' '}
                    · 平均收益 <strong>{fmtPct(sigData.backtest.avg_change_pct)}</strong>
                  </div>
                  {(sigData.backtest.max_up_pct !== undefined || sigData.backtest.max_down_pct !== undefined) && (
                    <div className="flex flex-wrap items-center gap-3 num text-[11px]">
                      {sigData.backtest.max_up_pct !== undefined && (
                        <span style={{ color: 'var(--market-up)' }}>
                          历史最大涨幅 {fmtPct(sigData.backtest.max_up_pct)}
                        </span>
                      )}
                      {sigData.backtest.max_down_pct !== undefined && (
                        <span style={{ color: 'var(--market-down)' }}>
                          历史最大回撤 {fmtPct(sigData.backtest.max_down_pct)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  暂无近期历史指标回测统计
                </div>
              )}
            </div>
          )}
        </Card>
      </div>

      {/* Row 2: 30-Day Capital Flow History Bar Chart */}
      <Card
        title="近 30 日主力大单与总资金净流入趋势"
        action={
          <div className="inline-flex rounded-lg p-0.5 text-[11px]" style={{ backgroundColor: 'var(--surface-subtle)' }}>
            <button
              type="button"
              onClick={() => setFlowMode('main_net')}
              className="rounded-md px-2 py-0.5 font-medium cursor-pointer"
              style={
                flowMode === 'main_net'
                  ? { backgroundColor: 'var(--surface)', color: 'var(--text)' }
                  : { color: 'var(--text-muted)' }
              }
            >
              主力净流入
            </button>
            <button
              type="button"
              onClick={() => setFlowMode('net')}
              className="rounded-md px-2 py-0.5 font-medium cursor-pointer"
              style={
                flowMode === 'net'
                  ? { backgroundColor: 'var(--surface)', color: 'var(--text)' }
                  : { color: 'var(--text-muted)' }
              }
            >
              全市场总净流入
            </button>
          </div>
        }
      >
        {smartLoading ? (
          <Skeleton className="h-40" />
        ) : !flowStats ? (
          <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            暂无历史资金流序列
          </div>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div style={{ color: 'var(--text-muted)' }}>近 5 日累计净流入</div>
                <div
                  className="num font-bold mt-0.5"
                  style={{ color: flowStats.sum5 >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                >
                  {flowStats.sum5 >= 0 ? '+' : ''}
                  {fmtCompactMoney(flowStats.sum5, privacy)}
                </div>
              </div>
              <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div style={{ color: 'var(--text-muted)' }}>近 20 日累计净流入</div>
                <div
                  className="num font-bold mt-0.5"
                  style={{ color: flowStats.sum20 >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                >
                  {flowStats.sum20 >= 0 ? '+' : ''}
                  {fmtCompactMoney(flowStats.sum20, privacy)}
                </div>
              </div>
              <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div style={{ color: 'var(--text-muted)' }}>近 30 日净流入胜率</div>
                <div className="num font-bold mt-0.5">
                  {flowStats.posDays} / {flowStats.rows.length} 天 (
                  {((flowStats.posDays / flowStats.rows.length) * 100).toFixed(0)}%)
                </div>
              </div>
            </div>

            <div className="rounded-xl p-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div className="h-28 flex items-center gap-1">
                {flowStats.rows.map((r, i) => {
                  const v = flowMode === 'main_net' ? r.main_net : r.net;
                  const hPct = Math.max(6, Math.round((Math.abs(v) / flowStats.maxAbs) * 100));
                  const isPos = v >= 0;
                  return (
                    <div
                      key={r.date || i}
                      className="flex-1 h-full flex flex-col justify-center group relative"
                      title={`${r.date}: ${isPos ? '+' : ''}${fmtCompactMoney(v, false)}`}
                    >
                      <div className="h-1/2 flex items-end justify-center pb-[1px]">
                        {isPos && (
                          <div
                            className="w-full rounded-t-sm transition-opacity group-hover:opacity-80"
                            style={{ height: `${hPct}%`, backgroundColor: 'var(--market-up)' }}
                          />
                        )}
                      </div>
                      <div className="h-[1px] w-full" style={{ backgroundColor: 'var(--border-strong)' }} />
                      <div className="h-1/2 flex items-start justify-center pt-[1px]">
                        {!isPos && (
                          <div
                            className="w-full rounded-b-sm transition-opacity group-hover:opacity-80"
                            style={{ height: `${hPct}%`, backgroundColor: 'var(--market-down)' }}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex justify-between num text-[10px] mt-1.5" style={{ color: 'var(--text-muted)' }}>
                <span>{flowStats.rows[0]?.date}</span>
                <span>
                  最新 ({flowStats.rows[flowStats.rows.length - 1]?.date})：
                  <strong
                    style={{
                      color:
                        flowStats.vals[flowStats.vals.length - 1] >= 0 ? 'var(--market-up)' : 'var(--market-down)',
                    }}
                  >
                    {' '}
                    {flowStats.vals[flowStats.vals.length - 1] >= 0 ? '+' : ''}
                    {fmtCompactMoney(flowStats.vals[flowStats.vals.length - 1], privacy)}
                  </strong>
                </span>
                <span>{flowStats.rows[flowStats.rows.length - 1]?.date}</span>
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* Row 3: Institutional Holders & Insider / ARK Activity */}
      {!isETF && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Card title="机构持股总览与十大重仓股东">
            {smartLoading ? (
              <Skeleton className="h-36" />
            ) : (
              <div className="space-y-3 text-xs">
                {(smartData?.overview || smartData?.changes) && (
                  <div className="grid grid-cols-3 gap-2">
                    {smartData?.overview?.institution_pct !== undefined && (
                      <div className="rounded-xl p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>机构持股比例</div>
                        <div className="num font-bold mt-0.5">{Number(smartData.overview.institution_pct).toFixed(2)}%</div>
                      </div>
                    )}
                    {smartData?.overview?.institution_count !== undefined && (
                      <div className="rounded-xl p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>持仓机构数</div>
                        <div className="num font-bold mt-0.5">{Number(smartData.overview.institution_count).toLocaleString()} 家</div>
                      </div>
                    )}
                    {smartData?.overview?.insider_pct !== undefined ? (
                      <div className="rounded-xl p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>内部人/高管持股</div>
                        <div className="num font-bold mt-0.5">{Number(smartData.overview.insider_pct).toFixed(2)}%</div>
                      </div>
                    ) : smartData?.changes?.net_change_shares !== undefined ? (
                      <div className="rounded-xl p-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>当季机构净变动</div>
                        <div
                          className="num font-bold mt-0.5"
                          style={{
                            color:
                              Number(smartData.changes.net_change_shares) >= 0 ? 'var(--market-up)' : 'var(--market-down)',
                          }}
                        >
                          {Number(smartData.changes.net_change_shares) >= 0 ? '+' : ''}
                          {fmtShareCount(Number(smartData.changes.net_change_shares))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}

                {(smartData?.institutions ?? []).length === 0 ? (
                  <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>暂无机构持仓记录</div>
                ) : (
                  <div className="space-y-1.5">
                    {smartData!.institutions.slice(0, 8).map((inst) => (
                      <div
                        key={inst.name}
                        className="flex items-center justify-between gap-2 py-1.5"
                        style={{ borderBottom: '1px solid var(--border)' }}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium">{inst.name}</div>
                          {inst.shares > 0 && (
                            <div className="num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              持有 {fmtShareCount(inst.shares)} 股
                            </div>
                          )}
                        </div>
                        <div className="text-right num shrink-0">
                          <div className="font-bold">{inst.pct.toFixed(2)}%</div>
                          {inst.change_shares !== 0 && (
                            <div
                              className="text-[10px]"
                              style={{ color: inst.change_shares >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                            >
                              {inst.change_shares >= 0 ? '+' : ''}
                              {fmtShareCount(inst.change_shares)}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </Card>

          <Card title="高管内幕交易 (Form 4 / 144) & ARK 动态">
            {smartLoading ? (
              <Skeleton className="h-36" />
            ) : (
              <div className="space-y-3 text-xs">
                {smartData?.ark && (
                  <div className="rounded-xl p-2.5 flex items-center justify-between" style={{ backgroundColor: 'var(--accent-soft)' }}>
                    <div>
                      <div className="font-semibold">ARK Invest 基金持仓动态</div>
                      <div className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                        最近交易日 {smartData.ark.last_transaction_date}
                        {smartData.ark.transaction_count ? ` · 近周期操作 ${smartData.ark.transaction_count} 次` : ''}
                      </div>
                    </div>
                    <span className="num font-bold">
                      净变动 {Number(smartData.ark.net_shares ?? 0) >= 0 ? '+' : ''}
                      {Number(smartData.ark.net_shares ?? 0).toLocaleString()} 股
                    </span>
                  </div>
                )}
                {(smartData?.insiders ?? []).length === 0 ? (
                  <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>近期暂无高管内幕交易申报</div>
                ) : (
                  (smartData?.insiders ?? []).slice(0, 6).map((ins, i) => (
                    <div key={i} className="flex items-center justify-between gap-2 py-1" style={{ borderBottom: '1px solid var(--border)' }}>
                      <div className="min-w-0">
                        <div className="font-medium truncate">{ins.name}</div>
                        <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>{ins.date} · {ins.note}</div>
                      </div>
                      <Badge tone={ins.action === 'BUY' ? 'up' : 'down'}>
                        {ins.action} {ins.shares.toLocaleString()}
                        {ins.price > 0 ? ` @ ${fmtPrice(ins.price)}` : ' 股'}
                      </Badge>
                    </div>
                  ))
                )}
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/*  Tab: 资讯 (Dedicated Stock News & Event Catalysts)                         */
/* -------------------------------------------------------------------------- */
export const NewsPanel: React.FC<{
  symbol: string;
  overview?: SymbolDetailResponse;
  newsData?: ResearchNewsResponse;
  newsLoading: boolean;
}> = ({ symbol, overview, newsData, newsLoading }) => {
  const fund = overview?.fund;
  const items = newsData?.items ?? [];

  const hasCatalyst = Boolean(fund?.next_ex || fund?.last_ex || (fund?.splits && fund.splits.length > 0));

  return (
    <div className="space-y-4">
      {hasCatalyst && (
        <div
          className="card-surface px-4 py-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs"
        >
          <span className="font-semibold flex items-center gap-1.5 shrink-0">
            <Calendar className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 近期关键日程
          </span>
          {fund?.next_ex && (
            <span className="num">
              <span style={{ color: 'var(--text-muted)' }}>下次除息：</span>
              <strong>{fund.next_ex}</strong>
              {fund.next_ps || fund.estimated_next_ps ? (
                <span className="ml-1" style={{ color: 'var(--accent)' }}>
                  (每股 {fmtPrice(fund.next_ps || fund.estimated_next_ps)})
                </span>
              ) : null}
            </span>
          )}
          {!fund?.next_ex && fund?.last_ex && (
            <span className="num">
              <span style={{ color: 'var(--text-muted)' }}>最近除息：</span>
              <strong>{fund.last_ex}</strong>
            </span>
          )}
          {fund?.splits && fund.splits.length > 0 && (
            <span className="num">
              <span style={{ color: 'var(--text-muted)' }}>最近拆股：</span>
              <strong>{fund.splits[0].ex} ({fund.splits[0].rate})</strong>
            </span>
          )}
        </div>
      )}

      <Card
        title={`${symbol} 实时舆情与资讯快讯`}
        subtitle={items.length > 0 ? `共 ${items.length} 条相关动态 · 来源 ${newsData?.source || '实时资讯流'}` : '聚合个股公告、财经快讯与媒体报道'}
      >
        {newsLoading ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Newspaper className="h-6 w-6" />}
            title={`暂无 ${symbol} 最新舆情资讯`}
            description="当前数据源未返回该标的近期快讯，稍后刷新或切换其他标的查看。"
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
            {items.slice(0, 20).map((n, i) => (
              <a
                key={n.id || i}
                href={n.url}
                target="_blank"
                rel="noreferrer"
                className="group flex flex-col justify-between rounded-xl p-3.5 transition-colors hover:bg-[var(--surface-hover)]"
                style={{ backgroundColor: 'var(--surface-subtle)' }}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-semibold text-[13px] leading-snug group-hover:text-[var(--accent)] transition-colors">
                      {n.title}
                    </h3>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0 mt-0.5 opacity-50 group-hover:opacity-100" style={{ color: 'var(--text-muted)' }} />
                  </div>
                  {n.summary && (
                    <p className="mt-1.5 text-[11.5px] leading-relaxed line-clamp-3" style={{ color: 'var(--text-secondary)' }}>
                      {n.summary}
                    </p>
                  )}
                </div>
                <div className="mt-2.5 pt-2 flex items-center justify-between text-[10.5px]" style={{ color: 'var(--text-muted)', borderTop: '1px solid var(--border)' }}>
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Newspaper className="h-3 w-3" /> {n.source || '财经快讯'}
                  </span>
                  <span className="num">{n.time}</span>
                </div>
              </a>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/*  Tab: 公司 — Corporate Actions (Dividends / Splits / Buybacks) & Chains     */
/* -------------------------------------------------------------------------- */
export const CompanyExtrasPanel: React.FC<{
  overview?: SymbolDetailResponse;
  heldPos?: AggregatedPosition;
  sigData?: ResearchSignalsResponse;
  sigLoading: boolean;
  privacy: boolean;
}> = ({ overview, heldPos, sigData, sigLoading, privacy }) => {
  const fund = overview?.fund;
  const plates = fund?.plates ?? [];
  const chains = sigData?.chains ?? [];

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <Card title="分红派息与拆股记录 (公司行动)">
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div style={{ color: 'var(--text-muted)' }}>TTM 股息 / 股息率</div>
              <div className="num font-bold mt-0.5">
                {fund?.div_ps_ttm ? fmtPrice(fund.div_ps_ttm) : fund?.div ? fmtPrice(Number(fund.div)) : '—'}
                {fund?.divy ? ` (${Number(fund.divy).toFixed(2)}%)` : ''}
              </div>
            </div>
            <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div style={{ color: 'var(--text-muted)' }}>下次除息预告</div>
              <div className="num font-bold mt-0.5">
                {fund?.next_ex ? `${fund.next_ex}` : fund?.last_ex ? `最近 ${fund.last_ex}` : '暂未公告'}
              </div>
              {(fund?.next_ps || fund?.estimated_next_ps) ? (
                <div className="num text-[10px]" style={{ color: 'var(--accent)' }}>
                  单次每股 {fmtPrice(fund.next_ps || fund.estimated_next_ps)}
                </div>
              ) : null}
            </div>
            <div className="rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div style={{ color: 'var(--text-muted)' }}>
                {heldPos ? '持仓成本股息率 / 预计到手' : '历史派息次数'}
              </div>
              <div className="num font-bold mt-0.5">
                {heldPos && heldPos.avg_cost > 0 && fund?.div_ps_ttm
                  ? `${((fund.div_ps_ttm / heldPos.avg_cost) * 100).toFixed(2)}%`
                  : fund?.div_count
                    ? `累计 ${fund.div_count} 次`
                    : '—'}
              </div>
              {heldPos && (fund?.next_ps || fund?.estimated_next_ps) ? (
                <div className="num text-[10px]" style={{ color: 'var(--market-up)' }}>
                  单次预计 +{fmtMoney(heldPos.quantity * Number(fund.next_ps || fund.estimated_next_ps || 0), privacy)}
                </div>
              ) : null}
            </div>
          </div>

          <div className="space-y-1.5">
            {(fund?.div_history ?? []).slice(0, 5).map((d, i) => (
              <div
                key={`div-${i}`}
                className="flex items-center justify-between rounded-lg px-2.5 py-1.5 num text-[11px]"
                style={{ backgroundColor: 'var(--surface-subtle)' }}
              >
                <span className="flex items-center gap-1.5">
                  <Badge tone="success">派息</Badge> 除息 {d.ex} · 派息 {d.pay}
                </span>
                <span className="font-semibold">每股 {fmtPrice(d.ps)}</span>
              </div>
            ))}
            {(fund?.splits ?? []).slice(0, 3).map((sp, i) => (
              <div
                key={`sp-${i}`}
                className="flex items-center justify-between rounded-lg px-2.5 py-1.5 num text-[11px]"
                style={{ backgroundColor: 'var(--surface-subtle)' }}
              >
                <span className="flex items-center gap-1.5">
                  <Badge tone="info">拆股</Badge> 生效日 {sp.ex}
                </span>
                <span className="font-semibold">比例 {sp.rate}</span>
              </div>
            ))}
            {(fund?.buybacks ?? []).slice(0, 2).map((bb, i) => (
              <div
                key={`bb-${i}`}
                className="flex items-center justify-between rounded-lg px-2.5 py-1.5 num text-[11px]"
                style={{ backgroundColor: 'var(--surface-subtle)' }}
              >
                <span className="flex items-center gap-1.5">
                  <Badge tone="neutral">回购</Badge> {bb.date}
                </span>
                <span className="font-semibold">
                  {bb.amount ? fmtCompactMoney(bb.amount, false) : `${fmtShareCount(bb.shares)} 股`}
                </span>
              </div>
            ))}
            {(fund?.div_history ?? []).length === 0 &&
              (fund?.splits ?? []).length === 0 &&
              (fund?.buybacks ?? []).length === 0 && (
                <div className="py-4 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  暂无近期派息、拆股或回购记录
                </div>
              )}
          </div>
        </div>
      </Card>

      <Card title="所属概念板块与关联美股产业链">
        {sigLoading && plates.length === 0 ? (
          <Skeleton className="h-36" />
        ) : (
          <div className="space-y-3 text-xs">
            {plates.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                  概念与行业标签
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {plates.map((pl) => (
                    <span
                      key={pl}
                      className="rounded-lg px-2 py-1 text-[11px] font-medium"
                      style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
                    >
                      {pl}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="font-semibold flex items-center gap-1.5">
                <BarChart3 className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 关联美股主题产业链
              </div>
              {sigLoading ? (
                <Skeleton className="h-24" />
              ) : chains.length === 0 ? (
                <div className="py-5 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  暂无关联产业链数据
                </div>
              ) : (
                chains.slice(0, 6).map((ch, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5"
                    style={{ backgroundColor: 'var(--surface-subtle)' }}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{ch.name}</div>
                      {ch.role && (
                        <div className="text-[10px] line-clamp-1" style={{ color: 'var(--text-muted)' }}>
                          {ch.role}
                        </div>
                      )}
                    </div>
                    {ch.change_pct !== undefined ? (
                      <DeltaPill value={ch.change_pct} text={fmtPct(ch.change_pct)} />
                    ) : ch.market_cap ? (
                      <span className="num text-[10px] shrink-0" style={{ color: 'var(--text-secondary)' }}>
                        规模 {fmtCompactMoney(ch.market_cap, false)}
                      </span>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/*  Tab: 持仓 — Open HIFO Tax Lots & Historical Executions                     */
/* -------------------------------------------------------------------------- */
export const PositionExtrasPanel: React.FC<{
  symbol: string;
  execData?: SymbolExecutionsResponse;
  lastPx: number | null;
  privacy: boolean;
}> = ({ symbol, execData, lastPx, privacy }) => {
  const openLots = execData?.open_lots ?? [];
  const markers = useMemo(() => {
    const raw = execData?.markers ?? [];
    return [...raw].sort((a, b) => b.ts - a.ts);
  }, [execData?.markers]);

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <Card
        title={`${symbol} 未平仓 HIFO 税批明细`}
        subtitle={
          execData?.hifo_next_cost
            ? `下一笔卖出优先抵扣成本 ${fmtPrice(execData.hifo_next_cost)}`
            : '按当前税务算法排序的持仓批次'
        }
        action={
          openLots.length > 0 ? (
            <Badge tone="info">
              <ShieldCheck className="h-3 w-3" /> {openLots.length} 个批次
            </Badge>
          ) : undefined
        }
      >
        {openLots.length === 0 ? (
          <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            当前无未平仓税务批次
          </div>
        ) : (
          <div className="space-y-1.5 text-xs">
            {openLots.map((l) => {
              const lotPl = lastPx !== null ? (lastPx - l.unit_cost) * l.quantity : null;
              const lotPlPct = lastPx !== null && l.unit_cost > 0 ? ((lastPx / l.unit_cost) - 1) * 100 : null;
              return (
                <div
                  key={l.lot_id}
                  className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 num"
                  style={{ backgroundColor: 'var(--surface-subtle)' }}
                >
                  <div className="min-w-0">
                    <div className="font-semibold truncate">
                      {l.account_label} · {l.open_date}
                    </div>
                    <div className="text-[10px] flex items-center gap-1.5 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      <span>持有 {l.holding_days} 天</span>
                      <Badge tone={l.term === 'LONG' ? 'success' : 'neutral'}>{l.term}</Badge>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-bold">
                      {l.quantity_text} 股 @ {fmtPrice(l.unit_cost)}
                    </div>
                    <div className="text-[10px] mt-0.5 flex items-center justify-end gap-2">
                      <span style={{ color: 'var(--text-muted)' }}>成本 {fmtMoney(l.total_cost, privacy)}</span>
                      {lotPl !== null && (
                        <span
                          className="font-semibold"
                          style={{ color: lotPl >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                        >
                          {fmtMoney(lotPl, privacy, true)}
                          {lotPlPct !== null ? ` (${fmtPct(lotPlPct)})` : ''}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card
        title={`${symbol} 历史买卖成交记录`}
        subtitle="已自动同步标注至行情 K 线图 B/S 信号点"
      >
        {markers.length === 0 ? (
          <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            暂无该标的的历史买卖成交记录
          </div>
        ) : (
          <div className="space-y-1.5 text-xs">
            {markers.slice(0, 15).map((m) => {
              const isBuy = m.side === 'BUY';
              const notional = m.quantity * m.price;
              return (
                <div
                  key={m.tx_id}
                  className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 num"
                  style={{ backgroundColor: 'var(--surface-subtle)' }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge tone={isBuy ? 'up' : 'down'}>{isBuy ? '买入' : '卖出'}</Badge>
                    <div className="min-w-0">
                      <div className="font-semibold truncate">{m.date}</div>
                      <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                        {m.account_label}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-bold">
                      {fmtQty(m.quantity)} 股 @ {fmtPrice(m.price)}
                    </div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      成交额 {fmtMoney(notional, privacy)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
};
