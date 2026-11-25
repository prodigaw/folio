import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, downloadEndpointFile, registerSessionExpiredHandler } from './api/client';
import { usePreferences } from './context/PreferencesContext';
import { clearCachedState, useInvalidatePortfolio, useSessionQuery, useStateQuery } from './hooks/useAppQueries';
import { useLiveStream } from './hooks/useLiveStream';
import { useGlobalHotkeys } from './hooks/useHotkeys';
import { WorkstationShell } from './components/layout/WorkstationShell';
import type { TradeDraft } from './components/drawers/OrderTicketDrawer';
import { ConfirmDialogHost, ToastHost } from './components/ui/Primitives';
import { ErrorBoundary } from './components/ui/ErrorBoundary';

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
  <div className="py-16 flex items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>
    正在加载工作台模块…
  </div>
);

export const App: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = usePreferences();
  const invalidate = useInvalidatePortfolio();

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
    if (location.pathname !== '/login' && (session.mode === 'expired' || session.mode === 'anonymous')) {
      if (session.mode === 'expired') {
        clearCachedState();
      }
      navigate('/login', { replace: true });
    }
  }, [session, location.pathname, navigate]);

  useEffect(() => {
    registerSessionExpiredHandler((_code, msg) => {
      clearCachedState();
      toast(msg || '登录会话已过期，请重新登录', 'warning');
      void qc.invalidateQueries({ queryKey: ['session'] });
      navigate('/login', { replace: true });
    });
  }, [navigate, qc, toast]);

  useEffect(() => {
    const p = location.pathname;
    if (p.startsWith('/research/')) {
      document.title = `${decodeURIComponent(p.slice(10)).toUpperCase()} 投研 · Folio`;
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

  const handleSync = useCallback(
    async (what: 'full' | 'positions' | 'quotes' | 'watchlist' | 'transactions' | 'benchmarks' = 'full') => {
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
    [invalidate, toast]
  );

  const handleExportCsv = useCallback(() => {
    const fname = session?.is_demo ? 'folio_demo_positions.csv' : 'folio_positions.csv';
    void downloadEndpointFile('/api/v1/export.csv', fname).catch((err) => {
      toast(err instanceof ApiError ? err.message : '导出失败', 'danger');
    });
  }, [session, toast]);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      clearCachedState();
      qc.clear();
      toast('已安全退出并吊销本次会话', 'info');
      navigate('/login', { replace: true });
    }
  }, [qc, toast, navigate]);

  const handleOpenTrade = useCallback((draft?: TradeDraft) => {
    setTradeDraft(draft ?? {});
    setTradeOpen(true);
  }, []);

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
      <div className="min-h-dvh flex items-center justify-center text-xs" style={{ backgroundColor: 'var(--bg)', color: 'var(--text-muted)' }}>
        正在初始化 Folio Workstation v4…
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
                  onOpenImportCsv={() => setImportOpen(true)}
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
            onOpenImportCsv={() => setImportOpen(true)}
            onOpenTrade={handleOpenTrade}
          />
        )}

        {importOpen && <ImportCsvModal open={importOpen} onClose={() => setImportOpen(false)} />}

        {tradeOpen && (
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
  const sym = loc.pathname.replace(/^\/s\//, '');
  return <Navigate to={`/research/${sym}`} replace />;
};
