import React from 'react';
import { GitCompareArrows, X } from 'lucide-react';
import type { AggregatedPosition, USWatchlistResponse } from '../../types/api';
import { Button } from '../ui/Primitives';

export const COMPARE_COLORS = ['var(--pk-line-1)', 'var(--pk-line-2)', 'var(--pk-line-3)', 'var(--pk-line-4)'];
export const MAX_COMPARE_SYMBOLS = 4;

export interface CompareSymbolSnapshot {
  symbol: string;
  name?: string;
  isEtf?: boolean;
  lastPrice?: number | null;
  dayPct?: number | null;
  chg5d?: number | null;
  chg20d?: number | null;
  chgYtd?: number | null;
  pe?: number | null;
  marketCap?: number | null;
  beta?: number | null;
  divYield?: number | null;
  w52l?: number | null;
  w52h?: number | null;
  quantity?: number | null;
  weight?: number | null;
  unrealizedPl?: number | null;
  unrealizedPct?: number | null;
  accountHash?: string;
}

export function snapshotFromPosition(p: AggregatedPosition): CompareSymbolSnapshot {
  return {
    symbol: p.symbol,
    name: p.cn_name || p.description,
    isEtf: p.asset_type === 'ETF',
    lastPrice: p.last_price,
    dayPct: p.day_change_pct,
    chg5d: p.momentum?.['5d'] ?? null,
    chg20d: p.momentum?.['20d'] ?? null,
    chgYtd: p.momentum?.['ytd'] ?? null,
    pe: p.fund?.pe !== undefined && p.fund?.pe !== null ? Number(p.fund.pe) : null,
    marketCap: p.fund?.mcap !== undefined && p.fund?.mcap !== null ? Number(p.fund.mcap) : null,
    beta: p.fund?.beta !== undefined && p.fund?.beta !== null ? Number(p.fund.beta) : null,
    divYield: p.dividend_yield,
    w52l: p.fund?.w52l ?? null,
    w52h: p.fund?.w52h ?? null,
    quantity: p.quantity,
    weight: p.weight,
    unrealizedPl: p.unrealized_pl,
    unrealizedPct: p.unrealized_pct,
    accountHash: p.lots[0]?.account_id,
  };
}

export function snapshotFromWatchItem(
  it: USWatchlistResponse['items'][number],
  pos?: AggregatedPosition
): CompareSymbolSnapshot {
  if (pos) return snapshotFromPosition(pos);
  return {
    symbol: it.symbol,
    name: it.name,
    isEtf: false,
    lastPrice: it.last_price,
    dayPct: it.day_chg_pct,
    chg5d: it.chg_5d,
    chg20d: it.chg_20d,
    chgYtd: it.chg_ytd,
    pe: it.pe ?? null,
    marketCap: it.mv ?? null,
    beta: null,
    divYield: null,
    w52l: null,
    w52h: null,
  };
}

/**
 * Floating Meridian glass compare dock shown when user selects 1-4 symbols to PK compare.
 */
export const CompareTrayBar: React.FC<{
  symbols: string[];
  onRemove: (symbol: string) => void;
  onClear: () => void;
  onOpenDrawer: () => void;
}> = ({ symbols, onRemove, onClear, onOpenDrawer }) => {
  if (symbols.length === 0) return null;
  const ready = symbols.length >= 2;

  return (
    <div
      data-testid="compare-tray-bar"
      className="anim-pop fixed bottom-[calc(var(--dock-h)+env(safe-area-inset-bottom)+14px+var(--update-banner-offset))] md:bottom-6 left-1/2 -translate-x-1/2 z-40 glass-dock rounded-full pl-3 pr-2 py-1.5 flex items-center gap-2 max-w-[calc(100vw-1.25rem)]"
    >
      <span
        className="hidden sm:inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
      >
        <GitCompareArrows className="h-3.5 w-3.5" />
      </span>

      <div className="flex items-center gap-1 overflow-x-auto no-scrollbar max-w-[46vw] sm:max-w-[340px]">
        {symbols.map((sym, idx) => (
          <span
            key={sym}
            className="num inline-flex items-center gap-1 rounded-full pl-2 pr-1 py-0.5 text-[11.5px] font-bold shrink-0"
            style={{
              backgroundColor: 'var(--surface)',
              boxShadow: 'inset 0 0 0 1px var(--border)',
              color: 'var(--text)',
            }}
          >
            <span
              className="h-2 w-2 rounded-full shrink-0"
              style={{ backgroundColor: COMPARE_COLORS[idx % COMPARE_COLORS.length] }}
            />
            <span>{sym}</span>
            <button
              type="button"
              aria-label={`移除对比标的 ${sym}`}
              onClick={() => onRemove(sym)}
              className="inline-flex h-4 w-4 items-center justify-center rounded-full cursor-pointer hover:bg-[var(--surface-hover)]"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="h-2.5 w-2.5" />
            </button>
          </span>
        ))}
      </div>

      <Button
        variant="primary"
        size="xs"
        disabled={!ready}
        onClick={onOpenDrawer}
        className="rounded-full px-3 shrink-0"
        data-testid="compare-tray-open-btn"
      >
        <GitCompareArrows className="h-3.5 w-3.5" />
        <span>{ready ? `横向 PK (${symbols.length})` : `再选 1 只 PK`}</span>
      </Button>

      <button
        type="button"
        onClick={onClear}
        aria-label="清空对比标的"
        className="press h-7 px-2 rounded-full text-[11.5px] font-medium cursor-pointer hover:bg-[var(--surface-hover)] shrink-0"
        style={{ color: 'var(--text-muted)' }}
      >
        清空
      </button>
    </div>
  );
};
