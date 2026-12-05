import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { instantiateTemplate, SCHEMA_VERSION, WorldTemplateSchema, type PersistedStateV2 } from '@satisfactories/model';

// Step 5: Dexie decisions store, one-time v10 migration, .satisfactories.json.gz export.

const here = path.dirname(fileURLToPath(import.meta.url));
const V2 = 'satisfactories:v2';

function northernStretchEnvelope(): PersistedStateV2 {
  const raw = JSON.parse(readFileSync(path.join(here, '../src/data/templates/northern-stretch.json'), 'utf8'));
  const world = instantiateTemplate(WorldTemplateSchema.parse(raw), () => undefined);
  return { schemaVersion: SCHEMA_VERSION, worlds: [world], worldId: world.id, favItems: ['Iron Ore'], favFactories: [] };
}

/** Put a v10 envelope in localStorage before the app ever runs on this origin. */
async function seed(page: Page, v2: string) {
  await page.goto('/favicon.ico');
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [V2, v2]);
  await page.goto('/');
}

type DbDump = Record<string, unknown[]>;

/** Every object store of the decisions DB, read straight from IndexedDB. */
async function dumpDb(page: Page): Promise<DbDump> {
  return page.evaluate(
    () =>
      new Promise<Record<string, unknown[]>>((resolve, reject) => {
        const req = indexedDB.open('satisfactories-decisions');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const names = [...db.objectStoreNames];
          if (!names.length) {
            db.close();
            return resolve({});
          }
          const tx = db.transaction(names, 'readonly');
          const out: Record<string, unknown[]> = {};
          for (const n of names) {
            const r = tx.objectStore(n).getAll();
            r.onsuccess = () => {
              out[n] = r.result;
            };
          }
          tx.oncomplete = () => {
            db.close();
            resolve(out);
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
}

/** The decisions rows that must survive an export/import (log, checkpoints and meta are local). */
function decisionRows(d: DbDump) {
  const skip = new Set(['command_log', 'checkpoint', 'app_meta']);
  const sortKey = (r: unknown) => JSON.stringify([(r as { world_id?: string }).world_id ?? '', (r as { id?: string }).id ?? '']);
  return Object.fromEntries(
    Object.entries(d)
      .filter(([k]) => !skip.has(k))
      .map(([k, rows]) => [k, [...rows].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1))]),
  );
}

type ManualWorld = { world_id: string; data: { name: string; factories: Array<{ id: string; name: string; x: number; y: number; sections: Array<{ rows: unknown[] }> }> } };

test.beforeEach(async ({ context }) => {
  // Use the download / <input type=file> paths, which Playwright can drive.
  await context.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
  });
});

test('migrates a v10 envelope, persists edits in Dexie, and never writes satisfactories:v2', async ({ page }) => {
  const env = northernStretchEnvelope();
  const seedText = JSON.stringify(env);
  await seed(page, seedText);

  // 1. Migrated world visible, with the one-time banner.
  await expect(page.getByTestId('decisions-banner-migrated')).toBeVisible();
  await expect(page.locator('[data-map-pin]')).toHaveCount(env.worlds[0].factories.length);
  const first = env.worlds[0].factories[0];

  // 2a. Drag a pin.
  const pin = page.locator('[data-map-pin]').first();
  const box = (await pin.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 40, { steps: 8 });
  await page.mouse.move(box.x + 120, box.y + 80, { steps: 8 });
  await page.mouse.up();

  // 2b. Rename a factory.
  await page.locator('button[title="Factories"]').click();
  await page.getByRole('button', { name: `Edit ${first.name}` }).click();
  await page.locator('#factory-name').fill('Cygnus Renamed Foundry');
  await page.getByRole('button', { name: 'Save changes' }).click();

  // 2c. Add a recipe row (in Atlas, first on the alphabetical Factories screen).
  const atlas = env.worlds[0].factories.find((x) => x.id === 'atlas')!;
  await page.getByRole('button', { name: 'Open production →' }).first().click();
  await expect(page.getByRole('banner').getByText(atlas.name)).toBeVisible();
  const rowsBefore = atlas.sections.reduce((n, s) => n + s.rows.length, 0);
  // Sections start closed on page load (Rob, Dec 5): open Production lines first.
  await page.getByTestId('factory-section-lines-toggle').click();
  await page.getByRole('button', { name: '＋ Production Line' }).first().click();
  await page.getByPlaceholder('Search recipe, output, or machine…').fill('Iron Plate');
  const picker = page.getByText('Pick a recipe to add to this section.').locator('..');
  await picker.getByText('Constructor').first().click();

  // Let the coalesced write land (750 ms window, 5 s cap), then reload.
  await expect
    .poll(
      async () => {
        const mw = ((await dumpDb(page)).manual_world as ManualWorld[] | undefined)?.[0]?.data;
        const f = mw?.factories.find((x) => x.id === first.id);
        const a = mw?.factories.find((x) => x.id === atlas.id);
        return f && a ? [f.name, a.sections.reduce((n, s) => n + s.rows.length, 0)] : null;
      },
      { timeout: 10_000 },
    )
    .toEqual(['Cygnus Renamed Foundry', rowsBefore + 1]);
  await page.reload();

  await expect(page.getByTestId('decisions-banner-migrated')).toHaveCount(0);
  await expect(page.locator('[data-map-pin]')).toHaveCount(env.worlds[0].factories.length);
  const dump = await dumpDb(page);
  const mw = (dump.manual_world as ManualWorld[])[0].data;
  const f = mw.factories.find((x) => x.id === first.id)!;
  expect(f.name).toBe('Cygnus Renamed Foundry');
  expect(Math.abs(f.x - first.x) + Math.abs(f.y - first.y)).toBeGreaterThan(1);
  expect(mw.factories.find((x) => x.id === atlas.id)!.sections.reduce((n, s) => n + s.rows.length, 0)).toBe(rowsBefore + 1);
  // D-5a: the factory row follows the rename and the pin.
  const row = (dump.factory as Array<{ id: string; name: string; legacy_pin_percent: { x: number } }>).find((r) => r.id === first.id)!;
  expect(row.name).toBe('Cygnus Renamed Foundry');
  expect(row.legacy_pin_percent.x).toBe(f.x);

  // The UI shows the persisted edits.
  await page.locator('button[title="Factories"]').click();
  await expect(page.getByRole('button', { name: 'Edit Cygnus Renamed Foundry' })).toBeVisible();

  // 3. satisfactories:v2 is byte-identical to the seed.
  expect(await page.evaluate((k) => localStorage.getItem(k), V2)).toBe(seedText);

  const log = dump.command_log as Array<{ name: string }>;
  test.info().annotations.push({
    type: 'command-log',
    description: `${log.length} rows, ${JSON.stringify(log).length} bytes after the edits (${log.map((c) => c.name).join(', ')})`,
  });
});

test('export → clear site data → import restores identical decisions, and the .gz is valid', async ({ page, context }) => {
  await seed(page, JSON.stringify(northernStretchEnvelope()));
  await expect(page.getByTestId('decisions-banner-migrated')).toBeVisible();
  await page.locator('button[title="Worlds"]').click();
  await expect(page.getByTestId('last-export')).toHaveText(/No export saved yet/);

  const before = decisionRows(await dumpDb(page));

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-button').click()]);
  expect(download.suggestedFilename()).toMatch(/^satisfactories-\d{4}-\d{2}-\d{2}\.satisfactories\.json\.gz$/);
  const file = await download.path();
  const gz = readFileSync(file);
  const json = JSON.parse(gunzipSync(gz).toString('utf8'));
  expect(json.format).toBe('satisfactories-export');
  expect(json.worlds).toHaveLength(1);
  test.info().annotations.push({
    type: 'export-size',
    description: `Northern Stretch: ${statSync(file).size} bytes gz, ${gunzipSync(gz).length} bytes JSON`,
  });
  await expect(page.getByTestId('last-export')).toHaveText(/Last export: today/);

  // Clear site data (IndexedDB, localStorage, everything) for the origin.
  const origin = new URL(page.url()).origin;
  const cdp = await context.newCDPSession(page);
  await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
  await page.reload();
  await expect(page.getByText('No worlds yet')).toBeVisible();

  page.once('dialog', (d) => {
    expect(d.message()).toContain('This replaces all worlds on this device');
    void d.accept();
  });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('import-button').click()]);
  await chooser.setFiles(file);
  await expect(page.locator('[data-map-pin]')).toHaveCount(json.worlds[0].decisions.factories.length);

  const after = decisionRows(await dumpDb(page));
  expect(after).toEqual(before);
});

test('imports a legacy satisfactories-backup-*.json', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('No worlds yet')).toBeVisible();
  const env = northernStretchEnvelope();
  env.worlds[0].name = 'From an old backup';
  page.once('dialog', (d) => void d.accept());
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('import-button').click()]);
  await chooser.setFiles({
    name: 'satisfactories-backup-2026-11-01.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(env, null, 2)),
  });
  await expect(page.locator('[data-map-pin]')).toHaveCount(env.worlds[0].factories.length);
  await page.locator('button[title="Worlds"]').click();
  await expect(page.getByRole('main').getByText('From an old backup')).toBeVisible();
  await page.reload();
  await page.locator('button[title="Worlds"]').click();
  await expect(page.getByRole('main').getByText('From an old backup')).toBeVisible();
});

test('a failed migration is read-only from localStorage, sets no marker and writes nothing', async ({ page }) => {
  // Loads in today's v10 loader, but two factories share an id, which the decisions schema rejects.
  const env = northernStretchEnvelope();
  env.worlds[0].factories[1] = { ...env.worlds[0].factories[1], id: env.worlds[0].factories[0].id };
  const seedText = JSON.stringify(env);
  await seed(page, seedText);

  await expect(page.getByTestId('decisions-banner-read-only')).toBeVisible();
  await expect(page.locator('[data-map-pin]')).toHaveCount(env.worlds[0].factories.length);

  // Edits don't apply.
  const pin = page.locator('[data-map-pin]').first();
  const box = (await pin.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 80, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(1200);

  const dump = await dumpDb(page);
  for (const [name, rows] of Object.entries(dump)) expect(rows, name).toHaveLength(0);
  expect(await page.evaluate((k) => localStorage.getItem(k), V2)).toBe(seedText);

  // Reload: still read-only, still no marker.
  await page.reload();
  await expect(page.getByTestId('decisions-banner-read-only')).toBeVisible();
  expect((await dumpDb(page)).app_meta ?? []).toHaveLength(0);
});

test('debug panel shows the store and the command log stays bounded', async ({ page }) => {
  await seed(page, JSON.stringify(northernStretchEnvelope()));
  await expect(page.locator('[data-map-pin]').first()).toBeVisible();
  // 120 separate world renames (each its own command) → checkpoints at 50 and 100, pruned to 2.
  for (let i = 0; i < 6; i += 1) {
    await page.locator('button[title="Worlds"]').click();
    for (let j = 0; j < 20; j += 1) {
      await page.getByRole('button', { name: 'Rename' }).first().click();
      const input = page.locator('input[autofocus], input:focus').first();
      await input.fill(`Northern Stretch ${i * 20 + j}`);
      await input.press('Enter');
    }
  }
  await page.goto('/?debug=decisions');
  await expect(page.getByTestId('decisions-debug')).toBeVisible();
  await expect(page.getByTestId('dec-schema-version')).toHaveText('1');
  await expect(page.getByTestId('dec-marker')).not.toHaveText('—');
  await expect(page.getByTestId('dec-checkpoints')).toHaveText(/^3 ·/); // world: 2 kept; favorites: base
  const logText = await page.getByTestId('dec-command-log').textContent();
  const count = Number(/^(\d+) rows/.exec(logText ?? '')?.[1]);
  // 240 commands (rename + legacyMutation each); only those after the oldest kept checkpoint stay.
  expect(count).toBeLessThan(150);
  test.info().annotations.push({ type: 'command-log', description: `after 240 commands: ${logText}` });
});

test('a favorite persists, and a second tab gets the "Updated in another tab" banner', async ({ page, context }) => {
  await seed(page, JSON.stringify(northernStretchEnvelope()));
  await expect(page.locator('[data-map-pin]').first()).toBeVisible();
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('[data-map-pin]').first()).toBeVisible();
  await expect(other.getByTestId('decisions-banner-other-tab')).toHaveCount(0);

  await page.locator('button[title="Factories"]').click();
  await page.getByRole('main').getByText('Atlas Frame Assembly').first().click(); // focus → detail sidebar
  await page.getByRole('button', { name: '☆ Add to favorites' }).first().click();
  const favCount = async () => {
    const f = ((await dumpDb(page)).favorites as Array<{ items: string[]; factories: string[] }>)[0];
    return f.items.length + f.factories.length;
  };
  await expect.poll(favCount).toBe(2);

  await expect(other.getByTestId('decisions-banner-other-tab')).toBeVisible();
  await other.getByTestId('decisions-banner-other-tab').getByRole('button', { name: 'Reload' }).click();
  await expect(other.getByTestId('decisions-banner-other-tab')).toHaveCount(0);

  await page.reload();
  const fav = ((await dumpDb(page)).favorites as Array<{ world_id: null; items: string[] }>)[0];
  expect(fav.world_id).toBeNull();
  expect(fav.items).toContain('Iron Ore');
  expect(await favCount()).toBe(2);
});
