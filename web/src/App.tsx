import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, downloadEndpointFile, registerSessionExpiredHandler } from './api/client';
import { usePreferences } from './context/PreferencesContext';
import { clearOwnerWorkspaceCache, useWorkspaceLayout } from './context/WorkspaceLayoutContext';
import { clearCachedState, useInvalidatePortfolio, useSessionQuery, useStateQuery } from './hooks/useAppQueries';
import { useLiveStream } from './hooks/useLiveStream';
import { useGlobalHotkeys } from './hooks/useHotkeys';
import { WorkstationShell } from './components/layout/WorkstationShell';
import type { TradeDraft } from './components/drawers/OrderTicketDrawer';
import { ConfirmDialogHost, ToastHost } from './components/ui/Primitives';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { safeDecodeURIComponent } from './utils/url';

// Route-level & heavy modal/drawer code splitting (P2: dramatic initial bundle reduction)
const CockpitPage = lazy(() => import('./pages/CockpitPage').then((m) => ({ default: m.CockpitPage })));
const PortfolioPage = lazy(() => import('./pages/PortfolioPage').then((m) => ({ default: m.PortfolioPage })));
const ResearchPage = lazy(() => import('./pages/ResearchPage').then((m) => ({ default: m.ResearchPage })));
const LedgerPage = lazy(() => import('./pages/LedgerPage').then((m) => ({ default: m.LedgerPage })));
const RadarPage = lazy(() => import('./pages/RadarPage').then((m) => ({ default: m.RadarPage })));
const LabPage = lazy(() => import('./pages/LabPage').then((m) => ({ default: m.LabPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const LoginPage = lazy(() => import('./pages/LoginPage').then((m) => ({ default: m.LoginPage })));

const OrderTicketDrawer = lazy(() =>
  import('./components/drawers/OrderTicketDrawer').then((m) => ({ default: m.OrderTicketDrawer }))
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
    <div className="h-8 w-48 rounded-xl animate-pulse" style={{ backgroundColor: 'var(--surface-subtle)' }} />
    <div className="h-36 rounded-[var(--radius-card)] animate-pulse" style={{ backgroundColor: 'var(--surface)' }} />
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div className="h-48 rounded-[var(--radius-card)] animate-pulse" style={{ backgroundColor: 'var(--surface)' }} />
      <div className="h-48 rounded-[var(--radius-card)] animate-pulse" style={{ backgroundColor: 'var(--surface)' }} />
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
  const { toast, confirm } = usePreferences();
  const { syncSessionMode } = useWorkspaceLayout();
  const invalidate = useInvalidatePortfolio();
  const prevModeRef = useRef<string | null>(null);

  const { data: session, isLoading: sessionLoading } = useSessionQuery();
  const canLoadPortfolio = Boolean(
    session && (session.authenticated || session.is_demo) && location.pathname !== '/login'
  );
  const { connected: sseConnected, livePulse } = useLiveStream(canLoadPortfolio, Boolean(session?.is_demo));
  const { data: state, isLoading: stateLoading } = useStateQuery(
    canLoadPortfolio,
    Boolean(session?.is_demo),
    sseConnected
  );

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [tradeDraft, setTradeDraft] = useState<TradeDraft | null>(null);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    if (!session) return;
    // Isolate Demo vs Owner workspace layouts & wipe cross-mode React Query cache on any identity transition
    syncSessionMode(session.mode);
    if (prevModeRef.current && prevModeRef.current !== session.mode) {
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
    }
    prevModeRef.current = session.mode;

    if (location.pathname !== '/login' && (session.mode === 'expired' || session.mode === 'anonymous')) {
      if (session.mode === 'expired') {
        clearCachedState();
        clearOwnerWorkspaceCache();
      }
      navigate('/login', { replace: true });
    }
  }, [session, location.pathname, navigate, qc, syncSessionMode]);

  useEffect(() => {
    registerSessionExpiredHandler((_code, msg) => {
      clearCachedState();
      clearOwnerWorkspaceCache();
      qc.clear();
      toast(msg || '登录会话已过期，请重新登录', 'warning');
      void qc.invalidateQueries({ queryKey: ['session'] });
      navigate('/login', { replace: true });
    });
  }, [navigate, qc, toast]);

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
    } else if (p.startsWith('/settings')) {
      document.title = '系统设置 · Folio';
    } else if (p === '/login') {
      document.title = '登录 · Folio';
    } else {
      document.title = '驾驶舱 · Folio v4';
    }
  }, [location.pathname]);

  useGlobalHotkeys(
    useCallback(() => setPaletteOpen((o) => !o), []),
    paletteOpen || importOpen || tradeOpen
  );

  const isDemoMode = Boolean(session?.is_demo || state?.is_demo);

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
      clearCachedState();
      clearOwnerWorkspaceCache();
      qc.clear();
      toast('已安全退出并吊销本次会话', 'info');
      navigate('/login', { replace: true });
    }
  }, [confirm, qc, toast, navigate]);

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

  const handleOpenResearch = useCallback(
    (sym: string) => {
      const clean = sym.trim().toUpperCase();
      if (!clean) return;
      navigate(`/research/${encodeURIComponent(clean)}`);
    },
    [navigate]
  );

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
        <span
          className="inline-flex h-12 w-12 items-center justify-center rounded-2xl text-xl font-black text-white animate-pulse"
          style={{
            background: 'linear-gradient(135deg, var(--accent) 0%, #c26bff 100%)',
            boxShadow: '0 12px 32px -10px var(--accent)',
          }}
        >
          F
        </span>
        <span className="text-[13px] font-medium">正在初始化 Folio Workstation v4…</span>
      </div>
    );
  }

  const isDemo = Boolean(session?.is_demo || state?.is_demo);
  const canTrade = !isDemo && Boolean(state?.status?.trading?.can_trade);
  const isCsvMode = state?.status?.mode === 'csv';
  const positions = state?.portfolio?.positions ?? [];

  return (
    <ErrorBoundary>
      <WorkstationShell
        session={session}
        state={state}
        livePulse={livePulse}
        sseConnected={sseConnected}
        isDemo={isDemo}
        syncing={syncing}
        onSync={() => void handleSync('full')}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenTrade={() => handleOpenTrade()}
        onLogout={() => void handleLogout()}
      >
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
                  onQuickPeek={handleOpenResearch}
                  onOpenTrade={handleOpenTrade}
                  onSync={() => void handleSync('full')}
                />
              }
            />
            <Route
              path="/portfolio"
              element={
                <PortfolioPage
                  state={state}
                  canTrade={canTrade}
                  onQuickPeek={handleOpenResearch}
                  onOpenTrade={handleOpenTrade}
                  onSync={() => void handleSync('full')}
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
                  onSync={() => void handleSync('full')}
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
                  onSync={() => void handleSync('full')}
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
                  onOpenTrade={handleOpenTrade}
                  onSync={() => void handleSync('full')}
                />
              }
            />
            <Route
              path="/radar"
              element={
                <RadarPage
                  state={state}
                  canTrade={canTrade}
                  onQuickPeek={handleOpenResearch}
                  onOpenTrade={handleOpenTrade}
                  onSync={() => void handleSync('full')}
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
                  onLogout={() => void handleLogout()}
                />
              }
            />
            <Route path="*" element={<Navigate to="/cockpit" replace />} />
          </Routes>
        </Suspense>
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
            onSync={() => void handleSync('full')}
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

        <WorkspaceStudioModals />
      </Suspense>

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
