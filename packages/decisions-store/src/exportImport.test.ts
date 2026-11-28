import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { serializeBackup, type World } from '@satisfactories/model';
// Test-only: the synthetic generator is plain TypeScript with no SQLite dependency.
import { generateSyntheticSnapshot } from '../../snapshot-store/src/synthetic';
import { createRepository } from './repository';
import { GLOBAL_SCOPE } from './db';
import { runFirstBootMigration, V10_STORAGE_KEY } from './migrate';
import {
  applyImport,
  exportAll,
  exportFilename,
  importFile,
  parseImportFile,
  type ExportedSnapshot,
  type SnapshotPort,
} from './exportImport';
import { readAppMeta } from './tables';
import { hasCommandsSinceExport, readStats } from './stats';
import { cmd, freshDb, loadV10, memoryStorage, v10Envelope } from './test/helpers';

function memorySnapshots(): SnapshotPort & { data: Map<string, ExportedSnapshot> } {
  const data = new Map<string, ExportedSnapshot>();
  return {
    data,
    async exportSnapshotTables(id) {
      const d = data.get(id);
      return d ? structuredClone(d) : null;
    },
    async importSnapshotTables(id, d) {
      if (d) data.set(id, structuredClone(d));
      else data.delete(id);
    },
  };
}

function sortRows<T extends { worlds: Array<Record<string, unknown>> }>(state: T): T {
  const copy = structuredClone(state);
  for (const w of copy.worlds) {
    for (const [k, v] of Object.entries(w)) {
      if (Array.isArray(v)) (w as Record<string, unknown>)[k] = [...v].sort((a, b) => (a.id < b.id ? -1 : 1));
    }
  }
  return copy;
}

async function migrated() {
  const db = freshDb();
  await runFirstBootMigration({
    db,
    storage: memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(v10Envelope()) }),
    loadV10,
  });
  const repo = createRepository({ db });
  await repo.loadAll();
  return { db, repo };
}

describe('exportAll / importFile', () => {
  it('names the file satisfactories-YYYY-MM-DD.satisfactories.json.gz', () => {
    expect(exportFilename(new Date(2026, 10, 3))).toBe('satisfactories-2026-11-03.satisfactories.json.gz');
  });

  it('round-trips every world, drafts, favorites and a linked snapshot', async () => {
    const { db, repo } = await migrated();
    const worldId = repo.current().worlds[0].world!.id;
    await repo.dispatchMany([
      cmd('linkSave', worldId, { save_identifier: 'save-1' }),
      cmd('toggleFavoriteItem', GLOBAL_SCOPE, { item: 'Copper Ore' }),
    ]);
    await repo.dispatch(cmd('saveDraft', worldId, { id: 'draft-1', name: 'Plan B' }));
    expect(repo.current().worlds[0].drafts).toHaveLength(1);
    const snaps = memorySnapshots();
    const synth = generateSyntheticSnapshot({ saveIdentifier: 'save-1', preset: 'small', generation: 0 });
    snaps.data.set('save-1', { snapshot: { ...synth.snapshot, status: 'current' }, tables: synth.tables as Record<string, unknown[]> });

    const before = repo.current();
    const out = await exportAll({ repo, appVersion: 'test', snapshots: snaps, now: () => new Date('2026-11-28T18:00:00Z') });
    expect(out.filename).toMatch(/^satisfactories-2026-11-2[89]\.satisfactories\.json\.gz$/);
    // Real gzip, valid JSON.
    const json = JSON.parse(gunzipSync(out.bytes).toString('utf8'));
    expect(json.format).toBe('satisfactories-export');
    expect(json.worlds[0].decisions.command_log).toEqual([]);
    expect(json.worlds[0].snapshot.snapshot.save_identifier).toBe('save-1');
    expect(json.favorites.items).toContain('Copper Ore');
    expect(json.worlds[0].drafts.map((d: { id: string }) => d.id)).toEqual(['draft-1']);
    expect((await readAppMeta(db)).last_export_at).toBe('2026-11-28T18:00:00.000Z');
    expect(await hasCommandsSinceExport(db)).toBe(false);

    // Clear everything, then import into a fresh device.
    const db2 = freshDb();
    const repo2 = createRepository({ db: db2 });
    await repo2.loadAll();
    const snaps2 = memorySnapshots();
    let confirmed = 0;
    const result = await importFile(
      { name: out.filename, bytes: out.bytes },
      {
        repo: repo2,
        loadV10,
        snapshots: snaps2,
        confirm: () => {
          confirmed += 1;
          return true;
        },
      },
    );
    expect(confirmed).toBe(1);
    expect(result?.summary.snapshots).toBe(1);
    expect(sortRows(repo2.current())).toEqual(sortRows(before));
    expect(snaps2.data.get('save-1')?.tables.buildable).toHaveLength(
      (synth.tables as Record<string, unknown[]>).buildable.length,
    );
    const stats = await readStats(db2);
    expect(stats.commandLog.count).toBe(0);
    expect(stats.checkpoints.count).toBe(2);
  });

  it('cancelled import writes nothing', async () => {
    const { repo } = await migrated();
    const out = await exportAll({ repo, appVersion: 'test', recordExport: false });
    const db2 = freshDb();
    const repo2 = createRepository({ db: db2 });
    await repo2.loadAll();
    expect(await importFile({ name: 'x.gz', bytes: out.bytes }, { repo: repo2, loadV10, confirm: () => false })).toBeNull();
    expect(await db2.world.count()).toBe(0);
  });

  it('imports a legacy satisfactories-backup-*.json and replaces existing worlds', async () => {
    const { db, repo } = await migrated();
    const env = v10Envelope();
    const other: World = { ...structuredClone(env.worlds[0]), id: 'w-legacy', name: 'From backup' };
    const legacy = serializeBackup({ ...env, worlds: [other], worldId: 'w-legacy', favItems: ['Coal'] });
    const prepared = await parseImportFile(
      { name: 'satisfactories-backup-2026-11-01.json', bytes: new TextEncoder().encode(legacy) },
      { loadV10 },
    );
    expect(prepared.kind).toBe('legacy-backup');
    expect(prepared.activeWorldId).toBe('w-legacy');
    await applyImport(prepared, { repo });
    const now = repo.current();
    expect(now.worlds.map((w) => w.world?.name)).toEqual(['From backup']);
    expect(now.worlds[0].manual_world?.data).toEqual(other);
    expect(now.favorites.items).toEqual(['Coal']);
    expect(await db.world.count()).toBe(1);
  });

  it('rejects files that are neither', async () => {
    await expect(
      parseImportFile({ name: 'notes.json', bytes: new TextEncoder().encode('{"hi":1}') }, { loadV10 }),
    ).rejects.toThrow(/isn't a Satisfactories backup or export/);
    await expect(
      parseImportFile({ name: 'x.gz', bytes: new Uint8Array([0x1f, 0x8b, 1, 2, 3]) }, { loadV10 }),
    ).rejects.toThrow(/gzip/);
  });

  it('reports commands since the last export', async () => {
    const { db, repo } = await migrated();
    await exportAll({ repo, appVersion: 'test', now: () => new Date('2026-11-28T12:00:00Z') });
    const worldId = repo.current().worlds[0].world!.id;
    await repo.dispatch(cmd('renameWorld', worldId, { name: 'Later' }, '2026-11-28T13:00:00.000Z'));
    expect(await hasCommandsSinceExport(db)).toBe(true);
  });
});

describe('exportReminder', () => {
  it('is due after 7 days with changes since the last export', async () => {
    const { db, repo } = await migrated();
    const { exportReminder } = await import('./stats');
    await exportAll({ repo, appVersion: 'test', now: () => new Date('2026-11-01T00:00:00Z') });
    expect((await exportReminder(db, Date.parse('2026-11-20T00:00:00Z'))).due).toBe(false); // no changes
    const worldId = repo.current().worlds[0].world!.id;
    await repo.dispatch(cmd('renameWorld', worldId, { name: 'x' }, '2026-11-02T00:00:00.000Z'));
    expect((await exportReminder(db, Date.parse('2026-11-05T00:00:00Z'))).due).toBe(false); // 4 days
    const r = await exportReminder(db, Date.parse('2026-11-20T00:00:00Z'));
    expect(r).toMatchObject({ due: true, daysSince: 19, lastExportAt: '2026-11-01T00:00:00.000Z' });
  });
});
