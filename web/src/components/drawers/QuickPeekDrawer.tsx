import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, Layers, Newspaper, ShieldCheck, X } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import {
  useResearchExecutionsQuery,
  useResearchNewsQuery,
  useResearchOrderBookQuery,
} from '../../hooks/useAppQueries';
import type { AggregatedPosition } from '../../types/api';
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from '../../utils/format';
import type { TradeDraft } from './OrderTicketDrawer';
import { Badge, Button, DeltaPill, SegmentedControl, Skeleton } from '../ui/Primitives';

type PeekTab = 'book' | 'lots' | 'news';

export const QuickPeekDrawer: React.FC<{
  symbol: string | null;
  position?: AggregatedPosition;
  canTrade: boolean;
  onClose: () => void;
  onOpenTrade: (draft: TradeDraft) => void;
}> = ({ symbol, position, canTrade, onClose, onOpenTrade }) => {
  const navigate = useNavigate();
  const { privacy } = usePreferences();
  const open = Boolean(symbol);
  const sym = symbol ? symbol.toUpperCase() : '';
  const [tab, setTab] = useState<PeekTab>('book');

  useEffect(() => {
    if (open) setTab('book');
  }, [open, sym]);

  const { data: book, isLoading: bookLoading } = useResearchOrderBookQuery(sym, open && tab === 'book');
  const { data: execs, isLoading: execLoading } = useResearchExecutionsQuery(sym, open && tab === 'lots');
  const { data: news, isLoading: newsLoading } = useResearchNewsQuery(sym, open && tab === 'news');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        className="w-full max-w-md h-full overflow-y-auto popover-surface flex flex-col"
        style={{ backgroundColor: 'var(--surface)', borderLeft: '1px solid var(--border-strong)' }}
      >
        <div
          className="sticky top-0 z-10 px-5 py-3.5 flex items-center justify-between"
          style={{ backgroundColor: 'var(--surface)', borderBottom: '1px solid var(--border)' }}
        >
          <div>
            <div className="flex items-center gap-2">
              <span className="num text-base font-bold">{sym}</span>
              {position?.fund?.is_shortable !== undefined && (
                <Badge tone={position.fund.is_htb ? 'warning' : 'success'}>
                  {position.fund.is_htb ? 'HTB 难借' : '可融券'}
                </Badge>
              )}
            </div>
            <p className="text-xs truncate max-w-[260px]" style={{ color: 'var(--text-muted)' }}>
              {position?.cn_name || position?.description || '美股 / ETF 标的高密速览'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 hover:bg-[var(--surface-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs flex-1">
          {/* Price + Momentum Strip */}
          {position && (
            <div className="rounded-xl p-3.5 space-y-2" style={{ backgroundColor: 'var(--surface-subtle)' }}>
              <div className="flex items-baseline justify-between">
                <span className="num text-xl font-bold">{fmtPrice(position.last_price)}</span>
                <DeltaPill value={position.day_change_pct} text={fmtPct(position.day_change_pct)} />
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]" style={{ borderTop: '1px solid var(--border)' }}>
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>持仓市值</span>
                  <div className="num font-semibold mt-0.5">{fmtMoney(position.market_value, privacy)}</div>
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>持有股数</span>
                  <div className="num font-semibold mt-0.5">{fmtQty(position.quantity)} 股</div>
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>浮动盈亏</span>
                  <div className="num font-semibold mt-0.5" style={{ color: (position.unrealized_pl ?? 0) >= 0 ? 'var(--market-up)' : 'var(--market-down)' }}>
                    {fmtMoney(position.unrealized_pl, privacy, true)}
                  </div>
                </div>
              </div>
              {position.momentum && Object.keys(position.momentum).length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {(['5d', '20d', '60d', 'ytd'] as const).map((k) =>
                    position.momentum?.[k] !== undefined ? (
                      <span
                        key={k}
                        className="num rounded px-1.5 py-0.5 text-[10px]"
                        style={{
                          backgroundColor: position.momentum[k] >= 0 ? 'var(--market-up-soft)' : 'var(--market-down-soft)',
                          color: position.momentum[k] >= 0 ? 'var(--market-up)' : 'var(--market-down)',
                        }}
                      >
                        {k.toUpperCase()} {fmtPct(position.momentum[k])}
                      </span>
                    ) : null
                  )}
                </div>
              )}
            </div>
          )}

          {/* Focused View Switcher — avoid stacking orderbook, lots, and news all at once */}
          <div className="flex items-center justify-between gap-2">
            <SegmentedControl<PeekTab>
              size="xs"
              value={tab}
              onChange={setTab}
              options={[
                { value: 'book', label: '盘口深度' },
                { value: 'lots', label: 'HIFO 税批', badge: execs?.open_lots?.length || undefined },
                { value: 'news', label: '最新资讯', badge: news?.items?.length || undefined },
              ]}
            />
          </div>

          {/* Tab 1: Order Book Ladder */}
          {tab === 'book' && (
            <div>
              <div className="font-semibold mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 实时盘口深度（点击挂单）
                </span>
                <span className="text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                  {book?.source || 'nbbo'}
                </span>
              </div>
              {bookLoading ? (
                <Skeleton className="h-28" />
              ) : !book || (book.bids.length === 0 && book.asks.length === 0) ? (
                <div className="rounded-xl p-4 text-center" style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}>
                  暂无实时盘口数据
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    {book.bids.slice(0, 6).map((b, i) => (
                      <button
                        key={`b-${i}`}
                        type="button"
                        disabled={!canTrade}
                        onClick={() => {
                          onClose();
                          onOpenTrade({ symbol: sym, side: 'BUY', price: b.price });
                        }}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[11px] num cursor-pointer hover:opacity-85"
                        style={{ backgroundColor: 'var(--market-up-soft)', color: 'var(--market-up)' }}
                      >
                        <span className="font-semibold">{fmtPrice(b.price)}</span>
                        <span>{b.volume.toLocaleString()}</span>
                      </button>
                    ))}
                  </div>
                  <div className="space-y-1">
                    {book.asks.slice(0, 6).map((a, i) => (
                      <button
                        key={`a-${i}`}
                        type="button"
                        disabled={!canTrade}
                        onClick={() => {
                          onClose();
                          onOpenTrade({ symbol: sym, side: 'SELL', price: a.price });
                        }}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[11px] num cursor-pointer hover:opacity-85"
                        style={{ backgroundColor: 'var(--market-down-soft)', color: 'var(--market-down)' }}
                      >
                        <span className="font-semibold">{fmtPrice(a.price)}</span>
                        <span>{a.volume.toLocaleString()}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Open HIFO Tax Lots */}
          {tab === 'lots' && (
            <div>
              <div className="font-semibold mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1">
                  <ShieldCheck className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 未平仓 HIFO 税批
                </span>
                {execs?.hifo_next_cost && (
                  <span className="num text-[11px]" style={{ color: 'var(--status-warning)' }}>
                    优先扣减成本 {fmtPrice(execs.hifo_next_cost)}
                  </span>
                )}
              </div>
              {execLoading ? (
                <Skeleton className="h-28" />
              ) : !execs || execs.open_lots.length === 0 ? (
                <div className="rounded-xl p-4 text-center" style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}>
                  当前无未平仓税务批次
                </div>
              ) : (
                <div className="space-y-1.5">
                  {execs.open_lots.slice(0, 8).map((lot) => (
                    <div
                      key={lot.lot_id}
                      className="flex items-center justify-between px-3 py-2 rounded-xl text-[11px] num"
                      style={{ backgroundColor: 'var(--surface-subtle)' }}
                    >
                      <span>{lot.open_date} · {lot.account_label}</span>
                      <span className="font-semibold">{lot.quantity_text} 股 @ {fmtPrice(lot.unit_cost)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Tab 3: Latest News */}
          {tab === 'news' && (
            <div>
              <div className="font-semibold mb-2 flex items-center gap-1.5">
                <Newspaper className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 最新舆情快讯
              </div>
              {newsLoading ? (
                <Skeleton className="h-28" />
              ) : !news || news.items.length === 0 ? (
                <div className="rounded-xl p-4 text-center" style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}>
                  暂无最新舆情快讯
                </div>
              ) : (
                <div className="space-y-2">
                  {news.items.slice(0, 6).map((it, idx) => (
                    <a
                      key={it.id || idx}
                      href={it.url}
                      target="_blank"
                      rel="noreferrer"
                      className="block rounded-xl p-3 hover:bg-[var(--surface-hover)]"
                      style={{ backgroundColor: 'var(--surface-subtle)' }}
                    >
                      <div className="font-medium leading-snug line-clamp-2">{it.title}</div>
                      <div className="mt-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {it.source} · {it.time}
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer CTAs */}
        <div
          className="sticky bottom-0 px-5 py-3 flex items-center gap-2"
          style={{ backgroundColor: 'var(--surface)', borderTop: '1px solid var(--border)' }}
        >
          <Button
            variant="secondary"
            size="sm"
            className="flex-1"
            onClick={() => {
              onClose();
              navigate(`/research/${encodeURIComponent(sym)}`);
            }}
          >
            深度投研工作台 <ArrowUpRight className="h-3.5 w-3.5" />
          </Button>
          {canTrade && (
            <>
              <Button
                variant="market-buy"
                size="sm"
                onClick={() => {
                  onClose();
                  onOpenTrade({ symbol: sym, side: 'BUY' });
                }}
              >
                买入
              </Button>
              {position && position.quantity > 0 && (
                <Button
                  variant="market-sell"
                  size="sm"
                  onClick={() => {
                    onClose();
                    onOpenTrade({ symbol: sym, side: 'SELL' });
                  }}
                >
                  卖出
                </Button>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
};
