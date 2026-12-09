import React from 'react';
import { BarChart3 } from 'lucide-react';
import type { AggregatedPosition, ResearchSignalsResponse, SymbolDetailResponse } from '../../../types/api';
import { fmtCompactMoney, fmtMoney, fmtPct, fmtPrice } from '../../../utils/format';
import { Badge, Card, DeltaPill, EmptyState, QueryErrorPanel, Skeleton } from '../../ui/Primitives';
import { fmtShareCount } from '../ResearchHeroHeader';

/* -------------------------------------------------------------------------- */
/*  Tab: 公司 — Corporate Actions (Dividends / Splits / Buybacks) & Chains     */
/* -------------------------------------------------------------------------- */
export const CompanyExtrasPanel: React.FC<{
  overview?: SymbolDetailResponse;
  heldPos?: AggregatedPosition;
  sigData?: ResearchSignalsResponse;
  sigLoading: boolean;
  sigError?: boolean;
  sigErrObj?: unknown;
  onRetrySig?: () => void;
  privacy: boolean;
}> = ({ overview, heldPos, sigData, sigLoading, sigError = false, sigErrObj, onRetrySig, privacy }) => {
  const fund = overview?.fund;
  const plates = fund?.plates ?? [];
  const chains = sigData?.chains ?? [];

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <Card title="分红派息与拆股记录 (公司行动)">
        <div className="space-y-3.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x border-b pb-3.5">
            <div className="py-2 sm:py-0 sm:pr-3">
              <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                TTM 股息 / 股息率
              </div>
              <div className="num text-[16px] font-semibold tracking-tight mt-1">
                {fund?.div_ps_ttm ? fmtPrice(fund.div_ps_ttm) : fund?.div ? fmtPrice(Number(fund.div)) : '—'}
                {fund?.divy ? ` (${Number(fund.divy).toFixed(2)}%)` : ''}
              </div>
            </div>
            <div className="py-2 sm:py-0 sm:px-3" style={{ borderColor: 'var(--border)' }}>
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
            <div className="py-2 sm:py-0 sm:pl-3" style={{ borderColor: 'var(--border)' }}>
              <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                {heldPos ? '持仓成本股息率 / 税前预计' : '历史派息次数'}
              </div>
              <div className="num text-[16px] font-semibold tracking-tight mt-1">
                {heldPos && heldPos.avg_cost > 0 && fund?.div_ps_ttm
                  ? `${((fund.div_ps_ttm / heldPos.avg_cost) * 100).toFixed(2)}%`
                  : fund?.div_count
                  ? `累计 ${fund.div_count} 次`
                  : '—'}
              </div>
              {heldPos && (fund?.next_ps || fund?.estimated_next_ps) ? (() => {
                const grossDiv = heldPos.quantity * Number(fund.next_ps || fund.estimated_next_ps || 0);
                return (
                  <div className="num mt-0.5 space-y-0.5">
                    <div className="text-xs font-semibold" style={{ color: 'var(--accent)' }}>
                      税前预计 {privacy ? '••••' : `+${fmtMoney(grossDiv, false)}`}
                    </div>
                    <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                      券商实收 ≈ {privacy ? '••••' : fmtMoney(grossDiv * 0.9, false)} · 税后净 ≈{' '}
                      {privacy ? '••••' : fmtMoney(grossDiv * 0.8, false)}
                    </div>
                  </div>
                );
              })() : null}
            </div>
          </div>

          <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
            {(fund?.div_history ?? []).slice(0, 5).map((d, i) => (
              <div
                key={`div-${i}`}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-1 num text-xs"
                style={{ borderColor: 'var(--border)' }}
              >
                <span className="flex items-center gap-2">
                  <Badge tone="accent">派息</Badge>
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
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 num text-xs"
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
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 num text-xs"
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
                <EmptyState compact title="暂无近期派息、拆股或回购记录" />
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
              {sigError && !sigData ? (
                <QueryErrorPanel title="关联产业链加载失败" error={sigErrObj} onRetry={onRetrySig} compact />
              ) : sigLoading ? (
                <Skeleton className="h-28" />
              ) : chains.length === 0 ? (
                <EmptyState compact title="暂无关联产业链数据" />
              ) : (
                <div className="divide-y border-t">
                  {chains.slice(0, 6).map((ch, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between gap-3 py-2.5"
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
