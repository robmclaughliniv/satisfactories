import { Buffer } from 'node:buffer';
import { expect, test, type Page } from '@playwright/test';

// Phase 6.1: header Undo/Redo and the keyboard shortcuts, against the mock import (`?mockImport=auto`).
// Written without a browser to run it in; see the PR notes.

test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
});

function fakeSave(size = 4096) {
  const buffer = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buffer[i] = (i * 31 + 77) & 0xff;
  return { name: 'Undo_1.sav', mimeType: 'application/octet-stream', buffer };
}

async function setUp(page: Page) {
  await page.goto('/?mockImport=auto&mockFactories=1');
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles(fakeSave());
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'imported', { timeout: 180_000 });
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();
  await page.getByText(/^Mock save [0-9A-F]+$/).first().click();

  const nav = page.getByTitle('Map', { exact: true });
  if ((await nav.getAttribute('aria-current')) !== 'page') await nav.click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-map-image', 'loaded');
  await expect(canvas).toHaveAttribute('data-machines', 'ready', { timeout: 30_000 });

  const box = (await canvas.boundingBox())!;
  await page.getByTestId('draw-new-factory').click();
  for (const [fx, fy] of [
    [0.2, 0.25],
    [0.62, 0.25],
    [0.62, 0.8],
    [0.2, 0.8],
  ] as const) {
    const p = { x: box.x + box.width * fx, y: box.y + box.height * fy };
    await page.mouse.move(p.x, p.y, { steps: 4 });
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(120);
  }
  await page.getByTestId('shape-finish').click();
  await page.locator('#factory-name').fill('Undo Works');
  await page.getByRole('button', { name: 'Place factory' }).click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'idle');

  const section = page.getByTestId('lines-section');
  await expect(section).toHaveAttribute('data-confirmed', '0', { timeout: 30_000 });
  return section;
}

test('undo and redo a confirmed line from the header and the keyboard', async ({ page }) => {
  test.setTimeout(240_000);
  const section = await setUp(page);

  await page.getByTestId('line-list').getByTestId('line-row').filter({ hasText: '4 × Smelter' }).first().getByTestId('line-confirm').click();
  await page.getByTestId('confirm-line-submit').click();
  await expect(page.getByTestId('confirm-line-modal')).toHaveCount(0);
  await expect(section).toHaveAttribute('data-confirmed', '1');

  const undo = page.getByTestId('undo-button');
  const redo = page.getByTestId('redo-button');
  await expect(undo).toHaveAttribute('title', /^Undo Confirm line/);
  await expect(redo).toBeDisabled();

  await undo.click();
  await expect(section).toHaveAttribute('data-confirmed', '0');
  await expect(page.getByTestId('undo-message')).toHaveText('Undid: Confirm line');
  await expect(redo).toBeEnabled();

  await redo.click();
  await expect(section).toHaveAttribute('data-confirmed', '1');

  // Keyboard: Ctrl+Z on the page undoes; Ctrl+Y redoes.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  await expect(section).toHaveAttribute('data-confirmed', '0');
  await page.keyboard.press('Control+y');
  await expect(section).toHaveAttribute('data-confirmed', '1');

  // History is per tab: after a reload there is nothing to undo.
  await page.reload();
  await expect(page.getByTestId('undo-button')).toBeDisabled({ timeout: 30_000 });
});
