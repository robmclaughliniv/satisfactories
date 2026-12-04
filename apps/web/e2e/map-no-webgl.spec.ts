import { expect, test } from '@playwright/test';

// A browser with no WebGL2 (hardware acceleration off, old GPU, blocklisted driver): MapLibre's Map
// constructor throws. The map area must say so, not blank the whole app.

test.use({ viewport: { width: 1280, height: 800 } });

test('no WebGL2: the map shows a message and the rest of the app still works', async ({ page }) => {
  // Same as a browser that can't make a WebGL2 context: getContext('webgl2') returns null.
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      if (type === 'webgl2') return null;
      return (original as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof original;
  });
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/');
  await page.getByText('Load sample world').first().click();

  const message = page.getByTestId('map-unavailable');
  await expect(message).toBeVisible();
  await expect(message).toHaveAttribute('data-reason', 'webgl');
  await expect(message).toContainText('The map needs WebGL2');
  await expect(message).toContainText('hardware acceleration');
  await expect(page.getByTestId('map-canvas')).toHaveCount(0);

  // The rest of the app is still there: the nav rail works and another screen renders.
  await page.getByTitle('Factories', { exact: true }).click();
  await expect(page.getByTestId('map-unavailable')).toHaveCount(0);
  await expect(page.getByTitle('Map', { exact: true })).toBeVisible();

  // Back on the map, the message comes back rather than a blank page; Try again re-tries and
  // (with WebGL2 still missing) lands on the same message.
  await page.getByTitle('Map', { exact: true }).click();
  await expect(page.getByTestId('map-unavailable')).toBeVisible();
  await page.getByTestId('map-retry').click();
  await expect(page.getByTestId('map-unavailable')).toHaveAttribute('data-reason', 'webgl');

  // Caught by the boundary, so nothing reached the page as an uncaught error.
  expect(pageErrors).toEqual([]);
});
