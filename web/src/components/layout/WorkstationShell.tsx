import React, { useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Briefcase,
  CandlestickChart,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FlaskConical,
  LayoutGrid,
  LogIn,
  LogOut,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  SunMoon,
  Wifi,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import type { PulseItem, SessionInfo, StateResponse } from '../../types/api';
import { usePreferences } from '../../context/PreferencesContext';
import { useWorkspaceLayout, type PageKey } from '../../context/WorkspaceLayoutContext';
import { fmtPct } from '../../utils/format';

const NAV_ICON_MAP: Record<PageKey, LucideIcon> = {
  cockpit: Activity,
  portfolio: Briefcase,
  research: CandlestickChart,
  ledger: FileSpreadsheet,
  radar: Radar,
};

export const WorkstationShell: React.FC<{
  session?: SessionInfo;
  state?: StateResponse;
  livePulse?: PulseItem[] | null;
  sseConnected: boolean;
  isDemo: boolean;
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
  syncing,
  onSync,
  onOpenPalette,
  onOpenTrade,
  onLogout,
  children,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    privacy,
    togglePrivacy,
    cycleTheme,
    resolvedTheme,
    accountScope,
    setAccountScope,
    sidebarCollapsed,
    setSidebarCollapsed,
  } = usePreferences();
  const { layout, editMode, toggleEditMode, openFeatureManager, updateAppearance } = useWorkspaceLayout();
  const [liveSidebarW, setLiveSidebarW] = useState<number | null>(null);

  const pulseItems = livePulse ?? state?.pulse ?? [];
  const marketLabel = state?.status?.market_label || 'US Markets';
  const sessionKey = state?.status?.market_session || 'closed';
  const canTrade = Boolean(state?.status?.trading?.can_trade);
  const topHoldingSym = state?.portfolio?.positions?.[0]?.symbol || 'NVDA';

  const acctOptions = state?.portfolio?.account_details ?? [];
  const fallbackAccounts = state?.portfolio?.accounts ?? [];
  const activeNavItems = layout.features.navItems.filter((n) => n.enabled);
  const topBar = layout.features.topBar;
  const sidebarW = liveSidebarW ?? layout.appearance.sidebarWidth;

  const isCustomizableRoute =
    !location.pathname.startsWith('/settings') &&
    !location.pathname.startsWith('/lab') &&
    location.pathname !== '/login';

  const canvasMaxWClass =
    layout.appearance.canvasWidth === 'full'
      ? 'max-w-none'
      : layout.appearance.canvasWidth === 'standard'
      ? 'max-w-[1380px]'
      : 'max-w-[1680px]';

  const sessionTone =
    sessionKey === 'regular'
      ? { bg: 'var(--status-success-soft)', color: 'var(--status-success)' }
      : sessionKey === 'pre' || sessionKey === 'post' || sessionKey === 'overnight'
      ? { bg: 'var(--status-info-soft)', color: 'var(--status-info)' }
      : { bg: 'var(--surface-subtle)', color: 'var(--text-muted)' };

  const startSidebarResize = (e: React.PointerEvent) => {
    if (sidebarCollapsed) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = layout.appearance.sidebarWidth;
    let latestW = startW;
    const onMove = (ev: PointerEvent) => {
      latestW = Math.max(180, Math.min(280, Math.round(startW + (ev.clientX - startX))));
      setLiveSidebarW(latestW);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setLiveSidebarW(null);
      updateAppearance({ sidebarWidth: latestW });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div className="min-h-dvh flex flex-col md:flex-row" style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}>
      {/* Desktop Collapsible & Resizable Left Rail */}
      <aside
        className={`hidden md:flex flex-col shrink-0 sticky top-0 h-dvh z-30 relative ${
          liveSidebarW === null ? 'transition-[width] duration-200' : ''
        }`}
        style={{
          width: sidebarCollapsed ? '60px' : `${sidebarW}px`,
          backgroundColor: 'var(--surface)',
          borderRight: '1px solid var(--border)',
        }}
      >
        <div
          className={`h-12 flex items-center ${sidebarCollapsed ? 'justify-center' : 'justify-between px-3.5'}`}
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={() => navigate('/cockpit')}
              className="flex items-center gap-2 font-bold tracking-tight text-sm cursor-pointer"
            >
              <span
                className="inline-flex h-6 w-6 items-center justify-center rounded-lg text-[11px] font-extrabold text-white shadow-xs"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                F
              </span>
              <span>FOLIO</span>
              <span
                className="rounded-md px-1.5 py-0.5 text-[9px] font-semibold uppercase"
                style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
              >
                v4
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            title={sidebarCollapsed ? '展开导航栏' : '收起导航栏'}
            className="rounded-lg p-1.5 hover:bg-[var(--surface-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            {sidebarCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        <nav className="flex-1 p-2.5 space-y-1 overflow-y-auto">
          {!sidebarCollapsed && (
            <div className="px-2.5 pt-0.5 pb-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              工作台
            </div>
          )}
          {activeNavItems.map((item) => {
            const Icon = NAV_ICON_MAP[item.id] ?? Activity;
            const target = item.id === 'research' ? `/research/${encodeURIComponent(topHoldingSym)}` : item.to;
            const isActive =
              item.id === 'research'
                ? location.pathname.startsWith('/research')
                : location.pathname.startsWith(item.to);
            return (
              <NavLink
                key={item.id}
                to={target}
                title={sidebarCollapsed ? item.label : undefined}
                style={
                  isActive
                    ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                    : { color: 'var(--text-secondary)' }
                }
                className={`relative flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-[12.5px] font-medium transition-colors hover:bg-[var(--surface-hover)] ${
                  sidebarCollapsed ? 'justify-center' : ''
                }`}
              >
                {isActive && (
                  <span
                    className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full"
                    style={{ backgroundColor: 'var(--accent)' }}
                  />
                )}
                <Icon className="h-4 w-4 shrink-0" />
                {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
              </NavLink>
            );
          })}

          <NavLink
            to="/lab"
            title={sidebarCollapsed ? '策略实验室' : undefined}
            style={
              location.pathname.startsWith('/lab')
                ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                : { color: 'var(--text-secondary)' }
            }
            className={`relative flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-[12.5px] font-medium transition-colors hover:bg-[var(--surface-hover)] ${
              sidebarCollapsed ? 'justify-center' : ''
            }`}
          >
            {location.pathname.startsWith('/lab') && (
              <span
                className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full"
                style={{ backgroundColor: 'var(--accent)' }}
              />
            )}
            <FlaskConical className="h-4 w-4 shrink-0" />
            {!sidebarCollapsed && <span className="truncate">策略实验室</span>}
          </NavLink>
        </nav>

        <div className="p-2.5 space-y-1" style={{ borderTop: '1px solid var(--border)' }}>
          {!sidebarCollapsed && (
            <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              工作区与系统
            </div>
          )}
          <button
            type="button"
            onClick={openFeatureManager}
            title="工作台尺寸与功能管理"
            style={{ color: 'var(--text-secondary)' }}
            className={`w-full flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-[12.5px] font-medium hover:bg-[var(--surface-hover)] cursor-pointer ${
              sidebarCollapsed ? 'justify-center' : ''
            }`}
          >
            <SlidersHorizontal className="h-4 w-4 shrink-0" />
            {!sidebarCollapsed && <span className="truncate">布局与功能</span>}
          </button>

          <NavLink
            to="/settings"
            title="系统设置"
            style={
              location.pathname.startsWith('/settings')
                ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                : { color: 'var(--text-secondary)' }
            }
            className={`relative flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-[12.5px] font-medium hover:bg-[var(--surface-hover)] ${
              sidebarCollapsed ? 'justify-center' : ''
            }`}
          >
            {location.pathname.startsWith('/settings') && (
              <span
                className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full"
                style={{ backgroundColor: 'var(--accent)' }}
              />
            )}
            <Settings className="h-4 w-4 shrink-0" />
            {!sidebarCollapsed && <span>系统设置</span>}
          </NavLink>

          <div
            className={`flex items-center gap-1 pt-2 mt-1 ${sidebarCollapsed ? 'flex-col' : 'justify-between px-1'}`}
            style={{ borderTop: '1px solid var(--border)' }}
          >
            <button
              type="button"
              onClick={togglePrivacy}
              title={privacy ? '显示金额' : '隐藏金额'}
              className="rounded-lg p-1.5 hover:bg-[var(--surface-hover)] cursor-pointer"
              style={{ color: privacy ? 'var(--accent)' : 'var(--text-muted)' }}
            >
              {privacy ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={cycleTheme}
              title={`切换主题（当前 ${resolvedTheme === 'dark' ? '深色' : '浅色'}）`}
              className="rounded-lg p-1.5 hover:bg-[var(--surface-hover)] cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <SunMoon className="h-4 w-4" />
            </button>
            {!isDemo && (
              <button
                type="button"
                onClick={onSync}
                disabled={syncing}
                title="全量同步"
                className="rounded-lg p-1.5 hover:bg-[var(--surface-hover)] cursor-pointer disabled:opacity-45"
                style={{ color: 'var(--text-muted)' }}
              >
                <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
              </button>
            )}
            {isDemo ? (
              <button
                type="button"
                onClick={() => navigate('/login')}
                title="登录管理员账号"
                className="rounded-lg p-1.5 hover:bg-[var(--surface-hover)] cursor-pointer"
                style={{ color: 'var(--accent)' }}
              >
                <LogIn className="h-4 w-4" />
              </button>
            ) : session?.auth_enabled ? (
              <button
                type="button"
                onClick={onLogout}
                title="退出登录"
                className="rounded-lg p-1.5 hover:bg-[var(--surface-hover)] cursor-pointer"
                style={{ color: 'var(--status-danger)' }}
              >
                <LogOut className="h-4 w-4" />
              </button>
            ) : null}
          </div>
        </div>

        {/* Desktop Sidebar Drag-Resize Handle */}
        {!sidebarCollapsed && (
          <div
            onPointerDown={startSidebarResize}
            onDoubleClick={() => updateAppearance({ sidebarWidth: 208 })}
            title="拖拽调整侧边栏宽度（双击恢复默认）"
            className="absolute top-0 bottom-0 -right-1 w-2 cursor-col-resize hover:bg-[var(--accent-soft)] transition-colors z-40"
          />
        )}
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Global Pulse Bar (48px height aligned cleanly with Sidebar Header) */}
        <header
          className="glass-topbar sticky top-0 z-20 min-h-12 px-3 sm:px-5 flex flex-wrap md:flex-nowrap items-center justify-between gap-2 py-1.5 md:py-0"
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 overflow-x-auto no-scrollbar">
            <span className="md:hidden font-bold text-xs tracking-tight shrink-0" style={{ color: 'var(--accent)' }}>
              FOLIO v4
            </span>
            <span
              className="shrink-0 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-semibold"
              style={{ backgroundColor: sessionTone.bg, color: sessionTone.color }}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              {marketLabel}
            </span>

            {topBar.showMarketIndices && pulseItems.length > 0 && (
              <div className="hidden sm:flex items-center divide-x shrink-0" style={{ borderColor: 'var(--border)' }}>
                {pulseItems.map((pt) => {
                  const up = pt.change_pct >= 0;
                  return (
                    <div
                      key={pt.symbol}
                      className="flex items-center gap-1.5 px-2.5 first:pl-1 text-[11px] shrink-0"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                        {pt.label || pt.symbol}
                      </span>
                      <span className="num font-medium">
                        {pt.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                      <span
                        className="num font-semibold"
                        style={{ color: up ? 'var(--market-up)' : 'var(--market-down)' }}
                      >
                        {fmtPct(pt.change_pct)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Global Account Scope Selector */}
            {topBar.showAccountScope && (
              <select
                aria-label="全局账户范围"
                value={accountScope}
                onChange={(e) => setAccountScope(e.target.value)}
                className="h-8 rounded-lg px-2.5 text-xs outline-none cursor-pointer max-w-[140px] sm:max-w-[190px]"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  border: '1px solid var(--border)',
                  color: 'var(--text)',
                }}
              >
                <option value="ALL">全部账户 ({acctOptions.length || fallbackAccounts.length || 1})</option>
                {acctOptions.length > 0
                  ? acctOptions.map((a) => (
                      <option key={a.account_id} value={a.account_label}>
                        {a.account_label}
                      </option>
                    ))
                  : fallbackAccounts.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
              </select>
            )}

            {/* Live SSE indicator */}
            {topBar.showSseBadge && (
              <span
                title={sseConnected ? 'SSE 实时推送已连接' : '使用定时轮询刷新'}
                className="hidden sm:inline-flex items-center gap-1 rounded-lg px-2 h-8 text-[11px] font-medium"
                style={{
                  backgroundColor: sseConnected ? 'var(--status-success-soft)' : 'var(--surface-subtle)',
                  color: sseConnected ? 'var(--status-success)' : 'var(--text-muted)',
                }}
              >
                {sseConnected ? (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-current pulse-dot" />
                    <Wifi className="h-3 w-3" />
                    <span>实时</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3 w-3" />
                    <span>轮询</span>
                  </>
                )}
              </span>
            )}

            {/* Layout & Component Studio Toggle */}
            {isCustomizableRoute && (
              <button
                type="button"
                onClick={toggleEditMode}
                title={editMode ? '完成工作台布局编辑' : '自定义布局、尺寸与增删组件'}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 h-8 text-xs font-medium cursor-pointer transition-colors"
                style={
                  editMode
                    ? { backgroundColor: 'var(--accent)', color: '#ffffff', border: '1px solid var(--accent)' }
                    : {
                        backgroundColor: 'var(--surface-subtle)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-secondary)',
                      }
                }
              >
                {editMode ? <Check className="h-3.5 w-3.5" /> : <LayoutGrid className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{editMode ? '完成布局' : '自定义布局'}</span>
              </button>
            )}

            {/* Command Palette button */}
            <button
              type="button"
              onClick={onOpenPalette}
              title="命令面板 (⌘K)"
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 h-8 text-xs cursor-pointer hover:bg-[var(--surface-hover)]"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                border: '1px solid var(--border)',
                color: 'var(--text-secondary)',
              }}
            >
              <Search className="h-3.5 w-3.5" />
              <kbd className="hidden sm:inline text-[10px] num" style={{ color: 'var(--text-muted)' }}>
                ⌘K
              </kbd>
            </button>

            {/* Primary Order Ticket Button */}
            {topBar.showQuickTrade && !isDemo && canTrade && (
              <button
                type="button"
                onClick={onOpenTrade}
                className="inline-flex items-center gap-1 rounded-lg px-3 h-8 text-xs font-semibold text-white cursor-pointer hover:opacity-90"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>下单</span>
              </button>
            )}

            {/* Mobile lab & settings quick icons */}
            <NavLink
              to="/lab"
              aria-label="策略实验室"
              className="md:hidden rounded-lg p-1.5 hover:bg-[var(--surface-hover)]"
              style={{ color: location.pathname.startsWith('/lab') ? 'var(--accent)' : 'var(--text-secondary)' }}
            >
              <FlaskConical className="h-4 w-4" />
            </NavLink>
            <NavLink
              to="/settings"
              aria-label="系统设置"
              className="md:hidden rounded-lg p-1.5 hover:bg-[var(--surface-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Settings className="h-4 w-4" />
            </NavLink>
          </div>
        </header>

        {/* Visitor Demo Strip */}
        {isDemo && (
          <div
            className="px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs"
            style={{ backgroundColor: 'var(--status-info-soft)', borderBottom: '1px solid var(--border)' }}
          >
            <span style={{ color: 'var(--text-secondary)' }}>
              当前正在浏览 <strong>Folio v4 双券商公开演示工作台</strong>（Schwab 整股 + IBKR 碎股 · HIFO 税批 · 支持自定义布局与组件）
            </span>
            <button
              type="button"
              onClick={() => navigate('/login')}
              className="font-semibold underline cursor-pointer"
              style={{ color: 'var(--accent)' }}
            >
              登录管理员账号 →
            </button>
          </div>
        )}

        {/* Workspace Canvas */}
        <main className={`flex-1 p-3 sm:p-4 lg:p-5 pb-20 md:pb-6 ${canvasMaxWClass} w-full mx-auto`}>
          {children}
        </main>
      </div>

      {/* Mobile Bottom Dynamic Tab Dock */}
      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 flex items-center justify-around h-14 px-1"
        style={{ backgroundColor: 'var(--surface)', borderTop: '1px solid var(--border)' }}
      >
        {activeNavItems.map((item) => {
          const Icon = NAV_ICON_MAP[item.id] ?? Activity;
          const target = item.id === 'research' ? `/research/${encodeURIComponent(topHoldingSym)}` : item.to;
          const isActive =
            item.id === 'research'
              ? location.pathname.startsWith('/research')
              : location.pathname.startsWith(item.to);
          return (
            <NavLink
              key={item.id}
              to={target}
              style={{ color: isActive ? 'var(--accent)' : 'var(--text-muted)' }}
              className="flex flex-col items-center justify-center gap-0.5 py-1 px-2 text-[10px] font-medium"
            >
              <Icon className="h-4 w-4" />
              <span>{item.shortLabel}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
};
