import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

// Resource nodes on the map, from a real save through the real worker: every node gets a dot,
// the Nodes dropdown starts off and filters them, a node click says what it holds, and an extractor's popup
// names its resource and purity. Another-1-2 by default (`pnpm fixtures:fetch`); set
// RESOURCE_NODES_SAVE to try another .sav. Skipped when the file isn't there.

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = process.env.SATISFACTORIES_FIXTURES_DIR ?? resolve(here, '../../../fixtures');
const SAVE_PATH = process.env.RESOURCE_NODES_SAVE ?? join(FIXTURES, 'Another-1-2.sav');

test.skip(!existsSync(SAVE_PATH), `${SAVE_PATH} not downloaded: run pnpm fixtures:fetch`);
test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
  });
});

/** Move over the map until the cursor turns into a pointer. */
async function findPointer(page: Page, from = 0): Promise<{ x: number; y: number } | null> {
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  const step = 5;
  let n = 0;
  for (let y = box.y + 40; y < box.y + box.height - 40; y += step) {
    for (let x = box.x + 40; x < box.x + box.width - 80; x += step) {
      if (n++ < from) continue;
      await page.mouse.move(x, y);
      const cursor = await page.locator('.maplibregl-canvas').evaluate((c) => (c as HTMLElement).style.cursor);
      if (cursor === 'pointer') return { x, y };
    }
  }
  return null;
}

test('resource node dots, the Nodes filter, and resource and purity in extractor popups', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/');
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles({ name: basename(SAVE_PATH), mimeType: 'application/octet-stream', buffer: readFileSync(SAVE_PATH) });
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'imported', { timeout: 180_000 });
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();
  await page.getByTestId('world-save-line').first().click();
  const nav = page.getByTitle('Map', { exact: true });
  if ((await nav.getAttribute('aria-current')) !== 'page') await nav.click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-machines', 'ready', { timeout: 60_000 });

  // Nodes start off; All makes every node, well satellite and geyser a dot.
  await expect(page.getByTestId('filter-nodes')).toContainText('Off');
  await expect(canvas).toHaveAttribute('data-resource-nodes', '0');
  await page.getByTestId('filter-nodes').click();
  await page.getByTestId('nodes-all').click();
  await page.keyboard.press('Escape');
  await expect(canvas).toHaveAttribute('data-resource-nodes', '608', { timeout: 30_000 });
  await expect(page.getByTestId('filter-nodes')).toContainText('All');
  await page.screenshot({ path: test.info().outputPath('nodes-all.png') });

  // Filter: one resource, then pure only.
  await page.getByTestId('filter-nodes').click();
  await page.getByTestId('nodes-none').click();
  await expect(canvas).toHaveAttribute('data-resource-nodes', '0');
  await page.getByTestId('node-chip-Desc_OreIron_C').click();
  const iron = Number(await canvas.getAttribute('data-resource-nodes'));
  expect(iron).toBeGreaterThan(0);
  await page.getByTestId('node-purity-impure').click();
  await page.getByTestId('node-purity-normal').click();
  const pureIron = Number(await canvas.getAttribute('data-resource-nodes'));
  expect(pureIron).toBeGreaterThan(0);
  expect(pureIron).toBeLessThan(iron);
  await expect(page.getByTestId('filter-nodes')).toContainText('Iron Ore');
  console.log(`[nodes] iron ${iron}, pure iron ${pureIron}`);
  await page.getByTestId('node-purity-impure').click();
  await page.getByTestId('node-purity-normal').click();
  await page.getByTestId('nodes-all').click();
  await page.keyboard.press('Escape');
  await expect(canvas).toHaveAttribute('data-resource-nodes', '608');

  // A node click: hide the building dots so only nodes answer the pointer.
  await page.getByTestId('filter-buildings').click();
  await page.getByTestId('buildings-none').click();
  await page.keyboard.press('Escape');
  await page.mouse.click(5, 5);
  const nodeHit = await findPointer(page);
  expect(nodeHit, 'a node dot under the cursor').not.toBeNull();
  await page.mouse.click(nodeHit!.x, nodeHit!.y);
  const nodePopup = page.getByTestId('resource-node-popup');
  await expect(nodePopup).toBeVisible();
  await expect(nodePopup).toContainText('Purity:');
  console.log(`[nodes] node popup: ${(await nodePopup.innerText()).replace(/\n/g, ' | ')}`);
  await page.screenshot({ path: test.info().outputPath('node-popup.png') });
  await page.locator('.maplibregl-popup-close-button').first().click();

  // An extractor click: nodes off, only extractor dots, zoomed in to circles.
  await page.getByTestId('filter-nodes').click();
  await page.getByTestId('nodes-none').click();
  await page.keyboard.press('Escape');
  await page.getByTestId('filter-buildings').click();
  await page.getByTestId('machine-chip-extractor').click();
  await page.keyboard.press('Escape');
  for (let i = 0; i < 5; i++) await page.getByTestId('map-zoom-in').click();
  await page.waitForTimeout(800);
  let found = false;
  let from = 0;
  for (let tries = 0; tries < 12 && !found; tries++) {
    const hit = await findPointer(page, from);
    if (!hit) break;
    await page.mouse.click(hit.x, hit.y);
    const popup = page.getByTestId('machine-popup');
    await expect(popup).toBeVisible();
    const text = await popup.innerText();
    console.log(`[nodes] extractor popup: ${text.replace(/\n/g, ' | ')}`);
    if (text.includes('Resource')) found = true;
    else {
      await page.locator('.maplibregl-popup-close-button').first().click();
      from += 400;
    }
  }
  expect(found, 'an extractor popup with a Resource row').toBe(true);
  await page.screenshot({ path: test.info().outputPath('extractor-popup.png') });
});
