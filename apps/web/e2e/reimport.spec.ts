import { Buffer } from 'node:buffer';
import { expect, test, type Locator, type Page } from '@playwright/test';

// Phase 3 track 2: the whole loop on the live worker (no `?mockAudit`): import A → confirm lines
// and a link → re-import a later save B → what changed → the tray → act on every item → reload →
// re-importing B again changes nothing. A and B are the synthetic district pair a → c
// (`?mockVariant=c`: the Smelter line splits, the Iron Plate line is gone with its link, a new
// Iron Rod line, a lone Smelter with no belts, a storage container between two lines).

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
  for (let i = 0; i < size; i++) buffer[i] = i < 1024 ? (i * 37 + 11) & 0xff : (i * 13 + generation * 5) & 0xff;
  return { name: `Reimport_${generation}.sav`, mimeType: 'application/octet-stream', buffer };
}

/** The Worlds screen. A click before the app has loaded its state can land on the old screen, so retry. */
async function openWorlds(page: Page) {
  await expect(async () => {
    await page.getByTitle('Worlds', { exact: true }).click();
    await expect(page.getByTestId('import-sav-button')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
}

async function importSave(page: Page, generation: number, status: 'imported' | 'unchanged' = 'imported') {
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles(fakeSave(generation));
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', status, { timeout: 180_000 });
}

async function openMap(page: Page) {
  const nav = page.getByTitle('Map', { exact: true });
  if ((await nav.getAttribute('aria-current')) !== 'page') await nav.click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-map-image', 'loaded');
  await expect(canvas).toHaveAttribute('data-machines', 'ready', { timeout: 30_000 });
  return canvas;
}

async function drawFactory(page: Page, canvas: Locator, name: string) {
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
  await page.locator('#factory-name').fill(name);
  await page.getByRole('button', { name: 'Place factory' }).click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'idle');
}

const PREFERRED: Record<string, string> = {
  line_split: 'split_line',
  lines_merged: 'merge_lines',
  line_empty: 'archive_line',
  line_unmatched: 'confirm_line',
  link_orphaned: 'remove_link',
  link_unconfirmed: 'confirm_link',
  ambiguous_storage: 'storage_endpoint',
  orphaned_override: 'clear_override',
};

/** Acts on every card in `scope` (the type's main action, else Dismiss) until none is left. Returns the types acted on. */
async function actOnAll(page: Page, scope: Locator): Promise<string[]> {
  const acted: string[] = [];
  for (let guard = 0; guard < 150; guard++) {
    const cards = scope.getByTestId('audit-card');
    try {
      await expect(cards.first()).toBeVisible({ timeout: 3_000 });
    } catch {
      return acted;
    }
    const c = cards.first();
    const fp = (await c.getAttribute('data-fingerprint'))!;
    const type = (await c.getAttribute('data-type'))!;
    // The random part of the synthetic save puts one-machine "lines" inside the outline: those
    // are dismissed; the new two-machine Iron Rod line is confirmed.
    const confirmIt = type !== 'line_unmatched' || /New line found: 2 ×/.test((await c.textContent()) ?? '');
    const main = c.locator(`[data-action="${confirmIt ? PREFERRED[type] ?? 'dismiss' : 'dismiss'}"]`);
    const useMain = (await main.count()) > 0;
    await (useMain ? main : c.locator('[data-action="dismiss"]')).click();
    if (type === 'line_unmatched' && confirmIt && useMain) await page.getByTestId('confirm-line-submit').click();
    // The card goes when reconcile re-runs (300 ms after the command).
    await expect(page.locator(`[data-fingerprint="${fp}"]`), type).toHaveCount(0, { timeout: 15_000 });
    acted.push(confirmIt ? type : `${type}:dismissed`);
  }
  throw new Error(`cards kept coming: ${acted.join(', ')}`);
}

const timings = (page: Page) =>
  page.evaluate(() => Object.values((window as unknown as { __auditTimings?: Record<string, unknown> }).__auditTimings ?? {})[0] ?? null) as Promise<{
    reconcileMs: number;
    deriveMs: number | null;
    summariesMs: number | null;
    items: number;
  } | null>;

test('re-import loop on the live worker: what changed, the tray, every item, reload, unchanged re-import', async ({ page }) => {
  test.setTimeout(300_000);
  const out = (name: string) => test.info().outputPath(name);

  // ---- import A, a factory, confirmed lines and their link ----
  await page.goto('/?mockImport=auto&mockFactories=1');
  await importSave(page, 1);
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();
  await page.getByText(/^Mock save [0-9A-F]+$/).first().click();
  // Live: machines outside every factory, in groups.
  const badge = page.getByTestId('audit-badge');
  await expect(badge).not.toHaveAttribute('data-count', '0', { timeout: 30_000 });

  const canvas = await openMap(page);
  await drawFactory(page, canvas, 'Reimport Works');
  const section = page.getByTestId('lines-section');
  await expect(section).toHaveAttribute('data-confirmed', '0', { timeout: 30_000 });
  let confirmed = 0;
  for (const label of ['4 × Smelter', '4 × Constructor', '1 × Assembler']) {
    await page.getByTestId('line-list').getByTestId('line-row').filter({ hasText: label }).first().getByTestId('line-confirm').click();
    await page.getByTestId('confirm-line-submit').click();
    await expect(page.getByTestId('confirm-line-modal')).toHaveCount(0);
    await expect(section).toHaveAttribute('data-confirmed', String(++confirmed));
  }
  const tray = page.getByTestId('audit-tray');
  const linkCard = tray.locator('[data-testid="audit-card"][data-type="link_unconfirmed"]').first();
  await expect(linkCard).toBeVisible({ timeout: 15_000 });
  await linkCard.locator('[data-action="confirm_link"]').click();
  await expect(section.locator('[data-testid="line-link"][data-status="confirmed"]')).toHaveCount(1);
  await expect(tray.locator('[data-type="link_unconfirmed"]')).toHaveCount(0, { timeout: 15_000 });
  const onA = await timings(page);

  // ---- re-import the later save B ----
  await page.goto('/?mockImport=auto&mockFactories=1&mockVariant=c');
  await openWorlds(page);
  await importSave(page, 2);
  const step = page.getByTestId('import-what-changed');
  await expect(step).toHaveAttribute('data-changed', '1', { timeout: 30_000 });
  await expect(step.getByTestId('change-summary-row')).toContainText('Reimport Works');
  await page.screenshot({ path: out('change-summary.png') });
  const review = step.getByTestId('review-items');
  await expect(review).not.toHaveAttribute('data-count', '0');
  await review.click();
  const overview = page.getByTestId('audit-overview');
  await expect(overview).toBeVisible();
  await page.screenshot({ path: out('audit-overview.png') });
  await overview.getByTestId('audit-overview-close').click();

  await openMap(page);
  await page.locator('[data-map-pin]').first().click();
  await expect(tray).toBeVisible({ timeout: 30_000 });
  for (const t of ['line_split', 'line_empty', 'line_unmatched', 'link_orphaned', 'ambiguous_storage', 'unwired_machine']) {
    await expect(tray.locator(`[data-testid="audit-card"][data-type="${t}"]`).first(), t).toBeVisible();
  }
  await tray.scrollIntoViewIfNeeded();
  await tray.screenshot({ path: out('audit-tray.png') });
  const onB = await timings(page);

  // Show on map: the split line's machines (4 smelters, in two groups).
  await tray.locator('[data-testid="audit-card"][data-type="line_split"]').first().getByTestId('audit-show').click();
  await expect(canvas).toHaveAttribute('data-emphasis', '4');
  await page.screenshot({ path: out('line-split.png') });
  await page.keyboard.press('Escape');
  // Show on map for the storage container turns the Storage chip on (off by default) so it shows.
  await expect(page.getByTestId('machine-chip-storage')).toHaveAttribute('aria-pressed', 'false');
  await tray.locator('[data-testid="audit-card"][data-type="ambiguous_storage"]').first().getByTestId('audit-show').click();
  await expect(page.getByTestId('machine-chip-storage')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expect(canvas).toHaveAttribute('data-emphasis', '1');
  await page.keyboard.press('Escape');

  // ---- act on every item: the factory's from its tray, the rest from the overview ----
  // Remove the orphaned link first: archiving its empty line would take the link with it.
  const orphan = tray.locator('[data-testid="audit-card"][data-type="link_orphaned"]').first();
  const orphanFp = (await orphan.getAttribute('data-fingerprint'))!;
  await orphan.locator('[data-action="remove_link"]').click();
  await expect(page.locator(`[data-fingerprint="${orphanFp}"]`)).toHaveCount(0, { timeout: 15_000 });
  const acted = ['link_orphaned', ...(await actOnAll(page, tray))];
  for (const t of ['line_split', 'line_empty', 'line_unmatched', 'link_orphaned', 'ambiguous_storage', 'unwired_machine']) expect(acted, t).toContain(t);
  await expect(tray.getByTestId('audit-empty')).toHaveText('All clear. Nothing to review.');
  await badge.click();
  const outside = await actOnAll(page, overview.getByTestId('audit-outside'));
  expect(outside).toContain('unassigned_machine');
  await expect(overview.getByTestId('audit-empty')).toHaveText('All clear. Nothing to review.');
  await overview.getByTestId('audit-overview-close').click();
  await expect(badge).toHaveAttribute('data-count', '0');
  // Split into two lines, the empty one archived, the Iron Rod line confirmed.
  await expect(section).toHaveAttribute('data-archived', '1');

  // ---- reload: still all clear (decisions persisted, reconcile re-ran on load) ----
  await page.reload();
  await openMap(page);
  await expect.poll(() => timings(page), { timeout: 30_000 }).not.toBeNull();
  await expect(badge).toHaveAttribute('data-count', '0');

  // ---- re-import B again: unchanged, nothing new ----
  await openWorlds(page);
  await importSave(page, 2, 'unchanged');
  await expect(page.getByTestId('import-unchanged')).toBeVisible();
  await page.getByTestId('import-close').click();
  await expect(badge).toHaveAttribute('data-count', '0');

  test.info().annotations.push({ type: 'audit-timings', description: JSON.stringify({ onA, onB }) });
  console.log('[audit timings]', JSON.stringify({ onA, onB }));
});

test('perf: reconcile, diff and the review list on a large synthetic pair', async ({ page }) => {
  test.skip(!process.env.AUDIT_PERF, 'set AUDIT_PERF=1 to run');
  test.setTimeout(600_000);
  const n = Number(process.env.AUDIT_PERF_N ?? 150_000);
  const districts = Number(process.env.AUDIT_PERF_DISTRICTS ?? 100);
  await page.goto(`/?mockImport=auto&mockFactories=${districts}&mockBuildables=${n}`);
  await importSave(page, 1);
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();
  await page.getByText(/^Mock save [0-9A-F]+$/).first().click();
  const canvas = await openMap(page);
  await drawFactory(page, canvas, 'Perf Works');
  await expect.poll(() => timings(page), { timeout: 120_000 }).not.toBeNull();
  await page.waitForTimeout(1_500);
  const onA = await timings(page);

  await page.goto(`/?mockImport=auto&mockFactories=${districts}&mockBuildables=${n}&mockVariant=c`);
  await openWorlds(page);
  await importSave(page, 2);
  await expect(page.getByTestId('import-what-changed')).not.toHaveAttribute('data-changed', '0', { timeout: 120_000 });
  const onB = await timings(page);
  await page.getByTestId('import-close').click();

  // The review list: open it once (loads its chunk), then time a second open to the next frame.
  const badge = page.getByTestId('audit-badge');
  const total = Number(await badge.getAttribute('data-count'));
  await badge.click();
  await expect(page.getByTestId('audit-overview')).toBeVisible();
  await page.getByTestId('audit-overview-close').click();
  const openMs = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const t0 = performance.now();
        (document.querySelector('[data-testid="audit-badge"]') as HTMLElement).click();
        const check = () => (document.querySelector('[data-testid="audit-overview"]') ? requestAnimationFrame(() => resolve(performance.now() - t0)) : requestAnimationFrame(check));
        check();
      }),
  );
  // Cold: after a reload nothing is in the worker's memory; both snapshots are read back.
  await page.reload();
  await expect.poll(() => timings(page), { timeout: 120_000 }).not.toBeNull();
  const onReload = await timings(page);
  const report = { buildables: n, districts, items: total, onA, onB, onReload, reviewOpenMs: openMs };
  console.log('[audit perf]', JSON.stringify(report));
  test.info().annotations.push({ type: 'audit-perf', description: JSON.stringify(report) });
});
