import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fmtMoney } from '../utils/format';
import { AnimatedNumber, SelectPopover } from '../components/ui/Primitives';
import { CompareSymbolsDrawer, CompareTrayBar } from '../components/portfolio/CompareSymbolsDrawer';
import { DividendTimelinePanel } from '../components/portfolio/DividendTimelinePanel';
import { useTableKeyboardNav } from '../hooks/useTableKeyboardNav';
import { DailyPnlAttributionCard } from '../components/workspace/DailyPnlAttributionCard';
import { PreferencesProvider } from '../context/PreferencesContext';
import { WorkspaceLayoutProvider } from '../context/WorkspaceLayoutContext';
import { LedgerPage } from '../pages/LedgerPage';
import { SettingsPage } from '../pages/SettingsPage';
import { api } from '../api/client';

describe('Meridian Private Bank UI upgrades', () => {
  it('renders DailyPnlAttributionCard contributors/detractors, switches day/total modes, and triggers QuickPeek', () => {
    const onQuickPeek = vi.fn();
    const positions = [
      {
        symbol: 'NVDA',
        asset_type: 'EQUITY',
        description: 'NVIDIA Corp',
        cn_name: '英伟达',
        currency: 'USD',
        account: 'Schwab',
        brokers: ['schwab'],
        quantity: 50,
        quantity_text: '50',
        avg_cost: 100,
        cost_basis: 5000,
        last_price: 140,
        prev_close: 132,
        market_value: 7000,
        day_change: 400,
        day_change_pct: 6.06,
        unrealized_pl: 2000,
        unrealized_pct: 40,
        weight: 60,
        annual_dividend: 0,
        dividend_yield: 0,
        quote_source: 'test',
        quote_as_of: '',
        position_as_of: '',
        last_verified_at: '',
        fund: {},
        lots: [],
      },
      {
        symbol: 'MSFT',
        asset_type: 'EQUITY',
        description: 'Microsoft Corp',
        cn_name: '微软',
        currency: 'USD',
        account: 'IBKR',
        brokers: ['ibkr'],
        quantity: 10,
        quantity_text: '10',
        avg_cost: 440,
        cost_basis: 4400,
        last_price: 420,
        prev_close: 432,
        market_value: 4200,
        day_change: -120,
        day_change_pct: -2.78,
        unrealized_pl: -200,
        unrealized_pct: -4.55,
        weight: 40,
        annual_dividend: 30,
        dividend_yield: 0.71,
        quote_source: 'test',
        quote_as_of: '',
        position_as_of: '',
        last_verified_at: '',
        fund: {},
        lots: [],
      },
    ];

    const { unmount } = render(
      <DailyPnlAttributionCard
        positions={positions}
        totalDayChange={280}
        totalUnrealizedPl={1800}
        privacy={false}
        onQuickPeek={onQuickPeek}
      />
    );

    expect(screen.getByTestId('pnl-attribution-card')).toBeInTheDocument();
    expect(screen.getAllByText('NVDA').length).toBeGreaterThan(0);
    expect(screen.getAllByText('MSFT').length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByText('NVDA')[0]);
    expect(onQuickPeek).toHaveBeenCalledWith('NVDA');

    // Switch to cumulative unrealized P&L mode
    fireEvent.click(screen.getByRole('radio', { name: '累计浮盈' }));
    expect(screen.getByText('持仓累计净浮盈')).toBeInTheDocument();

    unmount();
  });

  it('supports accessible SelectPopover selection and keyboard closing', () => {
    const onChange = vi.fn();
    const { unmount } = render(
      <SelectPopover
        ariaLabel="测试下拉选择"
        value="ALL"
        onChange={onChange}
        options={[
          { value: 'ALL', label: '全部账户' },
          { value: 'Schwab', label: 'Schwab Main', badge: '整股' },
          { value: 'IBKR', label: 'IBKR Margin', badge: '碎股' },
        ]}
      />
    );

    const trigger = screen.getByRole('combobox', { name: '测试下拉选择' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('option', { name: /IBKR Margin/ }));
    expect(onChange).toHaveBeenCalledWith('IBKR');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    unmount();
  });

  it('persists Meridian accent preset and editorial serif toggle in SettingsPage', async () => {
    window.localStorage.clear();
    vi.spyOn(api, 'settings').mockResolvedValue({
      readonly: true,
      values: {} as never,
      defaults: {} as never,
      overrides: {},
      limits: {},
      options: {
        quotes_provider: [],
        cost_basis_method: [],
        manage_mode: [],
        prune_scope: [],
        display_timezone: [],
        moomoo_groups: [],
      },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/settings']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <SettingsPage
                isDemo={false}
                sseConnected={true}
                onSync={async () => {}}
                onExportCsv={() => {}}
                onOpenImportCsv={() => {}}
                onLogout={() => {}}
              />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(document.documentElement.getAttribute('data-accent')).toBe('bronze');
    expect(document.documentElement.getAttribute('data-editorial-serif')).toBe('1');
    fireEvent.click(screen.getByRole('radio', { name: '钴蓝' }));
    expect(document.documentElement.getAttribute('data-accent')).toBe('cobalt');
    expect(window.localStorage.getItem('folio.accent')).toBe('cobalt');

    const serifSwitch = screen.getByRole('switch', { name: '私人银行衬线标题' });
    fireEvent.click(serifSwitch);
    expect(document.documentElement.getAttribute('data-editorial-serif')).toBe('0');
    expect(window.localStorage.getItem('folio.editorialSerif')).toBe('0');

    // AI integration card is present inside Settings
    expect(screen.getByText('Folio AI OpenAPI & MCP Server')).toBeInTheDocument();

    // 4 surface skins picker updates data-skin, data-theme, and meta theme-color
    expect(document.documentElement.getAttribute('data-skin')).toBe('paper');
    fireEvent.click(screen.getByRole('radio', { name: /瓷白 Porcelain/ }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-skin')).toBe('porcelain');
    expect(window.localStorage.getItem('folio.lightSkin')).toBe('porcelain');

    fireEvent.click(screen.getByRole('radio', { name: /午夜蓝 Midnight/ }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-skin')).toBe('midnight');
    expect(window.localStorage.getItem('folio.darkSkin')).toBe('midnight');

    unmount();
    vi.restoreAllMocks();
  });

  it('renders AnimatedNumber cleanly and respects disabled privacy mode', () => {
    const { rerender, unmount } = render(
      <AnimatedNumber value={12345.67} format={(v) => fmtMoney(v, false)} />
    );
    expect(screen.getByText('$12,345.67')).toBeInTheDocument();

    rerender(<AnimatedNumber value={12345.67} format={(v) => fmtMoney(v, true)} disabled />);
    expect(screen.getByText('••••')).toBeInTheDocument();

    rerender(<AnimatedNumber value={null} format={(v) => fmtMoney(v, false)} fallback="—" />);
    expect(screen.getByText('—')).toBeInTheDocument();
    unmount();
  });

  it('supports CompareTrayBar, CompareSymbolsDrawer, and DividendTimelinePanel views', async () => {
    const onOpenDrawer = vi.fn();
    const onRemove = vi.fn();
    const onClear = vi.fn();
    const onSelectSymbol = vi.fn();

    vi.spyOn(api, 'klines').mockImplementation(async (symbol: string) => ({
      symbol,
      ktype: 2,
      source: 'mock',
      bars: [
        { t: 1764000000, o: 100, h: 102, l: 99, c: 100, v: 1000 },
        { t: 1764086400, o: 101, h: 106, l: 100, c: symbol === 'NVDA' ? 110 : 104, v: 1200 },
      ],
    }));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <CompareTrayBar
            symbols={['NVDA', 'AAPL']}
            onRemove={onRemove}
            onClear={onClear}
            onOpenDrawer={onOpenDrawer}
          />
          <CompareSymbolsDrawer
            open
            symbols={['NVDA', 'AAPL']}
            snapshots={{
              NVDA: { symbol: 'NVDA', lastPrice: 138.5, dayPct: 2.5, chg5d: 4.1, chg20d: 9.8, chgYtd: 42.1, pe: 48.2 },
              AAPL: { symbol: 'AAPL', lastPrice: 232.0, dayPct: 0.4, chg5d: 1.2, chg20d: 3.1, chgYtd: 18.5, pe: 33.4 },
            }}
            privacy={false}
            canTrade={false}
            onClose={() => {}}
            onRemoveSymbol={onRemove}
            onOpenTrade={() => {}}
          />
          <DividendTimelinePanel
            privacy={false}
            onSelectSymbol={onSelectSymbol}
            data={{
              received_total: 120,
              projected_annual: 640,
              projected_45d: 85,
              portfolio_yield: 1.85,
              monthly: [],
              received: [
                {
                  tx_id: 'div-1',
                  broker: 'schwab',
                  account_id: 'acct-1',
                  account_label: 'Schwab Main',
                  symbol: 'SCHD',
                  date: '2026-12-03',
                  net_amount: 120,
                  description: 'SCHD Cash Dividend',
                },
              ],
              upcoming_45d: [
                {
                  symbol: 'VOO',
                  ex_date: '2026-12-20',
                  shares_held: 50,
                  per_share: 1.7,
                  projected_cash: 85,
                  estimated: false,
                },
              ],
            }}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByTestId('compare-tray-bar')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('compare-tray-open-btn'));
    expect(onOpenDrawer).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('compare-symbols-drawer')).toBeInTheDocument();
    expect(await screen.findByText('48.2x')).toBeInTheDocument();

    // Dividend timeline calendar -> timeline toggle
    expect(screen.getByTestId('dividend-timeline-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '现金流时间轴' }));
    expect(screen.getByText(/小计/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'SCHD' })[0]);
    expect(onSelectSymbol).toHaveBeenCalledWith('SCHD');

    unmount();
    vi.restoreAllMocks();
  });

  it('handles J/K/Space/Enter/B/S keyboard navigation in useTableKeyboardNav while ignoring typing inputs', () => {
    const onQuickPeek = vi.fn();
    const onOpenResearch = vi.fn();
    const onBuy = vi.fn();
    const onSell = vi.fn();
    const rows = [{ symbol: 'NVDA' }, { symbol: 'AAPL' }];

    const Harness = () => {
      const kb = useTableKeyboardNav({
        items: rows,
        getKey: (r) => r.symbol,
        enabled: true,
        onQuickPeek,
        onOpenResearch,
        onBuy,
        onSell,
      });
      return (
        <div>
          <input aria-label="search-box" />
          <div data-testid="active-key">{kb.activeKey ?? 'none'}</div>
        </div>
      );
    };

    const { unmount } = render(<Harness />);
    expect(screen.getByTestId('active-key').textContent).toBe('none');

    fireEvent.keyDown(window, { key: 'j' });
    expect(screen.getByTestId('active-key').textContent).toBe('NVDA');
    fireEvent.keyDown(window, { key: 'j' });
    expect(screen.getByTestId('active-key').textContent).toBe('AAPL');
    fireEvent.keyDown(window, { key: ' ' });
    expect(onQuickPeek).toHaveBeenCalledWith({ symbol: 'AAPL' });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onOpenResearch).toHaveBeenCalledWith({ symbol: 'AAPL' });
    fireEvent.keyDown(window, { key: 'b' });
    expect(onBuy).toHaveBeenCalledWith({ symbol: 'AAPL' });
    fireEvent.keyDown(window, { key: 's' });
    expect(onSell).toHaveBeenCalledWith({ symbol: 'AAPL' });

    // Typing inside input must NOT trigger navigation or buy/sell
    const input = screen.getByLabelText('search-box');
    fireEvent.keyDown(input, { key: 'k' });
    expect(screen.getByTestId('active-key').textContent).toBe('AAPL');

    unmount();
  });

  it('embeds TaxHarvestPanel directly inside LedgerPage harvest tab', async () => {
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
    vi.spyOn(api, 'labTaxHarvest').mockResolvedValue({
      short_term_rate_pct: 35,
      long_term_rate_pct: 15,
      candidate_count: 0,
      wash_sale_flagged: 0,
      total_harvest_loss: 0,
      total_est_savings: 0,
      clean_est_savings: 0,
      candidates: [],
      note: 'HIFO 扫描完成',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/ledger?tab=harvest']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <LedgerPage isDemo={true} canTrade={false} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByRole('tab', { name: '税损收割' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('tax-harvest-panel')).toBeInTheDocument();
    expect((screen.getByLabelText('短期税率') as HTMLInputElement).value).toBe('20');
    expect((screen.getByLabelText('长期税率') as HTMLInputElement).value).toBe('20');
    expect(await screen.findByText('已确认：暂无需要收割的浮亏税批')).toBeInTheDocument();

    unmount();
    vi.restoreAllMocks();
  });

  it('renders CN_NRA_W8BEN dividend tax breakdown and tax_warnings in LedgerPage dividends tab', async () => {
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
    vi.spyOn(api, 'ledgerDividends').mockResolvedValue({
      received_total: 900,
      projected_annual: 1000,
      projected_45d: 150,
      portfolio_yield: 2.5,
      tax_profile: 'CN_NRA_W8BEN',
      est_us_withholding: 100,
      est_cn_top_up_tax: 100,
      est_net_annual_after_tax: 800,
      est_net_yield_pct: 2.0,
      tax_warnings: ['检测到 MLP/PTP 标的 EPD 可能触发 37% 预扣税与 10% 卖出预扣'],
      monthly: [],
      received: [],
      upcoming_45d: [],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/ledger?tab=dividends']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <LedgerPage isDemo={true} canTrade={false} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    const breakdown = await screen.findByTestId('dividend-tax-breakdown');
    expect(breakdown).toHaveTextContent('CN NRA / W-8BEN (综合 20%)');
    expect(breakdown).toHaveTextContent('-$100.00');
    expect(breakdown).toHaveTextContent('$800.00');
    expect(breakdown).toHaveTextContent('税后净股息率 2.00%');
    expect(screen.getByText('异常税负预警')).toBeInTheDocument();
    expect(screen.getByText(/检测到 MLP\/PTP 标的 EPD/)).toBeInTheDocument();

    unmount();
    vi.restoreAllMocks();
  });
});
