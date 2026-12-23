import { expect, test, type Page } from '@playwright/test';

function attachRuntimeMonitors(page: Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const serverErrors: string[] = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      // Ignore benign SSE reconnect aborts during page navigation
      if (!text.includes('net::ERR_ABORTED')) {
        consoleErrors.push(text);
      }
    }
  });
  page.on('response', (res) => {
    if (res.status() >= 500) {
      serverErrors.push(`${res.status()} ${res.url()}`);
    }
  });

  return {
    assertClean: () => {
      expect(pageErrors, 'unexpected uncaught page errors').toEqual([]);
      expect(consoleErrors, 'unexpected console.error messages').toEqual([]);
      expect(serverErrors, 'unexpected HTTP 5xx responses').toEqual([]);
    },
  };
}

test.describe('Folio Workstation v4 · Cockpit, API Invariants & Full Navigation', () => {
  test('verifies backend health, removed /api/v1/unusual 404 invariant, and loads Cockpit with zero errors', async ({
    page,
    request,
  }) => {
    // 1. Backend API contracts & architectural invariants
    const healthResp = await request.get('/api/v1/health');
    expect(healthResp.status()).toBe(200);
    const healthJson = await healthResp.json();
    expect(healthJson.ok).toBe(true);

    const unusualResp = await request.get('/api/v1/unusual');
    expect(unusualResp.status()).toBe(404);

    // /llms.txt must serve plain text directly (never redirected to SPA cockpit)
    const llmsResp = await request.get('/llms.txt');
    expect(llmsResp.status()).toBe(200);
    expect(llmsResp.headers()['content-type']).toContain('text/plain');

    // 2. Load Cockpit SPA served by the real Go binary in --mock mode
    const monitor = attachRuntimeMonitors(page);
    await page.goto('/cockpit');
    await page.waitForLoadState('networkidle');

    // Verify top navigation shell & mock portfolio metrics render
    await expect(page.getByRole('navigation').first()).toBeVisible();
    await expect(page.locator('text=含现金总资产 >> visible=true').first()).toBeVisible();
    await expect(page.getByRole('button', { name: '下单' })).toBeVisible();

    // 3. Navigate across all primary workstation routes
    const routes: Array<{ path: string; heading: RegExp }> = [
      { path: '/portfolio', heading: /多券商聚合持仓矩阵|持仓与账户透视/ },
      { path: '/research/NVDA', heading: /NVDA/ },
      { path: '/lab', heading: /策略、风控与诊断实验室/ },
      { path: '/ledger', heading: /账本|税批|分红/ },
      { path: '/radar', heading: /雷达|市场异动|财经日历/ },
      { path: '/settings', heading: /系统与工作台设置/ },
      { path: '/ai', heading: /AI|MCP/ },
    ];

    for (const r of routes) {
      await page.goto(r.path);
      await expect(page.getByText(r.heading).locator('visible=true').first()).toBeVisible();
    }

    monitor.assertClean();
  });

  test('renders mobile viewport cockpit stream cleanly without horizontal page overflow', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
    });
    const page = await context.newPage();
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/cockpit');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('body')).toBeVisible();
    await expect(page.getByText(/当前没有已启用的组件/)).toHaveCount(0);

    const overflowPx = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflowPx).toBeLessThanOrEqual(2);

    monitor.assertClean();
    await context.close();
  });
});
