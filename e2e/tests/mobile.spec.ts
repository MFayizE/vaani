import { expect, test } from '@playwright/test';
import { uploadEntry } from './helpers.js';

test.describe('phone layout', () => {
  test('navigates with the bottom tab bar and never scrolls sideways', async ({ page, request }) => {
    const { id } = await uploadEntry(request);
    const tabbar = page.getByRole('navigation', { name: 'Main' }).last();

    await page.goto('/#/');
    await expect(tabbar).toBeVisible();
    for (const [label, heading] of [
      ['Upload', 'Upload'],
      ['History', 'History'],
      ['Record', 'Record'],
    ] as const) {
      await tabbar.getByRole('link', { name: label }).click();
      await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }

    await page.goto(`/#/t/${id}`);
    await expect(page.locator('.segment').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('keeps touch targets at least 44 px tall', async ({ page }) => {
    await page.goto('/#/history');
    const heights = await page.locator('.icon-btn, .btn, .tabbar .nav-item').evaluateAll((els) =>
      els.filter((e) => (e as HTMLElement).offsetParent).map((e) => Math.round(e.getBoundingClientRect().height)),
    );
    expect(heights.length).toBeGreaterThan(0);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  });
});
