import { describe, expect, it } from 'vitest';
import { readAppMeta } from './tables';
import { runFirstBootMigration, V10_LEGACY_STORAGE_KEY, V10_STORAGE_KEY, LAST_BACKUP_STORAGE_KEY } from './migrate';
import { createRepository } from './repository';
import { GLOBAL_SCOPE } from './db';
import { freshDb, loadV10, memoryStorage, northernStretchWorld, v10Envelope } from './test/helpers';

const NOW = '2026-11-28T20:00:00.000Z';

async function totalRows(db: ReturnType<typeof freshDb>, includeMeta = false) {
  let n = 0;
  for (const t of db.allTables) {
    if (!includeMeta && t === db.app_meta) continue;
    n += await t.count();
  }
  return n;
}

describe('runFirstBootMigration', () => {
  it('skips when the marker is already set', async () => {
    const db = freshDb();
    await db.app_meta.put({ key: 'migrated_from_v10_at', value: '2026-01-01T00:00:00.000Z' });
    const storage = memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(v10Envelope()) });
    const r = await runFirstBootMigration({ db, storage, loadV10, now: () => NOW });
    expect(r).toEqual({ status: 'already-migrated', migratedAt: '2026-01-01T00:00:00.000Z' });
    expect(await totalRows(db)).toBe(0);
  });

  it('sets the marker and skips when Dexie already has worlds', async () => {
    const db = freshDb();
    await db.world.put({
      id: 'w-existing',
      name: 'Existing',
      save_identifier: null,
      reference_dataset_id: null,
      origin: 'manual',
      created_at: NOW,
      updated_at: NOW,
    });
    const storage = memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(v10Envelope()) });
    const r = await runFirstBootMigration({ db, storage, loadV10, now: () => NOW });
    expect(r.status).toBe('dexie-nonempty');
    expect((await readAppMeta(db)).migrated_from_v10_at).toBe(NOW);
    expect(await db.world.count()).toBe(1);
    expect(await db.factory.count()).toBe(0);
  });

  it('migrates satisfactories:v2 without touching localStorage', async () => {
    const db = freshDb();
    const env = v10Envelope();
    const raw = JSON.stringify(env);
    const storage = memoryStorage({ [V10_STORAGE_KEY]: raw, [LAST_BACKUP_STORAGE_KEY]: '2026-11-20T10:00:00.000Z' });
    let persistCalls = 0;
    const r = await runFirstBootMigration({
      db,
      storage,
      loadV10,
      now: () => NOW,
      requestPersist: async () => {
        persistCalls += 1;
        return true;
      },
    });
    expect(r.status).toBe('migrated');
    if (r.status !== 'migrated') return;
    expect(r.sourceKey).toBe(V10_STORAGE_KEY);
    expect(r.worlds).toBe(1);
    expect(r.factories).toBe(env.worlds[0].factories.length);
    expect(r.activeWorldId).toBe(env.worldId);
    expect(r.persisted).toBe(true);
    expect(persistCalls).toBe(1);

    const meta = await readAppMeta(db);
    expect(meta.decisions_schema_version).toBe(1);
    expect(meta.migrated_from_v10_at).toBe(NOW);
    expect(meta.last_export_at).toBe('2026-11-20T10:00:00.000Z');

    expect(storage.writes).toBe(0);
    expect(storage.snapshot()[V10_STORAGE_KEY]).toBe(raw);

    const repo = createRepository({ db });
    const loaded = await repo.loadAll();
    expect(loaded.worlds).toHaveLength(1);
    expect(loaded.worlds[0].manual_world?.data).toEqual(env.worlds[0]);
    // Rows come back in key order; manual_world keeps the v10 order the UI uses.
    expect(loaded.worlds[0].factories.map((f) => f.id).sort()).toEqual(env.worlds[0].factories.map((f) => f.id).sort());
    expect(loaded.favorites).toEqual({ world_id: null, items: ['Iron Ore'], factories: [env.favFactories[0]] });
    // A base checkpoint per scope, nothing in the log yet.
    expect(await db.checkpoint.count()).toBe(2);
    expect(await db.command_log.count()).toBe(0);
    expect(await db.favorites.get(GLOBAL_SCOPE)).toBeTruthy();
  });

  it('falls back to satisfactories:v1 when v2 is absent', async () => {
    const db = freshDb();
    const storage = memoryStorage({ [V10_LEGACY_STORAGE_KEY]: JSON.stringify(v10Envelope()) });
    const r = await runFirstBootMigration({ db, storage, loadV10, now: () => NOW });
    expect(r.status).toBe('migrated');
    if (r.status === 'migrated') expect(r.sourceKey).toBe(V10_LEGACY_STORAGE_KEY);
    expect(await db.world.count()).toBe(1);
  });

  it('treats no envelope as a fresh install', async () => {
    const db = freshDb();
    const r = await runFirstBootMigration({ db, storage: memoryStorage({}), loadV10, now: () => NOW });
    expect(r.status).toBe('fresh-install');
    expect((await readAppMeta(db)).migrated_from_v10_at).toBe(NOW);
    expect(await totalRows(db)).toBe(0);
  });

  it('fails on corrupt JSON: no marker, nothing written', async () => {
    const db = freshDb();
    const storage = memoryStorage({ [V10_STORAGE_KEY]: '{"schemaVersion": 10, "worlds": [' });
    const r = await runFirstBootMigration({ db, storage, loadV10, now: () => NOW });
    expect(r.status).toBe('failed');
    if (r.status === 'failed') expect(r.sourceKey).toBe(V10_STORAGE_KEY);
    expect(await totalRows(db, true)).toBe(0);
  });

  it('fails on an envelope that does not migrate', async () => {
    const db = freshDb();
    const storage = memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify({ hello: 'world' }) });
    const r = await runFirstBootMigration({ db, storage, loadV10, now: () => NOW });
    expect(r.status).toBe('failed');
    expect(await totalRows(db, true)).toBe(0);
  });

  it('fails on duplicate factory ids in one world', async () => {
    const db = freshDb();
    const w = northernStretchWorld();
    w.factories[1] = { ...w.factories[1], id: w.factories[0].id };
    const storage = memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(v10Envelope([w])) });
    const r = await runFirstBootMigration({ db, storage, loadV10, now: () => NOW });
    expect(r.status).toBe('failed');
    if (r.status === 'failed') expect(r.error).toMatch(/two factories/);
    expect(await totalRows(db, true)).toBe(0);
  });

  it('rolls back a write that fails part-way: no partial rows, no marker', async () => {
    const db = freshDb();
    let n = 0;
    db.factory.hook('creating', () => {
      n += 1;
      if (n === 3) throw new Error('disk full');
    });
    const storage = memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(v10Envelope()) });
    const r = await runFirstBootMigration({ db, storage, loadV10, now: () => NOW });
    expect(r.status).toBe('failed');
    expect(await totalRows(db, true)).toBe(0);
    expect(storage.writes).toBe(0);
  });

  it('re-runs from localStorage on request (force), replacing Dexie and keeping meta', async () => {
    const db = freshDb();
    const storage = memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(v10Envelope()) });
    await runFirstBootMigration({ db, storage, loadV10, now: () => NOW });
    await db.app_meta.put({ key: 'last_export_at', value: '2026-11-27T00:00:00.000Z' });
    await db.factory.clear();
    const r = await runFirstBootMigration({ db, storage, loadV10, now: () => '2026-11-29T00:00:00.000Z', force: true });
    expect(r.status).toBe('migrated');
    expect(await db.factory.count()).toBeGreaterThan(0);
    expect(await db.world.count()).toBe(1);
    const meta = await readAppMeta(db);
    expect(meta.migrated_from_v10_at).toBe('2026-11-29T00:00:00.000Z');
    expect(meta.last_export_at).toBe('2026-11-27T00:00:00.000Z');
  });

  it('force with no v10 data fails and leaves Dexie alone', async () => {
    const db = freshDb();
    await runFirstBootMigration({
      db,
      storage: memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(v10Envelope()) }),
      loadV10,
      now: () => NOW,
    });
    const r = await runFirstBootMigration({ db, storage: memoryStorage({}), loadV10, force: true });
    expect(r.status).toBe('failed');
    expect(await db.world.count()).toBe(1);
  });
});
