import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { QueryClientContext } from '@tanstack/react-query';
import {
  Activity,
  Bot,
  Briefcase,
  CandlestickChart,
  Check,
  ChevronsLeft,
  ChevronsRight,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FlaskConical,
  LayoutGrid,
  LogIn,
  LogOut,
  Moon,
  MoreHorizontal,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  Wallet,
  WifiOff,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { PulseItem, SessionInfo, StateResponse } from '../../types/api';
import { usePreferences } from '../../context/PreferencesContext';
import { useWorkspaceLayout, type PageKey } from '../../context/WorkspaceLayoutContext';
import { useLivePulseStore } from '../../hooks/useLiveStream';
import { directionColor, fmtCompactMoney, fmtPct } from '../../utils/format';
import { isValidTickerSyntax } from '../../utils/fuzzySearch';
import {
  cancelHoverPrefetch,
  prefetchRouteWithData,
  scheduleHoverPrefetch,
  type RoutePrefetchContext,
} from '../../utils/routePrefetch';
import { BrandMark } from '../ui/BrandMark';
import { CopyAiMarkdownButton } from '../ui/CopyAiMarkdownButton';
import { Drawer, PriceTick, SelectPopover, type SelectOption } from '../ui/Primitives';

const NAV_ICON_MAP: Record<PageKey, LucideIcon> = {
  cockpit: Activity,
  portfolio: Briefcase,
  research: CandlestickChart,
  ledger: FileSpreadsheet,
  radar: Radar,
};

const MOBILE_DOCK_MAX = 4;

const IS_APPLE_PLATFORM =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const PALETTE_SHORTCUT_LABEL = IS_APPLE_PLATFORM ? '⌘K' : 'Ctrl K';

const sideItemCls = (active: boolean, collapsed: boolean) =>
  `group relative flex items-center gap-3 rounded-[10px] h-9.5 text-[13px] font-medium transition-colors ${
    collapsed ? 'justify-center px-0' : 'px-3'
  } ${
    active
      ? 'bg-[var(--surface)] text-[var(--text)] font-semibold'
      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
  }`;

const NAV_SHORTCUT_MAP: Record<PageKey, string> = {
  cockpit: 'G C',
  portfolio: 'G P',
  research: 'G R',
  ledger: 'G L',
  radar: 'G D',
};

const sideItemStyle = (active: boolean): React.CSSProperties | undefined =>
  active
    ? {
        boxShadow: 'inset 0 0 0 1px var(--border), var(--shadow-control)',
      }
    : undefined;

const INDEX_PRICE_FMT = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const DesktopMarketPulseStrip: React.FC<{
  overridePulse?: PulseItem[] | null;
  fallbackPulse?: PulseItem[];
  onNavigateSymbol: (sym: string) => void;
}> = React.memo(({ overridePulse, fallbackPulse, onNavigateSymbol }) => {
  const storePulse = useLivePulseStore();
  const pulseItems = overridePulse ?? storePulse ?? fallbackPulse ?? [];
  if (pulseItems.length === 0) return null;
  return (
    <div className="hidden lg:flex items-center min-w-0 overflow-x-auto no-scrollbar">
      {pulseItems.map((pt, idx) => {
        const hideOnCompactDesktop = idx >= 3;
        const symUpper = (pt.symbol || '').trim().toUpperCase();
        const clickable = isValidTickerSyntax(symUpper);
        const inner = (
          <>
            <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>
              {pt.label || pt.symbol}
            </span>
            <PriceTick value={pt.price} className="num font-medium">
              {INDEX_PRICE_FMT.format(pt.price)}
            </PriceTick>
            <span className="num font-semibold" style={{ color: directionColor(pt.change_pct) }}>
              {fmtPct(pt.change_pct)}
            </span>
          </>
        );
        const wrapCls = `${hideOnCompactDesktop ? 'hidden 2xl:flex' : 'flex'} items-center gap-1.5 px-2.5 h-6 text-[11.5px] shrink-0`;
        const wrapStyle = { borderLeft: idx > 0 ? '1px solid var(--border)' : undefined };
        return clickable ? (
          <button
            key={pt.symbol}
            type="button"
            onClick={() => onNavigateSymbol(symUpper)}
            title={`查看 ${pt.label || symUpper} 深度投研`}
            className={`${wrapCls} rounded-md cursor-pointer transition-colors hover:bg-[var(--surface-hover)]`}
            style={wrapStyle}
          >
            {inner}
          </button>
        ) : (
          <div key={pt.symbol} className={wrapCls} style={wrapStyle}>
            {inner}
          </div>
        );
      })}
    </div>
  );
});
DesktopMarketPulseStrip.displayName = 'DesktopMarketPulseStrip';

const MobileMarketPulseStrip: React.FC<{
  overridePulse?: PulseItem[] | null;
  fallbackPulse?: PulseItem[];
}> = React.memo(({ overridePulse, fallbackPulse }) => {
  const storePulse = useLivePulseStore();
  const pulseItems = overridePulse ?? storePulse ?? fallbackPulse ?? [];
  if (pulseItems.length === 0) return null;
  return (
    <div
      className="lg:hidden flex items-center gap-3.5 overflow-x-auto no-scrollbar h-6 px-3.5 pr-6 pb-0.5"
      style={{
        WebkitMaskImage: 'linear-gradient(to right, #000 calc(100% - 20px), transparent)',
        maskImage: 'linear-gradient(to right, #000 calc(100% - 20px), transparent)',
      }}
    >
      {pulseItems.map((pt) => (
        <div key={pt.symbol} className="flex items-center gap-1.5 text-[11px] shrink-0">
          <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>
            {pt.label || pt.symbol}
          </span>
          <span className="num font-medium">{INDEX_PRICE_FMT.format(pt.price)}</span>
          <span className="num font-semibold" style={{ color: directionColor(pt.change_pct) }}>
            {fmtPct(pt.change_pct)}
          </span>
        </div>
      ))}
    </div>
  );
});
MobileMarketPulseStrip.displayName = 'MobileMarketPulseStrip';

const SideLink: React.FC<{
  to: string;
  active: boolean;
  collapsed: boolean;
  icon: LucideIcon;
  label: string;
  shortcut?: string;
  prefetchCtx: RoutePrefetchContext | null;
}> = React.memo(({ to, active, collapsed, icon: Icon, label, shortcut, prefetchCtx }) => (
  <NavLink
    to={to}
    aria-label={collapsed ? label : undefined}
    aria-current={active ? 'page' : undefined}
    title={collapsed ? (shortcut ? `${label} (${shortcut})` : label) : shortcut ? `${label} · 快捷键 ${shortcut}` : undefined}
    style={sideItemStyle(active)}
    className={sideItemCls(active, collapsed)}
    onMouseEnter={() => scheduleHoverPrefetch(to, prefetchCtx)}
    onMouseLeave={() => cancelHoverPrefetch(to)}
    onFocus={() => prefetchRouteWithData(to, prefetchCtx)}
  >
    {active && (
      <span
        aria-hidden="true"
        className={`absolute left-0 rounded-r-full ${collapsed ? 'top-2.5 bottom-2.5 w-[2.5px]' : 'top-2 bottom-2 w-[2.5px]'}`}
        style={{ backgroundColor: 'var(--accent)' }}
      />
    )}
    <Icon className="h-[17px] w-[17px] shrink-0 transition-colors" style={{ color: active ? 'var(--accent)' : undefined }} />
    {!collapsed && <span className="truncate flex-1">{label}</span>}
  </NavLink>
));
SideLink.displayName = 'SideLink';

const ToolIcon: React.FC<{
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  color?: string;
  disabled?: boolean;
}> = React.memo(({ label, onClick, children, color, disabled }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    title={label}
    aria-label={label}
    className="press inline-flex h-9 w-9 items-center justify-center rounded-xl cursor-pointer hover:bg-[var(--surface-hover)] disabled:opacity-40"
    style={{ color: color ?? 'var(--text-secondary)' }}
  >
    {children}
  </button>
));
ToolIcon.displayName = 'ToolIcon';

export const WorkstationShell: React.FC<{
  session?: SessionInfo;
  state?: StateResponse;
  livePulse?: PulseItem[] | null;
  sseConnected: boolean;
  isDemo: boolean;
  isBootstrapping?: boolean;
  isRefreshing?: boolean;
  offlineBanner?: boolean;
  onRetryConnect?: () => void;
  syncing: boolean;
  onSync: () => void;
  onOpenPalette: () => void;
  onOpenTrade: () => void;
  onLogout: () => void;
  children: React.ReactNode;
}> = ({
  session,
  state,
  livePulse,
  sseConnected,
  isDemo,
  isBootstrapping = false,
  isRefreshing = false,
  offlineBanner = false,
  onRetryConnect,
  syncing,
  onSync,
  onOpenPalette,
  onOpenTrade,
  onLogout,
  children,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useContext(QueryClientContext);
  const {
    privacy,
    togglePrivacy,
    setTheme,
    cycleTheme,
    resolvedTheme,
    accountScope,
    setAccountScope,
    sidebarCollapsed,
    setSidebarCollapsed,
    curveRange,
    benchmark,
    ledgerMethod,
  } = usePreferences();
  const { layout, editMode, toggleEditMode, openFeatureManager, updateAppearance } = useWorkspaceLayout();
  const asideRef = useRef<HTMLElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setMoreOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!moreOpen || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onMatch = () => {
      if (mq.matches) setMoreOpen(false);
    };
    onMatch();
    mq.addEventListener?.('change', onMatch);
    return () => mq.removeEventListener?.('change', onMatch);
  }, [moreOpen]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  const marketLabel = state?.status?.market_label || 'US Markets';
  const sessionKey = state?.status?.market_session || 'closed';
  const canTrade = Boolean(state?.status?.trading?.can_trade);
  const topHoldingSym = state?.portfolio?.positions?.[0]?.symbol || 'NVDA';
  const handleNavigatePulseSymbol = useMemo(
    () => (symUpper: string) => navigate(`/research/${encodeURIComponent(symUpper)}`),
    [navigate]
  );

  const hasState = Boolean(state);
  const prefetchCtx = useMemo<RoutePrefetchContext | null>(
    () =>
      qc
        ? {
            qc,
            enabled: hasState,
            isDemo,
            accountScope,
            curveRange,
            benchmark,
            ledgerMethod,
            canTrade: !isDemo && canTrade,
            defaultSymbol: topHoldingSym,
          }
        : null,
    [qc, hasState, accountScope, curveRange, benchmark, ledgerMethod, isDemo, canTrade, topHoldingSym]
  );

  const acctOptions = useMemo(
    () => state?.portfolio?.account_details ?? [],
    [state?.portfolio?.account_details]
  );
  const fallbackAccounts = useMemo(
    () => state?.portfolio?.accounts ?? [],
    [state?.portfolio?.accounts]
  );
  const activeNavItems = layout.features.navItems.filter((n) => n.enabled);
  const dockItems = activeNavItems.slice(0, MOBILE_DOCK_MAX);
  const overflowItems = activeNavItems.slice(MOBILE_DOCK_MAX);
  const topBar = layout.features.topBar;
  const sidebarW = Math.max(200, Math.min(300, layout.appearance.sidebarWidth));
  const showTrade = topBar.showQuickTrade && !isDemo && canTrade;

  const isCockpitRoute =
    location.pathname === '/' ||
    location.pathname === '/overview' ||
    location.pathname.startsWith('/cockpit');

  const showMobileTopbar = isCockpitRoute;

  const isCustomizableRoute =
    !location.pathname.startsWith('/settings') &&
    !location.pathname.startsWith('/lab') &&
    !location.pathname.startsWith('/ai') &&
    location.pathname !== '/login';

  const mobileRouteTitle = location.pathname.startsWith('/portfolio')
    ? '持仓'
    : location.pathname.startsWith('/research')
    ? '投研'
    : location.pathname.startsWith('/ledger')
    ? '账本'
    : location.pathname.startsWith('/radar')
    ? '雷达'
    : location.pathname.startsWith('/lab')
    ? '实验室'
    : location.pathname.startsWith('/ai')
    ? 'AI 接口'
    : location.pathname.startsWith('/settings')
    ? '设置'
    : '驾驶舱';

  const hideMobileTickerStrip =
    location.pathname.startsWith('/portfolio') || location.pathname.startsWith('/research');

  const canvasMaxWClass =
    layout.appearance.canvasWidth === 'full'
      ? 'max-w-none'
      : layout.appearance.canvasWidth === 'standard'
      ? 'max-w-[1360px]'
      : 'max-w-[1760px]';

  const sessionTone =
    sessionKey === 'regular'
      ? { bg: 'var(--status-success-soft)', color: 'var(--status-success)' }
      : sessionKey === 'pre' || sessionKey === 'post' || sessionKey === 'overnight'
      ? { bg: 'var(--status-info-soft)', color: 'var(--status-info)' }
      : { bg: 'var(--surface-subtle)', color: 'var(--text-muted)' };

  const navTarget = (id: PageKey, to: string) =>
    id === 'research' ? `/research/${encodeURIComponent(topHoldingSym)}` : to;
  const navActive = (id: PageKey, to: string) =>
    id === 'research' ? location.pathname.startsWith('/research') : location.pathname.startsWith(to);
  const overflowActive =
    overflowItems.some((i) => navActive(i.id, i.to)) ||
    location.pathname.startsWith('/lab') ||
    location.pathname.startsWith('/ai') ||
    location.pathname.startsWith('/settings');

  const startSidebarResize = (e: React.PointerEvent) => {
    if (sidebarCollapsed) return;
    e.preventDefault();
    resizeCleanupRef.current?.();
    const startX = e.clientX;
    const startW = sidebarW;
    let latestW = startW;
    const asideEl = asideRef.current;
    if (asideEl) {
      asideEl.style.transition = 'none';
    }
    const onMove = (ev: PointerEvent) => {
      latestW = Math.max(200, Math.min(300, Math.round(startW + (ev.clientX - startX))));
      if (asideEl) {
        asideEl.style.width = `${latestW}px`;
      }
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (asideEl) {
        asideEl.style.transition = '';
      }
      resizeCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      updateAppearance({ sidebarWidth: latestW });
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const accountOptions = useMemo<Array<SelectOption<string>>>(() => {
    const count = acctOptions.length || fallbackAccounts.length || 1;
    const opts: Array<SelectOption<string>> = [
      {
        value: 'ALL',
        label: `全部账户 (${count})`,
        description:
          state?.portfolio?.total_assets != null
            ? `合计 ${fmtCompactMoney(state.portfolio.total_assets, privacy)}`
            : '合并全券商视角',
      },
    ];
    if (acctOptions.length > 0) {
      for (const a of acctOptions) {
        opts.push({
          value: a.account_label,
          label: a.account_label,
          badge: a.capabilities?.fractional_shares ? '碎股' : (a.broker || 'schwab').toUpperCase(),
          badgeTone: a.broker === 'ibkr' ? 'info' : 'neutral',
          description: `净值 ${fmtCompactMoney(a.liquidation_value, privacy)} · 现金 ${fmtCompactMoney(a.cash, privacy)}`,
        });
      }
    } else {
      for (const name of fallbackAccounts) {
        opts.push({ value: name, label: name });
      }
    }
    return opts;
  }, [acctOptions, fallbackAccounts, state?.portfolio?.total_assets, privacy]);

  const accountSelect = (cls: string, fullWidth = false) => (
    <SelectPopover
      ariaLabel="全局账户范围"
      value={accountScope}
      onChange={setAccountScope}
      options={accountOptions}
      leadingIcon={<Wallet className="h-3.5 w-3.5" />}
      align="right"
      fullWidth={fullWidth}
      popoverMinWidth={240}
      className={cls}
    />
  );

  return (
    <div
      data-mobile-topbar={showMobileTopbar ? 'visible' : 'hidden'}
      data-mobile-pulse={
        showMobileTopbar &&
        topBar.showMarketIndices &&
        !hideMobileTickerStrip &&
        ((livePulse ?? state?.pulse)?.length ?? 0) > 0
          ? 'visible'
          : 'hidden'
      }
      className="min-h-dvh flex flex-col md:flex-row"
      style={{ color: 'var(--text)' }}
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[90] focus:px-3 focus:py-2 focus:rounded-xl focus:text-xs focus:font-semibold"
        style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-text)' }}
      >
        跳至主内容
      </a>
      {/* ================= Desktop Sidebar ================= */}
      <aside
        ref={asideRef}
        className="hidden md:flex flex-col shrink-0 sticky top-0 h-dvh z-30 transition-[width] duration-200"
        style={{
          width: sidebarCollapsed ? '66px' : `${sidebarW}px`,
          backgroundColor: 'color-mix(in srgb, var(--surface) 64%, var(--bg))',
          borderRight: '1px solid var(--border)',
        }}
      >
        <div className={`h-[var(--topbar-h)] flex items-center ${sidebarCollapsed ? 'justify-center' : 'justify-between pl-4 pr-2.5'}`}>
          {!sidebarCollapsed ? (
            <button
              type="button"
              onClick={() => navigate('/cockpit')}
              className="flex items-center gap-2.5 cursor-pointer min-w-0 text-left"
            >
              <BrandMark size={28} />
              <div className="min-w-0 leading-none">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[15.5px] font-bold tracking-[-0.02em]">Folio</span>
                  <span className="font-editorial italic text-[13px]" style={{ color: 'var(--accent)' }}>
                    Meridian
                  </span>
                </div>
              </div>
            </button>
          ) : (
            <button type="button" onClick={() => navigate('/cockpit')} className="cursor-pointer" aria-label="Folio 首页">
              <BrandMark size={28} />
            </button>
          )}
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(true)}
              title="收起导航栏"
              aria-label="收起导航栏"
              className="rounded-lg p-1.5 hover:bg-[var(--surface-hover)] cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <ChevronsLeft className="h-4 w-4" />
            </button>
          )}
        </div>

        <nav aria-label="主导航" className="flex-1 px-3 pt-2 pb-3 space-y-0.5 overflow-y-auto no-scrollbar">
          {!sidebarCollapsed && <div className="eyebrow px-3 pt-1.5 pb-2">财富工作台</div>}
          {activeNavItems.map((item) => (
            <SideLink
              key={item.id}
              to={navTarget(item.id, item.to)}
              active={navActive(item.id, item.to)}
              collapsed={sidebarCollapsed}
              icon={NAV_ICON_MAP[item.id] ?? Activity}
              label={item.label}
              shortcut={NAV_SHORTCUT_MAP[item.id]}
              prefetchCtx={prefetchCtx}
            />
          ))}
          {!sidebarCollapsed && <div className="eyebrow px-3 pt-5 pb-2">策略与系统</div>}
          {sidebarCollapsed && (
            <div className="my-3 mx-2" style={{ borderTop: '1px solid var(--border)' }} />
          )}
          <SideLink
            to="/lab"
            active={location.pathname.startsWith('/lab')}
            collapsed={sidebarCollapsed}
            icon={FlaskConical}
            label="策略实验室"
            shortcut="G B"
            prefetchCtx={prefetchCtx}
          />
          <SideLink
            to="/ai"
            active={location.pathname.startsWith('/ai')}
            collapsed={sidebarCollapsed}
            icon={Bot}
            label="AI 与 MCP"
            prefetchCtx={prefetchCtx}
          />
          <SideLink
            to="/settings"
            active={location.pathname.startsWith('/settings')}
            collapsed={sidebarCollapsed}
            icon={Settings}
            label="系统设置"
            shortcut="G S"
            prefetchCtx={prefetchCtx}
          />
        </nav>

        <div className="p-3 space-y-2">
          {!sidebarCollapsed && (
            <CopyAiMarkdownButton
              compact
              label="复制持仓给 AI"
              className="w-full justify-center"
            />
          )}
          <div
            className={`rounded-[12px] p-1 flex items-center gap-1 ${sidebarCollapsed ? 'flex-col' : 'justify-between'}`}
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            {sidebarCollapsed ? (
              <>
                <ToolIcon label={privacy ? '显示金额' : '隐藏金额'} onClick={togglePrivacy} color={privacy ? 'var(--accent)' : undefined}>
                  {privacy ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </ToolIcon>
                <ToolIcon label="布局与功能管理" onClick={openFeatureManager}>
                  <SlidersHorizontal className="h-4 w-4" />
                </ToolIcon>
                {!isDemo && (
                  <ToolIcon label="全量同步" onClick={onSync} disabled={syncing}>
                    <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
                  </ToolIcon>
                )}
                {isDemo ? (
                  <ToolIcon label="登录管理员账号" onClick={() => navigate('/login')} color="var(--accent)">
                    <LogIn className="h-4 w-4" />
                  </ToolIcon>
                ) : session?.auth_enabled ? (
                  <ToolIcon label="退出登录" onClick={onLogout} color="var(--status-danger)">
                    <LogOut className="h-4 w-4" />
                  </ToolIcon>
                ) : null}
                <ToolIcon label="展开导航栏" onClick={() => setSidebarCollapsed(false)}>
                  <ChevronsRight className="h-4 w-4" />
                </ToolIcon>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={togglePrivacy}
                  aria-label={privacy ? '显示金额' : '隐藏金额'}
                  title={privacy ? '显示金额' : '隐藏金额'}
                  className="press flex-1 inline-flex h-8 items-center justify-center gap-1.5 rounded-xl px-2 text-[12px] font-medium cursor-pointer hover:bg-[var(--surface-hover)]"
                  style={{ color: privacy ? 'var(--accent)' : 'var(--text-secondary)' }}
                >
                  {privacy ? <EyeOff className="h-3.5 w-3.5 shrink-0" /> : <Eye className="h-3.5 w-3.5 shrink-0" />}
                  <span className="truncate">{privacy ? '已隐藏' : '隐藏金额'}</span>
                </button>
                <ToolIcon label="布局与功能管理" onClick={openFeatureManager}>
                  <SlidersHorizontal className="h-4 w-4" />
                </ToolIcon>
                {!isDemo && (
                  <ToolIcon label="全量同步" onClick={onSync} disabled={syncing}>
                    <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
                  </ToolIcon>
                )}
                {isDemo ? (
                  <button
                    type="button"
                    onClick={() => navigate('/login')}
                    aria-label="登录管理员账号"
                    title="登录管理员账号"
                    className="press inline-flex h-8 items-center justify-center gap-1 rounded-xl px-2 text-[12px] font-semibold cursor-pointer hover:bg-[var(--surface-hover)]"
                    style={{ color: 'var(--accent)' }}
                  >
                    <LogIn className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">登录</span>
                  </button>
                ) : session?.auth_enabled ? (
                  <ToolIcon label="退出登录" onClick={onLogout} color="var(--status-danger)">
                    <LogOut className="h-4 w-4" />
                  </ToolIcon>
                ) : null}
              </>
            )}
          </div>
        </div>

        {!sidebarCollapsed && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="调整侧边栏宽度"
            aria-valuemin={200}
            aria-valuemax={300}
            aria-valuenow={sidebarW}
            onPointerDown={startSidebarResize}
            onDoubleClick={() => updateAppearance({ sidebarWidth: 216 })}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                updateAppearance({ sidebarWidth: Math.max(200, sidebarW - 12) });
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                updateAppearance({ sidebarWidth: Math.min(300, sidebarW + 12) });
              } else if (e.key === 'Home') {
                e.preventDefault();
                updateAppearance({ sidebarWidth: 216 });
              }
            }}
            title="拖拽调整侧边栏宽度（双击或按 Home 恢复默认）"
            className="absolute top-0 bottom-0 -right-1 w-2 cursor-col-resize hover:bg-[var(--accent-soft)] focus-visible:bg-[var(--accent-soft)] transition-colors z-40"
          />
        )}
      </aside>

      {/* ================= Main column ================= */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header
          data-testid="workstation-topbar"
          className={`${showMobileTopbar ? 'block' : 'hidden md:block'} glass-topbar sticky top-0 z-30 safe-top`}
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          <div className="h-[var(--topbar-h)] px-3 sm:px-5 lg:px-6 flex items-center justify-between gap-2 md:gap-3">
            {/* Left: brand (mobile) + route title + market status + ticker */}
            <div className="flex items-center gap-2 md:gap-2.5 min-w-0 flex-1">
              <button
                type="button"
                onClick={() => navigate('/cockpit')}
                className="md:hidden flex items-center gap-1.5 shrink-0 cursor-pointer"
                aria-label="Folio 首页"
              >
                <BrandMark size={26} />
                <span className="text-[14.5px] font-bold tracking-tight">{mobileRouteTitle}</span>
              </button>
              <span
                title={
                  isBootstrapping
                    ? '正在后台加载账户与最新行情…'
                    : isRefreshing
                    ? `${marketLabel} · 正在后台同步最新行情`
                    : topBar.showSseBadge
                    ? `${marketLabel} · ${sseConnected ? 'SSE 实时推送已连接' : '定时轮询刷新'}`
                    : marketLabel
                }
                data-testid="topbar-market-status"
                className="shrink-0 inline-flex items-center gap-1.5 rounded-full px-2.5 h-6 md:h-7 text-[11px] md:text-[11.5px] font-semibold"
                style={{ backgroundColor: sessionTone.bg, color: sessionTone.color }}
              >
                {isRefreshing && !isBootstrapping ? (
                  <RefreshCw className="h-3 w-3 animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
                ) : (
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      isBootstrapping
                        ? 'pulse-dot'
                        : topBar.showSseBadge && sseConnected
                        ? 'pulse-dot'
                        : sessionKey === 'regular'
                        ? 'pulse-dot'
                        : ''
                    }`}
                    style={{
                      backgroundColor: isBootstrapping
                        ? 'var(--accent)'
                        : topBar.showSseBadge && sseConnected
                        ? 'var(--status-success)'
                        : 'currentColor',
                    }}
                  />
                )}
                <span className="truncate max-w-[96px] sm:max-w-none">
                  {isBootstrapping ? '加载数据中…' : marketLabel}
                </span>
                {isRefreshing && !isBootstrapping && (
                  <span className="text-[10px] font-medium opacity-80 pl-0.5" style={{ color: 'var(--accent)' }}>
                    · 更新中
                  </span>
                )}
                {!isBootstrapping && !isRefreshing && topBar.showSseBadge && (
                  <span
                    className="hidden xl:inline text-[10px] font-medium opacity-75 pl-0.5"
                    style={{ color: sseConnected ? 'var(--status-success)' : 'var(--text-muted)' }}
                  >
                    · {sseConnected ? '实时' : '轮询'}
                  </span>
                )}
              </span>

              {topBar.showMarketIndices && (
                <DesktopMarketPulseStrip
                  overridePulse={livePulse}
                  fallbackPulse={state?.pulse}
                  onNavigateSymbol={handleNavigatePulseSymbol}
                />
              )}
            </div>

            {/* Right cluster */}
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {/* Search: compact pill on 1280px laptops, full pill on 2xl */}
              <button
                type="button"
                onClick={onOpenPalette}
                title={`命令面板 (${PALETTE_SHORTCUT_LABEL})`}
                aria-label="搜索与命令面板"
                className="press inline-flex items-center gap-1.5 rounded-xl h-9 cursor-pointer bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)] text-[var(--text-muted)] border border-[var(--border)] w-9 justify-center md:w-auto md:justify-start md:px-2.5 lg:min-w-[156px] 2xl:min-w-[216px]"
              >
                <Search className="h-4 w-4 shrink-0" />
                <span className="hidden md:inline text-[12px] flex-1 text-left truncate">
                  <span className="hidden 2xl:inline">搜索股票或命令…</span>
                  <span className="2xl:hidden">搜索…</span>
                </span>
                <kbd className="hidden md:inline-flex kbd">
                  {PALETTE_SHORTCUT_LABEL}
                </kbd>
              </button>

              {topBar.showAccountScope && (
                <div className="hidden md:inline-flex">
                  {accountSelect('h-9 max-w-[168px] 2xl:max-w-[200px]')}
                </div>
              )}

              {isCustomizableRoute && (
                <button
                  type="button"
                  onClick={toggleEditMode}
                  title={editMode ? '完成工作台布局编辑' : '自定义布局、尺寸与增删组件'}
                  aria-label={editMode ? '完成布局' : '自定义布局'}
                  className={`press items-center justify-center gap-1.5 rounded-[var(--radius-control)] h-9 text-[12.5px] font-semibold cursor-pointer transition-colors ${
                    editMode
                      ? 'inline-flex px-3 bg-[var(--cta-bg)] text-[var(--cta-text)]'
                      : 'hidden md:inline-flex w-9 bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                  }`}
                >
                  {editMode ? <Check className="h-4 w-4" /> : <LayoutGrid className="h-4 w-4" />}
                  {editMode && <span>完成布局</span>}
                </button>
              )}

              <button
                type="button"
                onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
                title={resolvedTheme === 'dark' ? '切换到日间模式' : '切换到夜晚模式'}
                aria-label={resolvedTheme === 'dark' ? '切换到日间模式' : '切换到夜晚模式'}
                data-testid="topbar-theme-toggle"
                className="press inline-flex h-9 w-9 items-center justify-center rounded-[var(--radius-control)] cursor-pointer bg-[var(--surface)] border border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
              >
                {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>

              <button
                type="button"
                onClick={togglePrivacy}
                aria-label={privacy ? '显示金额' : '隐藏金额'}
                className="md:hidden press inline-flex h-9 w-9 items-center justify-center rounded-[var(--radius-control)] cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: privacy ? 'var(--accent)' : 'var(--text-muted)',
                }}
              >
                {privacy ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>

              {showTrade && (
                <button
                  type="button"
                  onClick={onOpenTrade}
                  aria-label="下单"
                  className="press inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] h-9 w-9 sm:w-auto sm:px-3.5 text-[12.5px] font-semibold cursor-pointer hover:opacity-92"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-text)',
                    boxShadow: 'var(--shadow-cta)',
                  }}
                >
                  <Plus className="h-4 w-4" />
                  <span className="hidden sm:inline">下单</span>
                </button>
              )}
            </div>
          </div>

          {/* Mobile ticker strip (hidden on Portfolio & Research to keep first fold focused) */}
          {topBar.showMarketIndices && !hideMobileTickerStrip && (
            <MobileMarketPulseStrip overridePulse={livePulse} fallbackPulse={state?.pulse} />
          )}
        </header>

        {!showMobileTopbar && (
          <div
            aria-hidden="true"
            data-testid="mobile-safe-top-spacer"
            className="md:hidden sticky top-0 z-30 safe-top"
            style={{ backgroundColor: 'var(--bg)' }}
          />
        )}

        {/* Offline Cached Snapshot Banner */}
        {offlineBanner && (
          <div className="px-3 sm:px-5 lg:px-6 pt-2 md:pt-3" data-testid="offline-cache-banner">
            <div
              className="mx-auto flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--status-warning-soft)',
                color: 'var(--text)',
                boxShadow: 'inset 0 0 0 1px var(--border)',
              }}
            >
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <WifiOff className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--status-warning)' }} />
                <span className="truncate">网络暂不可用，当前显示上次缓存快照</span>
              </span>
              {onRetryConnect && (
                <button
                  type="button"
                  onClick={onRetryConnect}
                  className="press shrink-0 rounded-lg px-2.5 h-7 text-[11.5px] font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--surface)', color: 'var(--text)', boxShadow: 'inset 0 0 0 1px var(--border-strong)' }}
                >
                  重试
                </button>
              )}
            </div>
          </div>
        )}

        {/* Visitor Demo Strip */}
        {isDemo && (
          <div className="px-3 sm:px-5 lg:px-6 pt-2 md:pt-3">
            <div
              className="mx-auto flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3.5 md:px-4 py-2 md:py-2.5 text-[12px] md:text-[12.5px]"
              style={{
                background: 'linear-gradient(90deg, var(--accent-soft), transparent)',
                boxShadow: 'inset 0 0 0 1px var(--border)',
              }}
            >
              <span style={{ color: 'var(--text-secondary)' }}>
                正在浏览 <strong style={{ color: 'var(--text)' }}>Folio v4 公开演示工作台</strong>
                <span className="hidden sm:inline">（Schwab 整股 + IBKR 碎股 · HIFO 税批 · 支持自定义布局与组件）</span>
              </span>
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="font-semibold cursor-pointer hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                登录管理员账号 →
              </button>
            </div>
          </div>
        )}

        {/* Workspace Canvas */}
        <main
          id="main-content"
          tabIndex={-1}
          className={`anim-page flex-1 px-3 sm:px-5 lg:px-6 ${
            showMobileTopbar ? 'pt-2.5' : 'pt-0'
          } md:pt-5 pb-[calc(var(--dock-h)+env(safe-area-inset-bottom)+28px)] md:pb-10 ${canvasMaxWClass} w-full mx-auto outline-none`}
        >
          {children}
        </main>
      </div>

      {/* ================= Mobile floating dock + bottom bleed-guard ================= */}
      <div
        aria-hidden="true"
        className="md:hidden fixed inset-x-0 bottom-0 h-[calc(env(safe-area-inset-bottom)+18px)] pointer-events-none z-20"
        style={{ background: 'linear-gradient(to top, var(--bg) 68%, transparent)' }}
      />
      <nav
        aria-label="主导航"
        className="md:hidden fixed z-30 left-3 right-3 bottom-[calc(env(safe-area-inset-bottom)+10px)] glass-dock rounded-[22px] h-[var(--dock-h)] px-1.5 flex items-center justify-around"
      >
        {dockItems.map((item) => {
          const Icon = NAV_ICON_MAP[item.id] ?? Activity;
          const isActive = navActive(item.id, item.to);
          const target = navTarget(item.id, item.to);
          return (
            <NavLink
              key={item.id}
              to={target}
              onTouchStart={() => prefetchRouteWithData(target, prefetchCtx)}
              onMouseEnter={() => scheduleHoverPrefetch(target, prefetchCtx)}
              onMouseLeave={() => cancelHoverPrefetch(target)}
              className="press relative flex-1 flex flex-col items-center justify-center gap-1 h-full text-[10.5px] font-semibold"
              style={{ color: isActive ? 'var(--text)' : 'var(--text-muted)' }}
            >
              <span
                className="inline-flex items-center justify-center h-7 w-12 rounded-full transition-colors"
                style={isActive ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' } : undefined}
              >
                <Icon className="h-[19px] w-[19px]" />
              </span>
              <span className="leading-none">{item.shortLabel}</span>
            </NavLink>
          );
        })}
        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          aria-label="更多功能"
          aria-expanded={moreOpen}
          className="press flex-1 flex flex-col items-center justify-center gap-1 h-full text-[10.5px] font-semibold cursor-pointer"
          style={{ color: overflowActive ? 'var(--text)' : 'var(--text-muted)' }}
        >
          <span
            className="inline-flex items-center justify-center h-7 w-12 rounded-full"
            style={overflowActive ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' } : undefined}
          >
            <MoreHorizontal className="h-[19px] w-[19px]" />
          </span>
          <span className="leading-none">更多</span>
        </button>
      </nav>

      {/* ================= Mobile "More" sheet ================= */}
      <Drawer
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        backdropClassName="md:hidden"
        maxWidth="sm:max-w-[440px]"
        mobileHeight="h-auto max-h-[86dvh]"
        ariaLabel="更多功能"
        bodyClassName="pb-[calc(env(safe-area-inset-bottom)+16px)]"
        header={
          <>
            <div className="flex items-center gap-2.5">
              <BrandMark size={32} />
              <div>
                <div className="text-[15px] font-bold tracking-tight">Folio Workstation</div>
                <div className="text-[11.5px] flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                  {sseConnected ? (
                    <>
                      <span className="h-1.5 w-1.5 rounded-full pulse-dot" style={{ backgroundColor: 'var(--status-success)' }} />
                      实时推送已连接
                    </>
                  ) : (
                    <>
                      <WifiOff className="h-3 w-3" /> 定时轮询刷新
                    </>
                  )}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMoreOpen(false)}
              aria-label="关闭"
              className="press inline-flex h-9 w-9 items-center justify-center rounded-full cursor-pointer"
              style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
            >
              <X className="h-4 w-4" />
            </button>
          </>
        }
      >
            <div className="px-4 pt-3 grid grid-cols-4 gap-2">
              {[
                ...overflowItems.map((i) => ({
                  key: i.id,
                  label: i.shortLabel || i.label,
                  icon: NAV_ICON_MAP[i.id] ?? Activity,
                  to: navTarget(i.id, i.to),
                  active: navActive(i.id, i.to),
                })),
                { key: 'lab', label: '实验室', icon: FlaskConical, to: '/lab', active: location.pathname.startsWith('/lab') },
                { key: 'ai', label: 'AI 接口', icon: Bot, to: '/ai', active: location.pathname.startsWith('/ai') },
                {
                  key: 'settings',
                  label: '设置',
                  icon: Settings,
                  to: '/settings',
                  active: location.pathname.startsWith('/settings'),
                },
              ].map((it) => {
                const Icon = it.icon;
                return (
                  <NavLink
                    key={it.key}
                    to={it.to}
                    onTouchStart={() => prefetchRouteWithData(it.to, prefetchCtx)}
                    onMouseEnter={() => scheduleHoverPrefetch(it.to, prefetchCtx)}
                    onMouseLeave={() => cancelHoverPrefetch(it.to)}
                    className="press flex flex-col items-center gap-1.5 rounded-2xl py-3 text-[11.5px] font-semibold"
                    style={{
                      backgroundColor: it.active ? 'var(--accent-soft)' : 'var(--surface-subtle)',
                      color: it.active ? 'var(--accent)' : 'var(--text-secondary)',
                    }}
                  >
                    <Icon className="h-5 w-5" />
                    {it.label}
                  </NavLink>
                );
              })}
            </div>

            {topBar.showAccountScope && (
              <div className="px-4 pt-4">
                <div className="eyebrow px-1 pb-2">账户范围</div>
                {accountSelect('h-11 text-[14px]', true)}
              </div>
            )}

            <div className="px-4 pt-4">
              <div className="eyebrow px-1 pb-2">快捷操作</div>
              <div className="rounded-2xl overflow-hidden" style={{ backgroundColor: 'var(--surface-subtle)' }}>
                {[
                  {
                    key: 'search',
                    icon: Search,
                    label: '搜索股票 / 命令面板',
                    onClick: () => {
                      setMoreOpen(false);
                      onOpenPalette();
                    },
                  },
                  showTrade && {
                    key: 'trade',
                    icon: Plus,
                    label: '快速委托下单',
                    onClick: () => {
                      setMoreOpen(false);
                      onOpenTrade();
                    },
                    tone: 'var(--accent)',
                  },
                  {
                    key: 'privacy',
                    icon: privacy ? EyeOff : Eye,
                    label: privacy ? '关闭隐私遮罩（显示金额）' : '开启隐私遮罩（隐藏金额）',
                    onClick: togglePrivacy,
                  },
                  isCustomizableRoute && {
                    key: 'edit',
                    icon: editMode ? Check : LayoutGrid,
                    label: editMode ? '完成布局编辑' : '自定义本页布局',
                    onClick: () => {
                      toggleEditMode();
                      setMoreOpen(false);
                    },
                  },
                  {
                    key: 'features',
                    icon: SlidersHorizontal,
                    label: '布局与功能管理',
                    onClick: () => {
                      openFeatureManager();
                      setMoreOpen(false);
                    },
                  },
                  {
                    key: 'theme',
                    icon: resolvedTheme === 'dark' ? Sun : Moon,
                    label: resolvedTheme === 'dark' ? '切换为浅色主题' : '切换为深色主题',
                    onClick: cycleTheme,
                  },
                  !isDemo && {
                    key: 'sync',
                    icon: RefreshCw,
                    label: syncing ? '正在同步…' : '全量同步数据',
                    onClick: onSync,
                  },
                  isDemo
                    ? { key: 'login', icon: LogIn, label: '登录管理员账号', onClick: () => navigate('/login'), tone: 'var(--accent)' }
                    : session?.auth_enabled
                    ? { key: 'logout', icon: LogOut, label: '退出登录', onClick: onLogout, tone: 'var(--status-danger)' }
                    : null,
                ]
                  .filter(Boolean)
                  .map((raw, idx) => {
                    const a = raw as { key: string; icon: LucideIcon; label: string; onClick: () => void; tone?: string };
                    const Icon = a.icon;
                    return (
                      <button
                        key={a.key}
                        type="button"
                        onClick={a.onClick}
                        className="row-hover w-full flex items-center gap-3 px-4 h-[52px] text-[14px] font-medium cursor-pointer text-left"
                        style={{
                          color: a.tone ?? 'var(--text)',
                          borderTop: idx === 0 ? undefined : '1px solid var(--border)',
                        }}
                      >
                        <Icon className={`h-[18px] w-[18px] ${a.key === 'sync' && syncing ? 'animate-spin' : ''}`} />
                        {a.label}
                      </button>
                    );
                  })}
              </div>
            </div>
      </Drawer>
    </div>
  );
};
