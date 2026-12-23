import React, { useMemo, useRef, useState } from 'react';
import { Banknote } from 'lucide-react';
import type { AggregatedPosition } from '../../types/api';
import { fmtCompactMoney, fmtMoney } from '../../utils/format';
import { EmptyState, Skeleton } from '../ui/Primitives';

export const DividendBarChart: React.FC<{
  positions: AggregatedPosition[];
  privacy: boolean;
  height?: number;
  loading?: boolean;
}> = React.memo(({ positions, privacy, height, loading = false }) => {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const positionsRef = useRef(positions);
  positionsRef.current = positions;

  // Key aggregation on dividend-relevant fields only so live SSE price ticks never recompute 12-month cashflow.
  const dividendSignature = positions
    .map((p) => {
      const hist = p.fund?.div_history;
      if (!hist || hist.length === 0) return '';
      const last = hist[hist.length - 1];
      return `${p.symbol}:${p.quantity}:${hist.length}:${last?.pay || last?.ex || ''}:${last?.ps ?? 0}`;
    })
    .filter(Boolean)
    .join('|');

  const { months, maxVal, avgVal, sumVal, peakMonth } = useMemo(() => {
    const now = new Date();
    const list: Array<{ key: string; label: string; shortLabel: string; total: number }> = [];
    const map = new Map<string, number>();

    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const mNum = d.getMonth() + 1;
      const key = `${d.getFullYear()}-${String(mNum).padStart(2, '0')}`;
      list.push({ key, label: `${mNum}月`, shortLabel: `${mNum}`, total: 0 });
      map.set(key, 0);
    }

    for (const p of positionsRef.current) {
      const hist = p.fund?.div_history ?? [];
      for (const h of hist) {
        const m = (h.pay || h.ex || '').slice(0, 7);
        if (map.has(m)) {
          map.set(m, (map.get(m) ?? 0) + h.ps * p.quantity);
        }
      }
    }

    let peak: { key: string; label: string; total: number } | null = null;
    for (const item of list) {
      item.total = Number((map.get(item.key) ?? 0).toFixed(2));
      if (!peak || item.total > peak.total) {
        peak = item;
      }
    }
    const peakVal = Math.max(...list.map((m) => m.total), 0);
    const mx = peakVal > 0 ? peakVal : 1;
    const sum = list.reduce((a, b) => a + b.total, 0);
    return { months: list, maxVal: mx, avgVal: sum / 12, sumVal: sum, peakMonth: peak };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dividendSignature]);

  const avgPct = sumVal > 0 ? Math.min(100, (avgVal / maxVal) * 100) : 0;
  const inspected = months.find((m) => m.key === activeKey) ?? null;
  const barAreaH = height ? Math.max(148, Math.min(440, height)) : 192;

  const fmtBarTop = (val: number): string => {
    if (val >= 100) return `$${Math.round(val)}`;
    if (val >= 10) return `$${val.toFixed(1)}`;
    return `$${val.toFixed(2)}`;
  };

  if (loading && sumVal <= 0) {
    return <Skeleton className="h-[220px] w-full rounded-2xl" />;
  }

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            过去 12 个月派息现金流回溯（按当前股数估算）
          </div>
          <div className="flex flex-wrap items-baseline gap-2.5">
            <span className="num text-[22px] font-semibold tracking-tight leading-none">
              {fmtMoney(inspected ? inspected.total : sumVal, privacy)}
            </span>
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {inspected ? `${inspected.key} 单月派息` : '近 12 月累计派息'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs num">
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-semibold"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
            月均：{fmtMoney(avgVal, privacy)}
          </span>
          {peakMonth && peakMonth.total > 0 && (
            <span
              className="subtle-surface rounded-full px-3 py-1 font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              峰值 {peakMonth.label} {fmtCompactMoney(peakMonth.total, privacy)}
            </span>
          )}
        </div>
      </div>

      {sumVal <= 0 ? (
        <div className="subtle-surface rounded-2xl">
          <EmptyState
            compact
            icon={<Banknote className="h-4 w-4" />}
            title="近 12 个月暂无股息派发记录"
            description="当前持仓标的近一年未匹配到现金派息流水"
          />
        </div>
      ) : (
        <div className="pt-3 pb-1" style={{ borderTop: '1px solid var(--border)' }}>
          <div className="relative flex items-end gap-1.5 sm:gap-3" style={{ height: `${barAreaH}px` }}>
            {avgVal > 0 && (
              <div className="pointer-events-none absolute left-0 right-0 top-0 sm:top-[22px] bottom-[22px] z-10">
                <div
                  className="absolute left-0 right-0 border-t border-dashed"
                  style={{
                    bottom: `${avgPct}%`,
                    borderColor: 'color-mix(in srgb, var(--accent) 68%, transparent)',
                  }}
                >
                  <span
                    className="hidden sm:inline-block absolute right-0 -top-4 rounded px-1 py-0.5 text-[9.5px] font-semibold num leading-none"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--accent)',
                      boxShadow: 'inset 0 0 0 1px var(--accent-border)',
                    }}
                  >
                    均线
                  </span>
                </div>
              </div>
            )}

            {months.map((m) => {
              const pct = m.total > 0 ? Math.max(8, (m.total / maxVal) * 100) : 0;
              const isSelected = activeKey === m.key;
              const isDimmed = activeKey !== null && !isSelected;
              return (
                <button
                  key={m.key}
                  type="button"
                  onMouseEnter={() => setActiveKey(m.key)}
                  onMouseLeave={() => setActiveKey(null)}
                  onClick={() => setActiveKey((prev) => (prev === m.key ? null : m.key))}
                  title={`${m.key}: ${fmtMoney(m.total, privacy)}`}
                  className="group flex-1 flex flex-col items-center gap-1.5 h-full justify-end cursor-pointer rounded-md min-w-0"
                  style={{ opacity: isDimmed ? 0.42 : 1, transition: 'opacity 140ms ease' }}
                >
                  <span
                    className="hidden sm:block h-[16px] leading-[16px] num text-[11px] font-medium truncate max-w-full"
                    style={{ color: isSelected ? 'var(--accent)' : 'var(--text-muted)' }}
                  >
                    {m.total > 0 ? (privacy ? '••••' : fmtBarTop(m.total)) : ''}
                  </span>
                  <div
                    className="w-full flex-1 flex items-end pb-[1px]"
                    style={{ borderBottom: '1px solid var(--border)' }}
                  >
                    {pct > 0 && (
                      <div
                        style={{
                          height: `${pct}%`,
                          background: isSelected
                            ? 'var(--accent)'
                            : 'linear-gradient(180deg, var(--accent) 0%, color-mix(in srgb, var(--accent) 55%, transparent) 100%)',
                        }}
                        className="w-full rounded-t-[6px] transition-all duration-150 group-hover:brightness-110"
                      />
                    )}
                  </div>
                  <span
                    className="h-[14px] leading-[14px] num text-[11px] font-medium"
                    style={{ color: isSelected ? 'var(--text)' : 'var(--text-muted)' }}
                  >
                    <span className="hidden sm:inline">{m.label}</span>
                    <span className="sm:hidden">{m.shortLabel}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});
