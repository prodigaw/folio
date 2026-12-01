import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import type { PortfolioSummary } from '../../types/api';
import { fmtCompactMoney, fmtMoney } from '../../utils/format';

const SLICE_COLORS = [
  'var(--accent)',
  'var(--status-info)',
  'var(--status-success)',
  'var(--status-warning)',
  'color-mix(in srgb, var(--accent) 55%, var(--status-danger))',
  'color-mix(in srgb, var(--status-info) 52%, var(--status-success))',
  'var(--text-muted)',
];

type DonutMode = 'symbol' | 'type' | 'account';

const MODE_OPTIONS: Array<{ value: DonutMode; label: string }> = [
  { value: 'symbol', label: '标的' },
  { value: 'type', label: '类型' },
  { value: 'account', label: '账户' },
];

export const AllocationDonut: React.FC<{ portfolio: PortfolioSummary; privacy: boolean }> = React.memo(({
  portfolio,
  privacy,
}) => {
  const navigate = useNavigate();
  const [mode, setMode] = useState<DonutMode>('symbol');
  const [hovered, setHovered] = useState<string | null>(null);

  const { slices, totalValue } = useMemo(() => {
    const raw: Array<{ key: string; label: string; value: number; link?: string }> = [];
    if (mode === 'symbol') {
      const sorted = [...portfolio.positions]
        .filter((p) => (p.market_value ?? 0) > 0)
        .sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0));
      for (const p of sorted.slice(0, 6)) {
        raw.push({
          key: p.symbol,
          label: p.symbol,
          value: p.market_value ?? 0,
          link: `/research/${encodeURIComponent(p.symbol)}`,
        });
      }
      const rest = sorted.slice(6).reduce((s, p) => s + (p.market_value ?? 0), 0);
      if (rest > 0) raw.push({ key: 'other', label: '其他标的', value: rest });
    } else if (mode === 'type') {
      const byType: Record<string, number> = {};
      for (const p of portfolio.positions) {
        if (!p.market_value || p.market_value <= 0) continue;
        const k = p.asset_type === 'ETF' ? 'ETF' : p.asset_type === 'EQUITY' ? '个股' : '基金/固收';
        byType[k] = (byType[k] ?? 0) + p.market_value;
      }
      if (portfolio.cash > 0) byType['现金'] = portfolio.cash;
      for (const [k, v] of Object.entries(byType).sort((a, b) => b[1] - a[1])) {
        raw.push({ key: k, label: k, value: v });
      }
    } else {
      const byAcct: Record<string, number> = {};
      for (const p of portfolio.positions) {
        if (!p.market_value || p.market_value <= 0) continue;
        for (const lot of p.lots) {
          const mv = lot.market_value ?? (p.quantity > 0 ? p.market_value * (lot.quantity / p.quantity) : 0);
          byAcct[lot.account] = (byAcct[lot.account] ?? 0) + mv;
        }
      }
      for (const [acct, cashAmt] of Object.entries(portfolio.cash_detail?.by_account ?? {})) {
        if (cashAmt > 0) byAcct[acct] = (byAcct[acct] ?? 0) + cashAmt;
      }
      for (const [k, v] of Object.entries(byAcct).sort((a, b) => b[1] - a[1])) {
        raw.push({ key: k, label: k, value: v, link: `/portfolio?acct=${encodeURIComponent(k)}` });
      }
    }

    const total = raw.reduce((s, x) => s + x.value, 0);
    if (total <= 0) return { slices: [], totalValue: 0 };
    let cum = 0;
    return {
      totalValue: total,
      slices: raw.map((it, idx) => {
        const pct = (it.value / total) * 100;
        const start = cum;
        cum += pct;
        return { ...it, pct, start, color: SLICE_COLORS[idx % SLICE_COLORS.length] };
      }),
    };
  }, [portfolio, mode]);

  const radius = 58;
  const circ = 2 * Math.PI * radius;
  const activeSlice = slices.find((s) => s.key === hovered);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div
          className="inline-flex items-center rounded-full p-[3px] gap-[2px]"
          style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
        >
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  setMode(opt.value);
                  setHovered(null);
                }}
                style={
                  active
                    ? {
                        backgroundColor: 'var(--surface-raised)',
                        color: 'var(--text)',
                        boxShadow: '0 1px 3px rgba(0,0,0,0.18), inset 0 0 0 1px var(--border-strong)',
                      }
                    : { color: 'var(--text-muted)' }
                }
                className="press rounded-full px-3.5 py-1.5 text-xs font-semibold transition-all cursor-pointer hover:text-[var(--text)]"
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <span className="num text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
          口径总额 {fmtCompactMoney(totalValue, privacy)}
        </span>
      </div>

      <div className="flex flex-col @[460px]:flex-row items-center gap-5">
        <div className="relative h-[160px] w-[160px] shrink-0">
          <svg viewBox="0 0 160 160" className="h-full w-full -rotate-90">
            <circle cx="80" cy="80" r={radius} fill="none" stroke="var(--surface-subtle)" strokeWidth="18" />
            {slices.map((s) => {
              const dash = (s.pct / 100) * circ;
              const offset = -((s.start / 100) * circ);
              const isHovered = hovered === s.key;
              const isDimmed = hovered !== null && !isHovered;
              return (
                <circle
                  key={s.key}
                  cx="80"
                  cy="80"
                  r={radius}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={isHovered ? '22' : '18'}
                  strokeDasharray={`${Math.max(0, dash - (slices.length > 1 ? 2 : 0))} ${circ}`}
                  strokeDashoffset={offset}
                  style={{ opacity: isDimmed ? 0.42 : 1 }}
                  className="transition-all duration-150 cursor-pointer"
                  onMouseEnter={() => setHovered(s.key)}
                  onMouseLeave={() => setHovered(null)}
                  onClick={() => s.link && navigate(s.link)}
                />
              );
            })}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-3">
            <span className="text-[11px] font-medium truncate max-w-[96px]" style={{ color: 'var(--text-muted)' }}>
              {activeSlice ? activeSlice.label : mode === 'symbol' ? '持仓分布' : mode === 'type' ? '资产大类' : '分账户'}
            </span>
            <span className="num text-[20px] font-bold tracking-tight leading-tight mt-0.5">
              {activeSlice ? `${activeSlice.pct.toFixed(1)}%` : `${portfolio.count} 只`}
            </span>
            <span className="num text-[11px] truncate max-w-[100px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              {activeSlice ? fmtCompactMoney(activeSlice.value, privacy) : fmtCompactMoney(totalValue, privacy)}
            </span>
          </div>
        </div>

        <ul className="w-full min-w-0 space-y-1.5 text-xs">
          {slices.map((s) => {
            const isHovered = hovered === s.key;
            return (
              <li key={s.key}>
                <button
                  type="button"
                  onMouseEnter={() => setHovered(s.key)}
                  onMouseLeave={() => setHovered(null)}
                  onClick={() => s.link && navigate(s.link)}
                  style={{
                    backgroundColor: isHovered ? 'var(--surface-hover)' : 'var(--surface-subtle)',
                    boxShadow: isHovered ? 'inset 0 0 0 1px var(--border-strong)' : 'inset 0 0 0 1px var(--border)',
                  }}
                  className={`press flex w-full items-center justify-between gap-3 rounded-xl px-3 min-h-[40px] py-2 transition-all ${
                    s.link ? 'cursor-pointer' : 'cursor-default'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: s.color }} />
                    <span className="text-[13px] font-semibold truncate">{s.label}</span>
                  </span>
                  <span className="num shrink-0 flex items-center gap-2.5">
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {fmtMoney(s.value, privacy)}
                    </span>
                    <span
                      className="rounded-full px-2 py-0.5 text-xs font-semibold min-w-[50px] text-right"
                      style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}
                    >
                      {s.pct.toFixed(1)}%
                    </span>
                    {s.link && <ChevronRight className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
});
