import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createEntry, uploadEntry } from './helpers.js';

/** Runs axe (WCAG 2.1 A and AA rules) and fails on serious or critical problems, listing them. */
async function audit(page: Page, label: string) {
  // Let finite CSS transitions finish first: axe reads colors as they are, and a button fading in from its
  // disabled look would be measured mid-fade (seen in headless WebKit on Linux).
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
  );
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const blocking = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const report = blocking.map((v) => `${v.id} (${v.impact}): ${v.help} -> ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
  expect(report, `${label}\n${report.join('\n')}`).toEqual([]);
}

/** Opens a page in a fresh document (hash links keep the old one), so every scan starts from a clean page. */
async function open(page: Page, hash: string) {
  await page.goto('about:blank');
  await page.goto(`/${hash}`);
  await expect(page.getByRole('heading', { level: 1 }).last()).toBeVisible();
  await page.waitForLoadState('networkidle');
}

for (const scheme of ['light', 'dark'] as const) {
  test(`every page passes WCAG 2.1 AA checks (${scheme})`, async ({ page, request }) => {
    // Six full axe scans; WebKit on Windows runs them slowly.
    test.setTimeout(120_000);
    const { id } = await uploadEntry(request, 'Accessibility check.wav');
    await createEntry(request, 'اردو میں ایک جملہ۔ Mixed with English.', 'Urdu entry');
    await page.emulateMedia({ colorScheme: scheme });

    for (const [hash, label] of [
      ['#/', 'Record'],
      ['#/upload', 'Upload'],
      ['#/history', 'History'],
      [`#/t/${id}`, 'Transcript'],
    ] as const) {
      await open(page, hash);
      await audit(page, `${label} (${scheme})`);
    }

    // Open states too: the export menu and an inline editor.
    await open(page, `#/t/${id}`);
    await page.getByRole('button', { name: 'Export' }).click();
    await audit(page, `Export menu (${scheme})`);
    await open(page, '#/history');
    await page.getByRole('button', { name: 'New entry' }).click();
    await audit(page, `New entry form (${scheme})`);
  });
}
