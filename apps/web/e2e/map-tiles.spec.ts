import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import tileset from '../src/map/basemap-tiles.json' with { type: 'json' };

// The hi-res base map (src/map/tiles.ts): tiles load over the 2400 px image, only for what's on
// screen, deeper as you zoom. Needs the tiles in public/tiles (`pnpm map:tiles`); skipped without
// them, since CI doesn't build them.

const tilesBuilt = existsSync(fileURLToPath(new URL(`../public/tiles/${tileset.id}/tileset.json`, import.meta.url)));
const SHOTS = process.env.MAP_TILES_SHOTS;

test.use({ viewport: { width: 1280, height: 800 } });

function trackTiles(page: Page): { levels: () => Map<number, number>; all: string[] } {
  const all: string[] = [];
  page.on('request', (r) => {
    const m = new URL(r.url()).pathname.match(new RegExp(`^/tiles/${tileset.id}/(\\d+)/\\d+/\\d+\\.webp$`));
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
