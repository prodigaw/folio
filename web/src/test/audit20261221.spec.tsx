import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesProvider } from '../context/PreferencesContext';
import { WorkspaceLayoutProvider } from '../context/WorkspaceLayoutContext';
import { WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import { OrderTicketDrawer } from '../components/drawers/OrderTicketDrawer';
import { api, clearBootPrefetches } from '../api/client';
import { aggregateKlineBars, resetKlineCacheForTest, readCachedKlines, writeCachedKlines } from '../utils/klineCache';
import type { KlineBar, StateResponse } from '../types/api';

describe('Audit 2026-12-21 regressions', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    clearBootPrefetches();
    resetKlineCacheForTest();
  });

  it('never shows the empty-layout card when widgets are filtered out by mobile tab (FE-P1-01)', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <WorkspaceGrid
              page="cockpit"
              filterWidget={() => false}
              renderWidget={(w) => <div key={w.id}>{w.type}</div>}
            />
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    expect(screen.queryByText(/当前没有已启用的组件/)).not.toBeInTheDocument();
  });

  it('clears all window.__FOLIO_*_PREFETCH__ slots on clearBootPrefetches() (FE-P1-03)', () => {
    window.__FOLIO_BOOT_PREFETCH__ = { ts: Date.now(), cr: '1m', cb: 'SPY', p: Promise.resolve(null) };
    window.__FOLIO_KLINE_PREFETCH__ = { ts: Date.now(), sym: 'AAPL', kt: 2, ext: false, num: 360, p: Promise.resolve(null) };
    window.__FOLIO_OVERVIEW_PREFETCH__ = { ts: Date.now(), sym: 'AAPL', p: Promise.resolve(null) };
    window.__FOLIO_EXEC_PREFETCH__ = { ts: Date.now(), sym: 'AAPL', p: Promise.resolve(null) };

    clearBootPrefetches();

    expect(window.__FOLIO_BOOT_PREFETCH__).toBeUndefined();
    expect(window.__FOLIO_KLINE_PREFETCH__).toBeUndefined();
    expect(window.__FOLIO_OVERVIEW_PREFETCH__).toBeUndefined();
    expect(window.__FOLIO_EXEC_PREFETCH__).toBeUndefined();
  });

  it('throws ApiError from __httpError prefetch without issuing a duplicate fetch (FE-P2-03)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    window.__FOLIO_OVERVIEW_PREFETCH__ = {
      ts: Date.now(),
      sym: 'NVDA',
      p: Promise.resolve({
        __httpError: true,
        status: 503,
        body: { ok: false, error: { code: 'upstream_down', message: 'service busy' } },
      }),
    };

    await expect(api.researchOverview('NVDA')).rejects.toMatchObject({ status: 503, code: 'upstream_down' });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('aligns 60m aggregateKlineBars to :30 US market hour and merges fresher shorter cache slices (FE-P2-02)', () => {
    // 2026-12-18 14:30:00 UTC (09:30 ET) and 14:31:00 UTC
    const t0 = Math.floor(Date.UTC(2026, 11, 18, 14, 30, 0) / 1000);
    const t1 = t0 + 60;
    const t2 = t0 + 3600; // 15:30:00 UTC (10:30 ET)
    const bars1m: KlineBar[] = [
      { t: t0, o: 100, h: 102, l: 99, c: 101, v: 10 },
      { t: t1, o: 101, h: 103, l: 100, c: 102, v: 20 },
      { t: t2, o: 102, h: 104, l: 101, c: 103, v: 30 },
    ];
    const bars60 = aggregateKlineBars(bars1m, 8);
    expect(bars60).toHaveLength(2);
    expect(bars60[0].t).toBe(t0);
    expect(bars60[0].v).toBe(30);
    expect(bars60[1].t).toBe(t2);

    // Fuller cached daily slice (3 bars) + fresher 1-bar tail update should merge to 4 bars instead of dropping
    const day0 = Math.floor(Date.UTC(2026, 11, 14, 21, 0, 0) / 1000);
    writeCachedKlines(
      {
        symbol: 'AAPL',
        ktype: 2,
        source: 'schwab',
        bars: [
          { t: day0, o: 10, h: 11, l: 9, c: 10.5, v: 100 },
          { t: day0 + 86400, o: 10.5, h: 12, l: 10, c: 11.5, v: 110 },
          { t: day0 + 2 * 86400, o: 11.5, h: 12.5, l: 11, c: 12, v: 120 },
        ],
      },
      false,
      false
    );
    writeCachedKlines(
      {
        symbol: 'AAPL',
        ktype: 2,
        source: 'schwab',
        bars: [{ t: day0 + 3 * 86400, o: 12, h: 13, l: 11.8, c: 12.8, v: 150 }],
      },
      false,
      false
    );
    const merged = readCachedKlines('AAPL', 2, false, false);
    expect(merged?.bars).toHaveLength(4);
    expect(merged?.bars[3].c).toBe(12.8);
  });

  it('clears < 1 share quantity on whole-share Schwab account instead of rounding UP to 1 (FE-P2-04)', async () => {
    vi.spyOn(api, 'tradeAccounts').mockResolvedValue({
      mode: 'live',
      accounts: [
        {
          account_id: 'schwab-1',
          account_hash: 'schwab-1',
          broker: 'schwab',
          broker_label: 'Charles Schwab',
          account: '…1111',
          type: 'MARGIN',
          buying_power: 10000,
          cash_available: 10000,
          liquidation_value: 11000,
          positions: { AAPL: 5 },
          capabilities: {
            fractional_shares: false,
            dollar_orders: false,
            extended_hours: true,
            transactions: true,
            margin_metrics: true,
            live_stream: true,
          },
        },
      ],
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const mockState = { portfolio: { positions: [{ symbol: 'AAPL', last_price: 200 }] } } as unknown as StateResponse;

    await act(async () => {
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <PreferencesProvider>
              <OrderTicketDrawer
                open
                onClose={() => {}}
                state={mockState}
                draft={{ symbol: 'AAPL', side: 'BUY', quantity: 0.5, account_hash: 'schwab-1', order_mode: 'SHARES' }}
              />
            </PreferencesProvider>
          </MemoryRouter>
        </QueryClientProvider>
      );
    });

    const qtyInput = (await screen.findByDisplayValue('')) as HTMLInputElement;
    expect(qtyInput.value).toBe('');
  });
});
