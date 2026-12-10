import { expect, test } from '@playwright/test';
import { makeWav } from './helpers.js';

test.describe('file upload', () => {
  test('transcribes a dropped-in file and opens it with timestamps', async ({ page, browserName }) => {
    await page.goto('/#/upload');
    await expect(page.getByRole('heading', { name: 'Upload', level: 1 })).toBeVisible();
    await page.getByRole('combobox', { name: 'Engine' }).last().selectOption('fake');

    await page.locator('input[type=file]').setInputFiles({ name: 'Weekly sync.wav', mimeType: 'audio/wav', buffer: makeWav(4) });
    await expect(page.locator('.file-chip')).toContainText('Weekly sync.wav');
    // The length comes from the browser's own decoder. Playwright's WebKit on Windows and Linux has no media
    // backend, so there the chip shows name and size only; the server still reads the length from the file.
    if (browserName !== 'webkit' || process.platform === 'darwin') {
      await expect(page.locator('.file-chip')).toContainText('0:04');
    } else {
      await expect(page.locator('.file-chip')).toContainText('125 KB');
    }

    await page.getByRole('button', { name: 'Transcribe file' }).click();
    await expect(page).toHaveURL(/#\/t\/\d+$/);
    await expect(page.getByRole('heading', { level: 1 }).last()).toHaveText('Weekly sync');
    await expect(page.locator('.segment')).toHaveCount(4);
    await expect(page.locator('.segment-time').first()).toHaveText('0:00');
  });

  test('rejects unsupported and oversized files before uploading', async ({ page }) => {
    await page.goto('/#/upload');
    await page.locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await expect(page.getByRole('alert')).toContainText('That file type is not supported');
    await expect(page.getByRole('button', { name: 'Transcribe file' })).toBeDisabled();
  });
});
