import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  Calendar,
  ExternalLink,
  FileText,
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
import { safeExternalUrl } from '../../utils/url';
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
            <div
              className="rounded-2xl py-10 px-4 text-center text-[13px]"
              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
            >
              暂无 ETF 成分股穿透明细
            </div>
          ) : (
            <div className="space-y-2 text-xs">
              {fund!.holdings!.slice(0, 10).map((h, idx) => {
                const cleanCode = h.code.replace(/^US\./i, '');
                const isDirectHeld = heldSymSet.has(cleanCode.toUpperCase());
                return (
                  <button
                    key={h.code}
                    type="button"
                    onClick={() => onSelectSymbol(cleanCode)}
                    className="press row-hover w-full min-h-[44px] flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 cursor-pointer text-left"
                    style={{ backgroundColor: 'var(--surface-subtle)' }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="num inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
                        style={{ backgroundColor: 'var(--surface-hover)', color: 'var(--text-muted)' }}
                      >
                        {idx + 1}
                      </span>
                      <span className="num font-bold text-[13px] shrink-0">{cleanCode}</span>
                      <span className="truncate text-xs" style={{ color: 'var(--text-secondary)' }}>
                        {h.name}
                      </span>
                      {isDirectHeld && <Badge tone="info">已直持</Badge>}
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <div
                        className="hidden sm:block w-20 h-1.5 rounded-full overflow-hidden"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.min(100, h.pct * 10)}%`, backgroundColor: 'var(--accent)' }}
                        />
                      </div>
                      <span className="num font-semibold text-[13px] w-14 text-right">{h.pct.toFixed(2)}%</span>
                      <ArrowUpRight className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        <Card title="晨星风格箱 (Style Box) & GICS 行业分布">
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  投资风格
                </div>
                <div className="text-[15px] font-semibold tracking-tight mt-1">
                  {fund?.style_size && fund?.style_tone
                    ? `${fund.style_size} · ${fund.style_tone}`
                    : fund?.style || '大盘核心'}
                </div>
              </div>
              <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  基金规模 (AUM)
                </div>
                <div className="num text-[15px] font-semibold tracking-tight mt-1">
                  {fund?.aum ? fmtCompactMoney(Number(fund.aum), false) : '—'}
                </div>
              </div>
              <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  折溢价率 / Beta
                </div>
                <div className="num text-[15px] font-semibold tracking-tight mt-1">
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
                <div
                  className="rounded-2xl p-4 space-y-2.5"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <div className="font-semibold text-[13px] flex items-center gap-1.5">
                    <Layers className="h-4 w-4" style={{ color: 'var(--accent)' }} /> 行业配置权重
                  </div>
                  {rows.slice(0, 7).map((sec) => (
                    <div key={sec.name} className="flex items-center gap-3 text-xs">
                      <span className="w-32 sm:w-40 truncate" style={{ color: 'var(--text-secondary)' }}>
                        {sec.name}
                      </span>
                      <div
                        className="flex-1 h-2 rounded-full overflow-hidden"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.min(100, sec.pct * 2.2)}%`, backgroundColor: 'var(--accent)' }}
                        />
                      </div>
                      <span className="num w-12 text-right font-semibold">{sec.pct.toFixed(1)}%</span>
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
            <Skeleton className="h-44" />
          ) : !overview?.analyst ? (
            <div
              className="rounded-2xl py-10 px-4 text-center text-[13px]"
              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
            >
              当前标的暂无一致目标价
            </div>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                    一致目标均价
                  </div>
                  <div className="flex items-center gap-2.5 mt-1 flex-wrap">
                    <span className="num text-[28px] sm:text-[32px] font-bold tracking-tight leading-none">
                      {fmtPrice(overview.analyst.avg)}
                    </span>
                    {analystMetrics?.upsidePct !== null && analystMetrics?.upsidePct !== undefined && (
                      <DeltaPill
                        value={analystMetrics.upsidePct}
                        text={`潜在空间 ${fmtPct(analystMetrics.upsidePct)}`}
                        className="px-2.5 py-1 text-xs"
                      />
                    )}
                  </div>
                </div>
                <div
                  className="rounded-2xl px-3.5 py-2 text-right num"
                  style={{ backgroundColor: 'var(--surface-subtle)' }}
                >
                  <div className="text-xs">
                    综合评分{' '}
                    <strong className="text-[14px]" style={{ color: 'var(--accent)' }}>
                      {overview.analyst.rating ? overview.analyst.rating.toFixed(2) : '—'}
                    </strong>{' '}
                    / 5.0
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    覆盖 {overview.analyst.total} 位分析师 {overview.analyst.date ? `· ${overview.analyst.date}` : ''}
                  </div>
                </div>
              </div>

              <div className="rounded-2xl p-3.5 space-y-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="flex justify-between num text-xs">
                  <span style={{ color: 'var(--text-secondary)' }}>最低 {fmtPrice(overview.analyst.low)}</span>
                  <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                    均价 {fmtPrice(overview.analyst.avg)}
                  </span>
                  <span style={{ color: 'var(--text-secondary)' }}>最高 {fmtPrice(overview.analyst.high)}</span>
                </div>
                <div className="h-2 rounded-full relative" style={{ backgroundColor: 'var(--surface-inset)' }}>
                  {analystMetrics && (
                    <div
                      className="absolute top-0 bottom-0 w-1.5 rounded-full"
                      style={{ left: `${analystMetrics.avgPosPct}%`, backgroundColor: 'var(--accent)' }}
                      title={`目标均价 ${fmtPrice(overview.analyst.avg)}`}
                    />
                  )}
                  {analystMetrics?.curPosPct !== null && analystMetrics?.curPosPct !== undefined && (
                    <div
                      className="absolute top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full shadow-sm"
                      style={{
                        left: `calc(${analystMetrics.curPosPct}% - 7px)`,
                        backgroundColor: 'var(--text)',
                        border: '2px solid var(--surface-raised)',
                      }}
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
                  <div className="space-y-2">
                    {ratingSum > 0 && (
                      <div className="h-2 rounded-full overflow-hidden flex gap-0.5" style={{ backgroundColor: 'var(--surface-inset)' }}>
                        {(a.strong_buy || 0) + (a.buy || 0) > 0 && (
                          <div
                            className="h-full"
                            style={{
                              width: `${(((a.strong_buy || 0) + (a.buy || 0)) / ratingSum) * 100}%`,
                              backgroundColor: 'var(--market-up)',
                            }}
                          />
                        )}
                        {(a.hold || 0) > 0 && (
                          <div
                            className="h-full"
                            style={{
                              width: `${((a.hold || 0) / ratingSum) * 100}%`,
                              backgroundColor: 'var(--text-muted)',
                            }}
                          />
                        )}
                        {(a.sell || 0) > 0 && (
                          <div
                            className="h-full"
                            style={{
                              width: `${((a.sell || 0) / ratingSum) * 100}%`,
                              backgroundColor: 'var(--market-down)',
                            }}
                          />
                        )}
                      </div>
                    )}
                    <div className="grid grid-cols-4 gap-2 text-center num text-xs">
                      <div className="rounded-2xl p-2.5" style={{ backgroundColor: 'var(--market-up-soft)' }}>
                        <div className="font-medium" style={{ color: 'var(--market-up)' }}>
                          强买
                        </div>
                        <div className="text-[16px] font-bold mt-0.5">
                          {a.strong_buy}
                          {suf}
                        </div>
                      </div>
                      <div className="rounded-2xl p-2.5" style={{ backgroundColor: 'var(--market-up-soft)' }}>
                        <div className="font-medium" style={{ color: 'var(--market-up)' }}>
                          买入
                        </div>
                        <div className="text-[16px] font-bold mt-0.5">
                          {a.buy}
                          {suf}
                        </div>
                      </div>
                      <div className="rounded-2xl p-2.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="font-medium" style={{ color: 'var(--text-muted)' }}>
                          持有
                        </div>
                        <div className="text-[16px] font-bold mt-0.5">
                          {a.hold}
                          {suf}
                        </div>
                      </div>
                      <div className="rounded-2xl p-2.5" style={{ backgroundColor: 'var(--market-down-soft)' }}>
                        <div className="font-medium" style={{ color: 'var(--market-down)' }}>
                          卖出
                        </div>
                        <div className="text-[16px] font-bold mt-0.5">
                          {a.sell}
                          {suf}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </Card>

        <Card title="核心基本面、估值板块分位与做空详情">
          {ovLoading ? (
            <Skeleton className="h-44" />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="rounded-2xl p-3.5 space-y-1.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  PE (TTM) / 历史分位
                </div>
                <div className="num text-[17px] font-semibold tracking-tight">
                  {overview?.valuation
                    ? `${overview.valuation.current.toFixed(1)}x (${overview.valuation.percentile.toFixed(0)}%分位)`
                    : fund?.pe
                    ? `${Number(fund.pe).toFixed(1)}x`
                    : '—'}
                </div>
                {overview?.valuation && (
                  <>
                    <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(4, Math.min(100, overview.valuation.percentile))}%`,
                          backgroundColor: 'var(--accent)',
                        }}
                      />
                    </div>
                    <div className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                      均值 {overview.valuation.avg.toFixed(1)} · 中位 {overview.valuation.median.toFixed(1)}
                      {overview.valuation.total > 0 ? ` · 排名 #${overview.valuation.ranking}/${overview.valuation.total}` : ''}
                    </div>
                  </>
                )}
              </div>

              <div className="rounded-2xl p-3.5 space-y-1" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {overview?.valuation?.plate_name ? `${overview.valuation.plate_name}对标` : 'PB / EPS (TTM)'}
                </div>
                <div className="num text-[17px] font-semibold tracking-tight">
                  {overview?.valuation?.plate_avg
                    ? `板块均值 ${overview.valuation.plate_avg.toFixed(1)}x`
                    : `${fund?.pb ? `${Number(fund.pb).toFixed(2)}x` : '—'} / ${fund?.eps ? fmtPrice(Number(fund.eps)) : '—'}`}
                </div>
                {overview?.valuation?.plate_ranking ? (
                  <div className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                    板块内估值排名 #{overview.valuation.plate_ranking}
                  </div>
                ) : null}
              </div>

              <div className="rounded-2xl p-3.5 space-y-1" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  Beta / ROE / 毛利率
                </div>
                <div className="num text-[17px] font-semibold tracking-tight">
                  {fund?.beta ? Number(fund.beta).toFixed(2) : '—'} /{' '}
                  {fund?.roe ? `${Number(fund.roe).toFixed(1)}%` : '—'} /{' '}
                  {fund?.gross_margin ? `${Number(fund.gross_margin).toFixed(1)}%` : '—'}
                </div>
              </div>

              <div className="rounded-2xl p-3.5 space-y-1" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  做空比例 / 股数 / 回补
                </div>
                <div className="num text-[17px] font-semibold tracking-tight">
                  {overview?.short ? `${overview.short.pct.toFixed(2)}% (${overview.short.days}天)` : '—'}
                </div>
                {overview?.short?.shares ? (
                  <div className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                    做空 {fmtShareCount(overview.short.shares)} 股 {overview.short.date ? `· ${overview.short.date}` : ''}
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Row 2: Quarterly Financial Statements */}
      <Card title={`${symbol} 季度核心财务报表趋势 (营收 / 营业利润 / 净利润 / 毛利率)`}>
        {finLoading ? (
          <Skeleton className="h-48" />
        ) : !finData || (finData.statements ?? []).length === 0 ? (
          <div
            className="rounded-2xl py-10 px-4 text-center text-[13px]"
            style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
          >
            暂无季度财务报表数据
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            {(() => {
              const stmts = finData.statements.slice(0, 6);
              const maxRev = Math.max(1, ...stmts.map((s) => Math.abs(s.revenue || 0)));
              return (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {stmts.slice(0, 4).map((st) => {
                    const opVal = st.operating_profit ?? st.fcf ?? 0;
                    const revW = Math.min(100, (Math.abs(st.revenue) / maxRev) * 100);
                    const opW = Math.min(100, (Math.abs(opVal) / maxRev) * 100);
                    const netW = Math.min(100, (Math.abs(st.net_income) / maxRev) * 100);
                    return (
                      <div
                        key={st.period}
                        className="rounded-2xl p-3.5 space-y-2.5"
                        style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-bold">{st.period}</span>
                          <Badge tone="accent">毛利 {st.gross_margin.toFixed(1)}%</Badge>
                        </div>
                        <div className="space-y-2 text-xs num">
                          <div className="space-y-1">
                            <div className="flex justify-between">
                              <span style={{ color: 'var(--text-muted)' }}>营收</span>
                              <span className="font-semibold">{fmtCompactMoney(st.revenue, false)}</span>
                            </div>
                            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
                              <div className="h-full rounded-full" style={{ width: `${revW}%`, backgroundColor: 'var(--accent)' }} />
                            </div>
                          </div>
                          <div className="space-y-1">
                            <div className="flex justify-between">
                              <span style={{ color: 'var(--text-muted)' }}>营业利润</span>
                              <span className="font-semibold">{fmtCompactMoney(opVal, false)}</span>
                            </div>
                            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
                              <div className="h-full rounded-full" style={{ width: `${opW}%`, backgroundColor: 'var(--status-info)' }} />
                            </div>
                          </div>
                          <div className="space-y-1">
                            <div className="flex justify-between">
                              <span style={{ color: 'var(--text-muted)' }}>净利润</span>
                              <span className="font-semibold">{fmtCompactMoney(st.net_income, false)}</span>
                            </div>
                            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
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

            <div
              className="isolate overflow-x-auto rounded-2xl"
              style={{ boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <table className="w-full dense-table text-left">
                <thead>
                  <tr>
                    <th className="sticky left-0 z-[1]" style={{ backgroundColor: 'var(--surface)' }}>
                      报告期
                    </th>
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
                      <tr key={i}>
                        <td className="font-semibold whitespace-nowrap sticky left-0 z-[1]" style={{ backgroundColor: 'var(--surface)' }}>
                          {st.period}
                        </td>
                        <td className="num text-right whitespace-nowrap">{fmtCompactMoney(st.revenue, false)}</td>
                        <td className="num text-right whitespace-nowrap">
                          {st.revenue_yoy ? (
                            <DeltaPill value={st.revenue_yoy} text={fmtPct(st.revenue_yoy)} pill={false} />
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="num text-right whitespace-nowrap">{st.gross_margin.toFixed(1)}%</td>
                        <td className="num text-right whitespace-nowrap">{opVal ? fmtCompactMoney(opVal, false) : '—'}</td>
                        <td className="num text-right font-semibold whitespace-nowrap">{fmtCompactMoney(st.net_income, false)}</td>
                        <td className="num text-right whitespace-nowrap">{netMargin !== null ? `${netMargin.toFixed(1)}%` : '—'}</td>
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
          <Skeleton className="h-48" />
        ) : !finData ? (
          <div
            className="rounded-2xl py-10 px-4 text-center text-[13px]"
            style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
          >
            暂无财报预期数据
          </div>
        ) : (
          <div className="space-y-5 text-xs">
            {(finData.estimates?.future ?? []).length > 0 && (
              <div className="space-y-2.5">
                <div className="font-semibold text-[13px] flex items-center gap-1.5">
                  <Calendar className="h-4 w-4" style={{ color: 'var(--accent)' }} /> 华尔街未来季度一致预期 (Forward Estimates)
                </div>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {finData.estimates.future.slice(0, 4).map((fe, idx) => {
                    const impliedFwdPe = lastPx && fe.eps_est > 0 ? lastPx / (fe.eps_est * 4) : null;
                    return (
                      <div
                        key={idx}
                        className="rounded-2xl p-3.5 space-y-1"
                        style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <div className="flex items-center justify-between gap-1 text-xs">
                          <span className="font-bold">{fe.period}</span>
                          <span className="num" style={{ color: 'var(--text-muted)' }}>
                            {fe.date}
                          </span>
                        </div>
                        <div className="num text-[20px] font-bold tracking-tight" style={{ color: 'var(--accent)' }}>
                          EPS {fmtPrice(fe.eps_est)}
                        </div>
                        {impliedFwdPe && (
                          <div className="num text-xs" style={{ color: 'var(--text-muted)' }}>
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
              <div
                className="rounded-2xl p-4 space-y-2.5"
                style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                <div className="font-semibold text-[13px]">主营业务与地区营收构成</div>
                <div className="space-y-2.5">
                  {finData.revenue_breakdown.map((rb) => (
                    <div key={rb.name} className="space-y-1 sm:space-y-0 sm:flex sm:items-center sm:gap-3">
                      <div className="flex items-center justify-between sm:w-48 shrink-0">
                        <span className="truncate font-medium" style={{ color: 'var(--text-secondary)' }}>
                          {rb.name}
                        </span>
                        <span className="num sm:hidden font-semibold">
                          {rb.amount && rb.amount > 0
                            ? `${fmtCompactMoney(rb.amount, false)} (${rb.value.toFixed(1)}%)`
                            : rb.yoy
                            ? `${rb.value.toFixed(1)}% (${fmtPct(rb.yoy)})`
                            : `${rb.value.toFixed(1)}%`}
                        </span>
                      </div>
                      <div
                        className="flex-1 h-2 rounded-full overflow-hidden"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.min(100, rb.value)}%`, backgroundColor: 'var(--accent)' }}
                        />
                      </div>
                      <span className="hidden sm:inline num w-36 text-right font-medium shrink-0">
                        {rb.amount && rb.amount > 0
                          ? `${fmtCompactMoney(rb.amount, false)} (${rb.value.toFixed(1)}%)`
                          : rb.yoy
                          ? `${rb.value.toFixed(1)}% (${fmtPct(rb.yoy)})`
                          : `${rb.value.toFixed(1)}%`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {finData.estimates.historical.length > 0 && (
              <div
                className="isolate overflow-x-auto rounded-2xl"
                style={{ boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                <table className="w-full dense-table text-left">
                  <thead>
                    <tr>
                      <th className="sticky left-0 z-[1]" style={{ backgroundColor: 'var(--surface)' }}>
                        历史季度
                      </th>
                      <th>覆盖规模 / 日期</th>
                      <th className="text-right">一致预期 EPS</th>
                      <th className="text-right">实际公布 EPS</th>
                      <th className="text-right">超预期幅度 (Surprise)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {finData.estimates.historical.map((e, i) => (
                      <tr key={i}>
                        <td className="font-semibold whitespace-nowrap sticky left-0 z-[1]" style={{ backgroundColor: 'var(--surface)' }}>
                          {e.period}
                        </td>
                        <td className="num whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>
                          {e.date || '—'}
                        </td>
                        <td className="num text-right whitespace-nowrap">{fmtPrice(e.eps_est)}</td>
                        <td className="num text-right font-semibold whitespace-nowrap">{fmtPrice(e.eps_act)}</td>
                        <td className="num text-right whitespace-nowrap">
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
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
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
                <div key={item.label} className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                    {item.label}
                  </div>
                  <div className="num font-semibold tracking-tight text-[18px] mt-1">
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
            <div
              className="rounded-2xl py-10 px-4 text-center text-[13px]"
              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
            >
              当前暂无当日资金流分布数据
            </div>
          ) : (
            <div className="space-y-3.5 text-xs">
              {(() => {
                const f = overview.flow;
                const total = (f.in || 0) + (f.out || 0);
                const inPct = total > 0 ? (f.in / total) * 100 : 50;
                return (
                  <>
                    <div
                      className="rounded-2xl p-3.5 space-y-2"
                      style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                    >
                      <div className="flex justify-between num text-xs font-semibold">
                        <span style={{ color: 'var(--market-up)' }}>
                          总流入 {fmtCompactMoney(f.in, privacy)} ({inPct.toFixed(1)}%)
                        </span>
                        <span style={{ color: 'var(--market-down)' }}>
                          总流出 {fmtCompactMoney(f.out, privacy)} ({(100 - inPct).toFixed(1)}%)
                        </span>
                      </div>
                      <div
                        className="h-3 rounded-full overflow-hidden flex gap-0.5"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <div className="h-full rounded-l-full" style={{ width: `${inPct}%`, backgroundColor: 'var(--market-up)' }} />
                        <div className="h-full flex-1 rounded-r-full" style={{ backgroundColor: 'var(--market-down)' }} />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                          全天总净流入
                        </div>
                        <div
                          className="num font-semibold tracking-tight text-[19px] mt-1"
                          style={{ color: f.net >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                        >
                          {f.net >= 0 ? '+' : ''}
                          {fmtCompactMoney(f.net, privacy)}
                        </div>
                      </div>
                      <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                          主力/超大单净流入
                        </div>
                        <div
                          className="num font-semibold tracking-tight text-[19px] mt-1"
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
            <Skeleton className="h-36" />
          ) : (
            <div
              className="rounded-2xl p-4 space-y-3 text-xs"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold text-[13px] flex items-center gap-1.5">
                  <TrendingUp className="h-4 w-4" style={{ color: 'var(--accent)' }} /> 技术形态与信号回测
                </div>
                {sigData?.shape?.direction && (
                  <Badge tone={sigData.shape.direction === 'BULLISH' ? 'up' : 'down'} dot>
                    {sigData.shape.direction === 'BULLISH' ? '看涨形态' : '看跌形态'}
                  </Badge>
                )}
              </div>
              <div className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                形态识别：
                <strong style={{ color: 'var(--text)' }}>
                  {sigData?.shape?.shape_name || '当前周期均线走平，暂无显著反转形态'}
                </strong>
                {sigData?.shape?.forecast ? (
                  <span>
                    {' '}
                    (目标预估 <strong style={{ color: 'var(--accent)' }}>{sigData.shape.forecast}</strong>)
                  </span>
                ) : null}
              </div>
              {sigData?.backtest ? (
                <div className="space-y-2 pt-2.5" style={{ borderTop: '1px solid var(--border)' }}>
                  <div className="num text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    <strong style={{ color: 'var(--text)' }}>{sigData.backtest.indicator || 'MACD 趋势信号'}</strong>
                    ：历史触发 <strong>{sigData.backtest.occurs_total}</strong> 次 · 上涨胜率{' '}
                    <strong style={{ color: 'var(--market-up)' }}>
                      {sigData.backtest.probability_up !== undefined
                        ? `${Number(sigData.backtest.probability_up).toFixed(1)}%`
                        : '—'}
                    </strong>{' '}
                    · 平均收益 <strong>{fmtPct(sigData.backtest.avg_change_pct)}</strong>
                  </div>
                  {(sigData.backtest.max_up_pct !== undefined || sigData.backtest.max_down_pct !== undefined) && (
                    <div className="flex flex-wrap items-center gap-2 num text-xs">
                      {sigData.backtest.max_up_pct !== undefined && (
                        <span
                          className="rounded-full px-2.5 py-0.5 font-semibold"
                          style={{ backgroundColor: 'var(--market-up-soft)', color: 'var(--market-up)' }}
                        >
                          历史最大涨幅 {fmtPct(sigData.backtest.max_up_pct)}
                        </span>
                      )}
                      {sigData.backtest.max_down_pct !== undefined && (
                        <span
                          className="rounded-full px-2.5 py-0.5 font-semibold"
                          style={{ backgroundColor: 'var(--market-down-soft)', color: 'var(--market-down)' }}
                        >
                          历史最大回撤 {fmtPct(sigData.backtest.max_down_pct)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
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
          <div
            className="inline-flex items-center rounded-full p-[3px] gap-[2px]"
            style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <button
              type="button"
              onClick={() => setFlowMode('main_net')}
              className="press rounded-full px-3 py-1 text-xs font-semibold cursor-pointer transition-colors"
              style={
                flowMode === 'main_net'
                  ? {
                      backgroundColor: 'var(--surface-raised)',
                      color: 'var(--text)',
                      boxShadow: '0 1px 3px rgba(0,0,0,0.18), inset 0 0 0 1px var(--border-strong)',
                    }
                  : { color: 'var(--text-muted)' }
              }
            >
              主力净流入
            </button>
            <button
              type="button"
              onClick={() => setFlowMode('net')}
              className="press rounded-full px-3 py-1 text-xs font-semibold cursor-pointer transition-colors"
              style={
                flowMode === 'net'
                  ? {
                      backgroundColor: 'var(--surface-raised)',
                      color: 'var(--text)',
                      boxShadow: '0 1px 3px rgba(0,0,0,0.18), inset 0 0 0 1px var(--border-strong)',
                    }
                  : { color: 'var(--text-muted)' }
              }
            >
              全市场总净流入
            </button>
          </div>
        }
      >
        {smartLoading ? (
          <Skeleton className="h-48" />
        ) : !flowStats ? (
          <div
            className="rounded-2xl py-10 px-4 text-center text-[13px]"
            style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
          >
            暂无历史资金流序列
          </div>
        ) : (
          <div className="space-y-3.5 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  近 5 日累计净流入
                </div>
                <div
                  className="num font-semibold tracking-tight text-[18px] mt-1"
                  style={{ color: flowStats.sum5 >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                >
                  {flowStats.sum5 >= 0 ? '+' : ''}
                  {fmtCompactMoney(flowStats.sum5, privacy)}
                </div>
              </div>
              <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  近 20 日累计净流入
                </div>
                <div
                  className="num font-semibold tracking-tight text-[18px] mt-1"
                  style={{ color: flowStats.sum20 >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}
                >
                  {flowStats.sum20 >= 0 ? '+' : ''}
                  {fmtCompactMoney(flowStats.sum20, privacy)}
                </div>
              </div>
              <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  近 30 日净流入胜率
                </div>
                <div className="num font-semibold tracking-tight text-[18px] mt-1">
                  {flowStats.posDays} / {flowStats.rows.length} 天 (
                  {((flowStats.posDays / flowStats.rows.length) * 100).toFixed(0)}%)
                </div>
              </div>
            </div>

            <div
              className="rounded-2xl p-4"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="h-36 flex items-center gap-1">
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
              <div
                className="flex flex-wrap items-center justify-between gap-2 num text-xs mt-2.5"
                style={{ color: 'var(--text-muted)' }}
              >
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
              <Skeleton className="h-44" />
            ) : (
              <div className="space-y-3.5 text-xs">
                {(smartData?.overview || smartData?.changes) && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {smartData?.overview?.institution_pct !== undefined && (
                      <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                          机构持股比例
                        </div>
                        <div className="num text-[16px] font-semibold mt-1">
                          {Number(smartData.overview.institution_pct).toFixed(2)}%
                        </div>
                      </div>
                    )}
                    {smartData?.overview?.institution_count !== undefined && (
                      <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                          持仓机构数
                        </div>
                        <div className="num text-[16px] font-semibold mt-1">
                          {Number(smartData.overview.institution_count).toLocaleString()} 家
                        </div>
                      </div>
                    )}
                    {smartData?.overview?.insider_pct !== undefined ? (
                      <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                          内部人/高管持股
                        </div>
                        <div className="num text-[16px] font-semibold mt-1">
                          {Number(smartData.overview.insider_pct).toFixed(2)}%
                        </div>
                      </div>
                    ) : smartData?.changes?.net_change_shares !== undefined ? (
                      <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                          当季机构净变动
                        </div>
                        <div
                          className="num text-[16px] font-semibold mt-1"
                          style={{
                            color:
                              Number(smartData.changes.net_change_shares) >= 0
                                ? 'var(--market-up)'
                                : 'var(--market-down)',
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
                  <div
                    className="rounded-2xl py-8 px-4 text-center text-[13px]"
                    style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                  >
                    暂无机构持仓记录
                  </div>
                ) : (
                  <div className="space-y-2">
                    {smartData!.institutions.slice(0, 8).map((inst) => (
                      <div
                        key={inst.name}
                        className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
                        style={{ backgroundColor: 'var(--surface-subtle)' }}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-[13px]">{inst.name}</div>
                          {inst.shares > 0 && (
                            <div className="num text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              持有 {fmtShareCount(inst.shares)} 股
                            </div>
                          )}
                        </div>
                        <div className="text-right num shrink-0">
                          <div className="font-bold text-[13.5px]">{inst.pct.toFixed(2)}%</div>
                          {inst.change_shares !== 0 && (
                            <div
                              className="text-xs font-semibold mt-0.5"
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
              <Skeleton className="h-44" />
            ) : (
              <div className="space-y-3 text-xs">
                {smartData?.ark && (
                  <div
                    className="rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2"
                    style={{ backgroundColor: 'var(--accent-soft)' }}
                  >
                    <div>
                      <div className="font-semibold text-[13px]">ARK Invest 基金持仓动态</div>
                      <div className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                        最近交易日 {smartData.ark.last_transaction_date}
                        {smartData.ark.transaction_count ? ` · 近周期操作 ${smartData.ark.transaction_count} 次` : ''}
                      </div>
                    </div>
                    <span className="num font-bold text-[13.5px]" style={{ color: 'var(--accent)' }}>
                      净变动 {Number(smartData.ark.net_shares ?? 0) >= 0 ? '+' : ''}
                      {Number(smartData.ark.net_shares ?? 0).toLocaleString()} 股
                    </span>
                  </div>
                )}
                {(smartData?.insiders ?? []).length === 0 ? (
                  <div
                    className="rounded-2xl py-8 px-4 text-center text-[13px]"
                    style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                  >
                    近期暂无高管内幕交易申报
                  </div>
                ) : (
                  <div className="space-y-2">
                    {(smartData?.insiders ?? []).slice(0, 6).map((ins, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
                        style={{ backgroundColor: 'var(--surface-subtle)' }}
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[13px] truncate">{ins.name}</div>
                          <div className="text-xs truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {ins.date} · {ins.note}
                          </div>
                        </div>
                        <Badge tone={ins.action === 'BUY' ? 'up' : 'down'}>
                          {ins.action} {ins.shares.toLocaleString()}
                          {ins.price > 0 ? ` @ ${fmtPrice(ins.price)}` : ' 股'}
                        </Badge>
                      </div>
                    ))}
                  </div>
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
  const filings = newsData?.sec_filings ?? [];

  const hasCatalyst = Boolean(fund?.next_ex || fund?.last_ex || (fund?.splits && fund.splits.length > 0));

  return (
    <div className="space-y-4">
      {hasCatalyst && (
        <div
          className="rounded-2xl px-4 py-3.5 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs"
          style={{
            background: 'linear-gradient(90deg, var(--accent-soft), var(--surface))',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          <span className="font-semibold text-[13px] flex items-center gap-1.5 shrink-0">
            <Calendar className="h-4 w-4" style={{ color: 'var(--accent)' }} /> 近期关键日程
          </span>
          {fund?.next_ex && (
            <span className="num">
              <span style={{ color: 'var(--text-muted)' }}>下次除息：</span>
              <strong className="font-semibold">{fund.next_ex}</strong>
              {fund.next_ps || fund.estimated_next_ps ? (
                <span className="ml-1 font-semibold" style={{ color: 'var(--accent)' }}>
                  (每股 {fmtPrice(fund.next_ps || fund.estimated_next_ps)})
                </span>
              ) : null}
            </span>
          )}
          {!fund?.next_ex && fund?.last_ex && (
            <span className="num">
              <span style={{ color: 'var(--text-muted)' }}>最近除息：</span>
              <strong className="font-semibold">{fund.last_ex}</strong>
            </span>
          )}
          {fund?.splits && fund.splits.length > 0 && (
            <span className="num">
              <span style={{ color: 'var(--text-muted)' }}>最近拆股：</span>
              <strong className="font-semibold">
                {fund.splits[0].ex} ({fund.splits[0].rate})
              </strong>
            </span>
          )}
        </div>
      )}

      {filings.length > 0 && (
        <Card
          title={`${symbol} SEC EDGAR 官方原始公告`}
          subtitle={`直连美国证监会 EDGAR 监管库（10-K / 10-Q / 8-K / Form 4），共 ${filings.length} 份近期文件`}
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
            {filings.slice(0, 8).map((f) => {
              const safeHref = safeExternalUrl(f.url);
              const badgeTone =
                f.form.startsWith('10-K') || f.form === '20-F'
                  ? 'accent'
                  : f.form.startsWith('10-Q')
                    ? 'info'
                    : f.form === '8-K' || f.form === '6-K'
                      ? 'warning'
                      : 'neutral';
              const inner = (
                <div className="flex items-start justify-between gap-2.5 w-full">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge tone={badgeTone}>{f.form_label || f.form}</Badge>
                      <span className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                        披露 {f.filing_date}
                        {f.report_date && f.report_date !== f.filing_date ? ` · 报告期 ${f.report_date}` : ''}
                      </span>
                    </div>
                    <div
                      className="text-[12.5px] font-medium truncate group-hover:text-[var(--accent)] transition-colors"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {f.description || f.form_label}
                    </div>
                  </div>
                  {safeHref ? (
                    <ExternalLink
                      className="h-3.5 w-3.5 shrink-0 mt-1 opacity-55 group-hover:opacity-100 transition-opacity"
                      style={{ color: 'var(--text-muted)' }}
                    />
                  ) : (
                    <FileText className="h-3.5 w-3.5 shrink-0 mt-1" style={{ color: 'var(--text-muted)' }} />
                  )}
                </div>
              );
              return safeHref ? (
                <a
                  key={f.accession_number || `${f.form}-${f.filing_date}`}
                  href={safeHref}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="group press row-hover rounded-2xl px-3.5 py-3 flex items-center"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    boxShadow: 'inset 0 0 0 1px var(--border)',
                  }}
                >
                  {inner}
                </a>
              ) : (
                <div
                  key={f.accession_number || `${f.form}-${f.filing_date}`}
                  className="rounded-2xl px-3.5 py-3 flex items-center"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    boxShadow: 'inset 0 0 0 1px var(--border)',
                  }}
                >
                  {inner}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <Card
        title={`${symbol} 实时舆情与资讯快讯`}
        subtitle={
          items.length > 0
            ? `共 ${items.length} 条相关动态 · 来源 ${newsData?.source || '实时资讯流'}`
            : '聚合个股公告、财经快讯与媒体报道'
        }
      >
        {newsLoading ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Newspaper className="h-6 w-6" />}
            title={`暂无 ${symbol} 最新舆情资讯`}
            description="当前数据源未返回该标的近期快讯，稍后刷新或切换其他标的查看。"
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 text-xs">
            {items.slice(0, 20).map((n, i) => {
              const safeHref = safeExternalUrl(n.url);
              const content = (
                <>
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="font-semibold text-[14px] leading-snug group-hover:text-[var(--accent)] transition-colors">
                        {n.title}
                      </h3>
                      {safeHref && (
                        <ExternalLink
                          className="h-4 w-4 shrink-0 mt-0.5 opacity-50 group-hover:opacity-100 transition-opacity"
                          style={{ color: 'var(--text-muted)' }}
                        />
                      )}
                    </div>
                    {n.summary && (
                      <p
                        className="mt-2 text-[12.5px] leading-relaxed line-clamp-3"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {n.summary}
                      </p>
                    )}
                  </div>
                  <div
                    className="mt-3 pt-2.5 flex items-center justify-between text-xs"
                    style={{ color: 'var(--text-muted)', borderTop: '1px solid var(--border)' }}
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <Newspaper className="h-3.5 w-3.5" /> {n.source || '财经快讯'}
                    </span>
                    <span className="num">{n.time}</span>
                  </div>
                </>
              );
              return safeHref ? (
                <a
                  key={n.id || i}
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="press group flex flex-col justify-between rounded-2xl p-4 transition-colors hover:bg-[var(--surface-hover)]"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  {content}
                </a>
              ) : (
                <div
                  key={n.id || i}
                  className="group flex flex-col justify-between rounded-2xl p-4"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  {content}
                </div>
              );
            })}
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
        <div className="space-y-3.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                TTM 股息 / 股息率
              </div>
              <div className="num text-[16px] font-semibold tracking-tight mt-1">
                {fund?.div_ps_ttm ? fmtPrice(fund.div_ps_ttm) : fund?.div ? fmtPrice(Number(fund.div)) : '—'}
                {fund?.divy ? ` (${Number(fund.divy).toFixed(2)}%)` : ''}
              </div>
            </div>
            <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                下次除息预告
              </div>
              <div className="num text-[16px] font-semibold tracking-tight mt-1">
                {fund?.next_ex ? `${fund.next_ex}` : fund?.last_ex ? `最近 ${fund.last_ex}` : '暂未公告'}
              </div>
              {fund?.next_ps || fund?.estimated_next_ps ? (
                <div className="num text-xs mt-0.5 font-semibold" style={{ color: 'var(--accent)' }}>
                  单次每股 {fmtPrice(fund.next_ps || fund.estimated_next_ps)}
                </div>
              ) : null}
            </div>
            <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                {heldPos ? '持仓成本股息率 / 预计到手' : '历史派息次数'}
              </div>
              <div className="num text-[16px] font-semibold tracking-tight mt-1">
                {heldPos && heldPos.avg_cost > 0 && fund?.div_ps_ttm
                  ? `${((fund.div_ps_ttm / heldPos.avg_cost) * 100).toFixed(2)}%`
                  : fund?.div_count
                  ? `累计 ${fund.div_count} 次`
                  : '—'}
              </div>
              {heldPos && (fund?.next_ps || fund?.estimated_next_ps) ? (
                <div className="num text-xs mt-0.5 font-semibold" style={{ color: 'var(--market-up)' }}>
                  单次预计 +{fmtMoney(heldPos.quantity * Number(fund.next_ps || fund.estimated_next_ps || 0), privacy)}
                </div>
              ) : null}
            </div>
          </div>

          <div className="space-y-2">
            {(fund?.div_history ?? []).slice(0, 5).map((d, i) => (
              <div
                key={`div-${i}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 num text-xs"
                style={{ backgroundColor: 'var(--surface-subtle)' }}
              >
                <span className="flex items-center gap-2">
                  <Badge tone="success">派息</Badge>
                  <span style={{ color: 'var(--text-secondary)' }}>
                    除息 {d.ex} · 派息 {d.pay}
                  </span>
                </span>
                <span className="font-semibold text-[13px]">每股 {fmtPrice(d.ps)}</span>
              </div>
            ))}
            {(fund?.splits ?? []).slice(0, 3).map((sp, i) => (
              <div
                key={`sp-${i}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 num text-xs"
                style={{ backgroundColor: 'var(--surface-subtle)' }}
              >
                <span className="flex items-center gap-2">
                  <Badge tone="info">拆股</Badge>
                  <span style={{ color: 'var(--text-secondary)' }}>生效日 {sp.ex}</span>
                </span>
                <span className="font-semibold text-[13px]">比例 {sp.rate}</span>
              </div>
            ))}
            {(fund?.buybacks ?? []).slice(0, 2).map((bb, i) => (
              <div
                key={`bb-${i}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 num text-xs"
                style={{ backgroundColor: 'var(--surface-subtle)' }}
              >
                <span className="flex items-center gap-2">
                  <Badge tone="neutral">回购</Badge>
                  <span style={{ color: 'var(--text-secondary)' }}>{bb.date}</span>
                </span>
                <span className="font-semibold text-[13px]">
                  {bb.amount ? fmtCompactMoney(bb.amount, false) : `${fmtShareCount(bb.shares)} 股`}
                </span>
              </div>
            ))}
            {(fund?.div_history ?? []).length === 0 &&
              (fund?.splits ?? []).length === 0 &&
              (fund?.buybacks ?? []).length === 0 && (
                <div
                  className="rounded-2xl py-8 px-4 text-center text-[13px]"
                  style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                >
                  暂无近期派息、拆股或回购记录
                </div>
              )}
          </div>
        </div>
      </Card>

      <Card title="所属概念板块与关联美股产业链">
        {sigLoading && plates.length === 0 ? (
          <Skeleton className="h-40" />
        ) : (
          <div className="space-y-4 text-xs">
            {plates.length > 0 && (
              <div className="space-y-2">
                <div className="eyebrow">概念与行业标签</div>
                <div className="flex flex-wrap gap-2">
                  {plates.map((pl) => (
                    <span
                      key={pl}
                      className="rounded-full px-3 py-1 text-xs font-semibold"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        color: 'var(--text-secondary)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      {pl}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="font-semibold text-[13px] flex items-center gap-1.5">
                <BarChart3 className="h-4 w-4" style={{ color: 'var(--accent)' }} /> 关联美股主题产业链
              </div>
              {sigLoading ? (
                <Skeleton className="h-28" />
              ) : chains.length === 0 ? (
                <div
                  className="rounded-2xl py-8 px-4 text-center text-[13px]"
                  style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                >
                  暂无关联产业链数据
                </div>
              ) : (
                <div className="space-y-2">
                  {chains.slice(0, 6).map((ch, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
                      style={{ backgroundColor: 'var(--surface-subtle)' }}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[13px] truncate">{ch.name}</div>
                        {ch.role && (
                          <div className="text-xs line-clamp-1 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {ch.role}
                          </div>
                        )}
                      </div>
                      {ch.change_pct !== undefined ? (
                        <DeltaPill value={ch.change_pct} text={fmtPct(ch.change_pct)} />
                      ) : ch.market_cap ? (
                        <span className="num text-xs font-medium shrink-0" style={{ color: 'var(--text-secondary)' }}>
                          规模 {fmtCompactMoney(ch.market_cap, false)}
                        </span>
                      ) : null}
                    </div>
                  ))}
                </div>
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
          <div
            className="rounded-2xl py-10 px-4 text-center text-[13px]"
            style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
          >
            当前无未平仓税务批次
          </div>
        ) : (
          <div className="space-y-2 text-xs">
            {openLots.map((l) => {
              const lotPl = lastPx !== null ? (lastPx - l.unit_cost) * l.quantity : null;
              const lotPlPct = lastPx !== null && l.unit_cost > 0 ? ((lastPx / l.unit_cost) - 1) * 100 : null;
              return (
                <div
                  key={l.lot_id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 num"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-[13px] truncate">
                      {l.account_label} · {l.open_date}
                    </div>
                    <div className="text-xs flex items-center gap-2 mt-1" style={{ color: 'var(--text-muted)' }}>
                      <span>持有 {l.holding_days} 天</span>
                      <Badge tone={l.term === 'LONG' ? 'success' : 'neutral'}>{l.term}</Badge>
                    </div>
                  </div>
                  <div className="text-right shrink-0 ml-auto">
                    <div className="font-bold text-[13.5px]">
                      {l.quantity_text} 股 @ {fmtPrice(l.unit_cost)}
                    </div>
                    <div className="text-xs mt-1 flex items-center justify-end gap-2">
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
          <div
            className="rounded-2xl py-10 px-4 text-center text-[13px]"
            style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
          >
            暂无该标的的历史买卖成交记录
          </div>
        ) : (
          <div className="space-y-2 text-xs">
            {markers.slice(0, 15).map((m) => {
              const isBuy = m.side === 'BUY';
              const notional = m.quantity * m.price;
              return (
                <div
                  key={m.tx_id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 num"
                  style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Badge tone={isBuy ? 'up' : 'down'}>{isBuy ? '买入' : '卖出'}</Badge>
                    <div className="min-w-0">
                      <div className="font-semibold text-[13px] truncate">{m.date}</div>
                      <div className="text-xs truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {m.account_label}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0 ml-auto">
                    <div className="font-bold text-[13.5px]">
                      {fmtQty(m.quantity)} 股 @ {fmtPrice(m.price)}
                    </div>
                    <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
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
