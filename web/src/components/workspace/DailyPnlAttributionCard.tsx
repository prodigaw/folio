import React, { useMemo, useState } from 'react';
import { BarChart2 } from 'lucide-react';
import type { AggregatedPosition } from '../../types/api';
import { directionColor, fmtCompactMoney, fmtMoney, fmtPct } from '../../utils/format';
import { Card, EmptyState, SegmentedControl } from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';

type AttributionMode = 'day' | 'total';

interface DriverRow {
  symbol: string;
  name: string;
  isEtf: boolean;
  amount: number;
  pct: number | null;
  weight: number | null;
}

/**
 * Meridian Signature Card: Portfolio P&L Attribution Breakdown.
 * Visualizes the top dollar contributors & detractors driving today's (or cumulative) P&L
 * with a clean Swiss-editorial horizontal bar layout.
 */
export const DailyPnlAttributionCard: React.FC<{
  title?: string;
  subtitle?: string;
  positions: AggregatedPosition[];
  totalDayChange: number;
  totalUnrealizedPl?: number | null;
  privacy: boolean;
  limit?: number;
  onQuickPeek: (symbol: string) => void;
  getPrefetchHandlers?: (symbol: string) => {
    onMouseEnter?: () => void;
    onMouseLeave?: () => void;
    onFocus?: () => void;
  };
}> = React.memo(
  ({
    title,
    subtitle,
    positions,
    totalDayChange,
    totalUnrealizedPl,
    privacy,
    limit = 4,
    onQuickPeek,
    getPrefetchHandlers,
  }) => {
    const hasDayActivity = useMemo(
      () => positions.some((p) => p.day_change != null && Math.abs(p.day_change) >= 0.01),
      [positions]
    );
    const [mode, setMode] = useState<AttributionMode>('day');
    const activeMode: AttributionMode = mode === 'day' && !hasDayActivity && positions.length > 0 ? 'total' : mode;

    const { contributors, detractors, maxAbs, upCount, downCount, netAmount } = useMemo(() => {
      const rows: DriverRow[] = [];
      let up = 0;
      let down = 0;
      for (const p of positions) {
        const amt = activeMode === 'day' ? p.day_change : p.unrealized_pl;
        const pct = activeMode === 'day' ? p.day_change_pct : p.unrealized_pct;
        if (amt == null || !Number.isFinite(amt) || Math.abs(amt) < 0.01) continue;
        if (amt > 0) up += 1;
        else if (amt < 0) down += 1;
        rows.push({
          symbol: p.symbol,
          name: p.cn_name || p.description || '',
          isEtf: p.asset_type === 'ETF',
          amount: amt,
          pct: pct ?? null,
          weight: p.weight ?? null,
        });
      }
      const pos = rows
        .filter((r) => r.amount > 0)
        .sort((a, b) => b.amount - a.amount)
        .slice(0, limit);
      const neg = rows
        .filter((r) => r.amount < 0)
        .sort((a, b) => a.amount - b.amount)
        .slice(0, limit);
      const peak = Math.max(
        1,
        ...pos.map((r) => Math.abs(r.amount)),
        ...neg.map((r) => Math.abs(r.amount))
      );
      const net =
        activeMode === 'day'
          ? totalDayChange
          : totalUnrealizedPl ?? rows.reduce((s, r) => s + r.amount, 0);
      return {
        contributors: pos,
        detractors: neg,
        maxAbs: peak,
        upCount: up,
        downCount: down,
        netAmount: net,
      };
    }, [positions, activeMode, limit, totalDayChange, totalUnrealizedPl]);

    const renderBarRow = (row: DriverRow, tone: 'up' | 'down') => {
      const widthPct = Math.max(6, Math.min(100, (Math.abs(row.amount) / maxAbs) * 100));
      const barColor = tone === 'up' ? 'var(--market-up)' : 'var(--market-down)';
      const barSoft = tone === 'up' ? 'var(--market-up-soft)' : 'var(--market-down-soft)';
      return (
        <button
          key={row.symbol}
          type="button"
          {...(getPrefetchHandlers ? getPrefetchHandlers(row.symbol) : undefined)}
          onClick={() => onQuickPeek(row.symbol)}
          className="press row-hover group w-full text-left py-2 px-1.5 rounded-[8px] space-y-1.5 cursor-pointer"
        >
          <div className="flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <TickerBadge symbol={row.symbol} isEtf={row.isEtf} size="xs" />
              <span className="num text-[13px] font-bold tracking-tight shrink-0">{row.symbol}</span>
              {row.name && (
                <span className="text-[11px] truncate hidden @[480px]:inline" style={{ color: 'var(--text-muted)' }}>
                  {row.name}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0 num">
              {row.pct !== null && (
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {fmtPct(row.pct)}
                </span>
              )}
              <span className="text-[12.5px] font-semibold" style={{ color: barColor }}>
                {fmtCompactMoney(row.amount, privacy, true)}
              </span>
            </div>
          </div>
          <div className="h-[5px] w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-inset)' }}>
            <div
              className="h-full rounded-full transition-[width] duration-300"
              style={{
                width: `${widthPct}%`,
                backgroundColor: barColor,
                boxShadow: `0 0 0 1px ${barSoft}`,
              }}
            />
          </div>
        </button>
      );
    };

    return (
      <Card
        title={title || '组合盈亏归因拆解'}
        subtitle={
          subtitle ||
          (activeMode === 'day'
            ? '按美元金额影响排序今日核心贡献与拖累标的'
            : '按美元金额排序持仓累计浮盈主要来源与回撤标的')
        }
        icon={<BarChart2 className="h-4 w-4" />}
        headerDivider
        action={
          <SegmentedControl<AttributionMode>
            size="xs"
            ariaLabel="盈亏归因口径"
            value={activeMode}
            onChange={setMode}
            options={[
              {
                value: 'day',
                label: '今日归因',
                disabled: !hasDayActivity && positions.length > 0,
                title: !hasDayActivity && positions.length > 0 ? '当前暂无今日涨跌变动，已自动展示累计浮盈' : undefined,
              },
              { value: 'total', label: '累计浮盈' },
            ]}
          />
        }
      >
        {contributors.length === 0 && detractors.length === 0 ? (
          <EmptyState compact title="暂无可归因的持仓盈亏变动" description="行情更新后自动按美元影响拆解核心贡献与拖累" />
        ) : (
          <div className="space-y-3" data-testid="pnl-attribution-card">
            {/* Editorial Summary Hairline Band */}
            <div
              className="flex flex-wrap items-baseline justify-between gap-2 pb-2.5"
              style={{ borderBottom: '1px solid var(--border)' }}
            >
              <div className="flex items-baseline gap-2.5 num">
                <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                  {activeMode === 'day' ? '今日持仓净变动' : '持仓累计净浮盈'}
                </span>
                <span
                  className="text-[19px] font-semibold tracking-tight leading-none"
                  style={{ color: directionColor(netAmount) }}
                >
                  {fmtMoney(netAmount, privacy, true)}
                </span>
              </div>
              <div className="flex items-center gap-3 text-[11.5px] num" style={{ color: 'var(--text-muted)' }}>
                <span>
                  <strong style={{ color: 'var(--market-up)' }}>{upCount}</strong> 正贡献
                </span>
                <span>
                  <strong style={{ color: 'var(--market-down)' }}>{downCount}</strong> 负拖累
                </span>
              </div>
            </div>

            {/* Bidirectional Drivers Grid */}
            <div className="grid grid-cols-1 @[460px]:grid-cols-2 gap-4">
              <div className="space-y-1">
                <div className="flex items-center justify-between px-1.5 pb-1">
                  <span className="eyebrow" style={{ color: 'var(--market-up)' }}>
                    主要贡献
                  </span>
                  <span className="num text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    美元影响
                  </span>
                </div>
                {contributors.length === 0 ? (
                  <div className="py-4 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                    暂无正贡献标的
                  </div>
                ) : (
                  <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                    {contributors.map((row) => (
                      <div key={row.symbol} style={{ borderColor: 'var(--border)' }}>
                        {renderBarRow(row, 'up')}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between px-1.5 pb-1">
                  <span className="eyebrow" style={{ color: 'var(--market-down)' }}>
                    主要拖累
                  </span>
                  <span className="num text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    美元影响
                  </span>
                </div>
                {detractors.length === 0 ? (
                  <div className="py-4 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                    暂无负拖累标的
                  </div>
                ) : (
                  <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                    {detractors.map((row) => (
                      <div key={row.symbol} style={{ borderColor: 'var(--border)' }}>
                        {renderBarRow(row, 'down')}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </Card>
    );
  }
);
