import React from 'react';
import {
  Activity,
  BarChart3,
  Briefcase,
  Building2,
  CandlestickChart,
  Newspaper,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import type { AggregatedPosition, SymbolDetailResponse } from '../../types/api';
import { directionColor, fmtCompactMoney, fmtMoney, fmtPct, fmtPrice, fmtQty } from '../../utils/format';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import { Badge, Button, DeltaPill } from '../ui/Primitives';
import { SymbolSearchInput } from '../ui/SymbolSearchInput';

export type ResearchSection = 'market' | 'fundamentals' | 'capital' | 'news' | 'company' | 'position';

export const RESEARCH_SECTIONS: ResearchSection[] = [
  'market',
  'fundamentals',
  'capital',
  'news',
  'company',
  'position',
];

export function fmtShareCount(val?: number | null): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${Math.round(abs).toLocaleString('en-US')}`;
}

interface TabDef {
  value: ResearchSection;
  label: string;
  icon: LucideIcon;
  badge?: string | number;
  badgeTone?: 'accent' | 'neutral';
}

export const ResearchHeroHeader: React.FC<{
  symbol: string;
  isETF: boolean;
  positions: AggregatedPosition[];
  heldPos?: AggregatedPosition;
  overview?: SymbolDetailResponse;
  lastPx: number | null;
  dayPct: number | null;
  w52L: number;
  w52H: number;
  w52Pct: number | null;
  privacy: boolean;
  canTrade: boolean;
  section: ResearchSection;
  onChangeSection: (next: ResearchSection) => void;
  jumpInput: string;
  onJumpInputChange: (val: string) => void;
  onSelectSymbol: (sym: string) => void;
  onOpenTrade: (draft?: TradeDraft) => void;
  newsCount?: number;
  openLotCount?: number;
}> = ({
  symbol,
  isETF,
  positions,
  heldPos,
  overview,
  lastPx,
  dayPct,
  w52L,
  w52H,
  w52Pct,
  privacy,
  canTrade,
  section,
  onChangeSection,
  jumpInput,
  onJumpInputChange,
  onSelectSymbol,
  onOpenTrade,
  newsCount,
  openLotCount,
}) => {
  const q = overview?.quote;
  const fund = overview?.fund;
  const quickSymbols =
    positions.length > 0 ? positions.slice(0, 8).map((p) => p.symbol) : ['NVDA', 'AAPL', 'MSFT', 'VOO', 'SCHD'];

  const tabs: TabDef[] = [
    { value: 'market', label: '行情', icon: CandlestickChart },
    { value: 'fundamentals', label: isETF ? 'ETF穿透' : '财报估值', icon: BarChart3 },
    { value: 'capital', label: '资金技术', icon: Activity },
    {
      value: 'news',
      label: '资讯',
      icon: Newspaper,
      badge: newsCount && newsCount > 0 ? newsCount : undefined,
      badgeTone: 'neutral',
    },
    { value: 'company', label: isETF ? '基金档案' : '公司', icon: Building2 },
    {
      value: 'position',
      label: '持仓',
      icon: Briefcase,
      badge: heldPos ? (openLotCount && openLotCount > 0 ? `${openLotCount}批` : '持有') : undefined,
      badgeTone: heldPos ? 'accent' : 'neutral',
    },
  ];

  const mcapVal = isETF ? fund?.aum : fund?.mv || fund?.mcap;
  const peVal = overview?.valuation?.current ?? (fund?.pe ? Number(fund.pe) : null);
  const divyVal = fund?.divy ? Number(fund.divy) : heldPos?.dividend_yield ?? null;
  const hasExtendedQuotes = Boolean(q?.pre || q?.post || q?.night);

  return (
    <div className="space-y-2">
      {/* Row 1: Quick Symbol Switcher & Full-Width Mobile Search */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {quickSymbols.map((sym) => {
            const active = sym === symbol;
            return (
              <button
                key={sym}
                type="button"
                onClick={() => onSelectSymbol(sym)}
                style={
                  active
                    ? { backgroundColor: 'var(--accent)', color: '#fff', border: '1px solid transparent' }
                    : { backgroundColor: 'var(--surface)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }
                }
                className="num rounded-lg px-2.5 py-1 text-xs font-semibold shrink-0 cursor-pointer transition-colors hover:opacity-90"
              >
                {sym}
              </button>
            );
          })}
        </div>

        <SymbolSearchInput
          value={jumpInput}
          onChange={onJumpInputChange}
          onSelect={onSelectSymbol}
          positions={positions}
          alignRight
          className="w-full sm:w-64 shrink-0"
          placeholder="搜索代码 / 中文名 / 拼音（如 爱奇艺）…"
        />
      </div>

      {/* Row 2: Compact, Non-Crushed Stock Hero Card + Primary Section Tabs */}
      <section className="card-surface overflow-hidden">
        <div className="px-3.5 py-3 sm:px-4 sm:py-3.5 space-y-2">
          {/* Sub-row A: Symbol Identity (full breathing room) + Compact Trade Buttons */}
          <div className="flex items-start justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h1 className="num text-xl sm:text-2xl font-bold tracking-tight leading-none">{symbol}</h1>
                <Badge tone={isETF ? 'info' : 'neutral'}>{isETF ? 'US ETF' : 'US EQUITY'}</Badge>
                {fund?.is_htb ? (
                  <Badge tone="warning">HTB {fund.htb_rate || 0}%</Badge>
                ) : fund?.is_shortable !== undefined ? (
                  <Badge tone={fund.is_shortable ? 'success' : 'neutral'} className="hidden sm:inline-flex">
                    {fund.is_shortable ? '可融券' : '不可融券'}
                  </Badge>
                ) : null}
                {heldPos && (
                  <button
                    type="button"
                    onClick={() => onChangeSection('position')}
                    title="查看我的持仓与 HIFO 税批明细"
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-opacity hover:opacity-85"
                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    <ShieldCheck className="h-3 w-3 shrink-0" />
                    <span className="num">
                      持仓 {fmtQty(heldPos.quantity)} 股
                      {heldPos.unrealized_pct !== null && heldPos.unrealized_pct !== undefined
                        ? ` · ${fmtPct(heldPos.unrealized_pct)}`
                        : ''}
                    </span>
                  </button>
                )}
              </div>
              {(overview?.profile?.name || heldPos?.cn_name || heldPos?.description) && (
                <p className="text-xs truncate mt-1" style={{ color: 'var(--text-muted)' }}>
                  {overview?.profile?.name || heldPos?.cn_name || heldPos?.description}
                </p>
              )}
            </div>

            {canTrade && (
              <div className="flex items-center gap-1.5 shrink-0">
                <Button
                  variant="market-buy"
                  size="xs"
                  className="sm:h-8 sm:px-3"
                  onClick={() => onOpenTrade({ symbol, side: 'BUY', price: lastPx ?? undefined })}
                >
                  买入
                </Button>
                <Button
                  variant="market-sell"
                  size="xs"
                  className="sm:h-8 sm:px-3"
                  onClick={() => onOpenTrade({ symbol, side: 'SELL', price: lastPx ?? undefined })}
                >
                  卖出
                </Button>
              </div>
            )}
          </div>

          {/* Sub-row B: Full-Width Live Price + Delta + Desktop 52W Range */}
          <div className="flex items-end justify-between gap-3">
            <div className="flex items-baseline gap-2.5 flex-wrap">
              <span className="num text-2xl sm:text-[28px] font-bold tracking-tight leading-none">
                {fmtPrice(lastPx)}
              </span>
              <DeltaPill value={dayPct} text={fmtPct(dayPct)} />
            </div>

            {w52Pct !== null && (
              <div className="hidden sm:block w-48 shrink-0 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                <div className="flex justify-between num mb-1">
                  <span>52W 低 {fmtPrice(w52L)}</span>
                  <span>高 {fmtPrice(w52H)}</span>
                </div>
                <div className="h-1.5 rounded-full relative" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${w52Pct}%`, backgroundColor: 'var(--accent)' }}
                  />
                  <span
                    className="absolute top-1/2 -translate-y-1/2 h-2.5 w-2.5 rounded-full border-2 border-white shadow-xs"
                    style={{ left: `calc(${w52Pct}% - 5px)`, backgroundColor: 'var(--accent)' }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Sub-row C: Single Horizontal Extended Hours Strip (never wraps into 6 vertical lines) */}
          {hasExtendedQuotes && (
            <div
              className="flex items-center gap-3 overflow-x-auto no-scrollbar text-[11px] num whitespace-nowrap pt-0.5"
              style={{ color: 'var(--text-muted)' }}
            >
              {q?.pre && (
                <span className="inline-flex items-center gap-1 shrink-0">
                  <span>盘前</span>
                  <strong style={{ color: 'var(--text-secondary)' }}>{fmtPrice(q.pre)}</strong>
                  {fund?.pre_chg !== undefined && (
                    <span style={{ color: directionColor(Number(fund.pre_chg)) }}>
                      {fmtPct(Number(fund.pre_chg))}
                    </span>
                  )}
                </span>
              )}
              {q?.post && (
                <span className="inline-flex items-center gap-1 shrink-0">
                  <span>盘后</span>
                  <strong style={{ color: 'var(--text-secondary)' }}>{fmtPrice(q.post)}</strong>
                  {fund?.post_chg !== undefined && (
                    <span style={{ color: directionColor(Number(fund.post_chg)) }}>
                      {fmtPct(Number(fund.post_chg))}
                    </span>
                  )}
                </span>
              )}
              {q?.night && (
                <span className="inline-flex items-center gap-1 shrink-0">
                  <span>夜盘</span>
                  <strong style={{ color: 'var(--text-secondary)' }}>{fmtPrice(q.night)}</strong>
                  {fund?.night_chg !== undefined && (
                    <span style={{ color: directionColor(Number(fund.night_chg)) }}>
                      {fmtPct(Number(fund.night_chg))}
                    </span>
                  )}
                </span>
              )}
            </div>
          )}

          {/* Sub-row D: Desktop-only single-line headline metrics (keeps mobile above-the-fold for K-line!) */}
          <div
            className="hidden sm:flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] num"
            style={{ color: 'var(--text-secondary)' }}
          >
            {mcapVal ? (
              <span>
                <span style={{ color: 'var(--text-muted)' }}>{isETF ? '基金规模 ' : '总市值 '}</span>
                <strong>{fmtCompactMoney(Number(mcapVal), false)}</strong>
              </span>
            ) : null}
            {!isETF && peVal !== null && Number.isFinite(peVal) && peVal > 0 ? (
              <span>
                <span style={{ color: 'var(--text-muted)' }}>PE(TTM) </span>
                <strong>{peVal.toFixed(1)}x</strong>
              </span>
            ) : isETF && (fund?.style || fund?.style_size) ? (
              <span>
                <span style={{ color: 'var(--text-muted)' }}>风格 </span>
                <strong>
                  {fund?.style_size && fund?.style_tone ? `${fund.style_size}·${fund.style_tone}` : fund?.style}
                </strong>
              </span>
            ) : null}
            {divyVal !== null && Number.isFinite(divyVal) && divyVal > 0 ? (
              <span>
                <span style={{ color: 'var(--text-muted)' }}>股息率 </span>
                <strong>{divyVal.toFixed(2)}%</strong>
              </span>
            ) : null}
            {heldPos && (
              <span>
                <span style={{ color: 'var(--text-muted)' }}>持仓市值 </span>
                <strong>{fmtMoney(heldPos.market_value, privacy)}</strong>
              </span>
            )}
          </div>
        </div>

        {/* Integrated Primary Section Tabs */}
        <div
          role="tablist"
          aria-label="个股视图切换"
          className="flex items-center gap-0.5 sm:gap-1 overflow-x-auto no-scrollbar px-2.5 sm:px-4"
          style={{ borderTop: '1px solid var(--border)', backgroundColor: 'var(--surface)' }}
        >
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = section === t.value;
            return (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={active}
                data-research-tab={t.value}
                onClick={() => onChangeSection(t.value)}
                className="relative inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 sm:py-2.5 text-xs sm:text-[13px] font-medium whitespace-nowrap cursor-pointer transition-colors hover:text-[var(--text)]"
                style={{
                  color: active ? 'var(--accent)' : 'var(--text-secondary)',
                }}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{t.label}</span>
                {t.badge !== undefined && (
                  <span
                    className="num rounded-full px-1.5 py-0.2 text-[10px] font-semibold"
                    style={
                      t.badgeTone === 'accent'
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }
                    }
                  >
                    {t.badge}
                  </span>
                )}
                {active && (
                  <span
                    className="absolute bottom-0 left-2 right-2 h-[2px] rounded-t-full"
                    style={{ backgroundColor: 'var(--accent)' }}
                  />
                )}
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
};
