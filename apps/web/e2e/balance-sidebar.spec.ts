import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// Rob, Dec 5: an imported factory's right sidebar from a real save. Lists in accordions, a
// resource detail panel, starred items in Favorites, and imports / exports from the save's train,
// truck, drone, belt and pipe links. Set BALANCE_SAVE to a .sav with transport (none of the repo's
// fixture saves has much); skipped when it isn't set. BALANCE_SHOTS saves screenshots there.

const SAVE_PATH = process.env.BALANCE_SAVE ?? '';
const SHOTS = process.env.BALANCE_SHOTS ?? '';

test.skip(!SAVE_PATH || !existsSync(SAVE_PATH), 'set BALANCE_SAVE to a .sav with trains, trucks or drones');
test.use({ viewport: { width: 1600, height: 1000 } });

const shot = (page: Page, name: string) => page.screenshot({ path: SHOTS ? `${SHOTS}/${name}.png` : test.info().outputPath(`${name}.png`) });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
  });
});

async function drawFactory(page: Page, name: string, pts: [number, number][]) {
  await page.getByTestId('draw-new-factory').click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'draw');
  for (const [x, y] of pts) {
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.click(x, y);
    await page.waitForTimeout(120);
  }
  await page.getByTestId('shape-finish').click();
  await page.locator('#factory-name').fill(name);
  await page.getByRole('button', { name: 'Place factory' }).click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'idle');
}

test('imported factory sidebar: accordions, detail, favorites, imports and exports', async ({ page }) => {
  test.setTimeout(600_000);
  await page.goto('/');
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles({ name: basename(SAVE_PATH), mimeType: 'application/octet-stream', buffer: readFileSync(SAVE_PATH) });
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'imported', { timeout: 300_000 });
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();
  await page.getByTestId('world-save-line').first().click();
  const nav = page.getByTitle('Map', { exact: true });
  if ((await nav.getAttribute('aria-current')) !== 'page') await nav.click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-machines', 'ready', { timeout: 60_000 });
  await page.waitForTimeout(1500);
  if (process.env.BALANCE_EXPLORE) {
    await shot(page, 'explore-map');
    return;
  }
  const shapes = JSON.parse(process.env.BALANCE_SHAPES ?? '[]') as [string, [number, number][]][];
  for (const [name, pts] of shapes) await drawFactory(page, name, pts);
  // Open the first factory's screen.
  await page.getByTitle('Factories', { exact: true }).click();
  await page.getByText(shapes[0][0], { exact: true }).first().click();
  if (await page.getByRole('button', { name: 'Open factory →' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Open factory →' }).click();
  const balance = page.getByTestId('factory-balance-from-save');
  await expect(balance).toBeVisible({ timeout: 60_000 });
  await expect(balance.getByTestId('balance-section-deficit')).toHaveAttribute('data-open', 'false', { timeout: 60_000 });
  await page.waitForTimeout(3000);
  await shot(page, 'balance-default');
  // Every list collapses.
  for (const id of ['produced', 'deficit', 'surplus', 'imports', 'exports']) await balance.getByTestId(`balance-section-${id}`).locator('button').first().click();
  await expect(balance.getByTestId('balance-section-produced')).toHaveAttribute('data-open', 'true');
  await shot(page, 'balance-all-open');
  // Star the first produced item: it shows in Favorites.
  const first = balance.getByTestId('balance-section-produced').getByTestId('balance-item').first();
  const item = (await first.getAttribute('data-item'))!;
  await first.getByTitle('Add to favorites').click();
  await expect(page.getByTestId('save-favorite-card').filter({ hasText: item })).toBeVisible();
  // Click it for the detail panel.
  await first.getByRole('button', { name: `View ${item} detail` }).click();
  const detail = page.getByTestId('save-resource-detail');
  await expect(detail).toBeVisible();
  await expect(detail).toContainText('Made by');
  await shot(page, 'resource-detail');
  // A line in the detail jumps to its row in the centre panel.
  await detail.locator('.save-detail-link').first().click();
  await expect(detail).toHaveCount(0);
  await expect(page.locator('[data-testid="save-line-row"][data-flash="true"]')).toBeVisible();
  // Imports and exports: open every group's links.
  for (const t of await balance.getByTestId('transfer-legs-toggle').all()) await t.click();
  await balance.getByTestId('balance-section-imports').scrollIntoViewIfNeeded();
  await shot(page, 'imports-exports');
  const legs = await balance.getByTestId('transfer-leg').count();
  test.info().annotations.push({ type: 'legs', description: String(legs) });
  await page.getByTestId('save-favorite-card').first().scrollIntoViewIfNeeded();
  await shot(page, 'favorites');
});
