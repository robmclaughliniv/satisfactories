import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import config from '../src/map/basemap-tiles.json' with { type: 'json' };

// The hi-res base maps (src/map/tiles.ts): tiles load over the 2400 px image, only for what's on
// screen, deeper as you zoom; the Base map dropdown switches between them. Needs the tiles in
// public/tiles (`pnpm map:tiles`); skipped without them, since CI doesn't build them.

const tileset = config.tilesets.find((t) => t.id === config.default) ?? config.tilesets[0];
const built = (id: string) => existsSync(fileURLToPath(new URL(`../public/tiles/${id}/tileset.json`, import.meta.url)));
const tilesBuilt = built(tileset.id);
const SHOTS = process.env.MAP_TILES_SHOTS;

test.use({ viewport: { width: 1280, height: 800 } });

function trackTiles(page: Page, id = tileset.id): { levels: () => Map<number, number>; all: string[] } {
  const all: string[] = [];
  page.on('request', (r) => {
    const m = new URL(r.url()).pathname.match(new RegExp(`^/tiles/${id}/(\\d+)/\\d+/\\d+\\.webp$`));
    if (m) all.push(new URL(r.url()).pathname);
  });
  return {
    all,
    levels: () => {
      const counts = new Map<number, number>();
      for (const p of all) {
        const z = Number(p.split('/')[3]);
        counts.set(z, (counts.get(z) ?? 0) + 1);
      }
      return counts;
    },
  };
}

test('hi-res tiles paint over the image and only on-screen tiles load', async ({ page }) => {
  test.skip(!tilesBuilt, 'run `pnpm map:tiles` first');
  const tiles = trackTiles(page);
  await page.goto('/');
  await page.getByText('Load sample world').first().click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-map-image', 'loaded');
  await expect(canvas).toHaveAttribute('data-map-tiles', 'loaded', { timeout: 30_000 });
  await expect(page.getByTestId('map-attribution')).toContainText('Coffee Stain');
  await page.waitForLoadState('networkidle');
  const atFit = new Map(tiles.levels());
  // At fit the whole map is a handful of low-level tiles, nothing deep.
  expect(Math.max(...atFit.keys())).toBeLessThanOrEqual(3);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/tiles-fit.png` });

  // Zoom all the way in (1000%) on the middle of the map.
  for (let i = 0; i < 8; i++) await page.getByTestId('map-zoom-in').click();
  await expect(page.getByTestId('map-zoom-level')).toHaveText('1000%');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
  const deep = tiles.levels();
  const deepest = Math.max(...deep.keys());
  expect(deepest).toBeGreaterThanOrEqual(5);
  // Only what's on screen: a 1280 × 800 view at the deepest level needs a few dozen tiles, not the
  // 2^level × 2^level of the whole level.
  const deepCount = deep.get(deepest) ?? 0;
  expect(deepCount).toBeGreaterThan(0);
  expect(deepCount).toBeLessThan(80);
  console.log(`tile requests by level: ${JSON.stringify(Object.fromEntries([...deep].sort((a, b) => a[0] - b[0])))}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/tiles-1000.png` });
});

test('the Base map dropdown switches the art and remembers the pick', async ({ page }) => {
  const other = config.tilesets.find((t) => t.id !== tileset.id && built(t.id));
  test.skip(!tilesBuilt || !other, 'run `pnpm map:tiles` first');
  const before = trackTiles(page);
  const after = trackTiles(page, other!.id);
  await page.goto('/');
  await page.getByText('Load sample world').first().click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-basemap', tileset.id);
  await expect(canvas).toHaveAttribute('data-map-tiles', 'loaded', { timeout: 30_000 });
  await expect(page.getByTestId('filter-basemap')).toContainText(tileset.label);
  for (let i = 0; i < 6; i++) await page.getByTestId('map-zoom-in').click();
  await page.waitForLoadState('networkidle');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/basemap-${tileset.id}.png` });
  const beforeCount = before.all.length;

  await page.getByTestId('filter-basemap').click();
  await page.getByTestId(`basemap-option-${other!.id}`).click();
  await expect(canvas).toHaveAttribute('data-basemap', other!.id);
  await expect(canvas).toHaveAttribute('data-map-tiles', 'loaded', { timeout: 30_000 });
  await expect(page.getByTestId('filter-basemap')).toContainText(other!.label);
  await expect(page.getByTestId('map-attribution')).toHaveText(other!.attribution);
  await page.waitForLoadState('networkidle');
  expect(after.all.length).toBeGreaterThan(0);
  // The hidden base map loads nothing more.
  expect(before.all.length).toBe(beforeCount);
  if (SHOTS) {
    await page.keyboard.press('Escape');
    await page.screenshot({ path: `${SHOTS}/basemap-${other!.id}.png` });
  }

  // Remembered across a reload (the world stays loaded too).
  await page.reload();
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-basemap', other!.id);
  await expect(page.getByTestId('filter-basemap')).toContainText(other!.label);
});

test('the zoom cap follows the base map: 4000% on the 32k art, back to 1000% on the Game map', async ({ page }) => {
  const sharp = config.tilesets.find((t) => t.id !== tileset.id && (t.sourcePx ?? 0) >= 32768 && built(t.id));
  test.skip(!tilesBuilt || !sharp, 'run `pnpm map:tiles` first');
  await page.goto('/');
  await page.getByText('Load sample world').first().click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-max-zoom', '1000');
  await page.getByTestId('filter-basemap').click();
  await page.getByTestId(`basemap-option-${sharp!.id}`).click();
  await page.keyboard.press('Escape');
  await expect(canvas).toHaveAttribute('data-max-zoom', '4000');
  for (let i = 0; i < 12; i++) await page.getByTestId('map-zoom-in').click();
  await expect(page.getByTestId('map-zoom-level')).toHaveText('4000%');
  await expect(canvas).toHaveAttribute('data-map-tiles', 'loaded', { timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/zoom-4000-${sharp!.id}.png` });

  // Back on the Game map the view eases out to its 1000% cap.
  await page.getByTestId('filter-basemap').click();
  await page.getByTestId(`basemap-option-${tileset.id}`).click();
  await page.keyboard.press('Escape');
  await expect(canvas).toHaveAttribute('data-max-zoom', '1000');
  await expect(page.getByTestId('map-zoom-level')).toHaveText('1000%');
});
