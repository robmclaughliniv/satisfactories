import { afterEach, describe, expect, it } from 'vitest';
import {
  backupV1Row,
  migrationReportRow,
  planCutoverDryRun,
  planFromV10,
  planRowsFromTables,
  type PlanConversionContext,
  type WorldDecisions,
} from '@satisfactories/model';
import { DecisionsDb, NewerSchemaError, requirePlanSchema } from './db';
import { runFirstBootMigration, V10_STORAGE_KEY } from './migrate';
import {
  deletePlanRows,
  putPlanMigrationReport,
  readBackupsV1,
  readPlanMigrationReport,
  readPlanRows,
  replacePlanRows,
  writeBackupV1,
} from './planStore';
import { createRepository } from './repository';
import { clearDecisionTables, deleteWorldRows, readWorld } from './tables';
import { cmd, loadV10, memoryStorage, v10Envelope } from './test/helpers';

/**
 * Phase 5.1b groundwork: the opt-in schema 2 (empty plan stores) and its read/write helpers.
 * The app still opens schema 1; these tests are the only place schema 2 is opened.
 */

const NOW = '2026-12-04T06:00:00.000Z';
/** Names → classes good enough for storage tests (the rules package checks real names). */
const ctx: PlanConversionContext = {
  itemClass: (name) => `Desc_${name.replace(/\W/g, '')}_C`,
  recipeClass: (id) => `Recipe_${id}_C`,
};

const open: DecisionsDb[] = [];
let counter = 0;
function dbName(): string {
  counter += 1;
  return `test-plan-${counter}-${Math.random().toString(36).slice(2)}`;
}
function openDb(name: string, schema: 1 | 2): DecisionsDb {
  const db = new DecisionsDb(name, { schema });
  open.push(db);
  return db;
}
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

/** Migrate the Northern Stretch sample into a schema-1 database, as the app does today. */
async function seededV1(name: string): Promise<{ db: DecisionsDb; worldId: string }> {
  const db = openDb(name, 1);
  const storage = memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(v10Envelope()) });
  const r = await runFirstBootMigration({ db, storage, loadV10, now: () => NOW });
  expect(r.status).toBe('migrated');
  const [world] = await db.world.toArray();
  return { db, worldId: world.id };
}

async function dump(db: DecisionsDb): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const t of db.allTables) out[t.name] = await t.toArray();
  return out;
}

async function planRowsFor(db: DecisionsDb, worldId: string) {
  const d = (await readWorld(db, worldId)) as WorldDecisions;
  const world = d.manual_world!.data;
  return { d, world, rows: planRowsFromTables(planFromV10(world, ctx).tables), factoryIds: new Set(world.factories.map((f) => f.id)) };
}

describe('schema 1 stays the default', () => {
  it('opens at Dexie version 1 with no plan stores', async () => {
    const db = openDb(dbName(), 1);
    await db.open();
    expect(db.verno).toBe(1);
    expect(db.hasPlanStores).toBe(false);
    expect(db.planTables).toEqual([]);
    expect(db.tables.map((t) => t.name)).not.toContain('planned_line');
    expect(() => requirePlanSchema(db)).toThrow(/schema: 2/);
    await expect(readPlanRows(db, 'w')).rejects.toThrow(/schema: 2/);
  });

  it('is what `new DecisionsDb()` gives', () => {
    const db = new DecisionsDb(dbName());
    open.push(db);
    expect(db.schema).toBe(1);
  });
});

describe('upgrading 1 → 2', () => {
  it('keeps every v1 row as it was and adds empty plan stores', async () => {
    const name = dbName();
    const { db: v1, worldId } = await seededV1(name);
    const before = await dump(v1);
    const worldBefore = await readWorld(v1, worldId);
    v1.close();

    const v2 = openDb(name, 2);
    await v2.open();
    expect(v2.verno).toBe(2);
    const after = await dump(v2);
    for (const [table, rows] of Object.entries(before)) expect(after[table], table).toEqual(rows);
    for (const t of v2.planTables) expect(await t.count(), t.name).toBe(0);
    expect(await readWorld(v2, worldId)).toEqual(worldBefore);
  });

  it('lets a schema-1 build open the upgraded database and read it', async () => {
    const name = dbName();
    const { db: v1, worldId } = await seededV1(name);
    const worldBefore = await readWorld(v1, worldId);
    v1.close();
    const v2 = openDb(name, 2);
    await v2.open();
    v2.close();

    const older = openDb(name, 1);
    await older.open();
    expect(await readWorld(older, worldId)).toEqual(worldBefore);
    expect(older.newerSchemaInstalled).toBe(true);
  });

  it("refuses writes from a tab that's older than the database, so it can't edit stale data", async () => {
    const name = dbName();
    const { db: older, worldId } = await seededV1(name);
    const repo = createRepository({ db: older, now: () => NOW });
    await repo.loadAll();
    expect(older.newerSchemaInstalled).toBe(false);

    // Another tab loads a newer build: the open schema-1 connection gets versionchange and closes.
    const newer = openDb(name, 2);
    await newer.open();
    expect(older.newerSchemaInstalled).toBe(true);

    // Reads still work (Dexie reopens it without a version).
    expect((await readWorld(older, worldId))?.world?.id).toBe(worldId);
    // Writes don't, directly or through the repository.
    await expect(older.app_meta.put({ key: 'migrated_from_v10_at', value: NOW })).rejects.toBeInstanceOf(NewerSchemaError);
    await expect(
      repo.dispatch(cmd('renameWorld', worldId, { name: 'Stale' })),
    ).rejects.toThrow(/Reload this tab/);
    expect((await readWorld(newer, worldId))?.world?.name).not.toBe('Stale');

    // The newer build writes as normal.
    await newer.app_meta.put({ key: 'migrated_from_v10_at', value: NOW });
  });

  it("doesn't trip on a database at its own version", async () => {
    const name = dbName();
    const a = openDb(name, 2);
    await a.open();
    const b = openDb(name, 2);
    await b.open();
    expect(a.newerSchemaInstalled).toBe(false);
    expect(b.newerSchemaInstalled).toBe(false);
    await b.app_meta.put({ key: 'migrated_from_v10_at', value: NOW });
  });
});

describe('plan stores (schema 2)', () => {
  async function seededV2() {
    const name = dbName();
    const { db: v1, worldId } = await seededV1(name);
    v1.close();
    const db = openDb(name, 2);
    await db.open();
    return { db, worldId };
  }

  it('round-trips one world of plan rows, leaving the v1 tables alone', async () => {
    const { db, worldId } = await seededV2();
    const v1Before = await dump(db);
    const { rows, factoryIds } = await planRowsFor(db, worldId);
    expect(rows.planned_lines.length).toBeGreaterThan(0);
    await replacePlanRows(db, rows, factoryIds);

    const back = await readPlanRows(db, worldId);
    for (const field of ['planned_lines', 'planned_supply', 'planned_links', 'planned_stations', 'planned_routes'] as const) {
      const byId = (r: { id: string }[]) => [...r].sort((a, b) => a.id.localeCompare(b.id));
      expect(byId(back[field]), field).toEqual(byId(rows[field]));
    }
    const v1After = await dump(db);
    for (const t of ['world', 'manual_world', 'factory', 'line', 'link', 'draft', 'command_log', 'checkpoint', 'app_meta']) {
      expect(v1After[t], t).toEqual(v1Before[t]);
    }
  });

  it('replaces, not merges, and keeps worlds that reuse factory ids apart', async () => {
    const { db, worldId } = await seededV2();
    const { rows, factoryIds } = await planRowsFor(db, worldId);
    await replacePlanRows(db, rows, factoryIds);

    // A second world built from the same template: same factory and line ids.
    const other = JSON.parse(JSON.stringify(rows).split(worldId).join('w_other')) as typeof rows;
    await replacePlanRows(db, other, factoryIds);
    expect((await readPlanRows(db, 'w_other')).planned_lines).toHaveLength(rows.planned_lines.length);

    const fewer = { ...rows, planned_lines: rows.planned_lines.slice(0, 1), planned_links: [], planned_routes: [], planned_stations: [] };
    await replacePlanRows(db, fewer, factoryIds);
    expect((await readPlanRows(db, worldId)).planned_lines).toHaveLength(1);
    expect((await readPlanRows(db, 'w_other')).planned_lines).toHaveLength(rows.planned_lines.length);

    await deletePlanRows(db, worldId);
    expect((await readPlanRows(db, worldId)).planned_lines).toEqual([]);
    expect((await readPlanRows(db, 'w_other')).planned_lines).toHaveLength(rows.planned_lines.length);
  });

  it('writes nothing when the rows have a problem', async () => {
    const { db, worldId } = await seededV2();
    const { rows, factoryIds } = await planRowsFor(db, worldId);
    await replacePlanRows(db, rows, factoryIds);
    const bad = { ...rows, planned_lines: [...rows.planned_lines, rows.planned_lines[0]] };
    await expect(replacePlanRows(db, bad, factoryIds)).rejects.toThrow(/twice/);
    expect((await readPlanRows(db, worldId)).planned_lines).toHaveLength(rows.planned_lines.length);
  });

  it('keeps backups without overwriting, and the latest report per world', async () => {
    const { db, worldId } = await seededV2();
    const { d } = await planRowsFor(db, worldId);
    const first = backupV1Row(d, '2026-12-04T06:00:00.000Z');
    await writeBackupV1(db, first);
    await writeBackupV1(db, backupV1Row(d, '2026-12-05T06:00:00.000Z'));
    await expect(writeBackupV1(db, first)).rejects.toThrow();
    const backups = await readBackupsV1(db, worldId);
    expect(backups.map((b) => b.id)).toEqual(['v1_2026-12-04T06:00:00.000Z', 'v1_2026-12-05T06:00:00.000Z']);
    expect(backups[0].body.manual_world).toEqual(d.manual_world);

    expect(await readPlanMigrationReport(db, worldId)).toBeNull();
    const run = planCutoverDryRun(d, { conversion: ctx });
    await putPlanMigrationReport(db, migrationReportRow(run, '2026-12-04T06:00:00.000Z'));
    await putPlanMigrationReport(db, migrationReportRow(run, '2026-12-04T07:00:00.000Z'));
    expect(await readPlanMigrationReport(db, worldId)).toMatchObject({ world_id: worldId, built_at: '2026-12-04T07:00:00.000Z', source: 'dry_run' });
  });

  it('deleting a world or clearing the database takes its plan rows too', async () => {
    const { db, worldId } = await seededV2();
    const { d, rows, factoryIds } = await planRowsFor(db, worldId);
    await replacePlanRows(db, rows, factoryIds);
    await writeBackupV1(db, backupV1Row(d, NOW));
    await db.transaction('rw', db.allTables, () => deleteWorldRows(db, worldId));
    for (const t of db.planTables) expect(await t.count(), t.name).toBe(0);

    await replacePlanRows(db, rows, factoryIds);
    await clearDecisionTables(db, true);
    for (const t of db.planTables) expect(await t.count(), t.name).toBe(0);
  });
});
