import { expect, test } from '@playwright/test';

test.describe('live recording', () => {
  test('records with the microphone, shows live text, saves and exports subtitles', async ({ page }) => {
    await page.goto('/#/');
    await expect(page.getByRole('heading', { name: 'Record', level: 1 })).toBeVisible();
    await page.getByRole('combobox', { name: 'Engine' }).selectOption('fake');

    await page.getByRole('button', { name: 'Start recording' }).click();
    await expect(page.locator('.state')).toHaveText('Listening');
    // Interim text, then a finalized sentence, while still recording.
    await expect(page.locator('.seg')).toContainText('Good morning team.', { timeout: 10_000 });
    await expect(page.locator('.timecode')).not.toHaveText('0:00');

    await page.getByRole('button', { name: 'Stop and save' }).click();
    await expect(page.getByText(/Saved to history as #\d+/)).toBeVisible();

    await page.getByRole('link', { name: 'Open', exact: true }).click();
    await expect(page.locator('.segment').first()).toContainText('Good morning team.');

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export' }).click();
    await page.getByRole('link', { name: /Subtitles \(SRT\)/ }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.srt$/);
    const srt = await (await file.createReadStream()).toArray();
    expect(Buffer.concat(srt).toString('utf8')).toMatch(/^1\n00:00:00,000 --> /);
  });

  test('starts and stops with the Space key', async ({ page }) => {
    await page.goto('/#/');
    await page.getByRole('combobox', { name: 'Engine' }).selectOption('fake');
    await page.locator('body').press('Space');
    await expect(page.locator('.state')).toHaveText('Listening');
    await expect(page.locator('.seg')).toContainText('Good morning team.', { timeout: 10_000 });
    await page.locator('body').press('Space');
    await expect(page.getByText(/Saved to history as #\d+/)).toBeVisible();
  });

  test('explains a blocked microphone', async ({ browser }) => {
    const context = await browser.newContext({ permissions: [] });
    const page = await context.newPage();
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('denied', 'NotAllowedError');
      };
    });
    await page.goto('/#/');
    await page.getByRole('button', { name: 'Start recording' }).click();
    await expect(page.getByRole('alert')).toContainText('Microphone access is blocked');
    await expect(page.getByRole('button', { name: 'Start recording' })).toBeEnabled();
    await context.close();
  });
});
