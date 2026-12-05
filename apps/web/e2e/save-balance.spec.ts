import { Buffer } from 'node:buffer';
import { expect, test, type Page } from '@playwright/test';

// Roadmap 4.2 and Rob's Dec 1 feedback: a factory drawn over the linked save shows the save's
// lines as its production lines, its balance from the save, its other save data in a collapsed
// "Save details" section, and starts Operational. The Resources screen reads the save too.
// The save is the simulated import (`?mockImport=auto`, local hosts only).

test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
});

function fakeSave(seed: number, size = 4096) {
  const buffer = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buffer[i] = (i * 31 + seed * 7) & 0xff;
  return { name: `Balance_${seed}.sav`, mimeType: 'application/octet-stream', buffer };
}

async function importLinkedWorld(page: Page) {
  await page.goto('/?mockImport=auto');
  await page.getByTestId('import-sav-button').click();
  await page.getByTestId('sav-file-input').setInputFiles(fakeSave(11));
  await expect(page.getByTestId('import-modal')).toHaveAttribute('data-status', 'imported', { timeout: 180_000 });
  await page.getByTestId('link-new').check();
  await page.getByTestId('link-confirm').click();
  await expect(page.getByTestId('import-linked')).toBeVisible();
  await page.getByTestId('import-close').click();
  await page.getByText(/^Mock save [0-9A-F]+$/).first().click();
}

async function openMap(page: Page) {
  const nav = page.getByTitle('Map', { exact: true });
  if ((await nav.getAttribute('aria-current')) !== 'page') await nav.click();
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('data-map-image', 'loaded');
  await expect(canvas).toHaveAttribute('data-machines', 'ready', { timeout: 30_000 });
  return canvas;
}

async function createShapedFactory(page: Page, name: string) {
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  const pts = [[0.25, 0.3], [0.6, 0.3], [0.6, 0.75], [0.25, 0.75]].map(([fx, fy]) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy }));
  await page.getByTestId('draw-new-factory').click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'draw');
  for (const p of pts) {
    await page.mouse.move(p.x, p.y, { steps: 4 });
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(120);
  }
  await page.getByTestId('shape-finish').click();
  await page.locator('#factory-name').fill(name);
  await page.getByRole('button', { name: 'Place factory' }).click();
  await expect(page.getByTestId('shape-toolbar')).toHaveAttribute('data-mode', 'idle');
}

test('a factory drawn over the save shows its lines, balance and details from the save', async ({ page }) => {
  await importLinkedWorld(page);
  await openMap(page);
  await createShapedFactory(page, 'Balance Works');
  // The map's factory panel shows the save's machines too, not the empty plan.
  await expect(page.getByTestId('map-factory-machines')).toHaveText(/^[1-9]\d*$/, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Open factory →' }).click();

  // Rob, Dec 5: every section starts closed on page load, Production lines included.
  const linesSection = page.getByTestId('factory-section-save-lines');
  await expect(linesSection).toHaveAttribute('data-open', 'false');
  await expect(page.getByTestId('factory-section-favorites')).toHaveAttribute('data-open', 'false');
  await expect(page.getByTestId('factory-section-lines')).toHaveAttribute('data-open', 'false');
  await expect(page.getByTestId('factory-save-lines')).toHaveCount(0);
  await page.getByTestId('factory-section-save-lines-toggle').click();

  // The save's lines are the factory's production lines (centre panel): floor accordions, each a set
  // of chains in feed order, a row per line, opened for inputs → outputs (Rob, Dec 5).
  const lines = page.getByTestId('factory-save-lines');
  const table = lines.getByTestId('save-lines-table');
  await expect(table).toBeVisible({ timeout: 30_000 });
  const floor = table.getByTestId('save-line-floor').first();
  await expect(floor).toBeVisible();
  await expect(floor).toHaveAttribute('data-label', /^(Floor \d+|No floor)$/);
  // Floors and chains start closed, open on a click and fold away again.
  const floorToggle = table.getByTestId('save-line-floor-toggle').first();
  await expect(floorToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(floor.getByTestId('save-line-chain')).toHaveCount(0);
  await floorToggle.click();
  await expect(floorToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(floor.getByTestId('save-line-chain').first()).toBeVisible();
  const chainToggle = floor.getByTestId('save-line-chain-toggle').first();
  await expect(chainToggle).toHaveAttribute('aria-expanded', 'false');
  await chainToggle.click();
  await expect(chainToggle).toHaveAttribute('aria-expanded', 'true');
  await floorToggle.click();
  await expect(floorToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(floor.getByTestId('save-line-chain')).toHaveCount(0);
  await floorToggle.click();
  await expect(floorToggle).toHaveAttribute('aria-expanded', 'true');
  const row = table.getByTestId('save-line-row').first();
  await expect(row).toHaveAttribute('data-kind', 'suggested');
  await expect(row.getByTestId('save-line-count')).toHaveText(/^[1-9]\d*$/);
  await row.getByTestId('save-line-toggle').click();
  await expect(row.getByTestId('save-line-detail')).toContainText('Outputs');
  await expect(row.getByTestId('save-line-confirm')).toBeVisible();
  await expect(page.getByText('Planned lines')).toBeVisible();

  // Its balance comes from the save, labelled as configured rates.
  const balance = page.getByTestId('factory-balance-from-save');
  await expect(balance).toBeVisible({ timeout: 30_000 });
  await expect(balance).toContainText('not measured throughput');
  // Rob, Dec 5: each list is an accordion; an item opens its detail and can be starred into Favorites.
  const produced = balance.getByTestId('balance-section-produced');
  // Every section starts closed (Rob, Dec 5).
  for (const id of ['produced', 'deficit', 'surplus', 'imports', 'exports']) await expect(balance.getByTestId(`balance-section-${id}`)).toHaveAttribute('data-open', 'false');
  await produced.locator('button').first().click();
  await expect(produced).toHaveAttribute('data-open', 'true');
  const item = produced.getByTestId('balance-item').first();
  const name = (await item.getAttribute('data-item'))!;
  await item.getByTitle('Add to favorites').click();
  await expect(page.getByTestId('save-favorite-card').filter({ hasText: name })).toBeVisible();
  await item.getByRole('button', { name: `View ${name} detail` }).click();
  await expect(page.getByTestId('save-resource-detail')).toContainText('Made by');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('save-resource-detail')).toHaveCount(0);
  await produced.locator('button').first().click();
  await expect(produced).toHaveAttribute('data-open', 'false');

  // Drawn over built machines: Operational, with a description from the save.
  await expect(page.getByText('Newly placed factory.')).toHaveCount(0);
  await expect(page.getByText(/machines built in your save/)).toBeVisible();

  // The rest of the save's data waits in a collapsed section.
  const details = page.getByTestId('save-details');
  await expect(details.getByTestId('from-save')).toBeHidden();
  await details.locator('summary').click();
  await expect(details.getByTestId('from-save')).toHaveAttribute('data-sections', 'details');
  await expect(details.getByTestId('from-save')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('factory-from-save.png'), fullPage: true });

  // The Resources screen reads the save.
  await page.getByTitle('Resources', { exact: true }).click();
  await expect(page.getByTestId('resources-save-note')).toContainText('not measured throughput', { timeout: 30_000 });
  await page.screenshot({ path: test.info().outputPath('resources-from-save.png'), fullPage: true });
});
