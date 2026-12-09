import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesProvider } from '../context/PreferencesContext';
import { AiConnectPage } from '../pages/AiConnectPage';
import { api } from '../api/client';
import type { AIOverviewResponse } from '../types/api';

function makeOverview(isDemo = false): AIOverviewResponse {
  return {
    is_demo: isDemo,
    enabled: !isDemo,
    static_token_configured: false,
    active_token_count: isDemo ? 0 : 1,
    base_url: 'https://folio.example.com',
    mcp_url: 'https://folio.example.com/mcp',
    llms_txt_url: 'https://folio.example.com/llms.txt',
    openapi_url: 'https://folio.example.com/api/ai/v1/openapi.json',
    catalog_url: 'https://folio.example.com/api/ai/v1/catalog',
    tokens: isDemo
      ? []
      : [
          {
            id: 'ait_existing1',
            name: 'Cursor 本地',
            token_prefix: 'flk_ro_abcd1234...',
            scopes: 'readonly',
            created_at: '2026-12-01T10:00:00Z',
            last_used_at: '2026-12-02T01:00:00Z',
            expires_at: '',
            expired: false,
            active: true,
          },
        ],
    endpoints: [
      {
        id: 'snapshot',
        tool_name: 'get_full_portfolio_snapshot',
        category: '核心持仓',
        title: '全量持仓与资产完整快照',
        summary: '单次调用获取全部未截断持仓、现金、健康体检与 X-Ray。',
        method: 'GET',
        path: '/api/ai/v1/snapshot',
        example_path: '/api/ai/v1/snapshot?include_tax_lots=1',
        supports_markdown: true,
        recommended: true,
        use_cases: ['帮我全面体检一下当前美股持仓风险'],
        params: [
          { name: 'include_tax_lots', in: 'query', type: 'boolean', required: false, default: 'false', description: '附带 HIFO 批次' },
        ],
      },
      {
        id: 'holdings',
        tool_name: 'get_holdings',
        category: '核心持仓',
        title: '持仓明细查询',
        summary: '按券商、标的过滤与排序返回持仓列表。',
        method: 'GET',
        path: '/api/ai/v1/holdings',
        example_path: '/api/ai/v1/holdings',
        supports_markdown: false,
        use_cases: ['查看全部持仓'],
        params: [
          { name: 'symbol', in: 'query', type: 'string', required: false, description: '可选股票代码' },
        ],
      },
      {
        id: 'research',
        tool_name: 'get_symbol_research',
        category: '投研分析',
        title: '个股 / ETF 深度投研与 SEC 公告',
        summary: '查询任意美股或 ETF 的实时报价、估值健康度与 SEC 公告。',
        method: 'GET',
        path: '/api/ai/v1/research/{symbol}',
        example_path: '/api/ai/v1/research/NVDA',
        supports_markdown: false,
        use_cases: ['查一下 NVDA 最新估值'],
        params: [
          { name: 'symbol', in: 'path', type: 'string', required: true, description: '股票代码' },
        ],
      },
    ],
    mcp_tools: [
      {
        name: 'get_full_portfolio_snapshot',
        description: 'Get complete portfolio snapshot in one call.',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
  };
}

function renderAiPage(isDemo = false, initialEntry = '/ai') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PreferencesProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route path="/ai" element={<AiConnectPage isDemo={isDemo} />} />
            <Route path="/login" element={<div>Login Page</div>} />
          </Routes>
        </MemoryRouter>
      </PreferencesProvider>
    </QueryClientProvider>
  );
}

describe('AiConnectPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  it('renders quick guide, copies markdown portfolio snapshot, and creates a read-only token', async () => {
    vi.spyOn(api, 'aiOverview').mockResolvedValue(makeOverview(false));
    const mdSpy = vi.spyOn(api, 'aiMarkdownSnapshot').mockResolvedValue({
      is_demo: false,
      as_of: '2026-12-02T10:00:00+08:00',
      markdown: '# 美股投资组合实时持仓快照\n| NVDA | 180 |',
    });
    const createSpy = vi.spyOn(api, 'aiCreateToken').mockResolvedValue({
      plaintext_token: 'flk_ro_99887766554433221100aabbccddeeff0011223344556677',
      token: {
        id: 'ait_new1',
        name: '我的 Claude',
        token_prefix: 'flk_ro_99887766...',
        scopes: 'readonly',
        created_at: '2026-12-02T02:00:00Z',
        expired: false,
        active: true,
      },
    });

    renderAiPage(false, '/ai');

    await waitFor(() => {
      expect(screen.getByText('https://folio.example.com/llms.txt')).toBeTruthy();
      expect(screen.getByText('https://folio.example.com/mcp')).toBeTruthy();
    });

    // One-click copy markdown portfolio
    fireEvent.click(screen.getByTestId('copy-portfolio-md-btn'));
    await waitFor(() => {
      expect(mdSpy).toHaveBeenCalledTimes(1);
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('美股投资组合实时持仓快照'));
    });

    // Switch to tokens tab and create token
    fireEvent.click(screen.getByRole('tab', { name: /访问密钥/ }));
    await waitFor(() => {
      expect(screen.getByTestId('ai-token-name-input')).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId('ai-token-name-input'), { target: { value: '我的 Claude' } });
    fireEvent.click(screen.getByTestId('ai-token-create-btn'));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith('我的 Claude', 90);
      expect(screen.getByTestId('fresh-ai-token-banner')).toBeTruthy();
      expect(screen.getByText('flk_ro_99887766554433221100aabbccddeeff0011223344556677')).toBeTruthy();
    });
  });

  it('supports docs browsing and interactive playground in demo mode while locking token creation', async () => {
    vi.spyOn(api, 'aiOverview').mockResolvedValue(makeOverview(true));
    const pgSpy = vi.spyOn(api, 'aiPlayground').mockResolvedValue({
      tool: 'get_full_portfolio_snapshot',
      is_demo: true,
      duration_ms: 12,
      result: { holdings_count: 9, summary: { total_assets: 173620.5 } },
      markdown: '# 美股投资组合演示快照\n- **总资产**: $173620.50',
    });

    renderAiPage(true, '/ai?tab=tokens');

    await waitFor(() => {
      expect(screen.getByText('访客演示模式不可管理密钥')).toBeTruthy();
    });

    // Switch to Playground tab and execute
    fireEvent.click(screen.getByRole('tab', { name: /在线试调/ }));
    await waitFor(() => {
      expect(screen.getByTestId('ai-playground-run-btn')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('ai-playground-run-btn'));

    await waitFor(() => {
      expect(pgSpy).toHaveBeenCalledWith('get_full_portfolio_snapshot', { include_tax_lots: false });
      expect(screen.getByTestId('ai-playground-output')).toBeTruthy();
      expect(screen.getByText(/总资产/)).toBeTruthy();
    });
  });

  it('defaults playground symbol to empty for optional-symbol tools and NVDA only for get_symbol_research', async () => {
    vi.spyOn(api, 'aiOverview').mockResolvedValue(makeOverview(true));
    const pgSpy = vi.spyOn(api, 'aiPlayground').mockResolvedValue({
      tool: 'get_holdings',
      is_demo: true,
      duration_ms: 8,
      result: { holdings: [] },
    });

    renderAiPage(true, '/ai?tab=playground');

    const toolSelect = await screen.findByTestId('ai-playground-tool-select');
    // Switch to optional-symbol tool get_holdings -> symbol input stays empty
    fireEvent.click(toolSelect);
    fireEvent.click(screen.getByRole('option', { name: /持仓明细查询/ }));
    const symInput = screen.getByPlaceholderText('NVDA') as HTMLInputElement;
    expect(symInput.value).toBe('');

    fireEvent.click(screen.getByTestId('ai-playground-run-btn'));
    await waitFor(() => {
      expect(pgSpy).toHaveBeenCalledWith('get_holdings', { sort_by: 'weight', include_tax_lots: false });
    });

    // Switch to required-symbol tool get_symbol_research -> defaults to NVDA
    fireEvent.click(toolSelect);
    fireEvent.click(screen.getByRole('option', { name: /个股 \/ ETF 深度投研/ }));
    expect((screen.getByPlaceholderText('NVDA') as HTMLInputElement).value).toBe('NVDA');

    // Switching back to optional-symbol tool clears the auto-seeded NVDA default
    fireEvent.click(toolSelect);
    fireEvent.click(screen.getByRole('option', { name: /持仓明细查询/ }));
    expect((screen.getByPlaceholderText('NVDA') as HTMLInputElement).value).toBe('');
  });
});
