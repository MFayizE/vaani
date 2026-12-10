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

test('skip link moves focus to the main content', async ({ page, browserName }) => {
  await page.goto('/#/history');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  // Safari leaves links out of the Tab order unless "Press Tab to highlight each item" is on, so WebKit
  // focuses the link directly; the other browsers reach it as the first Tab stop.
  if (browserName === 'webkit') await skip.focus();
  else await page.keyboard.press('Tab');
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();
});
