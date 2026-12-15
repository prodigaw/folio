import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw, X } from 'lucide-react';
import { api, ApiError, downloadEndpointFile, registerSessionExpiredHandler } from './api/client';
import { usePreferences } from './context/PreferencesContext';
import { clearOwnerWorkspaceCache, useWorkspaceLayout } from './context/WorkspaceLayoutContext';
import {
  clearCachedState,
  useBootstrapQuery,
  useInvalidatePortfolio,
  useSessionQuery,
  useStateQuery,
  wasSessionHydratedByBootstrap,
} from './hooks/useAppQueries';
import { useLiveStream } from './hooks/useLiveStream';
import { useGlobalHotkeys } from './hooks/useHotkeys';
import { WorkstationShell } from './components/layout/WorkstationShell';
import type { TradeDraft } from './components/drawers/OrderTicketDrawer';
import { BrandMark } from './components/ui/BrandMark';
import { ConfirmDialogHost, ToastHost } from './components/ui/Primitives';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { clearLogoMemoryCache } from './components/ui/TickerBadge';
import { clearPersistedDrawings } from './components/charts/klineUtils';
import {
  isConstrainedNetwork,
  loadAiConnectPage,
  loadCockpitPage,
  loadLabPage,
  loadLedgerPage,
  loadLoginPage,
  loadPortfolioPage,
  loadRadarPage,
  loadResearchPage,
  loadSettingsPage,
  prefetchRoute,
  prefetchSymbolResearch,
} from './utils/routePrefetch';
import { safeDecodeURIComponent } from './utils/url';

// Route-level & heavy modal/drawer code splitting (shared with routePrefetch for eager/hover loading)
const CockpitPage = lazy(() => loadCockpitPage().then((m) => ({ default: m.CockpitPage })));
const PortfolioPage = lazy(() => loadPortfolioPage().then((m) => ({ default: m.PortfolioPage })));
const ResearchPage = lazy(() => loadResearchPage().then((m) => ({ default: m.ResearchPage })));
const LedgerPage = lazy(() => loadLedgerPage().then((m) => ({ default: m.LedgerPage })));
const RadarPage = lazy(() => loadRadarPage().then((m) => ({ default: m.RadarPage })));
const LabPage = lazy(() => loadLabPage().then((m) => ({ default: m.LabPage })));
const AiConnectPage = lazy(() => loadAiConnectPage().then((m) => ({ default: m.AiConnectPage })));
const SettingsPage = lazy(() => loadSettingsPage().then((m) => ({ default: m.SettingsPage })));
const LoginPage = lazy(() => loadLoginPage().then((m) => ({ default: m.LoginPage })));

const OrderTicketDrawer = lazy(() =>
  import('./components/drawers/OrderTicketDrawer').then((m) => ({ default: m.OrderTicketDrawer }))
);
const QuickPeekDrawer = lazy(() =>
  import('./components/drawers/QuickPeekDrawer').then((m) => ({ default: m.QuickPeekDrawer }))
);
const CommandPalette = lazy(() =>
  import('./components/modals/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const ImportCsvModal = lazy(() =>
  import('./components/modals/ImportCsvModal').then((m) => ({ default: m.ImportCsvModal }))
);
const WorkspaceStudioModals = lazy(() =>
  import('./components/workspace/WorkspaceStudioModals').then((m) => ({ default: m.WorkspaceStudioModals }))
);

const PageFallback: React.FC = () => (
  <div className="space-y-4 py-2" aria-busy="true">
    <div className="h-7 w-44 rounded-[10px] skeleton-shimmer" />
    <div className="h-36 rounded-[var(--radius-card)] skeleton-shimmer" />
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div className="h-48 rounded-[var(--radius-card)] skeleton-shimmer" />
      <div className="h-48 rounded-[var(--radius-card)] skeleton-shimmer" />
    </div>
    <p className="text-center text-xs" style={{ color: 'var(--text-muted)' }}>
      正在加载工作台模块…
    </p>
  </div>
);

export const App: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const {
    toast,
    confirm,
    accountScope,
    setAccountScope,
    curveRange,
    benchmark,
    ledgerMethod,
    klineRange,
    klineExtendedHours,
  } = usePreferences();
  const { syncSessionMode, editMode, catalogPage, featureManagerOpen, editingWidget } = useWorkspaceLayout();
  const invalidate = useInvalidatePortfolio();
  const prevModeRef = useRef<string | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);

  useEffect(() => {
    const onUpdated = () => setUpdateAvailable(true);
    window.addEventListener('folio:app-updated', onUpdated);
    return () => window.removeEventListener('folio:app-updated', onUpdated);
  }, []);

  const isLoginRoute = location.pathname === '/login';
  // Single-RTT startup: fetch session + slim state + cloud workspace layout in one coalesced request
  const {
    data: bootData,
    isLoading: bootLoading,
    isError: bootFailed,
    isPlaceholderData: bootIsPlaceholder,
    refetch: refetchBoot,
  } = useBootstrapQuery(!isLoginRoute);
  const { data: fallbackSession, isLoading: fallbackSessionLoading, refetch: refetchSession } = useSessionQuery(isLoginRoute || bootFailed);
  const session = bootData?.session ?? fallbackSession;
  const sessionLoading = (!session && (bootLoading || fallbackSessionLoading));

  const canLoadPortfolio = Boolean(
    session && (session.authenticated || session.is_demo) && !isLoginRoute
  );
  const { connected: sseConnected } = useLiveStream(canLoadPortfolio, Boolean(session?.is_demo));
  const { data: state, isLoading: stateLoading } = useStateQuery(
    canLoadPortfolio,
    Boolean(session?.is_demo),
    sseConnected
  );

  // Warm the active route chunk immediately during bootstrap so JS and data arrive in parallel.
  useEffect(() => {
    prefetchRoute(location.pathname);
  }, [location.pathname]);

  const hasState = Boolean(state);
  const prefetchTopSym = state?.portfolio?.positions?.[0]?.symbol || '';
  const prefetchIsDemo = Boolean(session?.is_demo || state?.is_demo);
  const prefetchCanTrade = !prefetchIsDemo && Boolean(state?.status?.trading?.can_trade);
  const siblingPrefetchKeyRef = useRef<string>('');
  const prefetchPrefsRef = useRef({
    accountScope,
    curveRange,
    benchmark,
    ledgerMethod,
    klineRange,
    klineExtendedHours,
    pathname: location.pathname,
  });
  prefetchPrefsRef.current = {
    accountScope,
    curveRange,
    benchmark,
    ledgerMethod,
    klineRange,
    klineExtendedHours,
    pathname: location.pathname,
  };

  // Idle-time background prefetch of high-frequency sibling tabs once per session/mode.
  // Heavy klinecharts chunk (~238 KB) stays deferred until hover/touch or Research navigation.
  useEffect(() => {
    if (!canLoadPortfolio || !hasState || isConstrainedNetwork()) return;
    const key = `${prefetchIsDemo ? 'd' : 'l'}:${prefetchTopSym}`;
    if (siblingPrefetchKeyRef.current === key) return;
    const warmSiblings = () => {
      siblingPrefetchKeyRef.current = key;
      const p = prefetchPrefsRef.current;
      prefetchRoute('/portfolio');
      prefetchRoute('/research');
      prefetchRoute('/ledger');
      if (prefetchTopSym && !p.pathname.startsWith('/research')) {
        prefetchSymbolResearch(prefetchTopSym, {
          qc,
          enabled: true,
          isDemo: prefetchIsDemo,
          accountScope: p.accountScope,
          curveRange: p.curveRange,
          benchmark: p.benchmark,
          ledgerMethod: p.ledgerMethod,
          klineRange: p.klineRange,
          klineExtendedHours: p.klineExtendedHours,
          canTrade: prefetchCanTrade,
          defaultSymbol: prefetchTopSym,
        });
      }
    };
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(warmSiblings, { timeout: 3000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(warmSiblings, 1800);
    return () => window.clearTimeout(timer);
  }, [canLoadPortfolio, hasState, prefetchTopSym, prefetchIsDemo, prefetchCanTrade, qc]);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [tradeDraft, setTradeDraft] = useState<TradeDraft | null>(null);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [globalPeekSymbol, setGlobalPeekSymbol] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    setGlobalPeekSymbol(null);
  }, [location.pathname]);

  const clearClientSessionArtifacts = useCallback(() => {
    clearCachedState();
    clearOwnerWorkspaceCache();
    clearLogoMemoryCache();
    clearPersistedDrawings();
    setAccountScope('ALL');
    if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
      void caches.delete('folio-logos-v1').catch(() => {});
    }
  }, [setAccountScope]);

  useEffect(() => {
    if (!session) return;
    // Isolate Demo vs Owner workspace layouts & wipe cross-mode React Query cache on any identity transition
    syncSessionMode(session.mode, bootData?.workspace_layout, { isPlaceholder: bootIsPlaceholder });
    if (prevModeRef.current && prevModeRef.current !== session.mode) {
      if (wasSessionHydratedByBootstrap(session)) {
        // useBootstrapQuery.queryFn already cleared stale mode storage/queries before hydrating fresh payloads;
        // preserve freshly populated state & equity-curve while pruning any lingering opposite-mode queries.
        const activeStateTag = session.is_demo ? 'demo' : 'live';
        const activeCurve = bootData?.equity_curve;
        qc.removeQueries({
          predicate: (q) => {
            const root = q.queryKey[0];
            if (root === 'session' || root === 'bootstrap') return false;
            if (root === 'state' && q.queryKey[1] === activeStateTag) return false;
            if (root === 'equity-curve' && activeCurve) return false;
            return true;
          },
        });
      } else {
        clearCachedState();
        qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' && q.queryKey[0] !== 'bootstrap' });
      }
    }
    prevModeRef.current = session.mode;

    if (location.pathname !== '/login' && (session.mode === 'expired' || session.mode === 'anonymous')) {
      if (session.mode === 'expired') {
        clearClientSessionArtifacts();
      } else {
        clearCachedState();
      }
      navigate('/login', { replace: true });
    }
  }, [
    session,
    bootData?.workspace_layout,
    bootData?.equity_curve,
    bootIsPlaceholder,
    location.pathname,
    navigate,
    qc,
    syncSessionMode,
    clearClientSessionArtifacts,
  ]);

  useEffect(() => {
    return registerSessionExpiredHandler((_code, msg) => {
      clearClientSessionArtifacts();
      qc.clear();
      toast(msg || '登录会话已过期，请重新登录', 'warning');
      void qc.invalidateQueries({ queryKey: ['session'] });
      navigate('/login', { replace: true });
    });
  }, [clearClientSessionArtifacts, navigate, qc, toast]);

  useEffect(() => {
    const p = location.pathname;
    if (p.startsWith('/research/')) {
      document.title = `${safeDecodeURIComponent(p.slice(10), 'US').toUpperCase()} 投研 · Folio`;
    } else if (p.startsWith('/research')) {
      document.title = '个股投研 · Folio';
    } else if (p.startsWith('/portfolio')) {
      document.title = '持仓组合 · Folio';
    } else if (p.startsWith('/ledger')) {
      document.title = '账本与 HIFO 税批 · Folio';
    } else if (p.startsWith('/radar')) {
      document.title = '市场雷达 · Folio';
    } else if (p.startsWith('/lab')) {
      document.title = '策略与风控实验室 · Folio';
    } else if (p.startsWith('/ai')) {
      document.title = 'AI 开放接口与 MCP · Folio';
    } else if (p.startsWith('/settings')) {
      document.title = '系统设置 · Folio';
    } else if (p === '/login') {
      document.title = '登录 · Folio';
    } else {
      document.title = '驾驶舱 · Folio';
    }
  }, [location.pathname]);

  const isDemoMode = Boolean(session?.is_demo || state?.is_demo);
  const topHoldingSym = state?.portfolio?.positions?.[0]?.symbol || 'NVDA';

  useGlobalHotkeys(
    useCallback(() => setPaletteOpen((o) => !o), []),
    paletteOpen || importOpen || tradeOpen,
    topHoldingSym
  );

  const handleSync = useCallback(
    async (what: 'full' | 'positions' | 'quotes' | 'watchlist' | 'transactions' | 'benchmarks' = 'full') => {
      if (isDemoMode) {
        toast('访客演示模式为只读沙盒，不支持同步或修改持仓数据', 'info');
        return;
      }
      setSyncing(true);
      try {
        await api.sync(what);
        invalidate();
        toast('同步完成，数据已更新', 'success');
      } catch (err) {
        toast(err instanceof ApiError ? err.message : '同步失败', 'danger');
      } finally {
        setSyncing(false);
      }
    },
    [invalidate, isDemoMode, toast]
  );

  const handleExportCsv = useCallback(() => {
    const fname = session?.is_demo ? 'folio_demo_positions.csv' : 'folio_positions.csv';
    void downloadEndpointFile('/api/v1/export.csv', fname).catch((err) => {
      toast(err instanceof ApiError ? err.message : '导出失败', 'danger');
    });
  }, [session, toast]);

  const handleLogout = useCallback(async () => {
    const ok = await confirm({
      title: '确认退出登录',
      message: '退出后将立即吊销本次管理员会话并返回登录页，是否继续？',
      confirmLabel: '退出登录',
      cancelLabel: '取消',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.logout();
    } finally {
      clearClientSessionArtifacts();
      qc.clear();
      toast('已安全退出并吊销本次会话', 'info');
      navigate('/login', { replace: true });
    }
  }, [clearClientSessionArtifacts, confirm, qc, toast, navigate]);

  const handleOpenTrade = useCallback(
    (draft?: TradeDraft) => {
      if (isDemoMode || !state?.status?.trading?.can_trade) {
        toast('访客演示模式或当前交易通道关闭，不开放委托下单', 'info');
        return;
      }
      setTradeDraft(draft ?? {});
      setTradeOpen(true);
    },
    [isDemoMode, state?.status?.trading?.can_trade, toast]
  );

  const handleOpenImportCsv = useCallback(() => {
    if (isDemoMode) {
      toast('访客演示模式为只读沙盒，不支持导入持仓 CSV', 'info');
      return;
    }
    setImportOpen(true);
  }, [isDemoMode, toast]);

  const handleQuickPeek = useCallback((sym: string) => {
    const clean = sym.trim().toUpperCase();
    if (!clean) return;
    setGlobalPeekSymbol(clean);
  }, []);

  const handleSyncFull = useCallback(() => {
    void handleSync('full');
  }, [handleSync]);

  const handleOpenPalette = useCallback(() => {
    setPaletteOpen(true);
  }, []);

  const handleOpenDefaultTrade = useCallback(() => {
    handleOpenTrade();
  }, [handleOpenTrade]);

  const handleLogoutClick = useCallback(() => {
    void handleLogout();
  }, [handleLogout]);

  if (location.pathname === '/login') {
    return (
      <ErrorBoundary>
        <Suspense fallback={<PageFallback />}>
          <LoginPage publicDemo={session?.public_demo ?? true} />
        </Suspense>
        <ToastHost />
      </ErrorBoundary>
    );
  }

  if (sessionLoading || (canLoadPortfolio && stateLoading && !state)) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-4" style={{ color: 'var(--text-muted)' }}>
        <BrandMark size={44} />
        <div
          className="h-[3px] w-32 rounded-full overflow-hidden"
          style={{ backgroundColor: 'var(--surface-hover)' }}
        >
          <span
            className="block h-full w-1/2 rounded-full animate-pulse"
            style={{ backgroundColor: 'var(--accent)' }}
          />
        </div>
        <span className="text-[12.5px] font-medium tracking-wide">正在初始化 Folio · Meridian Ledger…</span>
      </div>
    );
  }

  if (!session && !sessionLoading && bootFailed) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-4 px-6 text-center">
        <BrandMark size={44} />
        <div className="space-y-1.5 max-w-sm">
          <h1 className="text-[16px] font-semibold" style={{ color: 'var(--text)' }}>
            无法连接 Folio 服务
          </h1>
          <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            初始化会话失败，请检查网络连接或稍后重试。
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              void refetchBoot();
              void refetchSession();
            }}
            className="press rounded-[var(--radius-control)] h-9 px-4 text-[13px] font-semibold cursor-pointer"
            style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-text)' }}
          >
            重新连接
          </button>
          <button
            type="button"
            onClick={() => navigate('/login', { replace: true })}
            className="press rounded-[var(--radius-control)] h-9 px-4 text-[13px] font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--surface)',
              color: 'var(--text-secondary)',
              boxShadow: 'inset 0 0 0 1px var(--border-strong)',
            }}
          >
            前往登录页
          </button>
        </div>
      </div>
    );
  }

  const isDemo = Boolean(session?.is_demo || state?.is_demo);
  const canTrade = !isDemo && Boolean(state?.status?.trading?.can_trade);
  const isCsvMode = state?.status?.mode === 'csv';
  const positions = state?.portfolio?.positions ?? [];

  return (
    <ErrorBoundary resetKeys={[location.pathname]}>
      <WorkstationShell
        session={session}
        state={state}
        sseConnected={sseConnected}
        isDemo={isDemo}
        syncing={syncing}
        onSync={handleSyncFull}
        onOpenPalette={handleOpenPalette}
        onOpenTrade={handleOpenDefaultTrade}
        onLogout={handleLogoutClick}
      >
        <ErrorBoundary resetKeys={[location.pathname]}>
          <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/" element={<Navigate to="/cockpit" replace />} />
              <Route path="/overview" element={<Navigate to="/cockpit" replace />} />
              <Route path="/positions" element={<Navigate to="/portfolio" replace />} />
              <Route path="/holdings" element={<Navigate to="/portfolio" replace />} />
              <Route path="/insights" element={<Navigate to="/radar" replace />} />
              <Route path="/insight/*" element={<Navigate to="/radar" replace />} />
              <Route path="/s/:symbol" element={<LegacySymbolRedirect />} />

              <Route
                path="/cockpit"
                element={
                  <CockpitPage
                    state={state}
                    canTrade={canTrade}
                    onQuickPeek={handleQuickPeek}
                    onOpenTrade={handleOpenTrade}
                    onSync={handleSyncFull}
                  />
                }
              />
              <Route
                path="/portfolio"
                element={
                  <PortfolioPage
                    state={state}
                    canTrade={canTrade}
                    onQuickPeek={handleQuickPeek}
                    onOpenTrade={handleOpenTrade}
                    onSync={handleSyncFull}
                  />
                }
              />
              <Route
                path="/research"
                element={
                  <ResearchPage
                    state={state}
                    canTrade={canTrade}
                    onOpenTrade={handleOpenTrade}
                    onSync={handleSyncFull}
                  />
                }
              />
              <Route
                path="/research/:symbol"
                element={
                  <ResearchPage
                    state={state}
                    canTrade={canTrade}
                    onOpenTrade={handleOpenTrade}
                    onSync={handleSyncFull}
                  />
                }
              />
              <Route
                path="/ledger"
                element={
                  <LedgerPage
                    state={state}
                    isDemo={isDemo}
                    canTrade={canTrade}
                    onQuickPeek={handleQuickPeek}
                    onOpenTrade={handleOpenTrade}
                    onSync={handleSyncFull}
                  />
                }
              />
              <Route
                path="/radar"
                element={
                  <RadarPage
                    state={state}
                    canTrade={canTrade}
                    onQuickPeek={handleQuickPeek}
                    onOpenTrade={handleOpenTrade}
                    onSync={handleSyncFull}
                  />
                }
              />
              <Route
                path="/lab"
                element={
                  <LabPage
                    state={state}
                    isDemo={isDemo}
                    canTrade={canTrade}
                    onOpenTrade={handleOpenTrade}
                  />
                }
              />
              <Route
                path="/ai"
                element={
                  <AiConnectPage
                    session={session}
                    state={state}
                    isDemo={isDemo}
                  />
                }
              />
              <Route
                path="/settings"
                element={
                  <SettingsPage
                    session={session}
                    state={state}
                    isDemo={isDemo}
                    sseConnected={sseConnected}
                    onSync={handleSync}
                    onExportCsv={handleExportCsv}
                    onOpenImportCsv={handleOpenImportCsv}
                    onLogout={handleLogoutClick}
                  />
                }
              />
              <Route path="*" element={<Navigate to="/cockpit" replace />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </WorkstationShell>

      <Suspense fallback={null}>
        {paletteOpen && (
          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            positions={positions}
            isDemo={isDemo}
            canTrade={canTrade}
            isCsvMode={isCsvMode}
            onSync={handleSyncFull}
            onExportCsv={handleExportCsv}
            onOpenImportCsv={handleOpenImportCsv}
            onOpenTrade={handleOpenTrade}
          />
        )}

        {!isDemo && importOpen && <ImportCsvModal open={importOpen} onClose={() => setImportOpen(false)} />}

        {!isDemo && canTrade && tradeOpen && (
          <OrderTicketDrawer
            open={tradeOpen}
            draft={tradeDraft}
            state={state}
            onClose={() => setTradeOpen(false)}
          />
        )}

        {globalPeekSymbol && (
          <QuickPeekDrawer
            symbol={globalPeekSymbol}
            position={positions.find((p) => p.symbol.toUpperCase() === globalPeekSymbol)}
            canTrade={canTrade}
            onClose={() => setGlobalPeekSymbol(null)}
            onOpenTrade={handleOpenTrade}
          />
        )}

        {(editMode || catalogPage !== null || featureManagerOpen || editingWidget !== null) && (
          <WorkspaceStudioModals />
        )}
      </Suspense>

      {updateAvailable && (
        <div
          role="status"
          data-testid="app-update-banner"
          className="anim-pop fixed z-50 left-3 right-3 sm:left-auto sm:right-5 bottom-[calc(var(--dock-h)+env(safe-area-inset-bottom)+18px)] md:bottom-5 sm:max-w-sm rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5"
          style={{
            backgroundColor: 'var(--surface-raised)',
            color: 'var(--text)',
            boxShadow: 'inset 0 0 0 1px var(--border-strong), var(--shadow-popover)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </span>
            <span className="text-[12.5px] font-medium truncate">发现新版本，刷新以获取最新优化</span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="press rounded-xl px-2.5 h-7 text-[12px] font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              刷新
            </button>
            <button
              type="button"
              aria-label="稍后提醒"
              onClick={() => setUpdateAvailable(false)}
              className="press inline-flex h-7 w-7 items-center justify-center rounded-xl cursor-pointer hover:bg-[var(--surface-hover)]"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      <ConfirmDialogHost />
      <ToastHost />
    </ErrorBoundary>
  );
};

const LegacySymbolRedirect: React.FC = () => {
  const loc = useLocation();
  const raw = safeDecodeURIComponent(loc.pathname.replace(/^\/s\//, ''), '').trim().toUpperCase();
  const clean = /^[A-Z0-9][A-Z0-9.-]{0,11}$/.test(raw) ? raw : 'NVDA';
  return <Navigate to={`/research/${encodeURIComponent(clean)}`} replace />;
};
