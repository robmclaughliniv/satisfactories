import { Buffer } from 'node:buffer';
import { expect, test, type Page } from '@playwright/test';

// Step 6 Track 1c: the import UI behind ?feature=savImport, driven by the mock importSave.
// The hidden file input is used (showOpenFilePicker is removed) so setInputFiles works.

const FLAG = '/?feature=savImport';

function fakeSave(seed: number, size = 4096): { name: string; mimeType: string; buffer: Buffer } {
  const buffer = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buffer[i] = (i * 31 + seed * 7) & 0xff;
  return { name: `Test_${seed}.sav`, mimeType: 'application/octet-stream', buffer };
}

async function chooseSave(page: Page, file: ReturnType<typeof fakeSave>) {
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles(file);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
  });
});

test('flag off: the manual Worlds screen has no import UI', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('No worlds yet')).toBeVisible();
  await expect(page.getByTestId('import-sav-button')).toHaveCount(0);
  await expect(page.getByTestId('sav-drop-zone')).toHaveCount(0);
});

test('import, create a world, then re-import is unchanged', async ({ page }) => {
  await page.goto(FLAG);
  await expect(page.getByTestId('sav-drop-zone')).toBeVisible();

  const save = fakeSave(1);
  await chooseSave(page, save);
  const modal = page.getByTestId('import-modal');
  await expect(modal).toHaveAttribute('data-status', 'imported');
  await expect(page.getByTestId('import-simulated')).toBeVisible();

  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();

  await page.goto(FLAG);
  await expect(page.getByTestId('world-save-line')).toHaveCount(1);

  await chooseSave(page, save);
  await expect(modal).toHaveAttribute('data-status', 'unchanged');
  await expect(page.getByTestId('import-unchanged')).toBeVisible();
});

test('failed and mods scenarios', async ({ page }) => {
  await page.goto(`${FLAG}&mockImport=failed`);
  await chooseSave(page, fakeSave(2));
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'failed');
  await expect(page.getByTestId('import-failed')).toBeVisible();
  await page.getByTestId('import-close').click();

  await page.goto(`${FLAG}&mockImport=mods`);
  await chooseSave(page, fakeSave(3));
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'imported');
  await expect(page.getByTestId('import-mods-warning')).toBeVisible();
});
