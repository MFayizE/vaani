import { expect, test } from '@playwright/test';
import { createEntry } from './helpers.js';

const noSideScroll = () => document.documentElement.scrollWidth <= document.documentElement.clientWidth;

test.describe('edge cases', () => {
  test('starting while offline explains the problem and recovers', async ({ page, context }) => {
    await page.goto('/#/');
    await page.getByRole('combobox', { name: 'Engine' }).selectOption('fake');
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Start recording' }).click();
    await expect(page.getByRole('alert')).toContainText(/Cannot reach the server|connection/i);
    await expect(page.getByRole('button', { name: 'Start recording' })).toBeEnabled();
    await context.setOffline(false);
    await page.getByRole('button', { name: 'Start recording' }).click();
    // Wait for the demo engine's first line, so there is something to save.
    await expect(page.locator('.seg').first()).toContainText(/\w/, { timeout: 10_000 });
    await page.getByRole('button', { name: 'Stop and save' }).click();
    await expect(page.getByText(/Saved to history as #\d+/)).toBeVisible();
  });

  test('a browser that cannot start audio gets a clear message instead of hanging', async ({ page }) => {
    // Simulates Firefox with no sound device: the audio context stays suspended and resume() never settles.
    await page.addInitScript(() => {
      Object.defineProperty(AudioContext.prototype, 'state', { get: () => 'suspended' });
      AudioContext.prototype.resume = () => new Promise<void>(() => {});
    });
    await page.goto('/#/');
    await page.getByRole('combobox', { name: 'Engine' }).selectOption('fake');
    await page.getByRole('button', { name: 'Start recording' }).click();
    await expect(page.getByRole('alert')).toContainText('could not start audio', { timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Start recording' })).toBeEnabled();
  });

  test('very long text and unbroken words never overflow the layout', async ({ page, request }) => {
    const word = 'x'.repeat(400);
    const long = `${'Lorem ipsum dolor sit amet. '.repeat(1700)}${word}`.slice(0, 49_000);
    // Titles are capped at 200 characters; one unbroken 190-character word still has to wrap.
    const { id } = await createEntry(request, long, 'y'.repeat(190));
    await page.goto(`/#/t/${id}`);
    await expect(page.locator('.detail-text')).toBeVisible();
    expect(await page.evaluate(noSideScroll)).toBe(true);
    await page.goto('/#/history');
    await expect(page.locator('.row').first()).toBeVisible();
    expect(await page.evaluate(noSideScroll)).toBe(true);
  });

  test('right-to-left text is laid out right to left', async ({ page, request }) => {
    const { id } = await createEntry(request, 'یہ اردو کا ایک جملہ ہے۔', 'اردو نوٹ');
    await page.goto(`/#/t/${id}`);
    const direction = await page.locator('.detail-text').evaluate((el) => getComputedStyle(el).direction);
    expect(direction).toBe('rtl');
  });

  test('works with the keyboard alone', async ({ page }) => {
    await page.goto('/#/history');
    await page.getByRole('button', { name: 'New entry' }).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.type('Typed with the keyboard only.');
    // Tab to the save button and press it.
    for (let i = 0; i < 6 && !(await page.getByRole('button', { name: 'Save entry' }).evaluate((b) => b === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await page.keyboard.press('Enter');
    await expect(page.locator('.row-title').first()).toContainText('Typed with the keyboard only.');
    // Every focusable control shows a visible focus ring.
    await page.keyboard.press('Tab');
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle);
    expect(outline).not.toBe('none');
  });

  test('unknown transcript ids and routes are handled', async ({ page }) => {
    await page.goto('/#/t/999999');
    await expect(page.getByRole('alert')).toContainText('does not exist');
    await page.goto('/#/no-such-page');
    await expect(page.getByRole('heading', { name: 'Record', level: 1 })).toBeVisible();
  });
});
