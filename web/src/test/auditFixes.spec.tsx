import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesProvider } from '../context/PreferencesContext';
import { WorkspaceLayoutProvider, useWorkspaceLayout } from '../context/WorkspaceLayoutContext';
import { OrderTicketDrawer } from '../components/drawers/OrderTicketDrawer';
import { TaxHarvestPanel } from '../components/tax/TaxHarvestPanel';
import { SettingsPage } from '../pages/SettingsPage';
import { Button, Modal, SelectPopover, Switch, hasOpenOverlay } from '../components/ui/Primitives';
import { clearPersistedDrawings, loadPersistedDrawings, savePersistedDrawings } from '../components/charts/klineUtils';
import { scopePortfolio } from '../utils/portfolioScope';
import { api } from '../api/client';
import type { PortfolioSummary, TaxHarvestReport, TradeAccount } from '../types/api';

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

  it('scopePortfolio slices cash_detail.by_account to active scope and formats fractional sum cleanly', () => {
    const portfolio: PortfolioSummary = {
      count: 1,
      priced_count: 1,
      coverage_ratio: 1,
      market_value: 12000,
      cost_basis: 10000,
      priced_cost_basis: 10000,
      unrealized_pl: 2000,
      unrealized_pct: 20,
      day_change: 100,
      day_change_pct: 0.5,
      cash: 8000,
      total_assets: 20000,
      annual_dividend: 120,
      monthly_dividend: 10,
      portfolio_yield: 1.0,
      top5_concentration: 100,
      accounts: ['Schwab …1111', 'IBKR …2222'],
      account_details: [
        { account_id: 'acct-s', broker: 'schwab', account_label: 'Schwab …1111', cash: 3000, market_value: 5000, total_assets: 8000, position_count: 1 },
        { account_id: 'acct-i', broker: 'ibkr', account_label: 'IBKR …2222', cash: 5000, market_value: 7000, total_assets: 12000, position_count: 1 },
      ],
      cash_detail: {
        total: 8000,
        by_account: { 'Schwab …1111': 3000, 'IBKR …2222': 5000 },
      },
      positions: [
        {
          symbol: 'NVDA',
          description: 'NVIDIA',
          asset_type: 'EQUITY',
          sector: 'Technology',
          quantity: 0.3,
          quantity_text: '0.3',
          avg_cost: 100,
          cost_basis: 30,
          last_price: 120,
          prev_close: 118,
          change_pct: 1.69,
          day_change: 1,
          market_value: 36,
          unrealized_pl: 6,
          unrealized_pct: 20,
          weight: 100,
          annual_dividend: 0,
          dividend_yield: 0,
          lots: [
            { account_id: 'acct-s', account: 'Schwab …1111', broker: 'schwab', quantity: 0.1, quantity_text: '0.1', avg_cost: 100, cost_basis: 10, market_value: 12, unrealized_pl: 2 },
            { account_id: 'acct-i', account: 'IBKR …2222', broker: 'ibkr', quantity: 0.2, quantity_text: '0.2', avg_cost: 100, cost_basis: 20, market_value: 24, unrealized_pl: 4 },
          ],
        },
      ],
    } as unknown as PortfolioSummary;

    const schwabOnly = scopePortfolio(portfolio, { accountScope: 'acct-s' });
    expect(schwabOnly).not.toBeNull();
    if (!schwabOnly) return;
    expect(schwabOnly.portfolio.cash_detail?.total).toBe(3000);
    expect(Object.keys(schwabOnly.portfolio.cash_detail?.by_account ?? {})).toEqual(['Schwab …1111']);
    expect(schwabOnly.portfolio.account_details?.map((a) => a.account_id)).toEqual(['acct-s']);

    // Multi-lot 0.1 + 0.2 under broker filter must not expose IEEE-754 noise "0.30000000000000004"
    const scopedPair = scopePortfolio(
      {
        ...portfolio,
        positions: [
          {
            ...portfolio.positions[0],
            lots: [
              portfolio.positions[0].lots[0],
              { ...portfolio.positions[0].lots[1], account_id: 'acct-s', broker: 'schwab', account: 'Schwab …1111' },
            ],
          },
        ],
      },
      { accountScope: 'acct-s' }
    );
    expect(scopedPair).not.toBeNull();
    if (!scopedPair) return;
    expect(scopedPair.positions[0]?.quantity_text).toBe('0.3');
  });

  it('SelectPopover Escape closes popover without dismissing parent Modal', async () => {
    const onModalClose = vi.fn();
    render(
      <Modal open={true} onClose={onModalClose} title="测试弹窗">
        <SelectPopover
          value="a"
          onChange={() => {}}
          ariaLabel="测试下拉"
          testId="nested-select"
          options={[
            { value: 'a', label: '选项 A' },
            { value: 'b', label: '选项 B' },
          ]}
        />
      </Modal>
    );

    const trigger = screen.getByTestId('nested-select');
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });
    expect(onModalClose).not.toHaveBeenCalled();
  });

  it('WorkspaceLayoutProvider does not overwrite cloud layout or fire unsolicited PUT on fallback hydration', async () => {
    const getSpy = vi.spyOn(api, 'getWorkspaceLayout').mockResolvedValue({
      synced: true,
      readonly: false,
      updated_at: '2026-12-09T10:00:00Z',
      layout: {
        version: 2,
        activePreset: 'compact_trader',
        appearance: { density: 'compact', canvasWidth: 'wide', fontScale: 'sm', sidebarWidth: 216 },
      },
    } as never);
    const saveSpy = vi.spyOn(api, 'saveWorkspaceLayout').mockResolvedValue({ synced: true, updated_at: '2026-12-09T10:01:00Z' } as never);

    const Probe = () => {
      const { layout, syncSessionMode } = useWorkspaceLayout();
      return (
        <div>
          <span data-testid="preset">{layout.activePreset}</span>
          <button type="button" onClick={() => syncSessionMode('owner')}>
            sync-owner
          </button>
        </div>
      );
    };

    render(
      <WorkspaceLayoutProvider disableCloudSync={false}>
        <Probe />
      </WorkspaceLayoutProvider>
    );

    fireEvent.click(screen.getByText('sync-owner'));
    await waitFor(() => {
      expect(getSpy).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId('preset').textContent).toBe('compact_trader');
    });
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('Button uses hover-safe classes, Switch avoids bg-white, SelectPopover uses overlayStack, and logout clears drawings', async () => {
    const { container } = render(
      <div>
        <Button variant="secondary" data-testid="sec-btn">
          次要按钮
        </Button>
        <Switch checked={true} onChange={() => {}} label="开关" />
        <SelectPopover
          value="a"
          onChange={() => {}}
          ariaLabel="独立下拉"
          testId="stack-select"
          options={[
            { value: 'a', label: 'A' },
            { value: 'b', label: 'B' },
          ]}
        />
      </div>
    );

    const btn = screen.getByTestId('sec-btn');
    expect(btn.style.backgroundColor).toBe('');
    expect(btn.style.color).toBe('');
    expect(btn.className).toContain('hover:bg-[var(--surface-hover)]');

    const knob = container.querySelector('[role="switch"] span');
    expect(knob?.className ?? '').not.toContain('bg-white');

    expect(hasOpenOverlay()).toBe(false);
    fireEvent.click(screen.getByTestId('stack-select'));
    expect(hasOpenOverlay()).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(hasOpenOverlay()).toBe(false);
    });

    savePersistedDrawings('NVDA', [{ name: 'segment', points: [{ timestamp: 1700000000000, value: 100 }] }]);
    expect(loadPersistedDrawings('NVDA')).toHaveLength(1);
    clearPersistedDrawings();
    expect(loadPersistedDrawings('NVDA')).toHaveLength(0);
  });
});
