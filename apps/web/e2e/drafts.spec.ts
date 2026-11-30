import { Buffer } from 'node:buffer';
import { expect, test, type Page } from '@playwright/test';

// Phase 3 track 1d: the Drafts list on the Worlds screen. Save a draft, change a line, restore the
// draft (after the confirmation), reload, then delete it. The command log records the restore.

test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
});

/** Same first KB (same save identifier) for every `generation`; the rest differs, so the hash does. */
function fakeSave(generation: number, size = 4096) {
  const buffer = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buffer[i] = i < 1024 ? (i * 31 + 77) & 0xff : (i * 13 + generation * 5) & 0xff;
  return { name: `Drafts_${generation}.sav`, mimeType: 'application/octet-stream', buffer };
}

async function importSave(page: Page, generation: number) {
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles(fakeSave(generation));
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'imported', { timeout: 180_000 });
}

async function setUp(page: Page) {
  await page.goto('/?mockImport=auto&mockFactories=1');
  await importSave(page, 1);
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  // First import of the world: no factories yet, so nothing changed per factory.
  await page.getByTestId('import-close').click();
  await page.getByText(/^Mock save [0-9A-F]+$/).first().click();

  const nav = page.getByTitle('Map', { exact: true });
  if ((await nav.getAttribute('aria-current')) !== 'page') await nav.click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-map-image', 'loaded');
  await expect(canvas).toHaveAttribute('data-machines', 'ready', { timeout: 30_000 });

  const box = (await canvas.boundingBox())!;
  await page.getByTestId('draw-new-factory').click();
  for (const [fx, fy] of [
    [0.2, 0.25],
    [0.62, 0.25],
    [0.62, 0.8],
    [0.2, 0.8],
  ] as const) {
    const p = { x: box.x + box.width * fx, y: box.y + box.height * fy };
    await page.mouse.move(p.x, p.y, { steps: 4 });
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(120);
  }
  await page.getByTestId('shape-finish').click();
  await page.locator('#factory-name').fill('Draft Works');
  await page.getByRole('button', { name: 'Place factory' }).click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'idle');

  const section = page.getByTestId('lines-section');
  await expect(section).toHaveAttribute('data-confirmed', '0', { timeout: 30_000 });
  let confirmed = 0;
  for (const label of ['4 × Smelter', '4 × Constructor']) {
    await page.getByTestId('line-list').getByTestId('line-row').filter({ hasText: label }).first().getByTestId('line-confirm').click();
    await page.getByTestId('confirm-line-submit').click();
    await expect(page.getByTestId('confirm-line-modal')).toHaveCount(0);
    await expect(section).toHaveAttribute('data-confirmed', String(++confirmed));
  }
  return { canvas, section };
}

async function storeRows<T>(page: Page, table: string): Promise<T[]> {
  return page.evaluate(
    (name) =>
      new Promise<T[]>((resolve, reject) => {
        const req = indexedDB.open('satisfactories-decisions');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const r = db.transaction(name, 'readonly').objectStore(name).getAll();
          r.onsuccess = () => {
            db.close();
            resolve(r.result as T[]);
          };
          r.onerror = () => reject(r.error);
        };
      }),
    table,
  );
}

const commandNames = async (page: Page) => (await storeRows<{ name: string }>(page, 'command_log')).map((c) => c.name);

async function openDrafts(page: Page) {
  await page.getByTitle('Worlds', { exact: true }).click();
  const row = page.getByTestId('world-row').filter({ hasText: /Mock save/ }).first();
  await row.getByTestId('drafts-button').click();
  const panel = row.getByTestId('drafts-panel');
  await expect(panel).toBeVisible();
  return { row, panel };
}

async function openFactory(page: Page) {
  // The world's name: the row's middle may be the open drafts panel, which doesn't navigate.
  await page.getByTestId('world-row').filter({ hasText: /Mock save/ }).first().getByText(/^Mock save/).first().click();
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-machines', 'ready', { timeout: 30_000 });
  await page.locator('[data-map-pin]').first().click();
}

test('save a draft, change a line, restore it, reload, delete it', async ({ page }) => {
  await setUp(page);

  let { row, panel } = await openDrafts(page);
  await expect(panel.getByTestId('drafts-empty')).toBeVisible();
  await expect(panel.getByTestId('drafts-now')).toHaveText('Now: 1 factory · 2 lines · 0 overrides');
  await panel.getByTestId('draft-name').fill('Two lines');
  await panel.getByTestId('save-draft').click();
  await expect(panel.getByTestId('draft-row')).toHaveCount(1);
  await expect(row.getByTestId('drafts-button')).toHaveAttribute('data-count', '1');
  await expect(panel.getByTestId('draft-name-text')).toHaveText('Two lines');
  await expect(panel.getByTestId('draft-counts')).toHaveText('1 factory · 2 lines · 0 overrides');
  // Mock snapshots have no time in their id, so the line names the save only (real ones add the date).
  await expect(panel.getByTestId('draft-meta')).toContainText(/based on save Mock save \w+/);
  const [stored] = await storeRows<{ based_on_snapshot: string | null }>(page, 'draft');
  expect(stored.based_on_snapshot).toBeTruthy();
  // The name field moves on to the next free default.
  await expect(panel.getByTestId('draft-name')).toHaveValue('Draft 2');

  // Change the world: archive one confirmed line.
  await openFactory(page);
  const section = page.getByTestId('lines-section');
  await expect(section).toHaveAttribute('data-confirmed', '2', { timeout: 30_000 });
  await page.getByTestId('confirmed-line').first().getByTestId('line-archive').click();
  await expect(section).toHaveAttribute('data-confirmed', '1');

  ({ row, panel } = await openDrafts(page));
  await expect(panel.getByTestId('drafts-now')).toHaveText('Now: 1 factory · 1 line · 0 overrides');
  await expect(panel.getByTestId('draft-counts')).toHaveText('1 factory · 2 lines · 0 overrides');

  // Restore asks first, in the handoff's words; Cancel leaves everything as it is.
  await panel.getByTestId('restore-draft').click();
  await expect(panel.getByTestId('confirm-restore-draft')).toContainText(
    "Replaces your current factories, lines and notes for this world. The game snapshot isn't affected.",
  );
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(panel.getByTestId('confirm-restore-draft')).toHaveCount(0);
  await expect(panel.getByTestId('drafts-now')).toHaveText('Now: 1 factory · 1 line · 0 overrides');

  await panel.getByTestId('restore-draft').click();
  await panel.getByTestId('confirm-restore').click();
  await expect(panel.getByTestId('confirm-restore-draft')).toHaveCount(0);
  await expect(panel.getByTestId('drafts-now')).toHaveText('Now: 1 factory · 2 lines · 0 overrides');
  // Restoring keeps the draft list.
  await expect(panel.getByTestId('draft-row')).toHaveCount(1);
  await panel.screenshot({ path: test.info().outputPath('drafts-list.png') });
  expect(await commandNames(page)).toEqual(expect.arrayContaining(['saveDraft', 'restoreDraft']));

  // The restore is on disk, and the screens show it.
  await page.reload();
  ({ row, panel } = await openDrafts(page));
  await expect(panel.getByTestId('drafts-now')).toHaveText('Now: 1 factory · 2 lines · 0 overrides');
  await expect(panel.getByTestId('draft-row')).toHaveCount(1);
  await openFactory(page);
  await expect(page.getByTestId('lines-section')).toHaveAttribute('data-confirmed', '2', { timeout: 30_000 });

  // Delete asks too, then the list is empty and the world stays as it is.
  ({ row, panel } = await openDrafts(page));
  await panel.getByTestId('delete-draft').click();
  await panel.getByTestId('confirm-delete').click();
  await expect(panel.getByTestId('drafts-empty')).toBeVisible();
  await expect(row.getByTestId('drafts-button')).toHaveAttribute('data-count', '0');
  await expect(panel.getByTestId('drafts-now')).toHaveText('Now: 1 factory · 2 lines · 0 overrides');
  expect(await commandNames(page)).toContain('deleteDraft');
});
