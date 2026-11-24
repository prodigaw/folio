import React, { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Calendar, CandlestickChart, Eye, Flame, Globe, Newspaper } from 'lucide-react';
import { useCalendarQuery, useMoversQuery, useRadarFeedQuery, useUSWatchlistQuery } from '../hooks/useAppQueries';
import type { StateResponse } from '../types/api';
import { fmtCompactMoney, fmtPct, fmtPrice } from '../utils/format';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { useWorkspaceLayout, type WidgetInstance, type WidgetSpan } from '../context/WorkspaceLayoutContext';
import { CustomWidgetRenderer } from '../components/workspace/CustomWidgets';
import { WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import { Badge, Card, DeltaPill, EmptyState, PageHeaderCard, SegmentedControl, Skeleton } from '../components/ui/Primitives';

type SessionTab = 'pre' | 'regular' | 'post' | 'overnight';
type RadarTab = 'movers' | 'watchlist' | 'news' | 'calendar';
const RADAR_TABS: RadarTab[] = ['movers', 'watchlist', 'news', 'calendar'];

export const RadarPage: React.FC<{
  state?: StateResponse;
  canTrade: boolean;
  onQuickPeek: (symbol: string) => void;
  onOpenTrade: (draft?: TradeDraft) => void;
  onSync?: () => void;
}> = ({ state, canTrade, onQuickPeek, onOpenTrade, onSync }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { editMode } = useWorkspaceLayout();
  const rawTab = searchParams.get('tab') as RadarTab | null;
  const tab: RadarTab = rawTab && RADAR_TABS.includes(rawTab) ? rawTab : 'movers';

  const [calDays, setCalDays] = useState<14 | 30 | 60>(14);
  const [sessTab, setSessTab] = useState<SessionTab>('regular');
  const [watchFilter, setWatchFilter] = useState<'all' | 'held'>('all');

  const changeTab = (next: RadarTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'movers') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  const { data: radar, isLoading: radarLoading } = useRadarFeedQuery(tab === 'news' || tab === 'movers' || editMode);
  const { data: movers, isLoading: moversLoading } = useMoversQuery(tab === 'movers' || editMode);
  const { data: watchlist, isLoading: watchLoading } = useUSWatchlistQuery(tab === 'watchlist' || editMode);
  const { data: calendar, isLoading: calLoading } = useCalendarQuery(calDays, tab === 'calendar' || editMode);

  const spx = radar?.movers?.spx_movers ?? movers?.spx_movers;
  const sessionList = movers?.by_session?.[sessTab] ?? [];

  const filteredWatch = useMemo(() => {
    const items = watchlist?.items ?? [];
    if (watchFilter === 'held') return items.filter((i) => i.in_portfolio);
    return items;
  }, [watchlist, watchFilter]);

  const positions = useMemo(() => state?.portfolio?.positions ?? [], [state?.portfolio]);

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
            title={widget.title || '持仓要闻与主力动向流'}
            subtitle={widget.subtitle || '实时聚合持仓公司新闻、Form 4 高管内幕披露与美股宏观焦点'}
          >
            {radarLoading ? (
              <Skeleton className="h-64" />
            ) : (
              <div className="space-y-4 text-xs">
                {(radar?.macro_focus ?? []).length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
                      <Globe className="h-3.5 w-3.5" /> 美国宏观市场焦点
                    </div>
                    {radar!.macro_focus.slice(0, 3).map((m, i) => (
                      <div
                        key={i}
                        className="rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2"
                        style={{ backgroundColor: 'var(--accent-soft)' }}
                      >
                        <span className="font-medium">{m.title}</span>
                        {m.tag && <Badge tone="info">{m.tag}</Badge>}
                      </div>
                    ))}
                  </div>
                )}

                {(radar?.smart_money ?? []).length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--status-warning)' }}>
                      <Flame className="h-3.5 w-3.5" /> Form 4 高管内幕交易提醒
                    </div>
                    {radar!.smart_money.slice(0, 4).map((s, i) => (
                      <div
                        key={i}
                        onClick={() => onQuickPeek(s.symbol)}
                        className="rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2 cursor-pointer hover:bg-[var(--surface-hover)]"
                        style={{ backgroundColor: 'var(--surface-subtle)' }}
                      >
                        <div className="min-w-0">
                          <span className="num font-bold mr-1.5">{s.symbol}</span>
                          <span className="truncate">{s.name}</span>
                        </div>
                        <Badge tone={s.action === 'BUY' ? 'up' : 'down'}>
                          {s.action} {s.shares.toLocaleString()} @ {fmtPrice(s.price)}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="font-semibold flex items-center gap-1.5">
                    <Newspaper className="h-3.5 w-3.5" /> 持仓相关快讯
                  </div>
                  {(radar?.news ?? []).length === 0 ? (
                    <div className="py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                      暂无最新快讯
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 @[560px]:grid-cols-2 gap-2">
                      {radar!.news.slice(0, limit).map((n, i) => (
                        <a
                          key={n.id || i}
                          href={n.url}
                          target="_blank"
                          rel="noreferrer"
                          className="block rounded-xl p-2.5 hover:bg-[var(--surface-hover)]"
                          style={{ backgroundColor: 'var(--surface-subtle)' }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <Badge tone="neutral">{n.symbol}</Badge>
                            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              {n.source} · {n.time}
                            </span>
                          </div>
                          <div className="font-medium mt-1 leading-snug">{n.title}</div>
                        </a>
                      ))}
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
            title={widget.title || '四盘别实时异动 (Pre / Regular / Post / Overnight)'}
            subtitle={widget.subtitle || `当前活跃时段：${movers?.label || state?.status?.market_label || '美股'}`}
            action={
              <SegmentedControl<SessionTab>
                size="xs"
                value={sessTab}
                onChange={setSessTab}
                options={[
                  { value: 'pre', label: '盘前' },
                  { value: 'regular', label: '盘中' },
                  { value: 'post', label: '盘后' },
                  { value: 'overnight', label: '夜盘' },
                ]}
              />
            }
          >
            {moversLoading ? (
              <Skeleton className="h-44" />
            ) : sessionList.length === 0 ? (
              <EmptyState title="该时段暂无持仓报价异动" />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                {sessionList.slice(0, limit).map((item) => (
                  <button
                    key={item.symbol}
                    type="button"
                    onClick={() => onQuickPeek(item.symbol)}
                    className="flex items-center justify-between rounded-xl px-3 py-2 cursor-pointer hover:bg-[var(--surface-hover)]"
                    style={{ backgroundColor: 'var(--surface-subtle)' }}
                  >
                    <div className="text-left min-w-0">
                      <div className="num font-bold">{item.symbol}</div>
                      <div className="text-[10px] truncate max-w-[120px]" style={{ color: 'var(--text-muted)' }}>
                        {item.name}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="num font-semibold">{fmtPrice(item.price)}</div>
                      <DeltaPill value={item.pct} text={fmtPct(item.pct)} />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </Card>
        );
      }

      case 'radar_spx': {
        const limit = Number(widget.config?.itemLimit ?? 5);
        return (
          <Card
            title={widget.title || 'S&P 500 成分股当日领涨 / 领跌广度'}
            subtitle={widget.subtitle || spx?.note || 'Schwab Market Data API 实时筛选'}
          >
            {!spx ? (
              <EmptyState title="暂无 S&P 500 广度数据" />
            ) : (
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold" style={{ color: 'var(--market-up)' }}>
                    SPX Gainers
                  </div>
                  {spx.gainers.slice(0, limit).map((g) => (
                    <button
                      key={g.symbol}
                      type="button"
                      onClick={() => navigate(`/research/${encodeURIComponent(g.symbol)}`)}
                      className="w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-[var(--surface-hover)]"
                      style={{ backgroundColor: 'var(--surface-subtle)' }}
                    >
                      <span className="num font-bold">{g.symbol}</span>
                      <span className="num font-semibold" style={{ color: 'var(--market-up)' }}>
                        {fmtPct(g.pct)}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold" style={{ color: 'var(--market-down)' }}>
                    SPX Losers
                  </div>
                  {spx.losers.slice(0, limit).map((l) => (
                    <button
                      key={l.symbol}
                      type="button"
                      onClick={() => navigate(`/research/${encodeURIComponent(l.symbol)}`)}
                      className="w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-[var(--surface-hover)]"
                      style={{ backgroundColor: 'var(--surface-subtle)' }}
                    >
                      <span className="num font-bold">{l.symbol}</span>
                      <span className="num font-semibold" style={{ color: 'var(--market-down)' }}>
                        {fmtPct(l.pct)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </Card>
        );
      }

      case 'radar_watchlist':
        return (
          <Card
            title={widget.title || '美股与 ETF 专精自选池 (US-Only)'}
            subtitle={widget.subtitle || '已过滤港股与非美股代码，叠加多周期动量 (5D/20D/YTD) 与 Schwab 融券标签'}
            action={
              <SegmentedControl<'all' | 'held'>
                size="xs"
                value={watchFilter}
                onChange={setWatchFilter}
                options={[
                  { value: 'all', label: `全部 (${watchlist?.count ?? 0})` },
                  { value: 'held', label: '仅持仓' },
                ]}
              />
            }
          >
            {watchLoading ? (
              <Skeleton className="h-56" />
            ) : filteredWatch.length === 0 ? (
              <EmptyState title="美股自选池暂无标的" />
            ) : (
              <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
                <table className="w-full dense-table text-left">
                  <thead className="sticky top-0 z-10">
                    <tr style={{ borderBottom: '1px solid var(--border)' }}>
                      <th>标的</th>
                      <th className="text-right">最新价</th>
                      <th className="text-right">今日</th>
                      <th className="text-right">5D</th>
                      <th className="text-right">20D</th>
                      <th className="text-right">YTD</th>
                      <th className="text-right">PE / 市值</th>
                      <th className="text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredWatch.map((it) => (
                      <tr
                        key={it.symbol}
                        onClick={() => onQuickPeek(it.symbol)}
                        className="cursor-pointer hover:bg-[var(--surface-hover)]"
                        style={{ borderBottom: '1px solid var(--border)' }}
                      >
                        <td>
                          <div className="flex items-center gap-1.5">
                            <span className="num font-bold">{it.symbol}</span>
                            {it.in_portfolio && <Badge tone="info">持仓</Badge>}
                            {it.is_htb && <Badge tone="warning">HTB</Badge>}
                          </div>
                          {it.name && (
                            <div className="text-[10px] truncate max-w-[140px]" style={{ color: 'var(--text-muted)' }}>
                              {it.name}
                            </div>
                          )}
                        </td>
                        <td className="num text-right font-semibold">{fmtPrice(it.last_price)}</td>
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
                        <td className="num text-right text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {it.pe ? it.pe.toFixed(1) : '—'} · {it.mv ? fmtCompactMoney(it.mv, false) : '—'}
                        </td>
                        <td className="text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => navigate(`/research/${encodeURIComponent(it.symbol)}`)}
                              title="深度投研"
                              className="rounded-lg p-1.5 hover:bg-[var(--surface-subtle)] cursor-pointer"
                              style={{ color: 'var(--accent)' }}
                            >
                              <CandlestickChart className="h-3.5 w-3.5" />
                            </button>
                            {canTrade && (
                              <button
                                type="button"
                                onClick={() => onOpenTrade({ symbol: it.symbol, side: 'BUY', price: it.last_price || undefined })}
                                className="rounded-lg px-2 py-1 text-[10px] font-medium cursor-pointer"
                                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                              >
                                下单
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        );

      case 'radar_calendar':
        return (
          <Card
            title={widget.title || '财报、除息与美联储宏观日历'}
            subtitle={widget.subtitle}
            action={
              <SegmentedControl<'14' | '30' | '60'>
                size="xs"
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
            {calLoading ? (
              <Skeleton className="h-56" />
            ) : (
              <div className="space-y-4 text-xs">
                {(calendar?.macro ?? []).length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5" /> 重点宏观事件
                    </div>
                    {calendar!.macro.map((m, i) => (
                      <div
                        key={i}
                        className="rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2"
                        style={{ backgroundColor: 'var(--surface-subtle)' }}
                      >
                        <div className="min-w-0">
                          <span className="font-medium">{m.title}</span>
                          <span className="ml-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            前值 {m.previous || '—'} · 预期 {m.forecast || '—'}
                          </span>
                        </div>
                        <span className="num text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                          {m.when || m.date}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="font-semibold">持仓公司日历</div>
                  {(calendar?.days ?? []).length === 0 ? (
                    <div className="py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                      窗口期内暂无公司日历事件
                    </div>
                  ) : (
                    calendar!.days.map((d) => (
                      <div key={d.date} className="space-y-1">
                        <div className="num text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                          {d.date}
                        </div>
                        {d.items.map((it, j) => (
                          <div
                            key={`${d.date}-${j}`}
                            onClick={() => navigate(`/research/${encodeURIComponent(it.symbol)}`)}
                            className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-[var(--surface-hover)]"
                            style={{ backgroundColor: 'var(--surface-subtle)' }}
                          >
                            <div className="flex items-center gap-2">
                              <Badge tone={it.kind === 'earnings' ? 'warning' : 'success'}>{it.kind}</Badge>
                              <span className="num font-bold">{it.symbol}</span>
                              <span>{it.title}</span>
                            </div>
                            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              {it.detail}
                            </span>
                          </div>
                        ))}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </Card>
        );

      case 'movers': {
        const limit = Number(widget.config?.itemLimit ?? 5);
        const gainers = [...positions]
          .filter((p) => (p.day_change_pct ?? 0) > 0)
          .sort((a, b) => (b.day_change_pct ?? 0) - (a.day_change_pct ?? 0))
          .slice(0, limit);
        const losers = [...positions]
          .filter((p) => (p.day_change_pct ?? 0) < 0)
          .sort((a, b) => (a.day_change_pct ?? 0) - (b.day_change_pct ?? 0))
          .slice(0, limit);
        return (
          <Card title={widget.title || '持仓领涨 / 领跌'} subtitle={widget.subtitle}>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="space-y-1.5">
                {gainers.map((p) => (
                  <button
                    key={p.symbol}
                    type="button"
                    onClick={() => onQuickPeek(p.symbol)}
                    className="w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-[var(--surface-hover)]"
                    style={{ backgroundColor: 'var(--surface-subtle)' }}
                  >
                    <span className="num font-bold">{p.symbol}</span>
                    <span className="num font-semibold" style={{ color: 'var(--market-up)' }}>
                      {fmtPct(p.day_change_pct)}
                    </span>
                  </button>
                ))}
              </div>
              <div className="space-y-1.5">
                {losers.map((p) => (
                  <button
                    key={p.symbol}
                    type="button"
                    onClick={() => onQuickPeek(p.symbol)}
                    className="w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-[var(--surface-hover)]"
                    style={{ backgroundColor: 'var(--surface-subtle)' }}
                  >
                    <span className="num font-bold">{p.symbol}</span>
                    <span className="num font-semibold" style={{ color: 'var(--market-down)' }}>
                      {fmtPct(p.day_change_pct)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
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
    if (tab === 'movers') {
      if (widget.type === 'radar_movers' || widget.type === 'radar_spx') return 6;
      if (widget.type === 'movers') return 12;
    }
    if (tab === 'watchlist' && widget.type === 'radar_watchlist') return 12;
    if (tab === 'news' && widget.type === 'radar_news') return 12;
    if (tab === 'calendar' && widget.type === 'radar_calendar') return 12;
    return widget.span;
  };

  return (
    <WorkspaceGrid
      page="radar"
      filterWidget={filterWidget}
      resolveWidgetSpan={resolveWidgetSpan}
      headerSlot={
        <PageHeaderCard<RadarTab>
          title="市场雷达"
          badge={<Badge tone="info">{movers?.label || state?.status?.market_label || '美股全时段'}</Badge>}
          subtitle="按维度聚焦四盘别异动、美股自选池、持仓要闻内幕与宏观财报日历"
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
            },
            {
              value: 'news',
              label: '要闻内幕',
              icon: <Newspaper className="h-3.5 w-3.5" />,
              badge: radar?.news?.length || undefined,
            },
            {
              value: 'calendar',
              label: '财报宏观',
              icon: <Calendar className="h-3.5 w-3.5" />,
              badge: calendar?.count || undefined,
            },
          ]}
        />
      }
      renderWidget={renderWidget}
    />
  );
};
