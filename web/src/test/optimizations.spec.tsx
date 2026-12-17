import React from 'react';
import { act, render, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { PreferencesProvider, useKlinePreferences, usePreferences } from '../context/PreferencesContext';
import { invalidatePortfolioQueries, useInvalidatePortfolio, useKlinesQuery } from '../hooks/useAppQueries';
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
});
