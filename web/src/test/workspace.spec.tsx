import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesProvider } from '../context/PreferencesContext';
import {
  buildPresetPages,
  LAYOUT_PRESETS,
  useWorkspaceLayout,
  WorkspaceLayoutProvider,
  type PageKey,
} from '../context/WorkspaceLayoutContext';
import { WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import { CustomWidgetRenderer } from '../components/workspace/CustomWidgets';
import { WorkspaceStudioModals } from '../components/workspace/WorkspaceStudioModals';
import { CockpitPage } from '../pages/CockpitPage';
import { PortfolioPage } from '../pages/PortfolioPage';
import { api } from '../api/client';
import type { StateResponse } from '../types/api';

const StudioTestHarness: React.FC = () => {
  const {
    layout,
    editMode,
    setEditMode,
    addWidget,
    updateWidget,
    removeWidget,
    applyPreset,
    toggleNavItem,
    renameNavItem,
    exportConfigJson,
    importConfigJson,
  } = useWorkspaceLayout();

  return (
    <div>
      <div data-testid="widget-count">{layout.pages.cockpit.length}</div>
      <div data-testid="density">{layout.appearance.density}</div>
      <div data-testid="nav-cockpit-label">{layout.features.navItems.find((n) => n.id === 'cockpit')?.label}</div>
      <div data-testid="nav-enabled-count">{layout.features.navItems.filter((n) => n.enabled).length}</div>

      <button type="button" onClick={() => setEditMode(!editMode)}>
        toggle-edit
      </button>
      <button
        type="button"
        onClick={() => addWidget('cockpit', 'custom_goal', { title: '百万美金目标', span: 6, config: { metric: 'total_assets', target: 1000000 } })}
      >
        add-goal
      </button>
      <button
        type="button"
        onClick={() => {
          const first = layout.pages.cockpit[0];
          if (first) updateWidget('cockpit', first.id, { span: 6, customHeight: 340, title: '已修改标题' });
        }}
      >
        modify-first
      </button>
      <button
        type="button"
        onClick={() => {
          const last = layout.pages.cockpit[layout.pages.cockpit.length - 1];
          if (last) removeWidget('cockpit', last.id);
        }}
      >
        remove-last
      </button>
      <button type="button" onClick={() => applyPreset('compact_trader')}>
        preset-trader
      </button>
      <button type="button" onClick={() => toggleNavItem('radar')}>
        toggle-radar-nav
      </button>
      <button type="button" onClick={() => renameNavItem('cockpit', '主控台')}>
        rename-cockpit
      </button>
      <button
        type="button"
        onClick={() => {
          const raw = exportConfigJson();
          importConfigJson(raw);
        }}
      >
        roundtrip-json
      </button>

      <WorkspaceGrid
        page="cockpit"
        renderWidget={(w) =>
          w.type.startsWith('custom_') ? (
            <CustomWidgetRenderer page="cockpit" widget={w} canTrade={false} />
          ) : (
            <div>{w.title || w.type}</div>
          )
        }
      />
      <WorkspaceStudioModals />
    </div>
  );
};

describe('Modular Workspace Layout & Component Studio', () => {
  it('supports adding, resizing, modifying, deleting widgets, toggling/renaming features, and presets', () => {
    localStorage.clear();
    render(
      <MemoryRouter>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <StudioTestHarness />
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </MemoryRouter>
    );

    const initialCount = Number(screen.getByTestId('widget-count').textContent);
    expect(initialCount).toBeGreaterThanOrEqual(6);

    // Enable layout edit mode and verify Studio Toolbar appears
    fireEvent.click(screen.getByText('toggle-edit'));
    expect(screen.getByTestId('layout-studio-toolbar')).toBeInTheDocument();

    // Add custom goal widget
    fireEvent.click(screen.getByText('add-goal'));
    expect(Number(screen.getByTestId('widget-count').textContent)).toBe(initialCount + 1);
    expect(screen.getAllByText('百万美金目标').length).toBeGreaterThan(0);

    // Modify first widget title, span & height
    fireEvent.click(screen.getByText('modify-first'));
    expect(screen.getAllByText('已修改标题').length).toBeGreaterThan(0);

    // Delete last widget (the newly added goal)
    fireEvent.click(screen.getByText('remove-last'));
    expect(Number(screen.getByTestId('widget-count').textContent)).toBe(initialCount);

    // Apply preset & verify density update
    fireEvent.click(screen.getByText('preset-trader'));
    expect(screen.getByTestId('density').textContent).toBe('compact');

    // Toggle & rename navigation features
    fireEvent.click(screen.getByText('toggle-radar-nav'));
    expect(Number(screen.getByTestId('nav-enabled-count').textContent)).toBe(4);
    fireEvent.click(screen.getByText('rename-cockpit'));
    expect(screen.getByTestId('nav-cockpit-label').textContent).toBe('主控台');

    // JSON round-trip export/import preserves state
    fireEvent.click(screen.getByText('roundtrip-json'));
    expect(screen.getByTestId('nav-cockpit-label').textContent).toBe('主控台');
  });

  it('heals stale narrow custom spans for wide tables and keeps Portfolio holdings matrix full 12-column width', () => {
    localStorage.clear();
    localStorage.setItem(
      'folio.workspace.layout.v1',
      JSON.stringify({
        version: 2,
        activePreset: 'custom',
        pages: {
          cockpit: [{ id: 'ck-curve', type: 'equity_curve', span: 3, size: 'md' }],
          portfolio: [
            { id: 'pf-holdings', type: 'portfolio_holdings', span: 3, size: 'auto' },
            { id: 'pf-alloc', type: 'portfolio_allocation', span: 4, size: 'auto' },
          ],
          research: [{ id: 'res-chart', type: 'research_chart', span: 3, size: 'lg' }],
          ledger: [{ id: 'led-tx', type: 'ledger_transactions', span: 3, size: 'auto' }],
          radar: [{ id: 'rad-watch', type: 'radar_watchlist', span: 3, size: 'auto' }],
        },
      })
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let capturedLayout: ReturnType<typeof useWorkspaceLayout>['layout'] | null = null;
    const Probe: React.FC = () => {
      capturedLayout = useWorkspaceLayout().layout;
      return null;
    };

    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/portfolio']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <Probe />
              <PortfolioPage canTrade={false} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Corrupted narrow spans are healed to readable minimums on hydration
    expect(capturedLayout!.pages.portfolio[0].span).toBe(12);
    expect(capturedLayout!.pages.cockpit[0].span).toBe(8);
    expect(capturedLayout!.pages.research[0].span).toBe(6);
    expect(capturedLayout!.pages.ledger[0].span).toBe(12);
    expect(capturedLayout!.pages.radar[0].span).toBe(12);

    const holdingsFrame = container.querySelector('[data-widget-type="portfolio_holdings"]');
    expect(holdingsFrame?.className).toContain('col-span-12');
    expect(holdingsFrame?.className).not.toContain('lg:col-span-3');
  });

  it('supports Portfolio quick filter chips, 52W range bars, and PortfolioPulseCard widget', () => {
    localStorage.clear();
    const state = {
      is_demo: false,
      portfolio: {
        count: 2,
        priced_count: 2,
        coverage_ratio: 1,
        market_value: 15000,
        cost_basis: 14000,
        priced_cost_basis: 14000,
        unrealized_pl: 1000,
        unrealized_pct: 7.14,
        day_change: 150,
        day_change_pct: 1.01,
        cash: 3000,
        cash_detail: { total: 3000, by_account: {}, source: 'mock', as_of: '', stale: false },
        total_assets: 18000,
        annual_dividend: 360,
        portfolio_yield: 2.4,
        monthly_dividend: 30,
        top5_concentration: 100,
        accounts: ['IBKR'],
        positions: [
          {
            symbol: 'NVDA',
            asset_type: 'EQUITY',
            description: 'NVIDIA Corp',
            cn_name: '英伟达',
            currency: 'USD',
            account: 'IBKR',
            brokers: ['ibkr'],
            quantity: 10,
            quantity_text: '10',
            avg_cost: 120,
            cost_basis: 1200,
            last_price: 150,
            prev_close: 145,
            market_value: 10000,
            unrealized_pl: 300,
            unrealized_pct: 25,
            day_change: 50,
            day_change_pct: 3.45,
            weight: 66.7,
            annual_dividend: 10,
            dividend_yield: 0.1,
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [{ account_id: 'ib1', broker: 'ibkr', account: 'IBKR', quantity: 10, quantity_text: '10', avg_cost: 120, cost_basis: 1200, market_value: 10000, share_pct: 100 }],
            fund: { w52l: 100, w52h: 200 },
          },
          {
            symbol: 'SCHD',
            asset_type: 'ETF',
            description: 'Schwab US Dividend Equity ETF',
            currency: 'USD',
            account: 'IBKR',
            brokers: ['ibkr'],
            quantity: 50,
            quantity_text: '50',
            avg_cost: 90,
            cost_basis: 4500,
            last_price: 80,
            prev_close: 82,
            market_value: 5000,
            unrealized_pl: -500,
            unrealized_pct: -11.1,
            day_change: -100,
            day_change_pct: -2.44,
            weight: 33.3,
            annual_dividend: 350,
            dividend_yield: 3.8,
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [{ account_id: 'ib1', broker: 'ibkr', account: 'IBKR', quantity: 50, quantity_text: '50', avg_cost: 90, cost_basis: 4500, market_value: 5000, share_pct: 100 }],
            fund: { w52l: 70, w52h: 90 },
          },
        ],
      },
      status: { market_label: '盘中', market_session: 'regular' } as StateResponse['status'],
      events: [],
      server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 5, time: '' },
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/portfolio']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <PortfolioPage state={state} canTrade={false} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    const chips = screen.getByTestId('portfolio-filter-chips');
    expect(chips).toBeInTheDocument();
    expect(screen.getAllByTitle(/52W 区间: \$100\.00/).length).toBeGreaterThan(0);

    // Filter to ETF only -> SCHD remains, NVDA hidden
    fireEvent.click(within(chips).getByRole('button', { name: /仅 ETF/ }));
    expect(screen.getAllByText('SCHD').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('NVIDIA Corp').length).toBe(0);

    // Filter to high dividend -> SCHD remains (desktop & mobile chips both rendered in DOM)
    fireEvent.click(within(chips).getByRole('button', { name: /高股息/ }));
    expect(screen.getAllByText('SCHD').length).toBeGreaterThan(0);
    const mobileMatrix = screen.getByTestId('mobile-portfolio-matrix');
    expect(within(mobileMatrix).getByRole('group', { name: '移动端快捷筛选' })).toBeInTheDocument();
    expect(within(mobileMatrix).getByRole('button', { name: /加入横向对比 SCHD/ })).toBeInTheDocument();

    // Reset filter -> both visible again
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(screen.getAllByText('英伟达').length).toBeGreaterThan(0);
    unmount();

    // Verify Cockpit renders the new PortfolioPulseCard widget
    vi.spyOn(api, 'equityCurve').mockResolvedValue({ range: '1m', rows: [], metrics: null });
    vi.spyOn(api, 'ledgerTaxLots').mockResolvedValue({
      method: 'hifo',
      open_lots: [],
      realized_trades: [],
      summary: {
        method: 'hifo',
        total_realized_pl: 0,
        short_term_pl: 0,
        long_term_pl: 0,
        total_trades: 0,
        win_count: 0,
        loss_count: 0,
        win_rate_pct: null,
        profit_factor: null,
        avg_win: 0,
        avg_loss: 0,
        total_fees: 0,
        net_deposits: 0,
        dividends_cash: 0,
        margin_interest: 0,
        monthly: [],
        by_symbol: [],
      },
    });
    vi.spyOn(api, 'calendar').mockResolvedValue({ window_days: 14, updated_at: '', count: 0, days: [], macro: [], errors: [] });
    vi.spyOn(api, 'movers').mockResolvedValue({
      session: 'regular',
      label: '盘中',
      board: [],
      top: [],
      by_session: { pre: [], regular: [], post: [], overnight: [] },
      checked: 0,
      updated_at: '',
      errors: [],
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/cockpit']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <CockpitPage state={state} canTrade={false} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(screen.getByText('组合健康与现金流脉搏')).toBeInTheDocument();
    expect(screen.getByText('前五大仓位集中度')).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it('keeps all layout presets aligned to complete 12-column rows without orphan slots', () => {
    const pageKeys: PageKey[] = ['cockpit', 'portfolio', 'research', 'ledger', 'radar'];
    for (const preset of LAYOUT_PRESETS) {
      const pages = buildPresetPages(preset.id);
      for (const pk of pageKeys) {
        let rowSum = 0;
        for (const w of pages[pk]) {
          rowSum += w.span;
          expect(rowSum).toBeLessThanOrEqual(12);
          if (rowSum === 12) rowSum = 0;
        }
        expect(rowSum).toBe(0);
      }
    }
  });
});
