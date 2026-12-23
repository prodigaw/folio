import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw, X } from 'lucide-react';
import { api, ApiError, downloadEndpointFile, registerSessionExpiredHandler, type BootstrapResponse } from './api/client';
import { usePreferencesActions } from './context/PreferencesContext';
import {
  clearOwnerWorkspaceCache,
  useWorkspaceEditState,
  useWorkspaceLayoutActions,
} from './context/WorkspaceLayoutContext';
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
import { CockpitPage } from './pages/CockpitPage';
import type { TradeDraft } from './components/drawers/OrderTicketDrawer';
import { BrandMark } from './components/ui/BrandMark';
import { ConfirmDialogHost, ToastHost } from './components/ui/Primitives';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { clearLogoMemoryCache } from './components/ui/TickerBadge';
import { clearPersistedDrawings, LOGO_CACHE_NAME } from './utils/sessionCleanup';
import {
  isConstrainedNetwork,
  loadAiConnectPage,
  loadLabPage,
  loadLedgerPage,
  loadLoginPage,
  loadPortfolioPage,
  loadRadarPage,
  loadResearchPage,
  loadSettingsPage,
  prefetchRoute,
} from './utils/routePrefetch';
import { safeDecodeURIComponent } from './utils/url';

// Route-level & heavy modal/drawer code splitting (CockpitPage is eagerly bundled for 0ms home mount & zero fallback flash)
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
  const { toast, confirm, setAccountScope } = usePreferencesActions();
  const { syncSessionMode } = useWorkspaceLayoutActions();
  const { editMode, catalogPage, featureManagerOpen, editingWidget } = useWorkspaceEditState();
  const invalidate = useInvalidatePortfolio();
  const prevModeRef = useRef<string | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);

  useEffect(() => {
    const onUpdated = () => setUpdateAvailable(true);
    const onNativeNav = (ev: Event) => {
      const detail = (ev as CustomEvent<{ path?: string }>).detail;
      const target = typeof detail?.path === 'string' ? detail.path.trim() : '';
      if (target.startsWith('/') && !target.startsWith('//') && target !== location.pathname) {
        navigate(target);
      }
    };
    window.addEventListener('folio:app-updated', onUpdated);
    window.addEventListener('folio:native-navigate', onNativeNav);
    return () => {
      window.removeEventListener('folio:app-updated', onUpdated);
      window.removeEventListener('folio:native-navigate', onNativeNav);
    };
  }, [location.pathname, navigate]);

  useEffect(() => {
    if (updateAvailable) {
      document.documentElement.setAttribute('data-update-banner', '1');
    } else {
      document.documentElement.removeAttribute('data-update-banner');
    }
    return () => {
      document.documentElement.removeAttribute('data-update-banner');
    };
  }, [updateAvailable]);

  const appReadyNotifiedRef = useRef(false);
  useEffect(() => {
    if (appReadyNotifiedRef.current) return;
    appReadyNotifiedRef.current = true;
    const notify = () => {
      try {
        window.FolioApp?.onAppReady?.();
      } catch {
        // Older Android APK builds may not expose onAppReady
      }
    };
    if (typeof window.requestAnimationFrame === 'function') {
      const raf1 = window.requestAnimationFrame(() => {
        window.requestAnimationFrame(notify);
      });
      return () => window.cancelAnimationFrame(raf1);
    }
    notify();
  }, []);

  const isLoginRoute = location.pathname === '/login';
  // Single-RTT startup: fetch session + slim state + cloud workspace layout in one coalesced request
  const {
    data: bootData,
    isLoading: bootLoading,
    isFetching: bootFetching,
    isError: bootFailed,
    isPlaceholderData: bootIsPlaceholder,
    refetch: refetchBoot,
  } = useBootstrapQuery(!isLoginRoute);
  const lastBootRef = useRef<BootstrapResponse | undefined>(undefined);
  const hasAndroidNativeBoot =
    typeof window !== 'undefined' && typeof window.FolioApp?.getBootstrapSnapshot === 'function';
  if (bootData && (!bootIsPlaceholder || bootData.session?.is_demo || hasAndroidNativeBoot)) {
    lastBootRef.current = bootData;
  }
  const effectiveBoot = bootData ?? (bootFailed ? lastBootRef.current : undefined);
  const usingOfflineCachedBoot = Boolean(!bootData && bootFailed && effectiveBoot);
  const {
    data: fallbackSession,
    isLoading: fallbackSessionLoading,
    refetch: refetchSession,
  } = useSessionQuery(isLoginRoute || (bootFailed && !usingOfflineCachedBoot));
  const session = effectiveBoot?.session ?? fallbackSession;
  const isBootstrapping = !session && (bootLoading || fallbackSessionLoading);

  const canLoadPortfolio = Boolean(
    session && (session.authenticated || session.is_demo) && !isLoginRoute
  );
  // Gate live secondary streams/queries until fresh bootstrap validates session so cold launch fires 1 RTT
  // (no duplicate /api/v1/state or premature SSE while cached snapshot renders instantaneously).
  const isLiveSessionReady = canLoadPortfolio && !bootIsPlaceholder && !usingOfflineCachedBoot;
  const { connected: sseConnected } = useLiveStream(isLiveSessionReady, Boolean(session?.is_demo));
  const { data: liveState, isLoading: stateLoading } = useStateQuery(
    isLiveSessionReady,
    Boolean(session?.is_demo),
    sseConnected
  );
  const state = liveState ?? effectiveBoot?.state ?? undefined;
  const isDataLoading = isBootstrapping || (canLoadPortfolio && !state && (stateLoading || bootFetching));
  const isDataRefreshing = Boolean(!isBootstrapping && bootFetching && (bootIsPlaceholder || !state));

  // Warm the active route chunk immediately during bootstrap so JS and data arrive in parallel.
  useEffect(() => {
    prefetchRoute(location.pathname);
  }, [location.pathname]);

  const hasState = Boolean(state);
  const prefetchIsDemo = Boolean(session?.is_demo || state?.is_demo);
  const siblingPrefetchKeyRef = useRef<string>('');

  // Idle-time background prefetch of sibling tabs + K-line research engine once per session/mode.
  // Warming ResearchPage (32KB br) + klinecharts (54KB br) during browser idle guarantees 0ms
  // JS chunk latency when tapping any stock on mobile/Android WebView (where hover does not exist).
  useEffect(() => {
    if (!isLiveSessionReady || !hasState || isConstrainedNetwork()) return;
    const key = prefetchIsDemo ? 'd' : 'l';
    if (siblingPrefetchKeyRef.current === key) return;
    let researchTimer: number | null = null;
    const warmSiblings = () => {
      siblingPrefetchKeyRef.current = key;
      prefetchRoute('/portfolio');
      prefetchRoute('/ledger');
      researchTimer = window.setTimeout(() => {
        researchTimer = null;
        prefetchRoute('/research');
      }, 900);
    };
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(warmSiblings, { timeout: 2600 });
      return () => {
        w.cancelIdleCallback?.(id);
        if (researchTimer !== null) window.clearTimeout(researchTimer);
      };
    }
    const timer = window.setTimeout(warmSiblings, 1400);
    return () => {
      window.clearTimeout(timer);
      if (researchTimer !== null) window.clearTimeout(researchTimer);
    };
  }, [isLiveSessionReady, hasState, prefetchIsDemo]);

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
    lastBootRef.current = undefined;
    clearCachedState();
    clearOwnerWorkspaceCache();
    clearLogoMemoryCache();
    clearPersistedDrawings();
    setAccountScope('ALL');
    if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
      void caches.delete(LOGO_CACHE_NAME).catch(() => {});
    }
  }, [setAccountScope]);

  useEffect(() => {
    if (!session) return;
    // Isolate Demo vs Owner workspace layouts & wipe cross-mode React Query cache on any identity transition
    syncSessionMode(session.mode, effectiveBoot?.workspace_layout, {
      isPlaceholder: bootIsPlaceholder || usingOfflineCachedBoot,
    });
    if (prevModeRef.current && prevModeRef.current !== session.mode) {
      if (wasSessionHydratedByBootstrap(session)) {
        // useBootstrapQuery.queryFn already cleared stale mode storage/queries before hydrating fresh payloads;
        // preserve freshly populated state & equity-curve while pruning any lingering opposite-mode queries.
        const activeStateTag = session.is_demo ? 'demo' : 'live';
        const activeCurve = effectiveBoot?.equity_curve;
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
    if (session.mode === 'demo') {
      let hasStaleOwnerLayout = false;
      try {
        hasStaleOwnerLayout = window.localStorage.getItem('folio.workspace.layout.v1') !== null;
      } catch {
        // ignore storage errors
      }
      if (prevModeRef.current === 'owner' || hasStaleOwnerLayout) {
        clearOwnerWorkspaceCache();
        clearLogoMemoryCache();
        clearPersistedDrawings();
        setAccountScope('ALL');
        try {
          window.localStorage.removeItem('folio.accountScope');
        } catch {
          // ignore storage errors
        }
        if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
          void caches.delete('folio-logos-v1').catch(() => {});
        }
      }
    }
    prevModeRef.current = session.mode;

    if (location.pathname !== '/login' && (session.mode === 'expired' || session.mode === 'anonymous')) {
      lastBootRef.current = undefined;
      clearClientSessionArtifacts();
      navigate('/login', { replace: true });
    }
  }, [
    session,
    effectiveBoot?.workspace_layout,
    effectiveBoot?.equity_curve,
    bootIsPlaceholder,
    usingOfflineCachedBoot,
    location.pathname,
    navigate,
    qc,
    syncSessionMode,
    clearClientSessionArtifacts,
    setAccountScope,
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

  const handleRetryConnect = useCallback(() => {
    void refetchBoot();
    if (!usingOfflineCachedBoot) {
      void refetchSession();
    }
  }, [refetchBoot, refetchSession, usingOfflineCachedBoot]);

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

  if (!session && !isBootstrapping && bootFailed) {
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
            onClick={handleRetryConnect}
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
  const canTrade = !isDemo && isLiveSessionReady && Boolean(state?.status?.trading?.can_trade);
  const isCsvMode = state?.status?.mode === 'csv';
  const marketSession = state?.status?.market_session;
  const isOffMarket = marketSession === 'closed' || marketSession === 'holiday';
  const positions = state?.portfolio?.positions ?? [];

  return (
    <ErrorBoundary resetKeys={[location.pathname]}>
      <WorkstationShell
        session={session}
        state={state}
        sseConnected={sseConnected}
        isDemo={isDemo}
        isBootstrapping={isBootstrapping}
        isRefreshing={isDataRefreshing}
        offlineBanner={usingOfflineCachedBoot}
        onRetryConnect={handleRetryConnect}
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
              <Route path="/me/*" element={<Navigate to="/cockpit" replace />} />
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
                    loadingData={isDataLoading}
                    liveDataReady={isLiveSessionReady}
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
                    loadingData={isDataLoading}
                    liveDataReady={isLiveSessionReady}
                    onQuickPeek={handleQuickPeek}
                    onOpenTrade={handleOpenTrade}
                    onSync={handleSyncFull}
                  />
                }
              />
              <Route
                path="/research"
                element={
                  isBootstrapping ? (
                    <PageFallback />
                  ) : (
                    <ResearchPage
                      state={state}
                      canTrade={canTrade}
                      sseConnected={sseConnected}
                      onOpenTrade={handleOpenTrade}
                      onSync={handleSyncFull}
                    />
                  )
                }
              />
              <Route
                path="/research/:symbol"
                element={
                  isBootstrapping ? (
                    <PageFallback />
                  ) : (
                    <ResearchPage
                      state={state}
                      canTrade={canTrade}
                      sseConnected={sseConnected}
                      onOpenTrade={handleOpenTrade}
                      onSync={handleSyncFull}
                    />
                  )
                }
              />
              <Route
                path="/ledger"
                element={
                  isBootstrapping ? (
                    <PageFallback />
                  ) : (
                    <LedgerPage
                      state={state}
                      isDemo={isDemo}
                      canTrade={canTrade}
                      onQuickPeek={handleQuickPeek}
                      onOpenTrade={handleOpenTrade}
                      onSync={handleSyncFull}
                    />
                  )
                }
              />
              <Route
                path="/radar"
                element={
                  isBootstrapping ? (
                    <PageFallback />
                  ) : (
                    <RadarPage
                      state={state}
                      canTrade={canTrade}
                      onQuickPeek={handleQuickPeek}
                      onOpenTrade={handleOpenTrade}
                      onSync={handleSyncFull}
                    />
                  )
                }
              />
              <Route
                path="/lab"
                element={
                  isBootstrapping ? (
                    <PageFallback />
                  ) : (
                    <LabPage
                      state={state}
                      isDemo={isDemo}
                      canTrade={canTrade}
                      onOpenTrade={handleOpenTrade}
                    />
                  )
                }
              />
              <Route
                path="/ai"
                element={
                  isBootstrapping ? (
                    <PageFallback />
                  ) : (
                    <AiConnectPage
                      session={session}
                      state={state}
                      isDemo={isDemo}
                    />
                  )
                }
              />
              <Route
                path="/settings"
                element={
                  isBootstrapping ? (
                    <PageFallback />
                  ) : (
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
                  )
                }
              />
              <Route path="*" element={<Navigate to="/cockpit" replace />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </WorkstationShell>

      <ErrorBoundary
        compact
        title="工作台弹窗"
        resetKeys={[paletteOpen, importOpen, tradeOpen, globalPeekSymbol, editMode]}
      >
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
              sseConnected={sseConnected}
              isOffMarket={isOffMarket}
              onClose={() => setGlobalPeekSymbol(null)}
              onOpenTrade={handleOpenTrade}
            />
          )}

          {(editMode || catalogPage !== null || featureManagerOpen || editingWidget !== null) && (
            <WorkspaceStudioModals />
          )}
        </Suspense>
      </ErrorBoundary>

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
