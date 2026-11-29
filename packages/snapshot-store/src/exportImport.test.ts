import { describe, expect, it } from 'vitest';
import { exportSnapshotTables, importSnapshotTables } from './exportImport';
import { generateSyntheticSnapshot } from './synthetic';
import { ddl, loadSqlite } from './test/helpers';
import { createEngine } from './worker/engine';

const memoryEngine = () => createEngine({ ddl, loadSqlite, devValidate: true, allowDebugQuery: true });

describe('exportSnapshotTables / importSnapshotTables', () => {
  it('returns null for a world with no snapshot DB or no current snapshot', async () => {
    const e = memoryEngine();
    expect(await exportSnapshotTables(e, 'missing')).toBeNull();
    await e.open('empty');
    expect(await exportSnapshotTables(e, 'empty')).toBeNull();
  });

  it('round-trips the current snapshot into another world and keeps the open world', async () => {
    const e = memoryEngine();
    const first = generateSyntheticSnapshot({ saveIdentifier: 'src', preset: 'small', generation: 0 });
    const second = generateSyntheticSnapshot({ saveIdentifier: 'src', preset: 'small', generation: 1 });
    await e.open('src');
    await e.writeSnapshot(first.snapshot, first.tables, { validate: true });
    await e.writeSnapshot(second.snapshot, second.tables, { validate: true });
    await e.open('other');

    const exported = await exportSnapshotTables(e, 'src');
    expect(exported?.snapshot.id).toBe(second.snapshot.id);
    expect(exported?.tables.buildable).toHaveLength(second.tables.buildable!.length);
    expect((await e.status()).openWorld).toBe('other');

    // JSON round-trip, like the export file.
    const viaJson = JSON.parse(JSON.stringify(exported));
    await importSnapshotTables(e, 'dest', viaJson);
    expect((await e.status()).openWorld).toBe('other');

    await e.open('dest');
    const snaps = await e.listSnapshots();
    expect(snaps.map((s) => [s.id, s.status])).toEqual([[second.snapshot.id, 'current']]);
    const srcCounts = await (async () => {
      await e.open('src');
      return e.tableCounts(second.snapshot.id);
    })();
    await e.open('dest');
    expect(await e.tableCounts(second.snapshot.id)).toEqual(srcCounts);
    const again = await exportSnapshotTables(e, 'dest');
    expect(again?.tables).toEqual(exported?.tables);
  });

  it('restores an export written before schema v3 (component rows without connection_state)', async () => {
    const e = memoryEngine();
    const s = generateSyntheticSnapshot({ saveIdentifier: 'old', preset: 'small' });
    const v2Components = s.tables.component!.map(({ connection_state: _drop, ...row }) => row);
    const v2Export = JSON.parse(JSON.stringify({ snapshot: s.snapshot, tables: { ...s.tables, component: v2Components } }));
    await importSnapshotTables(e, 'old', v2Export);
    await e.open('old');
    const rows = await e.snapshotTableRows(s.snapshot.id);
    expect(rows.component).toHaveLength(v2Components.length);
    expect(rows.component.every((c) => (c as { connection_state: unknown }).connection_state === null)).toBe(true);
  });

  it('snapshotTableRows can read just the tables asked for, ignoring unknown names', async () => {
    const e = memoryEngine();
    const s = generateSyntheticSnapshot({ saveIdentifier: 'some', preset: 'small' });
    await e.open('some');
    await e.writeSnapshot(s.snapshot, s.tables, { validate: true });
    const rows = await e.snapshotTableRows(s.snapshot.id, ['resource_node', 'map_marker', 'not_a_table; DROP TABLE buildable']);
    expect(Object.keys(rows)).toEqual(['resource_node']);
    expect(rows.resource_node).toHaveLength(s.tables.resource_node!.length);
    expect((await e.tableCounts(s.snapshot.id)).buildable).toBe(s.tables.buildable!.length);
  });

  it('import with null deletes the world snapshot DB', async () => {
    const e = memoryEngine();
    const s = generateSyntheticSnapshot({ saveIdentifier: 'gone', preset: 'small' });
    await e.open('gone');
    await e.writeSnapshot(s.snapshot, s.tables, { validate: true });
    await importSnapshotTables(e, 'gone', null);
    expect((await e.listWorlds()).map((w) => w.saveIdentifier)).not.toContain('gone');
  });

  it('keeps the existing snapshot when the imported one fails to write', async () => {
    const e = memoryEngine();
    const kept = generateSyntheticSnapshot({ saveIdentifier: 'w', preset: 'small' });
    await e.open('w');
    await e.writeSnapshot(kept.snapshot, kept.tables, { validate: true });
    const before = await e.tableCounts(kept.snapshot.id);
    await e.open('other');

    const bad = generateSyntheticSnapshot({ saveIdentifier: 'w', preset: 'small', generation: 1 });
    const broken = { snapshot: bad.snapshot, tables: { ...bad.tables, buildable: [{ nope: true }] } } as never;
    await expect(importSnapshotTables(e, 'w', broken)).rejects.toThrow();

    expect((await e.status()).openWorld).toBe('other');
    await e.open('w');
    expect((await e.getCurrentSnapshot())?.id).toBe(kept.snapshot.id);
    expect(await e.tableCounts(kept.snapshot.id)).toEqual(before);
  });
});
