import { describe, expect, it } from 'vitest';
import { SNAPSHOT_SCHEMA_VERSION } from '@satisfactories/model';
import { SnapshotLockedError, SnapshotNotOpenError } from '../errors';
import { generateSyntheticSnapshot } from '../synthetic';
import { ddl, loadSqlite, memoryEngine } from '../test/helpers';
import { META_SCHEMA_VERSION_KEY, configureConnection } from './db';
import {
  createEngine,
  encodeWorldName,
  isLockError,
  legacyWorldPath,
  snapshotPath,
  worldDir,
  worldFromPath,
  worldPath,
} from './engine';
import type { FileStore } from './files';
import { POINT_INDEX, REPLACED_CATEGORY_INDEX } from './queries';

const gen = (world: string, generation: number) =>
  generateSyntheticSnapshot({ saveIdentifier: world, preset: 'small', generation });

const snapFiles = (fs: FileStore, world: string) =>
  fs
    .list()
    .filter((p) => p.startsWith(worldDir(world)) && !p.endsWith('/manifest.sqlite3'))
    .sort();

describe('world file names', () => {
  it('encodes to filename-safe characters and round-trips', () => {
    for (const id of ['simple', 'My World #2', 'a/b\\c:d*e?f"g<h>i|j', 'ünïcødé 🚂', "it's (fine)!~"]) {
      const enc = encodeWorldName(id);
      expect(enc).toMatch(/^[A-Za-z0-9._%-]+$/);
      expect(worldFromPath(worldPath(id))).toBe(id);
      expect(worldFromPath(legacyWorldPath(id))).toBe(id);
      expect(worldFromPath(snapshotPath(id, 'snap'))).toBeNull();
    }
    expect(worldPath('x')).toBe('/worlds/x/manifest.sqlite3');
    expect(snapshotPath('x', 's/1')).toBe('/worlds/x/snap-s%2F1.sqlite3');
    expect(snapshotPath('x', 's', 2)).toBe('/worlds/x/snap-s.2.sqlite3');
    expect(worldFromPath('/worlds/x/manifest.sqlite3-journal')).toBeNull();
    expect(worldFromPath('/worlds/x.sqlite3-journal')).toBeNull();
    expect(() => encodeWorldName('')).toThrow();
  });
});

describe('engine on the in-memory fallback', () => {
  it('reports memory VFS when no pool is installed', async () => {
    const { engine: e } = memoryEngine();
    const s = await e.status();
    expect(s).toMatchObject({ vfs: 'memory', persistent: false, locked: false, openWorld: null });
    expect(s.sqliteVersion).toMatch(/^3\./);
  });

  it('falls back to memory when the pool install fails for a non-lock reason', async () => {
    const { engine: e } = memoryEngine({
      devValidate: false,
      installPool: async () => {
        throw new Error('Missing required OPFS APIs.');
      },
    });
    const s = await e.status();
    expect(s).toMatchObject({ vfs: 'memory', persistent: false, locked: false });
    expect(s.vfsError).toMatch(/Missing required OPFS APIs/);
    expect((await e.open('w')).persistent).toBe(false);
  });

  it('opens, writes, lists, closes, reopens and deletes worlds', async () => {
    const { engine: e, files } = memoryEngine();
    await expect(e.getCurrentSnapshot()).rejects.toBeInstanceOf(SnapshotNotOpenError);
    expect(await e.open('world A')).toEqual({ saveIdentifier: 'world A', persistent: false, created: true, recreated: false });
    const { snapshot, tables } = gen('world A', 0);
    const t = await e.writeSnapshot(snapshot, tables);
    expect(t.validated).toBe(true); // devValidate default
    for (const k of ['validate', 'create', 'buildable', 'indexes', 'buildable_rtree', 'flip', 'prune', 'rotate']) {
      expect(t.tables[k], k).toBeTypeOf('number');
    }
    await e.close();
    expect((await e.open('world A')).created).toBe(false);
    expect((await e.getCurrentSnapshot())?.id).toBe(snapshot.id);
    expect(await e.tableCounts(snapshot.id)).toMatchObject({ buildable: 5_000, edge: 10_000 });
    await e.open('world B');
    expect((await e.status()).openWorld).toBe('world B');
    expect(await e.listWorlds()).toEqual([
      { saveIdentifier: 'world A', path: '/worlds/world%20A/manifest.sqlite3' },
      { saveIdentifier: 'world B', path: '/worlds/world%20B/manifest.sqlite3' },
    ]);
    expect(await e.deleteWorld('world A')).toBe(true);
    expect(files().list().some((p) => p.startsWith(worldDir('world A')))).toBe(false);
    expect((await e.listWorlds()).map((w) => w.saveIdentifier)).toEqual(['world B']);
    expect(await e.deleteWorld('world B')).toBe(true);
    expect(await e.deleteWorld('world B')).toBe(false);
    expect((await e.status()).openWorld).toBeNull();
  });

  it('debugQuery is gated', async () => {
    const { engine: dev } = memoryEngine();
    await dev.open('d');
    expect(await dev.debugQuery('SELECT 1 AS one')).toEqual([{ one: 1 }]);
    const a = gen('d', 0);
    await dev.writeSnapshot(a.snapshot, a.tables);
    expect(await dev.debugQuery('SELECT count(*) AS n FROM manifest.snapshot')).toEqual([{ n: 1 }]);
    const { engine: prod } = memoryEngine({ allowDebugQuery: false });
    await prod.open('p');
    await expect(prod.debugQuery('SELECT 1')).rejects.toThrow(/dev builds/);
  });
});

describe('one file per snapshot', () => {
  const W = 'files';

  it('a third write deletes the oldest file; reads go to the right file', async () => {
    const { engine: e, files } = memoryEngine({ devValidate: false });
    await e.open(W);
    const [a, b, c] = [gen(W, 0), gen(W, 1), gen(W, 2)];
    await e.writeSnapshot(a.snapshot, a.tables);
    expect(snapFiles(files(), W)).toEqual([snapshotPath(W, a.snapshot.id)]);
    await e.writeSnapshot(b.snapshot, b.tables);
    expect(snapFiles(files(), W)).toEqual([snapshotPath(W, a.snapshot.id), snapshotPath(W, b.snapshot.id)].sort());
    const third = await e.writeSnapshot(c.snapshot, c.tables);
    expect(snapFiles(files(), W)).toEqual([snapshotPath(W, b.snapshot.id), snapshotPath(W, c.snapshot.id)].sort());
    expect(third.tables.prune).toBeTypeOf('number');
    expect((await e.listSnapshots()).map((s) => [s.id, s.status])).toEqual([
      [b.snapshot.id, 'previous'],
      [c.snapshot.id, 'current'],
    ]);
    // The previous snapshot stays readable; the dropped one reads as empty.
    expect((await e.tableCounts(b.snapshot.id)).buildable).toBe(5_000);
    expect(await e.countByCategory(a.snapshot.id)).toEqual({});
    expect((await e.tableCounts(a.snapshot.id)).edge).toBe(0);
    // Keys of the previous snapshot don't leak into current-snapshot reads.
    expect(await e.buildablesByKeys(c.snapshot.id, b.tables.buildable!.slice(0, 3).map((r) => r.key))).toEqual([]);
    // buildablePoints reads the right file, and a dropped snapshot reads as empty.
    const prod = (t: typeof b) => t.tables.buildable!.filter((r) => r.category === 'production').length;
    expect((await e.buildablePoints(b.snapshot.id, ['production'])).length).toBe(prod(b));
    expect((await e.buildablePoints(c.snapshot.id, ['production'])).length).toBe(prod(c));
    expect(await e.buildablePoints(a.snapshot.id, ['production'])).toEqual([]);
  });

  it('a failed load leaves no file and the manifest unchanged', async () => {
    const { engine: e, files } = memoryEngine({ devValidate: false });
    await e.open(W);
    const a = gen(W, 0);
    await e.writeSnapshot(a.snapshot, a.tables);
    const before = files().list().sort();
    const b = gen(W, 1);
    const dup = [b.tables.buildable![0], b.tables.buildable![0]];
    await expect(e.writeSnapshot(b.snapshot, { ...b.tables, buildable: dup })).rejects.toThrow(/UNIQUE/);
    expect(files().list().sort()).toEqual(before);
    expect((await e.listSnapshots()).map((s) => [s.id, s.status])).toEqual([[a.snapshot.id, 'current']]);
    expect((await e.tableCounts(a.snapshot.id)).buildable).toBe(5_000);
  });

  it('validation rejects bad rows before any file is created', async () => {
    const { engine: e, files } = memoryEngine({ devValidate: true });
    await e.open(W);
    const before = files().list().sort();
    const b = gen(W, 1);
    const bad = [{ ...b.tables.buildable![0], category: 'spaceship' }] as never;
    await expect(e.writeSnapshot(b.snapshot, { buildable: bad })).rejects.toThrow(/buildable\[0\]/);
    expect(files().list().sort()).toEqual(before);
  });

  it('rewriting the current snapshot id replaces it in place and keeps previous', async () => {
    const { engine: e, files } = memoryEngine({ devValidate: false });
    await e.open(W);
    const [a, b] = [gen(W, 0), gen(W, 1)];
    await e.writeSnapshot(a.snapshot, a.tables);
    await e.writeSnapshot(b.snapshot, b.tables);
    await e.writeSnapshot(b.snapshot, { buildable: b.tables.buildable!.slice(0, 10) });
    expect((await e.listSnapshots()).map((s) => [s.id, s.status])).toEqual([
      [a.snapshot.id, 'previous'],
      [b.snapshot.id, 'current'],
    ]);
    expect((await e.tableCounts(b.snapshot.id)).buildable).toBe(10);
    expect(snapFiles(files(), W)).toEqual([snapshotPath(W, a.snapshot.id), snapshotPath(W, b.snapshot.id, 2)].sort());
  });

  it('compareWithPrevious reads the previous file through ATTACH', async () => {
    const { engine: e } = memoryEngine({ devValidate: false });
    await e.open(W);
    expect(await e.compareWithPrevious()).toBeNull();
    const [a, b] = [gen(W, 0), gen(W, 1)];
    await e.writeSnapshot(a.snapshot, { ...a.tables, edge: a.tables.edge!.slice(0, 7) });
    expect(await e.compareWithPrevious()).toMatchObject({ currentId: a.snapshot.id, previousId: null, previous: null });
    await e.writeSnapshot(b.snapshot, b.tables);
    const cmp = await e.compareWithPrevious();
    expect(cmp).toMatchObject({ currentId: b.snapshot.id, previousId: a.snapshot.id });
    expect(cmp!.tables.edge).toBe(10_000);
    expect(cmp!.previous!.edge).toBe(7);
    expect(cmp!.previous!.buildable).toBe(5_000);
    // Detached again: a second call works.
    expect((await e.compareWithPrevious())!.previous!.edge).toBe(7);
  });

  it('removes orphaned snapshot files on open', async () => {
    const { engine: e, files } = memoryEngine({ devValidate: false });
    await e.open(W);
    const a = gen(W, 0);
    await e.writeSnapshot(a.snapshot, a.tables);
    await e.close();
    const orphan = files().open(snapshotPath(W, 'half-written'));
    orphan.exec('CREATE TABLE x (a)');
    orphan.close();
    expect(snapFiles(files(), W)).toHaveLength(2);
    await e.open(W);
    expect(snapFiles(files(), W)).toEqual([snapshotPath(W, a.snapshot.id)]);
    expect((await e.getCurrentSnapshot())?.id).toBe(a.snapshot.id);
  });

  it('a snapshot file written without the map\'s covering index gets it on open, same points', async () => {
    const { engine: e, files } = memoryEngine({ devValidate: false });
    await e.open(W);
    const a = gen(W, 0);
    await e.writeSnapshot(a.snapshot, a.tables);
    const cats = ['production', 'extractor', 'generator', 'station'] as const;
    const before = await e.buildablePoints(a.snapshot.id, [...cats]);
    await e.close();
    // An older file: the narrower index it used to have, and no covering one.
    const old = files().open(snapshotPath(W, a.snapshot.id));
    old.exec(`DROP INDEX ${POINT_INDEX}; CREATE INDEX ${REPLACED_CATEGORY_INDEX} ON buildable (snapshot_id, category);`);
    old.close();
    await e.open(W);
    const after = await e.buildablePoints(a.snapshot.id, [...cats]);
    expect(after.length).toBeGreaterThan(0);
    const byKey = (p: { key: string }, q: { key: string }) => p.key.localeCompare(q.key);
    expect([...after].sort(byKey)).toEqual([...before].sort(byKey));
    await e.close();
    const check = files().open(snapshotPath(W, a.snapshot.id));
    const indexCount = (name: string) =>
      check.selectValue("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = ?", [name]);
    expect(indexCount(POINT_INDEX)).toBe(1);
    expect(indexCount(REPLACED_CATEGORY_INDEX)).toBe(0);
    check.close();
  });

  it('a schema version change drops the world folder and recreates the manifest', async () => {
    const { engine: e, files } = memoryEngine({ devValidate: false });
    await e.open(W);
    const a = gen(W, 0);
    await e.writeSnapshot(a.snapshot, a.tables);
    await e.close();
    const m = files().open(worldPath(W));
    m.exec({ sql: 'UPDATE meta SET value = ? WHERE key = ?', bind: ['0', META_SCHEMA_VERSION_KEY] });
    m.close();
    expect(await e.open(W)).toMatchObject({ created: false, recreated: true });
    expect(snapFiles(files(), W)).toEqual([]);
    expect(await e.getCurrentSnapshot()).toBeNull();
    const v = files().open(worldPath(W));
    expect(v.selectValue('SELECT value FROM meta WHERE key = ?', [META_SCHEMA_VERSION_KEY])).toBe(
      String(SNAPSHOT_SCHEMA_VERSION),
    );
    v.close();
  });

  it('a newer schema version also recreates', async () => {
    const { engine: e, files } = memoryEngine();
    await e.open(W);
    await e.close();
    const { engine: e2 } = memoryEngine({ schemaVersion: SNAPSHOT_SCHEMA_VERSION + 1, memoryFiles: () => files() });
    expect((await e2.open(W)).recreated).toBe(true);
  });

  it('a Step 4 single-file world is dropped on open (re-import needed)', async () => {
    const { engine: e, files } = memoryEngine();
    await e.status();
    const legacy = files().open(legacyWorldPath(W));
    configureConnection(legacy);
    legacy.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)');
    legacy.close();
    expect((await e.listWorlds()).map((w) => w.path)).toEqual([legacyWorldPath(W)]);
    expect(await e.open(W)).toMatchObject({ created: false, recreated: true });
    expect(files().exists(legacyWorldPath(W))).toBe(false);
    expect((await e.listWorlds()).map((w) => w.path)).toEqual([worldPath(W)]);
  });
});

describe('engine when another tab holds the pool', () => {
  const lockErr = Object.assign(new Error('Access Handles cannot be created if there is another open Access Handle'), {
    name: 'NoModificationAllowedError',
  });

  it('classifies lock errors', () => {
    expect(isLockError(lockErr)).toBe(true);
    expect(isLockError(new Error('Missing required OPFS APIs.'))).toBe(false);
  });

  it('open() rejects with SnapshotLockedError and status says locked', async () => {
    const e = createEngine({
      ddl,
      loadSqlite,
      devValidate: false,
      allowDebugQuery: false,
      installPool: async () => {
        throw lockErr;
      },
    });
    await expect(e.open('w')).rejects.toBeInstanceOf(SnapshotLockedError);
    await expect(e.listWorlds()).rejects.toBeInstanceOf(SnapshotLockedError);
    expect(await e.status()).toMatchObject({ locked: true, vfs: 'opfs-sahpool' });
  });

  it('skips the pool install while the Web Lock is held, and retryLock() takes it once free', async () => {
    let held = true;
    let installs = 0;
    const { engine: e } = memoryEngine({
      acquirePoolLock: async () => !held,
      installPool: async () => {
        installs++;
        throw new Error('Missing required OPFS APIs.'); // stand-in: lands on the memory fallback
      },
    });
    expect(await e.status()).toMatchObject({ locked: true });
    expect(installs).toBe(0);
    await expect(e.open('w')).rejects.toBeInstanceOf(SnapshotLockedError);
    expect(await e.retryLock()).toMatchObject({ locked: true });
    expect(installs).toBe(0);
    held = false;
    expect(await e.retryLock()).toMatchObject({ locked: false });
    expect(installs).toBe(1);
    expect((await e.open('w')).saveIdentifier).toBe('w');
    // No-op when not locked.
    await e.retryLock();
    expect(installs).toBe(1);
    expect((await e.status()).openWorld).toBe('w');
  });

  it('releases the Web Lock when the install fails and the store falls back to memory', async () => {
    let releases = 0;
    const { engine: e } = memoryEngine({
      acquirePoolLock: async () => true,
      releasePoolLock: () => releases++,
      installPool: async () => {
        throw new Error('Missing required OPFS APIs.');
      },
    });
    expect(await e.status()).toMatchObject({ locked: false, vfs: 'memory' });
    expect(releases).toBe(1);
  });

  it('retryLock() after an install lock error tries the install again', async () => {
    let fail = true;
    const e = createEngine({
      ddl,
      loadSqlite,
      devValidate: false,
      allowDebugQuery: false,
      installPool: async () => {
        if (fail) throw lockErr;
        throw new Error('Missing required OPFS APIs.');
      },
    });
    expect((await e.status()).locked).toBe(true);
    fail = false;
    expect(await e.retryLock()).toMatchObject({ locked: false, vfs: 'memory' });
  });
});
