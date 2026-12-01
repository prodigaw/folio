import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, ExternalLink, Layers, Newspaper, ShieldCheck, X } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import {
  useKlinesQuery,
  useResearchExecutionsQuery,
  useResearchNewsQuery,
  useResearchOrderBookQuery,
} from '../../hooks/useAppQueries';
import type { AggregatedPosition } from '../../types/api';
import { directionBg, directionColor, fmtMoney, fmtPct, fmtPrice, fmtQty } from '../../utils/format';
import { safeExternalUrl } from '../../utils/url';
import type { TradeDraft } from './OrderTicketDrawer';
import { Badge, Button, DeltaPill, IconButton, SegmentedControl, Skeleton, StatTile } from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';
import { MiniSparklineChart } from '../charts/MiniSparklineChart';
import { useSymbolPrefetch } from '../../hooks/useSymbolPrefetch';

type PeekTab = 'book' | 'lots' | 'news';

export const QuickPeekDrawer: React.FC<{
  symbol: string | null;
  position?: AggregatedPosition;
  canTrade: boolean;
  onClose: () => void;
  onOpenTrade: (draft: TradeDraft) => void;
}> = ({ symbol, position, canTrade, onClose, onOpenTrade }) => {
  const navigate = useNavigate();
  const { privacy, klineExtendedHours } = usePreferences();
  const open = Boolean(symbol);
  const sym = symbol ? symbol.toUpperCase() : '';
  const [tab, setTab] = useState<PeekTab>('book');
  const [miniMode, setMiniMode] = useState<'5m' | 'day'>('day');
  const { getPrefetchHandlers } = useSymbolPrefetch(open, canTrade);

  useEffect(() => {
    if (open) setTab('book');
  }, [open, sym]);

  const { data: miniKlines, isLoading: miniLoading } = useKlinesQuery(
    sym,
    miniMode === '5m' ? 6 : 2,
    open,
    miniMode === '5m' && klineExtendedHours,
    90
  );
  const { data: book, isLoading: bookLoading } = useResearchOrderBookQuery(sym, open && tab === 'book');
  const { data: execs, isLoading: execLoading } = useResearchExecutionsQuery(sym, open && tab === 'lots');
  const { data: news, isLoading: newsLoading } = useResearchNewsQuery(sym, open && tab === 'news');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  const bids = book?.bids?.slice(0, 6) ?? [];
  const asks = book?.asks?.slice(0, 6) ?? [];
  const maxBookVol = Math.max(1, ...bids.map((b) => b.volume), ...asks.map((a) => a.volume));
  const spread =
    bids.length > 0 && asks.length > 0 && asks[0].price >= bids[0].price
      ? asks[0].price - bids[0].price
      : null;

  const drawer = (
    <div
      className="anim-fade fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end bg-black/60 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        data-testid="quick-peek-drawer"
        className="anim-sheet popover-surface w-full h-[78dvh] max-h-[680px] sm:h-dvh sm:max-h-none sm:max-w-[460px] rounded-t-[28px] sm:rounded-none sm:rounded-l-[24px] flex flex-col overflow-hidden"
        style={{ backgroundColor: 'var(--surface)' }}
      >
        {/* Mobile grabber */}
        <div className="flex justify-center pt-2.5 pb-0.5 sm:hidden shrink-0">
          <span className="h-1 w-10 rounded-full" style={{ backgroundColor: 'var(--border-strong)' }} />
        </div>

        {/* Sticky Header */}
        <div
          className="shrink-0 px-5 py-3.5 flex items-center justify-between gap-3"
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          <button
            type="button"
            {...getPrefetchHandlers(sym)}
            onClick={() => {
              onClose();
              navigate(`/research/${encodeURIComponent(sym)}`);
            }}
            className="flex items-center gap-3 min-w-0 text-left cursor-pointer hover:opacity-85 transition-opacity"
          >
            <TickerBadge symbol={sym} isEtf={position?.asset_type === 'ETF'} size="lg" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="num text-[18px] font-bold tracking-tight leading-none">{sym}</span>
                {position?.asset_type === 'ETF' && <Badge tone="info">ETF</Badge>}
                {position?.fund?.is_shortable !== undefined && (
                  <Badge tone={position.fund.is_htb ? 'warning' : 'success'}>
                    {position.fund.is_htb ? 'HTB 难借' : '可融券'}
                  </Badge>
                )}
              </div>
              <p className="text-xs truncate max-w-[260px] mt-1" style={{ color: 'var(--text-muted)' }}>
                {position?.cn_name || position?.description || '美股 / ETF 标的高密速览'}
              </p>
            </div>
          </button>
          <IconButton label="关闭速览" size="sm" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4 text-[13px]">
          {/* Headline Price + Position KPI Hero Card */}
          {position ? (
            <div className="hero-surface p-4 space-y-3.5">
              <div className="flex items-baseline justify-between gap-3 flex-wrap">
                <span className="num text-[32px] font-semibold tracking-tight leading-none">
                  {fmtPrice(position.last_price)}
                </span>
                <div className="flex items-center gap-2">
                  {position.day_change != null && (
                    <span className="num text-xs font-semibold" style={{ color: directionColor(position.day_change) }}>
                      {fmtMoney(position.day_change, privacy, true)}
                    </span>
                  )}
                  <DeltaPill value={position.day_change_pct} text={fmtPct(position.day_change_pct)} />
                </div>
              </div>

              <div
                className="grid grid-cols-3 gap-2.5 pt-3"
                style={{ borderTop: '1px solid var(--border)' }}
              >
                <StatTile label="持仓市值" value={fmtMoney(position.market_value, privacy)} size="md" />
                <StatTile label="持有股数" value={`${fmtQty(position.quantity, privacy)} 股`} size="md" />
                <StatTile
                  label="浮动盈亏"
                  value={fmtMoney(position.unrealized_pl, privacy, true)}
                  valueColor={directionColor(position.unrealized_pl)}
                  size="md"
                />
              </div>

              <div
                className="grid grid-cols-3 gap-2.5 pt-2.5 text-xs num"
                style={{ borderTop: '1px solid var(--border)' }}
              >
                <div className="min-w-0">
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    综合均价
                  </div>
                  <div className="font-semibold mt-0.5 truncate">{fmtPrice(position.avg_cost, privacy)}</div>
                </div>
                <div className="min-w-0">
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    HIFO 首卖
                  </div>
                  <div
                    className="font-semibold mt-0.5 truncate"
                    style={{ color: position.hifo_next_cost ? 'var(--status-warning)' : 'var(--text-secondary)' }}
                  >
                    {position.hifo_next_cost ? fmtPrice(position.hifo_next_cost, privacy) : '单批成本'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    组合权重
                  </div>
                  <div className="font-semibold mt-0.5 truncate">
                    {position.weight !== null ? `${position.weight.toFixed(1)}%` : '—'}
                  </div>
                </div>
              </div>

              {position.lots.length > 1 && (
                <div className="space-y-1.5 pt-2.5" style={{ borderTop: '1px solid var(--border)' }}>
                  <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    多券商分户 ({position.lots.length}户)
                  </div>
                  <div className="space-y-1.5">
                    {position.lots.map((lot) => (
                      <div
                        key={lot.account_id}
                        className="rounded-xl px-2.5 py-2 flex items-center justify-between gap-2 text-xs num"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold truncate">{lot.account}</span>
                            <Badge tone={lot.broker === 'ibkr' ? 'info' : 'neutral'}>
                              {(lot.broker || 'schwab').toUpperCase()}
                            </Badge>
                          </div>
                          <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {fmtQty(lot.quantity, privacy)} 股 · 均 {fmtPrice(lot.avg_cost, privacy)} · {lot.share_pct.toFixed(0)}%
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-semibold">{fmtMoney(lot.market_value, privacy)}</span>
                          {canTrade && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenTrade({ symbol: sym, side: 'SELL', account_hash: lot.account_id });
                              }}
                              className="press rounded-full px-2 py-1 text-[10.5px] font-semibold cursor-pointer"
                              style={{ backgroundColor: 'var(--market-down-soft)', color: 'var(--market-down)' }}
                            >
                              卖出
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {position.momentum && Object.keys(position.momentum).length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {(['5d', '20d', '60d', 'ytd'] as const).map((k) =>
                    position.momentum?.[k] !== undefined ? (
                      <span
                        key={k}
                        className="num rounded-full px-2.5 py-1 text-[11.5px] font-semibold leading-none"
                        style={{
                          backgroundColor: directionBg(position.momentum[k]),
                          color: directionColor(position.momentum[k]),
                        }}
                      >
                        {k.toUpperCase()} {fmtPct(position.momentum[k])}
                      </span>
                    ) : null
                  )}
                </div>
              )}
            </div>
          ) : bids.length > 0 || asks.length > 0 ? (
            <div className="hero-surface p-4 flex items-center justify-between gap-3">
              <div>
                <div className="eyebrow">NBBO 参考报价</div>
                <div className="num text-[28px] font-semibold tracking-tight mt-1 leading-none">
                  {fmtPrice(bids[0]?.price && asks[0]?.price ? (bids[0].price + asks[0].price) / 2 : bids[0]?.price || asks[0]?.price)}
                </div>
              </div>
              <Badge tone="neutral">未持有仓位</Badge>
            </div>
          ) : null}

          {/* Lightweight Interactive Mini Trend Sparkline (5m / Daily + Avg Cost Line) */}
          <MiniSparklineChart
            bars={miniKlines?.bars ?? []}
            loading={miniLoading}
            mode={miniMode}
            onModeChange={setMiniMode}
            avgCost={position?.avg_cost ?? null}
            privacy={privacy}
          />

          {/* Focused View Switcher */}
          <SegmentedControl<PeekTab>
            size="sm"
            block
            value={tab}
            onChange={setTab}
            options={[
              { value: 'book', label: '盘口深度' },
              { value: 'lots', label: 'HIFO 税批', badge: execs?.open_lots?.length || undefined },
              { value: 'news', label: '最新资讯', badge: news?.items?.length || undefined },
            ]}
          />

          {/* Tab 1: Order Book Ladder */}
          {tab === 'book' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 实时盘口深度（点击挂单）
                </span>
                <div className="flex items-center gap-2">
                  {spread !== null && (
                    <span className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                      价差 ${spread.toFixed(2)}
                    </span>
                  )}
                  <span className="eyebrow">{book?.source || 'nbbo'}</span>
                </div>
              </div>

              {bookLoading ? (
                <div className="space-y-2">
                  <Skeleton className="h-10" />
                  <Skeleton className="h-10" />
                  <Skeleton className="h-10" />
                </div>
              ) : !book || (bids.length === 0 && asks.length === 0) ? (
                <div
                  className="rounded-2xl p-6 text-center text-xs"
                  style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                >
                  暂无实时盘口数据
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between px-2 text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      <span>买盘 BID</span>
                      <span>股数</span>
                    </div>
                    {bids.map((b, i) => {
                      const pct = Math.max(8, Math.round((b.volume / maxBookVol) * 100));
                      return (
                        <button
                          key={`b-${i}`}
                          type="button"
                          disabled={!canTrade}
                          onClick={() => {
                            onClose();
                            onOpenTrade({ symbol: sym, side: 'BUY', price: b.price, order_type: 'LIMIT' });
                          }}
                          className="press relative overflow-hidden w-full flex items-center justify-between px-3 h-9 rounded-xl text-xs num cursor-pointer disabled:cursor-default"
                          style={{
                            backgroundColor: 'var(--surface-subtle)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }}
                        >
                          <span
                            aria-hidden="true"
                            className="absolute inset-y-0 right-0 pointer-events-none"
                            style={{ width: `${pct}%`, backgroundColor: 'var(--market-up-soft)' }}
                          />
                          <span className="relative font-semibold" style={{ color: 'var(--market-up)' }}>
                            {fmtPrice(b.price)}
                          </span>
                          <span className="relative" style={{ color: 'var(--text-secondary)' }}>
                            {b.volume.toLocaleString()}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between px-2 text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      <span>卖盘 ASK</span>
                      <span>股数</span>
                    </div>
                    {asks.map((a, i) => {
                      const pct = Math.max(8, Math.round((a.volume / maxBookVol) * 100));
                      return (
                        <button
                          key={`a-${i}`}
                          type="button"
                          disabled={!canTrade}
                          onClick={() => {
                            onClose();
                            onOpenTrade({ symbol: sym, side: 'SELL', price: a.price, order_type: 'LIMIT' });
                          }}
                          className="press relative overflow-hidden w-full flex items-center justify-between px-3 h-9 rounded-xl text-xs num cursor-pointer disabled:cursor-default"
                          style={{
                            backgroundColor: 'var(--surface-subtle)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }}
                        >
                          <span
                            aria-hidden="true"
                            className="absolute inset-y-0 left-0 pointer-events-none"
                            style={{ width: `${pct}%`, backgroundColor: 'var(--market-down-soft)' }}
                          />
                          <span className="relative font-semibold" style={{ color: 'var(--market-down)' }}>
                            {fmtPrice(a.price)}
                          </span>
                          <span className="relative" style={{ color: 'var(--text-secondary)' }}>
                            {a.volume.toLocaleString()}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Open HIFO Tax Lots */}
          {tab === 'lots' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 未平仓 HIFO 税批
                </span>
                {execs?.hifo_next_cost && (
                  <Badge tone="warning">优先扣减成本 {fmtPrice(execs.hifo_next_cost, privacy)}</Badge>
                )}
              </div>
              {execLoading ? (
                <div className="space-y-2">
                  <Skeleton className="h-12" />
                  <Skeleton className="h-12" />
                </div>
              ) : !execs || execs.open_lots.length === 0 ? (
                <div
                  className="rounded-2xl p-6 text-center text-xs"
                  style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                >
                  当前无未平仓税务批次
                </div>
              ) : (
                <div className="space-y-2">
                  {execs.open_lots.slice(0, 8).map((lot) => {
                    const lastPx = position?.last_price ?? 0;
                    const lotPlPct =
                      lastPx > 0 && lot.unit_cost > 0 ? ((lastPx - lot.unit_cost) / lot.unit_cost) * 100 : null;
                    return (
                      <div
                        key={lot.lot_id}
                        className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl text-xs num"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
                      >
                        <div className="min-w-0">
                          <div className="font-medium truncate">{lot.open_date}</div>
                          <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {lot.account_label}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-semibold">
                            {privacy ? '••••' : lot.quantity_text} 股 @ {fmtPrice(lot.unit_cost, privacy)}
                          </div>
                          {lotPlPct !== null && (
                            <div
                              className="text-[11px] font-semibold mt-0.5"
                              style={{ color: directionColor(lotPlPct) }}
                            >
                              {fmtPct(lotPlPct)}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Tab 3: Latest News */}
          {tab === 'news' && (
            <div className="space-y-2.5">
              <div className="font-semibold text-xs flex items-center gap-1.5">
                <Newspaper className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /> 最新舆情快讯
              </div>
              {newsLoading ? (
                <div className="space-y-2">
                  <Skeleton className="h-16" />
                  <Skeleton className="h-16" />
                </div>
              ) : !news || news.items.length === 0 ? (
                <div
                  className="rounded-2xl p-6 text-center text-xs"
                  style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                >
                  暂无最新舆情快讯
                </div>
              ) : (
                <div className="space-y-2">
                  {news.items.slice(0, 6).map((it, idx) => {
                    const safeHref = safeExternalUrl(it.url);
                    return (
                      <a
                        key={it.id || idx}
                        href={safeHref || undefined}
                        target={safeHref ? '_blank' : undefined}
                        rel={safeHref ? 'noreferrer' : undefined}
                        className="row-hover block rounded-2xl p-3.5 transition-colors"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-[13px] font-medium leading-snug line-clamp-2">{it.title}</div>
                          {safeHref && (
                            <ExternalLink
                              className="h-3.5 w-3.5 shrink-0 mt-0.5"
                              style={{ color: 'var(--text-muted)' }}
                            />
                          )}
                        </div>
                        <div className="mt-1.5 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          {it.source} · {it.time}
                        </div>
                      </a>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer CTAs */}
        <div
          className="shrink-0 px-4 sm:px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+14px)] sm:pb-4 flex items-center gap-2"
          style={{ backgroundColor: 'var(--surface)', borderTop: '1px solid var(--border)' }}
        >
          <Button
            variant="secondary"
            size="md"
            className="flex-1"
            {...getPrefetchHandlers(sym)}
            onClick={() => {
              onClose();
              navigate(`/research/${encodeURIComponent(sym)}`);
            }}
          >
            深度投研工作台 <ArrowUpRight className="h-4 w-4" />
          </Button>
          {canTrade && (
            <>
              <Button
                variant="market-buy"
                size="md"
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
                  size="md"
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

  return typeof document !== 'undefined' ? createPortal(drawer, document.body) : drawer;
};
