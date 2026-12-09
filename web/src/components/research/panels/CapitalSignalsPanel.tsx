import React, { useMemo, useState } from 'react';
import { TrendingUp } from 'lucide-react';
import type { ResearchSignalsResponse, ResearchSmartMoneyResponse, SymbolDetailResponse } from '../../../types/api';
import { directionColor, fmtCompactMoney, fmtInt, fmtPct, fmtPrice } from '../../../utils/format';
import { Badge, Card, EmptyState, QueryErrorPanel, SegmentedControl, Skeleton } from '../../ui/Primitives';
import { fmtShareCount } from '../ResearchHeroHeader';

/* -------------------------------------------------------------------------- */
/*  Tab: 资金技术 (Intraday Flow + Technical Signals + 30D Flow + Institutions) */
/* -------------------------------------------------------------------------- */
export const CapitalSignalsPanel: React.FC<{
  isETF: boolean;
  overview?: SymbolDetailResponse;
  smartData?: ResearchSmartMoneyResponse;
  smartLoading: boolean;
  smartError?: boolean;
  smartErrObj?: unknown;
  onRetrySmart?: () => void;
  sigData?: ResearchSignalsResponse;
  sigLoading: boolean;
  sigError?: boolean;
  sigErrObj?: unknown;
  onRetrySig?: () => void;
  privacy: boolean;
}> = ({
  isETF,
  overview,
  smartData,
  smartLoading,
  smartError = false,
  smartErrObj,
  onRetrySmart,
  sigData,
  sigLoading,
  sigError = false,
  sigErrObj,
  onRetrySig,
  privacy: _privacy,
}) => {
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
            <EmptyState compact title="当前暂无当日资金流分布数据" />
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
                          总流入 {fmtCompactMoney(f.in, false)} ({inPct.toFixed(1)}%)
                        </span>
                        <span style={{ color: 'var(--market-down)' }}>
                          总流出 {fmtCompactMoney(f.out, false)} ({(100 - inPct).toFixed(1)}%)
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
                          style={{ color: directionColor(f.net) }}
                        >
                          {f.net > 0 ? '+' : ''}
                          {fmtCompactMoney(f.net, false)}
                        </div>
                      </div>
                      <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                        <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                          主力/超大单净流入
                        </div>
                        <div
                          className="num font-semibold tracking-tight text-[19px] mt-1"
                          style={{ color: directionColor(f.main_net) }}
                        >
                          {f.main_net > 0 ? '+' : ''}
                          {fmtCompactMoney(f.main_net, false)}
                        </div>
                      </div>
                    </div>
                  </>
                );
              })()}
            </div>
          )}
        </Card>

        <Card
          title="K 线形态识别与历史指标回测"
          icon={<TrendingUp className="h-4 w-4" />}
          action={
            sigData?.shape?.direction ? (() => {
              const dir = sigData.shape.direction.toUpperCase();
              const tone = dir === 'BULLISH' ? 'up' : dir === 'BEARISH' ? 'down' : 'neutral';
              const label = dir === 'BULLISH' ? '看涨形态' : dir === 'BEARISH' ? '看跌形态' : '中性震荡';
              return (
                <Badge tone={tone} dot>
                  {label}
                </Badge>
              );
            })() : undefined
          }
        >
          {sigError && !sigData ? (
            <QueryErrorPanel title="形态识别与指标回测加载失败" error={sigErrObj} onRetry={onRetrySig} compact />
          ) : sigLoading ? (
            <Skeleton className="h-36" />
          ) : (
            <div className="space-y-3.5 text-xs">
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
                <div className="space-y-2.5 pt-3 border-t">
                  <div className="num text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    <strong style={{ color: 'var(--text)' }}>{sigData.backtest.indicator || 'MACD 趋势信号'}</strong>
                    ：历史触发 <strong>{sigData.backtest.occurs_total}</strong> 次 · 上涨胜率{' '}
                    <strong style={{ color: 'var(--accent)' }}>
                      {sigData.backtest.probability_up !== undefined
                        ? `${Number(sigData.backtest.probability_up).toFixed(1)}%`
                        : '—'}
                    </strong>{' '}
                    · 平均收益 <strong>{fmtPct(sigData.backtest.avg_change_pct)}</strong>
                  </div>
                  {(sigData.backtest.max_up_pct !== undefined || sigData.backtest.max_down_pct !== undefined) && (
                    <div className="flex flex-wrap items-center gap-2 num text-xs">
                      {sigData.backtest.max_up_pct !== undefined && (
                        <Badge tone="up">
                          历史最大涨幅 {fmtPct(sigData.backtest.max_up_pct)}
                        </Badge>
                      )}
                      {sigData.backtest.max_down_pct !== undefined && (
                        <Badge tone="down">
                          历史最大回撤 {fmtPct(sigData.backtest.max_down_pct)}
                        </Badge>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-xs pt-2 border-t" style={{ color: 'var(--text-muted)' }}>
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
          <SegmentedControl
            size="xs"
            value={flowMode}
            onChange={(v) => setFlowMode(v as 'main_net' | 'net')}
            options={[
              { value: 'main_net', label: '主力净流入' },
              { value: 'net', label: '全市场总净流入' },
            ]}
          />
        }
      >
        {smartError && !smartData ? (
          <QueryErrorPanel title="历史资金流加载失败" error={smartErrObj} onRetry={onRetrySmart} compact />
        ) : smartLoading ? (
          <Skeleton className="h-48" />
        ) : !flowStats ? (
          <EmptyState compact title="暂无历史资金流序列" />
        ) : (
          <div className="space-y-3.5 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  近 5 日累计净流入
                </div>
                <div
                  className="num font-semibold tracking-tight text-[18px] mt-1"
                  style={{ color: directionColor(flowStats.sum5) }}
                >
                  {flowStats.sum5 > 0 ? '+' : ''}
                  {fmtCompactMoney(flowStats.sum5, false)}
                </div>
              </div>
              <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  近 20 日累计净流入
                </div>
                <div
                  className="num font-semibold tracking-tight text-[18px] mt-1"
                  style={{ color: directionColor(flowStats.sum20) }}
                >
                  {flowStats.sum20 > 0 ? '+' : ''}
                  {fmtCompactMoney(flowStats.sum20, false)}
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
                  最新净流：
                  <strong
                    style={{
                      color: directionColor(flowStats.vals[flowStats.vals.length - 1]),
                    }}
                  >
                    {flowStats.vals[flowStats.vals.length - 1] > 0 ? '+' : ''}
                    {fmtCompactMoney(flowStats.vals[flowStats.vals.length - 1], false)}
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
            {smartError && !smartData ? (
              <QueryErrorPanel title="机构持股数据加载失败" error={smartErrObj} onRetry={onRetrySmart} compact />
            ) : smartLoading ? (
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
                          {fmtInt(Number(smartData.overview.institution_count))} 家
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
                            color: directionColor(Number(smartData.changes.net_change_shares)),
                          }}
                        >
                          {Number(smartData.changes.net_change_shares) > 0 ? '+' : ''}
                          {fmtShareCount(Number(smartData.changes.net_change_shares))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}

                {(smartData?.institutions ?? []).length === 0 ? (
                  <EmptyState compact title="暂无机构持仓记录" />
                ) : (
                  <div className="divide-y border-t">
                    {smartData!.institutions.slice(0, 8).map((inst) => (
                      <div
                        key={inst.name}
                        className="flex items-center justify-between gap-3 py-2.5"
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
                              style={{ color: directionColor(inst.change_shares) }}
                            >
                              {inst.change_shares > 0 ? '+' : ''}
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
            {smartError && !smartData ? (
              <QueryErrorPanel title="内幕交易数据加载失败" error={smartErrObj} onRetry={onRetrySmart} compact />
            ) : smartLoading ? (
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
                      净变动 {Number(smartData.ark.net_shares ?? 0) > 0 ? '+' : ''}
                      {fmtInt(Number(smartData.ark.net_shares ?? 0))} 股
                    </span>
                  </div>
                )}
                {(smartData?.insiders ?? []).length === 0 ? (
                  <EmptyState compact title="近期暂无高管内幕交易申报" />
                ) : (
                  <div className="divide-y border-t">
                    {(smartData?.insiders ?? []).slice(0, 6).map((ins, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between gap-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[13px] truncate">{ins.name}</div>
                          <div className="text-xs truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {ins.date} · {ins.note}
                          </div>
                        </div>
                        <Badge tone={ins.action === 'BUY' ? 'up' : 'down'}>
                          {ins.action} {fmtInt(ins.shares)}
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
