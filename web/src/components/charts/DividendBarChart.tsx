import React, { useMemo } from 'react';
import type { AggregatedPosition } from '../../types/api';
import { fmtMoney } from '../../utils/format';

export const DividendBarChart: React.FC<{ positions: AggregatedPosition[]; privacy: boolean; height?: number }> = ({
  positions,
  privacy,
  height,
}) => {
  const { months, maxVal, avgVal } = useMemo(() => {
    const now = new Date();
    const list: Array<{ key: string; label: string; total: number }> = [];
    const map = new Map<string, number>();

    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      list.push({ key, label: `${d.getMonth() + 1}月`, total: 0 });
      map.set(key, 0);
    }

    for (const p of positions) {
      const hist = p.fund?.div_history ?? [];
      for (const h of hist) {
        const m = (h.pay || h.ex || '').slice(0, 7);
        if (map.has(m)) {
          map.set(m, (map.get(m) ?? 0) + h.ps * p.quantity);
        }
      }
    }

    for (const item of list) {
      item.total = Number((map.get(item.key) ?? 0).toFixed(2));
    }
    const mx = Math.max(...list.map((m) => m.total), 1);
    const sum = list.reduce((a, b) => a + b.total, 0);
    return { months: list, maxVal: mx, avgVal: sum / 12 };
  }, [positions]);

  const avgPct = Math.min(100, (avgVal / maxVal) * 100);

  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-xs" style={{ color: 'var(--text-muted)' }}>
        <span>过去 12 个月派息现金流回溯（按当前股数估算）</span>
        <span className="num">月均：{fmtMoney(avgVal, privacy)}</span>
      </div>
      <div
        className="relative pt-6 pb-2 flex items-end gap-1.5 sm:gap-2.5"
        style={{ height: `${height ? Math.max(140, Math.min(440, height)) : 176}px` }}
      >
        {avgVal > 0 && (
          <div
            className="pointer-events-none absolute left-0 right-0 border-t border-dashed"
            style={{ bottom: `calc(${avgPct * 0.72}% + 24px)`, borderColor: 'var(--accent)' }}
          />
        )}
        {months.map((m) => {
          const pct = m.total > 0 ? Math.max(6, (m.total / maxVal) * 100) : 2;
          return (
            <div key={m.key} className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end">
              <span className="hidden sm:block num text-[10px] truncate max-w-full" style={{ color: 'var(--text-muted)' }}>
                {m.total > 0 ? (privacy ? '••' : `$${Math.round(m.total)}`) : ''}
              </span>
              <div className="w-full flex-1 flex items-end">
                <div
                  title={`${m.key}: ${fmtMoney(m.total, privacy)}`}
                  style={{
                    height: `${pct}%`,
                    backgroundColor: m.total > 0 ? 'var(--accent)' : 'var(--surface-subtle)',
                  }}
                  className="w-full rounded-t-md transition-all hover:opacity-85"
                />
              </div>
              <span className="num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {m.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
