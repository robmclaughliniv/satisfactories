import { SNAPSHOT_SCHEMA_VERSION, type ImportProgress, type ImportResult, type SnapshotDiff as SnapshotDiffT, type SnapshotRow } from '@satisfactories/model';
import { SNAPSHOT_DATA_TABLES } from '../columns';
import { SnapshotLockedError, SnapshotNotOpenError } from '../errors';
import type { Db, SahPoolUtil, Sqlite3 } from '../sqlite';
import type {
  BBox,
  BuildableCategory,
  BuildablePoint,
  CategoryCounts,
  OpenResult,
  SnapshotComparison,
  SnapshotInput,
  SnapshotTables,
  StoreStatus,
  WorldInfo,
  WriteOptions,
  WriteTimings,
  FactoryFloors,
  FactoryFloorPlan,
  FactoryLines,
  FactoryMembership,
  FactoryShapeInput,
  FloorSettingsInput,
  MembershipPreview,
  UnassignedMachines,
  WorldPointCm,
  FactoryChangeSummary,
  ReconcileDecisionsSlice,
  ReconcileResult,
  SaveBalance,
  TimedDiff,
  HeavyNetworkKind,
  NetworkData,
  NetworkPathPoint,
  NetworkStop,
  ResourceNodePoint,
} from '../types';
import {
  applyManifestSchema,
  attachSnapshot,
  configureConnection,
  detachSnapshot,
  flipManifest,
  inspectManifest,
  loadSnapshotFile,
  manifestFiles,
  validateAll,
  type LoadOptions,
} from './db';
import { splitDdl } from './ddl';
import { POINT_INDEX, REPLACED_CATEGORY_INDEX } from './queries';
import { POOL_HEADROOM, memoryFileStore, poolFileStore, type FileStore } from './files';
import { runImport, type ImporterDeps, type StoreImportOptions } from './importSave';
import * as q from './queries';
import {
  bboxOf,
  diffSnapshots,
  factoryChangeSummaries as rulesChangeSummaries,
  reconcile as rulesReconcile,
  snapshotViewFromRows,
  worldBalance as rulesWorldBalance,
  worldMembership,
  type SnapshotView,
} from '@satisfactories/rules';
import type { ReferenceDataset } from '@satisfactories/reference';
import { floorPlanItems, floorPlanPathsIn } from '../floorPlan';
import { deriveLines, factoryLinesFrom, LINE_TABLES, type DerivedLines } from '../lines';

/** Columns the rules never read, left out of the derive's read (they come back as ''). */
const RULES_SKIP = { buildable: new Set(['class_path']) } as const;

type ReconcileDerived = NonNullable<Parameters<typeof rulesReconcile>[0]['derived']>;
/** `reconcile` only reads the derive; its type asks for mutable arrays, ours are readonly. */
const asReconcileDerived = (d: DerivedLines) => d as unknown as ReconcileDerived;
import {
  emptyTally,
  floorsFromRows,
  membershipFromRows,
  previewFromRows,
  unassignedFromRows,
  usablePolygon,
  UNASSIGNED_CATEGORIES,
  type MemberRow,
} from '../membership';

export const WORLD_DIR = '/worlds/';
export const MANIFEST_FILE = 'manifest.sqlite3';
export const DB_EXT = '.sqlite3';
/** Step 4 layout: one DB per world at `/worlds/<encoded>.sqlite3`. Removed on open. */
const LEGACY_EXT = '.sqlite3';

/** Encode an identifier so it is safe as a file name: only `[A-Za-z0-9._-]` and `%XX`. */
export function encodeWorldName(saveIdentifier: string): string {
  if (!saveIdentifier) throw new Error('saveIdentifier must be a non-empty string');
  return encodeURIComponent(saveIdentifier).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** The world's folder, `/worlds/<encoded>/`. */
export function worldDir(saveIdentifier: string): string {
  return `${WORLD_DIR}${encodeWorldName(saveIdentifier)}/`;
}

/** The world's manifest file. */
export function worldPath(saveIdentifier: string): string {
  return `${worldDir(saveIdentifier)}${MANIFEST_FILE}`;
}

export function legacyWorldPath(saveIdentifier: string): string {
  return `${WORLD_DIR}${encodeWorldName(saveIdentifier)}${LEGACY_EXT}`;
}

/** `snap-<encoded id>.sqlite3`, or `snap-<encoded id>.<n>.sqlite3` when that name is taken. */
export function snapshotPath(saveIdentifier: string, snapshotId: string, n = 1): string {
  const base = `${worldDir(saveIdentifier)}snap-${encodeWorldName(snapshotId)}`;
  return n <= 1 ? `${base}${DB_EXT}` : `${base}.${n}${DB_EXT}`;
}

/** The world a manifest path (or a Step 4 single-file path) belongs to. */
export function worldFromPath(path: string): string | null {
  if (!path.startsWith(WORLD_DIR)) return null;
  const rest = path.slice(WORLD_DIR.length);
  let enc: string;
  if (rest.endsWith(`/${MANIFEST_FILE}`)) enc = rest.slice(0, -MANIFEST_FILE.length - 1);
  else if (rest.endsWith(LEGACY_EXT) && !rest.includes('/')) enc = rest.slice(0, -LEGACY_EXT.length);
  else return null;
  if (enc.includes('/') || enc.length === 0) return null;
  try {
    return decodeURIComponent(enc);
  } catch {
    return null;
  }
}

/** Errors that mean "another context holds the pool" rather than "OPFS is unsupported". */
export function isLockError(err: unknown): boolean {
  const e = err as { name?: string; message?: string } | null;
  if (!e) return false;
  if (e.name === 'NoModificationAllowedError') return true;
  return /access handle|another open|locked|in use|another tab/i.test(String(e.message ?? ''));
}

export type EngineDeps = {
  loadSqlite: () => Promise<Sqlite3>;
  /** Install `opfs-sahpool`. Omit (or throw) to run on the in-memory fallback. Called again on `retryLock()`. */
  installPool?: (sqlite3: Sqlite3) => Promise<SahPoolUtil>;
  /**
   * Take the cross-tab lock that guards the pool (Web Locks). Resolves false when another tab
   * holds it, in which case the pool install is not attempted at all. Omit to skip the check.
   */
  acquirePoolLock?: () => Promise<boolean>;
  /** Let go of that lock: called when the install fails after taking it, so other tabs aren't shut out. */
  releasePoolLock?: () => void;
  ddl: string;
  /** Default for `writeSnapshot` validation. */
  devValidate: boolean;
  /** Allow `debugQuery` (dev builds only). */
  allowDebugQuery: boolean;
  schemaVersion?: number;
  /** Bulk-load tuning (bench and tests). */
  load?: LoadOptions;
  /** Defer primary keys to unique indexes built after the load (default true). */
  deferPrimaryKeys?: boolean;
  /** Override the in-memory fallback's file store (tests inspect it). */
  memoryFiles?: (sqlite3: Sqlite3) => FileStore;
  /**
   * The parser, importer and reference data for `importSave` (Step 6 §3). Called on the first
   * import only. Omit and `importSave` resolves `failed` (code `unknown`).
   */
  loadImporter?: () => Promise<ImporterDeps>;
  /**
   * The reference dataset for `factoryLines` (recipe names and rates). Default: a dynamic import
   * of `@satisfactories/reference`, so it only downloads the first time lines are asked for.
   */
  loadReference?: () => Promise<ReferenceDataset>;
};

type Open = {
  saveIdentifier: string;
  manifest: Db;
  /** Snapshot id → file path, mirrored from the manifest. */
  files: Map<string, string>;
  /** Open read connections by file path. */
  conns: Map<string, Db>;
};

const now = () => performance.now();

async function noImporter(): Promise<ImporterDeps> {
  throw new Error('This snapshot store was created without an importer.');
}

/**
 * Worker-side store state. The only code that touches SQLite. Exposed over Comlink by
 * `snapshot.worker.ts`; in tests it runs directly in Node on the in-memory (memdb) fallback.
 *
 * Layout per world: `/worlds/<id>/manifest.sqlite3` (`meta` + `snapshot`, with the
 * current/previous pointers and each snapshot's file) and one `snap-<snapshot id>.sqlite3`
 * per kept snapshot holding every per-snapshot table.
 */
export function createEngine(deps: EngineDeps) {
  const version = deps.schemaVersion ?? SNAPSHOT_SCHEMA_VERSION;
  const split = splitDdl(deps.ddl, { deferPrimaryKeys: deps.deferPrimaryKeys });
  // Snapshot files written before the map's covering index existed get it the first time they are
  // opened, once (a few hundred ms on a large save), so nobody has to re-import for it.
  const pointIndexSql = split.snapIndexes.find((s) => s.includes(POINT_INDEX));
  let sqlite3: Sqlite3 | null = null;
  let files: FileStore | null = null;
  let pool: SahPoolUtil | null = null;
  let locked = false;
  let vfsError: string | null = null;
  let ready: Promise<void> | null = null;
  let current: Open | null = null;
  let importer: Promise<ImporterDeps> | null = null;
  /** Phase 2.2: production/extractor/generator points of the last snapshot asked about (snapshots never change). */
  let unassignedCache: { snapshotId: string; rows: MemberRow[] } | null = null;
  // The whole-save line derive (track 1c): one per snapshot, kept while that snapshot is asked about.
  let linesCache: { snapshotId: string; derived: DerivedLines } | null = null;
  // Roadmap 4.2: resource nodes and extractor/generator slots of the last snapshot balanced.
  let balanceCache: { snapshotId: string; inputs: ReturnType<typeof q.balanceInputs> } | null = null;
  // Phase 3: the previous snapshot's line tables (read once through ATTACH), its derive (only the
  // change summaries' line rates need it) and the diff of the current pair.
  // After a write in this session the tables are null: the view and derive carry over from the
  // snapshot that was current before.
  let prevCache: { snapshotId: string; tables: SnapshotTables | null; view: SnapshotView; derived: DerivedLines | null } | null = null;
  // The line tables of the snapshot just written, kept until its first derive (no read back).
  let written: { snapshotId: string; tables: SnapshotTables } | null = null;
  let diffCache: { key: string; diff: SnapshotDiffT } | null = null;
  let reference: Promise<ReferenceDataset> | null = null;
  const loadReference = () =>
    (reference ??= (deps.loadReference ?? (() => import('@satisfactories/reference').then((m) => m.dataset)))().catch((err) => {
      reference = null;
      throw err;
    }));

  function init(): Promise<void> {
    ready ??= (async () => {
      sqlite3 ??= await deps.loadSqlite();
      locked = false;
      vfsError = null;
      if (!deps.installPool) {
        vfsError = 'opfs-sahpool not attempted';
      } else if (deps.acquirePoolLock && !(await deps.acquirePoolLock())) {
        locked = true;
        vfsError = 'Another tab holds the snapshot store lock.';
      } else {
        try {
          pool = await deps.installPool(sqlite3);
        } catch (err) {
          pool = null;
          locked = isLockError(err);
          vfsError = `${(err as Error)?.name ?? 'Error'}: ${(err as Error)?.message ?? String(err)}`;
          // Not using the pool (memory fallback, or a holder outside the lock): don't keep others out.
          deps.releasePoolLock?.();
        }
      }
      if (pool) files = poolFileStore(pool);
      else if (!locked) files ??= (deps.memoryFiles ?? memoryFileStore)(sqlite3);
    })();
    return ready;
  }

  function need(): Open {
    if (!current) throw new SnapshotNotOpenError();
    return current;
  }

  function store(): FileStore {
    if (locked || !files) throw new SnapshotLockedError();
    return files;
  }

  function closeConn(o: Open, path: string): void {
    o.conns.get(path)?.close();
    o.conns.delete(path);
  }

  function closeCurrent(): void {
    if (!current) return;
    for (const db of current.conns.values()) db.close();
    current.manifest.close();
    current = null;
  }

  function filesIn(fs: FileStore, dir: string): string[] {
    return fs.list().filter((p) => p.startsWith(dir));
  }

  /** Remove snapshot files (and stray journals) the manifest doesn't reference: leftovers of an interrupted write. */
  function removeOrphans(fs: FileStore, saveIdentifier: string, referenced: Iterable<string>): void {
    const dir = worldDir(saveIdentifier);
    const keep = new Set([worldPath(saveIdentifier), `${worldPath(saveIdentifier)}-journal`, ...referenced]);
    for (const p of filesIn(fs, dir)) if (!keep.has(p)) fs.unlink(p);
  }

  /** Read connection for a snapshot's file, or null if the world holds no such snapshot. */
  function dbFor(snapshotId: string): Db | null {
    const o = need();
    const path = o.files.get(snapshotId);
    if (!path) return null;
    let db = o.conns.get(path);
    if (!db) {
      db = store().open(path);
      configureConnection(db);
      if (pointIndexSql) {
        try {
          // IF NOT EXISTS: a no-op on files that have it. Then drop the narrower index it replaced,
          // which an older file still has (its pages go back to the file's free list for reuse).
          db.exec(`${pointIndexSql}; DROP INDEX IF EXISTS ${REPLACED_CATEGORY_INDEX};`);
        } catch {
          // Storage full or read-only: the queries still work, just slower.
        }
      }
      o.conns.set(path, db);
    }
    return db;
  }

  /**
   * Item class → the planner's item name (its legacy name where it has one, e.g. "Oil" for Crude
   * Oil, else the reference display name), so the page needs no reference data to match items.
   */
  let legacyName: Promise<(cls: string) => string | undefined> | null = null;
  async function itemNames(ref: ReferenceDataset, classes: readonly string[]): Promise<Record<string, string>> {
    legacyName ??= import('@satisfactories/reference').then((m) => m.classToLegacyName).catch(() => () => undefined);
    const legacy = await legacyName;
    const out: Record<string, string> = {};
    for (const c of classes) out[c] = legacy(c) ?? ref.items[c]?.displayName ?? c;
    return out;
  }

  /** The whole-save line derive of `snapshotId` (cached; the first call per snapshot pays for it). */
  async function derivedFor(snapshotId: string, db: Db): Promise<{ derived: DerivedLines; deriveMs: number | null }> {
    const ref = await loadReference();
    let deriveMs: number | null = null;
    if (linesCache?.snapshotId !== snapshotId) {
      const d0 = now();
      const tables = written?.snapshotId === snapshotId ? written.tables : (q.snapshotTablesJson(db, snapshotId, LINE_TABLES, null, RULES_SKIP) as SnapshotTables);
      written = null;
      linesCache = { snapshotId, derived: deriveLines(tables, ref) };
      deriveMs = now() - d0;
    }
    return { derived: linesCache.derived, deriveMs };
  }

  /** The current and previous snapshot rows and the current file's connection. */
  function currentPair(): { cur: SnapshotRow; prev: SnapshotRow | null; db: Db; prevPath: string | null } | null {
    const o = need();
    const cur = q.getSnapshotByStatus(o.manifest, 'current');
    if (!cur) return null;
    const db = dbFor(cur.id);
    if (!db) return null;
    const prev = q.getSnapshotByStatus(o.manifest, 'previous');
    const prevPath = prev ? o.files.get(prev.id) ?? null : null;
    return { cur, prev: prev && prevPath ? prev : null, db, prevPath };
  }

  /** The previous snapshot's line tables, read through `ATTACH` of its file on the current connection. */
  function previousView(db: Db, prev: SnapshotRow, prevPath: string): NonNullable<typeof prevCache> {
    if (prevCache && prevCache.snapshotId === prev.id) return prevCache;
    attachSnapshot(db, store().attachName(prevPath), 'previous');
    let tables: SnapshotTables;
    try {
      tables = q.snapshotTablesJson(db, prev.id, LINE_TABLES, 'previous', RULES_SKIP) as SnapshotTables;
    } finally {
      detachSnapshot(db, 'previous');
    }
    prevCache = { snapshotId: prev.id, tables, view: snapshotViewFromRows(tables), derived: null };
    return prevCache;
  }

  async function diffOf(pair: NonNullable<ReturnType<typeof currentPair>>): Promise<SnapshotDiffT | null> {
    if (!pair.prev || !pair.prevPath) return null;
    const key = `${pair.prev.id}>${pair.cur.id}`;
    if (diffCache?.key === key) return diffCache.diff;
    const { derived } = await derivedFor(pair.cur.id, pair.db);
    const prev = previousView(pair.db, pair.prev, pair.prevPath);
    const diff = diffSnapshots(prev.view, derived.view, { previous: pair.prev.id, current: pair.cur.id });
    diffCache = { key, diff };
    return diff;
  }

  function statusNow(): Omit<StoreStatus, 'storagePersisted' | 'estimate'> {
    return {
      vfs: pool || locked ? 'opfs-sahpool' : 'memory',
      persistent: !!pool || locked,
      locked,
      vfsError,
      sqliteVersion: sqlite3!.version.libVersion,
      openWorld: current?.saveIdentifier ?? null,
    };
  }

  // Serialize calls: open/close/write must never interleave across awaits.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
    return (...args: A) => {
      const run = chain.then(() => fn(...args));
      chain = run.catch(() => undefined);
      return run;
    };
  }

  const methods = {
    async status(): Promise<Omit<StoreStatus, 'storagePersisted' | 'estimate'>> {
      await init();
      return statusNow();
    },

    /**
     * Try again to take the pool after another tab held it. No-op unless `locked`. On success
     * the store works normally; the caller still has to `open()` a world.
     */
    async retryLock(): Promise<Omit<StoreStatus, 'storagePersisted' | 'estimate'>> {
      await init();
      if (locked) {
        ready = null;
        await init();
      }
      return statusNow();
    },

    async listWorlds(): Promise<WorldInfo[]> {
      await init();
      const fs = store();
      const byId = new Map<string, WorldInfo>();
      for (const path of fs.list()) {
        const id = worldFromPath(path);
        if (id === null) continue;
        // Prefer the manifest path over a leftover Step 4 file.
        if (!byId.has(id) || path.endsWith(MANIFEST_FILE)) byId.set(id, { saveIdentifier: id, path });
      }
      return [...byId.values()].sort((a, b) => a.saveIdentifier.localeCompare(b.saveIdentifier));
    },

    async deleteWorld(saveIdentifier: string): Promise<boolean> {
      await init();
      const fs = store();
      if (current?.saveIdentifier === saveIdentifier) closeCurrent();
      const legacy = legacyWorldPath(saveIdentifier);
      const paths = [...filesIn(fs, worldDir(saveIdentifier)), ...[legacy, `${legacy}-journal`].filter(fs.exists)];
      for (const p of paths) fs.unlink(p);
      return paths.length > 0;
    },

    async open(saveIdentifier: string): Promise<OpenResult> {
      await init();
      const fs = store();
      closeCurrent();
      await fs.reserve(POOL_HEADROOM);

      // A Step 4 single-file world can't be read by this layout: drop it (re-import needed).
      let recreated = false;
      for (const p of [legacyWorldPath(saveIdentifier), `${legacyWorldPath(saveIdentifier)}-journal`]) {
        if (fs.exists(p)) {
          fs.unlink(p);
          recreated = true;
        }
      }

      const mPath = worldPath(saveIdentifier);
      const existed = fs.exists(mPath);
      let manifest = fs.open(mPath);
      try {
        configureConnection(manifest);
        const state = inspectManifest(manifest, version);
        if (state.state === 'stale') {
          // Version mismatch: the snapshot is disposable, so drop the whole world folder.
          manifest.close();
          for (const p of filesIn(fs, worldDir(saveIdentifier))) fs.unlink(p);
          manifest = fs.open(mPath);
          configureConnection(manifest);
          recreated = true;
        }
        if (state.state !== 'current') applyManifestSchema(manifest, split, version);
        const mapped = manifestFiles(manifest);
        removeOrphans(fs, saveIdentifier, mapped.values());
        current = { saveIdentifier, manifest, files: mapped, conns: new Map() };
        const created = !recreated && (!existed || state.state === 'empty');
        return { saveIdentifier, persistent: fs.persistent, created, recreated };
      } catch (err) {
        manifest.close();
        throw err;
      }
    },

    async close(): Promise<void> {
      closeCurrent();
    },

    /**
     * Step 6 §3: header → unchanged check → parse → map → write, all in this worker (D-6c).
     * Leaves the save's world open. `onProgress` is a Comlink proxy from the page (a separate
     * argument because Comlink only proxies top-level arguments). Resolves `failed` for bad
     * files and storage errors; the previous snapshot stays current.
     */
    async importSave(
      saveIdentifierHint: string | null,
      buffer: ArrayBuffer,
      opts: StoreImportOptions = {},
      onProgress?: (progress: ImportProgress) => void,
    ): Promise<ImportResult> {
      await init();
      importer ??= (deps.loadImporter ?? noImporter)().catch((err) => {
        importer = null; // let the next import try again
        throw err;
      });
      return runImport(
        {
          loadImporter: () => importer!,
          devValidate: deps.devValidate,
          store: {
            worldExists: (id) => {
              const fs = store();
              return fs.exists(worldPath(id)) || fs.exists(legacyWorldPath(id));
            },
            open: (id) => methods.open(id),
            getCurrentSnapshot: () => methods.getCurrentSnapshot(),
            writeSnapshot: (snapshot, tables, o) => methods.writeSnapshot(snapshot, tables, o),
          },
        },
        saveIdentifierHint,
        buffer,
        opts,
        onProgress,
      );
    },

    async writeSnapshot(snapshot: SnapshotInput, tables: SnapshotTables, opts: WriteOptions = {}): Promise<WriteTimings> {
      const o = need();
      const fs = store();
      const t0 = now();
      const timings: Record<string, number> = {};
      const validate = opts.validate ?? deps.devValidate;
      if (validate) {
        const v0 = now();
        validateAll(snapshot, tables);
        timings.validate = now() - v0;
      }

      await fs.reserve(POOL_HEADROOM);
      const before = q.getSnapshotByStatus(o.manifest, 'current');
      const taken = new Set([...fs.list(), ...o.files.values()]);
      let n = 1;
      while (taken.has(snapshotPath(o.saveIdentifier, snapshot.id, n))) n++;
      const path = snapshotPath(o.saveIdentifier, snapshot.id, n);

      // 1. Load into a fresh file nobody points at. On any failure, delete it: the manifest is untouched.
      const db = fs.open(path);
      let loaded: ReturnType<typeof loadSnapshotFile>;
      try {
        loaded = loadSnapshotFile(db, snapshot, tables, split, version, deps.load);
      } catch (err) {
        try {
          db.close();
        } finally {
          fs.unlink(path);
        }
        throw err;
      }
      Object.assign(timings, loaded.timings);

      // 2. Flip the manifest in one tiny transaction, then 3. unlink files no longer referenced.
      let s = now();
      let drop: string[];
      try {
        drop = flipManifest(o.manifest, snapshot, path);
      } catch (err) {
        db.close();
        fs.unlink(path);
        throw err;
      }
      timings.flip = now() - s;
      s = now();
      for (const p of drop) {
        closeConn(o, p);
        if (fs.exists(p)) fs.unlink(p);
      }
      timings.prune = now() - s;
      timings.rotate = timings.flip + timings.prune;
      o.files = manifestFiles(o.manifest);
      o.conns.set(path, db);
      configureConnection(db);

      // Phase 3: the re-import's reconcile and diff need the new snapshot's derive and the old
      // current's view. Both are at hand: the tables just written, and the derive already made for
      // the snapshot that is now previous. Neither is read back.
      if (before && linesCache?.snapshotId === before.id) {
        prevCache = { snapshotId: before.id, tables: null, view: linesCache.derived.view, derived: linesCache.derived };
      }
      const lineTables: Record<string, unknown> = {};
      for (const t of LINE_TABLES) if ((tables as Record<string, unknown[] | undefined>)[t]?.length) lineTables[t] = (tables as Record<string, unknown>)[t];
      written = { snapshotId: snapshot.id, tables: lineTables as SnapshotTables };

      const rows: Record<string, number> = { snapshot: 1, ...loaded.rows };
      return { tables: timings, rows, totalMs: now() - t0, validated: validate };
    },

    async getCurrentSnapshot() {
      return q.getSnapshotByStatus(need().manifest, 'current');
    },

    async getPreviousSnapshot() {
      return q.getSnapshotByStatus(need().manifest, 'previous');
    },

    async listSnapshots() {
      return q.listSnapshots(need().manifest);
    },

    async countByCategory(snapshotId: string): Promise<CategoryCounts> {
      const db = dbFor(snapshotId);
      return db ? q.countByCategory(db, snapshotId) : {};
    },

    async tableCounts(snapshotId: string): Promise<Record<string, number>> {
      const db = dbFor(snapshotId);
      if (db) return q.tableCounts(db, snapshotId, SNAPSHOT_DATA_TABLES);
      return Object.fromEntries(SNAPSHOT_DATA_TABLES.map((t) => [t, 0]));
    },

    /**
     * Every row of the snapshot's data tables, or only of `tables` when given (unknown names are
     * ignored). The calibration tool asks for just `resource_node` and `map_marker`.
     */
    async snapshotTableRows(snapshotId: string, tables?: string[]) {
      const db = dbFor(snapshotId);
      const wanted = tables ? SNAPSHOT_DATA_TABLES.filter((t) => tables.includes(t)) : SNAPSHOT_DATA_TABLES;
      return db ? q.snapshotTableRows(db, snapshotId, wanted) : {};
    },

    async buildablesInBBox(snapshotId: string, bbox: BBox, categories?: BuildableCategory[]) {
      const db = dbFor(snapshotId);
      return db ? q.buildablesInBBox(db, snapshotId, bbox, categories) : [];
    },

    /**
     * Phase 2.1 §3a: every buildable in `categories` as a map point, in one query with no Zod
     * validation. An empty `categories` returns no rows (unlike `buildablesInBBox`, where it means
     * all), so a layer with every toggle off asks for nothing.
     */
    async buildablePoints(snapshotId: string, categories: BuildableCategory[]): Promise<BuildablePoint[]> {
      const db = dbFor(snapshotId);
      return db ? q.buildablePoints(db, snapshotId, categories) : [];
    },

    /** The Networks map layers' data (rail, tubes, truck paths, drones; belts, pipes and power counted only). */
    async networkData(snapshotId: string): Promise<NetworkData> {
      const db = dbFor(snapshotId);
      return db ? q.networkData(db, snapshotId) : { paths: [], stops: [], drones: [], heavyCounts: { belt: 0, pipe: 0, power: 0 } };
    },

    /** Every belt, pipe or power line in one snapshot, for the Networks switch of that name. */
    async networkPaths(snapshotId: string, kind: HeavyNetworkKind): Promise<NetworkPathPoint[]> {
      const db = dbFor(snapshotId);
      return db ? q.networkPaths(db, snapshotId, kind) : [];
    },

    /** Power poles, wall outlets and towers in one snapshot, the dots of the Power switch. */
    async powerPoles(snapshotId: string): Promise<NetworkStop[]> {
      const db = dbFor(snapshotId);
      return db ? q.powerPoles(db, snapshotId) : [];
    },

    /** Pipeline pumps and valves in one snapshot, the dots of the Pipes switch. */
    async pipeFittings(snapshotId: string): Promise<NetworkStop[]> {
      const db = dbFor(snapshotId);
      return db ? q.pipeFittings(db, snapshotId) : [];
    },

    /** Resource nodes with the machine on each, for the node dots and the extractor popups. */
    async resourceNodePoints(snapshotId: string): Promise<ResourceNodePoint[]> {
      const db = dbFor(snapshotId);
      return db ? q.resourceNodePoints(db, snapshotId) : [];
    },

    async buildablesByKeys(snapshotId: string, keys: string[]) {
      const db = dbFor(snapshotId);
      return db ? q.buildablesByKeys(db, snapshotId, keys) : [];
    },

    async edgesTouching(snapshotId: string, buildableIds: number[]) {
      const db = dbFor(snapshotId);
      return db ? q.edgesTouching(db, snapshotId, buildableIds) : [];
    },

    // ---- Phase 2.2 §2: factory shapes ---------------------------------------------------------

    /** Polygon containment only, for the live count while drawing. Empty polygon → zero. */
    async previewMembership(snapshotId: string, polygon: WorldPointCm[]): Promise<MembershipPreview> {
      const t0 = now();
      const db = dbFor(snapshotId);
      if (!db || !usablePolygon(polygon)) return { ...emptyTally(), ms: now() - t0 };
      const rows = q.memberRowsInBBox(db, snapshotId, bboxOf(polygon));
      return { ...previewFromRows(rows, polygon), ms: now() - t0 };
    },

    /**
     * Members of `factoryId` after precedence across every factory in `factories` (which must
     * include it): R*Tree bbox prefilter, then point-in-polygon, plus its override targets.
     */
    async factoryMembership(snapshotId: string, factoryId: string, factories: FactoryShapeInput[]): Promise<FactoryMembership> {
      const t0 = now();
      const self = factories.find((f) => f.id === factoryId);
      if (!self) throw new Error(`factory ${factoryId} is not in the factories passed`);
      const db = dbFor(snapshotId);
      const candidates: MemberRow[] = [];
      if (db) {
        if (usablePolygon(self.polygon)) candidates.push(...q.memberRowsInBBox(db, snapshotId, bboxOf(self.polygon)));
        const extra = [...self.include, ...self.exclude];
        if (extra.length > 0) candidates.push(...q.memberRowsByKeys(db, snapshotId, extra));
      }
      return { ...membershipFromRows(factoryId, factories, candidates), ms: now() - t0 };
    },

    /**
     * Floors for a factory polygon and the floor of each member. `members` are the key and z of
     * `factoryMembership`'s members (its `machines` record), so this reads only foundation tiles.
     */
    async factoryFloors(
      snapshotId: string,
      polygon: WorldPointCm[] | null,
      floorSettings: FloorSettingsInput,
      members: { key: string; z: number }[],
    ): Promise<FactoryFloors> {
      const t0 = now();
      const db = dbFor(snapshotId);
      const tiles =
        db && floorSettings.mode === 'auto' && usablePolygon(polygon) ? q.foundationTileCounts(db, snapshotId, bboxOf(polygon)) : [];
      return { ...floorsFromRows(polygon, floorSettings, tiles, members), ms: now() - t0 };
    },

    /**
     * The floor viewer's data for one factory: its members and the logistics and storage inside
     * its polygon (with rotation), and the belts and pipes that cross it (with their height).
     * `members` are `factoryMembership`'s member keys. With no polygon, the members' box is used.
     */
    async factoryFloorPlan(snapshotId: string, polygon: WorldPointCm[] | null, members: string[]): Promise<FactoryFloorPlan> {
      const t0 = now();
      const db = dbFor(snapshotId);
      if (!db) return { items: [], paths: [], ms: now() - t0 };
      const poly = usablePolygon(polygon) ? polygon : null;
      const memberRows = q.buildablesByKeys(db, snapshotId, members);
      let box: BBox | null = poly ? bboxOf(poly) : null;
      if (!box && memberRows.length > 0) {
        const pad = 2000;
        box = {
          minX: Math.min(...memberRows.map((r) => r.x)) - pad,
          maxX: Math.max(...memberRows.map((r) => r.x)) + pad,
          minY: Math.min(...memberRows.map((r) => r.y)) - pad,
          maxY: Math.max(...memberRows.map((r) => r.y)) + pad,
        };
      }
      if (!box) return { items: [], paths: [], ms: now() - t0 };
      const rows = [...memberRows, ...q.buildablesInBBox(db, snapshotId, box)];
      const items = floorPlanItems(rows, new Set(members), poly);
      const paths = floorPlanPathsIn(q.floorPlanPaths(db, snapshotId, box), poly);
      return { items, paths, ms: now() - t0 };
    },

    /** Production, extractor and generator buildables no factory in `factories` owns. */
    async unassignedMachines(snapshotId: string, factories: FactoryShapeInput[]): Promise<UnassignedMachines> {
      const t0 = now();
      const db = dbFor(snapshotId);
      if (!db) return { keys: [], byCategory: {}, worldTotal: 0, ms: now() - t0 };
      if (unassignedCache?.snapshotId !== snapshotId) {
        unassignedCache = { snapshotId, rows: q.buildablePoints(db, snapshotId, [...UNASSIGNED_CATEGORIES]) };
      }
      return { ...unassignedFromRows(unassignedCache.rows, factories), ms: now() - t0 };
    },

    /**
     * Track 1c: the 2.3 line suggestions that touch `memberKeys` (a factory's members from
     * `factoryMembership`), cut to those members, with items/min out. The first call per snapshot
     * derives lines over the whole save (about a second on a large one); later calls reuse it.
     */
    async factoryLines(snapshotId: string, memberKeys: string[]): Promise<FactoryLines> {
      const t0 = now();
      const db = dbFor(snapshotId);
      if (!db) return { lines: [], unwired: [], idle: 0, links: [], storage: [], machineRates: {}, deriveMs: null, ms: now() - t0 };
      const ref = await loadReference();
      const { derived, deriveMs } = await derivedFor(snapshotId, db);
      return { ...factoryLinesFrom(derived, memberKeys, ref), deriveMs, ms: now() - t0 };
    },

    /**
     * Roadmap 4.2: configured items/min per item for the save, each factory in `factories` (with
     * the same membership precedence as `factoryMembership`) and the unowned machines. Reuses the
     * line derive's view; the first call per snapshot also reads nodes and fuel slots.
     */
    async worldBalance(snapshotId: string, factories: FactoryShapeInput[]): Promise<SaveBalance> {
      const t0 = now();
      const ref = await loadReference();
      const db = dbFor(snapshotId);
      if (!db) {
        const empty = rulesWorldBalance({ view: { buildables: [], byKey: new Map() }, reference: ref });
        return { ...empty, names: {}, deriveMs: null, ms: now() - t0 };
      }
      const { derived, deriveMs } = await derivedFor(snapshotId, db);
      if (balanceCache?.snapshotId !== snapshotId) balanceCache = { snapshotId, inputs: q.balanceInputs(db, snapshotId) };
      const membership = worldMembership(derived.view, factories);
      const balance = rulesWorldBalance({ view: derived.view, reference: ref, membership, ...balanceCache.inputs });
      const names = await itemNames(ref, Object.keys(balance.world.items));
      for (const src of balance.world.sources) {
        names[src.id] ??= (src.kind === 'recipe' ? ref.recipes[src.id]?.displayName : ref.buildings[src.id]?.displayName) ?? src.id;
      }
      return { ...balance, names, deriveMs, ms: now() - t0 };
    },

    // ---- Phase 3: re-import diff and reconciliation (track 0: signatures; track 2 wires them) --

    /**
     * The current snapshot against the previous one (`ATTACH`), by buildable key, through
     * `rules.diffSnapshots`. Null when the world has no previous snapshot.
     */
    async diffCurrentPrevious(): Promise<TimedDiff | null> {
      const t0 = now();
      const pair = currentPair();
      if (!pair) return null;
      const diff = await diffOf(pair);
      return diff ? { ...diff, ms: now() - t0 } : null;
    },

    /**
     * Per-factory change summaries for the current snapshot against the previous one, with the
     * world's factories and lines as `slice` holds them. Empty when there is no previous snapshot.
     * A line's members before are its current members reconciled against the previous snapshot.
     */
    async factoryChangeSummaries(slice: ReconcileDecisionsSlice): Promise<FactoryChangeSummary[]> {
      const pair = currentPair();
      if (!pair) return [];
      const diff = await diffOf(pair);
      if (!diff || !pair.prev || !pair.prevPath) return [];
      const ref = await loadReference();
      const { derived } = await derivedFor(pair.cur.id, pair.db);
      const prev = previousView(pair.db, pair.prev, pair.prevPath);
      const prevMembership = worldMembership(prev.view, slice.factories);
      const currMembership = worldMembership(derived.view, slice.factories);
      const confirmed = slice.lines.filter((l) => l.status === 'confirmed');
      let lines: { id: string; factory_id: string; name: string; prevMembers: string[]; currMembers: string[] }[] = [];
      if (confirmed.length > 0) {
        prev.derived ??= deriveLines(prev.tables!, ref);
        const before = rulesReconcile({ ...slice, dismissals: [], view: prev.derived.view, reference: ref, derived: asReconcileDerived(prev.derived), membership: prevMembership });
        const after = rulesReconcile({ ...slice, dismissals: [], view: derived.view, reference: ref, derived: asReconcileDerived(derived), membership: currMembership });
        lines = confirmed.map((l) => ({
          id: l.id,
          factory_id: l.factory_id,
          name: l.name,
          prevMembers: before.currentLineMembers[l.id] ?? [],
          currMembers: after.currentLineMembers[l.id] ?? [],
        }));
      }
      return rulesChangeSummaries({
        diff,
        prev: { view: prev.view, membership: prevMembership.members },
        curr: { view: derived.view, membership: currMembership.members },
        reference: ref,
        lines,
      });
    },

    /** `rules.reconcile` on the current snapshot with the decisions `slice`. Never writes. */
    async reconcile(slice: ReconcileDecisionsSlice): Promise<ReconcileResult & { snapshotId: string | null; deriveMs: number | null }> {
      const pair = currentPair();
      const ref = await loadReference();
      if (!pair) {
        const empty = rulesReconcile({ ...slice, view: snapshotViewFromRows({}), reference: ref });
        return { ...empty, snapshotId: null, deriveMs: null };
      }
      const { derived, deriveMs } = await derivedFor(pair.cur.id, pair.db);
      return { ...rulesReconcile({ ...slice, view: derived.view, reference: ref, derived: asReconcileDerived(derived) }), snapshotId: pair.cur.id, deriveMs };
    },

    async foundationTilesInBBox(snapshotId: string, bbox: BBox) {
      const db = dbFor(snapshotId);
      return db ? q.foundationTilesInBBox(db, snapshotId, bbox) : [];
    },

    /**
     * Per-table row counts of the current snapshot and, through `ATTACH` of its file, the previous
     * one, in one query on the current file. The pattern Step 6 diffing uses.
     */
    async compareWithPrevious(): Promise<SnapshotComparison | null> {
      const o = need();
      const cur = q.getSnapshotByStatus(o.manifest, 'current');
      if (!cur) return null;
      const prev = q.getSnapshotByStatus(o.manifest, 'previous');
      const db = dbFor(cur.id)!;
      const prevPath = prev ? o.files.get(prev.id) : undefined;
      if (!prev || !prevPath) {
        return { currentId: cur.id, previousId: null, tables: q.tableCounts(db, cur.id, SNAPSHOT_DATA_TABLES), previous: null };
      }
      attachSnapshot(db, store().attachName(prevPath), 'previous');
      try {
        const rows = db.selectObjects(
          SNAPSHOT_DATA_TABLES.map(
            (t) =>
              `SELECT '${t}' AS t, (SELECT count(*) FROM main."${t}") AS cur, (SELECT count(*) FROM previous."${t}") AS prev`,
          ).join(' UNION ALL '),
        ) as Array<{ t: string; cur: number; prev: number }>;
        return {
          currentId: cur.id,
          previousId: prev.id,
          tables: Object.fromEntries(rows.map((r) => [r.t, Number(r.cur)])),
          previous: Object.fromEntries(rows.map((r) => [r.t, Number(r.prev)])),
        };
      } finally {
        detachSnapshot(db, 'previous');
      }
    },

    /**
     * Dev builds only: run SQL against the current snapshot's file, with the manifest attached
     * as `manifest` and the previous snapshot's file (if any) attached as `previous`.
     */
    async debugQuery(sql: string, bind: unknown[] = []): Promise<Record<string, unknown>[]> {
      if (!deps.allowDebugQuery) throw new Error('debugQuery is only available in dev builds');
      const o = need();
      const cur = await methods.getCurrentSnapshot();
      if (!cur) return o.manifest.selectObjects(sql, bind as never) as Record<string, unknown>[];
      const db = dbFor(cur.id)!;
      const fs = store();
      const prev = await methods.getPreviousSnapshot();
      const prevPath = prev ? o.files.get(prev.id) : undefined;
      attachSnapshot(db, fs.attachName(worldPath(o.saveIdentifier)), 'manifest');
      if (prevPath) attachSnapshot(db, fs.attachName(prevPath), 'previous');
      try {
        return db.selectObjects(sql, bind as never) as Record<string, unknown>[];
      } finally {
        detachSnapshot(db, 'manifest');
        if (prevPath) detachSnapshot(db, 'previous');
      }
    },
  };
  const api = {} as { [K in keyof typeof methods]: (typeof methods)[K] };
  for (const key of Object.keys(methods) as (keyof typeof methods)[]) {
    (api as Record<string, unknown>)[key] = serial(methods[key] as (...a: unknown[]) => Promise<unknown>);
  }
  return api;
}

export type SnapshotEngine = ReturnType<typeof createEngine>;
