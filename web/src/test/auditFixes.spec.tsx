import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesProvider } from '../context/PreferencesContext';
import { WorkspaceLayoutProvider } from '../context/WorkspaceLayoutContext';
import { OrderTicketDrawer } from '../components/drawers/OrderTicketDrawer';
import { TaxHarvestPanel } from '../components/tax/TaxHarvestPanel';
import { SettingsPage } from '../pages/SettingsPage';
import { api } from '../api/client';
import type { TaxHarvestReport, TradeAccount } from '../types/api';

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
    },
  });
}

describe('Audit Regression Fixes (2026-12-07)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('OrderTicketDrawer preserves DOLLARS and fractional draft while tradeAccounts are loading', async () => {
    let resolveAccounts!: (v: { accounts: TradeAccount[]; mode: string }) => void;
    const pendingAccounts = new Promise<{ accounts: TradeAccount[]; mode: string }>((res) => {
      resolveAccounts = res;
    });
    vi.spyOn(api, 'tradeAccounts').mockReturnValue(pendingAccounts);
    vi.spyOn(api, 'researchOrderBook').mockResolvedValue({
      symbol: 'NVDA',
      source: 'mock',
      as_of: '2026-12-07T15:00:00Z',
      bids: [],
      asks: [],
    } as never);
    vi.spyOn(api, 'researchOverview').mockResolvedValue({
      symbol: 'NVDA',
      quote: { last: 120, prev_close: 118 },
    } as never);

    const qc = makeClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <MemoryRouter>
            <OrderTicketDrawer
              open={true}
              onClose={() => {}}
              draft={{
                symbol: 'NVDA',
                side: 'BUY',
                order_mode: 'DOLLARS',
                cash_amount: 350,
                account_hash: 'U-IBKR-1',
              }}
            />
          </MemoryRouter>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    // While accounts are still loading, the DOLLARS input ($350) must stay intact
    const cashInput = await screen.findByLabelText('委托金额 USD');
    expect((cashInput as HTMLInputElement).value).toBe('350');

    // Resolve accounts with IBKR fractional + dollar order capabilities
    await act(async () => {
      resolveAccounts({
        mode: 'mock',
        accounts: [
          {
            account_hash: 'U-IBKR-1',
            account: 'IBKR …1234',
            broker: 'ibkr',
            broker_label: 'Interactive Brokers',
            account_type: 'INDIVIDUAL',
            buying_power: 10000,
            stock_bp: 10000,
            cash: 5000,
            equity: 15000,
            positions: { NVDA: 2.5 },
            capabilities: {
              fractional_shares: true,
              dollar_orders: true,
              extended_hours: true,
              supported_order_types: ['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT'],
            },
          } as unknown as TradeAccount,
        ],
      });
    });

    await waitFor(() => {
      expect((screen.getByLabelText('委托金额 USD') as HTMLInputElement).value).toBe('350');
    });

    // Also verify fractional SHARES draft is preserved for IBKR
    rerender(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <MemoryRouter>
            <OrderTicketDrawer
              open={true}
              onClose={() => {}}
              draft={{
                symbol: 'NVDA',
                side: 'SELL',
                order_mode: 'SHARES',
                quantity: 0.375,
                account_hash: 'U-IBKR-1',
              }}
            />
          </MemoryRouter>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect((screen.getByLabelText('委托股数') as HTMLInputElement).value).toBe('0.375');
    });
  });

  it('TaxHarvestPanel disables quick-sell button for sub-1-share non-fractional lot', async () => {
    const report: TaxHarvestReport = {
      short_term_rate_pct: 35,
      long_term_rate_pct: 15,
      total_harvest_loss: -8.4,
      total_est_savings: 2.94,
      clean_est_savings: 2.94,
      candidate_count: 1,
      wash_sale_flagged: 0,
      note: '',
      candidates: [
        {
          lot_id: 'lot-frac-schwab',
          symbol: 'SCHD',
          broker: 'schwab',
          account_id: 'acct-schwab-1',
          account_label: 'Schwab …4402',
          fractional_supported: false,
          open_date: '2026-08-01',
          holding_days: 128,
          term: 'SHORT',
          quantity: 0.42,
          unit_cost: 100,
          current_price: 80,
          cost_basis: 42,
          market_value: 33.6,
          unrealized_loss: -8.4,
          loss_pct: -20,
          est_tax_savings: 2.94,
          wash_sale_risk: false,
          wash_sale_reason: '',
          replacement_tickers: ['VYM'],
        },
      ],
    };
    vi.spyOn(api, 'labTaxHarvest').mockResolvedValue(report);
    const onOpenTrade = vi.fn();

    render(
      <QueryClientProvider client={makeClient()}>
        <PreferencesProvider>
          <MemoryRouter>
            <TaxHarvestPanel
              enabled={true}
              hasPortfolio={true}
              canTrade={true}
              onOpenTrade={onOpenTrade}
            />
          </MemoryRouter>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    const btns = await screen.findAllByRole('button', { name: '预检卖出' });
    expect(btns.length).toBeGreaterThan(0);
    for (const btn of btns) {
      expect(btn).toBeDisabled();
      expect(btn.getAttribute('title')).toContain('不足 1 整股');
    }
    expect(onOpenTrade).not.toHaveBeenCalled();
  });

  it('SettingsPage updates kline zoom reset button reactively via useKlineZoom', async () => {
    localStorage.setItem('folio.klineZoomScales.v1', JSON.stringify({ day: 12.5, week: 8.0 }));
    vi.spyOn(api, 'settings').mockResolvedValue({} as never);
    vi.spyOn(api, 'metrics').mockResolvedValue({} as never);

    render(
      <QueryClientProvider client={makeClient()}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <MemoryRouter initialEntries={['/settings?tab=prefs']}>
              <SettingsPage
                isDemo={true}
                sseConnected={false}
                onSync={async () => {}}
                onExportCsv={() => {}}
                onOpenImportCsv={() => {}}
                onLogout={() => {}}
              />
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    const resetBtn = await screen.findByRole('button', { name: /重置缩放\s*\(2\)/ });
    expect(resetBtn).toBeEnabled();
    fireEvent.click(resetBtn);

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /重置缩放\s*\(2\)/ })).toBeNull();
    });
  });

  it('PreferencesProvider falls back safely on corrupted localStorage enum values', () => {
    localStorage.setItem('folio.theme', 'invalid-theme');
    localStorage.setItem('folio.updown', 'mars');
    localStorage.setItem('folio.tableView', 'broken');
    localStorage.setItem('folio.posLayout', 'grid-99');
    localStorage.setItem('folio.curveBenchmark', 'DOGE');
    localStorage.setItem('folio.ledgerMethod', 'lifo');

    render(
      <PreferencesProvider>
        <div data-testid="ok">mounted</div>
      </PreferencesProvider>
    );
    expect(screen.getByTestId('ok')).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.dataset.updown).toBe('us');
  });
});
