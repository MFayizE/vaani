import { expect, test } from '@playwright/test';
import { uploadEntry } from './helpers.js';

/**
 * The server sends a strict Content-Security-Policy. This walks every page and records any violation the
 * browser reports, so a policy that is too tight (or a change that adds inline script) fails here.
 */
test('the app runs under its Content-Security-Policy with no violations', async ({ page, request }) => {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} blocked ${e.blockedURI}`);
    });
  });
  const violations: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy|Content-Security-Policy/i.test(m.text())) violations.push(m.text());
  });

  const { id } = await uploadEntry(request, 'CSP check.wav');
  const response = await page.goto('/#/');
  const csp = response?.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");

  for (const hash of ['#/', '#/upload', '#/history', `#/t/${id}`]) {
    await page.goto(`/${hash}`);
    await expect(page.getByRole('heading', { level: 1 }).last()).toBeVisible();
    await page.waitForLoadState('networkidle');
    violations.push(...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)));
  }
  expect(violations).toEqual([]);
});

test('the app cannot be framed by another site', async ({ page, request, baseURL }) => {
  const res = await request.get('/');
  expect(res.headers()['x-frame-options']).toBe('DENY');
  expect(res.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  // A page from another origin (about:blank here) tries to frame Vaani; the browser refuses to render it.
  // A blocked frame may never fire "load", so only wait for the outer document.
  await page.setContent(`<iframe id="f" src="${baseURL}/#/history" style="width:800px;height:600px"></iframe>`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForTimeout(2000);
  const frame = page.frames().find((f) => f !== page.mainFrame());
  // A rendered app answers at once; a blocked frame (Firefox) never gets a script context, so cap the wait.
  const count = frame ? frame.locator('h1').count().catch(() => 0) : Promise.resolve(0);
  const rendered = await Promise.race([count, new Promise<number>((r) => setTimeout(() => r(0), 3000))]);
  expect(rendered).toBe(0);
});
