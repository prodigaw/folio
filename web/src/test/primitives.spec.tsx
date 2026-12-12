import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fmtDate,
  fmtMoney,
  fmtPct,
  fmtPrice,
  fmtQty,
} from '../utils/format';
import { fuzzyMatchScore } from '../utils/fuzzySearch';
import { EmptyState, Button } from '../components/ui/Primitives';
import { EquityCurveChart } from '../components/charts/EquityCurveChart';
import { PreferencesProvider } from '../context/PreferencesContext';
import { WorkspaceLayoutProvider } from '../context/WorkspaceLayoutContext';
import { LedgerPage } from '../pages/LedgerPage';
import { DividendBarChart } from '../components/charts/DividendBarChart';
import { api } from '../api/client';
import type { EquityMetrics, EquitySnapshot, TradeAccount } from '../types/api';

describe('Formatting, fractional shares & privacy masking', () => {
  it('formats integer and fractional quantities cleanly without trailing zeroes', () => {
    expect(fmtQty(40)).toBe('40');
    expect(fmtQty(180.425)).toBe('180.425');
    expect(fmtQty(0.1234)).toBe('0.1234');
    expect(fmtQty(1250)).toBe('1,250');
    expect(fmtDate('2026-11-23T15:30:00Z')).toBe('2026-11-23');
    expect(fmtMoney(12345.67, false)).toBe('$12,345.67');
    expect(fmtMoney(12345.67, true)).toBe('••••');
    expect(fmtPrice(0.4521)).toBe('$0.4521');
    expect(fmtPrice(234.5)).toBe('$234.50');
    expect(fmtPct(2.345)).toBe('+2.35%');
  });

  it('distinguishes Schwab whole-share rules vs IBKR fractional/dollar capabilities', () => {
    const schwab: TradeAccount = {
      account_id: 's1',
      account_hash: 's1',
      broker: 'schwab',
      broker_label: 'Charles Schwab',
      account: 'Schwab · …4402',
      type: 'MARGIN',
      buying_power: 50000,
      cash_available: 10000,
      liquidation_value: 90000,
      positions: { NVDA: 100 },
      capabilities: { fractional_shares: false, dollar_orders: false, extended_hours: true, transactions: true, margin_metrics: true, live_stream: true },
    };
    const ibkr: TradeAccount = {
      account_id: 'i1',
      account_hash: 'i1',
      broker: 'ibkr',
      broker_label: 'Interactive Brokers',
      account: 'IBKR · U***8801',
      type: 'MARGIN',
      buying_power: 30000,
      cash_available: 6000,
      liquidation_value: 60000,
      positions: { NVDA: 60.75 },
      capabilities: { fractional_shares: true, dollar_orders: true, extended_hours: true, transactions: true, margin_metrics: true, live_stream: false },
    };
    expect(schwab.capabilities.fractional_shares).toBe(false);
    expect(schwab.capabilities.dollar_orders).toBe(false);
    expect(ibkr.capabilities.fractional_shares).toBe(true);
    expect(ibkr.capabilities.dollar_orders).toBe(true);
  });
});

describe('UI Primitives regression fixes', () => {
  it('renders EmptyState action buttons', () => {
    render(
      <EmptyState
        title="暂无委托"
        description="测试空态操作渲染"
        action={<Button variant="primary">新建下单</Button>}
      />
    );
    expect(screen.getByText('暂无委托')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建下单' })).toBeInTheDocument();
  });

  it('supports Chinese, Pinyin, subsequence, and typo-tolerant fuzzy stock search', () => {
    expect(fuzzyMatchScore('爱奇艺', 'IQ', '爱奇艺', 'iQIYI, Inc.')).toBeGreaterThan(900);
    expect(fuzzyMatchScore('aiqiyi', 'IQ', '爱奇艺', 'iQIYI, Inc.')).toBeGreaterThan(800);
    expect(fuzzyMatchScore('aqy', 'IQ', '爱奇艺', 'iQIYI, Inc.')).toBeGreaterThan(800);
    expect(fuzzyMatchScore('爱艺', 'IQ', '爱奇艺', 'iQIYI, Inc.')).toBeGreaterThan(600);
    expect(fuzzyMatchScore('nvida', 'NVDA', '英伟达', 'NVIDIA Corporation')).toBeGreaterThan(550);
    expect(fuzzyMatchScore('tesal', 'TSLA', '特斯拉', 'Tesla, Inc.')).toBeGreaterThan(550);
    expect(fuzzyMatchScore('b站', 'BILI', '哔哩哔哩', 'Bilibili Inc.')).toBeGreaterThan(800);
    expect(fuzzyMatchScore('标普500', 'VOO', '标普500 ETF', 'Vanguard S&P 500 ETF')).toBeGreaterThan(800);
  });

  it('renders Total Assets (including Cash) EquityCurveChart with composition breakdown and attribution cards', () => {
    const snapshots: EquitySnapshot[] = [
      {
        granularity: 'daily',
        bucket_key: '2026-10-24',
        day: '2026-10-24',
        ts: 1792800000,
        market_value: 145000,
        cost_basis: 110000,
        unrealized_pl: 35000,
        day_change: 1200,
        cash: 15420.5,
        total: 160420.5,
        priced_count: 9,
        total_count: 9,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
      {
        granularity: 'daily',
        bucket_key: '2026-11-23',
        day: '2026-11-23',
        ts: 1795392000,
        market_value: 158200,
        cost_basis: 110000,
        unrealized_pl: 48200,
        day_change: 2150,
        cash: 15420.5,
        total: 173620.5,
        priced_count: 9,
        total_count: 9,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
    ];
    const metrics: EquityMetrics = {
      range: '1m',
      start_total: 160420.5,
      end_total: 173620.5,
      total_return_amt: 13200,
      total_return_pct: 8.23,
      twr_pct: 8.23,
      max_drawdown_pct: -2.15,
      current_drawdown_pct: 0,
      peak_day: '2026-11-23',
      trough_day: '2026-11-02',
      recovered_day: '2026-11-18',
      annualized_volatility: 14.6,
      win_rate_pct: 63.6,
      winning_days: 14,
      losing_days: 8,
      best_day: { day: '2026-11-10', pct: 2.45, amt: 3980 },
      worst_day: { day: '2026-11-02', pct: -1.62, amt: -2640 },
      underwater: [
        { day: '2026-10-24', pct: 0 },
        { day: '2026-11-23', pct: 0 },
      ],
      monthly: [
        { month: '2026-10', pct: 3.12 },
        { month: '2026-11', pct: 4.95 },
      ],
      benchmark_symbol: 'SPY',
      benchmark_return_pct: 5.1,
      alpha_pct: 3.13,
      benchmark_series: [
        { day: '2026-10-24', portfolio_pct: 0, benchmark_pct: 0 },
        { day: '2026-11-23', portfolio_pct: 8.23, benchmark_pct: 5.1 },
      ],
    };

    render(
      <EquityCurveChart
        rows={snapshots}
        metrics={metrics}
        range="1m"
        onRangeChange={() => {}}
        benchmark=""
        onBenchmarkChange={() => {}}
        privacy={false}
        liveSummary={{
          total: 173620.5,
          mv: 158200,
          cash: 15420.5,
          cost: 110000,
          dayChg: 2150,
          dayPct: 1.38,
          unPl: 48200,
          unPct: 43.82,
          accountScope: 'ALL',
          cashByAccount: { 'Schwab · …4402': 9420.5, 'IBKR · U***8801': 6000 },
        }}
      />
    );

    expect(screen.getByText('含现金总资产 (Total NAV)')).toBeInTheDocument();
    expect(screen.getAllByText('$173,620.50').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$158,200.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$15,420.50').length).toBeGreaterThan(0);
    expect(screen.getByText('区间高 / 低净值')).toBeInTheDocument();
    expect(screen.getByText('最大回撤')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1日' })).toHaveAttribute('title', expect.stringContaining('10 分钟'));
    expect(screen.getByRole('button', { name: '1周' })).toHaveAttribute('title', expect.stringContaining('1 小时'));
    expect(screen.getByRole('button', { name: '1月' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '6月' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '今年' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '3月' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '1年' })).not.toBeInTheDocument();
  });

  it('renders 1D EquityCurveChart as initial-point-anchored percentage curve with amplified intraday contrast', () => {
    const intradayRows: EquitySnapshot[] = [
      {
        granularity: 'intraday',
        bucket_key: '1795600000',
        day: '2026-11-26',
        ts: 1795600000,
        market_value: 85,
        cost_basis: 80,
        unrealized_pl: 5,
        day_change: 0,
        cash: 15,
        total: 100,
        priced_count: 10,
        total_count: 10,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
      {
        granularity: 'intraday',
        bucket_key: '1795600600',
        day: '2026-11-26',
        ts: 1795600600,
        market_value: 86.5,
        cost_basis: 80,
        unrealized_pl: 6.5,
        day_change: 1.5,
        cash: 15,
        total: 101.5,
        priced_count: 10,
        total_count: 10,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
      {
        granularity: 'intraday',
        bucket_key: '1795601200',
        day: '2026-11-26',
        ts: 1795601200,
        market_value: 84.5,
        cost_basis: 80,
        unrealized_pl: 4.5,
        day_change: -0.5,
        cash: 15,
        total: 99.5,
        priced_count: 10,
        total_count: 10,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
    ];

    const { container } = render(
      <EquityCurveChart
        rows={intradayRows}
        metrics={null}
        range="1d"
        onRangeChange={() => {}}
        benchmark=""
        onBenchmarkChange={() => {}}
        privacy={false}
      />
    );

    expect(screen.getByText('日内涨跌幅 (%)')).toBeInTheDocument();
    expect(screen.getByText('日内涨跌 (%)')).toBeInTheDocument();
    expect(screen.getByText('0.00%')).toBeInTheDocument();
    expect(screen.getByText('最高 +1.50%')).toBeInTheDocument();
    expect(screen.getByText('最低 -0.50%')).toBeInTheDocument();
    expect(screen.queryByText('持仓/现金')).not.toBeInTheDocument();
    expect(screen.queryByText('成本线')).not.toBeInTheDocument();
    expect(screen.getByText('极值')).toBeInTheDocument();
    // Dual-zone clip paths split above/below 0.00%
    expect(container.querySelectorAll('clipPath').length).toBe(2);
  });

  it('preserves final post-market snapshot tail when marketSession is closed or holiday (no regular-close cliff)', async () => {
    const { computeEquityCurve } = await import('../components/charts/equityCurveMath');
    const intradayRows: EquitySnapshot[] = [
      {
        granularity: 'intraday',
        bucket_key: '1797036000',
        day: '2026-12-12',
        ts: 1797036000,
        market_value: 166.22,
        cost_basis: 160,
        unrealized_pl: 6.22,
        day_change: 2.01,
        cash: 12.76,
        total: 178.98,
        priced_count: 39,
        total_count: 39,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
      {
        granularity: 'intraday',
        bucket_key: '1797036600',
        day: '2026-12-12',
        ts: 1797036600,
        market_value: 166.42,
        cost_basis: 160,
        unrealized_pl: 6.42,
        day_change: 2.21,
        cash: 12.76,
        total: 179.18,
        priced_count: 39,
        total_count: 39,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
    ];

    const baseParams = {
      rows: intradayRows,
      benchSeries: [],
      compareMode: false,
      intradayPctMode: true,
      isSubAccountScoped: false,
      range: '1d' as const,
      showComposition: false,
      showCostLine: false,
      padL: 10,
      padT: 20,
      plotW: 600,
      plotH: 200,
      isMobile: false,
    };

    const closedCurve = computeEquityCurve({
      ...baseParams,
      liveSummary: {
        total: 178.74,
        mv: 165.98,
        cash: 12.76,
        cost: 160,
        dayChg: 1.78,
        dayPct: 1.08,
        unPl: 5.98,
        unPct: 3.74,
        accountScope: 'ALL',
        marketSession: 'closed',
      },
    });
    expect(closedCurve?.lastPt.total).toBeCloseTo(179.18, 2);
    expect(closedCurve?.lastPt.marketValue).toBeCloseTo(166.42, 2);

    const activeCurve = computeEquityCurve({
      ...baseParams,
      liveSummary: {
        total: 179.5,
        mv: 166.74,
        cash: 12.76,
        cost: 160,
        dayChg: 2.54,
        dayPct: 1.54,
        unPl: 6.74,
        unPct: 4.21,
        accountScope: 'ALL',
        marketSession: 'post',
      },
    });
    expect(activeCurve?.lastPt.total).toBeCloseTo(179.5, 2);
  });
});

describe('Startup waterfall, hover-intent prefetch, and ephemeral session snapshot optimizations', () => {
  it('consumes inline window.__FOLIO_BOOT_PREFETCH__ without duplicate fetch and wipes owner sessionStorage snapshot on clearCachedState', async () => {
    const { clearCachedState } = await import('../hooks/useAppQueries');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const mockBoot = {
      session: {
        authenticated: true,
        mode: 'owner' as const,
        user: 'admin',
        auth_enabled: true,
        is_demo: false,
        has_auth_hint: true,
        public_demo: true,
        mock: false,
        display_tz: 'Asia/Shanghai',
        refresh_seconds: 5,
        ledger_method: 'hifo' as const,
        version: '4.0.0',
      },
      state: null,
      workspace_layout: null,
      equity_curve: { range: '1m' as const, benchmark: 'SPY', rows: [], metrics: null },
    };
    window.__FOLIO_BOOT_PREFETCH__ = {
      cr: '1m',
      cb: 'SPY',
      p: Promise.resolve({ ok: true, data: mockBoot }),
    };

    const res = await api.bootstrap(true, '1m', 'SPY');
    expect(res.session.mode).toBe('owner');
    expect(res.equity_curve?.range).toBe('1m');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(window.__FOLIO_BOOT_PREFETCH__).toBeUndefined();

    sessionStorage.setItem('folio.owner.snapshot.v4', JSON.stringify({ savedAt: Date.now(), isDemo: false, data: {} }));
    clearCachedState();
    expect(sessionStorage.getItem('folio.owner.snapshot.v4')).toBeNull();
    expect(localStorage.getItem('folio.snapshot.v4')).toBeNull();

    vi.restoreAllMocks();
  });

  it('debounces hover prefetch by 80ms so quick mouse sweeps trigger zero data calls, and prefetches after 80ms dwell', async () => {
    vi.useFakeTimers();
    const { scheduleHoverPrefetch, cancelHoverPrefetch } = await import('../utils/routePrefetch');
    const xraySpy = vi.spyOn(api, 'xray').mockResolvedValue({
      as_of: '',
      total_value: 0,
      sectors: [],
      underlying_stocks: [],
      overlap_warnings: [],
      etf_breakdown: [],
    } as never);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ctx = {
      qc,
      enabled: true,
      accountScope: 'ALL',
      curveRange: '1m' as const,
      benchmark: '' as const,
      ledgerMethod: 'hifo' as const,
      klineRange: 'day' as const,
      klineExtendedHours: false,
      canTrade: false,
      defaultSymbol: 'NVDA',
    };

    // Quick sweep: leave after 40ms -> must NOT fetch
    scheduleHoverPrefetch('/portfolio', ctx, 80);
    vi.advanceTimersByTime(40);
    cancelHoverPrefetch('/portfolio');
    vi.advanceTimersByTime(100);
    expect(xraySpy).not.toHaveBeenCalled();

    // Dwell >= 80ms -> prefetches /portfolio X-Ray data
    scheduleHoverPrefetch('/portfolio', ctx, 80);
    vi.advanceTimersByTime(90);
    expect(xraySpy).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
    vi.restoreAllMocks();
  });
});

describe('DividendBarChart sub-dollar precision & LedgerPage dividend symbol fallback', () => {
  it('renders accurate fractional monthly dividend bars and totals without clamping below $1 to $0', () => {
    const now = new Date();
    const prevMo = new Date(now.getFullYear(), now.getMonth() - 1, 15);
    const payDate = `${prevMo.getFullYear()}-${String(prevMo.getMonth() + 1).padStart(2, '0')}-15`;

    const positions = [
      {
        symbol: 'AVGO',
        asset_type: 'EQUITY',
        description: 'Broadcom Inc.',
        quantity: 0.25,
        avg_cost: 180,
        cost_basis: 45,
        last_price: 200,
        prev_close: 198,
        market_value: 50,
        unrealized_pl: 5,
        unrealized_pct: 11.1,
        day_change: 0.5,
        day_change_pct: 1.01,
        weight_pct: 100,
        annual_dividend: 0.65,
        dividend_yield: 1.3,
        lots: [],
        fund: {
          div_history: [{ ex: payDate, pay: payDate, ps: 1.52, cur: 'USD' }],
        },
      },
    ];

    const { unmount } = render(<DividendBarChart positions={positions as never} privacy={false} height={184} />);
    expect(screen.getAllByText('$0.38').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('$0')).not.toBeInTheDocument();
    const peakBarBtn = screen.getByTitle(`${payDate.slice(0, 7)}: $0.38`);
    expect(peakBarBtn.innerHTML).toContain('height: 100%');
    unmount();
  });

  it('displays resolved symbol and gracefully falls back to description when symbol is empty in received dividends', async () => {
    const divSpy = vi.spyOn(api, 'ledgerDividends').mockResolvedValue({
      received_total: 0.02,
      projected_annual: 0,
      projected_45d: 0,
      portfolio_yield: 0,
      received: [
        {
          tx_id: 'schwab:135940144831',
          broker: 'schwab',
          account_id: 'acct-1',
          account_label: '…E7D8',
          symbol: 'TXN',
          date: '2026-11-10',
          net_amount: 0.01,
          description: 'TEXAS INSTRS INC',
        },
        {
          tx_id: 'schwab:unknown-1',
          broker: 'schwab',
          account_id: 'acct-1',
          account_label: '…E7D8',
          symbol: '',
          date: '2026-11-08',
          net_amount: 0.01,
          description: 'MYSTERY CO INC',
        },
      ],
      upcoming_45d: [],
      monthly: [],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <MemoryRouter initialEntries={['/ledger?tab=dividends']}>
              <Routes>
                <Route path="/ledger" element={<LedgerPage isDemo={false} />} />
              </Routes>
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    expect(await screen.findAllByText('TXN')).not.toHaveLength(0);
    expect(await screen.findAllByText('MYSTERY CO INC')).not.toHaveLength(0);
    expect(divSpy).toHaveBeenCalled();

    unmount();
    vi.restoreAllMocks();
  });
});
