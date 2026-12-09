import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fmtPrice, fmtQty, maskMoneyInText } from '../utils/format';
import { PreferencesProvider } from '../context/PreferencesContext';
import { WorkspaceLayoutProvider } from '../context/WorkspaceLayoutContext';
import { PortfolioPage } from '../pages/PortfolioPage';
import { LoginPage } from '../pages/LoginPage';
import { SettingsPage } from '../pages/SettingsPage';
import { MfaSecurityCard } from '../components/settings/MfaSecurityCard';
import { OrderTicketDrawer } from '../components/drawers/OrderTicketDrawer';
import { applyLiveQuotesToState } from '../hooks/useLiveStream';
import { api } from '../api/client';
import type { StateResponse, TradeAccount } from '../types/api';

describe('TOTP Multi-Factor Authentication (Login & Settings Enrollment)', () => {
  it('completes two-step MFA login challenge with TOTP or recovery code', async () => {
    const loginSpy = vi.spyOn(api, 'login').mockResolvedValue({
      mfa_required: true,
      mfa_challenge: 'chal-token-123',
      mfa_methods: ['totp', 'recovery_code'],
      expires_in: 300,
    });
    const verifySpy = vi.spyOn(api, 'verifyMfa').mockResolvedValue({
      user: 'owner',
      auth_on: true,
      expires_at: '2027-01-01T00:00:00Z',
      ttl_days: 30,
      mfa_used_recovery: false,
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/login']}>
          <PreferencesProvider>
            <Routes>
              <Route path="/login" element={<LoginPage publicDemo={true} />} />
              <Route path="/cockpit" element={<div>COCKPIT_OK</div>} />
            </Routes>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'owner' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'secret-pass' } });
    fireEvent.click(screen.getByRole('button', { name: /登录进入驾驶舱/ }));

    expect(await screen.findByText('输入二次验证码')).toBeInTheDocument();
    expect(loginSpy).toHaveBeenCalledWith('owner', 'secret-pass');

    // Toggle recovery code mode and back
    fireEvent.click(screen.getByText(/丢失验证器？使用一次性恢复码/));
    expect(screen.getByLabelText('一次性恢复码')).toBeInTheDocument();
    fireEvent.click(screen.getByText(/改用 6 位验证器动态码/));

    const otpInput = screen.getByLabelText('6 位动态验证码') as HTMLInputElement;
    fireEvent.change(otpInput, { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: /完成验证并登录/ }));

    expect(await screen.findByText('COCKPIT_OK')).toBeInTheDocument();
    expect(verifySpy).toHaveBeenCalledWith('chal-token-123', '654321');

    unmount();
    vi.restoreAllMocks();
  });

  it('enrolls TOTP MFA in Settings and displays one-time recovery codes', async () => {
    vi.spyOn(api, 'mfaStatus').mockResolvedValue({
      auth_enabled: true,
      enabled: false,
      method: 'totp',
      recovery_codes_remaining: 0,
    });
    vi.spyOn(api, 'mfaSetup').mockResolvedValue({
      secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
      otpauth_uri: 'otpauth://totp/Folio:owner?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Folio',
      issuer: 'Folio Workstation',
      account: 'owner',
    });
    const enableSpy = vi.spyOn(api, 'mfaEnable').mockResolvedValue({
      enabled: true,
      recovery_codes: ['ABCD-2345', 'EFGH-6789', 'JKLM-2345', 'NPQR-6789', 'STUV-2345', 'WXYZ-6789', 'A2B3-C4D5', 'E6F7-G8H9'],
      recovery_codes_remaining: 8,
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <MfaSecurityCard
            isDemo={false}
            session={{
              authenticated: true,
              mode: 'owner',
              user: 'owner',
              auth_enabled: true,
              is_demo: false,
              has_auth_hint: true,
              public_demo: true,
              mock: false,
              display_tz: 'Asia/Shanghai',
              refresh_seconds: 5,
              version: '4.0.0',
            }}
          />
        </PreferencesProvider>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: /开启双因素认证/ }));
    expect(await screen.findByText('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('输入当前登录密码'), { target: { value: 'my-pass' } });
    fireEvent.change(screen.getByPlaceholderText('例如 123456'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /验证并启用 MFA/ }));

    expect(await screen.findByText('ABCD-2345')).toBeInTheDocument();
    expect(screen.getByText('E6F7-G8H9')).toBeInTheDocument();
    expect(enableSpy).toHaveBeenCalledWith('my-pass', '123456');

    unmount();
    vi.restoreAllMocks();
  });

  it('renders QueryErrorPanel instead of falsely showing 未开启 MFA when mfaStatus fails', async () => {
    const statusSpy = vi.spyOn(api, 'mfaStatus').mockRejectedValueOnce(new Error('MFA 接口 503 不可用'));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <MfaSecurityCard
            isDemo={false}
            session={{
              authenticated: true,
              mode: 'owner',
              user: 'owner',
              auth_enabled: true,
              is_demo: false,
              has_auth_hint: true,
              public_demo: true,
              mock: false,
              display_tz: 'Asia/Shanghai',
              refresh_seconds: 5,
              version: '4.0.0',
            }}
          />
        </PreferencesProvider>
      </QueryClientProvider>
    );

    expect(await screen.findByText('无法读取双因素认证 (MFA) 状态')).toBeInTheDocument();
    expect(screen.getByText('MFA 接口 503 不可用')).toBeInTheDocument();
    expect(screen.queryByText('未开启 MFA')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /开启双因素认证/ })).not.toBeInTheDocument();

    // Retry button triggers refetch
    statusSpy.mockResolvedValueOnce({
      auth_enabled: true,
      enabled: true,
      method: 'totp',
      recovery_codes_remaining: 6,
    });
    fireEvent.click(screen.getByRole('button', { name: /重新加载/ }));
    expect(await screen.findByText('已受 MFA 保护')).toBeInTheDocument();

    unmount();
    vi.restoreAllMocks();
  });

  it('redacts currency magnitudes, HKD/CNY, quantities, and avg costs in privacy mode', () => {
    expect(maskMoneyInText('组合净值 $1.25M，可用 HK$ 50,000 与 ¥12,300（1,500 USD / 800 CNY），Beta 1.15，涨 +3.2%')).toBe(
      '组合净值 ••••，可用 •••• 与 ••••（•••• / ••••），Beta 1.15，涨 +3.2%'
    );
    expect(fmtQty(125.5, false)).toBe('125.5');
    expect(fmtQty(125.5, true)).toBe('••••');
    expect(fmtPrice(120.5, false)).toBe('$120.50');
    expect(fmtPrice(120.5, true)).toBe('••••');
  });

  it('updates lots[].market_value and uses priced_cost_basis in applyLiveQuotesToState', () => {
    const baseState = {
      is_demo: false,
      portfolio: {
        count: 2,
        priced_count: 1,
        coverage_ratio: 0.5,
        market_value: 1000,
        cost_basis: 2000,
        priced_cost_basis: 800,
        unrealized_pl: 200,
        unrealized_pct: 25,
        day_change: 0,
        day_change_pct: 0,
        cash: 500,
        cash_detail: { total: 500, by_account: { A1: 500 }, source: 'test', as_of: '', stale: false },
        total_assets: 1500,
        annual_dividend: 0,
        portfolio_yield: 0,
        monthly_dividend: 0,
        top5_concentration: 100,
        accounts: ['A1', 'A2'],
        positions: [
          {
            symbol: 'NVDA',
            asset_type: 'EQUITY',
            description: 'NVIDIA',
            currency: 'USD',
            account: 'A1',
            quantity: 10,
            quantity_text: '10',
            avg_cost: 80,
            cost_basis: 800,
            last_price: 100,
            prev_close: 95,
            market_value: 1000,
            unrealized_pl: 200,
            unrealized_pct: 25,
            day_change: 50,
            day_change_pct: 5.26,
            weight: 100,
            annual_dividend: 0,
            dividend_yield: 0,
            quote_source: 'moomoo',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [
              { account_id: 'a1', broker: 'schwab', account: 'A1', quantity: 4, quantity_text: '4', avg_cost: 80, cost_basis: 320, market_value: 400, share_pct: 40 },
              { account_id: 'a2', broker: 'ibkr', account: 'A2', quantity: 6, quantity_text: '6', avg_cost: 80, cost_basis: 480, market_value: 600, share_pct: 60 },
            ],
            fund: {},
          },
          {
            symbol: 'UNPRICED',
            asset_type: 'EQUITY',
            description: 'Unpriced',
            currency: 'USD',
            account: 'A1',
            quantity: 10,
            quantity_text: '10',
            avg_cost: 120,
            cost_basis: 1200,
            last_price: null,
            prev_close: null,
            market_value: null,
            unrealized_pl: null,
            unrealized_pct: null,
            day_change: null,
            day_change_pct: null,
            weight: null,
            annual_dividend: 0,
            dividend_yield: null,
            quote_source: '',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [{ account_id: 'a1', broker: 'schwab', account: 'A1', quantity: 10, quantity_text: '10', avg_cost: 120, cost_basis: 1200, market_value: null, share_pct: 100 }],
            fund: {},
          },
        ],
      },
      status: {
        mode: 'live',
        mock: false,
        health: 'healthy',
        health_reason: 'ok',
        market_session: 'regular',
        market_label: '盘中',
        display_tz: 'Asia/Shanghai',
        schwab: { enabled: true, mode: 'api' },
        moomoo: { enabled: true, group: 'US', manage_mode: 'append', prune_scope: 'system', dry_run: false, present: 1 },
        quotes: { source: 'moomoo', priced: 1, total: 2 },
        insights: { provider: 'moomoo' },
        updated_at: '',
      },
      events: [],
    } as unknown as StateResponse;

    const updated = applyLiveQuotesToState(baseState, [{ symbol: 'NVDA', last_price: 120, source: 'schwab-wss' }])!;
    expect(updated.portfolio.positions[0].lots[0].market_value).toBe(480);
    expect(updated.portfolio.positions[0].lots[1].market_value).toBe(720);
    // Only priced_cost_basis (800) should be deducted, NOT unpriced 1200: 1200 - 800 = 400
    expect(updated.portfolio.priced_cost_basis).toBe(800);
    expect(updated.portfolio.unrealized_pl).toBe(400);
  });

  it('blocks order submission when OrderTicketDrawer preview contains rejects', async () => {
    const accounts: TradeAccount[] = [
      {
        account_id: 'h-schwab',
        account_hash: 'h-schwab',
        account: '…1234',
        broker: 'schwab',
        broker_label: 'Schwab',
        type: 'MARGIN',
        cash_available: 1000,
        buying_power: 1000,
        liquidation_value: 5000,
        positions: { NVDA: 5 },
        capabilities: {
          fractional_shares: false,
          dollar_orders: false,
          extended_hours: true,
          transactions: true,
          margin_metrics: true,
          live_stream: true,
        },
      },
    ];
    vi.spyOn(api, 'tradeAccounts').mockResolvedValue({ accounts, mode: 'live' });
    vi.spyOn(api, 'researchOrderBook').mockResolvedValue({ symbol: 'NVDA', bids: [], asks: [], source: 'mock', updated_at: '' });
    vi.spyOn(api, 'researchOverview').mockResolvedValue({
      symbol: 'NVDA',
      quote: { last: 100, prev_close: 98, pre: null, post: null, night: null, session: 'regular', source: 'mock', as_of: '', error: '', name: 'NVIDIA' },
      profile: { name: 'NVIDIA' },
      dividends: {},
    } as never);
    vi.spyOn(api, 'tradePreview').mockResolvedValue({
      preview_token: 'tok-123',
      expires_at: new Date(Date.now() + 180_000).toISOString(),
      expires_in_seconds: 180,
      account_hash: 'h-schwab',
      account: '…1234',
      broker: 'schwab',
      broker_label: 'Schwab',
      capabilities: accounts[0].capabilities,
      spec: {
        account_hash: 'h-schwab',
        symbol: 'NVDA',
        side: 'BUY',
        order_mode: 'SHARES',
        quantity: 100,
        cash_amount: null,
        order_type: 'MARKET',
        session: 'NORMAL',
        duration: 'DAY',
      },
      reference_price: 100,
      estimated_shares: 100,
      estimated_notional: 10000,
      estimated_commission: 0,
      estimated_fees: 0,
      buying_power_before: 1000,
      buying_power_after: -9000,
      warnings: [],
      rejects: ['可用购买力不足'],
      mode: 'live',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <OrderTicketDrawer
            open={true}
            draft={{ symbol: 'NVDA', side: 'BUY', quantity: 100, account_hash: 'h-schwab' }}
            onClose={() => {}}
          />
        </PreferencesProvider>
      </QueryClientProvider>
    );

    await screen.findByText(/…1234/);
    const previewBtn = screen.getByRole('button', { name: /执行预检 Preview/ });
    fireEvent.click(previewBtn);

    expect(await screen.findByText('可用购买力不足')).toBeInTheDocument();
    const submitBtn = screen.getByRole('button', { name: /确认提交 买入/ });
    expect(submitBtn).toBeDisabled();

    unmount();
    vi.restoreAllMocks();
  });

  it('slices lots and cash per broker/account on PortfolioPage', async () => {
    window.localStorage.removeItem('folio.privacy');
    const mockState = {
      is_demo: true,
      portfolio: {
        count: 1,
        priced_count: 1,
        coverage_ratio: 1,
        market_value: 2000,
        cost_basis: 1500,
        priced_cost_basis: 1500,
        unrealized_pl: 500,
        unrealized_pct: 33.33,
        day_change: 40,
        day_change_pct: 2.04,
        cash: 3000,
        cash_detail: { total: 3000, by_account: { '…1111': 1000, 'U***8801': 2000 }, source: 'mock', as_of: '', stale: false },
        total_assets: 5000,
        annual_dividend: 20,
        portfolio_yield: 1,
        monthly_dividend: 1.67,
        top5_concentration: 100,
        accounts: ['…1111', 'U***8801'],
        account_details: [
          {
            account_id: 'schwab:1111',
            broker: 'schwab',
            broker_label: 'Schwab',
            account_label: '…1111',
            display_name: 'MARGIN',
            cash: 1000,
            buying_power: 2000,
            liquidation_value: 1500,
            capabilities: { fractional_shares: false, dollar_orders: false, extended_hours: true, transactions: true, margin_metrics: true, live_stream: true },
          },
          {
            account_id: 'ibkr:8801',
            broker: 'ibkr',
            broker_label: 'IBKR',
            account_label: 'U***8801',
            display_name: 'IBKR',
            cash: 2000,
            buying_power: 2000,
            liquidation_value: 3500,
            capabilities: { fractional_shares: true, dollar_orders: true, extended_hours: true, transactions: true, margin_metrics: true, live_stream: true },
          },
        ],
        positions: [
          {
            symbol: 'AAPL',
            asset_type: 'EQUITY',
            description: 'Apple Inc.',
            currency: 'USD',
            account: '…1111, U***8801',
            brokers: ['schwab', 'ibkr'],
            quantity: 10,
            quantity_text: '10',
            avg_cost: 150,
            cost_basis: 1500,
            last_price: 200,
            prev_close: 196,
            market_value: 2000,
            unrealized_pl: 500,
            unrealized_pct: 33.33,
            day_change: 40,
            day_change_pct: 2.04,
            weight: 100,
            annual_dividend: 20,
            dividend_yield: 1,
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [
              { account_id: 'schwab:1111', broker: 'schwab', account: '…1111', quantity: 2.5, quantity_text: '2.5', avg_cost: 150, cost_basis: 375, market_value: 500, share_pct: 25 },
              { account_id: 'ibkr:8801', broker: 'ibkr', account: 'U***8801', quantity: 7.5, quantity_text: '7.5', avg_cost: 150, cost_basis: 1125, market_value: 1500, share_pct: 75 },
            ],
            fund: {},
          },
        ],
      },
      status: {
        mode: 'mock',
        mock: true,
        health: 'healthy',
        health_reason: 'ok',
        market_session: 'regular',
        market_label: '盘中',
        display_tz: 'Asia/Shanghai',
        schwab: { enabled: false, mode: 'mock' },
        moomoo: { enabled: false, group: 'US', manage_mode: 'append', prune_scope: 'system', dry_run: true, present: 0 },
        quotes: { source: 'mock', priced: 1, total: 1 },
        insights: { provider: 'mock' },
        updated_at: '',
      },
      events: [],
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <MemoryRouter initialEntries={['/portfolio?acct=%E2%80%A61111']}>
              <PortfolioPage state={mockState} canTrade={true} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    // Sliced to Schwab account …1111 ONLY: 2.5 shares ($500 MV) + $1,000 cash (not full $2,000 / $3,000)
    expect(screen.getAllByText('$500.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$1,000.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('$3,000.00')).not.toBeInTheDocument();

    unmount();
  });
});

describe('SettingsPage Schwab OAuth re-authorization', () => {
  it('provides Schwab OAuth re-authorization flow in SettingsPage brokers tab when token expires', async () => {
    vi.spyOn(api, 'settings').mockResolvedValue({
      readonly: false,
      values: {
        group: 'Schwab',
        manage_mode: 'mirror',
        prune_scope: 'managed_only',
        quotes_provider: 'auto',
        display_timezone: 'Asia/Shanghai',
        cost_basis_method: 'hifo',
        poll_seconds_market: 30,
        poll_seconds_offhours: 300,
        orders_poll_seconds: 10,
        quote_seconds: 15,
        reconcile_seconds: 600,
        debounce_seconds: 5,
        sync_dry_run: false,
      },
      defaults: {} as never,
      overrides: {},
      limits: {} as never,
      options: {
        moomoo_groups: ['Schwab'],
        quotes_provider: ['auto'],
        display_timezone: ['Asia/Shanghai'],
        cost_basis_method: ['hifo'],
        manage_mode: ['mirror', 'additive'],
        prune_scope: ['managed_only', 'all'],
      },
    });
    const startSpy = vi.spyOn(api, 'schwabOAuthStart').mockResolvedValue({
      auth_url: 'https://api.schwabapi.com/v1/oauth/authorize?state=st-123',
      state: 'st-123',
      redirect_uri: 'https://127.0.0.1:8443/callback',
      is_loopback_callback: true,
    });
    const completeSpy = vi.spyOn(api, 'schwabOAuthComplete').mockResolvedValue({
      ok: true,
      token: { refresh_valid: true, access_valid: true, refresh_days_left: 7 },
      status: { enabled: true, mode: 'api' },
    });

    const expiredState = {
      is_demo: false,
      portfolio: { count: 0, positions: [], accounts: [] },
      status: {
        mode: 'api',
        mock: false,
        health: 'error',
        health_reason: 'Charles Schwab 同步失败: invalid_grant',
        market_session: 'closed',
        market_label: '已收盘',
        display_tz: 'Asia/Shanghai',
        schwab: {
          enabled: true,
          mode: 'api',
          token: {
            authorized: true,
            access_valid: false,
            refresh_valid: false,
            needs_reauth: true,
            expiring_soon: true,
            refresh_days_left: 0,
            access_seconds_left: 0,
          },
        },
        brokers: {},
        moomoo: { enabled: true, group: 'Schwab', manage_mode: 'mirror', prune_scope: 'managed_only', dry_run: false, present: 0 },
        quotes: { source: 'moomoo', priced: 0, total: 0 },
        insights: { provider: 'moomoo' },
        updated_at: '',
      },
      events: [],
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <MemoryRouter initialEntries={['/settings?tab=brokers']}>
              <SettingsPage
                isDemo={false}
                sseConnected={true}
                state={expiredState}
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

    const schwabCard = await screen.findByTestId('schwab-broker-card');
    expect(schwabCard).toHaveTextContent('需重新授权');

    // Click 重新授权 Schwab -> reveals 2-step loopback guide panel
    fireEvent.click(screen.getByRole('button', { name: /重新授权 Schwab/ }));
    expect(startSpy).toHaveBeenCalledTimes(1);
    const panel = await screen.findByTestId('schwab-oauth-panel');
    expect(panel).toHaveTextContent('打开嘉信登录页');

    // Paste callback URL and submit
    const input = screen.getByLabelText('嘉信回调链接或授权码');
    fireEvent.change(input, { target: { value: 'https://127.0.0.1:8443/callback?code=CODE999&state=st-123' } });
    fireEvent.click(screen.getByRole('button', { name: '提交完成授权' }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(completeSpy).toHaveBeenCalledWith('https://127.0.0.1:8443/callback?code=CODE999&state=st-123', 'st-123');

    // Scheduler cadence inputs allow clearing with Backspace and typing a new positive integer
    const quoteInput = screen.getByLabelText(/行情轮询间隔/) as HTMLInputElement;
    expect(quoteInput.value).toBe('15');
    fireEvent.change(quoteInput, { target: { value: '' } });
    expect(quoteInput.value).toBe('');
    fireEvent.change(quoteInput, { target: { value: '25' } });
    expect(quoteInput.value).toBe('25');

    unmount();
    vi.restoreAllMocks();
  });

  it('always uses the copy-link callback panel for Schwab OAuth even when is_loopback_callback is false', async () => {
    vi.spyOn(api, 'settings').mockResolvedValue({
      readonly: false,
      values: {
        group: 'Schwab',
        quotes_provider: 'auto',
        display_timezone: 'Asia/Shanghai',
        cost_basis_method: 'hifo',
        manage_mode: 'mirror',
        prune_scope: 'managed_only',
        poll_seconds_market: 30,
        poll_seconds_offhours: 300,
        orders_poll_seconds: 10,
        quote_seconds: 15,
        reconcile_seconds: 600,
        debounce_seconds: 5,
        sync_dry_run: false,
      },
      defaults: {} as never,
      overrides: {},
      limits: {} as never,
      options: {
        moomoo_groups: ['Schwab'],
        quotes_provider: ['auto'],
        display_timezone: ['Asia/Shanghai'],
        cost_basis_method: ['hifo'],
        manage_mode: ['mirror', 'additive'],
        prune_scope: ['managed_only', 'all'],
      },
    });
    const startSpy = vi.spyOn(api, 'schwabOAuthStart').mockResolvedValue({
      auth_url: 'https://api.schwabapi.com/v1/oauth/authorize?state=st-456',
      state: 'st-456',
      redirect_uri: 'https://stock.prodigan.me/api/v1/schwab/oauth/callback',
      is_loopback_callback: false,
    });

    const activeState = {
      is_demo: false,
      portfolio: { count: 0, positions: [], accounts: [] },
      status: {
        mode: 'api',
        mock: false,
        health: 'ok',
        health_reason: '',
        market_session: 'closed',
        market_label: '已收盘',
        display_tz: 'Asia/Shanghai',
        schwab: {
          enabled: true,
          mode: 'api',
          token: {
            authorized: true,
            access_valid: true,
            refresh_valid: true,
            needs_reauth: false,
            expiring_soon: true,
            refresh_days_left: 1,
            access_seconds_left: 1200,
          },
        },
        brokers: {},
        moomoo: { enabled: true, group: 'Schwab', manage_mode: 'mirror', prune_scope: 'managed_only', dry_run: false, present: 0 },
        quotes: { source: 'moomoo', priced: 0, total: 0 },
        insights: { provider: 'moomoo' },
        updated_at: '',
      },
      events: [],
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <MemoryRouter initialEntries={['/settings?tab=brokers']}>
              <SettingsPage
                isDemo={false}
                sseConnected={true}
                state={activeState}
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

    fireEvent.click(await screen.findByRole('button', { name: /更新授权 Schwab/ }));
    expect(startSpy).toHaveBeenCalledTimes(1);
    const panel = await screen.findByTestId('schwab-oauth-panel');
    expect(panel).toHaveTextContent('打开嘉信登录页');
    expect(panel).toHaveTextContent('复制链接');

    unmount();
    vi.restoreAllMocks();
  });
});
