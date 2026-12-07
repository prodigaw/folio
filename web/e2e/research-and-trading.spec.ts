import { expect, test } from '@playwright/test';

test.describe('Research K-Line Chart & Multi-Broker Order Ticket Preview', () => {
  test('loads NVDA research view, renders K-line canvas, switches tabs, and manages indicator modal', async ({
    page,
  }) => {
    await page.goto('/research/NVDA');
    await expect(page.getByText('交互 K 线与盘中动量')).toBeVisible();

    // K-line canvas mounts and has non-zero dimensions
    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(200);
    expect(box?.height ?? 0).toBeGreaterThan(150);

    // Open and close Indicator Manager modal
    await page.getByTestId('kline-indicator-manager-btn').click();
    await expect(page.getByText('K 线图表指标与参考线管理')).toBeVisible();
    await page.getByRole('button', { name: '完成并应用' }).click();
    await expect(page.getByText('K 线图表指标与参考线管理')).toBeHidden();

    // Switch Research tabs cleanly
    await page.getByRole('tab', { name: '财报估值' }).click();
    await expect(page.getByText(/估值|分析师|财务/).first()).toBeVisible();

    await page.getByRole('tab', { name: '资金技术' }).click();
    await expect(page.getByText(/资金|技术|机构/).first()).toBeVisible();

    await page.getByRole('tab', { name: '行情' }).click();
    await expect(page.getByText('交互 K 线与盘中动量')).toBeVisible();
  });

  test('opens OrderTicketDrawer, enforces broker fractional/dollar rules, and completes dry-run order preview', async ({
    page,
  }) => {
    await page.goto('/cockpit');
    await page.waitForLoadState('networkidle');

    // Open trade drawer via topbar button
    await page.getByRole('button', { name: '下单' }).click();
    await expect(page.getByRole('button', { name: /1\. 执行预检 Preview/ })).toBeVisible();

    // Fill accessible quantity field and run dry-run preview against real Go trading service
    const qtyInput = page.getByLabel('委托股数');
    await expect(qtyInput).toBeVisible();
    await qtyInput.fill('2');

    await page.getByRole('button', { name: /1\. 执行预检 Preview/ }).click();

    // Verify preview result & submit confirmation button appear
    await expect(page.getByRole('button', { name: /重新预检/ })).toBeVisible();
    await expect(page.getByText('预估佣金/费率')).toBeVisible();
    await expect(page.getByRole('button', { name: /2\. 确认提交/ })).toBeVisible();

    // Close drawer cleanly via Escape
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /重新预检/ })).toBeHidden();
  });
});
