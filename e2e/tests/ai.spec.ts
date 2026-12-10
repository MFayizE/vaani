import { expect, test } from '@playwright/test';
import { uploadEntry } from './helpers.js';

test.describe('AI summary and translation', () => {
  test('summarizes, retitles, translates with timings and exports the translation', async ({ page, request }) => {
    const { id } = await uploadEntry(request, 'recording 7.wav'); // generic file name, so the title is automatic
    await page.goto(`/#/t/${id}`);

    await page.getByRole('button', { name: 'Summarize' }).click();
    await expect(page.locator('.summary')).toContainText('review of the Q3 vendor contracts');
    await expect(page.locator('.action-items li')).toHaveText(['Review the Q3 vendor contracts', 'Send slides by tomorrow']);
    await expect(page.getByRole('heading', { level: 1 }).last()).toHaveText('Team agenda');

    await page.getByRole('combobox', { name: 'Translate to' }).selectOption('ta-IN');
    await page.getByRole('button', { name: 'Translate' }).click();
    await expect(page.getByRole('tab', { name: 'Tamil' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.segment p').first()).toHaveText('[Tamil] Good morning team.');
    // Same timestamps as the original.
    await expect(page.locator('.segment-time').first()).toHaveText('0:00');

    await page.getByRole('button', { name: 'Export' }).click();
    await expect(page.getByRole('link', { name: /Subtitles \(SRT\)/ })).toHaveAttribute('href', /lang=ta-IN/);
    await page.keyboard.press('Escape');

    await page.getByRole('tab', { name: 'Original' }).click();
    await expect(page.locator('.segment p').first()).toHaveText('Good morning team.');
    await page.getByRole('button', { name: 'Remove Tamil translation' }).click();
    await expect(page.getByRole('tab', { name: 'Tamil' })).toHaveCount(0);
  });
});
