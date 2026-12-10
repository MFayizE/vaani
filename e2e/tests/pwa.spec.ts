import { expect, test } from '@playwright/test';

test('is installable: manifest, icons and API description are served', async ({ page, request }) => {
  await page.goto('/#/');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const manifest = await (await request.get(href!)).json();
  expect(manifest).toMatchObject({ short_name: 'Vaani', display: 'standalone', start_url: '/#/' });
  for (const icon of manifest.icons as { src: string }[]) {
    const res = await request.get(icon.src);
    expect(res.status(), icon.src).toBe(200);
  }
  expect((await request.get('/api/openapi.json')).ok()).toBe(true);
});

test('skip link moves focus to the main content', async ({ page }) => {
  await page.goto('/#/history');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();
});
