import React from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { App } from '../App';
import { PreferencesProvider, useKlinePreferences, usePreferences } from '../context/PreferencesContext';
import { WorkspaceLayoutProvider } from '../context/WorkspaceLayoutContext';
import {
  clearCachedState,
  invalidatePortfolioQueries,
  readCachedBootstrap,
  useInvalidatePortfolio,
  useKlinesQuery,
} from '../hooks/useAppQueries';
import { applyLiveQuotesToState } from '../hooks/useLiveStream';
import { useSymbolPrefetch } from '../hooks/useSymbolPrefetch';
import type { SessionInfo, StateResponse } from '../types/api';
import { clearCachedKlines, readCachedKlines } from '../utils/klineCache';

function makeWrapper(qc: QueryClient): React.FC<{ children: React.ReactNode }> {
  return ({ children }) => (
    <QueryClientProvider client={qc}>
      <PreferencesProvider>{children}</PreferencesProvider>
    </QueryClientProvider>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  delete window.FolioApp;
  clearCachedState();
  clearCachedKlines();
});

describe('Full-Stack Optimization Regressions', () => {
  it('applyLiveQuotesToState preserves object identity on no-op price ticks and updates on real changes', () => {
    const baseState = {
      is_demo: false,
      portfolio: {
        cash: 1000,
        market_value: 2000,
        cost_basis: 1500,
        total_assets: 3000,
        unrealized_pl: 500,
        unrealized_pct: 33.33,
        day_change: 20,
        day_change_pct: 1.01,
        positions: [
          {
            symbol: 'NVDA',
            quantity: 10,
            avg_cost: 150,
            cost_basis: 1500,
            last_price: 200,
            prev_close: 198,
            market_value: 2000,
            unrealized_pl: 500,
            unrealized_pct: 33.33,
            day_change: 20,
            day_change_pct: 1.01,
            weight: 100,
            quote_source: 'schwab-wss',
            lots: [{ account_id: 'a1', account: 'A1', broker: 'schwab', quantity: 10, avg_cost: 150, market_value: 2000, share_pct: 100 }],
          },
        ],
      },
    } as unknown as StateResponse;

    // Identical price + source returns exact same reference (0 React re-renders).
    const sameRef = applyLiveQuotesToState(baseState, [
      { symbol: 'NVDA', last_price: 200, source: 'schwab-wss' },
    ]);
    expect(sameRef).toBe(baseState);

    // Real price movement updates position and NAV cleanly.
    const moved = applyLiveQuotesToState(baseState, [
      { symbol: 'NVDA', last_price: 205, source: 'schwab-wss' },
    ]);
    expect(moved).not.toBe(baseState);
    expect(moved?.portfolio.market_value).toBe(2050);
    expect(moved?.portfolio.total_assets).toBe(3050);
  });

  it('useInvalidatePortfolio forces immediate refetch even right after an SSE-throttled invalidation', () => {
    const qc = new QueryClient();
    const invSpy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue(undefined);

    // Simulate an SSE burst invalidating queries at t=0.
    invalidatePortfolioQueries(qc, false);
    const afterFirst = invSpy.mock.calls.length;
    expect(afterFirst).toBeGreaterThan(0);

    // A second non-forced SSE invalidation within 500ms is throttled.
    invalidatePortfolioQueries(qc, false);
    expect(invSpy.mock.calls.length).toBe(afterFirst);

    // Explicit user mutation via useInvalidatePortfolio() MUST bypass the 500ms SSE throttle.
    const { result } = renderHook(() => useInvalidatePortfolio(), { wrapper: makeWrapper(qc) });
    act(() => {
      result.current();
    });
    expect(invSpy.mock.calls.length).toBeGreaterThan(afterFirst);
  });

  it('useSymbolPrefetch reads live session is_demo at execution time and never poisons owner klineCache', async () => {
    const qc = new QueryClient();
    // Mount hook BEFORE ['session'] query data arrives (e.g. cold boot).
    const { result } = renderHook(() => useSymbolPrefetch(true, false), { wrapper: makeWrapper(qc) });

    // Session subsequently resolves as Demo mode.
    qc.setQueryData<SessionInfo>(['session'], {
      mode: 'demo',
      authenticated: false,
      auth_enabled: true,
      is_demo: true,
      has_auth_hint: false,
      user: 'visitor',
      public_demo: true,
      mock: false,
      display_tz: 'Asia/Shanghai',
      refresh_seconds: 30,
      ledger_method: 'hifo',
      version: '4.2.0',
    });

    vi.spyOn(api, 'researchOverview').mockResolvedValue({ symbol: 'NVDA' } as never);
    vi.spyOn(api, 'researchExecutions').mockResolvedValue({ symbol: 'NVDA', open_lots: [], executions: [] } as never);
    vi.spyOn(api, 'klines').mockResolvedValue({
      symbol: 'NVDA',
      ktype: 2,
      source: 'demo',
      bars: [
        { t: 1700000000, o: 100, h: 102, l: 99, c: 101, v: 1000 },
        { t: 1700086400, o: 101, h: 104, l: 100, c: 103, v: 1200 },
      ],
    });

    act(() => {
      result.current.prefetchNow('NVDA');
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Cached bars must be stored strictly in Demo namespace, NEVER in Owner (isDemo=false) namespace!
    expect(readCachedKlines('NVDA', 2, false, true, 360, false)?.bars.length).toBe(2);
    expect(readCachedKlines('NVDA', 2, false, false, 360, false)).toBeUndefined();
  });

  it('splitting KlinePreferencesContext prevents K-line indicator changes from re-rendering core Preferences consumers', () => {
    const qc = new QueryClient();
    let coreRenders = 0;

    const CoreConsumer: React.FC = () => {
      usePreferences();
      coreRenders += 1;
      return null;
    };

    const KlineMutator: React.FC = () => {
      const { setSubInd, updateKlineSettings } = useKlinePreferences();
      return (
        <button
          type="button"
          onClick={() => {
            setSubInd('rsi');
            updateKlineSettings({ boll: true });
          }}
        >
          toggle-kline
        </button>
      );
    };

    const { getByText } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <CoreConsumer />
          <KlineMutator />
        </PreferencesProvider>
      </QueryClientProvider>
    );

    const rendersBefore = coreRenders;
    act(() => {
      getByText('toggle-kline').click();
    });
    expect(coreRenders).toBe(rendersBefore);
  });

  it('useKlinesQuery derives instant 0ms placeholderData for weekly bars from already-loaded daily bars', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData<SessionInfo>(['session'], {
      mode: 'owner',
      authenticated: true,
      auth_enabled: true,
      is_demo: false,
      has_auth_hint: true,
      user: 'admin',
      public_demo: true,
      mock: false,
      display_tz: 'Asia/Shanghai',
      refresh_seconds: 5,
      ledger_method: 'hifo',
      version: '4.2.0',
    });
    const mon = Math.floor(Date.UTC(2025, 11, 1, 6, 0, 0) / 1000);
    qc.setQueryData(['klines', 'NVDA', 2, 'reg', 360, 'latest'], {
      symbol: 'NVDA',
      ktype: 2,
      source: 'schwab',
      bars: [
        { t: mon, o: 100, h: 105, l: 99, c: 104, v: 1000 },
        { t: mon + 86400, o: 104, h: 112, l: 103, c: 110, v: 2000 },
        { t: mon + 7 * 86400, o: 110, h: 118, l: 108, c: 116, v: 3000 },
      ],
    });
    // Keep network pending to verify placeholderData paints on frame 0 without waiting for network
    vi.spyOn(api, 'klines').mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(
      () => useKlinesQuery('NVDA', 3, true, false, 160, '', false, true),
      { wrapper: makeWrapper(qc) }
    );
    expect(result.current.isPlaceholderData).toBe(true);
    expect(result.current.data?.bars).toHaveLength(2);
    expect(result.current.data?.bars[0].c).toBe(110);
    expect(result.current.data?.bars[1].c).toBe(116);
  });

  it('App opens WorkstationShell and Cockpit skeleton immediately before bootstrap resolves (App-First boot)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Keep bootstrap pending to simulate slow/cold mobile network
    vi.spyOn(api, 'bootstrap').mockReturnValue(new Promise(() => {}));
    const stateSpy = vi.spyOn(api, 'state');

    render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider disableCloudSync>
            <MemoryRouter initialEntries={['/cockpit']}>
              <App />
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    // Topbar & navigation open immediately without blocking full-screen initialization spinner
    expect(screen.getByTestId('workstation-topbar')).toBeInTheDocument();
    expect(screen.getByTestId('topbar-market-status')).toHaveTextContent('加载数据中…');
    expect(screen.queryByText(/正在初始化 Folio/)).not.toBeInTheDocument();
    // Cockpit tailored skeleton renders (after lazy chunk resolves) without firing premature /api/v1/state
    await waitFor(() => {
      expect(screen.getByTestId('cockpit-loading-skeleton')).toBeInTheDocument();
    });
    expect(stateSpy).not.toHaveBeenCalled();
  });

  it('Android FolioApp private snapshot hydrates 0ms cold boot, avoids duplicate /api/v1/state, and wipes cleanly', async () => {
    const ownerSession: SessionInfo = {
      mode: 'owner',
      authenticated: true,
      auth_enabled: true,
      is_demo: false,
      has_auth_hint: true,
      user: 'admin',
      public_demo: true,
      mock: false,
      display_tz: 'Asia/Shanghai',
      refresh_seconds: 5,
      ledger_method: 'hifo',
      version: '4.2.0',
    };
    const cachedState = {
      is_demo: false,
      status: { market_session: 'regular', market_label: '盘中交易', mode: 'live', trading: { can_trade: true } },
      pulse: [],
      margin_snapshots: [],
      portfolio: {
        count: 1,
        priced_count: 1,
        cash: 2500,
        market_value: 12500,
        cost_basis: 10000,
        priced_cost_basis: 10000,
        total_assets: 15000,
        unrealized_pl: 2500,
        unrealized_pct: 25,
        day_change: 150,
        day_change_pct: 1.2,
        annual_dividend: 0,
        monthly_dividend: 0,
        portfolio_yield: 0,
        top5_concentration: 100,
        accounts: ['Schwab'],
        account_details: [],
        positions: [
          {
            symbol: 'NVDA',
            description: 'NVIDIA Corp',
            asset_type: 'EQUITY',
            quantity: 100,
            quantity_text: '100',
            avg_cost: 100,
            cost_basis: 10000,
            last_price: 125,
            prev_close: 123.5,
            market_value: 12500,
            unrealized_pl: 2500,
            unrealized_pct: 25,
            day_change: 150,
            day_change_pct: 1.2,
            weight: 100,
            annual_dividend: 0,
            dividend_yield: 0,
            lots: [],
          },
        ],
      },
    } as unknown as StateResponse;

    const nativeJson = JSON.stringify({
      savedAt: Date.now() - 60_000,
      isDemo: false,
      session: ownerSession,
      data: cachedState,
      workspaceLayout: null,
      equityCurve: null,
    });
    const clearBootstrapSnapshot = vi.fn();
    const saveBootstrapSnapshot = vi.fn();
    window.FolioApp = {
      hasLocalBundle: () => true,
      getBootstrapSnapshot: () => nativeJson,
      saveBootstrapSnapshot,
      clearBootstrapSnapshot,
      setBootPrefs: vi.fn(),
    };

    // sessionStorage is empty (simulating Android cold process restart)
    sessionStorage.clear();
    const hydrated = readCachedBootstrap('1m', 'SPY');
    expect(hydrated?.session.mode).toBe('owner');
    expect(hydrated?.state?.portfolio.total_assets).toBe(15000);

    // Keep network bootstrap pending -> app renders cached snapshot immediately + "更新中" badge, ZERO duplicate state fetch
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(api, 'bootstrap').mockReturnValue(new Promise(() => {}));
    const stateSpy = vi.spyOn(api, 'state');

    render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider disableCloudSync>
            <MemoryRouter initialEntries={['/cockpit']}>
              <App />
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    expect(screen.getByTestId('topbar-market-status')).toHaveTextContent('更新中');
    await waitFor(() => {
      expect(screen.getAllByText('NVDA').length).toBeGreaterThan(0);
    });
    expect(stateSpy).not.toHaveBeenCalled();

    // Clearing cached state (logout / session expiry) must immediately wipe native snapshot
    clearCachedState();
    expect(clearBootstrapSnapshot).toHaveBeenCalledTimes(1);
  });

  it('App keeps cached Android snapshot visible with offline retry banner when bootstrap fails offline', async () => {
    const ownerSession: SessionInfo = {
      mode: 'owner',
      authenticated: true,
      auth_enabled: true,
      is_demo: false,
      has_auth_hint: true,
      user: 'admin',
      public_demo: true,
      mock: false,
      display_tz: 'Asia/Shanghai',
      refresh_seconds: 5,
      ledger_method: 'hifo',
      version: '4.2.0',
    };
    const cachedState = {
      is_demo: false,
      status: { market_session: 'closed', market_label: '休市中', mode: 'live', trading: { can_trade: false } },
      pulse: [],
      margin_snapshots: [],
      portfolio: {
        count: 1,
        priced_count: 1,
        cash: 1000,
        market_value: 5000,
        cost_basis: 4500,
        priced_cost_basis: 4500,
        total_assets: 6000,
        unrealized_pl: 500,
        unrealized_pct: 11.11,
        day_change: 0,
        day_change_pct: 0,
        annual_dividend: 0,
        monthly_dividend: 0,
        portfolio_yield: 0,
        top5_concentration: 100,
        accounts: ['IBKR'],
        account_details: [],
        positions: [
          {
            symbol: 'MSFT',
            description: 'Microsoft Corp',
            asset_type: 'EQUITY',
            quantity: 10,
            quantity_text: '10',
            avg_cost: 450,
            cost_basis: 4500,
            last_price: 500,
            prev_close: 500,
            market_value: 5000,
            unrealized_pl: 500,
            unrealized_pct: 11.11,
            day_change: 0,
            day_change_pct: 0,
            weight: 100,
            annual_dividend: 0,
            dividend_yield: 0,
            lots: [],
          },
        ],
      },
    } as unknown as StateResponse;

    window.FolioApp = {
      getBootstrapSnapshot: () =>
        JSON.stringify({
          savedAt: Date.now() - 120_000,
          isDemo: false,
          session: ownerSession,
          data: cachedState,
          workspaceLayout: null,
          equityCurve: null,
        }),
      clearBootstrapSnapshot: vi.fn(),
    };
    sessionStorage.clear();

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    vi.spyOn(api, 'bootstrap').mockRejectedValue(new Error('offline'));

    render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider disableCloudSync>
            <MemoryRouter initialEntries={['/cockpit']}>
              <App />
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('offline-cache-banner')).toBeInTheDocument();
    });
    expect(screen.getAllByText('MSFT').length).toBeGreaterThan(0);
  });

  it('App mounts Cockpit synchronously without lazy fallback flash, notifies FolioApp.onAppReady, and saves compact instant preview', async () => {
    const saveInstantPreview = vi.fn();
    const onAppReady = vi.fn();
    const setDisplayPrefs = vi.fn();
    window.FolioApp = {
      hasLocalBundle: () => true,
      getBootstrapSnapshot: () => '',
      saveBootstrapSnapshot: vi.fn(),
      saveInstantPreview,
      clearBootstrapSnapshot: vi.fn(),
      setBootPrefs: vi.fn(),
      setDisplayPrefs,
      onAppReady,
    };

    const mockBoot = {
      session: {
        mode: 'owner' as const,
        authenticated: true,
        auth_enabled: true,
        is_demo: false,
        has_auth_hint: true,
        user: 'admin',
        public_demo: true,
        mock: false,
        display_tz: 'Asia/Shanghai',
        refresh_seconds: 5,
        ledger_method: 'hifo' as const,
        version: '4.2.0',
      },
      state: {
        is_demo: false,
        status: { market_session: 'regular', market_label: '盘中交易', mode: 'live', trading: { can_trade: true } },
        pulse: [],
        margin_snapshots: [],
        portfolio: {
          count: 1,
          priced_count: 1,
          cash: 2000,
          market_value: 8000,
          cost_basis: 7000,
          priced_cost_basis: 7000,
          total_assets: 10000,
          unrealized_pl: 1000,
          unrealized_pct: 14.29,
          day_change: 120,
          day_change_pct: 1.52,
          annual_dividend: 0,
          monthly_dividend: 0,
          portfolio_yield: 0,
          top5_concentration: 100,
          accounts: ['Schwab'],
          account_details: [],
          positions: [
            {
              symbol: 'AAPL',
              cn_name: '苹果',
              description: 'Apple Inc.',
              asset_type: 'EQUITY',
              quantity: 40,
              quantity_text: '40',
              avg_cost: 175,
              cost_basis: 7000,
              last_price: 200,
              prev_close: 197,
              market_value: 8000,
              unrealized_pl: 1000,
              unrealized_pct: 14.29,
              day_change: 120,
              day_change_pct: 1.52,
              weight: 100,
              annual_dividend: 0,
              dividend_yield: 0,
              lots: [],
            },
          ],
        },
      } as unknown as StateResponse,
      workspace_layout: null,
      equity_curve: {
        range: '1m' as const,
        benchmark: 'SPY',
        rows: [
          {
            granularity: 'daily' as const,
            bucket_key: '2026-11-17',
            day: '2026-11-17',
            ts: 1794873600,
            market_value: 7500,
            cost_basis: 7000,
            unrealized_pl: 500,
            day_change: 50,
            cash: 2000,
            total: 9500,
            priced_count: 1,
            total_count: 1,
            coverage_ratio: 1,
            net_cash_flow: 0,
          },
          {
            granularity: 'daily' as const,
            bucket_key: '2026-12-17',
            day: '2026-12-17',
            ts: 1797465600,
            market_value: 8000,
            cost_basis: 7000,
            unrealized_pl: 1000,
            day_change: 120,
            cash: 2000,
            total: 10000,
            priced_count: 1,
            total_count: 1,
            coverage_ratio: 1,
            net_cash_flow: 0,
          },
        ],
        metrics: null,
      },
    };
    vi.spyOn(api, 'bootstrap').mockResolvedValue(mockBoot);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider disableCloudSync>
            <MemoryRouter initialEntries={['/cockpit']}>
              <App />
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    // Synchronous mount: Cockpit skeleton paints on very first render without lazy "正在加载工作台模块…" flash
    expect(screen.getByTestId('cockpit-loading-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('正在加载工作台模块…')).not.toBeInTheDocument();
    expect(setDisplayPrefs).toHaveBeenCalled();

    await waitFor(() => {
      expect(onAppReady).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(saveInstantPreview).toHaveBeenCalled();
    });
    const preview = JSON.parse(saveInstantPreview.mock.calls[saveInstantPreview.mock.calls.length - 1][0]);
    expect(preview.totalAssets).toBe(10000);
    expect(preview.curvePoints).toEqual([0, 1]);
    expect(preview.topHoldings[0].sym).toBe('AAPL');
  });
});
