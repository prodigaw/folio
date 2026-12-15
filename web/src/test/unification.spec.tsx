import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../api/client';
import { countActiveKlineIndicators } from '../components/charts/ChartIndicatorModal';
import { CommandPalette } from '../components/modals/CommandPalette';
import { Drawer, hasOpenOverlay, Modal } from '../components/ui/Primitives';
import { SymbolSearchInput } from '../components/ui/SymbolSearchInput';
import { DEFAULT_KLINE_SETTINGS, PreferencesProvider } from '../context/PreferencesContext';
import { WorkspaceLayoutProvider } from '../context/WorkspaceLayoutContext';
import type { AggregatedPosition, PortfolioSummary } from '../types/api';
import { maskMoneyInText } from '../utils/format';
import { scopePortfolio } from '../utils/portfolioScope';
import { colorWithAlpha, readNovaChartPalette } from '../utils/themeTokens';

function makePosition(overrides: Partial<AggregatedPosition> & { symbol: string }): AggregatedPosition {
  return {
    asset_type: 'EQUITY',
    description: overrides.symbol,
    currency: 'USD',
    account: 'Schwab Main',
    brokers: ['schwab'],
    quantity: 10,
    quantity_text: '10',
    avg_cost: 100,
    cost_basis: 1000,
    last_price: 120,
    prev_close: 118,
    market_value: 1200,
    day_change: 20,
    day_change_pct: 1.69,
    unrealized_pl: 200,
    unrealized_pct: 20,
    weight: 50,
    annual_dividend: 12,
    dividend_yield: 1,
    quote_source: 'test',
    quote_as_of: '2026-06-01T16:00:00Z',
    position_as_of: '2026-06-01T16:00:00Z',
    last_verified_at: '2026-06-01T16:00:00Z',
    fund: {},
    lots: [
      {
        account: 'Schwab Main',
        account_id: 'schwab-1',
        broker: 'schwab',
        quantity: 10,
        quantity_text: '10',
        avg_cost: 100,
        cost_basis: 1000,
        market_value: 1200,
        share_pct: 100,
      },
    ],
    ...overrides,
  };
}

function makePortfolio(): PortfolioSummary {
  const nvda = makePosition({
    symbol: 'NVDA',
    account: 'Schwab Main, IBKR Margin',
    brokers: ['schwab', 'ibkr'],
    quantity: 15,
    quantity_text: '15',
    cost_basis: 1500,
    last_price: 140,
    prev_close: 135,
    market_value: 2100,
    day_change: 75,
    unrealized_pl: 600,
    unrealized_pct: 40,
    annual_dividend: 15,
    fund: { beta: 1.8 },
    lots: [
      {
        account: 'Schwab Main',
        account_id: 'schwab-1',
        broker: 'schwab',
        quantity: 10,
        quantity_text: '10',
        avg_cost: 100,
        cost_basis: 1000,
        market_value: 1400,
        share_pct: 66.67,
      },
      {
        account: 'IBKR Margin',
        account_id: 'ibkr-1',
        broker: '',
        quantity: 5,
        quantity_text: '5',
        avg_cost: 100,
        cost_basis: 500,
        market_value: 700,
        share_pct: 33.33,
      },
    ],
  });
  const aapl = makePosition({
    symbol: 'AAPL',
    account: 'IBKR Margin',
    brokers: ['ibkr'],
    quantity: 10,
    quantity_text: '10',
    cost_basis: 1500,
    last_price: 200,
    prev_close: 198,
    market_value: 2000,
    day_change: 20,
    unrealized_pl: 500,
    unrealized_pct: 33.33,
    annual_dividend: 20,
    fund: { beta: 1.2 },
    lots: [
      {
        account: 'IBKR Margin',
        account_id: 'ibkr-1',
        broker: 'ibkr',
        quantity: 10,
        quantity_text: '10',
        avg_cost: 150,
        cost_basis: 1500,
        market_value: 2000,
        share_pct: 100,
      },
    ],
  });

  return {
    count: 2,
    priced_count: 2,
    coverage_ratio: 1,
    market_value: 4100,
    cost_basis: 3000,
    priced_cost_basis: 3000,
    unrealized_pl: 1100,
    unrealized_pct: 36.67,
    day_change: 95,
    day_change_pct: 2.37,
    cash: 1500,
    cash_detail: {
      total: 1500,
      by_account: {
        'Schwab Main': 500,
        'IBKR Margin': 1000,
      },
      source: 'test',
      as_of: '2026-06-01T16:00:00Z',
      stale: false,
    },
    total_assets: 5600,
    annual_dividend: 35,
    portfolio_yield: 0.85,
    monthly_dividend: 35 / 12,
    top5_concentration: 100,
    portfolio_beta: null,
    accounts: ['Schwab Main', 'IBKR Margin'],
    account_details: [
      {
        account_id: 'schwab-1',
        broker: 'schwab',
        broker_label: 'Charles Schwab',
        account_label: 'Schwab Main',
        display_name: 'Schwab Main',
        cash: 500,
        buying_power: 500,
        liquidation_value: 1900,
        capabilities: {
          fractional_shares: false,
          dollar_orders: false,
          extended_hours: true,
          transactions: true,
          margin_metrics: true,
          live_stream: true,
        },
      },
      {
        account_id: 'ibkr-1',
        broker: 'ibkr',
        broker_label: 'Interactive Brokers',
        account_label: 'IBKR Margin',
        display_name: 'IBKR Margin',
        cash: 1000,
        buying_power: 2000,
        liquidation_value: 3700,
        capabilities: {
          fractional_shares: true,
          dollar_orders: true,
          extended_hours: true,
          transactions: true,
          margin_metrics: true,
          live_stream: false,
        },
      },
    ],
    positions: [nvda, aapl],
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.style.overflow = '';
  localStorage.clear();
});

describe('Frontend unification invariants', () => {
  it('resolves Nova chart palette consistently across theme and US/CN market flip', () => {
    const darkUs = readNovaChartPalette('dark', 'us');
    const darkCn = readNovaChartPalette('dark', 'cn');
    const lightUs = readNovaChartPalette('light', 'us');
    const lightCn = readNovaChartPalette('light', 'cn');

    expect(darkUs.isDark).toBe(true);
    expect(darkUs.upColor).toBe('#22d39a');
    expect(darkUs.downColor).toBe('#ff5c6c');
    expect(darkCn.upColor).toBe('#ff5c6c');
    expect(darkCn.downColor).toBe('#22d39a');

    expect(lightUs.isDark).toBe(false);
    expect(lightUs.upColor).toBe('#087046');
    expect(lightUs.downColor).toBe('#c2272d');
    expect(lightCn.upColor).toBe('#c2272d');
    expect(lightCn.downColor).toBe('#087046');

    expect(colorWithAlpha('#22d39a', 0.5)).toMatch(/rgba\(\s*34,\s*211,\s*154,\s*0\.5\s*\)/);
    expect(colorWithAlpha('rgb(10, 20, 30)', 0.25)).toMatch(/rgba\(\s*10,\s*20,\s*30,\s*0\.25\s*\)/);
  });

  it('scopes portfolio metrics, lot weights, cash, and weightedBeta accurately', () => {
    const pf = makePortfolio();

    const all = scopePortfolio(pf, { accountScope: 'ALL', brokerFilter: 'ALL' });
    expect(all?.isScoped).toBe(false);
    expect(all?.mv).toBe(4100);
    expect(all?.weightedBeta).toBeCloseTo((1.8 * 2100 + 1.2 * 2000) / 4100, 6);

    const schwabOnly = scopePortfolio(pf, { accountScope: 'Schwab Main' });
    expect(schwabOnly?.isScoped).toBe(true);
    expect(schwabOnly?.count).toBe(1);
    expect(schwabOnly?.mv).toBe(1400);
    expect(schwabOnly?.cost).toBe(1000);
    expect(schwabOnly?.cash).toBe(500);
    expect(schwabOnly?.total).toBe(1900);
    expect(schwabOnly?.positions[0].weight).toBeCloseTo(100, 5);
    expect(schwabOnly?.top5).toBeCloseTo(100, 5);

    // IBKR Margin includes NVDA lot whose lot.broker is '' (resolved via account_details)
    const ibkrOnly = scopePortfolio(pf, { brokerFilter: 'ibkr' });
    expect(ibkrOnly?.isScoped).toBe(true);
    expect(ibkrOnly?.count).toBe(2);
    expect(ibkrOnly?.mv).toBe(2700);
    expect(ibkrOnly?.cash).toBe(1000);
    expect(ibkrOnly?.total).toBe(3700);
    const weightSum = (ibkrOnly?.positions ?? []).reduce((s, p) => s + (p.weight ?? 0), 0);
    expect(weightSum).toBeCloseTo(100, 5);

    const noBetaPf: PortfolioSummary = {
      ...pf,
      positions: pf.positions.map((p) => ({ ...p, fund: {} })),
    };
    expect(scopePortfolio(noBetaPf)?.weightedBeta).toBeNull();
  });

  it('masks monetary figures while preserving percentages only when privacy is enabled', () => {
    const text = '单笔上限 $25,000.50，已实现 +$1,200 (10.5%)';
    expect(maskMoneyInText(text, true)).not.toContain('25,000');
    expect(maskMoneyInText(text, true)).toContain('(10.5%)');
    expect(maskMoneyInText(text, false)).toBe(text);
  });

  it('maintains ref-counted body scroll lock and topmost-only Escape closing across stacked overlays', () => {
    const closeModal = vi.fn();
    const closeDrawer = vi.fn();

    const { rerender } = render(
      <>
        <Modal open={true} onClose={closeModal} title="底层弹窗">
          <button type="button">确定</button>
        </Modal>
        <Drawer open={false} onClose={closeDrawer} title="顶层抽屉">
          <button type="button">关闭</button>
        </Drawer>
      </>
    );

    expect(hasOpenOverlay()).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');

    rerender(
      <>
        <Modal open={true} onClose={closeModal} title="底层弹窗">
          <button type="button">确定</button>
        </Modal>
        <Drawer open={true} onClose={closeDrawer} title="顶层抽屉">
          <button type="button">关闭</button>
        </Drawer>
      </>
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closeDrawer).toHaveBeenCalledTimes(1);
    expect(closeModal).not.toHaveBeenCalled();

    rerender(
      <>
        <Modal open={true} onClose={closeModal} title="底层弹窗">
          <button type="button">确定</button>
        </Modal>
        <Drawer open={false} onClose={closeDrawer} title="顶层抽屉">
          <button type="button">关闭</button>
        </Drawer>
      </>
    );

    expect(hasOpenOverlay()).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closeModal).toHaveBeenCalledTimes(1);

    rerender(
      <>
        <Modal open={false} onClose={closeModal} title="底层弹窗">
          <button type="button">确定</button>
        </Modal>
        <Drawer open={false} onClose={closeDrawer} title="顶层抽屉">
          <button type="button">关闭</button>
        </Drawer>
      </>
    );

    expect(hasOpenOverlay()).toBe(false);
    expect(document.body.style.overflow).toBe('');
  });

  it('stops Escape propagation in SymbolSearchInput while dropdown is open and lets it bubble once closed', () => {
    vi.spyOn(api, 'searchSymbols').mockResolvedValue({ items: [], query: '', count: 0 });
    const parentKeyDown = vi.fn();

    render(
      <div onKeyDown={parentKeyDown}>
        <SymbolSearchInput value="NVDA" onChange={() => {}} onSelect={() => {}} />
      </div>
    );

    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(parentKeyDown).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(parentKeyDown).toHaveBeenCalledTimes(1);
  });

  it('exposes CSV import action in CommandPalette only outside Demo mode', () => {
    vi.spyOn(api, 'searchSymbols').mockResolvedValue({ items: [], query: '', count: 0 });
    const onClose = vi.fn();
    const onOpenImportCsv = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <MemoryRouter>
              <CommandPalette
                open={true}
                onClose={onClose}
                positions={[makePosition({ symbol: 'NVDA' })]}
                isDemo={false}
                canTrade={false}
                isCsvMode={false}
                onSync={() => {}}
                onExportCsv={() => {}}
                onOpenImportCsv={onOpenImportCsv}
                onOpenTrade={() => {}}
              />
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    const importBtn = screen.getByText('导入持仓 CSV（通用 / 嘉信 / IBKR）');
    fireEvent.click(importBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenImportCsv).toHaveBeenCalledTimes(1);

    rerender(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <MemoryRouter>
              <CommandPalette
                open={true}
                onClose={onClose}
                positions={[makePosition({ symbol: 'NVDA' })]}
                isDemo={true}
                canTrade={false}
                isCsvMode={false}
                onSync={() => {}}
                onExportCsv={() => {}}
                onOpenImportCsv={onOpenImportCsv}
                onOpenTrade={() => {}}
              />
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    expect(screen.queryByText('导入持仓 CSV（通用 / 嘉信 / IBKR）')).toBeNull();
  });

  it('counts primary and non-duplicate secondary K-line sub-indicators accurately', () => {
    const cleanSettings = Object.fromEntries(
      Object.keys(DEFAULT_KLINE_SETTINGS).map((k) => [k, false])
    ) as unknown as typeof DEFAULT_KLINE_SETTINGS;

    expect(countActiveKlineIndicators(cleanSettings, 'none', 'none')).toBe(0);
    expect(countActiveKlineIndicators(cleanSettings, 'macd', 'none')).toBe(1);
    expect(countActiveKlineIndicators(cleanSettings, 'macd', 'rsi')).toBe(2);
    expect(countActiveKlineIndicators(cleanSettings, 'macd', 'macd')).toBe(1);
    expect(
      countActiveKlineIndicators({ ...cleanSettings, ma20: true, vwap: true }, 'macd', 'rsi')
    ).toBe(4);
  });
});
