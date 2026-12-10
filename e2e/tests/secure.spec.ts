import { expect, test } from '@playwright/test';
import { SECURE_USER } from '../playwright.config.js';
import { makeWav } from './helpers.js';

/** Runs against the second server: BASIC_AUTH set, 2 uploads per minute, 1 live recording per IP. */
test.describe('sign-in and limits', () => {
  test('asks for credentials, and refuses wrong ones', async ({ browser, baseURL }) => {
    const anonymous = await browser.newContext();
    const res = await anonymous.request.get(`${baseURL}/api/transcriptions`);
    expect(res.status()).toBe(401);
    expect(res.headers()['www-authenticate']).toContain('Basic');
    const wrong = await browser.newContext({ httpCredentials: { username: SECURE_USER.username, password: 'nope' } });
    expect((await wrong.request.get(`${baseURL}/api/transcriptions`)).status()).toBe(401);
    expect((await anonymous.request.get(`${baseURL}/api/health`)).status()).toBe(200);
    await anonymous.close();
    await wrong.close();
  });

  test('with credentials the whole app works, including the live WebSocket', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      httpCredentials: SECURE_USER,
      permissions: ['microphone'],
    });
    const page = await context.newPage();
    await page.goto(`${baseURL}/#/`);
    await page.getByRole('combobox', { name: 'Engine' }).selectOption('fake');
    await page.getByRole('button', { name: 'Start recording' }).click();
    await expect(page.locator('.seg')).toContainText('Good morning team.', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Stop and save' }).click();
    await expect(page.getByText(/Saved to history as #\d+/)).toBeVisible();
    await context.close();
  });

  test('shows the rate limit in plain words', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ httpCredentials: SECURE_USER });
    const page = await context.newPage();
    await page.goto(`${baseURL}/#/upload`);
    await page.getByRole('combobox', { name: 'Engine' }).last().selectOption('fake');
    for (let i = 0; i < 3; i++) {
      await page.goto(`${baseURL}/#/upload`);
      await page.locator('input[type=file]').setInputFiles({ name: `clip ${i}.wav`, mimeType: 'audio/wav', buffer: makeWav(2) });
      await page.getByRole('button', { name: 'Transcribe file' }).click();
      if (i < 2) await expect(page).toHaveURL(/#\/t\/\d+$/);
    }
    await expect(page.getByRole('alert')).toContainText(/Too many uploads. Try again in \d+ s/);
    await context.close();
  });

  test('a second live recording from the same IP is refused with a reason', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ httpCredentials: SECURE_USER, permissions: ['microphone'] });
    const first = await context.newPage();
    await first.goto(`${baseURL}/#/`);
    await first.getByRole('combobox', { name: 'Engine' }).selectOption('fake');
    await first.getByRole('button', { name: 'Start recording' }).click();
    await expect(first.locator('.state')).toHaveText('Listening');

    const second = await context.newPage();
    await second.goto(`${baseURL}/#/`);
    await second.getByRole('combobox', { name: 'Engine' }).selectOption('fake');
    await second.getByRole('button', { name: 'Start recording' }).click();
    await expect(second.getByRole('alert')).toContainText('Too many recordings open at once');

    await first.getByRole('button', { name: 'Stop and save' }).click();
    await expect(first.getByText(/Saved to history/)).toBeVisible();
    await context.close();
  });
});
