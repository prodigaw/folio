import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { escapeXml, safeDecodeURIComponent, safeExternalUrl, safeInternalRoute } from '../utils/url';
import { PreferencesProvider } from '../context/PreferencesContext';
import { useWorkspaceLayout, WorkspaceLayoutProvider } from '../context/WorkspaceLayoutContext';
import { LabPage } from '../pages/LabPage';
import { LabStressPanel } from '../components/lab/LabStressPanel';
import { redactMcpDollarFields } from '../components/lab/labUtils';
import { OrderTicketDrawer } from '../components/drawers/OrderTicketDrawer';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { api } from '../api/client';
import type { StateResponse } from '../types/api';

describe('Strategy Lab, ErrorBoundary & XSS security', () => {
  it('catches widget crashes cleanly inside compact ErrorBoundary and renders Strategy Lab tabs', () => {
    const Boom: React.FC = () => {
      throw new Error('simulated chart crash');
    };
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary compact title="净值曲线">
        <Boom />
      </ErrorBoundary>
    );
    expect(screen.getByText('净值曲线 渲染异常')).toBeInTheDocument();
    errSpy.mockRestore();

    vi.spyOn(api, 'labTaxHarvest').mockResolvedValue({
      short_term_rate_pct: 35,
      long_term_rate_pct: 15,
      total_harvest_loss: 0,
      total_est_savings: 0,
      clean_est_savings: 0,
      wash_sale_flagged: 0,
      candidate_count: 0,
      candidates: [],
      note: 'test',
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/lab']}>
          <PreferencesProvider>
            <LabPage isDemo={true} canTrade={false} onOpenTrade={() => {}} />
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(screen.getByText('策略、风控与诊断实验室')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '税损收割' })).toHaveAttribute('aria-selected', 'true');
    vi.restoreAllMocks();
  });

  it('blocks XSS URL schemes, open redirects, SVG XML injection, and malicious shortcut imports', () => {
    // 1. URL & Route sanitization
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeExternalUrl('vbscript:msgbox(1)')).toBeNull();
    expect(safeExternalUrl('https://user:pass@evil.example/path')).toBeNull();
    expect(safeExternalUrl('https://finance.yahoo.com/quote/NVDA')).toBe('https://finance.yahoo.com/quote/NVDA');
    expect(safeExternalUrl('www.nvidia.com', true)).toBe('https://www.nvidia.com/');
    expect(safeExternalUrl('javascript:alert(1)', true)).toBeNull();

    expect(safeInternalRoute('//evil.com/phish')).toBe('/cockpit');
    expect(safeInternalRoute('/\\evil.com')).toBe('/cockpit');
    expect(safeInternalRoute('/research/NVDA')).toBe('/research/NVDA');

    // 2. Malformed percent-encoding does not crash
    expect(safeDecodeURIComponent('%E0%A4%A', 'NVDA')).toBe('NVDA');

    // 3. SVG XML escaping prevents markup injection
    expect(escapeXml('<script>alert("x")</script>&\'')).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;');

    // 4. Malicious JSON layout import strips unsafe javascript: shortcuts & rejects >128KB payloads
    localStorage.clear();
    let importFn: ((json: string) => { ok: boolean; error?: string }) | null = null;
    let latestLayout: ReturnType<typeof useWorkspaceLayout>['layout'] | null = null;

    const SecHarness: React.FC = () => {
      const ctx = useWorkspaceLayout();
      importFn = ctx.importConfigJson;
      latestLayout = ctx.layout;
      return null;
    };

    const { rerender } = render(
      <MemoryRouter>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <SecHarness />
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </MemoryRouter>
    );

    expect(importFn!('x'.repeat(140 * 1024)).ok).toBe(false);

    const maliciousPayload = JSON.stringify({
      version: 4,
      activePreset: 'custom',
      pages: {
        cockpit: [
          {
            id: 'w1',
            type: 'custom_shortcuts',
            span: 6,
            size: 'auto',
            config: {
              links: [
                { id: 'bad1', label: 'XSS', kind: 'external', target: 'javascript:alert(1)' },
                { id: 'bad2', label: 'Redirect', kind: 'route', target: '//evil.example' },
                { id: 'good1', label: 'Safe', kind: 'external', target: 'https://www.sec.gov/' },
                { id: 'good2', label: 'NVDA', kind: 'route', target: '/research/NVDA' },
              ],
            },
          },
        ],
      },
    });
    let importRes: { ok: boolean; error?: string } = { ok: false };
    act(() => {
      importRes = importFn!(maliciousPayload);
    });
    expect(importRes.ok).toBe(true);
    rerender(
      <MemoryRouter>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <SecHarness />
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </MemoryRouter>
    );
    const links = (latestLayout!.pages.cockpit[0]?.config?.links ?? []) as Array<{ id: string; target: string }>;
    expect(links.map((l) => l.id)).toEqual(['good1', 'good2']);
  });

  it('enforces LabPage total-asset rebalance weights, query error states, strict form validation, seller Theta, alert formatting, and privacy redaction', async () => {
    const harvestSpy = vi.spyOn(api, 'labTaxHarvest').mockRejectedValueOnce(new Error('后端 500 模拟故障'));
    vi.spyOn(api, 'alertsList').mockResolvedValue({
      readonly: true,
      rules: [
        {
          id: 'r-1',
          symbol: 'VOO',
          kind: 'PRICE_ABOVE',
          threshold: 550,
          channel: 'in_app',
          enabled: true,
          cooldown_sec: 1800,
          note: '突破阻力位',
        },
      ],
      events: [],
    });
    const optSpy = vi.spyOn(api, 'labOptionOverlay').mockResolvedValue({
      symbol: 'VOO',
      strategy: 'COVERED_CALL',
      spot_price: 500,
      strike: 535,
      dte_days: 30,
      iv_pct: 20,
      contracts: 1,
      option_price: 2.5,
      total_premium: 250,
      collateral_required: 50000,
      period_return_pct: 0.5,
      annualized_yield_pct: 6.08,
      breakeven_price: 497.5,
      cost_basis_breakeven: 447.5,
      max_profit: 8750,
      incremental_max_profit: 3750,
      upside_cap_price: 535,
      delta: 0.22,
      gamma: 0.012,
      theta_per_day: 0.08,
      theta_total_per_day: 8.0,
      assignment_prob_pct: 19.4,
    });
    vi.spyOn(api, 'labBriefing').mockResolvedValue({
      generated_at: '2026-11-26T00:00:00Z',
      market_session: 'closed',
      headline: 'Folio 组合简报',
      ai_provider: 'deterministic-engine',
      sections: [
        {
          title: '组合核心画像',
          severity: 'info',
          bullets: ['总资产 $100,000.00（股票市值 $90,000.00 + 现金 $10,000.00），组合 Beta 1.05。'],
        },
      ],
      fx_exposure: [],
      mcp_context: {},
    });

    const labState = {
      is_demo: true,
      portfolio: {
        count: 2,
        priced_count: 2,
        coverage_ratio: 1,
        market_value: 90000,
        cost_basis: 80000,
        priced_cost_basis: 80000,
        unrealized_pl: 10000,
        unrealized_pct: 12.5,
        day_change: 0,
        day_change_pct: 0,
        cash: 10000,
        cash_detail: { total: 10000, by_account: {}, source: 'demo', as_of: '', stale: false },
        total_assets: 100000,
        annual_dividend: 0,
        portfolio_yield: 0,
        monthly_dividend: 0,
        top5_concentration: 100,
        accounts: ['IBKR'],
        positions: [
          {
            symbol: 'VOO',
            asset_type: 'ETF',
            description: 'Vanguard S&P 500 ETF',
            currency: 'USD',
            account: 'IBKR',
            quantity: 120,
            quantity_text: '120',
            avg_cost: 450,
            cost_basis: 54000,
            last_price: 500,
            prev_close: 500,
            market_value: 60000,
            unrealized_pl: 6000,
            unrealized_pct: 11.11,
            day_change: 0,
            day_change_pct: 0,
            weight: 66.67,
            annual_dividend: 0,
            dividend_yield: 0,
            quote_source: 'demo',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [],
            fund: {},
          },
          {
            symbol: 'QQQ',
            asset_type: 'ETF',
            description: 'Invesco QQQ',
            currency: 'USD',
            account: 'IBKR',
            quantity: 60,
            quantity_text: '60',
            avg_cost: 433.33,
            cost_basis: 26000,
            last_price: 500,
            prev_close: 500,
            market_value: 30000,
            unrealized_pl: 4000,
            unrealized_pct: 15.38,
            day_change: 0,
            day_change_pct: 0,
            weight: 33.33,
            annual_dividend: 0,
            dividend_yield: 0,
            quote_source: 'demo',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [],
            fund: {},
          },
        ],
      },
      status: { market_label: '休市', market_session: 'closed' } as StateResponse['status'],
      events: [],
      server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 10, time: '' },
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/lab']}>
          <PreferencesProvider>
            <LabPage state={labState} isDemo={true} canTrade={false} onOpenTrade={() => {}} />
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // 1. Query error renders error card + retry instead of fake empty state
    expect(await screen.findByText('无法加载税损收割扫描结果')).toBeInTheDocument();
    expect(screen.queryByText(/暂无需要收割的浮亏税批/)).not.toBeInTheDocument();

    // 2. TaxHarvestPanel defaults to CN 20% / 20% and clearing tax rate input allows empty string with inline validation error
    const stInput = screen.getByLabelText('短期税率') as HTMLInputElement;
    const ltInput = screen.getByLabelText('长期税率') as HTMLInputElement;
    expect(stInput.value).toBe('20');
    expect(ltInput.value).toBe('20');
    fireEvent.change(stInput, { target: { value: '' } });
    expect(stInput.value).toBe('');
    expect(screen.getByText('短期税率须在 0%–55% 之间')).toBeInTheDocument();

    // 3. Keyboard ArrowRight switches from harvest tab to rebalance tab
    const harvestTab = screen.getByRole('tab', { name: /税损收割/ });
    fireEvent.keyDown(harvestTab, { key: 'ArrowRight' });
    expect(await screen.findByText('目标权重与新入金设定（占总资产口径）')).toBeInTheDocument();

    // 4. Total-asset weight basis: VOO = 60%, QQQ = 30%, sum = 90.0%, target cash = 10.0% (NOT 100.1%!)
    expect(screen.getByText(/目标股票 90\.0% · 目标现金 10\.0%/)).toBeInTheDocument();
    expect(screen.getByText(/占总资产 60\.0%/)).toBeInTheDocument();
    expect((screen.getByLabelText('VOO 目标权重') as HTMLInputElement).value).toBe('60');

    // 4b. Alerts tab displays localized Chinese labels and formatted units (P2-06)
    fireEvent.click(screen.getByRole('tab', { name: /实时告警/ }));
    expect(await screen.findByText('股价上破 ≥')).toBeInTheDocument();
    expect(screen.getByText('$550.00')).toBeInTheDocument();
    expect(screen.getByText('站内提醒')).toBeInTheDocument();

    // 5. Switch to copilot tab and verify option calculator rejects empty spot without silent fallback
    fireEvent.click(screen.getByRole('tab', { name: /简报与测算/ }));
    const spotInput = (await screen.findByLabelText('现价 ($)')) as HTMLInputElement;
    fireEvent.change(spotInput, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /计算权利金与希腊字母/ }));
    expect(screen.getByText('现价不能为空且必须大于 0')).toBeInTheDocument();
    expect(optSpy).not.toHaveBeenCalled();

    // Covered Call shortfall warning when contracts * 100 > held quantity (VOO holds 120 shares -> 2 contracts needs 200)
    const contractsInput = screen.getByLabelText(/合约张数/) as HTMLInputElement;
    fireEvent.change(contractsInput, { target: { value: '2' } });
    expect(screen.getByText(/存在 80 股未覆盖缺口/)).toBeInTheDocument();
    fireEvent.change(contractsInput, { target: { value: '1' } });

    // Valid option calc renders positive seller Theta & incremental max profit
    fireEvent.change(spotInput, { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: /计算权利金与希腊字母/ }));
    expect(await screen.findByText(/按成本价真实保本: \$447\.50/)).toBeInTheDocument();
    expect(screen.getByText(/合计 \+\$8\.00\/日/)).toBeInTheDocument();
    expect(screen.getByText('$3,750.00')).toBeInTheDocument();
    expect(screen.getByText(/含浮盈总收益 \$8,750\.00/)).toBeInTheDocument();

    // Verify SegmentedControl uses ARIA radiogroup/radio instead of tablist
    expect(screen.getAllByRole('radiogroup').length).toBeGreaterThan(0);

    expect(harvestSpy).toHaveBeenCalled();
    unmount();
    vi.restoreAllMocks();
  });

  it('redacts dollar amounts in LabPage briefing and option cost basis when privacy mode is enabled', async () => {
    window.localStorage.setItem('folio.privacy', '1');
    try {
      vi.spyOn(api, 'alertsList').mockResolvedValue({ readonly: true, rules: [], events: [] });
      vi.spyOn(api, 'labBriefing').mockResolvedValue({
        generated_at: '2026-11-26T00:00:00Z',
        market_session: 'closed',
        headline: 'Folio 组合简报',
        ai_provider: 'deterministic-engine',
        sections: [
          {
            title: '组合核心画像',
            severity: 'info',
            bullets: ['总资产 $418,450.25（现金 $38,200.00），组合 Beta 1.32，集中度 58.1%。'],
          },
        ],
        fx_exposure: [],
        mcp_context: { total_assets: 418450.25 },
      });

      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { unmount } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/lab?tab=copilot']}>
            <PreferencesProvider>
              <LabPage state={undefined} isDemo={true} canTrade={false} onOpenTrade={() => {}} />
            </PreferencesProvider>
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByText('隐私遮罩')).toBeInTheDocument();
      expect(await screen.findByText(/总资产 ••••（现金 ••••），组合 Beta 1\.32，集中度 58\.1%。/)).toBeInTheDocument();
      expect(screen.queryByText(/418,450/)).not.toBeInTheDocument();

      unmount();
    } finally {
      window.localStorage.removeItem('folio.privacy');
      vi.restoreAllMocks();
    }
  });

  it('redactMcpDollarFields preserves display_name/platform/split while redacting unrealized_pl and currency text', () => {
    const input = {
      display_name: 'Schwab Margin',
      platform: 'ibkr',
      split: '10:1',
      unrealized_pl: 12500.5,
      day_pl: -420.1,
      pl_pct: 12.3,
      note: '净值 $120,000.00，Beta 1.1',
      nested: [{ display_name: 'VOO', market_value: 50000, split_ratio: '2:1' }],
    };
    const out = redactMcpDollarFields(input) as Record<string, unknown>;
    expect(out.display_name).toBe('Schwab Margin');
    expect(out.platform).toBe('ibkr');
    expect(out.split).toBe('10:1');
    expect(out.unrealized_pl).toBe('[REDACTED_PRIVACY_MODE]');
    expect(out.day_pl).toBe('[REDACTED_PRIVACY_MODE]');
    expect(out.pl_pct).toBe('[REDACTED_PRIVACY_MODE]');
    expect(out.note).toBe('净值 ••••，Beta 1.1');
    const nested = out.nested as Array<Record<string, unknown>>;
    expect(nested[0].display_name).toBe('VOO');
    expect(nested[0].split_ratio).toBe('2:1');
    expect(nested[0].market_value).toBe('[REDACTED_PRIVACY_MODE]');
  });

  it('formats negative VaR/CVaR with Math.abs and colors positive stress shock with var(--market-up)', async () => {
    vi.spyOn(api, 'labStressTest').mockResolvedValue({
      current_nav: 100000,
      portfolio_beta: 1.05,
      est_annual_vol_pct: 18.2,
      daily_var_95: 900,
      monthly_var_95: -4200,
      monthly_cvar_95: -6100,
      top3_weight_pct: 48,
      concentration_hhi: 1500,
      scenarios: [
        {
          id: 'rate-cut',
          name: '超预期降息反弹',
          description: '利率下行利好成长股',
          market_shock_pct: 12,
          portfolio_impact_pct: 14.5,
          impact_dollar: 14500,
          projected_nav: 114500,
          margin_call_risk: false,
          worst_symbol: 'SGOV',
          worst_symbol_pct: 0.2,
        },
      ],
      monte_carlo: [],
      monte_carlo_note: 'test',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <LabStressPanel accountScope="ALL" enabled={true} />
        </PreferencesProvider>
      </QueryClientProvider>
    );

    expect(await screen.findByText('-$4,200.00')).toBeInTheDocument();
    expect(screen.getByText('-$6,100.00')).toBeInTheDocument();
    expect(screen.queryByText('--$4,200.00')).not.toBeInTheDocument();

    const posImpact = screen.getByText('+14.50% (+$14,500.00)');
    expect(posImpact).toHaveStyle({ color: 'var(--market-up)' });

    unmount();
    vi.restoreAllMocks();
  });
});

describe('OrderTicketDrawer sub-dollar precision & non-held quote fallback', () => {
  it('displays 4-decimal sub-dollar prices for FFAI and preserves sub-penny limit pricing', async () => {
    vi.spyOn(api, 'tradeAccounts').mockResolvedValue({
      mode: 'live',
      accounts: [
        {
          account_id: 's-hash',
          account_hash: 's-hash',
          broker: 'schwab',
          broker_label: 'Charles Schwab',
          account: '…2777',
          type: 'MARGIN',
          buying_power: 11.8,
          cash_available: 11.8,
          liquidation_value: 120.29,
          positions: {},
          capabilities: {
            fractional_shares: false,
            dollar_orders: false,
            extended_hours: true,
            transactions: true,
            margin_metrics: true,
            live_stream: true,
            note: '嘉信 Trader API 仅接受整股委托',
          },
        },
      ],
    });
    vi.spyOn(api, 'researchOrderBook').mockResolvedValue({
      symbol: 'FFAI',
      bids: [{ price: 0.099, volume: 10000, orders: 1 }],
      asks: [{ price: 0.1025, volume: 200, orders: 1 }],
      source: 'moomoo-lv2',
      updated_at: '2026-11-27T00:00:00Z',
    });
    vi.spyOn(api, 'researchOverview').mockResolvedValue({
      symbol: 'FFAI',
      code: 'US.FFAI',
      quote: { last: 0.1072, prev_close: 0.093, pre: null, post: null, night: null, session: 'holiday', source: 'moomoo', as_of: '', error: '' },
      fund: {},
      valuation: null,
      analyst: null,
      short: null,
      profile: { name: 'Faraday Future Intelligent Electric', sector: 'Consumer Cyclical', industry: 'Auto', description: '' },
      flow: null,
      errors: [],
      fetched_at: '',
    });
    const previewSpy = vi.spyOn(api, 'tradePreview').mockResolvedValue({
      preview_token: 'tok-ffai-1',
      expires_at: '2026-11-27T01:00:00Z',
      expires_in_seconds: 180,
      account_hash: 's-hash',
      account: '…2777',
      broker: 'schwab',
      broker_label: 'Charles Schwab',
      capabilities: {
        fractional_shares: false,
        dollar_orders: false,
        extended_hours: true,
        transactions: true,
        margin_metrics: true,
        live_stream: true,
      },
      spec: {
        account_hash: 's-hash',
        symbol: 'FFAI',
        side: 'BUY',
        order_mode: 'SHARES',
        quantity: 1,
        order_type: 'LIMIT',
        session: 'NORMAL',
        duration: 'DAY',
        price: 0.1008,
      },
      reference_price: 0.1008,
      estimated_shares: 1,
      estimated_notional: 0.1,
      estimated_commission: 0,
      estimated_fees: 0,
      buying_power_before: 11.8,
      buying_power_after: 11.7,
      warnings: [],
      rejects: [],
      mode: 'live',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <PreferencesProvider>
            <OrderTicketDrawer
              open={true}
              draft={{ symbol: 'FFAI', side: 'BUY', order_type: 'LIMIT', quantity: 1 }}
              onClose={() => {}}
            />
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Displays non-held FFAI 4dp quote from researchOverview fallback
    expect(await screen.findByText('$0.1072')).toBeInTheDocument();
    expect(await screen.findByText('Faraday Future Intelligent Electric')).toBeInTheDocument();

    // Quick-fill mid button preserves 4dp sub-penny precision (0.0990 + 0.1025) / 2 = 0.1008
    const midBtn = await screen.findByRole('button', { name: /中间 \$0\.1008/ });
    fireEvent.click(midBtn);

    const priceInput = document.querySelector('input[min="0.0001"][step="any"]') as HTMLInputElement;
    expect(priceInput).not.toBeNull();
    expect(priceInput.value).toBe('0.1008');

    // Submit preview form and verify exact sub-penny price is sent
    fireEvent.click(screen.getByRole('button', { name: /1\. 执行预检 Preview/ }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(previewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: 'FFAI',
        order_type: 'LIMIT',
        price: 0.1008,
      })
    );

    unmount();
    vi.restoreAllMocks();
  });
});
