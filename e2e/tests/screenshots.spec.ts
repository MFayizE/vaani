import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEntry, uploadEntry } from './helpers.js';

/**
 * Regenerates the README screenshots (docs/screenshots) from real app states, using the fake engine.
 *   npm run screenshots   (not part of the normal test run)
 */
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/screenshots');
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(out, `${name}.png`), animations: 'disabled', caret: 'hide' });

test.describe.configure({ mode: 'serial' });

test('record, light', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/#/');
  await page.getByRole('combobox', { name: 'Engine' }).selectOption('fake');
  await page.getByRole('button', { name: 'Start recording' }).click();
  await expect(page.locator('.seg').nth(1)).toBeVisible({ timeout: 10_000 });
  await shot(page, 'record');
  await page.getByRole('button', { name: 'Stop and save' }).click();
  await expect(page.getByText(/Saved to history/)).toBeVisible();
});

test('transcript with summary and translation, light', async ({ page, request }) => {
  const { id } = await uploadEntry(request, 'Weekly sync.wav');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(`/#/t/${id}`);
  await page.getByRole('button', { name: 'Summarize' }).click();
  await expect(page.locator('.summary')).toBeVisible();
  await page.getByRole('combobox', { name: 'Translate to' }).selectOption('hi-IN');
  await page.getByRole('button', { name: 'Translate' }).click();
  await expect(page.getByRole('tab', { name: 'Hindi' })).toBeVisible();
  await page.getByRole('tab', { name: 'Original' }).click();
  await shot(page, 'transcript');
});

test('history and upload, dark', async ({ page, request }) => {
  await createEntry(request, 'मुझे kal tak report chahiye, please share by EOD.', 'Report request');
  await createEntry(request, 'வணக்கம், நாளை காலை 10 மணிக்கு கூட்டம் இருக்கிறது.', 'Tamil meeting reminder');
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/#/history');
  await expect(page.locator('.row').first()).toBeVisible();
  await shot(page, 'history-dark');
  await page.goto('/#/upload');
  await expect(page.getByRole('heading', { name: 'Upload', level: 1 })).toBeVisible();
  await shot(page, 'upload-dark');
});

test('phone, dark', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: 'dark',
    permissions: ['microphone'],
  });
  const page = await context.newPage();
  await page.goto('/#/');
  await page.getByRole('combobox', { name: 'Engine' }).selectOption('fake');
  await page.getByRole('button', { name: 'Start recording' }).click();
  await expect(page.locator('.seg').first()).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: path.join(out, 'phone-dark.png'), animations: 'disabled', caret: 'hide' });
  await context.close();
});
