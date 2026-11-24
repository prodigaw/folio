import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { PortfolioSummary } from '../../types/api';
import { fmtMoney } from '../../utils/format';

const PALETTE = ['#2563eb', '#0ea5e9', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#64748b'];

type DonutMode = 'symbol' | 'type' | 'account';

export const AllocationDonut: React.FC<{ portfolio: PortfolioSummary; privacy: boolean }> = ({
  portfolio,
  privacy,
}) => {
  const navigate = useNavigate();
  const [mode, setMode] = useState<DonutMode>('symbol');
  const [hovered, setHovered] = useState<string | null>(null);

  const slices = useMemo(() => {
    const raw: Array<{ key: string; label: string; value: number; link?: string }> = [];
    if (mode === 'symbol') {
      const sorted = [...portfolio.positions]
        .filter((p) => (p.market_value ?? 0) > 0)
        .sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0));
      for (const p of sorted.slice(0, 6)) {
        raw.push({ key: p.symbol, label: p.symbol, value: p.market_value ?? 0, link: `/research/${encodeURIComponent(p.symbol)}` });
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
    if (total <= 0) return [];
    let cum = 0;
    return raw.map((it, idx) => {
      const pct = (it.value / total) * 100;
      const start = cum;
      cum += pct;
      return { ...it, pct, start, color: PALETTE[idx % PALETTE.length] };
    });
  }, [portfolio, mode]);

  const radius = 56;
  const circ = 2 * Math.PI * radius;
  const activeSlice = slices.find((s) => s.key === hovered);

  return (
    <div>
      <div className="mb-3 flex items-center gap-1 rounded-xl p-0.5 w-fit" style={{ backgroundColor: 'var(--surface-subtle)' }}>
        {(
          [
            ['symbol', '标的'],
            ['type', '类型'],
            ['account', '账户'],
          ] as Array<[DonutMode, string]>
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            onClick={() => setMode(k)}
            style={
              mode === k
                ? { backgroundColor: 'var(--surface)', color: 'var(--text)' }
                : { color: 'var(--text-muted)' }
            }
            className="rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer"
          >
            {lbl}
          </button>
        ))}
      </div>

      <div className="flex flex-col @[430px]:flex-row items-center gap-4">
        <div className="relative h-[136px] w-[136px] shrink-0">
          <svg viewBox="0 0 148 148" className="h-full w-full -rotate-90">
            <circle cx="74" cy="74" r={radius} fill="none" stroke="var(--surface-subtle)" strokeWidth="18" />
            {slices.map((s) => {
              const dash = (s.pct / 100) * circ;
              const offset = -((s.start / 100) * circ);
              return (
                <circle
                  key={s.key}
                  cx="74"
                  cy="74"
                  r={radius}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={hovered === s.key ? '21' : '18'}
                  strokeDasharray={`${Math.max(0, dash - 1.5)} ${circ}`}
                  strokeDashoffset={offset}
                  className="transition-all cursor-pointer"
                  onMouseEnter={() => setHovered(s.key)}
                  onMouseLeave={() => setHovered(null)}
                  onClick={() => s.link && navigate(s.link)}
                />
              );
            })}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-2">
            <span className="text-[10.5px] truncate max-w-[88px]" style={{ color: 'var(--text-muted)' }}>
              {activeSlice ? activeSlice.label : mode === 'symbol' ? '持仓分布' : mode === 'type' ? '资产大类' : '分账户'}
            </span>
            <span className="num text-sm font-bold">
              {activeSlice ? `${activeSlice.pct.toFixed(1)}%` : `${portfolio.count} 只`}
            </span>
          </div>
        </div>

        <ul className="w-full min-w-0 space-y-1 text-xs">
          {slices.map((s) => (
            <li key={s.key}>
              <button
                type="button"
                onMouseEnter={() => setHovered(s.key)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => s.link && navigate(s.link)}
                style={hovered === s.key ? { backgroundColor: 'var(--surface-hover)' } : undefined}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 transition-colors hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: s.color }} />
                  <span className="font-medium truncate">{s.label}</span>
                </span>
                <span className="num shrink-0 flex items-center gap-2">
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{fmtMoney(s.value, privacy)}</span>
                  <span className="font-semibold w-10 text-right">{s.pct.toFixed(1)}%</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
