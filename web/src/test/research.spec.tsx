import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { resetTickerLogoCacheForTest, TickerBadge } from '../components/ui/TickerBadge';
import { PreferencesProvider } from '../context/PreferencesContext';
import { WorkspaceLayoutProvider } from '../context/WorkspaceLayoutContext';
import { ResearchPage } from '../pages/ResearchPage';
import { ResearchHeroHeader } from '../components/research/ResearchHeroHeader';
import { FundamentalsPanel } from '../components/research/panels/FundamentalsPanel';
import { api } from '../api/client';
import type { ResearchFinancialsResponse, SymbolDetailResponse } from '../types/api';

describe('ResearchPage tabbed stock view', () => {
  it('defaults to focused market view and switches cleanly across fundamentals, capital, news, company, and position tabs', async () => {
    localStorage.clear();
    vi.spyOn(api, 'researchOverview').mockResolvedValue({
      symbol: 'NVDA',
      code: 'US.NVDA',
      quote: { last: 142.5, prev_close: 139.0, pre: null, post: null, night: null, session: 'regular', source: 'mock', as_of: '', error: '' },
      fund: { mv: 3.4e12, pe: 48.2, vol: 45_000_000, divy: 0.03, plates: ['AI 算力', '半导体'] },
      valuation: null,
      analyst: null,
      short: null,
      profile: { name: 'NVIDIA Corporation', sector: 'Technology', industry: 'Semiconductors', description: 'AI computing leader.' },
      flow: null,
      errors: [],
      fetched_at: '',
    });
    vi.spyOn(api, 'klines').mockResolvedValue({ symbol: 'NVDA', ktype: 2, source: 'mock', bars: [] });
    vi.spyOn(api, 'researchOrderBook').mockResolvedValue({ symbol: 'NVDA', bids: [], asks: [], source: 'mock', updated_at: '' });
    vi.spyOn(api, 'researchExecutions').mockResolvedValue({ symbol: 'NVDA', method: 'hifo', markers: [], open_lots: [], hifo_next_cost: null });
    vi.spyOn(api, 'researchFinancials').mockResolvedValue({
      symbol: 'NVDA',
      currency: 'USD',
      estimates: { historical: [], future: [] },
      revenue_breakdown: [],
      statements: [],
      source: 'mock',
    });
    vi.spyOn(api, 'researchSmartMoney').mockResolvedValue({
      symbol: 'NVDA',
      history_flow: [],
      insiders: [],
      institutions: [],
      source: 'mock',
    });
    vi.spyOn(api, 'researchSignals').mockResolvedValue({
      symbol: 'NVDA',
      shape: null,
      backtest: null,
      chains: [],
      source: 'mock',
    });
    vi.spyOn(api, 'researchNews').mockResolvedValue({
      symbol: 'NVDA',
      items: [{ id: 'n1', symbol: 'NVDA', title: 'NVDA Data Center Demand Accelerates', source: 'Reuters', time: '2026-11-24', url: 'https://example.com' }],
      source: 'mock',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/research/NVDA']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <Routes>
                <Route path="/research/:symbol" element={<ResearchPage canTrade={true} onOpenTrade={() => {}} />} />
              </Routes>
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Default tab is 行情: shows chart + orderbook, does NOT dump company/news/financials
    expect(screen.getByRole('tab', { name: '行情' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('交互 K 线与盘中动量')).toBeInTheDocument();
    const klineHeaderRow = screen.getByTestId('kline-header-row');
    const mobileDrawBtn = screen.getByTestId('kline-mobile-draw-toggle-btn');
    const mobileIndicatorBtn = screen.getByTestId('kline-mobile-indicator-manager-btn');
    expect(klineHeaderRow.contains(mobileDrawBtn)).toBe(true);
    expect(klineHeaderRow.contains(mobileIndicatorBtn)).toBe(true);
    expect(mobileDrawBtn.textContent).toBe('');
    expect(mobileIndicatorBtn.textContent).toBe('指标');
    expect(mobileDrawBtn.nextElementSibling).toBe(mobileIndicatorBtn);
    fireEvent.click(mobileDrawBtn);
    expect(screen.getByTestId('kline-draw-toolbar')).toBeInTheDocument();
    fireEvent.click(mobileDrawBtn);
    expect(screen.queryByTestId('kline-draw-toolbar')).not.toBeInTheDocument();
    fireEvent.click(mobileIndicatorBtn);
    expect(await screen.findByText('K 线图表指标与参考线管理', {}, { timeout: 4000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '完成并应用' }));
    expect(screen.getByText('实时十档盘口 / NBBO 深度阶梯')).toBeInTheDocument();
    // Proposal B Research Right Dock Panel switches seamlessly across 盘口 / 持仓 / 估值
    fireEvent.click(screen.getByRole('radio', { name: '估值' }));
    expect(screen.getByText('NVDA 估值与动量快照')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '持仓' }));
    expect(screen.getByText('NVDA 持仓与 HIFO')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '盘口' }));
    expect(screen.getByText('实时十档盘口 / NBBO 深度阶梯')).toBeInTheDocument();
    expect(screen.queryByText('公司与证券基本档案')).not.toBeInTheDocument();
    expect(screen.queryByText('NVDA 实时舆情与资讯快讯')).not.toBeInTheDocument();

    // Switch to 资讯
    fireEvent.click(screen.getByRole('tab', { name: '资讯' }));
    expect(await screen.findByText('NVDA Data Center Demand Accelerates')).toBeInTheDocument();
    expect(screen.queryByText('实时十档盘口 / NBBO 深度阶梯')).not.toBeInTheDocument();

    // Switch to 公司
    fireEvent.click(screen.getByRole('tab', { name: '公司' }));
    expect(await screen.findByText('公司与证券基本档案')).toBeInTheDocument();
    expect(await screen.findByText('分红派息与拆股记录 (公司行动)')).toBeInTheDocument();

    // Switch to 财报估值
    fireEvent.click(screen.getByRole('tab', { name: '财报估值' }));
    expect(await screen.findByText('华尔街分析师评级与目标价空间')).toBeInTheDocument();

    // Switch to 资金技术
    fireEvent.click(screen.getByRole('tab', { name: '资金技术' }));
    expect(await screen.findByText('近 30 日主力大单与总资金净流入趋势')).toBeInTheDocument();

    // Switch to 持仓
    fireEvent.click(screen.getByRole('tab', { name: '持仓' }));
    expect(await screen.findByText('我的持仓与 HIFO 税批成本')).toBeInTheDocument();
    expect(await screen.findByText('NVDA 未平仓 HIFO 税批明细')).toBeInTheDocument();

    vi.restoreAllMocks();
  });

  it('adapts tab labels cleanly for ETF symbols', () => {
    localStorage.clear();
    vi.spyOn(api, 'researchOverview').mockResolvedValue({
      symbol: 'VOO',
      code: 'US.VOO',
      quote: { last: 540, prev_close: 538, pre: null, post: null, night: null, session: 'regular', source: 'mock', as_of: '', error: '' },
      fund: { style: '大盘核心' },
      valuation: null,
      analyst: null,
      short: null,
      profile: { name: 'Vanguard S&P 500 ETF' },
      flow: null,
      errors: [],
      fetched_at: '',
    });
    vi.spyOn(api, 'klines').mockResolvedValue({ symbol: 'VOO', ktype: 2, source: 'mock', bars: [] });
    vi.spyOn(api, 'researchOrderBook').mockResolvedValue({ symbol: 'VOO', bids: [], asks: [], source: 'mock', updated_at: '' });
    vi.spyOn(api, 'researchExecutions').mockResolvedValue({ symbol: 'VOO', method: 'hifo', markers: [], open_lots: [], hifo_next_cost: null });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/research/VOO']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <Routes>
                <Route path="/research/:symbol" element={<ResearchPage canTrade={false} onOpenTrade={() => {}} />} />
              </Routes>
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByRole('tab', { name: 'ETF穿透' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '基金档案' })).toBeInTheDocument();

    vi.restoreAllMocks();
  });

  it('renders stock logo via /api/v1/logo and falls back to ticker text on error', () => {
    resetTickerLogoCacheForTest();
    const { rerender, unmount } = render(<TickerBadge symbol="PDD" />);
    const img = screen.getByRole('img', { name: 'PDD' });
    expect(img).toHaveAttribute('src', '/api/v1/logo/PDD?v=3');
    expect(screen.getByText('PDD')).toBeInTheDocument();

    fireEvent.load(img);
    expect(screen.queryByText('PDD')).not.toBeInTheDocument();

    rerender(<TickerBadge symbol="ZZZZ" />);
    const missImg = screen.getByRole('img', { name: 'ZZZZ' });
    expect(missImg).toHaveAttribute('src', '/api/v1/logo/ZZZZ?v=3');
    fireEvent.error(missImg);
    expect(screen.queryByRole('img', { name: 'ZZZZ' })).not.toBeInTheDocument();
    expect(screen.getByText('ZZZZ')).toBeInTheDocument();
    unmount();
  });
});

describe('ResearchHeroHeader scrollable desktop symbol strip', () => {
  it('supports wheel horizontal scroll, drag-to-slide without accidental clicks, and left/right chevron controls', () => {
    const symbols = ['QQQE', 'GOOG', 'VOO', 'SKHY', 'HSBC', 'JD', 'EWS', 'PDD', 'TSM', 'SPCX', 'DAX', 'IBKR', 'EWJ', 'LRCX', 'XMA'];
    const positions = symbols.map((sym, idx) => ({
      symbol: sym,
      asset_type: 'EQUITY',
      description: sym,
      currency: 'USD',
      account: 'IBKR',
      quantity: 10 + idx,
      quantity_text: String(10 + idx),
      avg_cost: 100,
      cost_basis: 1000,
      last_price: 110,
      prev_close: 108,
      market_value: 1100,
      unrealized_pl: 100,
      unrealized_pct: 10,
      day_change: 20,
      day_change_pct: 1.85,
      weight: 100 / symbols.length,
      annual_dividend: 0,
      dividend_yield: 0,
      quote_source: 'mock',
      quote_as_of: '',
      position_as_of: '',
      last_verified_at: '',
      lots: [],
      fund: {},
    }));

    const onSelectSymbol = vi.fn();
    render(
      <MemoryRouter>
        <ResearchHeroHeader
          symbol="QQQE"
          isETF={true}
          positions={positions}
          heldPos={positions[0]}
          lastPx={110}
          dayPct={1.85}
          w52L={80}
          w52H={120}
          w52Pct={75}
          privacy={false}
          canTrade={true}
          section="market"
          onChangeSection={() => {}}
          jumpInput=""
          onJumpInputChange={() => {}}
          onSelectSymbol={onSelectSymbol}
          onOpenTrade={() => {}}
        />
      </MemoryRouter>
    );

    const strip = screen.getByTestId('desktop-symbol-strip');
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 400 });
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 1200 });
    strip.scrollLeft = 0;

    // Trigger resize so overflow indicators update
    fireEvent(window, new Event('resize'));

    // Initially can scroll right, cannot scroll left
    expect(screen.queryByRole('button', { name: '向左滑动标的' })).not.toBeInTheDocument();
    const rightBtn = screen.getByRole('button', { name: '向右滑动标的' });
    expect(rightBtn).toBeInTheDocument();

    // Clicking right chevron slides strip right and reveals left chevron
    fireEvent.click(rightBtn);
    expect(strip.scrollLeft).toBeGreaterThan(0);
    const leftBtn = screen.getByRole('button', { name: '向左滑动标的' });
    expect(leftBtn).toBeInTheDocument();

    // Vertical mouse wheel scrolls strip horizontally and prevents default page scroll
    const beforeWheel = strip.scrollLeft;
    const wheelEv = new WheelEvent('wheel', { deltaY: 120, cancelable: true, bubbles: true });
    act(() => {
      strip.dispatchEvent(wheelEv);
    });
    expect(wheelEv.defaultPrevented).toBe(true);
    expect(strip.scrollLeft).toBe(beforeWheel + 120);

    // Dragging slides horizontally and suppresses accidental symbol click
    const beforeDrag = strip.scrollLeft;
    fireEvent.mouseDown(strip, { button: 0, clientX: 300 });
    fireEvent.mouseMove(window, { clientX: 220 });
    fireEvent.mouseUp(window);
    expect(strip.scrollLeft).toBe(beforeDrag + 80);

    const googBtn = strip.querySelector<HTMLButtonElement>('button[data-symbol="GOOG"]')!;
    fireEvent.click(googBtn);
    expect(onSelectSymbol).not.toHaveBeenCalled();

    // Normal click without drag still selects symbol cleanly
    fireEvent.click(googBtn);
    expect(onSelectSymbol).toHaveBeenCalledWith('GOOG');
  });

  it('shows headline session badge, keeps only active/latest extended session visible by default, and omits HIFO cost from quote header', () => {
    const mockOverview = {
      symbol: 'NVDA',
      code: 'US.NVDA',
      quote: {
        last: 150.49,
        prev_close: 149.3,
        pre: 151.63,
        post: 149.8,
        night: 156.12,
        session: 'closed',
        source: 'moomoo',
        as_of: '2026-11-28T08:00:00Z',
        error: '',
        name: 'NVIDIA',
        cn_name: '英伟达',
      },
      fund: {
        mcap: 3.63e12,
        pe: 16.2,
        pre_chg: 1.56,
        post_chg: -0.46,
        night_chg: 3.74,
      },
      valuation: null,
      analyst: null,
      short: null,
      profile: { name: 'NVIDIA' },
      flow: null,
      errors: [],
      fetched_at: '2026-11-28T08:00:00Z',
    } as never;

    render(
      <MemoryRouter>
        <ResearchHeroHeader
          symbol="NVDA"
          isETF={false}
          positions={[]}
          overview={mockOverview}
          marketSession="closed"
          lastPx={150.49}
          dayPct={0.8}
          w52L={100}
          w52H={180}
          w52Pct={63}
          privacy={false}
          canTrade={true}
          section="market"
          onChangeSection={() => {}}
          jumpInput=""
          onJumpInputChange={() => {}}
          onSelectSymbol={() => {}}
          onOpenTrade={() => {}}
        />
      </MemoryRouter>
    );

    // Headline session label clarifies regular close
    expect(screen.getByTestId('headline-session-badge-mobile')).toHaveTextContent('收盘');
    expect(screen.getByTestId('headline-session-badge-desktop')).toHaveTextContent('收盘');

    // Quote header shows pure market metrics (52W range) and never mixes HIFO cost basis
    expect(screen.queryByText(/HIFO 首卖/)).not.toBeInTheDocument();
    expect(screen.getByText(/52W 区间/)).toBeInTheDocument();

    // Closed session shows only 盘后 by default; stale 夜盘 & old 盘前 stay collapsed under 其他时段
    const mobileExt = screen.getByTestId('mobile-extended-sessions');
    expect(mobileExt).toHaveTextContent('盘后');
    expect(mobileExt).toHaveTextContent('$149.80');
    expect(mobileExt).not.toHaveTextContent('$151.63');
    expect(mobileExt).not.toHaveTextContent('$156.12');

    // Expanding 其他时段 reveals 盘前 and 夜盘 on demand
    const expandBtns = screen.getAllByRole('button', { name: '其他时段' });
    fireEvent.click(expandBtns[0]);
    expect(mobileExt).toHaveTextContent('$151.63');
    expect(mobileExt).toHaveTextContent('$156.12');
    fireEvent.click(screen.getAllByRole('button', { name: '收起' })[0]);
    expect(mobileExt).not.toHaveTextContent('$156.12');
  });
});

describe('FundamentalsPanel null-safety, ETF defaults & FCF labeling', () => {
  it('handles null revenue_breakdown and estimates.historical cleanly and labels FCF fallback', () => {
    const finWithNulls = {
      symbol: 'MSFT',
      currency: 'USD',
      estimates: {
        historical: null,
        future: null,
      },
      revenue_breakdown: null,
      statements: [
        {
          period: '2026Q3',
          revenue: 65_000_000_000,
          gross_margin: 69.5,
          operating_profit: null,
          fcf: 19_200_000_000,
          net_income: 24_500_000_000,
        },
      ],
      source: 'mock',
    } as unknown as ResearchFinancialsResponse;

    const { unmount } = render(
      <FundamentalsPanel
        symbol="MSFT"
        isETF={false}
        overview={undefined}
        ovLoading={false}
        finData={finWithNulls}
        finLoading={false}
        lastPx={430}
        heldSymSet={new Set()}
        onSelectSymbol={() => {}}
      />
    );

    expect(screen.getAllByText(/自由现金流 \(FCF\)/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('columnheader', { name: '自由现金流 (FCF)' })).toBeInTheDocument();
    expect(screen.getAllByText('$19.20B').length).toBeGreaterThan(0);
    expect(screen.getByText('暂无财报预期数据')).toBeInTheDocument();
    unmount();
  });

  it('renders em-dash defaults for missing ETF style, AUM, premium, and beta', () => {
    const sparseEtfOverview = {
      symbol: 'VOO',
      code: 'US.VOO',
      quote: { last: 540, prev_close: 538, pre: null, post: null, night: null, session: 'regular', source: 'mock', as_of: '', error: '' },
      fund: {},
      valuation: null,
      analyst: null,
      short: null,
      profile: { name: 'Vanguard S&P 500 ETF' },
      flow: null,
      errors: [],
      fetched_at: '',
    } as unknown as SymbolDetailResponse;

    const { unmount } = render(
      <FundamentalsPanel
        symbol="VOO"
        isETF={true}
        overview={sparseEtfOverview}
        ovLoading={false}
        finData={undefined}
        finLoading={false}
        lastPx={540}
        heldSymSet={new Set()}
        onSelectSymbol={() => {}}
      />
    );

    expect(screen.getByText('晨星风格箱 (Style Box) & GICS 行业分布')).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('— / —')).toBeInTheDocument();
    unmount();
  });
});
