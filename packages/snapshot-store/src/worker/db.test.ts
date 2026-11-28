import { describe, expect, it } from 'vitest';
import { SNAPSHOT_SCHEMA_VERSION } from '@satisfactories/model';
import { generateSyntheticSnapshot } from '../synthetic';
import { ddl, loadSqlite, loadedSnapshotDb } from '../test/helpers';
import {
  META_SCHEMA_VERSION_KEY,
  META_SNAPSHOT_ID_KEY,
  applyManifestSchema,
  configureConnection,
  flipManifest,
  insertRows,
  insertRowsBatched,
  inspectManifest,
  manifestFiles,
} from './db';
import { splitDdl, splitStatements } from './ddl';
import { listSnapshots, tableCounts } from './queries';

type Q = { selectValue: (sql: string, bind?: never) => unknown };
const count = (db: Q, sql: string, bind?: unknown[]) => Number(db.selectValue(sql, bind as never));
const split = splitDdl(ddl);
const gen = (generation: number) => generateSyntheticSnapshot({ saveIdentifier: 'world-1', preset: 'small', generation });

async function memDb(name: string) {
  const s = await loadSqlite();
  const db = new s.oo1.DB(`file:/dbtest/${name}-${Math.random()}?vfs=memdb`, 'c');
  configureConnection(db);
  return db;
}

describe('splitDdl', () => {
  it('puts meta + snapshot in the manifest and every data table in the snapshot file', () => {
    const tablesOf = (sql: string) =>
      splitStatements(sql).map((s) => /CREATE\s+TABLE\s+(?:IF NOT EXISTS\s+)?(\w+)/i.exec(s)?.[1]);
    expect(tablesOf(split.manifest)).toEqual(['meta', 'snapshot']);
    const snap = tablesOf(split.snapTables);
    expect(snap).toContain('meta');
    expect(snap).toContain('buildable');
    expect(snap).toContain('edge');
    expect(snap).not.toContain('snapshot');
  });

  it('strips primary keys and indexes from the load DDL and builds them afterwards', () => {
    expect(split.snapTables).not.toMatch(/PRIMARY KEY\s*\(/i); // no table-level keys left
    expect(split.snapTables).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX|VIRTUAL/i);
    expect(split.primaryKeys.edge).toEqual(['snapshot_id', 'from_component_id', 'to_component_id']);
    // buildable and component keep their INTEGER PRIMARY KEY (the rowid) in the load DDL.
    expect(split.primaryKeys.buildable).toBeUndefined();
    expect(split.snapTables).toMatch(/CREATE TABLE IF NOT EXISTS buildable \(\s*id INTEGER PRIMARY KEY NOT NULL/);
    expect(split.snapIndexes.some((s) => /CREATE UNIQUE INDEX IF NOT EXISTS idx_buildable_snapshot_key/.test(s))).toBe(true);
    expect(split.primaryKeys.platform).toEqual(['snapshot_id', 'key']);
    expect(split.snapIndexes.some((s) => /CREATE UNIQUE INDEX IF NOT EXISTS pk_edge ON edge/.test(s))).toBe(true);
    expect(split.snapIndexes.some((s) => /idx_edge_snapshot_from_buildable/.test(s))).toBe(true);
    expect(split.snapIndexes.at(-1)).toMatch(/VIRTUAL TABLE IF NOT EXISTS buildable_rtree/);
    // The meta key stays a real primary key.
    expect(split.snapTables).toMatch(/key TEXT PRIMARY KEY NOT NULL/);
  });

  it('keeps inline primary keys when deferral is off', () => {
    const keep = splitDdl(ddl, { deferPrimaryKeys: false });
    expect(keep.snapTables).toMatch(/PRIMARY KEY \(snapshot_id, from_component_id, to_component_id\)/);
    expect(keep.primaryKeys).toEqual({});
  });
});

describe('manifest schema', () => {
  it('is empty, then current once applied; another version is stale', async () => {
    const db = await memDb('m');
    expect(inspectManifest(db)).toEqual({ state: 'empty', storedVersion: null });
    applyManifestSchema(db, split);
    expect(inspectManifest(db)).toEqual({ state: 'current', storedVersion: String(SNAPSHOT_SCHEMA_VERSION) });
    expect(inspectManifest(db, SNAPSHOT_SCHEMA_VERSION + 1).state).toBe('stale');
    expect(count(db, "SELECT count(*) FROM sqlite_master WHERE name = 'buildable'")).toBe(0);
    db.close();
  });

  it('a file with foreign tables is stale', async () => {
    const db = await memDb('junk');
    db.exec('CREATE TABLE junk (a); INSERT INTO junk VALUES (1);');
    expect(inspectManifest(db).state).toBe('stale');
    db.close();
  });
});

describe('insertRows', () => {
  const tileRows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ snapshot_id: 'x', tile_x: i, tile_y: 0, z_bucket: 0, count: i }));

  it('handles counts that are not a multiple of the batch size, single-row and batched', async () => {
    for (const batch of [1, 200]) {
      const db = await memDb(`ins-${batch}`);
      db.exec(split.snapTables);
      const rows = tileRows(1_003);
      if (batch === 1) insertRows(db, 'foundation_tile', rows);
      else insertRowsBatched(db, 'foundation_tile', rows, 'y', batch);
      expect(count(db, 'SELECT count(*) FROM foundation_tile')).toBe(1_003);
      expect(count(db, 'SELECT sum(count) FROM foundation_tile')).toBe((1_002 * 1_003) / 2);
      if (batch > 1) expect(count(db, "SELECT count(*) FROM foundation_tile WHERE snapshot_id = 'y'")).toBe(1_003);
      db.close();
    }
  });

  it('stores booleans as 0/1 and quotes reserved column names', async () => {
    const db = await memDb('bool');
    db.exec(split.snapTables);
    insertRows(db, 'platform', [{ snapshot_id: 's', key: 'p', station_key: 'st', index: 2, medium: 'solid', mode: 'load' }]);
    insertRows(db, 'vehicle_route_station', [{ snapshot_id: 's', vehicle_key: 'v', seq: 0, station_key: 'st', inferred: true }]);
    expect(db.selectValue('SELECT "index" FROM platform')).toBe(2);
    expect(db.selectValue('SELECT inferred FROM vehicle_route_station')).toBe(1);
    db.close();
  });
});

describe('loadSnapshotFile', () => {
  it('loads every table, builds indexes and the R*Tree over every buildable, and records the snapshot id', async () => {
    const a = gen(0);
    const { db, timings, rows } = await loadedSnapshotDb(a.snapshot, a.tables);
    for (const t of ['create', 'buildable', 'edge', 'pk_indexes', 'indexes', 'buildable_rtree', 'check']) {
      expect(timings[t], t).toBeTypeOf('number');
    }
    expect(rows.buildable).toBe(a.tables.buildable!.length);
    expect(rows.buildable_rtree).toBe(a.tables.buildable!.length);
    expect(count(db, 'SELECT count(*) FROM buildable_rtree')).toBe(a.tables.buildable!.length);
    expect(tableCounts(db, a.snapshot.id, ['buildable', 'edge', 'component', 'foundation_tile'])).toEqual({
      buildable: a.tables.buildable!.length,
      edge: a.tables.edge!.length,
      component: a.tables.component!.length,
      foundation_tile: a.tables.foundation_tile!.length,
    });
    const indexes = db.selectValues("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name") as string[];
    expect(indexes).toEqual(expect.arrayContaining(['idx_buildable_snapshot_key', 'pk_edge', 'idx_edge_snapshot_to_buildable']));
    expect(db.selectValue('SELECT value FROM meta WHERE key = ?', [META_SNAPSHOT_ID_KEY])).toBe(a.snapshot.id);
    expect(db.selectValue('SELECT value FROM meta WHERE key = ?', [META_SCHEMA_VERSION_KEY])).toBe(
      String(SNAPSHOT_SCHEMA_VERSION),
    );
    // The secondary index is used for edge lookups by buildable.
    const plan = db
      .selectObjects("EXPLAIN QUERY PLAN SELECT * FROM edge WHERE snapshot_id = 'x' AND to_buildable_id = 1")
      .map((r) => String(r.detail));
    expect(plan.join(' ')).toMatch(/idx_edge_snapshot_to_buildable/);
    db.close();
  });

  it('forces snapshot_id on rows to the snapshot being written', async () => {
    const a = gen(0);
    const rows = a.tables.buildable!.slice(0, 3).map((r) => ({ ...r, snapshot_id: 'wrong' }));
    const { db } = await loadedSnapshotDb(a.snapshot, { buildable: rows });
    expect(count(db, "SELECT count(*) FROM buildable WHERE snapshot_id = 'wrong'")).toBe(0);
    expect(count(db, 'SELECT count(*) FROM buildable WHERE snapshot_id = ?', [a.snapshot.id])).toBe(3);
    db.close();
  });

  it('rejects duplicate keys, with deferred and with inline primary keys', async () => {
    const b = gen(1);
    const dup = [b.tables.buildable![0], b.tables.buildable![0]];
    for (const deferPrimaryKeys of [true, false]) {
      await expect(loadedSnapshotDb(b.snapshot, { buildable: dup }, { deferPrimaryKeys })).rejects.toThrow(/UNIQUE/);
    }
  });

  it('gives the same rows with single-row INSERTs and an x-ordered R*Tree', async () => {
    const a = gen(0);
    const one = await loadedSnapshotDb(a.snapshot, a.tables, { insertBatch: 1, rtreeOrdered: true });
    const many = await loadedSnapshotDb(a.snapshot, a.tables);
    const dump = (d: typeof one.db) => d.selectValues('SELECT key FROM buildable ORDER BY key').join(',');
    expect(dump(many.db)).toBe(dump(one.db));
    expect(many.rows).toEqual(one.rows);
    one.db.close();
    many.db.close();
  });
});

describe('flipManifest', () => {
  async function manifest() {
    const db = await memDb('flip');
    applyManifestSchema(db, split);
    return db;
  }

  it('rotates current → previous and drops anything older', async () => {
    const m = await manifest();
    const [a, b, c] = [gen(0), gen(1), gen(2)];
    expect(flipManifest(m, a.snapshot, '/w/a')).toEqual([]);
    expect(flipManifest(m, b.snapshot, '/w/b')).toEqual([]);
    expect(listSnapshots(m).map((s) => [s.id, s.status])).toEqual([
      [a.snapshot.id, 'previous'],
      [b.snapshot.id, 'current'],
    ]);
    expect(flipManifest(m, c.snapshot, '/w/c')).toEqual(['/w/a']);
    expect(listSnapshots(m).map((s) => [s.id, s.status])).toEqual([
      [b.snapshot.id, 'previous'],
      [c.snapshot.id, 'current'],
    ]);
    expect([...manifestFiles(m).entries()].sort()).toEqual(
      [
        [b.snapshot.id, '/w/b'],
        [c.snapshot.id, '/w/c'],
      ].sort(),
    );
    m.close();
  });

  it('rewriting the current id replaces it in place and keeps previous', async () => {
    const m = await manifest();
    const [a, b] = [gen(0), gen(1)];
    flipManifest(m, a.snapshot, '/w/a');
    flipManifest(m, b.snapshot, '/w/b');
    expect(flipManifest(m, b.snapshot, '/w/b.2')).toEqual(['/w/b']);
    expect(listSnapshots(m).map((s) => [s.id, s.status])).toEqual([
      [a.snapshot.id, 'previous'],
      [b.snapshot.id, 'current'],
    ]);
    expect(manifestFiles(m).get(b.snapshot.id)).toBe('/w/b.2');
    m.close();
  });
});
