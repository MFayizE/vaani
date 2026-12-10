import { expect, test } from '@playwright/test';
import { createEntry } from './helpers.js';

test.describe('history', () => {
  test('creates, searches, edits and deletes entries', async ({ page, request }) => {
    const marker = `vendor-${Date.now()}`;
    await createEntry(request, `Plain note about ${marker} pricing.`);

    await page.goto('/#/history');
    await page.getByRole('button', { name: 'New entry' }).click();
    await page.getByRole('textbox', { name: 'Text', exact: true }).fill(`मुझे ${marker} report kal tak chahiye.`);
    await page.getByRole('button', { name: 'Save entry' }).click();

    await page.getByRole('searchbox', { name: 'Search titles and text' }).fill(marker);
    await expect(page.locator('.row')).toHaveCount(2);
    await expect(page.locator('.lede').last()).toContainText('2 results');

    const row = page.locator('.row').filter({ hasText: 'मुझे' });
    await row.getByRole('button', { name: /^Edit / }).click();
    await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Hindi report request');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.row-title').filter({ hasText: 'Hindi report request' })).toBeVisible();

    const edited = page.locator('.row').filter({ hasText: 'Hindi report request' });
    await edited.getByRole('button', { name: /^Delete / }).click();
    await expect(edited.getByText('Delete this entry?')).toBeVisible();
    await edited.getByRole('button', { name: 'Keep' }).click();
    await expect(page.locator('.row')).toHaveCount(2);
    await edited.getByRole('button', { name: /^Delete / }).click();
    await edited.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.locator('.row')).toHaveCount(1);
  });

  test('shows an empty state for a search with no results', async ({ page }) => {
    await page.goto('/#/history');
    await page.getByRole('searchbox', { name: 'Search titles and text' }).fill('zz-no-such-entry-zz');
    await expect(page.getByText('No results for')).toBeVisible();
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(page.getByRole('searchbox', { name: 'Search titles and text' })).toHaveValue('');
  });

  test('renders markup in entries as plain text', async ({ page, request }) => {
    let alerted = false;
    page.on('dialog', async (d) => {
      alerted = true;
      await d.dismiss();
    });
    const { id } = await createEntry(request, 'body text', '<img src=x onerror=alert(1)>');
    await page.goto(`/#/t/${id}`);
    await expect(page.getByRole('heading', { level: 1 }).last()).toHaveText('<img src=x onerror=alert(1)>');
    expect(await page.locator('h1 img').count()).toBe(0);
    expect(alerted).toBe(false);
  });
});
