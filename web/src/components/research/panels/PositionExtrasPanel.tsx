import React, { useMemo } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { SymbolExecutionsResponse } from '../../../types/api';
import { directionColor, fmtMoney, fmtPct, fmtPrice, fmtQty } from '../../../utils/format';
import { Badge, Card, EmptyState, QueryErrorPanel, Skeleton } from '../../ui/Primitives';

/* -------------------------------------------------------------------------- */
/*  Tab: 持仓 — Open HIFO Tax Lots & Historical Executions                     */
/* -------------------------------------------------------------------------- */
export const PositionExtrasPanel: React.FC<{
  symbol: string;
  execData?: SymbolExecutionsResponse;
  execLoading?: boolean;
  execError?: boolean;
  execErrObj?: unknown;
  onRetryExec?: () => void;
  lastPx: number | null;
  privacy: boolean;
}> = ({ symbol, execData, execLoading = false, execError = false, execErrObj, onRetryExec, lastPx, privacy }) => {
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
            ? `下一笔卖出优先抵扣成本 ${fmtPrice(execData.hifo_next_cost, privacy)}`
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
        {execError && !execData ? (
          <QueryErrorPanel title="税批明细加载失败" error={execErrObj} onRetry={onRetryExec} compact />
        ) : execLoading ? (
          <Skeleton className="h-36" />
        ) : openLots.length === 0 ? (
          <EmptyState compact title="当前无未平仓税务批次" />
        ) : (
          <div className="divide-y border-t text-xs">
            {openLots.map((l) => {
              const lotPl = lastPx !== null ? (lastPx - l.unit_cost) * l.quantity : null;
              const lotPlPct = lastPx !== null && l.unit_cost > 0 ? ((lastPx / l.unit_cost) - 1) * 100 : null;
              return (
                <div
                  key={l.lot_id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 num"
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
                      {privacy ? '••••' : l.quantity_text} 股 @ {fmtPrice(l.unit_cost, privacy)}
                    </div>
                    <div className="text-xs mt-1 flex items-center justify-end gap-2">
                      <span style={{ color: 'var(--text-muted)' }}>成本 {fmtMoney(l.total_cost, privacy)}</span>
                      {lotPl !== null && (
                        <span
                          className="font-semibold"
                          style={{ color: directionColor(lotPl) }}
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
        {execError && !execData ? (
          <QueryErrorPanel title="成交记录加载失败" error={execErrObj} onRetry={onRetryExec} compact />
        ) : execLoading ? (
          <Skeleton className="h-36" />
        ) : markers.length === 0 ? (
          <EmptyState compact title="暂无该标的的历史买卖成交记录" />
        ) : (
          <div className="divide-y border-t text-xs">
            {markers.slice(0, 15).map((m) => {
              const isBuy = m.side === 'BUY';
              const notional = m.quantity * m.price;
              return (
                <div
                  key={m.tx_id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 num"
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
                      {fmtQty(m.quantity, privacy)} 股 @ {fmtPrice(m.price, privacy)}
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
