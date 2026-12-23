import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesProvider } from '../context/PreferencesContext';
import { WorkspaceLayoutProvider } from '../context/WorkspaceLayoutContext';
import { ResearchPage } from '../pages/ResearchPage';
import { CockpitPage } from '../pages/CockpitPage';
import { WorkstationShell } from '../components/layout/WorkstationShell';
import { PortfolioPage } from '../pages/PortfolioPage';
import { QuickPeekDrawer } from '../components/drawers/QuickPeekDrawer';
import type { TradeDraft } from '../components/drawers/OrderTicketDrawer';
import { PortfolioSectorsWidget, PortfolioXRayStocksWidget } from '../components/portfolio/PortfolioXRayWidgets';
import { RadarPage } from '../pages/RadarPage';
import { applyLiveQuotesToState } from '../hooks/useLiveStream';
import { api } from '../api/client';
import type { StateResponse, XRayReport } from '../types/api';

const PortfolioWithQuickPeek: React.FC<{
  state: StateResponse;
  canTrade: boolean;
  onOpenTrade: (draft?: TradeDraft) => void;
}> = ({ state, canTrade, onOpenTrade }) => {
  const [peekSym, setPeekSym] = useState<string | null>(null);
  const positions = state.portfolio?.positions ?? [];
  return (
    <>
      <PortfolioPage
        state={state}
        canTrade={canTrade}
        onQuickPeek={(sym) => setPeekSym(sym.trim().toUpperCase())}
        onOpenTrade={onOpenTrade}
      />
      <QuickPeekDrawer
        symbol={peekSym}
        position={peekSym ? positions.find((p) => p.symbol.toUpperCase() === peekSym) : undefined}
        canTrade={canTrade}
        onClose={() => setPeekSym(null)}
        onOpenTrade={onOpenTrade}
      />
    </>
  );
};

describe('Cockpit, Portfolio matrix, live quotes & shell theme', () => {
  it('renders Nova Bento panoramic Cockpit on desktop with mobile tab switching and focused RadarPage tabs', () => {
    localStorage.clear();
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
    const mockMovers = {
      session: 'regular' as const,
      label: '盘中',
      board: [],
      top: [],
      by_session: { pre: [], regular: [], post: [], overnight: [] },
      checked: 0,
      updated_at: '',
      errors: [],
    };
    vi.spyOn(api, 'movers').mockResolvedValue(mockMovers);
    vi.spyOn(api, 'radarFeed').mockResolvedValue({
      news: [],
      smart_money: [],
      macro_focus: [],
      movers: mockMovers,
      symbols: [],
      updated_at: '',
    });
    vi.spyOn(api, 'usWatchlist').mockResolvedValue({ count: 0, items: [], updated_at: '' });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container, unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/cockpit']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <CockpitPage canTrade={false} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Desktop Bento panoramic grid mounts the clean Total NAV EquityCurveCard (without extra unified KPI strip/subcharts) AND heatmap together,
    // while mobile tab state controls responsive visibility (`hidden md:flex`) on small viewports.
    expect(screen.getByRole('tab', { name: '净值总览' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('cockpit-unified-hero')).not.toBeInTheDocument();
    expect(screen.getByText('含现金总资产曲线与净值归因')).toBeInTheDocument();
    expect(screen.queryByText('回撤深度')).not.toBeInTheDocument();
    expect(screen.queryByText('区间高 / 低净值')).not.toBeInTheDocument();
    expect(screen.getByText('持仓市值热力图')).toBeInTheDocument();
    const heatmapFrame = container.querySelector('[data-widget-type="heatmap"]');
    const curveFrame = container.querySelector('[data-widget-type="equity_curve"]');
    expect(heatmapFrame?.className).toContain('hidden md:flex');
    expect(curveFrame?.className).not.toContain('hidden md:flex');

    fireEvent.click(screen.getByRole('tab', { name: '持仓热度' }));
    expect(heatmapFrame?.className).not.toContain('hidden md:flex');
    expect(curveFrame?.className).toContain('hidden md:flex');
    unmount();

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/radar']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <RadarPage canTrade={false} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByRole('tab', { name: '异动广度' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText('美股与 ETF 专精自选池 (US-Only)')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '自选监控' }));
    expect(screen.getByText('美股与 ETF 专精自选池 (US-Only)')).toBeInTheDocument();

    vi.restoreAllMocks();
  });

  it('recomputes full portfolio NAV, day change, and weights on SSE quote_batch updates', () => {
    const baseState = {
      is_demo: false,
      portfolio: {
        count: 2,
        priced_count: 2,
        coverage_ratio: 1,
        market_value: 2000,
        cost_basis: 1500,
        priced_cost_basis: 1500,
        unrealized_pl: 500,
        unrealized_pct: 33.33,
        day_change: 0,
        day_change_pct: 0,
        cash: 500,
        cash_detail: { total: 500, by_account: {}, source: 'mock', as_of: '', stale: false },
        total_assets: 2500,
        annual_dividend: 0,
        portfolio_yield: 0,
        monthly_dividend: 0,
        top5_concentration: 100,
        accounts: ['a1'],
        positions: [
          {
            symbol: 'NVDA',
            asset_type: 'EQUITY',
            description: 'NVIDIA',
            currency: 'USD',
            account: 'a1',
            quantity: 10,
            quantity_text: '10',
            avg_cost: 100,
            cost_basis: 1000,
            last_price: 100,
            prev_close: 100,
            market_value: 1000,
            unrealized_pl: 0,
            unrealized_pct: 0,
            day_change: 0,
            day_change_pct: 0,
            weight: 50,
            annual_dividend: 0,
            dividend_yield: 0,
            quote_source: 'moomoo',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [],
            fund: {},
          },
          {
            symbol: 'AAPL',
            asset_type: 'EQUITY',
            description: 'Apple',
            currency: 'USD',
            account: 'a1',
            quantity: 5,
            quantity_text: '5',
            avg_cost: 100,
            cost_basis: 500,
            last_price: 200,
            prev_close: 200,
            market_value: 1000,
            unrealized_pl: 500,
            unrealized_pct: 100,
            day_change: 0,
            day_change_pct: 0,
            weight: 50,
            annual_dividend: 0,
            dividend_yield: 0,
            quote_source: 'moomoo',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [],
            fund: {},
          },
        ],
      },
      status: {} as StateResponse['status'],
      events: [],
      server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 5, time: '' },
    } as StateResponse;

    const updated = applyLiveQuotesToState(baseState, [{ symbol: 'NVDA', last_price: 120, source: 'schwab-wss' }]);
    expect(updated?.portfolio.market_value).toBe(2200);
    expect(updated?.portfolio.total_assets).toBe(2700);
    expect(updated?.portfolio.day_change).toBe(200);
    expect(updated?.portfolio.unrealized_pl).toBe(700);
    expect(updated?.portfolio.positions[0].weight).toBeCloseTo(54.55, 1);
  });

  it('renders Scheme A mobile cockpit stream, Scheme C portfolio matrix + QuickPeek sheet, and Scheme A research trade bar', async () => {
    localStorage.clear();
    vi.spyOn(api, 'equityCurve').mockResolvedValue({ range: '1m', rows: [], metrics: null });
    vi.spyOn(api, 'ledgerTaxLots').mockResolvedValue({
      method: 'hifo',
      open_lots: [],
      realized_trades: [],
      summary: {
        method: 'hifo',
        total_realized_pl: 8120,
        short_term_pl: 5120,
        long_term_pl: 3000,
        total_trades: 12,
        win_count: 9,
        loss_count: 3,
        win_rate_pct: 75,
        profit_factor: 2.4,
        avg_win: 1100,
        avg_loss: -350,
        total_fees: 18,
        net_deposits: 0,
        dividends_cash: 450,
        margin_interest: 0,
        monthly: [],
        by_symbol: [],
      },
    });
    vi.spyOn(api, 'researchOrderBook').mockResolvedValue({ symbol: 'NVDA', bids: [], asks: [], source: 'mock', updated_at: '' });
    vi.spyOn(api, 'researchExecutions').mockResolvedValue({ symbol: 'NVDA', method: 'hifo', markers: [], open_lots: [], hifo_next_cost: 121.5 });
    vi.spyOn(api, 'researchOverview').mockResolvedValue({
      symbol: 'NVDA',
      code: 'US.NVDA',
      quote: { last: 138.4, prev_close: 133.8, pre: null, post: null, night: null, session: 'regular', source: 'mock', as_of: '', error: '' },
      fund: { mv: 3.39e12, pe: 54.2 },
      valuation: null,
      analyst: null,
      short: null,
      profile: { name: 'NVIDIA Corp' },
      flow: null,
      errors: [],
      fetched_at: '',
    });
    vi.spyOn(api, 'klines').mockResolvedValue({ symbol: 'NVDA', ktype: 2, source: 'mock', bars: [] });

    const sampleState = {
      is_demo: false,
      portfolio: {
        count: 1,
        priced_count: 1,
        coverage_ratio: 1,
        market_value: 44288,
        cost_basis: 29568,
        priced_cost_basis: 29568,
        unrealized_pl: 14720,
        unrealized_pct: 49.78,
        day_change: 1472,
        day_change_pct: 3.44,
        cash: 15000,
        cash_detail: { total: 15000, by_account: {}, source: 'mock', as_of: '', stale: false },
        total_assets: 59288,
        annual_dividend: 120,
        portfolio_yield: 0.27,
        monthly_dividend: 10,
        top5_concentration: 100,
        accounts: ['IBKR · U***8801', 'Schwab · …4402'],
        positions: [
          {
            symbol: 'NVDA',
            cn_name: '英伟达',
            asset_type: 'EQUITY',
            description: 'NVIDIA Corp',
            currency: 'USD',
            account: 'IBKR · U***8801',
            brokers: ['ibkr', 'schwab'],
            quantity: 320,
            quantity_text: '320',
            avg_cost: 92.4,
            hifo_next_cost: 121.5,
            cost_basis: 29568,
            last_price: 138.4,
            prev_close: 133.8,
            market_value: 44288,
            unrealized_pl: 14720,
            unrealized_pct: 49.78,
            day_change: 1472,
            day_change_pct: 3.44,
            weight: 100,
            annual_dividend: 120,
            dividend_yield: 0.27,
            momentum: { '5d': 5.2, '20d': 11.8, ytd: 42.1 },
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [
              { account: 'IBKR · U***8801', account_id: 'ib1', broker: 'ibkr', quantity: 200, quantity_text: '200', avg_cost: 90, cost_basis: 18000, market_value: 27680, share_pct: 62.5 },
              { account: 'Schwab · …4402', account_id: 'sc1', broker: 'schwab', quantity: 120, quantity_text: '120', avg_cost: 96.4, cost_basis: 11568, market_value: 16608, share_pct: 37.5 },
            ],
            fund: { pe: 54.2 },
          },
        ],
      },
      status: { market_label: '盘中', market_session: 'regular' } as StateResponse['status'],
      events: [],
      server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 5, time: '' },
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    // 1. Scheme A Mobile Cockpit Stream
    const c1 = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/cockpit']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <CockpitPage state={sampleState} canTrade={true} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const stream = screen.getByTestId('mobile-cockpit-stream');
    expect(stream).toBeInTheDocument();
    expect(stream.querySelector('img[src="/api/v1/logo/NVDA?v=3"]')).not.toBeNull();
    const cycleBtn = screen.getByText('涨跌幅 ⇅');
    fireEvent.click(cycleBtn);
    expect(screen.getByText('今日盈亏 ⇅')).toBeInTheDocument();
    c1.unmount();

    // 2. Scheme C Mobile Portfolio Matrix + QuickPeek Half-Sheet
    const c2 = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/portfolio']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <PortfolioWithQuickPeek state={sampleState} canTrade={true} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const matrix = screen.getByTestId('mobile-portfolio-matrix');
    const scroller = screen.getByTestId('mobile-portfolio-scroller');
    const pageTabList = screen.getByRole('tablist', { name: '持仓组合视图切换' });
    // Regression guard: sticky page tabs must layer above mobile sticky symbol column
    // and account for safe-area-inset-top on mobile/Android WebView.
    expect(pageTabList.className).toContain('z-20');
    expect(pageTabList.className).toContain('env(safe-area-inset-top)');
    const holdingsTabBtn = pageTabList.querySelector('[data-page-tab="holdings"]');
    expect(holdingsTabBtn?.className).toContain('h-[42px]');
    expect(holdingsTabBtn?.className).toContain('text-[14px]');
    expect(scroller.className).toContain('isolate');
    expect(scroller.style.backgroundColor).toBe('var(--bg)');
    for (const stickyCell of Array.from(scroller.querySelectorAll('.sticky.left-0'))) {
      expect(stickyCell.className).toContain('z-[1]');
      expect(stickyCell.className).not.toContain('z-10');
    }
    expect(matrix).toBeInTheDocument();
    expect(matrix.querySelector('img[src="/api/v1/logo/NVDA?v=3"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'HIFO成本' }));
    expect(screen.getByText('HIFO批')).toBeInTheDocument();
    const nvdaRow = matrix.querySelector('.row-hover');
    expect(nvdaRow).not.toBeNull();
    fireEvent.click(nvdaRow!);
    expect(await screen.findByTestId('quick-peek-drawer')).toBeInTheDocument();
    expect(screen.getByText('多券商分户 (2户)')).toBeInTheDocument();
    c2.unmount();

    // 3. Scheme A Mobile Research Header + Bottom Trade Bar
    const c3 = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/research/NVDA']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <Routes>
                <Route
                  path="/research/:symbol"
                  element={<ResearchPage state={sampleState} canTrade={true} onOpenTrade={() => {}} />}
                />
              </Routes>
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const researchHeader = screen.getByTestId('mobile-research-header');
    expect(researchHeader).toBeInTheDocument();
    expect(researchHeader.querySelector('img[src="/api/v1/logo/NVDA?v=3"]')).not.toBeNull();
    expect(screen.getByTestId('mobile-research-tradebar')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '买入 NVDA' })).toBeInTheDocument();
    c3.unmount();

    vi.restoreAllMocks();
  });

  it('supports mobile portfolio Chinese name + shares/weight, dedicated market value column, column sorting, and portal trade entry', async () => {
    const onOpenTrade = vi.fn();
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
        cash: 1000,
        total_assets: 16000,
        annual_dividend: 100,
        portfolio_yield: 0.67,
        top5_concentration: 100,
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
            unrealized_pl: 200,
            unrealized_pct: 2.0,
            day_change: 50,
            day_change_pct: 3.45,
            weight: 66.7,
            annual_dividend: 10,
            dividend_yield: 0.1,
            hifo_next_cost: 130,
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [{ account_id: 'ibkr:1', broker: 'ibkr', account: 'IBKR', quantity: 10, quantity_text: '10', avg_cost: 120, cost_basis: 1200, market_value: 10000, share_pct: 100 }],
            fund: { pe: 45 },
          },
          {
            symbol: 'AAPL',
            asset_type: 'EQUITY',
            description: 'Apple Inc',
            cn_name: '苹果',
            currency: 'USD',
            account: 'Schwab',
            brokers: ['schwab'],
            quantity: 5,
            quantity_text: '5',
            avg_cost: 200,
            cost_basis: 1000,
            last_price: 250,
            prev_close: 255,
            market_value: 5000,
            unrealized_pl: 800,
            unrealized_pct: 19.0,
            day_change: -25,
            day_change_pct: -1.96,
            weight: 33.3,
            annual_dividend: 20,
            dividend_yield: 0.4,
            hifo_next_cost: 200,
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [{ account_id: 'schwab:1', broker: 'schwab', account: 'Schwab', quantity: 5, quantity_text: '5', avg_cost: 200, cost_basis: 1000, market_value: 5000, share_pct: 100 }],
            fund: { pe: 30 },
          },
        ],
      },
      status: { market_label: '盘中', market_session: 'regular' } as StateResponse['status'],
      events: [],
      server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 5, time: '' },
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container, unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/portfolio']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <PortfolioWithQuickPeek state={state} canTrade={true} onOpenTrade={onOpenTrade} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    const matrix = screen.getByTestId('mobile-portfolio-matrix');
    const scroller = screen.getByTestId('mobile-portfolio-scroller');
    const pageTabList = screen.getByRole('tablist', { name: '持仓组合视图切换' });
    // Regression guard: sticky page tabs must layer above mobile sticky symbol column
    // and account for safe-area-inset-top on mobile/Android WebView.
    expect(pageTabList.className).toContain('z-20');
    expect(pageTabList.className).toContain('env(safe-area-inset-top)');
    const holdingsTabBtn = pageTabList.querySelector('[data-page-tab="holdings"]');
    expect(holdingsTabBtn?.className).toContain('h-[42px]');
    expect(holdingsTabBtn?.className).toContain('text-[14px]');
    expect(scroller.className).toContain('isolate');
    expect(scroller.style.backgroundColor).toBe('var(--bg)');
    for (const stickyCell of Array.from(scroller.querySelectorAll('.sticky.left-0'))) {
      expect(stickyCell.className).toContain('z-[1]');
      expect(stickyCell.className).not.toContain('z-10');
    }
    const rowSymbols = () =>
      Array.from(matrix.querySelectorAll('.row-hover')).map((el) =>
        el.querySelector('span.font-bold')?.textContent?.trim()
      );
    const headerLabels = () =>
      Array.from(screen.getByTestId('mobile-portfolio-header').querySelectorAll('button')).map((btn) =>
        btn.querySelector('span')?.textContent?.trim()
      );

    // Default column order: sticky 标的 + 3 default visible (现价, 今日, 浮盈) + swipe-to-reveal (市值, 成本价)
    expect(headerLabels()).toEqual(['标的', '现价', '今日', '浮盈', '市值', '成本价']);

    // Custom column reordering: open 列序 panel and move 市值 up into the first 3 columns
    fireEvent.click(screen.getByRole('button', { name: '自定义列顺序' }));
    expect(screen.getByTestId('mobile-col-order-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '上移市值' }));
    expect(headerLabels()).toEqual(['标的', '现价', '今日', '市值', '浮盈', '成本价']);
    // Restore default order
    fireEvent.click(screen.getByText('恢复默认'));
    expect(headerLabels()).toEqual(['标的', '现价', '今日', '浮盈', '市值', '成本价']);

    // Average cost values are displayed and sortable by 成本价
    expect(matrix.textContent).toContain('$120.00');
    expect(matrix.textContent).toContain('$200.00');
    const costBtn = matrix.querySelector('button[aria-label="按成本价排序"]') as HTMLButtonElement;
    fireEvent.click(costBtn);
    expect(rowSymbols()).toEqual(['AAPL', 'NVDA']);
    // Restore 市值 desc before remaining checks
    const resetMvBtn = matrix.querySelector('button[aria-label="按市值排序"]') as HTMLButtonElement;
    fireEvent.click(resetMvBtn);
    expect(rowSymbols()).toEqual(['NVDA', 'AAPL']);

    // Default sort: 市值 desc -> NVDA ($10K) before AAPL ($5K)
    expect(rowSymbols()).toEqual(['NVDA', 'AAPL']);
    // Chinese name shown under symbol; shares & weight line removed
    expect(matrix.textContent).toContain('英伟达');
    expect(matrix.textContent).toContain('苹果');
    expect(matrix.textContent).not.toContain('10股 · 66.7%');
    expect(matrix.textContent).not.toContain('5股 · 33.3%');

    // Click 市值 header -> toggles to asc (AAPL before NVDA)
    const mvBtn = matrix.querySelector('button[aria-label="按市值排序"]') as HTMLButtonElement;
    fireEvent.click(mvBtn);
    expect(rowSymbols()).toEqual(['AAPL', 'NVDA']);

    // Click 现价 header -> desc (AAPL $250 before NVDA $150), click again -> asc
    const priceBtn = matrix.querySelector('button[aria-label="按现价排序"]') as HTMLButtonElement;
    fireEvent.click(priceBtn);
    expect(rowSymbols()).toEqual(['AAPL', 'NVDA']);
    fireEvent.click(priceBtn);
    expect(rowSymbols()).toEqual(['NVDA', 'AAPL']);

    // Click 浮盈 header -> desc (AAPL +$800 before NVDA +$200)
    const plBtn = matrix.querySelector('button[aria-label="按浮盈排序"]') as HTMLButtonElement;
    fireEvent.click(plBtn);
    expect(rowSymbols()).toEqual(['AAPL', 'NVDA']);

    // Tap first row (AAPL) -> QuickPeekDrawer mounts as a portal directly under document.body (outside container)
    const firstRow = matrix.querySelector('.row-hover') as HTMLElement;
    fireEvent.click(firstRow);
    const drawer = await screen.findByTestId('quick-peek-drawer');
    expect(drawer).toBeInTheDocument();
    expect(container.contains(drawer)).toBe(false);
    expect(document.body.contains(drawer)).toBe(true);

    // Clicking 买入 inside QuickPeekDrawer invokes onOpenTrade
    fireEvent.click(screen.getByRole('button', { name: '买入' }));
    expect(onOpenTrade).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'AAPL', side: 'BUY' }));

    unmount();
  });

  it('defaults to light mode on first visit and toggles to dark mode only when switched manually', () => {
    window.localStorage.removeItem('folio.theme');
    const setSystemBars = vi.fn();
    window.FolioApp = { setSystemBars };
    const { unmount } = render(
      <MemoryRouter initialEntries={['/cockpit']}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <WorkstationShell
              sseConnected={true}
              isDemo={false}
              syncing={false}
              onSync={() => {}}
              onOpenPalette={() => {}}
              onOpenTrade={() => {}}
              onLogout={() => {}}
            >
              <div>content</div>
            </WorkstationShell>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </MemoryRouter>
    );

    const btn = screen.getByTestId('topbar-theme-toggle');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(btn).toHaveAttribute('aria-label', '切换到夜晚模式');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute('content', '#f7f6f2');
    expect(setSystemBars).toHaveBeenLastCalledWith('#f7f6f2', true);

    fireEvent.click(btn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(btn).toHaveAttribute('aria-label', '切换到日间模式');
    expect(window.localStorage.getItem('folio.theme')).toBe('dark');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute('content', '#0e0e0d');
    expect(setSystemBars).toHaveBeenLastCalledWith('#0e0e0d', false);

    fireEvent.click(btn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(btn).toHaveAttribute('aria-label', '切换到夜晚模式');
    expect(window.localStorage.getItem('folio.theme')).toBe('light');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute('content', '#f7f6f2');
    expect(setSystemBars).toHaveBeenLastCalledWith('#f7f6f2', true);

    delete window.FolioApp;
    unmount();
  });

  it('shows mobile topbar only on Cockpit and hides it on all other routes while preserving desktop topbar and safe-top spacer', () => {
    const renderRoute = (path: string) =>
      render(
        <MemoryRouter initialEntries={[path]}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <WorkstationShell
                sseConnected={true}
                isDemo={false}
                syncing={false}
                onSync={() => {}}
                onOpenPalette={() => {}}
                onOpenTrade={() => {}}
                onLogout={() => {}}
              >
                <div>content</div>
              </WorkstationShell>
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      );

    // Cockpit keeps mobile topbar visible
    const cockpit = renderRoute('/cockpit');
    const cockpitTopbar = screen.getByTestId('workstation-topbar');
    expect(cockpitTopbar.className).toContain('block');
    expect(cockpitTopbar.className).not.toContain('hidden');
    expect(cockpit.container.querySelector('[data-mobile-topbar="visible"]')).not.toBeNull();
    expect(screen.queryByTestId('mobile-safe-top-spacer')).not.toBeInTheDocument();
    cockpit.unmount();

    // All non-cockpit pages hide topbar on mobile (< md) while keeping it on desktop (md:block)
    for (const path of ['/portfolio', '/research/NVDA', '/ledger', '/radar', '/lab', '/settings']) {
      const view = renderRoute(path);
      const topbar = screen.getByTestId('workstation-topbar');
      expect(topbar.className).toContain('hidden');
      expect(topbar.className).toContain('md:block');
      expect(view.container.querySelector('[data-mobile-topbar="hidden"]')).not.toBeNull();
      const spacer = screen.getByTestId('mobile-safe-top-spacer');
      expect(spacer.className).toContain('md:hidden');
      expect(spacer.className).toContain('safe-top');
      const mainEl = view.container.querySelector('main');
      expect(mainEl?.className).toContain('pt-0');
      expect(mainEl?.className).toContain('md:pt-5');
      view.unmount();
    }
  });

  it('renders ETF penetration coverage, SEC N-PORT metadata, asset/residual badges, and filter chips accurately', () => {
    const mockXRay: XRayReport = {
      account_filter: '',
      accounts: ['IBKR · U***8801'],
      total_value: 100000,
      direct_value: 20000,
      indirect_value: 75000,
      residual_value: 5000,
      penetrated_count: 2,
      unpenetrated: ['GLD'],
      overlap_count: 1,
      stocks: [
        {
          symbol: 'NVDA',
          name: 'NVIDIA Corp',
          kind: 'mixed',
          sector: 'Technology',
          direct: 20000,
          indirect: 5000,
          total: 25000,
          weight_pct: 25,
          via: [{ fund: 'VOO', amount: 5000, pct: 5 }],
          by_account: { 'IBKR · U***8801': 25000 },
        },
        {
          symbol: 'BOND:UST',
          name: '美国国债与政府短债',
          kind: 'asset',
          sector: 'Fixed Income · Treasury',
          direct: 0,
          indirect: 40000,
          total: 40000,
          weight_pct: 40,
          via: [{ fund: 'SGOV', amount: 40000, pct: 40 }],
          by_account: { 'IBKR · U***8801': 40000 },
        },
        {
          symbol: 'GLD',
          name: 'SPDR Gold Shares（未穿透）',
          kind: 'residual',
          sector: '未披露部分',
          direct: 0,
          indirect: 5000,
          total: 5000,
          weight_pct: 5,
          via: [],
          by_account: { 'IBKR · U***8801': 5000 },
        },
      ],
      sectors: [
        { sector: 'Fixed Income · Treasury', amount: 40000, weight_pct: 40 },
        { sector: 'Technology', amount: 25000, weight_pct: 25 },
      ],
      funds: [
        {
          symbol: 'VOO',
          description: 'Vanguard S&P 500 ETF',
          market_value: 35000,
          weight_pct: 35,
          penetrated: true,
          coverage_pct: 98.4,
          holdings_count: 482,
          holdings_source: 'sec_nport',
          holdings_as_of: '2026-09-30',
          top_holdings: [],
          expense_ratio_pct: 0.03,
          annual_fee_usd: 10.5,
        },
        {
          symbol: 'SGOV',
          description: 'iShares 0-3 Month Treasury Bond ETF',
          market_value: 40000,
          weight_pct: 40,
          penetrated: true,
          coverage_pct: 100,
          holdings_count: 2,
          holdings_source: 'sec_nport',
          holdings_as_of: '2026-08-31',
          top_holdings: [],
          expense_ratio_pct: 0.09,
          annual_fee_usd: 36,
        },
        {
          symbol: 'GLD',
          description: 'SPDR Gold Shares',
          market_value: 5000,
          weight_pct: 5,
          penetrated: false,
          coverage_pct: 0,
          holdings_count: 0,
          top_holdings: [],
          expense_ratio_pct: 0.4,
          annual_fee_usd: 20,
        },
      ],
    };

    const view = render(
      <MemoryRouter>
        <PortfolioSectorsWidget
          widget={{ id: 'sec', type: 'portfolio_sectors', span: 6, size: 'auto' }}
          xrayData={mockXRay}
          xrayLoading={false}
          xrayError={false}
          xrayErrObj={null}
          refetchXRay={() => {}}
          privacy={false}
        />
        <PortfolioXRayStocksWidget
          widget={{ id: 'xray', type: 'portfolio_xray_stocks', span: 12, size: 'auto', config: { itemLimit: 20 } }}
          xrayData={mockXRay}
          xrayLoading={false}
          xrayError={false}
          xrayErrObj={null}
          refetchXRay={() => {}}
          privacy={false}
        />
      </MemoryRouter>
    );

    // Dynamic sector subtitle uses actual portfolio funds rather than hardcoded VOO / SCHD
    expect(screen.getByText('含直接持仓 + VOO / SGOV / GLD 底层穿透汇总')).toBeInTheDocument();
    // Fund penetration breakdown & SEC N-PORT badges
    expect(screen.getByText('ETF / 基金穿透覆盖与数据源明细')).toBeInTheDocument();
    expect(screen.getByText('SEC N-PORT · 2026-09-30')).toBeInTheDocument();
    expect(screen.getByText('98.4%')).toBeInTheDocument();
    expect(screen.getByText(/未达 30% 穿透门槛/)).toBeInTheDocument();
    // Accurate badges for asset and residual rows (residual must NOT be mislabeled as "ETF 持有")
    expect(screen.getAllByText('固收/非股').length).toBeGreaterThan(0);
    expect(screen.getAllByText('未披露残余').length).toBeGreaterThan(0);
    expect(screen.queryByText('ETF 持有')).not.toBeInTheDocument();

    // Filtering by 双重重叠 isolates NVDA only
    fireEvent.click(screen.getByRole('button', { name: /双重重叠 1/ }));
    expect(screen.getAllByText('NVDA').length).toBeGreaterThan(0);
    expect(screen.queryByText('美国国债与政府短债')).not.toBeInTheDocument();

    view.unmount();
  });

  it('formats IBKR DOLLARS orders, masks trading reason in privacy mode, and shows error panels on CockpitPage', async () => {
    window.localStorage.setItem('folio.privacy', '1');
    window.localStorage.setItem(
      'folio.workspace.layout.v1',
      JSON.stringify({
        version: 4,
        activePreset: 'custom',
        pages: {
          cockpit: [
            { id: 'ck-cat', type: 'catalysts', span: 6, size: 'auto' },
            { id: 'ck-orders', type: 'recent_orders', span: 6, size: 'auto' },
          ],
        },
      })
    );
    try {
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
      vi.spyOn(api, 'calendar').mockRejectedValueOnce(new Error('日历上游超时'));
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
      vi.spyOn(api, 'tradeOrders').mockResolvedValue({
        mode: 'live',
        days: 14,
        orders: [
          {
            order_id: 'ord-ibkr-1',
            account_id: 'ib1',
            account: 'U***8801',
            broker: 'ibkr',
            symbol: 'VOO',
            asset_type: 'ETF',
            side: 'BUY',
            order_type: 'MARKET',
            order_mode: 'DOLLARS',
            quantity: 0,
            remaining_quantity: 0,
            filled_quantity: 0,
            cash_amount: 500,
            price: null,
            stop_price: null,
            avg_fill_price: null,
            status: 'FILLED',
            status_label: '已成交',
            mode: 'live',
            simulated: false,
            session: 'NORMAL',
            duration: 'DAY',
            editable: false,
            cancelable: false,
            entered_time: '2026-12-01T15:00:00Z',
          },
        ],
      });

      const baseState = {
        is_demo: false,
        portfolio: {
          count: 0,
          priced_count: 0,
          coverage_ratio: 1,
          market_value: 0,
          cost_basis: 0,
          priced_cost_basis: 0,
          unrealized_pl: 0,
          unrealized_pct: 0,
          day_change: 0,
          day_change_pct: 0,
          cash: 5000,
          cash_detail: { total: 5000, by_account: {}, source: 'mock', as_of: '', stale: false },
          total_assets: 5000,
          annual_dividend: 0,
          portfolio_yield: 0,
          monthly_dividend: 0,
          top5_concentration: 0,
          accounts: [],
          positions: [],
        },
        status: {
          market_label: '盘中',
          market_session: 'regular',
          trading: {
            enabled: false,
            can_trade: false,
            mode: 'disabled',
            reason: '单笔风控上限 $5,000.00，当前演示通道关闭',
          },
        } as unknown as StateResponse['status'],
        events: [],
        server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 5, time: '' },
      } as unknown as StateResponse;

      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/cockpit?tab=activity']}>
            <PreferencesProvider>
              <WorkspaceLayoutProvider>
                <CockpitPage state={baseState} canTrade={false} onQuickPeek={() => {}} onOpenTrade={() => {}} />
              </WorkspaceLayoutProvider>
            </PreferencesProvider>
          </MemoryRouter>
        </QueryClientProvider>
      );

      // Masked trading.reason hides $5,000.00 in privacy mode
      expect(await screen.findByText(/单笔风控上限 ••••，当前演示通道关闭/)).toBeInTheDocument();
      // Calendar failure renders QueryErrorPanel instead of empty state
      expect(await screen.findByText('财报与除息日历加载失败')).toBeInTheDocument();
      view.unmount();

      // Re-render with privacy off & canTrade=true to verify IBKR DOLLARS order displays $500.00 instead of 0股
      window.localStorage.removeItem('folio.privacy');
      vi.spyOn(api, 'calendar').mockResolvedValue({ window_days: 14, updated_at: '', count: 0, days: [], macro: [], errors: [] });
      const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view2 = render(
        <QueryClientProvider client={qc2}>
          <MemoryRouter initialEntries={['/cockpit?tab=activity']}>
            <PreferencesProvider>
              <WorkspaceLayoutProvider>
                <CockpitPage state={baseState} canTrade={true} onQuickPeek={() => {}} onOpenTrade={() => {}} />
              </WorkspaceLayoutProvider>
            </PreferencesProvider>
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByText(/\$500\.00\s*·\s*市价/)).toBeInTheDocument();
      view2.unmount();
    } finally {
      window.localStorage.removeItem('folio.privacy');
      window.localStorage.removeItem('folio.workspace.layout.v1');
      vi.restoreAllMocks();
    }
  });

  it('displays submission time and execution time in PortfolioPage orders workbench', async () => {
    window.localStorage.removeItem('folio.privacy');
    window.localStorage.removeItem('folio.workspace.layout.v1');
    try {
      vi.spyOn(api, 'tradeOrders').mockResolvedValue({
        mode: 'live',
        days: 14,
        orders: [
          {
            order_id: 'ord-filled-1',
            account_id: 'sch1',
            account: 'Schwab …4402',
            broker: 'schwab',
            symbol: 'NVDA',
            asset_type: 'EQUITY',
            side: 'BUY',
            order_type: 'LIMIT',
            order_mode: 'SHARES',
            quantity: 10,
            remaining_quantity: 0,
            filled_quantity: 10,
            price: 135,
            stop_price: null,
            avg_fill_price: 134.9,
            status: 'FILLED',
            status_label: '已成交',
            mode: 'live',
            simulated: false,
            session: 'NORMAL',
            duration: 'DAY',
            editable: false,
            cancelable: false,
            entered_time: '2026-12-22T14:30:05Z',
            filled_time: '2026-12-22T14:35:08Z',
            close_time: '2026-12-22T14:35:10Z',
          },
          {
            order_id: 'ord-canceled-1',
            account_id: 'sch1',
            account: 'Schwab …4402',
            broker: 'schwab',
            symbol: 'AAPL',
            asset_type: 'EQUITY',
            side: 'SELL',
            order_type: 'LIMIT',
            order_mode: 'SHARES',
            quantity: 5,
            remaining_quantity: 5,
            filled_quantity: 0,
            price: 250,
            stop_price: null,
            avg_fill_price: null,
            status: 'CANCELED',
            status_label: '已撤单',
            mode: 'live',
            simulated: false,
            session: 'NORMAL',
            duration: 'DAY',
            editable: false,
            cancelable: false,
            entered_time: '2026-12-22T15:00:00Z',
            close_time: '2026-12-22T15:10:00Z',
          },
        ],
      });

      const baseState = {
        is_demo: false,
        portfolio: {
          count: 0,
          priced_count: 0,
          coverage_ratio: 1,
          market_value: 0,
          cost_basis: 0,
          priced_cost_basis: 0,
          unrealized_pl: 0,
          unrealized_pct: 0,
          day_change: 0,
          day_change_pct: 0,
          cash: 5000,
          cash_detail: { total: 5000, by_account: {}, source: 'mock', as_of: '', stale: false },
          total_assets: 5000,
          annual_dividend: 0,
          portfolio_yield: 0,
          monthly_dividend: 0,
          top5_concentration: 0,
          accounts: [],
          positions: [],
        },
        status: {
          market_label: '盘中',
          market_session: 'regular',
          display_tz: 'Asia/Shanghai',
          trading: { enabled: true, can_trade: true, mode: 'live' },
        } as unknown as StateResponse['status'],
        events: [],
        server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 5, time: '' },
      } as unknown as StateResponse;

      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/portfolio?tab=orders']}>
            <PreferencesProvider>
              <WorkspaceLayoutProvider>
                <PortfolioPage
                  state={baseState}
                  canTrade={true}
                  onQuickPeek={() => {}}
                  onOpenTrade={() => {}}
                />
              </WorkspaceLayoutProvider>
            </PreferencesProvider>
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findAllByText('提交时间')).not.toHaveLength(0);
      expect(screen.getAllByText('成交时间')).not.toHaveLength(0);
      // Asia/Shanghai (+08:00): 14:30:05Z -> 22:30:05, 14:35:08Z -> 22:35:08
      expect(screen.getAllByText('2026-12-22 22:30:05')).not.toHaveLength(0);
      expect(screen.getAllByText('2026-12-22 22:35:08')).not.toHaveLength(0);
      // CANCELED order shows submission time (23:00:00) and does NOT render cancel time (23:10:00) as fill time
      expect(screen.getAllByText('2026-12-22 23:00:00')).not.toHaveLength(0);
      expect(screen.queryByText('2026-12-22 23:10:00')).toBeNull();
      view.unmount();
    } finally {
      window.localStorage.removeItem('folio.privacy');
      window.localStorage.removeItem('folio.workspace.layout.v1');
      vi.restoreAllMocks();
    }
  });
});
