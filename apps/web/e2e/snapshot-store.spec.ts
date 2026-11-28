import { expect, test } from '@playwright/test';

const DEBUG_URL = '/?debug=snapshot';

test('small synthetic snapshot persists across a reload (OPFS sahpool)', async ({ page }) => {
  await page.goto(DEBUG_URL);
  await expect(page.getByTestId('status-vfs')).toHaveText('opfs-sahpool');
  await expect(page.getByTestId('status-persistent')).toHaveText('true');
  await expect(page.getByTestId('status-open-world')).toHaveText('debug-synthetic');

  await page.getByTestId('write-small').click();
  await expect(page.getByTestId('write-total')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('count-buildable')).toHaveText('5,000');
  await expect(page.getByTestId('count-edge')).toHaveText('10,000');
  const snapshotId = await page.getByTestId('current-snapshot').textContent();
  expect(snapshotId).toMatch(/^synthetic-small-/);

  await page.reload();
  await expect(page.getByTestId('status-vfs')).toHaveText('opfs-sahpool');
  await expect(page.getByTestId('status-open-world')).toHaveText('debug-synthetic');
  await expect(page.getByTestId('current-snapshot')).toHaveText(snapshotId!);
  await expect(page.getByTestId('count-buildable')).toHaveText('5,000');
  await expect(page.getByTestId('count-edge')).toHaveText('10,000');
  await expect(page.getByTestId('count-foundation_tile')).toHaveText('1,300');
});

test('a second write keeps the first as previous, readable through ATTACH', async ({ page }) => {
  await page.goto(DEBUG_URL);
  await expect(page.getByTestId('status-open-world')).toHaveText('debug-synthetic');
  await page.getByTestId('delete-db').click();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByTestId('status-open-world')).toHaveText('debug-synthetic');
  await page.getByTestId('write-small').click();
  await expect(page.getByTestId('count-buildable')).toHaveText('5,000', { timeout: 60_000 });
  const first = await page.getByTestId('current-snapshot').textContent();
  await page.getByTestId('write-again').click();
  await expect(page.getByTestId('previous-snapshot')).toHaveText(first!, { timeout: 60_000 });

  await page.getByTestId('compare-previous').click();
  await expect(page.getByTestId('query-result')).toContainText(`"previousId": "${first}"`);
  const result = JSON.parse((await page.getByTestId('query-result').textContent()) ?? '{}');
  expect(result.previous.buildable).toBe(5_000);
  expect(result.tables.edge).toBe(10_000);
});

test('a second tab gets the lock banner and the manual UI still renders', async ({ context }) => {
  const first = await context.newPage();
  await first.goto(DEBUG_URL);
  await expect(first.getByTestId('status-vfs')).toHaveText('opfs-sahpool');
  await expect(first.getByTestId('status-locked')).toHaveText('false');

  const second = await context.newPage();
  await second.goto(DEBUG_URL);
  await expect(second.getByTestId('snapshot-banner-locked')).toBeVisible();
  await expect(second.getByTestId('status-locked')).toHaveText('true');
  // The manual UI is localStorage-backed and keeps working in both tabs.
  for (const p of [first, second]) {
    await expect(p.locator('main')).toBeVisible();
  }
  await expect(first.getByTestId('snapshot-banner-locked')).toHaveCount(0);
});

test('the locked tab takes over after the other tab closes (Retry button, then focus)', async ({ context }) => {
  const first = await context.newPage();
  await first.goto(DEBUG_URL);
  await expect(first.getByTestId('status-locked')).toHaveText('false');

  const second = await context.newPage();
  await second.goto(DEBUG_URL);
  await expect(second.getByTestId('snapshot-banner-locked')).toBeVisible();
  // Retry while the first tab is still open: still locked, no reload.
  await second.getByTestId('snapshot-retry').click();
  await expect(second.getByTestId('snapshot-retry')).toHaveText('Retry');
  await expect(second.getByTestId('status-locked')).toHaveText('true');

  await first.close();
  await expect(async () => {
    await second.getByTestId('snapshot-retry').click();
    await expect(second.getByTestId('snapshot-banner-locked')).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(second.getByTestId('status-locked')).toHaveText('false');
  await expect(second.getByTestId('status-vfs')).toHaveText('opfs-sahpool');
  await expect(second.getByTestId('status-open-world')).toHaveText('debug-synthetic');

  // And the other way round, by focus alone: a third tab is locked out until the second closes.
  const third = await context.newPage();
  await third.goto(DEBUG_URL);
  await expect(third.getByTestId('snapshot-banner-locked')).toBeVisible();
  await second.close();
  await expect(async () => {
    await third.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(third.getByTestId('snapshot-banner-locked')).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(third.getByTestId('status-open-world')).toHaveText('debug-synthetic');
});
