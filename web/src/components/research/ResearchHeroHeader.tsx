import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Briefcase,
  Building2,
  CandlestickChart,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Newspaper,
  Search,
  ShieldCheck,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { AggregatedPosition, SymbolDetailResponse } from '../../types/api';
import {
  directionColor,
  fmtCompactMoney,
  fmtCompactNumber,
  fmtMoney,
  fmtPct,
  fmtPrice,
  fmtQty,
} from '../../utils/format';
import type { TradeDraft } from '../drawers/OrderTicketDrawer';
import { CopyAiMarkdownButton } from '../ui/CopyAiMarkdownButton';
import { AnimatedNumber, Badge, Button, DeltaPill, PriceTick } from '../ui/Primitives';
import { SymbolSearchInput } from '../ui/SymbolSearchInput';
import { TickerBadge } from '../ui/TickerBadge';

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
  return fmtCompactNumber(val);
}

interface TabDef {
  value: ResearchSection;
  label: string;
  icon: LucideIcon;
  badge?: string | number;
  badgeTone?: 'accent' | 'neutral';
}

interface ExtendedSessionPill {
  key: 'pre' | 'post' | 'night';
  label: string;
  price: number;
  chg?: number;
}

function resolveHeadlineSessionTag(session?: string, source?: string): { label: string; live: boolean } | null {
  const s = (session || '').toLowerCase();
  const src = source || '';
  if (src.includes('盘前')) return { label: '盘前', live: s === 'pre' };
  if (src.includes('盘后')) return { label: '盘后', live: s === 'post' };
  if (src.includes('夜盘')) return { label: '夜盘', live: s === 'overnight' };
  if (s === 'regular') return { label: '盘中', live: true };
  if (s === 'pre' || s === 'post' || s === 'overnight' || s === 'closed' || s === 'holiday') {
    return { label: '收盘', live: false };
  }
  return null;
}

export const ResearchHeroHeader: React.FC<{
  symbol: string;
  isETF: boolean;
  positions: AggregatedPosition[];
  heldPos?: AggregatedPosition;
  overview?: SymbolDetailResponse;
  marketSession?: string;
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
  onPrefetchSymbol?: (sym: string) => void;
  getPrefetchHandlers?: (sym: string) => {
    onMouseEnter: () => void;
    onMouseLeave: () => void;
    onTouchStart: () => void;
  };
  onOpenTrade: (draft?: TradeDraft) => void;
  newsCount?: number;
  openLotCount?: number;
}> = React.memo(({
  symbol,
  isETF,
  positions,
  heldPos,
  overview,
  marketSession,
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
  onPrefetchSymbol,
  getPrefetchHandlers,
  onOpenTrade,
  newsCount,
  openLotCount,
}) => {
  const navigate = useNavigate();
  const [mobileSwitcherOpen, setMobileSwitcherOpen] = useState(false);
  const [otherSessionsOpen, setOtherSessionsOpen] = useState(false);
  const desktopStripRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const [isDraggingStrip, setIsDraggingStrip] = useState(false);

  const q = overview?.quote;
  const fund = overview?.fund;
  const quickSymbols =
    positions.length > 0 ? positions.map((p) => p.symbol) : ['NVDA', 'AAPL', 'MSFT', 'VOO', 'SCHD'];
  const quickSymbolsKey = quickSymbols.join(',');
  const heldTickerSet = new Set(positions.map((p) => p.symbol.toUpperCase()));

  const updateStripScrollState = useCallback(() => {
    const el = desktopStripRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= 2) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(el.scrollLeft < maxScroll - 2);
  }, []);

  useEffect(() => {
    const el = desktopStripRef.current;
    if (!el) return;
    updateStripScrollState();

    const handleWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      const multiplier = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? el.clientWidth : 1;
      const dy = e.deltaY * multiplier;
      const dx = e.deltaX * multiplier;
      if (Math.abs(dy) > Math.abs(dx) && dy !== 0) {
        e.preventDefault();
        el.scrollLeft += dy;
        updateStripScrollState();
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('resize', updateStripScrollState, { passive: true });

    let resizeRaf = 0;
    const scheduleUpdate = () => {
      if (resizeRaf) return;
      resizeRaf = window.requestAnimationFrame(() => {
        resizeRaf = 0;
        updateStripScrollState();
      });
    };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(scheduleUpdate);
      ro.observe(el);
    }

    return () => {
      el.removeEventListener('wheel', handleWheel);
      window.removeEventListener('resize', updateStripScrollState);
      if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
      ro?.disconnect();
    };
  }, [quickSymbolsKey, updateStripScrollState]);

  useEffect(() => {
    setOtherSessionsOpen(false);
  }, [symbol]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  // Keep the active symbol pill scrolled cleanly into view inside the desktop strip
  useEffect(() => {
    const el = desktopStripRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;
    const buttons = Array.from(el.querySelectorAll<HTMLElement>('button[data-symbol]'));
    const activeBtn = buttons.find((b) => b.dataset.symbol === symbol);
    if (!activeBtn) return;
    const pad = 40;
    const btnLeft = activeBtn.offsetLeft;
    const btnRight = btnLeft + activeBtn.offsetWidth;
    let nextLeft: number | null = null;
    if (btnLeft < el.scrollLeft + pad) {
      nextLeft = Math.max(0, btnLeft - pad);
    } else if (btnRight > el.scrollLeft + el.clientWidth - pad) {
      nextLeft = btnRight - el.clientWidth + pad;
    }
    if (nextLeft !== null) {
      if (typeof el.scrollTo === 'function') {
        el.scrollTo({ left: nextLeft, behavior: 'smooth' });
      } else {
        el.scrollLeft = nextLeft;
      }
      updateStripScrollState();
    }
  }, [symbol, quickSymbolsKey, updateStripScrollState]);

  const scrollStripBy = (direction: -1 | 1) => {
    const el = desktopStripRef.current;
    if (!el) return;
    const step = Math.max(200, Math.round(el.clientWidth * 0.65));
    if (typeof el.scrollBy === 'function') {
      el.scrollBy({ left: direction * step, behavior: 'smooth' });
    } else {
      el.scrollLeft += direction * step;
    }
    updateStripScrollState();
  };

  const handleStripMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = desktopStripRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;

    dragCleanupRef.current?.();
    const startX = e.clientX;
    const startScrollLeft = el.scrollLeft;
    let moved = false;

    const onMouseMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) > 4) {
        moved = true;
        setIsDraggingStrip(true);
      }
      if (moved) {
        ev.preventDefault();
        el.scrollLeft = startScrollLeft - dx;
        updateStripScrollState();
      }
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      dragCleanupRef.current = null;
    };

    const onMouseUp = () => {
      cleanup();
      setIsDraggingStrip(false);
      if (moved) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleStripClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickRef.current = false;
    }
  };

  const canScrollStrip = canScrollLeft || canScrollRight;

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

  const mcapVal = isETF ? fund?.aum : fund?.mcap || fund?.mv;
  const peVal = overview?.valuation?.current ?? (fund?.pe ? Number(fund.pe) : null);
  const divyVal = fund?.divy ? Number(fund.divy) : heldPos?.dividend_yield ?? null;

  const activeSession = (q?.session || marketSession || '').toLowerCase();
  const quoteSource = q?.source || heldPos?.quote_source || '';
  const headlineSessionTag = resolveHeadlineSessionTag(activeSession, quoteSource);

  const duplicatedSessionKey: ExtendedSessionPill['key'] | null = quoteSource.includes('盘前')
    ? 'pre'
    : quoteSource.includes('盘后')
    ? 'post'
    : quoteSource.includes('夜盘')
    ? 'night'
    : null;

  const candidateSessionPills: ExtendedSessionPill[] = [];
  if (q?.post && q.post > 0 && duplicatedSessionKey !== 'post') {
    candidateSessionPills.push({
      key: 'post',
      label: '盘后',
      price: q.post,
      chg: fund?.post_chg !== undefined ? Number(fund.post_chg) : undefined,
    });
  }
  if (q?.pre && q.pre > 0 && duplicatedSessionKey !== 'pre') {
    candidateSessionPills.push({
      key: 'pre',
      label: '盘前',
      price: q.pre,
      chg: fund?.pre_chg !== undefined ? Number(fund.pre_chg) : undefined,
    });
  }
  if (q?.night && q.night > 0 && duplicatedSessionKey !== 'night') {
    candidateSessionPills.push({
      key: 'night',
      label: '夜盘',
      price: q.night,
      chg: fund?.night_chg !== undefined ? Number(fund.night_chg) : undefined,
    });
  }

  const preferredPrimaryKey: ExtendedSessionPill['key'] | null =
    activeSession === 'regular'
      ? null
      : activeSession === 'pre'
      ? 'pre'
      : activeSession === 'post' || activeSession === 'closed' || activeSession === 'holiday'
      ? 'post'
      : activeSession === 'overnight'
      ? 'night'
      : candidateSessionPills[0]?.key ?? null;

  const primaryExtendedPill =
    preferredPrimaryKey !== null
      ? candidateSessionPills.find((p) => p.key === preferredPrimaryKey) ?? null
      : null;
  const secondaryExtendedPills = candidateSessionPills.filter(
    (p) => !primaryExtendedPill || p.key !== primaryExtendedPill.key
  );
  const hasExtendedQuotes = Boolean(primaryExtendedPill || secondaryExtendedPills.length > 0);

  const prevClose = q?.prev_close ?? heldPos?.prev_close ?? null;
  const dayAmt =
    lastPx !== null && prevClose !== null && prevClose > 0 ? lastPx - prevClose : null;
  const signedDayAmtText =
    dayAmt !== null && Number.isFinite(dayAmt)
      ? `${dayAmt > 0 ? '+' : dayAmt < 0 ? '-' : ''}${fmtPrice(Math.abs(dayAmt))}`
      : null;

  const ambientGlow =
    dayPct !== null && dayPct > 0
      ? 'var(--market-up-soft)'
      : dayPct !== null && dayPct < 0
      ? 'var(--market-down-soft)'
      : 'var(--accent-soft)';

  const cnLabel = overview?.quote?.cn_name || heldPos?.cn_name || '';
  const enLabel = overview?.profile?.name || overview?.quote?.name || heldPos?.description || '';
  const companyDisplayName =
    cnLabel && enLabel && cnLabel.toLowerCase() !== enLabel.toLowerCase()
      ? `${cnLabel} · ${enLabel}`
      : cnLabel || enLabel || '';
  const sectorLabel = overview?.profile?.sector || fund?.sector || '';
  const industryLabel = overview?.profile?.industry || fund?.industry || '';

  const headlineStats: Array<{ label: string; value: string }> = [
    ...(mcapVal ? [{ label: isETF ? '基金规模' : '总市值', value: fmtCompactMoney(Number(mcapVal), false) }] : []),
    ...(!isETF && peVal !== null && Number.isFinite(peVal) && peVal > 0
      ? [{ label: 'PE (TTM)', value: `${peVal.toFixed(1)}x` }]
      : isETF && (fund?.style || fund?.style_size)
      ? [
          {
            label: '风格',
            value:
              fund?.style_size && fund?.style_tone
                ? `${fund.style_size}·${fund.style_tone}`
                : String(fund?.style || ''),
          },
        ]
      : []),
    ...(divyVal !== null && Number.isFinite(divyVal) && divyVal > 0
      ? [{ label: '股息率', value: `${divyVal.toFixed(2)}%` }]
      : []),
    ...(heldPos ? [{ label: '持仓市值', value: fmtMoney(heldPos.market_value, privacy) }] : []),
  ];

  const buildSymbolAiBrief = useCallback(() => {
    const lines: string[] = [
      `# ${symbol}${companyDisplayName ? ` (${companyDisplayName})` : ''} 投研速递`,
      `- **现价**: ${fmtPrice(lastPx)}${dayPct !== null ? ` (${fmtPct(dayPct)})` : ''}`,
    ];
    if (mcapVal) lines.push(`- **${isETF ? '基金规模' : '总市值'}**: ${fmtCompactMoney(Number(mcapVal), false)}`);
    if (!isETF && peVal !== null && Number.isFinite(peVal) && peVal > 0) lines.push(`- **PE (TTM)**: ${peVal.toFixed(1)}x`);
    if (divyVal !== null && Number.isFinite(divyVal) && divyVal > 0) lines.push(`- **股息率**: ${divyVal.toFixed(2)}%`);
    if (w52Pct !== null) lines.push(`- **52周区间**: ${fmtPrice(w52L)} – ${fmtPrice(w52H)} (当前分位 ${w52Pct.toFixed(0)}%)`);
    if (overview?.analyst?.avg) {
      lines.push(`- **分析师一致目标价**: ${fmtPrice(overview.analyst.avg)} (高 ${fmtPrice(overview.analyst.high)} / 低 ${fmtPrice(overview.analyst.low)})`);
    }
    if (heldPos) {
      lines.push(
        `- **我的持仓**: ${fmtQty(heldPos.quantity, privacy)} 股 · 市值 ${fmtMoney(heldPos.market_value, privacy)} · 均价 ${fmtPrice(heldPos.avg_cost, privacy)} · 浮盈 ${fmtPct(heldPos.unrealized_pct)}`
      );
    }
    lines.push('', '请基于以上最新数据，为我分析其估值安全边际、核心催化与仓位管理建议。');
    return lines.join('\n');
  }, [symbol, companyDisplayName, lastPx, dayPct, mcapVal, isETF, peVal, divyVal, w52Pct, w52L, w52H, overview?.analyst, heldPos, privacy]);

  return (
    <div className="space-y-2 md:space-y-2.5">
      {/* ================= Mobile Scheme A Compact Header & Quote (< md) ================= */}
      <div className="md:hidden -mx-3" data-testid="mobile-research-header">
        {/* Compact Symbol Bar */}
        <div
          className="px-3 py-1.5 flex items-center justify-between gap-2"
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => navigate('/portfolio')}
              aria-label="返回持仓"
              className="press inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg cursor-pointer"
              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
            <TickerBadge symbol={symbol} isEtf={isETF} size="sm" />
            <div className="min-w-0 flex items-baseline gap-1.5">
              <span className="num text-[15.5px] font-extrabold tracking-tight shrink-0">{symbol}</span>
              {companyDisplayName && (
                <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {companyDisplayName}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {heldPos && (
              <button
                type="button"
                onClick={() => onChangeSection('position')}
                className="press num inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <span>持 {fmtQty(heldPos.quantity, privacy)}股</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileSwitcherOpen((v) => !v)}
              aria-label={mobileSwitcherOpen ? '收起标的切换' : '切换或搜索标的'}
              className="press inline-flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer"
              style={{
                backgroundColor: mobileSwitcherOpen ? 'var(--accent-soft)' : 'var(--surface-subtle)',
                color: mobileSwitcherOpen ? 'var(--accent)' : 'var(--text-secondary)',
                boxShadow: 'inset 0 0 0 1px var(--border)',
              }}
            >
              {mobileSwitcherOpen ? <X className="h-3.5 w-3.5" /> : <Search className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {/* Expandable Mobile Symbol Switcher & Fuzzy Search */}
        {mobileSwitcherOpen && (
          <div
            className="anim-fade px-3 py-2.5 space-y-2"
            style={{ backgroundColor: 'var(--surface)', borderBottom: '1px solid var(--border)' }}
          >
            <SymbolSearchInput
              value={jumpInput}
              onChange={onJumpInputChange}
              onSelect={(sym) => {
                onSelectSymbol(sym);
                setMobileSwitcherOpen(false);
              }}
              positions={positions}
              className="w-full"
              placeholder="搜索代码 / 中文名 / 拼音…"
            />
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar overscroll-x-contain">
              {quickSymbols.map((sym) => {
                const active = sym === symbol;
                return (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => {
                      onSelectSymbol(sym);
                      setMobileSwitcherOpen(false);
                    }}
                    className="press num shrink-0 h-7 rounded-full px-2.5 text-[11.5px] font-semibold cursor-pointer"
                    style={
                      active
                        ? { backgroundColor: 'var(--text)', color: 'var(--bg)' }
                        : {
                            backgroundColor: 'var(--surface-subtle)',
                            color: 'var(--text-secondary)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }
                    }
                  >
                    {sym}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Compact Edge-to-Edge Live Quote Strip */}
        <div
          className="px-3.5 py-2.5 space-y-2"
          style={{
            background: `radial-gradient(110% 145% at 0% 0%, ${ambientGlow}, transparent 62%)`,
            borderBottom: '1px solid var(--border)',
          }}
        >
          <div className="flex items-end justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex items-baseline gap-2 flex-wrap">
                <AnimatedNumber
                  value={lastPx}
                  format={(v) => fmtPrice(v)}
                  className="text-[32px] font-bold tracking-[-0.03em] leading-none"
                />
                {headlineSessionTag && (
                  <span
                    data-testid="headline-session-badge-mobile"
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold leading-none"
                    style={
                      headlineSessionTag.live
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : {
                            backgroundColor: 'var(--surface-subtle)',
                            color: 'var(--text-muted)',
                            boxShadow: 'inset 0 0 0 1px var(--border)',
                          }
                    }
                  >
                    {headlineSessionTag.live && (
                      <span
                        className="h-1.5 w-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: 'var(--status-success)' }}
                        aria-hidden="true"
                      />
                    )}
                    {headlineSessionTag.label}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {signedDayAmtText && (
                  <span
                    className="num inline-flex items-center gap-0.5 text-[13px] font-semibold leading-none"
                    style={{ color: directionColor(dayPct) }}
                  >
                    {dayPct !== null && dayPct > 0 ? (
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    ) : dayPct !== null && dayPct < 0 ? (
                      <ArrowDownRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    ) : null}
                    {signedDayAmtText}
                  </span>
                )}
                <DeltaPill value={dayPct} text={fmtPct(dayPct)} className="px-2 py-0.5 text-[11.5px]" />
              </div>
            </div>

            <div className="text-right shrink-0 space-y-1 text-[11px] num" style={{ color: 'var(--text-secondary)' }}>
              <div>
                {mcapVal ? `${isETF ? '规模' : '市值'} ${fmtCompactMoney(Number(mcapVal), false)}` : isETF ? 'US ETF' : 'US EQUITY'}
                {!isETF && peVal !== null && Number.isFinite(peVal) && peVal > 0 ? ` · PE ${peVal.toFixed(1)}` : ''}
              </div>
              <div>
                {w52Pct !== null ? (
                  <span>
                    52W 区间 <strong style={{ color: 'var(--accent)' }}>{w52Pct.toFixed(0)}%</strong>
                  </span>
                ) : divyVal !== null && Number.isFinite(divyVal) && divyVal > 0 ? (
                  <span>股息率 {divyVal.toFixed(2)}%</span>
                ) : null}
              </div>
            </div>
          </div>

          {hasExtendedQuotes && (
            <div className="flex flex-wrap items-center gap-1.5" data-testid="mobile-extended-sessions">
              {primaryExtendedPill && (
                <span
                  className="num inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] shrink-0"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    boxShadow: 'inset 0 0 0 1px var(--border)',
                    color: 'var(--text-muted)',
                  }}
                >
                  {primaryExtendedPill.label}{' '}
                  <strong style={{ color: 'var(--text)' }}>{fmtPrice(primaryExtendedPill.price)}</strong>
                  {primaryExtendedPill.chg !== undefined && Number.isFinite(primaryExtendedPill.chg) && (
                    <span style={{ color: directionColor(primaryExtendedPill.chg) }}>
                      {fmtPct(primaryExtendedPill.chg)}
                    </span>
                  )}
                </span>
              )}
              {otherSessionsOpen &&
                secondaryExtendedPills.map((pill) => (
                  <span
                    key={pill.key}
                    className="num inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] shrink-0 anim-fade"
                    style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
                  >
                    {pill.label} <strong style={{ color: 'var(--text-secondary)' }}>{fmtPrice(pill.price)}</strong>
                    {pill.chg !== undefined && Number.isFinite(pill.chg) && (
                      <span style={{ color: directionColor(pill.chg) }}>{fmtPct(pill.chg)}</span>
                    )}
                  </span>
                ))}
              {secondaryExtendedPills.length > 0 && (
                <button
                  type="button"
                  onClick={() => setOtherSessionsOpen((v) => !v)}
                  aria-expanded={otherSessionsOpen}
                  className="press inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10.5px] font-medium cursor-pointer shrink-0"
                  style={{
                    backgroundColor: 'transparent',
                    color: 'var(--text-muted)',
                    boxShadow: 'inset 0 0 0 1px var(--border)',
                  }}
                >
                  <span>{otherSessionsOpen ? '收起' : '其他时段'}</span>
                  {otherSessionsOpen ? (
                    <ChevronUp className="h-3 w-3 shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                  )}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ================= Desktop Row 1: Quick Watch/Holding Ticker Strip + Instant Fuzzy Search ================= */}
      <div className="hidden md:flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="relative flex-1 min-w-0 flex items-center" data-testid="desktop-symbol-strip-wrap">
          {canScrollLeft && (
            <div
              className="pointer-events-none absolute left-0 top-0 bottom-0 z-10 flex items-center pr-5"
              style={{ background: 'linear-gradient(to right, var(--bg) 55%, transparent)' }}
            >
              <button
                type="button"
                onClick={() => scrollStripBy(-1)}
                aria-label="向左滑动标的"
                title="向左滑动"
                className="pointer-events-auto press inline-flex h-7 w-7 items-center justify-center rounded-full cursor-pointer transition-colors bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text)]"
                style={{
                  boxShadow: 'inset 0 0 0 1px var(--border-strong), var(--shadow-card)',
                }}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}

          <div
            ref={desktopStripRef}
            data-testid="desktop-symbol-strip"
            onScroll={updateStripScrollState}
            onMouseDown={handleStripMouseDown}
            onClickCapture={handleStripClickCapture}
            className={`flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar overscroll-x-contain px-0.5 py-0.5 select-none ${
              isDraggingStrip ? 'cursor-grabbing' : canScrollStrip ? 'cursor-grab' : ''
            }`}
          >
            {quickSymbols.map((sym) => {
              const active = sym === symbol;
              const isHeld = heldTickerSet.has(sym.toUpperCase());
              return (
                <button
                  key={sym}
                  type="button"
                  data-symbol={sym}
                  {...(!active && getPrefetchHandlers
                    ? getPrefetchHandlers(sym)
                    : !active && onPrefetchSymbol
                    ? {
                        onMouseEnter: () => onPrefetchSymbol(sym),
                        onTouchStart: () => onPrefetchSymbol(sym),
                      }
                    : {})}
                  onClick={() => onSelectSymbol(sym)}
                  style={{
                    boxShadow: active ? 'var(--shadow-control)' : 'inset 0 0 0 1px var(--border)',
                  }}
                  className={`press num inline-flex items-center gap-1.5 h-8 rounded-full px-3.5 text-[12.5px] font-semibold shrink-0 transition-all ${
                    active
                      ? 'bg-[var(--cta-bg)] text-[var(--cta-text)] hover:opacity-90'
                      : 'bg-[var(--surface)] text-[var(--text-secondary)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)]'
                  } ${isDraggingStrip ? 'cursor-grabbing' : 'cursor-pointer'}`}
                >
                  {isHeld && (
                    <span
                      className="h-1.5 w-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: 'var(--accent)' }}
                    />
                  )}
                  <span>{sym}</span>
                </button>
              );
            })}
          </div>

          {canScrollRight && (
            <div
              className="pointer-events-none absolute right-0 top-0 bottom-0 z-10 flex items-center pl-5"
              style={{ background: 'linear-gradient(to left, var(--bg) 55%, transparent)' }}
            >
              <button
                type="button"
                onClick={() => scrollStripBy(1)}
                aria-label="向右滑动标的"
                title="向右滑动"
                className="pointer-events-auto press inline-flex h-7 w-7 items-center justify-center rounded-full cursor-pointer transition-colors bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text)]"
                style={{
                  boxShadow: 'inset 0 0 0 1px var(--border-strong), var(--shadow-card)',
                }}
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        <SymbolSearchInput
          value={jumpInput}
          onChange={onJumpInputChange}
          onSelect={onSelectSymbol}
          positions={positions}
          alignRight
          className="w-full sm:w-72 shrink-0"
          placeholder="搜索代码 / 中文名 / 拼音（如 爱奇艺）…"
        />
      </div>

      {/* Row 2: Compact Directional Stock Hero (Desktop >= md, Meridian Editorial Chrome) */}
      <section
        className="hidden md:block hero-surface"
        style={{
          background: `radial-gradient(95% 130% at 0% 0%, ${ambientGlow}, transparent 54%), linear-gradient(180deg, var(--surface-raised), var(--surface))`,
        }}
      >
        <div className="px-5 py-3 space-y-2">
          {/* Sub-row A: Ticker Identity, Badges & Trade Action Cluster */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 flex items-center gap-3 flex-wrap">
              <TickerBadge symbol={symbol} isEtf={isETF} size="md" />
              <div className="min-w-0 flex items-baseline gap-2 flex-wrap">
                <h1 className="num text-[22px] sm:text-[24px] font-extrabold tracking-[-0.03em] leading-none">
                  {symbol}
                </h1>
                {companyDisplayName && (
                  <span className="text-[13px] font-medium truncate max-w-[260px] lg:max-w-sm" style={{ color: 'var(--text-secondary)' }}>
                    {companyDisplayName}
                  </span>
                )}
                {sectorLabel && (
                  <span className="hidden lg:inline text-xs" style={{ color: 'var(--text-muted)' }}>
                    · {sectorLabel}
                    {industryLabel && industryLabel !== sectorLabel ? ` / ${industryLabel}` : ''}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <Badge tone={isETF ? 'accent' : 'neutral'}>{isETF ? 'US ETF' : 'US EQUITY'}</Badge>
                {fund?.is_htb ? (
                  <Badge tone="warning">HTB {fund.htb_rate || 0}%</Badge>
                ) : fund?.is_shortable !== undefined ? (
                  <Badge tone={fund.is_shortable ? 'success' : 'neutral'} className="hidden xl:inline-flex">
                    {fund.is_shortable ? '可融券' : '不可融券'}
                  </Badge>
                ) : null}
                {heldPos && (
                  <button
                    type="button"
                    onClick={() => onChangeSection('position')}
                    title="查看我的持仓与 HIFO 税批明细"
                    className="press inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="num">
                      持仓 {fmtQty(heldPos.quantity, privacy)} 股
                      {heldPos.unrealized_pct !== null && heldPos.unrealized_pct !== undefined
                        ? ` · ${fmtPct(heldPos.unrealized_pct)}`
                        : ''}
                    </span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <CopyAiMarkdownButton compact label="复制给 AI" buildMarkdown={buildSymbolAiBrief} />
              {canTrade && (
                <>
                  <Button
                    variant="market-buy"
                    size="sm"
                    className="h-8 px-3.5 text-[12.5px]"
                    onClick={() => onOpenTrade({ symbol, side: 'BUY', price: lastPx ?? undefined })}
                  >
                    买入
                  </Button>
                  <Button
                    variant="market-sell"
                    size="sm"
                    className="h-8 px-3.5 text-[12.5px]"
                    onClick={() => onOpenTrade({ symbol, side: 'SELL', price: lastPx ?? undefined })}
                  >
                    卖出
                  </Button>
                </>
              )}
            </div>
          </div>

          {/* Sub-row B: Crisp Live Price + Colored Delta + Extended Hours + Right Hairline Stats & 52W Gauge */}
          <div
            className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 pt-2"
            style={{ borderTop: '1px solid var(--border)' }}
          >
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5">
              <PriceTick value={lastPx} className="num text-[32px] sm:text-[36px] font-bold tracking-[-0.03em] leading-none">
                <AnimatedNumber value={lastPx} format={(v) => fmtPrice(v)} />
              </PriceTick>
              {headlineSessionTag && (
                <span
                  data-testid="headline-session-badge-desktop"
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold leading-none"
                  style={
                    headlineSessionTag.live
                      ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                      : {
                          backgroundColor: 'var(--surface-subtle)',
                          color: 'var(--text-muted)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }
                  }
                >
                  {headlineSessionTag.live && (
                    <span
                      className="h-1.5 w-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: 'var(--status-success)' }}
                      aria-hidden="true"
                    />
                  )}
                  {headlineSessionTag.label}
                </span>
              )}

              <div className="inline-flex items-center gap-1.5 flex-wrap">
                {signedDayAmtText && (
                  <span
                    className="num inline-flex items-center gap-0.5 text-[14.5px] font-semibold leading-none"
                    style={{ color: directionColor(dayPct) }}
                  >
                    {dayPct !== null && dayPct > 0 ? (
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    ) : dayPct !== null && dayPct < 0 ? (
                      <ArrowDownRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    ) : null}
                    {signedDayAmtText}
                  </span>
                )}
                <DeltaPill
                  value={dayPct}
                  text={fmtPct(dayPct)}
                  className="px-2 py-0.5 text-[12px]"
                />
              </div>

              {/* Extended Hours Strip inline on desktop */}
              {hasExtendedQuotes && (
                <div className="flex flex-wrap items-center gap-1.5" data-testid="desktop-extended-sessions">
                  {primaryExtendedPill && (
                    <span
                      className="num inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] shrink-0"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <span>{primaryExtendedPill.label}</span>
                      <strong className="font-semibold" style={{ color: 'var(--text)' }}>
                        {fmtPrice(primaryExtendedPill.price)}
                      </strong>
                      {primaryExtendedPill.chg !== undefined && Number.isFinite(primaryExtendedPill.chg) && (
                        <span className="font-semibold" style={{ color: directionColor(primaryExtendedPill.chg) }}>
                          {fmtPct(primaryExtendedPill.chg)}
                        </span>
                      )}
                    </span>
                  )}
                  {otherSessionsOpen &&
                    secondaryExtendedPills.map((pill) => (
                      <span
                        key={pill.key}
                        className="num inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] shrink-0 anim-fade"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        <span>{pill.label}</span>
                        <strong className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                          {fmtPrice(pill.price)}
                        </strong>
                        {pill.chg !== undefined && Number.isFinite(pill.chg) && (
                          <span className="font-semibold" style={{ color: directionColor(pill.chg) }}>
                            {fmtPct(pill.chg)}
                          </span>
                        )}
                      </span>
                    ))}
                  {secondaryExtendedPills.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setOtherSessionsOpen((v) => !v)}
                      aria-expanded={otherSessionsOpen}
                      className="press inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium cursor-pointer shrink-0"
                      style={{
                        backgroundColor: 'transparent',
                        color: 'var(--text-muted)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      <span>{otherSessionsOpen ? '收起' : '其他时段'}</span>
                      {otherSessionsOpen ? (
                        <ChevronUp className="h-3 w-3 shrink-0" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Right cluster on desktop: De-cardified Hairline Stats + Compact 52W Gauge */}
            <div className="hidden sm:flex items-center gap-3 lg:justify-end shrink-0">
              {headlineStats.length > 0 && (
                <div className="flex items-center">
                  {headlineStats.map((st, idx) => (
                    <div
                      key={st.label}
                      className="px-3 py-0.5 min-w-[78px]"
                      style={{ borderLeft: idx > 0 ? '1px solid var(--border)' : undefined }}
                    >
                      <div className="text-[10.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        {st.label}
                      </div>
                      <div className="num text-[13px] font-semibold mt-0.5 truncate">{st.value}</div>
                    </div>
                  ))}
                </div>
              )}

              {w52Pct !== null && (
                <div
                  className="w-40 pl-3 py-0.5 shrink-0"
                  style={{ borderLeft: '1px solid var(--border)' }}
                >
                  <div className="flex justify-between num text-[10.5px] mb-1.5" style={{ color: 'var(--text-muted)' }}>
                    <span>52W {fmtPrice(w52L)}</span>
                    <span>{fmtPrice(w52H)}</span>
                  </div>
                  <div className="h-1.5 rounded-full relative" style={{ backgroundColor: 'var(--surface-inset)' }}>
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${w52Pct}%`, backgroundColor: 'var(--accent)' }}
                    />
                    <span
                      className="absolute top-1/2 -translate-y-1/2 h-2.5 w-2.5 rounded-full shadow-sm"
                      style={{
                        left: `calc(${w52Pct}% - 5px)`,
                        backgroundColor: 'var(--text)',
                        border: '2px solid var(--surface-raised)',
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Row 3: Responsive Architectural Underline Tabs (Mobile & Desktop unified Meridian hairline) */}
      <div
        role="tablist"
        aria-label="个股视图切换"
        className="sticky top-[calc(var(--topbar-h)+env(safe-area-inset-top))] md:static z-20 -mx-3 md:mx-0 px-3 md:px-0 py-0 flex items-center gap-1 md:gap-2 overflow-x-auto no-scrollbar glass-topbar md:!bg-transparent md:!backdrop-blur-none border-b border-[var(--border)]"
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
              tabIndex={active ? 0 : -1}
              data-research-tab={t.value}
              onClick={() => onChangeSection(t.value)}
              onKeyDown={(e) => {
                const idx = tabs.findIndex((item) => item.value === t.value);
                let nextIdx = -1;
                if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
                else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
                else if (e.key === 'Home') nextIdx = 0;
                else if (e.key === 'End') nextIdx = tabs.length - 1;
                if (nextIdx >= 0) {
                  e.preventDefault();
                  const nextTab = tabs[nextIdx];
                  onChangeSection(nextTab.value);
                  const container = e.currentTarget.parentElement;
                  const target = container?.querySelector<HTMLButtonElement>(
                    `[data-research-tab="${nextTab.value}"]`
                  );
                  target?.focus();
                }
              }}
              className="research-tab-btn press relative inline-flex items-center gap-1.5 h-9 px-2.5 md:px-3.5 md:rounded-full text-[12.5px] md:text-[13px] font-semibold whitespace-nowrap cursor-pointer transition-colors"
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{t.label}</span>
              {t.badge !== undefined && (
                <span
                  className="num rounded-full px-1.5 text-[10px] md:text-[10.5px] font-bold leading-[16px] md:leading-[17px]"
                  style={
                    active
                      ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                      : t.badgeTone === 'accent'
                      ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                      : { backgroundColor: 'var(--surface-hover)', color: 'var(--text-muted)' }
                  }
                >
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
});
