import { Buffer } from 'node:buffer';
import { expect, test, type Locator, type Page } from '@playwright/test';

// Phase 3 track 1c: the audit tray, overview and the import modal's "What changed" step, against
// the mock ReconcileResult / FactoryChangeSummary fixtures (`?mockAudit=1`, local hosts only).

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
  return { name: `Audit_${generation}.sav`, mimeType: 'application/octet-stream', buffer };
}

async function importSave(page: Page, generation: number) {
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles(fakeSave(generation));
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'imported', { timeout: 180_000 });
}

async function setUp(page: Page) {
  await page.goto('/?mockImport=auto&mockFactories=1&mockAudit=1');
  await importSave(page, 1);
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  // First import of the world: no factories yet, so nothing changed per factory.
  await page.getByTestId('import-close').click();
  await page.getByText(/^Mock save [0-9A-F]+$/).first().click();
  // Before any factory: only the two groups outside every factory.
  await expect(page.getByTestId('audit-badge')).toHaveAttribute('data-count', '2');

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
  await page.locator('#factory-name').fill('Audit Works');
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

/** Acts on every card in `scope` (Dismiss where offered, else the first action) until none is left. */
async function clearCards(page: Page, scope: Locator) {
  for (let guard = 0; guard < 40; guard++) {
    const cards = scope.getByTestId('audit-card');
    if ((await cards.count()) === 0) return;
    const c = cards.first();
    const fp = (await c.getAttribute('data-fingerprint'))!;
    const dismiss = c.locator('[data-action="dismiss"]');
    await ((await dismiss.count()) ? dismiss : c.getByTestId('audit-action').first()).click();
    await expect(page.locator(`[data-fingerprint="${fp}"]`)).toHaveCount(0);
  }
  throw new Error('cards kept coming');
}

const card = (page: Page, type: string) => page.getByTestId('audit-tray').locator(`[data-testid="audit-card"][data-type="${type}"]`).first();

test('audit tray and overview: one-tap actions per type, dismissals survive a reload', async ({ page }) => {
  test.setTimeout(240_000);
  const { canvas, section } = await setUp(page);

  const tray = page.getByTestId('audit-tray');
  await expect(tray).toBeVisible();
  for (const t of ['line_split', 'line_empty', 'line_unmatched', 'link_unconfirmed', 'orphaned_override', 'ambiguous_storage', 'unwired_machine']) {
    await expect(card(page, t), t).toBeVisible();
  }
  const trayCount = Number(await tray.getAttribute('data-count'));
  await expect(page.getByTestId('audit-badge')).toHaveAttribute('data-count', String(trayCount + 2));
  await tray.scrollIntoViewIfNeeded();
  await tray.screenshot({ path: test.info().outputPath('audit-tray.png') });

  // Show on map highlights the split line's machines (4 smelters).
  await card(page, 'line_split').getByTestId('audit-show').click();
  await expect(canvas).toHaveAttribute('data-emphasis', '4');
  await page.keyboard.press('Escape');

  // Dismiss: gone at once, and still gone after a reload.
  const unwired = card(page, 'unwired_machine');
  const unwiredFp = (await unwired.getAttribute('data-fingerprint'))!;
  await unwired.locator('[data-action="dismiss"]').click();
  await expect(page.locator(`[data-fingerprint="${unwiredFp}"]`)).toHaveCount(0);

  // Storage role, link confirm, override clear.
  for (const [type, action] of [
    ['ambiguous_storage', 'storage_endpoint'],
    ['link_unconfirmed', 'confirm_link'],
    ['orphaned_override', 'clear_override'],
  ] as const) {
    const c = card(page, type);
    const fp = (await c.getAttribute('data-fingerprint'))!;
    await c.locator(`[data-action="${action}"]`).click();
    await expect(page.locator(`[data-fingerprint="${fp}"]`), type).toHaveCount(0);
  }
  await expect(section.locator('[data-testid="line-link"][data-status="confirmed"]')).toHaveCount(1);

  // Split from the card: two lines become three.
  await card(page, 'line_split').locator('[data-action="split_line"]').click();
  await expect(section).toHaveAttribute('data-confirmed', '3');

  // Archive the empty line.
  await card(page, 'line_empty').locator('[data-action="archive_line"]').click();
  await expect(section).toHaveAttribute('data-confirmed', '2');
  await expect(section).toHaveAttribute('data-archived', '1');

  // Reload: the dismissal is a decision and survives.
  await page.reload();
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-machines', 'ready', { timeout: 30_000 });
  await page.locator('[data-map-pin]').first().click();
  await expect(page.getByTestId('audit-tray')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(`[data-fingerprint="${unwiredFp}"]`)).toHaveCount(0);

  // Overview from the badge: the factory with its count, and the outside group.
  await page.getByTestId('audit-badge').click();
  const overview = page.getByTestId('audit-overview');
  await expect(overview).toBeVisible();
  await expect(overview.getByTestId('audit-overview-factory')).toHaveCount(1);
  await expect(overview.getByTestId('audit-outside').getByTestId('audit-card')).toHaveCount(2);
  await page.screenshot({ path: test.info().outputPath('audit-overview.png') });

  // Draw a factory here: the overview closes and the draw tool starts, centered on the group.
  await overview.getByTestId('audit-outside').getByTestId('audit-card').first().locator('[data-action="draw_factory"]').click();
  await expect(overview).toHaveCount(0);
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'draw');
  await expect(page.getByTestId('map-canvas')).not.toHaveAttribute('data-focus-token', '');
  await page.keyboard.press('Escape');

  // Clear the rest, outside groups from the overview and the factory's from its tray: the empty state.
  await page.getByTestId('audit-badge').click();
  await clearCards(page, overview.getByTestId('audit-outside'));
  await overview.getByTestId('audit-overview-close').click();
  await page.locator('[data-map-pin]').first().click();
  await clearCards(page, page.getByTestId('audit-tray'));
  await expect(page.getByTestId('audit-tray').getByTestId('audit-empty')).toHaveText('All clear. Nothing to review.');
  await expect(page.getByTestId('audit-badge')).toHaveAttribute('data-count', '0');
  await page.getByTestId('audit-badge').click();
  await expect(overview.getByTestId('audit-empty')).toHaveText('All clear. Nothing to review.');
});

test('re-import shows what changed per factory, then opens the review', async ({ page }) => {
  test.setTimeout(240_000);
  await setUp(page);
  await page.getByTitle('Worlds', { exact: true }).click();
  await importSave(page, 2);
  const step = page.getByTestId('import-what-changed');
  await expect(step).toHaveAttribute('data-changed', '1');
  await expect(step.getByTestId('change-summary-row')).toContainText('Audit Works');
  await page.screenshot({ path: test.info().outputPath('change-summary.png') });
  const review = step.getByTestId('review-items');
  const n = Number(await review.getAttribute('data-count'));
  expect(n).toBeGreaterThan(0);
  await review.click();
  await expect(page.getByTestId('import-modal')).toHaveCount(0);
  await expect(page.getByTestId('audit-overview')).toHaveAttribute('data-total', String(n));
});
