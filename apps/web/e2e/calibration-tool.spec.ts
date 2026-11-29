import { expect, test, type Page } from '@playwright/test';

// Phase 2.1 Track 1a: the hidden `?debug=calibration` tool. Uses the synthetic snapshot from the
// snapshot debug panel (it has resource nodes and production buildings, no map markers).

async function writeSynthetic(page: Page) {
  await page.goto('/?debug=snapshot');
  await expect(page.getByTestId('status-open-world')).toHaveText('debug-synthetic');
  await page.getByTestId('write-small').click();
  await expect(page.getByTestId('count-buildable')).toHaveText('5,000', { timeout: 60_000 });
}

/** Click the canvas at a fraction of its size. */
async function clickCanvas(page: Page, fx: number, fy: number) {
  const box = (await page.getByTestId('calibration-canvas').boundingBox())!;
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
}

async function addManualPoint(page: Page, fx: number, fy: number, x: number, y: number, label: string) {
  await page.getByTestId('calibration-add').click();
  await clickCanvas(page, fx, fy);
  await page.getByLabel('World x (cm)').fill(String(x));
  await page.getByLabel('World y (cm)').fill(String(y));
  await page.getByLabel('Label').fill(label);
  await page.getByTestId('calibration-manual-add').click();
}

test('loads a snapshot, fits from control points, exports valid JSON, and keeps points over a reload', async ({ page }) => {
  await writeSynthetic(page);
  await page.goto('/?debug=calibration');
  await expect(page.getByTestId('calibration-tool')).toBeVisible();
  await expect(page.getByTestId('calibration-snapshot')).toContainText('objects in', { timeout: 30_000 });
  // The dropdown names the world by its session name, not its save identifier.
  await expect(page.getByLabel('World').locator('option:checked')).toHaveText('Synthetic');
  // The synthetic generator scatters points over the wiki bounds, so nothing lands off the image.
  await expect(page.getByTestId('calibration-outside')).toContainText('0.0%');
  await expect(page.getByTestId('calibration-state')).toContainText('wiki bounds');
  await expect(page.getByTestId('calibration-export')).toBeDisabled();

  // Point 1 from the object search (step 2 of the flow), points 2 to 4 by manual entry.
  await page.getByTestId('calibration-add').click();
  await clickCanvas(page, 0.3, 0.3);
  await page.getByLabel('Search snapshot objects').fill('pure');
  await page.locator('[data-testid="calibration-tool"] ul button').first().click();
  await expect(page.getByTestId('calibration-points').locator('tr')).toHaveCount(1);

  await addManualPoint(page, 0.7, 0.3, 200_000, -200_000, 'NE');
  await addManualPoint(page, 0.5, 0.75, 50_000, 250_000, 'S');
  await expect(page.getByTestId('calibration-state')).toContainText('fitted from 3 points');
  await addManualPoint(page, 0.25, 0.7, -250_000, 200_000, 'SW');
  await expect(page.getByTestId('calibration-state')).toContainText('fitted from 4 points');
  await expect(page.getByTestId('calibration-rms')).toContainText('px');

  const json = JSON.parse((await page.getByTestId('calibration-json').textContent()) ?? '{}');
  expect(Object.keys(json)).toEqual(['imageId', 'imageWidth', 'imageHeight', 'affine', 'controlPoints', 'residualPx']);
  expect(json.imageId).toBe('base-2400');
  expect(json.affine).toHaveLength(6);
  expect(json.controlPoints).toHaveLength(4);
  expect(json.controlPoints[1]).toMatchObject({ world: { x: 200_000, y: -200_000 }, label: 'NE' });
  expect(typeof json.residualPx).toBe('number');

  const download = page.waitForEvent('download');
  await page.getByTestId('calibration-export').click();
  expect((await download).suggestedFilename()).toBe('map-base-2400.json');

  await page.reload();
  await expect(page.getByTestId('calibration-state')).toContainText('fitted from 4 points');

  // Removing a point refits; dropping below 3 falls back to the wiki bounds.
  await page.getByLabel('Remove point 4').click();
  await page.getByLabel('Remove point 3').click();
  await expect(page.getByTestId('calibration-state')).toContainText('wiki bounds (2 of 3 control points)');
  await expect(page.getByTestId('calibration-export')).toBeDisabled();
});

test('with no imported save, manual world coordinates still make a calibration, and collinear points are refused', async ({ page }) => {
  await page.goto('/?debug=calibration');
  await expect(page.getByTestId('calibration-snapshot')).toContainText('No snapshot');
  // The canvas is wider than tall, so its left edge is margin beside the square image: refused.
  await page.getByTestId('calibration-add').click();
  await clickCanvas(page, 0.01, 0.5);
  await expect(page.getByTestId('calibration-message')).toContainText('off the map image');
  await expect(page.getByLabel('World x (cm)')).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await addManualPoint(page, 0.2, 0.2, 0, 0, 'a');
  await addManualPoint(page, 0.4, 0.4, 100_000, 100_000, 'b');
  await addManualPoint(page, 0.6, 0.6, 200_000, 200_000, 'c');
  await expect(page.getByTestId('calibration-state')).toContainText('collinear');
  await addManualPoint(page, 0.6, 0.2, 200_000, 0, 'd');
  await expect(page.getByTestId('calibration-state')).toContainText('fitted from 4 points');
});
