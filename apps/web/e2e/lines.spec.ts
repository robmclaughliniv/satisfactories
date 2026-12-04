import { Buffer } from 'node:buffer';
import { expect, test, type Page } from '@playwright/test';

// Phase 3 track 1b: line management in the factory's "From save" section on the map. The save is
// the simulated import (`?mockImport=auto`, local hosts only), as in map-shapes.spec.ts.

const VIEWPORT = { width: 1280, height: 800 };
test.use({ viewport: VIEWPORT });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
});

function fakeSave(seed: number, size = 4096) {
  const buffer = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buffer[i] = (i * 31 + seed * 7) & 0xff;
  return { name: `Lines_${seed}.sav`, mimeType: 'application/octet-stream', buffer };
}

async function importLinkedWorld(page: Page, factories = 9) {
  await page.goto(`/?mockImport=auto&mockFactories=${factories}`);
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles(fakeSave(11));
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'imported', { timeout: 180_000 });
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();
  await page.getByText(/^Mock save [0-9A-F]+$/).first().click();
}

async function openMap(page: Page) {
  const nav = page.getByTitle('Map', { exact: true });
  if ((await nav.getAttribute('aria-current')) !== 'page') await nav.click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-map-image', 'loaded');
  await expect(canvas).toHaveAttribute('data-machines', 'ready', { timeout: 30_000 });
  return canvas;
}

async function createShapedFactory(page: Page, name: string) {
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  const pts = (
    [
      [0.2, 0.25],
      [0.62, 0.25],
      [0.62, 0.8],
      [0.2, 0.8],
    ] as const
  ).map(([fx, fy]) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy }));
  await page.getByTestId('draw-new-factory').click();
  for (const p of pts) {
    await page.mouse.move(p.x, p.y, { steps: 4 });
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(120);
  }
  await page.getByTestId('shape-finish').click();
  await page.locator('#factory-name').fill(name);
  await page.getByRole('button', { name: 'Place factory' }).click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'idle');
}

test('confirm a suggestion, rename, split, merge and archive a line; it all survives a reload', async ({ page }) => {
  await importLinkedWorld(page);
  const canvas = await openMap(page);
  await createShapedFactory(page, 'Line Works');
  const section = page.getByTestId('lines-section');
  await expect(section).toHaveAttribute('data-confirmed', '0', { timeout: 30_000 });

  // The biggest suggestion with at least two machines, so it can be split.
  const suggestions = page.getByTestId('line-list').getByTestId('line-row');
  await expect(suggestions.first()).toBeVisible();
  const counts = await suggestions.evaluateAll((rows) => rows.map((r) => Number(r.getAttribute('data-count'))));
  const pick = counts.findIndex((n) => n >= 2);
  expect(pick, `a suggestion with ≥ 2 machines (counts ${counts.join(',')})`).toBeGreaterThanOrEqual(0);
  const row = suggestions.nth(pick);
  const n = counts[pick];
  await row.getByTestId('line-confirm').click();

  // The modal defaults both fields to the recipe's display name.
  const modal = page.getByTestId('confirm-line-modal');
  await expect(modal).toBeVisible();
  const recipe = await page.getByTestId('confirm-line-name').inputValue();
  expect(recipe.length).toBeGreaterThan(0);
  await expect(page.getByTestId('confirm-line-section')).toHaveValue(recipe);
  await page.getByTestId('confirm-line-name').fill('Plate line');
  await page.getByTestId('confirm-line-submit').click();
  await expect(modal).toHaveCount(0);

  await expect(section).toHaveAttribute('data-confirmed', '1');
  const line = section.getByTestId('confirmed-line').first();
  await expect(line).toHaveAttribute('data-count', String(n));
  await expect(line.getByTestId('confirmed-line-name')).toHaveText('Plate line');
  await expect(row.getByTestId('line-held')).toHaveText('Plate line');

  // Show on map narrows the bright machines to the line.
  await line.getByTestId('line-show').click();
  await expect(canvas).toHaveAttribute('data-emphasis', String(n));
  await line.getByTestId('line-show').click();

  // Rename.
  await line.getByTestId('line-rename').click();
  await line.getByTestId('line-rename-input').fill('Iron plates');
  await line.getByTestId('line-rename-save').click();
  await expect(line.getByTestId('confirmed-line-name')).toHaveText('Iron plates');

  // Split: one machine to part B; the map shows the whole line while splitting.
  await line.getByTestId('line-split').click();
  const editor = page.getByTestId('split-editor');
  await expect(editor).toHaveAttribute('data-b', '0');
  await expect(page.getByTestId('split-apply')).toBeDisabled();
  await expect(canvas).toHaveAttribute('data-emphasis', String(n));
  await editor.getByTestId('split-member').first().getByTestId('split-to-b').click();
  await expect(editor).toHaveAttribute('data-a', String(n - 1));
  await expect(editor).toHaveAttribute('data-b', '1');
  await page.screenshot({ path: test.info().outputPath('line-split.png') });
  await page.getByTestId('split-apply').click();
  await expect(section).toHaveAttribute('data-confirmed', '2');
  const names = await section.getByTestId('confirmed-line-name').allTextContents();
  expect(names.sort()).toEqual(['Iron plates (A)', 'Iron plates (B)']);
  // Both parts sit on one manifold; each keeps its own machines.
  await expect(section.getByTestId('confirmed-line').filter({ hasText: 'Iron plates (A)' })).toHaveAttribute('data-count', String(n - 1));
  await expect(section.getByTestId('confirmed-line').filter({ hasText: 'Iron plates (B)' })).toHaveAttribute('data-count', '1');

  // Each part says where its machines went (no "removed"), and opens to its machine list.
  const b = section.getByTestId('confirmed-line').filter({ hasText: 'Iron plates (B)' });
  await expect(b.getByTestId('confirmed-line-notes')).toContainText('picked by hand');
  await expect(section.getByTestId('confirmed-line').filter({ hasText: 'Iron plates (A)' }).getByTestId('confirmed-line-notes')).toContainText('1 on Iron plates (B)');
  await expect(section).not.toContainText('removed');
  await b.getByTestId('line-toggle').click();
  await expect(b.getByTestId('line-detail')).toBeVisible();
  await expect(b.getByTestId('line-detail-machine')).toHaveCount(1);
  await b.getByTestId('line-toggle').click();
  await expect(b.getByTestId('line-detail')).toHaveCount(0);

  // Merge them back (same recipe).
  const a = section.getByTestId('confirmed-line').filter({ hasText: 'Iron plates (A)' });
  await a.getByTestId('line-merge').click();
  await expect(a.getByTestId('line-merge-apply')).toHaveText('Pick lines to merge');
  await a.getByTestId('line-merge-option').first().check();
  await expect(a.getByTestId('line-merge-apply')).toHaveText('Merge 2 lines');
  await a.getByTestId('line-merge-apply').click();
  await expect(section).toHaveAttribute('data-confirmed', '1');
  await expect(section.getByTestId('confirmed-line').first()).toHaveAttribute('data-count', String(n));
  await page.screenshot({ path: test.info().outputPath('lines-confirmed.png') });

  // Reload: the line is still there.
  await page.reload();
  await openMap(page);
  await page.locator('[data-map-pin]').first().click();
  await expect(page.getByTestId('lines-section')).toHaveAttribute('data-confirmed', '1', { timeout: 30_000 });
  await expect(page.getByTestId('confirmed-line-name').first()).toHaveText('Iron plates (A)');

  // Archive: off the confirmed list, the suggestion stays held.
  await page.getByTestId('confirmed-line').first().getByTestId('line-archive').click();
  await expect(page.getByTestId('lines-section')).toHaveAttribute('data-confirmed', '0');
  await expect(page.getByTestId('lines-section')).toHaveAttribute('data-archived', '1');
  await page.getByTestId('archived-toggle').click();
  await expect(page.getByTestId('archived-lines')).toContainText('Iron plates (A)');
});

test('links between confirmed lines: confirm one, reject one, arrows on the map', async ({ page }) => {
  test.setTimeout(180_000);
  // One district: 4 smelters feed 4 constructors, which feed an assembler through a storage box.
  await importLinkedWorld(page, 1);
  const canvas = await openMap(page);
  await createShapedFactory(page, 'Linked Works');
  const section = page.getByTestId('lines-section');
  await expect(section).toHaveAttribute('data-confirmed', '0', { timeout: 30_000 });
  const list = page.getByTestId('line-list');
  let confirmed = 0;
  for (const label of ['4 × Smelter', '4 × Constructor']) {
    await list.getByTestId('line-row').filter({ hasText: label }).first().getByTestId('line-confirm').click();
    await page.getByTestId('confirm-line-submit').click();
    await expect(page.getByTestId('confirm-line-modal')).toHaveCount(0);
    await expect(section).toHaveAttribute('data-confirmed', String(++confirmed));
  }
  const links = section.getByTestId('line-link');
  await expect(links.first()).toBeVisible();
  const count = await links.count();
  await expect(canvas).toHaveAttribute('data-line-links', String(count));
  await links.first().getByTestId('link-confirm').click();
  await expect(section.locator('[data-testid="line-link"][data-status="confirmed"]')).toHaveCount(1);
  if (count > 1) {
    await section.locator('[data-testid="line-link"][data-status="suggested"]').first().getByTestId('link-reject').click();
    await expect(section.locator('[data-testid="line-link"][data-status="rejected"]')).toHaveCount(1);
    await expect(canvas).toHaveAttribute('data-line-links', String(count - 1));
  }
  await page.screenshot({ path: test.info().outputPath('line-links.png') });
});
