import { expect, test } from '@playwright/test';

// Phase 2.1 Track 1c: the machine layer against a synthetic snapshot, in the debug preview.
test('synthetic snapshot: machines render and a click opens the popup', async ({ page }) => {
  await page.goto('/?debug=snapshot');
  await expect(page.getByTestId('status-open-world')).toHaveText('debug-synthetic');
  await page.getByTestId('write-small').click();
  await expect(page.getByTestId('count-buildable')).toHaveText('5,000', { timeout: 60_000 });

  await page.getByTestId('machine-preview-open').click();
  const stats = page.getByTestId('machine-stats');
  await expect(stats).toContainText('first render', { timeout: 30_000 });
  const points = Number(await stats.getAttribute('data-points'));
  expect(points).toBeGreaterThan(1_000);
  console.log(`machine layer: ${await stats.textContent()}`);

  // Turning storage on loads it once and adds its points.
  await page.getByTestId('machine-toggle-storage').check();
  await expect.poll(async () => Number(await stats.getAttribute('data-points'))).toBeGreaterThan(points);

  await page.getByTestId('machine-zoom-to').click();
  const map = page.getByTestId('machine-preview-map');
  await page.waitForTimeout(500); // let the circle layer fade in at the new zoom
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const popup = page.getByTestId('machine-popup');
  await expect(popup).toBeVisible();
  await expect(popup).toContainText('Height');
  await expect(popup.locator('code')).toHaveText(/\S+/);
});

// Perf numbers for the handoff (20k+ dots). Opt in: MACHINE_PERF=1 pnpm test:e2e machine-layer.
// Headless Chromium renders WebGL in software, so frame rates here are a floor, not an M5 number.
test('large synthetic snapshot: load time and frame rate while panning and zooming', async ({ page }) => {
  test.skip(!process.env.MACHINE_PERF, 'set MACHINE_PERF=1 to run');
  test.setTimeout(240_000);
  await page.goto('/?debug=snapshot');
  await expect(page.getByTestId('status-open-world')).toHaveText('debug-synthetic');
  await page.getByTestId('write-large').click();
  await expect(page.getByTestId('count-buildable')).toHaveText('150,000', { timeout: 180_000 });

  await page.getByTestId('points-query').click();
  await expect(page.getByTestId('query-result')).toContainText('"runs"', { timeout: 60_000 });
  console.log(`points query alone: ${JSON.stringify(JSON.parse((await page.getByTestId('query-result').textContent()) ?? '{}').runs)}`);

  await page.getByTestId('machine-preview-open').click();
  const stats = page.getByTestId('machine-stats');
  await expect(stats).toContainText('first render', { timeout: 60_000 });
  console.log(`default categories: ${await stats.textContent()}`);

  const box = (await page.getByTestId('machine-preview-map').boundingBox())!;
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
      await page.mouse.wheel(0, k % 2 ? 400 : -400);
    }
    console.log(`${label}: ${(await counting).toFixed(1)} fps`);
  };
  await fps('zoomed out (heatmap)');
  await page.getByTestId('machine-zoom-to').click();
  await fps('zoomed in (circles)');
});
