import { expect, test } from '@playwright/test';

test.describe('Meridian Themes & Semantic Color Decoupling', () => {
  test('switches all 4 surface skins, persists across reload, and keeps --status-* strictly decoupled from US/CN updown mode', async ({
    page,
  }) => {
    await page.goto('/settings');
    await expect(page.getByText('外观与市场配色')).toBeVisible();

    const skinPicker = page.getByTestId('surface-skin-picker');
    await expect(skinPicker).toBeVisible();

    // 1. Cycle through all 4 Meridian skins and confirm DOM data attributes update cleanly
    const expectedSkins: Array<{ id: string; theme: 'light' | 'dark' }> = [
      { id: 'porcelain', theme: 'light' },
      { id: 'graphite', theme: 'dark' },
      { id: 'midnight', theme: 'dark' },
      { id: 'paper', theme: 'light' },
    ];

    for (const skin of expectedSkins) {
      await skinPicker.locator(`[data-skin-option="${skin.id}"]`).click();
      await expect
        .poll(() =>
          page.evaluate(() => ({
            skin: document.documentElement.getAttribute('data-skin'),
            theme: document.documentElement.getAttribute('data-theme'),
          }))
        )
        .toEqual({ skin: skin.id, theme: skin.theme });
    }

    // 2. Verify persistence across full browser reload
    await skinPicker.locator('[data-skin-option="midnight"]').click();
    await page.reload();
    await expect(page.getByText('外观与市场配色')).toBeVisible();
    const persisted = await page.evaluate(() => ({
      skin: document.documentElement.getAttribute('data-skin'),
      theme: document.documentElement.getAttribute('data-theme'),
    }));
    expect(persisted).toEqual({ skin: 'midnight', theme: 'dark' });

    // 3. Core architectural invariant: switching US (green up) <-> CN (red up)
    //    MUST swap --market-up / --market-down while keeping --status-success / --status-danger 100% unchanged!
    const readSemanticTokens = () =>
      page.evaluate(() => {
        const cs = getComputedStyle(document.documentElement);
        return {
          updown: document.documentElement.getAttribute('data-updown'),
          marketUp: cs.getPropertyValue('--market-up').trim(),
          marketDown: cs.getPropertyValue('--market-down').trim(),
          statusSuccess: cs.getPropertyValue('--status-success').trim(),
          statusDanger: cs.getPropertyValue('--status-danger').trim(),
          statusWarning: cs.getPropertyValue('--status-warning').trim(),
        };
      });

    await page.getByRole('radio', { name: '美股 (绿涨红跌)' }).click();
    const usTokens = await readSemanticTokens();
    expect(usTokens.updown).toBe('us');
    expect(usTokens.marketUp).not.toBe(usTokens.marketDown);

    await page.getByRole('radio', { name: 'A 股 (红涨绿跌)' }).click();
    const cnTokens = await readSemanticTokens();
    expect(cnTokens.updown).toBe('cn');

    // Market colors swapped
    expect(cnTokens.marketUp).toBe(usTokens.marketDown);
    expect(cnTokens.marketDown).toBe(usTokens.marketUp);

    // System status colors strictly unchanged
    expect(cnTokens.statusSuccess).toBe(usTokens.statusSuccess);
    expect(cnTokens.statusDanger).toBe(usTokens.statusDanger);
    expect(cnTokens.statusWarning).toBe(usTokens.statusWarning);
  });
});
