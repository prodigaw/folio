import React from 'react';
import { ProgressBar } from '../ui/Primitives';
import type { DataTableColumnOption } from '../ui/DataTable';

export type PortfolioTab = 'holdings' | 'xray' | 'dividends' | 'orders';
export const PORTFOLIO_TABS: PortfolioTab[] = ['holdings', 'xray', 'dividends', 'orders'];
export type MatrixView = 'overview' | 'momentum' | 'valuation';
export type DesktopColId = 'brokers' | 'quantity' | 'avg_cost' | 'sparkline' | 'pnl_bar' | 'w52' | 'weight';
export const DESKTOP_COL_STORAGE_KEY = 'folio.desktop.portfolioCols.v1';
export const DESKTOP_COL_OPTIONS: Array<DataTableColumnOption<DesktopColId>> = [
  { key: 'brokers', label: '券商账户' },
  { key: 'quantity', label: '持仓数量' },
  { key: 'avg_cost', label: '成本价 / HIFO' },
  { key: 'sparkline', label: '20D 走势' },
  { key: 'pnl_bar', label: '浮盈贡献条' },
  { key: 'w52', label: '52W 区间' },
  { key: 'weight', label: '仓位权重' },
];
export const DESKTOP_COL_ALL: DesktopColId[] = ['brokers', 'quantity', 'avg_cost', 'sparkline', 'pnl_bar', 'w52', 'weight'];
export const DESKTOP_COL_DEFAULT: DesktopColId[] = ['brokers', 'quantity', 'avg_cost', 'sparkline', 'pnl_bar', 'w52', 'weight'];
export type QuickFilterKey = 'ALL' | 'UP' | 'DOWN' | 'GAIN' | 'LOSS' | 'DIV' | 'ETF';
export type MobileColGroup = 'pl' | 'hifo' | 'momentum' | 'valuation';
export type PositionSortKey =
  | 'symbol'
  | 'quantity'
  | 'avg_cost'
  | 'hifo_next_cost'
  | 'last_price'
  | 'market_value'
  | 'day_change_pct'
  | 'unrealized_pl'
  | 'w52'
  | 'weight'
  | 'mom_5d'
  | 'mom_20d'
  | 'mom_ytd'
  | 'pe'
  | 'dividend_yield'
  | 'annual_dividend';
export type SortDir = 'asc' | 'desc';

export type MobileColId =
  | 'last_price'
  | 'day_change_pct'
  | 'unrealized_pl'
  | 'market_value'
  | 'avg_cost'
  | 'hifo_next_cost'
  | 'mom_5d'
  | 'mom_20d'
  | 'pe'
  | 'dividend_yield';

export const MOBILE_COL_STORAGE_KEY = 'folio.mobile.portfolioCols.v1';

export const DEFAULT_MOBILE_COLS: Record<MobileColGroup, MobileColId[]> = {
  pl: ['last_price', 'day_change_pct', 'unrealized_pl', 'market_value', 'avg_cost'],
  hifo: ['last_price', 'avg_cost', 'hifo_next_cost', 'market_value'],
  momentum: ['day_change_pct', 'mom_5d', 'mom_20d', 'market_value'],
  valuation: ['last_price', 'pe', 'dividend_yield', 'market_value'],
};

export const MOBILE_COL_META: Record<MobileColId, { label: string; sortKey: PositionSortKey }> = {
  last_price: { label: '现价', sortKey: 'last_price' },
  day_change_pct: { label: '今日', sortKey: 'day_change_pct' },
  unrealized_pl: { label: '浮盈', sortKey: 'unrealized_pl' },
  market_value: { label: '市值', sortKey: 'market_value' },
  avg_cost: { label: '成本价', sortKey: 'avg_cost' },
  hifo_next_cost: { label: 'HIFO批', sortKey: 'hifo_next_cost' },
  mom_5d: { label: '5日', sortKey: 'mom_5d' },
  mom_20d: { label: '20日', sortKey: 'mom_20d' },
  pe: { label: 'PE', sortKey: 'pe' },
  dividend_yield: { label: '股息率', sortKey: 'dividend_yield' },
};

export function loadMobileColOrder(): Record<MobileColGroup, MobileColId[]> {
  try {
    if (typeof window === 'undefined') return { ...DEFAULT_MOBILE_COLS };
    const raw = window.localStorage.getItem(MOBILE_COL_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MOBILE_COLS };
    const parsed = JSON.parse(raw) as Partial<Record<MobileColGroup, unknown>>;
    const result: Record<MobileColGroup, MobileColId[]> = { ...DEFAULT_MOBILE_COLS };
    (['pl', 'hifo', 'momentum', 'valuation'] as MobileColGroup[]).forEach((group) => {
      const def = DEFAULT_MOBILE_COLS[group];
      const saved = parsed[group];
      if (
        Array.isArray(saved) &&
        saved.length === def.length &&
        def.every((id) => saved.includes(id))
      ) {
        result[group] = saved as MobileColId[];
      } else if (
        group === 'pl' &&
        Array.isArray(saved) &&
        saved.length === 4 &&
        (['last_price', 'day_change_pct', 'unrealized_pl', 'market_value'] as MobileColId[]).every((id) =>
          saved.includes(id)
        )
      ) {
        result[group] = [...(saved as MobileColId[]), 'avg_cost'];
      }
    });
    return result;
  } catch {
    return { ...DEFAULT_MOBILE_COLS };
  }
}

export const WeightBar: React.FC<{ pct: number | null | undefined; className?: string }> = ({ pct, className = 'w-14' }) => {
  const clamped = pct !== null && pct !== undefined && Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  return <ProgressBar value={clamped} height="xs" className={className} />;
};
