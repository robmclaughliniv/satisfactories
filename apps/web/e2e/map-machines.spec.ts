import { Buffer } from 'node:buffer';
import { expect, test, type Page } from '@playwright/test';

// Phase 2.1 Track 2: the machine layer on the real map screen, for a world linked to a save.
// The save is the simulated import (`?mockImport=auto`, local hosts only): it writes a synthetic
// snapshot (about 800 buildables) and links a new world to it.

const VIEWPORT = { width: 1280, height: 800 };
test.use({ viewport: VIEWPORT });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
  });
});

function fakeSave(seed: number, size = 4096) {
  const buffer = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buffer[i] = (i * 31 + seed * 7) & 0xff;
  return { name: `Machines_${seed}.sav`, mimeType: 'application/octet-stream', buffer };
}

async function importLinkedWorld(page: Page, buildables?: number) {
  await page.goto(buildables ? `/?mockImport=auto&mockBuildables=${buildables}` : '/?mockImport=auto');
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles(fakeSave(7));
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'imported', { timeout: 180_000 });
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();
  // Select the new world (opens its map).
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

/** Move over the map until the cursor turns into a pointer (a machine dot is under it). */
async function findMachine(page: Page): Promise<{ x: number; y: number } | null> {
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  const step = 6;
  for (let y = box.y + 40; y < box.y + box.height - 40; y += step) {
    for (let x = box.x + 40; x < box.x + box.width - 80; x += step) {
      await page.mouse.move(x, y);
      const cursor = await page.locator('.maplibregl-canvas').evaluate((c) => (c as HTMLElement).style.cursor);
      if (cursor === 'pointer') return { x, y };
    }
  }
  return null;
}

test('a linked world with no factories shows its machines; chips toggle them; a click opens the popup', async ({ page }) => {
  await importLinkedWorld(page);
  const canvas = await openMap(page);

  const points = Number(await canvas.getAttribute('data-machine-points'));
  expect(points).toBeGreaterThan(100);
  console.log(
    `map screen → machines visible: ${await canvas.getAttribute('data-machine-ready-ms')} ms ` +
      `(${points} points, query ${await canvas.getAttribute('data-machine-query-ms')} ms, build ${await canvas.getAttribute('data-machine-build-ms')} ms)`,
  );

  // The empty-world card is not shown for a linked world; the map is.
  await expect(page.getByText('Drop your first factory on the map')).toHaveCount(0);

  // Default chips: production, extractors, generators, stations on; storage, logistics, power off.
  for (const c of ['production', 'extractor', 'generator', 'station'])
    await expect(page.getByTestId(`machine-chip-${c}`)).toHaveAttribute('aria-pressed', 'true');
  for (const c of ['storage', 'logistics', 'power'])
    await expect(page.getByTestId(`machine-chip-${c}`)).toHaveAttribute('aria-pressed', 'false');

  // Zoom in to circles (they fade in from ~1.7×) and click one. Each + press is ×1.4.
  for (let i = 0; i < 3; i++) await page.getByTestId('map-zoom-in').click();
  await page.waitForTimeout(600);
  const hit = await findMachine(page);
  expect(hit, 'a machine dot under the cursor at 2.7×').not.toBeNull();
  await page.mouse.click(hit!.x, hit!.y);
  const popup = page.getByTestId('machine-popup');
  await expect(popup).toBeVisible();
  await expect(popup).toContainText('Height');
  await expect(popup.locator('code')).toHaveText(/\S+/);

  // Turning storage on (in the Buildings dropdown) keeps the toggle across a trip to another
  // screen and back.
  await page.getByTestId('filter-buildings').click();
  await expect(page.getByTestId('filter-buildings-panel')).toBeVisible();
  await page.getByTestId('machine-chip-storage').click();
  await expect(page.getByTestId('machine-chip-storage')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTitle('Worlds', { exact: true }).click();
  await openMap(page);
  await expect(page.getByTestId('machine-chip-storage')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('filter-buildings')).toContainText('5 of 7');

  await page.screenshot({ path: test.info().outputPath('map-machines-overview.png') });
});

test('a world without a save shows no machine chips and the map as before', async ({ page }) => {
  await page.goto('/');
  await page.getByText('Load sample world').first().click();
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-map-image', 'loaded');
  await expect(page.locator('[data-map-pin]')).toHaveCount(6);
  await expect(page.getByTestId('machine-chip-production')).toHaveCount(0);
  await expect(page.getByTestId('filter-buildings')).toHaveCount(0);
  await expect(page.getByTestId('map-canvas')).not.toHaveAttribute('data-machines', /.+/);
});

// Perf numbers for the handoff. Opt in: MACHINE_PERF=1 pnpm test:e2e map-machines.
// Headless Chromium renders WebGL in software, so frame rates here are a floor, not an M5 number.
test('large linked snapshot: map screen → machines visible, and frame rate panning and zooming', async ({ page }) => {
  test.skip(!process.env.MACHINE_PERF, 'set MACHINE_PERF=1 to run');
  test.setTimeout(300_000);
  await importLinkedWorld(page, 100_000);
  let canvas = await openMap(page);
  const report = async (label: string) =>
    console.log(
      `${label}: map screen → machines visible ${await canvas.getAttribute('data-machine-ready-ms')} ms, ` +
        `${await canvas.getAttribute('data-machine-points')} points, build ${await canvas.getAttribute('data-machine-build-ms')} ms ` +
        `(${await canvas.getAttribute('data-machine-timings')}; map image loaded ${await canvas.getAttribute('data-image-ms')} ms)`,
    );
  await report('first open (worker cold)');
  // Open it again from another screen: the worker is warm, as on a normal second visit.
  for (let i = 0; i < 3; i++) {
    await page.getByTitle('Worlds', { exact: true }).click();
    canvas = await openMap(page);
    await report(`reopen ${i + 1}`);
  }

  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const fps = async (label: string) => {
    const counting = page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let frames = 0;
          const t0 = performance.now();
          const tick = () => {
            frames++;
            if (performance.now() - t0 < 3_000) requestAnimationFrame(tick);
            else resolve((frames * 1000) / (performance.now() - t0));
          };
          requestAnimationFrame(tick);
        }),
    );
    for (let k = 0; k < 4; k++) {
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + 200, cy + 120, { steps: 20 });
      await page.mouse.move(cx, cy, { steps: 20 });
      await page.mouse.up();
      await page.mouse.wheel(0, k % 2 ? 300 : -300);
    }
    console.log(`${label}: ${(await counting).toFixed(1)} fps`);
  };
  await fps('fit zoom (heatmap)');
  for (let i = 0; i < 6; i++) await page.getByTestId('map-zoom-in').click();
  await page.waitForTimeout(500);
  await fps('zoomed in (circles)');
  await page.screenshot({ path: test.info().outputPath('map-machines-large-zoomed.png') });
});
