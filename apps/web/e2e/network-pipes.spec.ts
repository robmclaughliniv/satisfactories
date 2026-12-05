import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { expect, test } from '@playwright/test';

// The Pipes switch in the Networks dropdown, from a real save through the real worker: pipes load
// only when the switch turns on, draw colored by fluid, and clear when it turns off. Set PIPES_SAVE
// to a .sav with pipelines (no fixture save in the repo has many); skipped when it isn't set.

const SAVE_PATH = process.env.PIPES_SAVE ?? '';

test.skip(!SAVE_PATH || !existsSync(SAVE_PATH), 'set PIPES_SAVE to a .sav with pipelines');
test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
  });
});

test('Pipes switch draws the pipe network and Belt/Pipe links switches are offered', async ({ page }) => {
  test.setTimeout(400_000);
  await page.goto('/');
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles({ name: basename(SAVE_PATH), mimeType: 'application/octet-stream', buffer: readFileSync(SAVE_PATH) });
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'imported', { timeout: 300_000 });
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();
  await page.getByTestId('world-save-line').first().click();
  const nav = page.getByTitle('Map', { exact: true });
  if ((await nav.getAttribute('aria-current')) !== 'page') await nav.click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-machines', 'ready', { timeout: 60_000 });

  await page.getByTestId('filter-networks').click();
  await expect(page.getByTestId('line-links-chip-belt')).toBeVisible();
  await expect(page.getByTestId('line-links-chip-pipe')).toBeVisible();
  await page.getByTestId('network-chip-pipe').click();
  await expect(canvas).toHaveAttribute('data-network-pipes', /^[1-9]\d*$/, { timeout: 60_000 });
  await page.screenshot({ path: test.info().outputPath('networks-dropdown.png') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: test.info().outputPath('pipes-on.png') });
  // Closer in, where the pipes are thick on the ground.
  const at = { x: Number(process.env.PIPES_ZOOM_X ?? 610), y: Number(process.env.PIPES_ZOOM_Y ?? 620) };
  await page.mouse.move(at.x, at.y);
  for (let i = 0; i < 8; i++) {
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(2000);
  await page.screenshot({ path: test.info().outputPath('pipes-zoomed.png') });

  await page.getByTestId('filter-networks').click();
  await page.getByTestId('network-chip-pipe').click();
  await expect(canvas).toHaveAttribute('data-network-pipes', '0');
});
