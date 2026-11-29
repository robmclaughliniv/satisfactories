import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';

// Step 6 Track 2 §7: a real `.sav` through the real worker pipeline (no mock).
// Import Another-1-2.sav → summary → link a new world → reload → Snapshot tab shows the same
// counts → re-import is unchanged → a cut-off newer copy fails and the snapshot stays current.
// Skipped when the fixture isn't downloaded (`pnpm fixtures:fetch`).

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = process.env.SATISFACTORIES_FIXTURES_DIR ?? resolve(here, '../../../fixtures');
const SAVE_PATH = join(FIXTURES, 'Another-1-2.sav');
const present = existsSync(SAVE_PATH);

type FilePayload = { name: string; mimeType: string; buffer: Buffer };

function saveFile(bytes: Buffer, name = 'Another-1-2.sav'): FilePayload {
  return { name, mimeType: 'application/octet-stream', buffer: bytes };
}

/** A copy whose header body-MD5 differs (reads as a newer save of the same world), cut in half. */
function cutNewerCopy(bytes: Buffer, hash: string): Buffer {
  const md5 = Buffer.from(hash, 'hex');
  const at = bytes.subarray(0, 4096).indexOf(md5);
  if (at < 0) throw new Error('body MD5 not found in the header');
  const copy = Buffer.from(bytes.subarray(0, Math.floor(bytes.length / 2)));
  copy[at] ^= 0xff;
  return copy;
}

async function counts(grid: Locator): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const cell of await grid.locator('[data-count]').all()) {
    const key = (await cell.getAttribute('data-count'))!;
    const text = (await cell.locator('div').nth(1).innerText()).replace(/[^\d]/g, '');
    out[key] = Number(text);
  }
  return out;
}

async function choose(page: Page, file: FilePayload) {
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles(file);
}

test.skip(!present, `${SAVE_PATH} not downloaded: run pnpm fixtures:fetch`);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
});

test('real import of Another-1-2: summary, link, snapshot tab, unchanged, failed keeps the snapshot', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const bytes = readFileSync(SAVE_PATH);
  await page.goto('/');

  // 1. Import.
  await choose(page, saveFile(bytes));
  const modal = page.getByTestId('import-modal');
  await expect(modal).toHaveAttribute('data-status', 'imported', { timeout: 60_000 });
  await expect(page.getByTestId('import-simulated')).toHaveCount(0);
  const tables = await counts(page.getByTestId('import-tables'));
  const categories = await counts(page.getByTestId('import-categories'));
  expect(tables.buildable).toBeGreaterThan(0);

  // "Copy report" carries the real report, with timings.
  await page.getByTestId('import-copy-report').click();
  const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(copied.simulated).toBe(false);
  expect(copied.result.status).toBe('imported');
  expect(copied.result.report.tables.buildable).toBe(tables.buildable);
  expect(copied.result.timings.parseMs).toBeGreaterThan(0);
  // Timings from a real Chrome worker, for the PR (CI-class machine, not Rob's M5).
  console.log(`[timings] Another-1-2 ${JSON.stringify(copied.result.timings)}`);
  const hash: string = copied.result.header.saveDataHash;
  const snapshotId: string = copied.result.snapshotId;

  // 2. Link to a new world.
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();

  // 3. Reload: the world is linked and its Snapshot tab shows the same counts.
  await page.reload();
  await page.getByTitle('Worlds', { exact: true }).click();
  await expect(page.getByTestId('world-save-line')).toHaveCount(1);
  await page.getByTestId('nav-snapshot').click();
  const totals = page.getByTestId('snapshot-totals');
  await expect(totals).toBeVisible({ timeout: 30_000 });
  const shown = await counts(totals);
  expect(shown.buildings).toBe(tables.buildable);
  for (const [k, n] of Object.entries(categories)) expect(shown[k], k).toBe(n);
  await expect(page.getByTestId('snapshot-table')).toBeVisible();

  // 4. Re-import the same file: unchanged, without a parse.
  await page.getByTitle('Worlds', { exact: true }).click();
  await choose(page, saveFile(bytes));
  await expect(modal).toHaveAttribute('data-status', 'unchanged', { timeout: 30_000 });
  await expect(page.getByTestId('import-unchanged')).toBeVisible();
  await page.getByTestId('import-copy-report').click();
  const unchanged = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(unchanged.result.snapshotId).toBe(snapshotId);
  expect(unchanged.result.timings.parseMs).toBeNull();
  // Acceptance: the header-only unchanged check stays under 100 ms inside the worker.
  console.log(`[timings] unchanged ${JSON.stringify(unchanged.result.timings)}`);
  expect(unchanged.result.timings.totalMs).toBeLessThan(100);
  await page.getByTestId('import-close').click();

  // 5. A cut-off newer copy of the same world fails; the snapshot stays current.
  await choose(page, saveFile(cutNewerCopy(bytes, hash)));
  await expect(modal).toHaveAttribute('data-status', 'failed', { timeout: 30_000 });
  await expect(page.getByTestId('import-failed')).toBeVisible();
  await page.getByTestId('import-copy-report').click();
  const failed = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(failed.result.error.code).toBe('truncated');
  await page.getByTestId('import-close').click();
  await choose(page, saveFile(bytes));
  await expect(modal).toHaveAttribute('data-status', 'unchanged', { timeout: 30_000 });
  await page.getByTestId('import-close').click();
  await expect(page.getByTestId('world-save-line')).toHaveCount(1);

  // 6. The export now carries the world's current snapshot.
  const download = page.waitForEvent('download');
  await page.getByTestId('export-button').click();
  const file = await (await download).path();
  const exported = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
  const text = JSON.stringify(exported);
  expect(text).toContain(snapshotId);
});
