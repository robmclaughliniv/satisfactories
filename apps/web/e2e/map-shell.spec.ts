import { expect, test, type Page } from '@playwright/test';
import northernStretch from '../src/data/templates/northern-stretch.json' with { type: 'json' };

// Phase 2.1 Track 1b: the MapLibre map shell. Pins are stored as percent (D-P2a) and converted at
// render time; at fit zoom they must land where the old DOM map put them.

const VIEWPORT = { width: 1280, height: 800 };

async function openSampleWorld(page: Page) {
  await page.goto('/');
  await page.getByText('Load sample world').first().click();
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-map-image', 'loaded');
  await expect(page.locator('[data-map-pin]')).toHaveCount(northernStretch.factories.length);
}

async function pinCentres(page: Page): Promise<Record<string, { x: number; y: number }>> {
  return page.$$eval('[data-map-pin]', (els) =>
    Object.fromEntries(
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return [e.getAttribute('data-pin-id'), { x: r.x + r.width / 2, y: r.y + r.height / 2 }];
      }),
    ),
  );
}

/** The old map: a square of side min(w, h) centred in the map area, pins at `left/top: x%/y%` of it. */
async function oldPinCentres(page: Page): Promise<{ x: number; y: number }[]> {
  const box = await page.getByTestId('map-canvas').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, base: Math.min(r.width, r.height) };
  });
  return northernStretch.factories.map((f) => ({
    x: box.cx + (f.x / 100 - 0.5) * box.base,
    y: box.cy + (f.y / 100 - 0.5) * box.base,
  }));
}

test.use({ viewport: VIEWPORT });

test('sample world: six pins sit where the old percent math put them (±2 px), with no remote requests', async ({
  page,
}) => {
  // The map must fetch nothing remote (no tiles, style or glyphs). The app's Google Fonts link in
  // index.html predates the map and is not part of this check.
  const APP_FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;
  const remote: string[] = [];
  page.on('request', (r) => {
    const url = r.url();
    if (!url.startsWith('http://localhost:') && !url.startsWith('data:') && !url.startsWith('blob:') && !APP_FONTS.test(url))
      remote.push(url);
  });

  await openSampleWorld(page);
  const got = Object.values(await pinCentres(page));
  const want = await oldPinCentres(page);
  // Match each expected position to its nearest pin, so the test does not depend on pin ids.
  for (const w of want) {
    const d = Math.min(...got.map((g) => Math.hypot(g.x - w.x, g.y - w.y)));
    expect(d, `pin near ${w.x.toFixed(1)}, ${w.y.toFixed(1)}`).toBeLessThanOrEqual(2);
  }
  expect(remote).toEqual([]);
});

test('drag a pin, reload, and it stays where it was dropped', async ({ page }) => {
  await openSampleWorld(page);
  const pin = page.locator('[data-map-pin]').first();
  const id = await pin.getAttribute('data-pin-id');
  const before = (await pinCentres(page))[id!];

  await page.mouse.move(before.x, before.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(before.x + i * 8, before.y + i * 5);
  await page.mouse.up();

  const dropped = (await pinCentres(page))[id!];
  expect(Math.abs(dropped.x - (before.x + 80))).toBeLessThanOrEqual(2);
  expect(Math.abs(dropped.y - (before.y + 50))).toBeLessThanOrEqual(2);

  // The world write is debounced; give it a moment, then reload into the same map.
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-map-image', 'loaded');
  const after = (await pinCentres(page))[id!];
  // movePin rounds to whole percent, so allow half a percent of the map side.
  const side = await page.getByTestId('map-canvas').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return Math.min(r.width, r.height);
  });
  expect(Math.abs(after.x - dropped.x)).toBeLessThanOrEqual(side * 0.005 + 1);
  expect(Math.abs(after.y - dropped.y)).toBeLessThanOrEqual(side * 0.005 + 1);
  expect(Math.abs(after.x - before.x)).toBeGreaterThan(40);
});

test('offline: load online, go offline, reload, and the map still renders', async ({ page, context }) => {
  await openSampleWorld(page);
  // The service worker claims the page on first load and the map image is fetched through it.
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 30_000 });
  await page.waitForFunction(async () => (await caches.match('/assets/map.jpg')) != null, null, { timeout: 30_000 });

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-map-image', 'loaded', { timeout: 30_000 });
  await expect(page.locator('[data-map-pin]')).toHaveCount(northernStretch.factories.length);
  await context.setOffline(false);
});
