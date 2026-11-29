import { Buffer } from 'node:buffer';
import { expect, test, type Page } from '@playwright/test';

// Step 6 Track 1c: the import UI driven by the simulated importSave (`?mockImport=`, local
// hosts only). The real importer has its own spec (sav-import-real.spec.ts).
// The hidden file input is used (showOpenFilePicker is removed) so setInputFiles works.

const MOCK = '/?mockImport=auto';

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

test('the import UI shows without a flag, next to the manual worlds', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('No worlds yet')).toBeVisible();
  await expect(page.getByTestId('import-sav-button')).toBeVisible();
  await expect(page.getByTestId('sav-drop-zone')).toBeVisible();
});

test('import, create a world, then re-import is unchanged', async ({ page }) => {
  await page.goto(MOCK);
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

  await page.goto(MOCK);
  // The app reopens on the new world's map; go back to Worlds.
  await page.getByTitle('Worlds', { exact: true }).click();
  await expect(page.getByTestId('world-save-line')).toHaveCount(1);

  await chooseSave(page, save);
  await expect(modal).toHaveAttribute('data-status', 'unchanged');
  await expect(page.getByTestId('import-unchanged')).toBeVisible();
});

test('failed and mods scenarios', async ({ page }) => {
  await page.goto('/?mockImport=failed');
  await chooseSave(page, fakeSave(2));
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'failed');
  await expect(page.getByTestId('import-failed')).toBeVisible();
  await page.getByTestId('import-close').click();

  await page.goto('/?mockImport=mods');
  await chooseSave(page, fakeSave(3));
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'imported');
  await expect(page.getByTestId('import-mods-warning')).toBeVisible();
});

test('unlink a world from its save, then link it again', async ({ page }) => {
  await page.goto(MOCK);
  const save = fakeSave(4);
  await chooseSave(page, save);
  const modal = page.getByTestId('import-modal');
  await expect(modal).toHaveAttribute('data-status', 'imported');
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();

  await page.goto(MOCK);
  await page.getByTitle('Worlds', { exact: true }).click();
  await expect(page.getByTestId('world-save-line')).toHaveCount(1);
  const worldCount = await page.getByText(/factories ·|Empty — no factories yet/).count();

  // Cancel leaves the link alone.
  await page.getByTestId('unlink-save').click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('world-save-line')).toHaveCount(1);

  await page.getByTestId('unlink-save').click();
  await page.getByTestId('confirm-unlink-save').click();
  await expect(page.getByTestId('world-save-line')).toHaveCount(0);
  await expect(page.getByTestId('unlink-save')).toHaveCount(0);

  // The world itself stays, and the unlink survives a reload.
  await page.goto(MOCK);
  await page.getByTitle('Worlds', { exact: true }).click();
  await expect(page.getByText(/factories ·|Empty — no factories yet/)).toHaveCount(worldCount);
  await expect(page.getByTestId('world-save-line')).toHaveCount(0);

  // Re-importing the same save offers the link choice again, and the old world can take it.
  await chooseSave(page, save);
  await expect(modal).toHaveAttribute('data-status', 'unchanged');
  await page.getByTestId('link-existing').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();
  await expect(page.getByTestId('world-save-line')).toHaveCount(1);
});
