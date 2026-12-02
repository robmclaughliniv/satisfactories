import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';

// Phase 2.2 Track 2: drawing factory shapes on the map, membership from the linked save, overrides
// and floors. The save is the simulated import (`?mockImport=auto`, local hosts only): a synthetic
// snapshot of about 800 buildables spread over the whole map, linked to a new world.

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
  return { name: `Shapes_${seed}.sav`, mimeType: 'application/octet-stream', buffer };
}

async function importLinkedWorld(page: Page, buildables?: number) {
  await page.goto(buildables ? `/?mockImport=auto&mockBuildables=${buildables}` : '/?mockImport=auto');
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

/** Corners of a rectangle as fractions of the map canvas (avoiding the toolbar and side panel). */
async function corners(page: Page, fr: [number, number][]) {
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  return fr.map(([fx, fy]) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy }));
}

async function drawPolygon(page: Page, pts: { x: number; y: number }[]) {
  for (const p of pts) {
    await page.mouse.move(p.x, p.y, { steps: 4 });
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(120);
  }
}

const RECT: [number, number][] = [
  [0.25, 0.3],
  [0.6, 0.3],
  [0.6, 0.75],
  [0.25, 0.75],
];

async function liveCount(page: Page) {
  const el = page.getByTestId('shape-live-count');
  await expect(el).toHaveAttribute('data-count', /^\d+$/);
  return Number(await el.getAttribute('data-count'));
}

async function fromSaveTotal(page: Page) {
  const el = page.getByTestId('from-save').first();
  await expect(el).toHaveAttribute('data-members', /^\d+$/);
  return Number(await el.getAttribute('data-members'));
}

async function createShapedFactory(page: Page, name: string) {
  await page.getByTestId('draw-new-factory').click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'draw');
  await drawPolygon(page, await corners(page, RECT));
  const count = await liveCount(page);
  await page.getByTestId('shape-finish').click();
  await expect(page.getByTestId('factory-modal-shape')).toContainText('4 corners');
  await page.locator('#factory-name').fill(name);
  await page.getByRole('button', { name: 'Place factory' }).click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'idle');
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-shapes', '1');
  return count;
}

test('draw a new factory: live count, name it, members match, persists after reload', async ({ page }) => {
  await importLinkedWorld(page);
  await openMap(page);
  const count = await createShapedFactory(page, 'Shape Test Works');
  expect(count).toBeGreaterThan(5);
  // The new factory is selected; its From save panel counts the same machines.
  expect(await fromSaveTotal(page)).toBe(count);
  await page.screenshot({ path: test.info().outputPath('shape-members.png') });

  await page.reload();
  await openMap(page);
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-shapes', '1');
});

test('filter bar: icons and boundaries switch off and on, and the dropdowns stay compact', async ({ page }) => {
  await importLinkedWorld(page);
  const canvas = await openMap(page);
  await createShapedFactory(page, 'Toggle Works');
  await expect(page.locator('[data-map-pin]')).toHaveCount(1);

  // Icons off: no factory pins; the outline stays.
  await page.getByTestId('layer-toggle-icons').click();
  await expect(page.getByTestId('layer-toggle-icons')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-map-pin]')).toHaveCount(0);
  await expect(canvas).toHaveAttribute('data-shapes', '1');

  // Boundaries off: no outlines either; machine dots are untouched.
  await page.getByTestId('layer-toggle-boundaries').click();
  await expect(canvas).toHaveAttribute('data-shapes', '0');
  await expect(canvas).toHaveAttribute('data-machines', 'ready');
  await page.screenshot({ path: test.info().outputPath('filters-layers-off.png') });

  // Remembered across a trip to another screen, then both back on.
  await page.getByTitle('Worlds', { exact: true }).click();
  await openMap(page);
  await expect(page.getByTestId('layer-toggle-icons')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('layer-toggle-boundaries')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('layer-toggle-icons').click();
  await page.getByTestId('layer-toggle-boundaries').click();
  await expect(page.locator('[data-map-pin]')).toHaveCount(1);
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-shapes', '1');

  // The Factories dropdown filters by status (the new factory is Planned); Escape closes it.
  await page.getByTestId('filter-factories').click();
  await expect(page.getByTestId('filter-factories-panel')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('filters-factories-open.png') });
  await page.getByTestId('status-option-operational').click();
  await expect(page.locator('[data-map-pin]')).toHaveCount(0);
  await expect(page.getByTestId('filter-factories')).toContainText('Operational');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('filter-factories-panel')).toBeHidden();
  await page.getByTestId('filter-factories').click();
  await page.getByTestId('status-option-all').click();
  await expect(page.locator('[data-map-pin]')).toHaveCount(1);
  // A press outside closes it.
  await page.mouse.click(5, 400);
  await expect(page.getByTestId('filter-factories-panel')).toBeHidden();

  // Buildings: None hides every dot category, All brings them back.
  await page.getByTestId('filter-buildings').click();
  await page.screenshot({ path: test.info().outputPath('filters-buildings-open.png') });
  await page.getByTestId('buildings-none').click();
  await expect(page.getByTestId('filter-buildings')).toContainText('None');
  await page.getByTestId('buildings-all').click();
  await expect(page.getByTestId('filter-buildings')).toContainText('All');
  await expect(page.getByTestId('machine-chip-power')).toHaveAttribute('aria-pressed', 'true');

  // The whole bar fits a 1280 px screen without scrolling.
  const bar = page.locator('[data-m-scrollx]').first();
  const fits = await bar.evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(fits).toBe(true);
});

test('a brand-new world with no save can draw its first factory from the empty map', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '＋ New world' }).first().click();
  const nav = page.getByTitle('Map', { exact: true });
  if ((await nav.getAttribute('aria-current')) !== 'page') await nav.click();
  await expect(page.getByText('Drop your first factory on the map')).toBeVisible();
  await page.getByTestId('empty-draw-new-factory').click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-map-image', 'loaded');
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'draw');
  // No save is linked, so there is no live count.
  await expect(page.getByTestId('shape-live-count')).toHaveCount(0);
  await drawPolygon(page, await corners(page, RECT));
  await page.getByTestId('shape-finish').click();
  await expect(page.getByTestId('factory-modal-shape')).toContainText('4 corners');
  await page.locator('#factory-name').fill('First Drawn');
  await page.getByRole('button', { name: 'Place factory' }).click();
  await expect(canvas).toHaveAttribute('data-shapes', '1');
  await expect(page.locator('[data-map-pin]')).toHaveCount(1);
  await expect(page.getByText('Drop your first factory on the map')).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-shapes', '1');
});

test('suggested lines: listed for the factory, a click highlights its machines on the map', async ({ page }) => {
  await importLinkedWorld(page);
  const canvas = await openMap(page);
  await createShapedFactory(page, 'Lines Works');
  const members = await fromSaveTotal(page);
  const panel = page.getByTestId('suggested-lines');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  const rows = panel.getByTestId('line-row');
  expect(await rows.count()).toBeGreaterThan(0);
  await expect(canvas).toHaveAttribute('data-emphasis', String(members));

  const first = rows.first();
  const n = Number(await first.getAttribute('data-count'));
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThanOrEqual(members);
  await first.click();
  await expect(first).toHaveAttribute('data-selected', 'true');
  await expect(canvas).toHaveAttribute('data-emphasis', String(n));
  await page.screenshot({ path: test.info().outputPath('shape-lines.png') });
  // A second click lets go: all the factory's members are bright again.
  await first.click();
  await expect(first).toHaveAttribute('data-selected', 'false');
  await expect(canvas).toHaveAttribute('data-emphasis', String(members));
});

test('dragging a corner while editing changes the members', async ({ page }) => {
  await importLinkedWorld(page);
  await openMap(page);
  await createShapedFactory(page, 'Drag Works');
  const before = await fromSaveTotal(page);

  await page.getByTestId('edit-shape').click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'edit');
  expect(await liveCount(page)).toBe(before);
  // Pull the top-right corner well to the right: the outline grows, so does the count.
  const [, tr] = await corners(page, RECT);
  await page.mouse.move(tr.x, tr.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(tr.x + 90, tr.y - 60, { steps: 10 });
  await page.mouse.move(tr.x + 180, tr.y - 120, { steps: 10 });
  await page.mouse.up();
  await page.screenshot({ path: test.info().outputPath('shape-edit.png') });
  await expect.poll(() => liveCount(page)).toBeGreaterThan(before);
  const dragged = await liveCount(page);
  await page.getByTestId('shape-save').click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'idle');
  await expect.poll(() => fromSaveTotal(page)).toBe(dragged);

  await page.reload();
  await openMap(page);
  await page.locator('[data-map-pin]').first().click();
  await expect.poll(() => fromSaveTotal(page)).toBe(dragged);
});

/** Zoom in and look near the centre for a machine whose popup offers `want`. */
async function popupWith(page: Page, want: string) {
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  const cx = box.x + box.width * 0.42;
  const cy = box.y + box.height * 0.52;
  const seen: string[] = [];
  for (let r = 0; r < 300; r += 7) {
    for (let a = 0; a < 360; a += r === 0 ? 360 : Math.max(4, 360 / ((2 * Math.PI * r) / 7))) {
      const x = cx + r * Math.cos((a * Math.PI) / 180);
      const y = cy + r * Math.sin((a * Math.PI) / 180);
      await page.mouse.move(x, y);
      const cursor = await page.locator('.maplibregl-canvas').evaluate((c) => (c as HTMLElement).style.cursor);
      if (cursor !== 'pointer') continue;
      await page.mouse.click(x, y);
      const popup = page.getByTestId('machine-popup');
      await expect(popup).toBeVisible();
      if ((await popup.getByTestId(want).count()) > 0) return popup;
      seen.push((await popup.getByTestId('machine-popup-actions').getAttribute('data-testid').catch(() => 'none')) + ':' + (await popup.locator('button').allTextContents()).join('|'));
      await page.keyboard.press('Escape');
      await page.locator('.maplibregl-popup-close-button').click().catch(() => undefined);
    }
  }
  throw new Error(`no machine with ${want} near the centre; saw ${seen.length}: ${seen.slice(0, 6).join(' / ')}`);
}

test('exclude from the popup drops the count; the override persists and can be cleared', async ({ page }) => {
  await importLinkedWorld(page);
  await openMap(page);
  await createShapedFactory(page, 'Exclude Works');
  const before = await fromSaveTotal(page);
  for (let i = 0; i < 4; i++) await page.getByTestId('map-zoom-in').click();
  await page.waitForTimeout(700);

  const popup = await popupWith(page, 'popup-exclude');
  await popup.getByTestId('popup-exclude').click();
  await expect.poll(() => fromSaveTotal(page)).toBe(before - 1);
  await expect(page.getByTestId('override-row')).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('shape-exclude.png') });

  await page.reload();
  await openMap(page);
  await page.locator('[data-map-pin]').first().click();
  await expect.poll(() => fromSaveTotal(page)).toBe(before - 1);
  await expect(page.getByTestId('override-row')).toHaveCount(1);
  await page.getByTestId('override-remove').click();
  await expect.poll(() => fromSaveTotal(page)).toBe(before);
  await expect(page.getByTestId('override-row')).toHaveCount(0);
});

test('a self-intersecting outline shows an error and saves nothing', async ({ page }) => {
  await importLinkedWorld(page);
  await openMap(page);
  await page.getByTestId('draw-new-factory').click();
  // A bow-tie: top-left, bottom-right, top-right, bottom-left.
  const [tl, tr, br, bl] = await corners(page, RECT);
  await drawPolygon(page, [tl, br, tr, bl]);
  await page.getByTestId('shape-finish').click();
  await expect(page.getByTestId('shape-problem')).toContainText(/crosses itself/);
  await expect(page.getByTestId('shape-save')).toBeDisabled();
  await expect(page.locator('#factory-name')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('shape-bowtie.png') });
  await page.getByTestId('shape-cancel').click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'idle');
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-shapes', '0');
  await page.reload();
  await openMap(page);
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-shapes', '0');
});

test('manual floor settings change the floors; floor filter and unassigned layer', async ({ page }) => {
  await importLinkedWorld(page);
  await openMap(page);
  await createShapedFactory(page, 'Floors Works');
  const panel = page.getByTestId('from-save').first();
  await expect(panel).toHaveAttribute('data-floors', /^\d+$/);
  const autoFloors = Number(await panel.getAttribute('data-floors'));

  await page.getByTestId('floors-manual').click();
  await page.getByTestId('floor-base').fill('-20');
  await page.getByTestId('floor-height').fill('60');
  await page.getByTestId('floor-settings-apply').click();
  // Synthetic heights run from -20 m to 400 m: 60 m floors give 7.
  await expect(panel).toHaveAttribute('data-floors', '7');
  expect(autoFloors).not.toBe(7);

  // Emphasis and rings show on circles, which fade in once zoomed in.
  for (let i = 0; i < 4; i++) await page.getByTestId('map-zoom-in').click();
  await page.getByTestId('floor-chip-1').click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: test.info().outputPath('shape-floor-filter.png') });

  await page.getByTestId('floor-chip-all').click();
  await page.getByTestId('filter-buildings').click();
  await page.getByTestId('unassigned-chip').click();
  await page.keyboard.press('Escape');
  const badge = page.getByTestId('unassigned-count');
  await expect(badge).toHaveAttribute('data-count', /^\d+$/);
  expect(Number(await badge.getAttribute('data-count'))).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: test.info().outputPath('shape-unassigned.png') });

  await page.reload();
  await openMap(page);
  await page.locator('[data-map-pin]').first().click();
  await expect(page.getByTestId('from-save').first()).toHaveAttribute('data-floors', '7');
});

test('export → clear decisions → import restores the shape, overrides and floor settings', async ({ page, context }) => {
  await importLinkedWorld(page);
  await openMap(page);
  await createShapedFactory(page, 'Export Works');
  const members = await fromSaveTotal(page);
  await page.getByTestId('floors-manual').click();
  await page.getByTestId('floor-height').fill('50');
  await page.getByTestId('floor-settings-apply').click();
  for (let i = 0; i < 4; i++) await page.getByTestId('map-zoom-in').click();
  await page.waitForTimeout(700);
  const popup = await popupWith(page, 'popup-exclude');
  await popup.getByTestId('popup-exclude').click();
  await expect.poll(() => fromSaveTotal(page)).toBe(members - 1);
  const floors = await page.getByTestId('from-save').first().getAttribute('data-floors');

  await page.locator('button[title="Worlds"]').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-button').click()]);
  const file = await download.path();
  const json = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
  const dec = json.worlds[0].decisions;
  writeFileSync(test.info().outputPath('export-decisions.json'), JSON.stringify(dec, null, 2));
  const factory = dec.factories.find((f: { name: string }) => f.name === 'Export Works');
  expect(factory.polygon).toHaveLength(4);
  console.log(`exported polygon (world cm): ${JSON.stringify(factory.polygon)}`);

  // Clear the decisions (IndexedDB and localStorage), keep the imported save (OPFS).
  const origin = new URL(page.url()).origin;
  const cdp = await context.newCDPSession(page);
  await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'indexeddb,local_storage' });
  await page.reload();
  await expect(page.getByText('No worlds yet')).toBeVisible();
  page.once('dialog', (d) => void d.accept());
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('import-button').click()]);
  await chooser.setFiles(file);
  await page.getByText(/^Mock save [0-9A-F]+$/).first().click();
  await openMap(page);
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-shapes', '1');
  await page.locator('[data-map-pin]').first().click();
  await expect.poll(() => fromSaveTotal(page)).toBe(members - 1);
  await expect(page.getByTestId('from-save').first()).toHaveAttribute('data-floors', floors!);
  await expect(page.getByTestId('override-row')).toHaveCount(1);
});

// Perf numbers for the handoff. Opt in: SHAPE_PERF=1 pnpm test:e2e map-shapes.
test('large linked snapshot: live preview and membership times in the browser', async ({ page }) => {
  test.skip(!process.env.SHAPE_PERF, 'set SHAPE_PERF=1 to run');
  test.setTimeout(400_000);
  await importLinkedWorld(page, Number(process.env.SHAPE_PERF_N ?? 150_000));
  await openMap(page);
  await page.getByTestId('draw-new-factory').click();
  // About 2k machines on the 150k save, the handoff's factory size (the whole RECT holds ~8.5k).
  const fr = process.env.SHAPE_PERF_BIG ? RECT : ([[0.35, 0.4], [0.54, 0.4], [0.54, 0.59], [0.35, 0.59]] as [number, number][]);
  const pts = await corners(page, fr);
  await drawPolygon(page, pts.slice(0, 3));
  const previewMs: number[] = [];
  // Move the floating corner around: each pause lets the debounced preview run.
  const last = pts[3];
  for (let i = 0; i < 8; i++) {
    await page.mouse.move(last.x - i * 12, last.y - i * 6, { steps: 3 });
    const el = page.getByTestId('shape-live-count');
    await expect(el).toHaveAttribute('data-ms', /\d/, { timeout: 60_000 });
    await page.waitForTimeout(250);
    previewMs.push(Number(await el.getAttribute('data-ms')));
  }
  await page.mouse.click(last.x, last.y);
  await page.getByTestId('shape-finish').click();
  await page.locator('#factory-name').fill('Perf Works');
  await page.getByRole('button', { name: 'Place factory' }).click();
  // The live count may still be for the pointer's last spot; the saved shape is the four corners.
  await expect.poll(() => fromSaveTotal(page), { timeout: 30_000 }).toBeGreaterThan(0);
  const membershipMs: number[] = [Number(await page.getByTestId('from-save').first().getAttribute('data-ms'))];
  // Each floor-settings change reruns membership and floors.
  for (const h of ['40', '60', '80', '100']) {
    await page.getByTestId('floors-manual').click();
    await page.getByTestId('floor-height').fill(h);
    await page.getByTestId('floor-settings-apply').click();
    await page.waitForTimeout(400);
    membershipMs.push(Number(await page.getByTestId('from-save').first().getAttribute('data-ms')));
  }
  const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const count = await fromSaveTotal(page);
  console.log(
    `150k buildables, ${count} members: live preview median ${median(previewMs)} ms (max ${Math.max(...previewMs)}), ` +
      `membership + floors median ${median(membershipMs)} ms (max ${Math.max(...membershipMs)})`,
  );
  await page.getByTestId('filter-buildings').click();
  await page.getByTestId('unassigned-chip').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('unassigned-count')).toHaveAttribute('data-count', /^\d+$/);
});
