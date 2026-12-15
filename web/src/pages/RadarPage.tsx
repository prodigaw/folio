import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  ArrowUpRight,
  Calendar,
  CandlestickChart,
  ChevronRight,
  Eye,
  Flame,
  GitCompareArrows,
  Globe,
  Newspaper,
  Plus,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useCalendarQuery, useMoversQuery, useRadarFeedQuery, useUSWatchlistQuery } from '../hooks/useAppQueries';
import { useSymbolPrefetch } from '../hooks/useSymbolPrefetch';
import { useTableKeyboardNav } from '../hooks/useTableKeyboardNav';
import { DataTableContainer } from '../components/ui/DataTable';
import { InlineMomentumSparkline } from '../components/portfolio/InlineTrendVisuals';
import {
  CompareTrayBar,
  MAX_COMPARE_SYMBOLS,
  snapshotFromWatchItem,
  type CompareSymbolSnapshot,
} from '../components/portfolio/compareHelpers';

const CompareSymbolsDrawer = lazy(() =>
  import('../components/portfolio/CompareSymbolsDrawer').then((m) => ({ default: m.CompareSymbolsDrawer }))
);
import type { StateResponse } from '../types/api';
import { directionColor, fmtCompactMoney, fmtInt, fmtPct, fmtPrice } from '../utils/format';
import { scopePortfolio } from '../utils/portfolioScope';
import { safeExternalUrl } from '../utils/url';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { usePreferences } from '../context/PreferencesContext';
import { useWorkspaceEditState, type WidgetInstance, type WidgetSpan } from '../context/WorkspaceLayoutContext';
import { CustomWidgetRenderer } from '../components/workspace/CustomWidgets';
import { WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import {
  Badge,
  Button,
  Card,
  DeltaPill,
  EmptyState,
  IconButton,
  PageHeaderCard,
  QueryErrorPanel,
  SegmentedControl,
  Skeleton,
} from '../components/ui/Primitives';
import { TickerBadge } from '../components/ui/TickerBadge';

type SessionTab = 'pre' | 'regular' | 'post' | 'overnight';
type RadarTab = 'movers' | 'watchlist' | 'news' | 'calendar';
const RADAR_TABS: RadarTab[] = ['movers', 'watchlist', 'news', 'calendar'];

const EVENT_KIND_LABEL: Record<string, string> = {
  earnings: '财报',
  exdiv: '除息',
  split: '拆股',
  buyback: '回购',
};

export const RadarPage: React.FC<{
  state?: StateResponse;
  canTrade: boolean;
  onQuickPeek: (symbol: string) => void;
  onOpenTrade: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = ({ state, canTrade, onQuickPeek, onOpenTrade, onSync }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { accountScope, privacy, toast } = usePreferences();
  const { editMode } = useWorkspaceEditState();
  const { getPrefetchHandlers } = useSymbolPrefetch(Boolean(state?.portfolio), canTrade);
  const rawTab = searchParams.get('tab') as RadarTab | null;
  const tab: RadarTab = rawTab && RADAR_TABS.includes(rawTab) ? rawTab : 'movers';

  const [calDays, setCalDays] = useState<14 | 30 | 60>(14);
  const [sessTab, setSessTab] = useState<SessionTab>('regular');
  const userPickedSessRef = useRef(false);
  const [watchFilter, setWatchFilter] = useState<'all' | 'held'>('all');
  const [compareSymbols, setCompareSymbols] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);

  const changeTab = (next: RadarTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'movers') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  const {
    data: radar,
    isLoading: radarLoading,
    isError: radarError,
    error: radarErrObj,
    refetch: refetchRadar,
  } = useRadarFeedQuery(tab === 'news' || tab === 'movers' || editMode);
  const {
    data: movers,
    isLoading: moversLoading,
    isError: moversError,
    error: moversErrObj,
    refetch: refetchMovers,
  } = useMoversQuery(tab === 'movers' || editMode);
  const {
    data: watchlist,
    isLoading: watchLoading,
    isError: watchError,
    error: watchErrObj,
    refetch: refetchWatch,
  } = useUSWatchlistQuery(tab === 'watchlist' || editMode);
  const {
    data: calendar,
    isLoading: calLoading,
    isError: calError,
    error: calErrObj,
    refetch: refetchCal,
  } = useCalendarQuery(calDays, tab === 'calendar' || editMode);

  useEffect(() => {
    if (userPickedSessRef.current) return;
    const raw = movers?.session || state?.status?.market_session;
    if (raw === 'pre' || raw === 'regular' || raw === 'post' || raw === 'overnight') {
      setSessTab(raw);
    }
  }, [movers?.session, state?.status?.market_session]);

  const spx = radar?.movers?.spx_movers ?? movers?.spx_movers;
  const sessionList = movers?.by_session?.[sessTab] ?? [];

  const heldWatchCount = useMemo(
    () => (watchlist?.items ?? []).filter((i) => i.in_portfolio).length,
    [watchlist]
  );

  const filteredWatch = useMemo(() => {
    const items = watchlist?.items ?? [];
    if (watchFilter === 'held') return items.filter((i) => i.in_portfolio);
    return items;
  }, [watchlist, watchFilter]);

  const watchKb = useTableKeyboardNav({
    items: filteredWatch,
    getKey: (it) => it.symbol,
    enabled: tab === 'watchlist' && !editMode,
    onQuickPeek: (it) => onQuickPeek(it.symbol),
    onOpenResearch: (it) => navigate(`/research/${encodeURIComponent(it.symbol)}`),
    onBuy: canTrade
      ? (it) => onOpenTrade({ symbol: it.symbol, side: 'BUY', price: it.last_price || undefined })
      : undefined,
    onSell: canTrade
      ? (it) => onOpenTrade({ symbol: it.symbol, side: 'SELL', price: it.last_price || undefined })
      : undefined,
  });

  const positions = useMemo(
    () => scopePortfolio(state?.portfolio, { accountScope })?.positions ?? [],
    [state?.portfolio, accountScope]
  );

  const toggleCompareSymbol = (symbol: string) => {
    const sym = symbol.trim().toUpperCase();
    setCompareSymbols((prev) => {
      if (prev.includes(sym)) return prev.filter((s) => s !== sym);
      if (prev.length >= MAX_COMPARE_SYMBOLS) {
        toast(`最多支持同时对比 ${MAX_COMPARE_SYMBOLS} 只标的，请先移除 1 只`, 'info');
        return prev;
      }
      return [...prev, sym];
    });
  };

  const compareSnapshots = useMemo(() => {
    if (compareSymbols.length === 0) return {};
    const posBySym = new Map(positions.map((p) => [p.symbol.toUpperCase(), p]));
    const map: Record<string, CompareSymbolSnapshot> = {};
    for (const it of watchlist?.items ?? []) {
      const sym = it.symbol.toUpperCase();
      map[sym] = snapshotFromWatchItem(it, posBySym.get(sym));
    }
    return map;
  }, [watchlist?.items, positions, compareSymbols.length]);

  const { sortedMoversGainers, sortedMoversLosers } = useMemo(() => {
    const g = [...positions]
      .filter((p) => (p.day_change_pct ?? 0) > 0)
      .sort((a, b) => (b.day_change_pct ?? 0) - (a.day_change_pct ?? 0));
    const l = [...positions]
      .filter((p) => (p.day_change_pct ?? 0) < 0)
      .sort((a, b) => (a.day_change_pct ?? 0) - (b.day_change_pct ?? 0));
    return { sortedMoversGainers: g, sortedMoversLosers: l };
  }, [positions]);

  const topPortfolioMover = useMemo(() => {
    if (!positions.length) return null;
    const sorted = [...positions].sort(
      (a, b) => Math.abs(b.day_change_pct ?? 0) - Math.abs(a.day_change_pct ?? 0)
    );
    return sorted[0] ?? null;
  }, [positions]);

  const headerMetrics = useMemo(() => {
    const moverPct = topPortfolioMover?.day_change_pct ?? null;
    return [
      {
        label: '扫描标的',
        value: `${movers?.checked || positions.length || 0} 只`,
      },
      {
        label: '头号异动',
        value: topPortfolioMover ? `${topPortfolioMover.symbol} ${fmtPct(moverPct)}` : '—',
        tone: (moverPct != null && moverPct > 0 ? 'up' : moverPct != null && moverPct < 0 ? 'down' : 'default') as
          | 'default'
          | 'up'
          | 'down',
      },
      {
        label: '自选覆盖',
        value: watchlist?.count ? `${watchlist.count} 只` : `${positions.length} 只`,
        tone: 'accent' as const,
      },
      {
        label: '情报与日历',
        value: `${(radar?.news?.length ?? 0) + (calendar?.count ?? 0)} 项`,
      },
    ];
  }, [movers?.checked, positions.length, topPortfolioMover, watchlist?.count, radar?.news?.length, calendar?.count]);

  const renderWidget = (widget: WidgetInstance): React.ReactNode => {
    if (widget.type.startsWith('custom_')) {
      return (
        <CustomWidgetRenderer
          page="radar"
          widget={widget}
          state={state}
          canTrade={canTrade}
          onQuickPeek={onQuickPeek}
          onOpenTrade={onOpenTrade}
          onSync={onSync}
        />
      );
    }

    switch (widget.type) {
      case 'radar_news': {
        const limit = Number(widget.config?.itemLimit ?? 6);
        return (
          <Card
            icon={<Newspaper className="h-4 w-4" />}
            title={widget.title || '持仓要闻与主力动向流'}
            subtitle={widget.subtitle || '实时聚合持仓公司新闻、Form 4 高管内幕披露与美股宏观焦点'}
          >
            {radarError && !radar ? (
              <QueryErrorPanel title="情报资讯加载失败" error={radarErrObj} onRetry={refetchRadar} />
            ) : radarLoading ? (
              <div className="space-y-3">
                <Skeleton className="h-24" />
                <Skeleton className="h-40" />
              </div>
            ) : (
              <div className="space-y-5">
                {(radar?.macro_focus ?? []).length > 0 && (
                  <div className="space-y-2.5">
                    <div className="eyebrow flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
                      <Globe className="h-3.5 w-3.5" /> 美国宏观市场焦点
                    </div>
                    <div className="grid grid-cols-1 @[640px]:grid-cols-3 gap-2.5">
                      {radar!.macro_focus.slice(0, 3).map((m, i) => (
                        <div
                          key={i}
                          className="rounded-2xl p-3.5 flex flex-col justify-between gap-2"
                          style={{
                            background: 'linear-gradient(180deg, var(--accent-soft), var(--surface-subtle))',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            {m.tag ? <Badge tone="accent">{m.tag}</Badge> : <Badge tone="info">MACRO</Badge>}
                            {m.time && (
                              <span className="num text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                                {m.time}
                              </span>
                            )}
                          </div>
                          <div className="text-[13px] font-semibold leading-snug">{m.title}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(radar?.smart_money ?? []).length > 0 && (
                  <div className="space-y-2.5">
                    <div className="eyebrow flex items-center gap-1.5" style={{ color: 'var(--status-warning)' }}>
                      <Flame className="h-3.5 w-3.5" /> Form 4 高管内幕交易提醒
                    </div>
                    <div className="grid grid-cols-1 @[640px]:grid-cols-2 gap-x-4 border-t">
                      {radar!.smart_money.slice(0, 4).map((s, i) => (
                        <button
                          key={i}
                          type="button"
                          {...getPrefetchHandlers(s.symbol)}
                          onClick={() => onQuickPeek(s.symbol)}
                          className="press row-hover text-left px-2.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer min-h-[50px] border-b"
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <TickerBadge symbol={s.symbol} size="sm" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="num text-[14px] font-bold tracking-tight">{s.symbol}</span>
                                {s.date && (
                                  <span className="num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                    {s.date}
                                  </span>
                                )}
                              </div>
                              <div className="text-[12px] truncate mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                                {s.name}
                              </div>
                            </div>
                          </div>
                          <Badge tone={s.action === 'BUY' ? 'up' : 'down'} className="shrink-0 num">
                            {s.action} {fmtInt(s.shares)} @ {fmtPrice(s.price)}
                          </Badge>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-2.5">
                  <div className="eyebrow flex items-center gap-1.5">
                    <Newspaper className="h-3.5 w-3.5" style={{ color: 'var(--text-secondary)' }} /> 持仓相关快讯
                  </div>
                  {(radar?.news ?? []).length === 0 ? (
                    <EmptyState title="暂无最新快讯" description="后台行情与舆情流持续监控持仓公司公告与媒体报道" />
                  ) : (
                    <div className="grid grid-cols-1 @[600px]:grid-cols-2 gap-3">
                      {radar!.news.slice(0, limit).map((n, i) => {
                        const safeHref = safeExternalUrl(n.url);
                        const cardInner = (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <Badge tone="accent" className="num">
                                  {n.symbol}
                                </Badge>
                                <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                                  {n.source} · {n.time}
                                </span>
                              </div>
                              {safeHref && (
                                <ArrowUpRight
                                  className="h-3.5 w-3.5 shrink-0 opacity-60 group-hover:opacity-100 transition-opacity"
                                  style={{ color: 'var(--text-muted)' }}
                                />
                              )}
                            </div>
                            <div className="text-[13.5px] font-semibold mt-2 leading-relaxed">{n.title}</div>
                            {n.summary && (
                              <p
                                className="text-[12px] mt-1.5 line-clamp-2 leading-relaxed"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                {n.summary}
                              </p>
                            )}
                          </>
                        );
                        return safeHref ? (
                          <a
                            key={n.id || i}
                            href={safeHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="group press block rounded-2xl p-4 bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)] transition-colors"
                            style={{
                              boxShadow: 'inset 0 0 0 1px var(--border)',
                            }}
                          >
                            {cardInner}
                          </a>
                        ) : (
                          <div
                            key={n.id || i}
                            className="block rounded-2xl p-4"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              boxShadow: 'inset 0 0 0 1px var(--border)',
                            }}
                          >
                            {cardInner}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </Card>
        );
      }

      case 'radar_movers': {
        const limit = Number(widget.config?.itemLimit ?? 8);
        return (
          <Card
            icon={<Flame className="h-4 w-4" />}
            title={widget.title || '四盘别实时异动 (Pre / Regular / Post / Overnight)'}
            subtitle={widget.subtitle || `当前活跃时段：${movers?.label || state?.status?.market_label || '美股'}`}
            action={
              <SegmentedControl<SessionTab>
                size="xs"
                value={sessTab}
                onChange={(next) => {
                  userPickedSessRef.current = true;
                  setSessTab(next);
                }}
                options={[
                  { value: 'pre', label: '盘前' },
                  { value: 'regular', label: '盘中' },
                  { value: 'post', label: '盘后' },
                  { value: 'overnight', label: '夜盘' },
                ]}
              />
            }
          >
            {moversError && !movers ? (
              <QueryErrorPanel title="盘别异动加载失败" error={moversErrObj} onRetry={refetchMovers} />
            ) : moversLoading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
              </div>
            ) : sessionList.length === 0 ? (
              <EmptyState compact title="该时段暂无持仓报价异动" description="可切换盘前、盘中、盘后或夜盘查看对应时段活跃报价" />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5">
                {sessionList.slice(0, limit).map((item) => {
                  return (
                    <button
                      key={item.symbol}
                      type="button"
                      {...getPrefetchHandlers(item.symbol)}
                      onClick={() => onQuickPeek(item.symbol)}
                      className="press row-hover relative flex items-center justify-between gap-3 px-2.5 py-2.5 cursor-pointer min-h-[54px] overflow-hidden border-b"
                    >
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-2.5 bottom-2.5 w-[2.5px] rounded-r-full"
                        style={{ backgroundColor: directionColor(item.pct) }}
                      />
                      <div className="flex items-center gap-2.5 text-left min-w-0 pl-1.5">
                        <TickerBadge symbol={item.symbol} size="sm" />
                        <div className="min-w-0">
                          <div className="num text-[14px] font-bold tracking-tight">{item.symbol}</div>
                          <div className="text-[11.5px] truncate max-w-[140px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {item.name || 'US Equity'}
                          </div>
                        </div>
                      </div>
                      <div className="text-right shrink-0 flex flex-col items-end gap-1">
                        <div className="num text-[14px] font-semibold tracking-tight">{fmtPrice(item.price)}</div>
                        <DeltaPill value={item.pct} text={fmtPct(item.pct)} />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </Card>
        );
      }

      case 'radar_spx': {
        const limit = Number(widget.config?.itemLimit ?? 4);
        const gainers = (spx?.gainers ?? []).filter((g) => g.pct > 0).slice(0, limit);
        const gainerSyms = new Set(gainers.map((g) => g.symbol));
        const losers = (spx?.losers ?? []).filter((l) => l.pct < 0 && !gainerSyms.has(l.symbol)).slice(0, limit);
        const avgGain = gainers.length
          ? gainers.reduce((sum, g) => sum + Math.abs(g.pct), 0) / gainers.length
          : 0;
        const avgLoss = losers.length
          ? losers.reduce((sum, l) => sum + Math.abs(l.pct), 0) / losers.length
          : 0;
        const gainRatio =
          avgGain + avgLoss > 0
            ? Math.min(85, Math.max(15, Math.round((avgGain / (avgGain + avgLoss)) * 100)))
            : 50;

        const spxLoading = !spx && (radarLoading || moversLoading);
        const spxError = !spx && ((radarError && !radar) || (moversError && !movers));

        return (
          <Card
            icon={<Activity className="h-4 w-4" />}
            title={widget.title || 'S&P 500 成分股当日领涨 / 领跌广度'}
            subtitle={widget.subtitle || spx?.note || 'Schwab Market Data API 实时筛选'}
          >
            {spxLoading ? (
              <div className="space-y-3" aria-busy="true">
                <Skeleton className="h-5" />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Skeleton className="h-32" />
                  <Skeleton className="h-32" />
                </div>
              </div>
            ) : spxError ? (
              <QueryErrorPanel
                title="S&P 500 成分股广度加载失败"
                error={moversErrObj ?? radarErrObj}
                onRetry={() => {
                  if (moversError) void refetchMovers();
                  if (radarError) void refetchRadar();
                }}
                compact
              />
            ) : !spx ? (
              <EmptyState title="暂无 S&P 500 广度数据" description="开盘或数据同步后自动呈现标普 500 领涨与领跌成分股" />
            ) : (
              <div className="space-y-3.5">
                {(gainers.length > 0 || losers.length > 0) && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11.5px] font-semibold">
                      <span className="inline-flex items-center gap-1" style={{ color: 'var(--market-up)' }}>
                        <TrendingUp className="h-3.5 w-3.5" /> SPX Gainers
                      </span>
                      <span className="inline-flex items-center gap-1" style={{ color: 'var(--market-down)' }}>
                        SPX Losers <TrendingDown className="h-3.5 w-3.5" />
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full overflow-hidden flex gap-0.5" style={{ backgroundColor: 'var(--surface-inset)' }}>
                      <div
                        className="h-full rounded-l-full transition-all duration-300"
                        style={{ width: `${gainRatio}%`, backgroundColor: 'var(--market-up)' }}
                      />
                      <div
                        className="h-full flex-1 rounded-r-full transition-all duration-300"
                        style={{ backgroundColor: 'var(--market-down)' }}
                      />
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <div className="divide-y">
                    {gainers.length === 0 ? (
                      <div
                        className="py-6 text-center text-xs"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        当前时段暂无上涨领涨标的
                      </div>
                    ) : (
                      gainers.map((g, idx) => (
                        <button
                          key={g.symbol}
                          type="button"
                          {...getPrefetchHandlers(g.symbol)}
                          onClick={() => navigate(`/research/${encodeURIComponent(g.symbol)}`)}
                          className="press row-hover w-full flex items-center justify-between gap-2 px-2 py-2.5 cursor-pointer min-h-[44px]"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="num text-[11px] font-semibold w-4 text-left" style={{ color: 'var(--text-muted)' }}>
                              {idx + 1}
                            </span>
                            <TickerBadge symbol={g.symbol} size="xs" />
                            <div className="text-left min-w-0">
                              <div className="num text-[13.5px] font-bold tracking-tight">{g.symbol}</div>
                              {g.description && (
                                <div className="text-[11.5px] truncate max-w-[100px]" style={{ color: 'var(--text-muted)' }}>
                                  {g.description}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="text-right shrink-0 flex items-center gap-2">
                            {g.last > 0 && (
                              <span className="num text-[12.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                                {fmtPrice(g.last)}
                              </span>
                            )}
                            <DeltaPill value={g.pct} text={fmtPct(g.pct)} />
                          </div>
                        </button>
                      ))
                    )}
                  </div>

                  <div className="divide-y sm:pl-5 sm:border-l">
                    {losers.length === 0 ? (
                      <div
                        className="py-6 text-center text-xs"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        当前时段暂无下跌领跌标的
                      </div>
                    ) : (
                      losers.map((l, idx) => (
                        <button
                          key={l.symbol}
                          type="button"
                          {...getPrefetchHandlers(l.symbol)}
                          onClick={() => navigate(`/research/${encodeURIComponent(l.symbol)}`)}
                          className="press row-hover w-full flex items-center justify-between gap-2 px-2 py-2.5 cursor-pointer min-h-[44px]"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="num text-[11px] font-semibold w-4 text-left" style={{ color: 'var(--text-muted)' }}>
                              {idx + 1}
                            </span>
                            <TickerBadge symbol={l.symbol} size="xs" />
                            <div className="text-left min-w-0">
                              <div className="num text-[13.5px] font-bold tracking-tight">{l.symbol}</div>
                              {l.description && (
                                <div className="text-[11.5px] truncate max-w-[100px]" style={{ color: 'var(--text-muted)' }}>
                                  {l.description}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="text-right shrink-0 flex items-center gap-2">
                            {l.last > 0 && (
                              <span className="num text-[12.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                                {fmtPrice(l.last)}
                              </span>
                            )}
                            <DeltaPill value={l.pct} text={fmtPct(l.pct)} />
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}
          </Card>
        );
      }

      case 'radar_watchlist':
        return (
          <Card
            icon={<Eye className="h-4 w-4" />}
            title={widget.title || '美股与 ETF 专精自选池 (US-Only)'}
            subtitle={widget.subtitle || '已过滤港股与非美股代码，叠加多周期动量 (5D/20D/YTD) 与 Schwab 融券标签'}
            action={
              <SegmentedControl<'all' | 'held'>
                size="sm"
                value={watchFilter}
                onChange={setWatchFilter}
                options={[
                  { value: 'all', label: '全部', badge: watchlist?.count || undefined },
                  { value: 'held', label: '仅持仓', badge: heldWatchCount || undefined },
                ]}
              />
            }
          >
            {watchError && !watchlist ? (
              <QueryErrorPanel title="美股自选池加载失败" error={watchErrObj} onRetry={refetchWatch} />
            ) : watchLoading ? (
              <div className="space-y-2.5">
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
              </div>
            ) : filteredWatch.length === 0 ? (
              <EmptyState compact title="美股自选池暂无标的" description="可通过搜索面板添加关注的美股或 ETF 标的" />
            ) : (
              <>
                {/* Mobile stacked cards — zero horizontal page overflow */}
                <div className="md:hidden space-y-2.5">
                  {filteredWatch.map((it) => {
                    const isCompared = compareSymbols.includes(it.symbol.trim().toUpperCase());
                    return (
                    <div
                      key={it.symbol}
                      {...getPrefetchHandlers(it.symbol)}
                      className="rounded-2xl p-3.5 space-y-3 bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)] transition-colors"
                      style={{
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => onQuickPeek(it.symbol)}
                        className="press w-full flex items-start justify-between gap-3 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <TickerBadge symbol={it.symbol} size="md" />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="num text-[16px] font-bold tracking-tight">{it.symbol}</span>
                              {it.in_portfolio && <Badge tone="accent">持仓</Badge>}
                              {it.is_htb && <Badge tone="warning">HTB</Badge>}
                            </div>
                            {it.name && (
                              <div className="text-[12px] truncate max-w-[165px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                {it.name}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="text-right shrink-0 flex flex-col items-end gap-1">
                          <span className="num text-[16px] font-semibold tracking-tight">{fmtPrice(it.last_price)}</span>
                          <DeltaPill value={it.day_chg_pct} text={fmtPct(it.day_chg_pct)} />
                        </div>
                      </button>

                      <div
                        className="grid grid-cols-4 gap-1.5 rounded-xl px-2.5 py-2 text-[11.5px]"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>5D</div>
                          <div className="num font-semibold mt-0.5" style={{ color: directionColor(it.chg_5d) }}>
                            {fmtPct(it.chg_5d)}
                          </div>
                        </div>
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>20D</div>
                          <div className="num font-semibold mt-0.5" style={{ color: directionColor(it.chg_20d) }}>
                            {fmtPct(it.chg_20d)}
                          </div>
                        </div>
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>YTD</div>
                          <div className="num font-semibold mt-0.5" style={{ color: directionColor(it.chg_ytd) }}>
                            {fmtPct(it.chg_ytd)}
                          </div>
                        </div>
                        <div className="text-right">
                          <div style={{ color: 'var(--text-muted)' }}>PE / 市值</div>
                          <div className="num font-medium mt-0.5 truncate" style={{ color: 'var(--text-secondary)' }}>
                            {it.pe ? it.pe.toFixed(1) : '—'} · {it.mv ? fmtCompactMoney(it.mv, false) : '—'}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                        <Button
                          size="sm"
                          variant={isCompared ? 'primary' : 'ghost'}
                          onClick={() => toggleCompareSymbol(it.symbol)}
                        >
                          <GitCompareArrows className="h-3.5 w-3.5" />
                          {isCompared ? '已选 PK' : 'PK'}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => navigate(`/research/${encodeURIComponent(it.symbol)}`)}
                        >
                          <CandlestickChart className="h-3.5 w-3.5" /> 深度投研
                        </Button>
                        {canTrade && (
                          <Button
                            size="sm"
                            variant="soft"
                            onClick={() => onOpenTrade({ symbol: it.symbol, side: 'BUY', price: it.last_price || undefined })}
                          >
                            <Plus className="h-3.5 w-3.5" /> 下单
                          </Button>
                        )}
                      </div>
                    </div>
                    );
                  })}
                </div>

                {/* Desktop dense table */}
                <DataTableContainer
                  className="hidden md:block"
                  maxHeightClass="max-h-[520px] overflow-y-auto"
                  keyboardHint
                  canTrade={canTrade}
                >
                  <table className="w-full dense-table text-left">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        <th className="sticky-col-first">标的</th>
                        <th className="text-right">最新价</th>
                        <th className="text-right">20D 走势</th>
                        <th className="text-right">今日</th>
                        <th className="text-right">5D</th>
                        <th className="text-right">20D</th>
                        <th className="text-right">YTD</th>
                        <th className="text-right">PE / 市值</th>
                        <th className="text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredWatch.map((it, rowIdx) => {
                        const isCompared = compareSymbols.includes(it.symbol.trim().toUpperCase());
                        return (
                        <tr
                          key={it.symbol}
                          ref={watchKb.getRowRef(it.symbol)}
                          data-kb-focused={watchKb.activeKey === it.symbol ? 'true' : undefined}
                          {...getPrefetchHandlers(it.symbol)}
                          onClick={() => {
                            watchKb.setActiveIndex(rowIdx);
                            onQuickPeek(it.symbol);
                          }}
                          onFocus={() => watchKb.setActiveIndex(rowIdx)}
                          onDoubleClick={() => navigate(`/research/${encodeURIComponent(it.symbol)}`)}
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget) return;
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              navigate(`/research/${encodeURIComponent(it.symbol)}`);
                            } else if (e.key === ' ') {
                              e.preventDefault();
                              onQuickPeek(it.symbol);
                            }
                          }}
                          className="cursor-pointer"
                        >
                          <td className="sticky-col-first">
                            <div className="flex items-center gap-2.5">
                              <TickerBadge symbol={it.symbol} size="sm" />
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="num text-[14px] font-bold tracking-tight">{it.symbol}</span>
                                  {it.in_portfolio && <Badge tone="accent">持仓</Badge>}
                                  {it.is_htb && <Badge tone="warning">HTB</Badge>}
                                </div>
                                {it.name && (
                                  <div className="text-[12px] truncate max-w-[180px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                    {it.name}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="num text-right text-[14px] font-semibold">{fmtPrice(it.last_price)}</td>
                          <td className="text-right">
                            <InlineMomentumSparkline
                              symbol={it.symbol}
                              lastPrice={it.last_price}
                              dayPct={it.day_chg_pct}
                              momentum={{ '5d': it.chg_5d, '20d': it.chg_20d }}
                              isDemo={Boolean(state?.is_demo)}
                              width={60}
                              height={20}
                            />
                          </td>
                          <td className="num text-right">
                            <DeltaPill value={it.day_chg_pct} text={fmtPct(it.day_chg_pct)} />
                          </td>
                          <td className="num text-right">
                            <DeltaPill value={it.chg_5d} text={fmtPct(it.chg_5d)} pill={false} />
                          </td>
                          <td className="num text-right">
                            <DeltaPill value={it.chg_20d} text={fmtPct(it.chg_20d)} pill={false} />
                          </td>
                          <td className="num text-right">
                            <DeltaPill value={it.chg_ytd} text={fmtPct(it.chg_ytd)} pill={false} />
                          </td>
                          <td className="num text-right text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                            {it.pe ? it.pe.toFixed(1) : '—'} · {it.mv ? fmtCompactMoney(it.mv, false) : '—'}
                          </td>
                          <td className="text-right" onClick={(e) => e.stopPropagation()}>
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <IconButton
                                size="sm"
                                active={isCompared}
                                aria-pressed={isCompared}
                                label={isCompared ? `移出对比 ${it.symbol}` : `加入横向对比 ${it.symbol}`}
                                onClick={() => toggleCompareSymbol(it.symbol)}
                              >
                                <GitCompareArrows className="h-4 w-4" />
                              </IconButton>
                              <IconButton
                                size="sm"
                                label="深度投研"
                                onClick={() => navigate(`/research/${encodeURIComponent(it.symbol)}`)}
                                className="text-[var(--accent)]"
                              >
                                <CandlestickChart className="h-4 w-4" />
                              </IconButton>
                              {canTrade && (
                                <Button
                                  size="sm"
                                  variant="soft"
                                  onClick={() =>
                                    onOpenTrade({ symbol: it.symbol, side: 'BUY', price: it.last_price || undefined })
                                  }
                                >
                                  <Plus className="h-3.5 w-3.5" /> 下单
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableContainer>
              </>
            )}
          </Card>
        );

      case 'radar_calendar':
        return (
          <Card
            icon={<Calendar className="h-4 w-4" />}
            title={widget.title || '财报、除息与美联储宏观日历'}
            subtitle={widget.subtitle || `未来 ${calDays} 天持仓公司事件与美国重磅宏观数据时间轴`}
            action={
              <SegmentedControl<'14' | '30' | '60'>
                size="sm"
                value={String(calDays) as '14' | '30' | '60'}
                onChange={(v) => setCalDays(Number(v) as 14 | 30 | 60)}
                options={[
                  { value: '14', label: '14天' },
                  { value: '30', label: '30天' },
                  { value: '60', label: '60天' },
                ]}
              />
            }
          >
            {calError && !calendar ? (
              <QueryErrorPanel title="财报与宏观日历加载失败" error={calErrObj} onRetry={refetchCal} />
            ) : calLoading ? (
              <div className="space-y-3">
                <Skeleton className="h-24" />
                <Skeleton className="h-36" />
              </div>
            ) : (
              <div className="space-y-5">
                {(calendar?.macro ?? []).length > 0 && (
                  <div className="space-y-2.5">
                    <div className="eyebrow flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
                      <Globe className="h-3.5 w-3.5" /> 重点宏观事件
                    </div>
                    <div className="grid grid-cols-1 @[640px]:grid-cols-2 gap-2.5">
                      {calendar!.macro.map((m, i) => (
                        <div
                          key={i}
                          className="rounded-2xl p-3.5 space-y-2"
                          style={{
                            backgroundColor: 'var(--surface-subtle)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-[13.5px] font-semibold leading-snug">{m.title}</span>
                            <Badge tone="neutral" className="num shrink-0">
                              {m.when || m.date}
                            </Badge>
                          </div>
                          <div className="flex flex-wrap items-center gap-3 text-[12px] num" style={{ color: 'var(--text-secondary)' }}>
                            <span>
                              <span style={{ color: 'var(--text-muted)' }}>前值 </span>
                              {m.previous || '—'}
                            </span>
                            <span>
                              <span style={{ color: 'var(--text-muted)' }}>预期 </span>
                              {m.forecast || '—'}
                            </span>
                            {m.actual && (
                              <span style={{ color: 'var(--accent)' }}>
                                公布 {m.actual}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-3">
                  <div className="eyebrow">持仓公司日历</div>
                  {(calendar?.days ?? []).length === 0 ? (
                    <EmptyState title="窗口期内暂无公司日历事件" description="可切换至 30 天或 60 天窗口查看更多财报与除息安排" />
                  ) : (
                    <div className="space-y-4">
                      {calendar!.days.map((d) => (
                        <div key={d.date} className="space-y-2">
                          <div className="inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11.5px] font-semibold num" style={{ backgroundColor: 'var(--surface-inset)', color: 'var(--text-secondary)' }}>
                            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--accent)' }} />
                            {d.date}
                          </div>
                          <div className="grid grid-cols-1 @[680px]:grid-cols-2 gap-2">
                            {d.items.map((it, j) => (
                              <button
                                key={`${d.date}-${j}`}
                                type="button"
                                {...getPrefetchHandlers(it.symbol)}
                                onClick={() => navigate(`/research/${encodeURIComponent(it.symbol)}`)}
                                className="press w-full text-left flex items-center justify-between gap-3 rounded-2xl px-3.5 py-3 cursor-pointer min-h-[52px] bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)] transition-colors"
                                style={{
                                  boxShadow: 'inset 0 0 0 1px var(--border)',
                                }}
                              >
                                <div className="flex flex-wrap items-center gap-2 min-w-0">
                                  <Badge tone={it.kind === 'earnings' ? 'warning' : 'success'}>
                                    {EVENT_KIND_LABEL[it.kind] ? `${EVENT_KIND_LABEL[it.kind]} · ${it.kind}` : it.kind}
                                  </Badge>
                                  <span className="num text-[14px] font-bold tracking-tight">{it.symbol}</span>
                                  <span className="text-[13px] truncate" style={{ color: 'var(--text-secondary)' }}>
                                    {it.title}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="num text-[12px]" style={{ color: 'var(--text-muted)' }}>
                                    {it.detail}
                                  </span>
                                  <ChevronRight className="h-4 w-4" style={{ color: 'var(--text-muted)' }} />
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </Card>
        );

      case 'movers': {
        const limit = Number(widget.config?.itemLimit ?? 5);
        const gainers = sortedMoversGainers.slice(0, limit);
        const losers = sortedMoversLosers.slice(0, limit);
        return (
          <Card
            icon={<TrendingUp className="h-4 w-4" />}
            title={widget.title || '持仓领涨 / 领跌'}
            subtitle={widget.subtitle || '当前组合持仓标的内日内涨跌幅排行'}
          >
            {gainers.length === 0 && losers.length === 0 ? (
              <EmptyState compact title="暂无持仓日内涨跌分化" description="待行情推送更新后展示组合内部领涨与回调标的" />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 px-1 pb-1 text-[11.5px] font-semibold" style={{ color: 'var(--market-up)' }}>
                    <TrendingUp className="h-3.5 w-3.5" /> 领涨先锋 ({gainers.length})
                  </div>
                  {gainers.length === 0 ? (
                    <EmptyState compact title="今日暂无上涨持仓" />
                  ) : (
                    <div className="divide-y">
                      {gainers.map((p) => (
                        <button
                          key={p.symbol}
                          type="button"
                          {...getPrefetchHandlers(p.symbol)}
                          onClick={() => onQuickPeek(p.symbol)}
                          className="press row-hover w-full flex items-center justify-between gap-3 px-2 py-2.5 cursor-pointer"
                        >
                          <div className="text-left min-w-0 flex items-baseline">
                            <span className="num text-[13.5px] font-bold tracking-tight shrink-0">{p.symbol}</span>
                            {p.cn_name || p.description ? (
                              <span className="ml-2 inline-block max-w-full min-w-0 align-bottom text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                                {p.cn_name || p.description}
                              </span>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            <span className="num text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                              {fmtPrice(p.last_price)}
                            </span>
                            <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 px-1 pb-1 text-[11.5px] font-semibold" style={{ color: 'var(--market-down)' }}>
                    <TrendingDown className="h-3.5 w-3.5" /> 回调拖累 ({losers.length})
                  </div>
                  {losers.length === 0 ? (
                    <EmptyState compact title="今日暂无下跌持仓" />
                  ) : (
                    <div className="divide-y">
                      {losers.map((p) => (
                        <button
                          key={p.symbol}
                          type="button"
                          {...getPrefetchHandlers(p.symbol)}
                          onClick={() => onQuickPeek(p.symbol)}
                          className="press row-hover w-full flex items-center justify-between gap-3 px-2 py-2.5 cursor-pointer"
                        >
                          <div className="text-left min-w-0 flex items-baseline">
                            <span className="num text-[13.5px] font-bold tracking-tight shrink-0">{p.symbol}</span>
                            {p.cn_name || p.description ? (
                              <span className="ml-2 inline-block max-w-full min-w-0 align-bottom text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                                {p.cn_name || p.description}
                              </span>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            <span className="num text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                              {fmtPrice(p.last_price)}
                            </span>
                            <DeltaPill value={p.day_change_pct} text={fmtPct(p.day_change_pct)} />
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </Card>
        );
      }

      default:
        return null;
    }
  };

  const filterWidget = (widget: WidgetInstance): boolean => {
    if (tab === 'movers') {
      return ['radar_movers', 'radar_spx', 'movers'].includes(widget.type) || widget.type.startsWith('custom_');
    }
    if (tab === 'watchlist') {
      return widget.type === 'radar_watchlist';
    }
    if (tab === 'news') {
      return widget.type === 'radar_news';
    }
    if (tab === 'calendar') {
      return widget.type === 'radar_calendar';
    }
    return true;
  };

  const resolveWidgetSpan = (widget: WidgetInstance): WidgetSpan => {
    if (tab === 'watchlist' && widget.type === 'radar_watchlist') return 12;
    if (tab === 'news' && widget.type === 'radar_news') return 12;
    if (tab === 'calendar' && widget.type === 'radar_calendar') return 12;
    return widget.span;
  };

  return (
    <>
      <WorkspaceGrid
        page="radar"
        filterWidget={filterWidget}
        resolveWidgetSpan={resolveWidgetSpan}
        headerSlot={
          <PageHeaderCard<RadarTab>
            title="市场雷达"
            badge={
              <Badge tone="accent" dot>
                {movers?.label || state?.status?.market_label || '美股全时段'}
              </Badge>
            }
            subtitle="按维度聚焦四盘别异动、美股自选池、持仓要闻内幕与宏观财报日历"
            metrics={headerMetrics}
            activeTab={tab}
            onTabChange={changeTab}
            tabAriaLabel="市场雷达视图切换"
            tabs={[
              { value: 'movers', label: '异动广度', icon: <Flame className="h-3.5 w-3.5" /> },
              {
                value: 'watchlist',
                label: '自选监控',
                icon: <Eye className="h-3.5 w-3.5" />,
                badge: watchlist?.count || undefined,
                badgeTone: 'accent',
              },
              {
                value: 'news',
                label: '要闻内幕',
                icon: <Newspaper className="h-3.5 w-3.5" />,
                badge: radar?.news?.length || undefined,
                badgeTone: 'accent',
              },
              {
                value: 'calendar',
                label: '财报宏观',
                icon: <Calendar className="h-3.5 w-3.5" />,
                badge: calendar?.count || undefined,
                badgeTone: 'accent',
              },
            ]}
          />
        }
        renderWidget={renderWidget}
      />

      {tab === 'watchlist' && (
        <CompareTrayBar
          symbols={compareSymbols}
          onRemove={(sym) => setCompareSymbols((prev) => prev.filter((s) => s !== sym))}
          onClear={() => {
            setCompareSymbols([]);
            setCompareOpen(false);
          }}
          onOpenDrawer={() => setCompareOpen(true)}
        />
      )}

      {compareOpen && compareSymbols.length >= 2 && (
        <Suspense fallback={null}>
          <CompareSymbolsDrawer
            open
            symbols={compareSymbols}
            snapshots={compareSnapshots}
            privacy={privacy}
            canTrade={canTrade}
            onClose={() => setCompareOpen(false)}
            onRemoveSymbol={(sym) =>
              setCompareSymbols((prev) => {
                const next = prev.filter((s) => s !== sym);
                if (next.length < 2) setCompareOpen(false);
                return next;
              })
            }
            onOpenTrade={onOpenTrade}
          />
        </Suspense>
      )}
    </>
  );
};
