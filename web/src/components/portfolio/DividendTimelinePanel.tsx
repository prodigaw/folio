import React, { useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Coins, List } from 'lucide-react';
import type { DividendLedgerReport } from '../../types/api';
import { fmtMoney, fmtPrice, fmtQty } from '../../utils/format';
import { Badge, EmptyState, SegmentedControl } from '../ui/Primitives';
import { TickerBadge } from '../ui/TickerBadge';

export interface DividendEventItem {
  id: string;
  date: string; // YYYY-MM-DD
  symbol: string;
  kind: 'received' | 'upcoming';
  amount: number;
  subtitle: string;
  estimated?: boolean;
}

type ViewMode = 'calendar' | 'timeline';

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function normalizeDateKey(raw?: string): string {
  if (!raw) return '';
  const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

function getMonthMeta(year: number, month0: number) {
  const firstDay = new Date(Date.UTC(year, month0, 1));
  const startWeekday = firstDay.getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
  return { startWeekday, daysInMonth };
}

function monthKeyOf(year: number, month0: number): string {
  return `${year}-${String(month0 + 1).padStart(2, '0')}`;
}

export const DividendTimelinePanel: React.FC<{
  data?: DividendLedgerReport;
  privacy: boolean;
  onSelectSymbol?: (symbol: string) => void;
}> = ({ data, privacy, onSelectSymbol }) => {
  const [view, setView] = useState<ViewMode>('calendar');

  const events = useMemo<DividendEventItem[]>(() => {
    const out: DividendEventItem[] = [];
    for (const r of data?.received ?? []) {
      const dk = normalizeDateKey(r.date);
      if (!dk) continue;
      out.push({
        id: `rec-${r.tx_id}`,
        date: dk,
        symbol: (r.symbol || '').trim(),
        kind: 'received',
        amount: r.net_amount,
        subtitle: `${r.account_label || r.broker || '账户'} · 真实到账`,
      });
    }
    (data?.upcoming_45d ?? []).forEach((u, idx) => {
      const dk = normalizeDateKey(u.ex_date || u.pay_date);
      if (!dk) return;
      out.push({
        id: `up-${u.symbol}-${dk}-${idx}`,
        date: dk,
        symbol: (u.symbol || '').trim(),
        kind: 'upcoming',
        amount: u.projected_cash,
        subtitle: `除息 ${u.ex_date} · ${fmtQty(u.shares_held, privacy)}股 × ${fmtPrice(u.per_share)} · 税前预计`,
        estimated: u.estimated,
      });
    });
    out.sort((a, b) => b.date.localeCompare(a.date));
    return out;
  }, [data, privacy]);

  // Default to the current month (or the nearest month with events)
  const initialCursor = useMemo(() => {
    const now = new Date();
    const curY = now.getFullYear();
    const curM = now.getMonth();
    const curPrefix = monthKeyOf(curY, curM);
    if (events.some((e) => e.date.startsWith(curPrefix))) {
      return { year: curY, month0: curM };
    }
    if (events.length > 0) {
      const [yStr, mStr] = events[0].date.split('-');
      const y = Number(yStr);
      const m = Number(mStr) - 1;
      if (Number.isFinite(y) && Number.isFinite(m)) {
        return { year: y, month0: m };
      }
    }
    return { year: curY, month0: curM };
  }, [events]);

  const [manualCursor, setManualCursor] = useState<{ year: number; month0: number } | null>(null);
  const [selectedDay, setSelectedDay] = useState<string>('');
  const cursor = manualCursor ?? initialCursor;

  const curMonthPrefix = monthKeyOf(cursor.year, cursor.month0);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, DividendEventItem[]>();
    for (const ev of events) {
      const arr = map.get(ev.date) ?? [];
      arr.push(ev);
      map.set(ev.date, arr);
    }
    return map;
  }, [events]);

  const monthEvents = useMemo(
    () => events.filter((e) => e.date.startsWith(curMonthPrefix)),
    [events, curMonthPrefix]
  );

  const monthTotals = useMemo(() => {
    let rec = 0;
    let up = 0;
    for (const e of monthEvents) {
      if (e.kind === 'received') rec += e.amount;
      else up += e.amount;
    }
    return { received: rec, upcoming: up, count: monthEvents.length };
  }, [monthEvents]);

  const timelineGroups = useMemo(() => {
    const groups = new Map<string, DividendEventItem[]>();
    for (const ev of events) {
      const ym = ev.date.slice(0, 7);
      const list = groups.get(ym) ?? [];
      list.push(ev);
      groups.set(ym, list);
    }
    return Array.from(groups.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [events]);

  const shiftMonth = (delta: number) => {
    setManualCursor((prev) => {
      const base = prev ?? initialCursor;
      const d = new Date(Date.UTC(base.year, base.month0 + delta, 1));
      return { year: d.getUTCFullYear(), month0: d.getUTCMonth() };
    });
    setSelectedDay('');
  };

  const todayKey = useMemo(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }, []);

  const { startWeekday, daysInMonth } = getMonthMeta(cursor.year, cursor.month0);
  const calendarCells: Array<string | null> = [];
  for (let i = 0; i < startWeekday; i++) calendarCells.push(null);
  for (let day = 1; day <= daysInMonth; day++) {
    calendarCells.push(`${curMonthPrefix}-${String(day).padStart(2, '0')}`);
  }
  while (calendarCells.length % 7 !== 0) calendarCells.push(null);

  const focusedDayEvents = selectedDay ? eventsByDay.get(selectedDay) ?? [] : [];

  if (events.length === 0) {
    return (
      <EmptyState
        compact
        icon={<Coins className="h-4 w-4" />}
        title="暂无派息入账或 45 天除息日程"
        description="持有派息美股或 ETF 并同步账单后，此处将呈现月历视图与现金流时间轴"
      />
    );
  }

  return (
    <div className="space-y-4" data-testid="dividend-timeline-panel">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: 'var(--status-success)' }} />
            已入账分红
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: 'var(--accent)' }} />
            未来 45 天除息预告
          </span>
        </div>

        <SegmentedControl<ViewMode>
          size="xs"
          ariaLabel="股息日历视图切换"
          value={view}
          onChange={setView}
          options={[
            { value: 'calendar', label: '月历网格' },
            { value: 'timeline', label: '现金流时间轴' },
          ]}
        />
      </div>

      {view === 'calendar' ? (
        <div className="space-y-3">
          {/* Month Switcher + Summary */}
          <div
            className="flex flex-wrap items-center justify-between gap-2 pb-2.5"
            style={{ borderBottom: '1px solid var(--border)' }}
          >
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="上个月"
                onClick={() => shiftMonth(-1)}
                className="press inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{ border: '1px solid var(--border)', color: 'var(--text-secondary)' }}
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="num text-[14px] font-bold px-2 min-w-[92px] text-center">
                {cursor.year} 年 {cursor.month0 + 1} 月
              </span>
              <button
                type="button"
                aria-label="下个月"
                onClick={() => shiftMonth(1)}
                className="press inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{ border: '1px solid var(--border)', color: 'var(--text-secondary)' }}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setManualCursor(null);
                  setSelectedDay('');
                }}
                className="press ml-1 h-7 rounded-[var(--radius-control)] px-2 text-[11px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)]"
                style={{ color: 'var(--text-muted)', border: '1px solid var(--border)' }}
              >
                回到近期
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs num">
              <span style={{ color: 'var(--text-muted)' }}>
                本月已入账{' '}
                <strong style={{ color: 'var(--status-success)' }}>
                  {fmtMoney(monthTotals.received, privacy)}
                </strong>
              </span>
              <span style={{ color: 'var(--text-muted)' }}>
                本月预计{' '}
                <strong style={{ color: 'var(--accent)' }}>
                  {fmtMoney(monthTotals.upcoming, privacy)}
                </strong>
              </span>
              <Badge tone="neutral">{monthTotals.count} 笔</Badge>
            </div>
          </div>

          {/* 7-Column Calendar Grid */}
          <div
            className="rounded-[var(--radius-card)] overflow-hidden"
            style={{ border: '1px solid var(--border)', backgroundColor: 'var(--surface)' }}
          >
            <div
              className="grid grid-cols-7 text-center text-[11px] font-semibold py-1.5"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderBottom: '1px solid var(--border)',
                color: 'var(--text-muted)',
              }}
            >
              {WEEKDAYS.map((w) => (
                <div key={w}>周{w}</div>
              ))}
            </div>

            <div className="grid grid-cols-7">
              {calendarCells.map((dk, idx) => {
                if (!dk) {
                  return (
                    <div
                      key={`empty-${idx}`}
                      className="min-h-[58px] sm:min-h-[68px]"
                      style={{
                        backgroundColor: 'color-mix(in srgb, var(--surface-subtle) 45%, transparent)',
                        borderRight: (idx + 1) % 7 !== 0 ? '1px solid var(--border)' : undefined,
                        borderBottom: idx < calendarCells.length - 7 ? '1px solid var(--border)' : undefined,
                      }}
                    />
                  );
                }

                const dayNum = Number(dk.slice(8, 10));
                const list = eventsByDay.get(dk) ?? [];
                const receivedList = list.filter((x) => x.kind === 'received');
                const upcomingList = list.filter((x) => x.kind === 'upcoming');
                const hasReceived = receivedList.length > 0;
                const hasUpcoming = upcomingList.length > 0;
                const dayReceived = receivedList.reduce((s, x) => s + x.amount, 0);
                const dayUpcoming = upcomingList.reduce((s, x) => s + x.amount, 0);
                const isToday = dk === todayKey;
                const isSelected = dk === selectedDay;

                return (
                  <button
                    key={dk}
                    type="button"
                    disabled={list.length === 0}
                    onClick={() => setSelectedDay(isSelected ? '' : dk)}
                    className={`min-h-[58px] sm:min-h-[68px] p-1.5 flex flex-col justify-between text-left transition-colors ${
                      isSelected
                        ? 'cursor-pointer bg-[var(--accent-soft)]'
                        : list.length > 0
                        ? 'cursor-pointer bg-[color-mix(in_srgb,var(--accent-soft)_24%,var(--surface))] hover:bg-[var(--surface-hover)]'
                        : 'cursor-default bg-[var(--surface)]'
                    }`}
                    style={{
                      borderRight: (idx + 1) % 7 !== 0 ? '1px solid var(--border)' : undefined,
                      borderBottom: idx < calendarCells.length - 7 ? '1px solid var(--border)' : undefined,
                      boxShadow: isSelected ? 'inset 0 0 0 1.5px var(--accent)' : undefined,
                    }}
                  >
                    <div className="flex items-center justify-between gap-1 w-full">
                      <span
                        className={`num text-[11.5px] font-semibold inline-flex h-5 w-5 items-center justify-center rounded-full ${
                          isToday ? 'font-bold' : ''
                        }`}
                        style={
                          isToday
                            ? { backgroundColor: 'var(--text)', color: 'var(--bg)' }
                            : { color: list.length > 0 ? 'var(--text)' : 'var(--text-muted)' }
                        }
                      >
                        {dayNum}
                      </span>
                      {list.length > 0 && (
                        <span className="inline-flex items-center gap-0.5">
                          {hasReceived && (
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: 'var(--status-success)' }}
                            />
                          )}
                          {hasUpcoming && (
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: 'var(--accent)' }}
                            />
                          )}
                        </span>
                      )}
                    </div>

                    {list.length > 0 && (
                      <div className="space-y-0.5 min-w-0 w-full">
                        <div className="num text-[10px] font-bold truncate" style={{ color: 'var(--text)' }}>
                          {list.length === 1
                            ? list[0].symbol || '派息'
                            : `${list[0].symbol || '派息'}+${list.length - 1}`}
                        </div>
                        {hasReceived && (
                          <div
                            className="num text-[10px] font-semibold truncate"
                            style={{
                              color: dayReceived < 0 ? 'var(--status-danger)' : 'var(--status-success)',
                            }}
                          >
                            {hasUpcoming ? '实 ' : ''}
                            {privacy ? '•••' : fmtMoney(dayReceived, false, true)}
                          </div>
                        )}
                        {hasUpcoming && (
                          <div
                            className="num text-[10px] font-semibold truncate"
                            style={{
                              color: dayUpcoming < 0 ? 'var(--status-danger)' : 'var(--accent)',
                            }}
                          >
                            {hasReceived ? '预 ' : ''}
                            {privacy ? '•••' : fmtMoney(dayUpcoming, false, true)}
                          </div>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Focused Day Detail Strip */}
          {selectedDay && focusedDayEvents.length > 0 && (
            <div
              className="anim-fade rounded-[var(--radius-card)] p-3 space-y-2"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="flex items-center justify-between text-xs">
                <span className="num font-bold inline-flex items-center gap-1.5">
                  <CalendarDays className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                  {selectedDay} 派息明细 ({focusedDayEvents.length} 笔)
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedDay('')}
                  className="text-[11px] font-semibold cursor-pointer hover:underline"
                  style={{ color: 'var(--text-muted)' }}
                >
                  收起
                </button>
              </div>
              <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                {focusedDayEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="py-2 first:pt-0.5 last:pb-0.5 flex items-center justify-between gap-3"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {ev.symbol && <TickerBadge symbol={ev.symbol} size="xs" />}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {ev.symbol && onSelectSymbol ? (
                            <button
                              type="button"
                              onClick={() => onSelectSymbol(ev.symbol)}
                              className="num text-[13px] font-bold cursor-pointer hover:underline"
                            >
                              {ev.symbol}
                            </button>
                          ) : (
                            <span className="num text-[13px] font-bold">{ev.symbol || '现金股息'}</span>
                          )}
                          <Badge tone={ev.kind === 'received' ? 'success' : 'accent'}>
                            {ev.kind === 'received' ? '已入账' : ev.estimated ? '预估除息' : '即将除息'}
                          </Badge>
                        </div>
                        <div className="text-[11.5px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {ev.subtitle}
                        </div>
                      </div>
                    </div>
                    <span
                      className="num text-[13.5px] font-bold shrink-0"
                      style={{
                        color:
                          ev.amount < 0
                            ? 'var(--status-danger)'
                            : ev.kind === 'received'
                              ? 'var(--status-success)'
                              : 'var(--accent)',
                      }}
                    >
                      {fmtMoney(ev.amount, privacy, true)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Chronological Cashflow Timeline View */
        <div className="space-y-4 max-h-[380px] overflow-y-auto pr-1">
          {timelineGroups.map(([ym, list]) => {
            const receivedItems = list.filter((x) => x.kind === 'received');
            const upcomingItems = list.filter((x) => x.kind === 'upcoming');
            const recSum = receivedItems.reduce((acc, x) => acc + x.amount, 0);
            const upSum = upcomingItems.reduce((acc, x) => acc + x.amount, 0);
            return (
              <div key={ym} className="space-y-2">
                <div
                  className="flex flex-wrap items-center justify-between gap-2 pb-1 text-xs"
                  style={{ borderBottom: '1px solid var(--border)' }}
                >
                  <span className="num font-bold inline-flex items-center gap-1.5">
                    <List className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                    {ym}
                  </span>
                  <span className="num font-semibold inline-flex flex-wrap items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
                    <span>小计</span>
                    {receivedItems.length > 0 && (
                      <span style={{ color: 'var(--status-success)' }}>
                        已入账 {fmtMoney(recSum, privacy, true)}
                      </span>
                    )}
                    {upcomingItems.length > 0 && (
                      <span style={{ color: 'var(--accent)' }}>
                        税前预计 {fmtMoney(upSum, privacy, true)}
                      </span>
                    )}
                    <span style={{ color: 'var(--text-muted)' }}>· {list.length} 笔</span>
                  </span>
                </div>
                <div className="relative pl-5 space-y-1.5">
                  <span
                    aria-hidden="true"
                    className="absolute left-[6px] top-2 bottom-2 w-px"
                    style={{ backgroundColor: 'var(--border-strong)' }}
                  />
                  {list.map((ev) => (
                    <div
                      key={ev.id}
                      className="relative flex items-center justify-between gap-3 py-1.5 px-2.5 rounded-[var(--radius-control)] hover:bg-[var(--surface-hover)] transition-colors"
                    >
                      <span
                        aria-hidden="true"
                        className="absolute -left-[17.5px] top-1/2 -translate-y-1/2 h-2 w-2 rounded-full"
                        style={{
                          backgroundColor: ev.kind === 'received' ? 'var(--status-success)' : 'var(--accent)',
                          boxShadow: '0 0 0 3px var(--surface)',
                        }}
                      />
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="num text-[11.5px] font-medium shrink-0 w-[44px]" style={{ color: 'var(--text-muted)' }}>
                          {ev.date.slice(5)}
                        </span>
                        {ev.symbol && <TickerBadge symbol={ev.symbol} size="xs" />}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {ev.symbol && onSelectSymbol ? (
                              <button
                                type="button"
                                onClick={() => onSelectSymbol(ev.symbol)}
                                className="num text-[13px] font-bold cursor-pointer hover:underline"
                              >
                                {ev.symbol}
                              </button>
                            ) : (
                              <span className="num text-[13px] font-bold">{ev.symbol || '现金分红'}</span>
                            )}
                            <Badge tone={ev.kind === 'received' ? 'success' : 'accent'}>
                              {ev.kind === 'received' ? '已入账' : '预计'}
                            </Badge>
                          </div>
                          <div className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                            {ev.subtitle}
                          </div>
                        </div>
                      </div>
                      <span
                        className="num text-[13.5px] font-bold shrink-0"
                        style={{
                          color:
                            ev.amount < 0
                              ? 'var(--status-danger)'
                              : ev.kind === 'received'
                                ? 'var(--status-success)'
                                : 'var(--accent)',
                        }}
                      >
                        {fmtMoney(ev.amount, privacy, true)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
