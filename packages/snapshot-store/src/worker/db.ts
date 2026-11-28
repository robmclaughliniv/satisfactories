import {
  SNAPSHOT_ROW_SCHEMAS,
  SNAPSHOT_SCHEMA_VERSION,
  TABLE_BUILDABLE,
  TABLE_BUILDABLE_RTREE,
  TABLE_META,
  TABLE_SNAPSHOT,
} from '@satisfactories/model';
import { SNAPSHOT_DATA_TABLES, quoteIdent, tableColumns } from '../columns';
import type { Db } from '../sqlite';
import type { SnapshotInput, SnapshotTables } from '../types';
import { pkIndexName, type SplitDdl } from './ddl';

export const META_SCHEMA_VERSION_KEY = 'snapshot_schema_version';
/** Snapshot files record which snapshot they hold. */
export const META_SNAPSHOT_ID_KEY = 'snapshot_id';
/** Manifest `meta` rows `file:<snapshot id>` → path of that snapshot's file. */
export const META_FILE_PREFIX = 'file:';

const now = () => performance.now();

/**
 * Settings for the manifest and for reading snapshot files. The DDL declares no foreign keys,
 * so `foreign_keys` stays off. `temp_store=MEMORY` keeps temp files out of the sahpool slot pool.
 * The manifest keeps `journal_mode=DELETE`: its commits are tiny, and its journal is what makes
 * the current/previous flip atomic.
 */
export function configureConnection(db: Db): void {
  db.exec('PRAGMA journal_mode=DELETE; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=OFF;');
}

function scalar<T>(db: Db, sql: string, bind?: unknown[]): T | undefined {
  return db.selectValue(sql, bind as never) as T | undefined;
}

export type ManifestState = { state: 'current' | 'empty' | 'stale'; storedVersion: string | null };

/** Is this manifest usable at `version`, empty (new file), or stale (other version or foreign content)? */
export function inspectManifest(db: Db, version: number = SNAPSHOT_SCHEMA_VERSION): ManifestState {
  const objects = scalar<number>(db, "SELECT count(*) FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'") ?? 0;
  if (objects === 0) return { state: 'empty', storedVersion: null };
  const hasMeta = scalar<number>(db, "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'meta'") === 1;
  const hasSnapshot =
    scalar<number>(db, "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'snapshot'") === 1;
  const storedVersion = hasMeta
    ? (scalar<string>(db, 'SELECT value FROM meta WHERE key = ?', [META_SCHEMA_VERSION_KEY]) ?? null)
    : null;
  const ok = hasMeta && hasSnapshot && storedVersion === String(version);
  return { state: ok ? 'current' : 'stale', storedVersion };
}

export function applyManifestSchema(db: Db, split: SplitDdl, version: number = SNAPSHOT_SCHEMA_VERSION): void {
  db.transaction((tx) => {
    tx.exec(split.manifest);
    tx.exec({
      sql: 'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)',
      bind: [META_SCHEMA_VERSION_KEY, String(version)],
    });
  });
}

/** Snapshot id → file path, from the manifest. */
export function manifestFiles(db: Db): Map<string, string> {
  const rows = db.selectObjects('SELECT key, value FROM meta WHERE key LIKE ?', [`${META_FILE_PREFIX}%`]) as Array<{
    key: string;
    value: string;
  }>;
  return new Map(rows.map((r) => [r.key.slice(META_FILE_PREFIX.length), r.value]));
}

function toSqlValue(v: unknown): unknown {
  if (v === undefined) return null;
  if (v === true) return 1;
  if (v === false) return 0;
  return v;
}

/**
 * Insert rows with one prepared single-row INSERT, re-bound per row. Rows are read by column
 * name, so extra keys are ignored and missing keys become NULL. `snapshotId` overrides each
 * row's `snapshot_id`.
 */
export function insertRows(
  db: Db,
  table: string,
  rows: readonly Record<string, unknown>[],
  snapshotId?: string,
): void {
  if (rows.length === 0) return;
  const { columns } = tableColumns(table);
  const nCols = columns.length;
  const sidIdx = snapshotId === undefined ? -1 : columns.indexOf('snapshot_id');
  const stmt = db.prepare(
    `INSERT INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
  );
  const values: unknown[] = new Array(nCols);
  try {
    for (const row of rows) {
      for (let c = 0; c < nCols; c++) values[c] = c === sidIdx ? snapshotId : toSqlValue(row[columns[c]]);
      stmt.bind(values as never).stepReset();
    }
  } finally {
    stmt.finalize();
  }
}

/**
 * Same as `insertRows`, with multi-row `INSERT … VALUES (…), (…)` statements of `batch` rows
 * (and one shorter statement for the remainder). The bulk-load default: 200-row statements
 * measured about 20% faster than single-row ones in Chrome on the large preset (see the README).
 */
export function insertRowsBatched(
  db: Db,
  table: string,
  rows: readonly Record<string, unknown>[],
  snapshotId: string | undefined,
  batch: number,
): void {
  if (rows.length === 0) return;
  const { columns } = tableColumns(table);
  const nCols = columns.length;
  const sidIdx = snapshotId === undefined ? -1 : columns.indexOf('snapshot_id');
  const tuple = `(${columns.map(() => '?').join(', ')})`;
  const head = `INSERT INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(', ')}) VALUES `;
  const make = (n: number) => db.prepare(head + Array.from({ length: n }, () => tuple).join(', '));
  const full = rows.length >= batch ? make(batch) : null;
  const values: unknown[] = new Array(nCols * batch);
  try {
    let i = 0;
    for (; full && i + batch <= rows.length; i += batch) {
      for (let r = 0; r < batch; r++) {
        const row = rows[i + r];
        for (let c = 0; c < nCols; c++) values[r * nCols + c] = c === sidIdx ? snapshotId : toSqlValue(row[columns[c]]);
      }
      full.bind(values as never).stepReset();
    }
    const rest = rows.length - i;
    if (rest > 0) {
      const tail = make(rest);
      try {
        const v: unknown[] = new Array(nCols * rest);
        for (let r = 0; r < rest; r++) {
          const row = rows[i + r];
          for (let c = 0; c < nCols; c++) v[r * nCols + c] = c === sidIdx ? snapshotId : toSqlValue(row[columns[c]]);
        }
        tail.bind(v as never).stepReset();
      } finally {
        tail.finalize();
      }
    }
  } finally {
    full?.finalize();
  }
}

export class SnapshotValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotValidationError';
  }
}

export function validateAll(snapshot: SnapshotInput, tables: SnapshotTables): void {
  const snap = SNAPSHOT_ROW_SCHEMAS[TABLE_SNAPSHOT].safeParse({ ...snapshot, status: 'current' });
  if (!snap.success) throw new SnapshotValidationError(`snapshot: ${snap.error.message}`);
  for (const t of SNAPSHOT_DATA_TABLES) {
    const rows = tables[t] as Record<string, unknown>[] | undefined;
    if (!rows) continue;
    const schema = SNAPSHOT_ROW_SCHEMAS[t];
    for (let i = 0; i < rows.length; i++) {
      const res = schema.safeParse(rows[i]);
      if (!res.success) throw new SnapshotValidationError(`${t}[${i}]: ${res.error.message}`);
    }
  }
  const unknown = Object.keys(tables).filter((t) => !SNAPSHOT_DATA_TABLES.includes(t as never));
  if (unknown.length) throw new SnapshotValidationError(`Unknown snapshot tables: ${unknown.join(', ')}`);
}

/**
 * Page cache for the load, in KiB. Still pays off: with SQLite's default 2 MiB cache the index
 * and R*Tree builds after the inserts took about twice as long (see the README). Only set on the
 * snapshot file's own connection, and reset after the load.
 */
export const LOAD_CACHE_KIB = 64 * 1024;

/** Rows per multi-row INSERT on the bulk-load path. */
export const LOAD_INSERT_BATCH = 200;

export type LoadOptions = {
  /** Multi-row INSERT batch size (default `LOAD_INSERT_BATCH`); 1 uses single-row statements. */
  insertBatch?: number;
  cacheKib?: number;
  /** Insert R*Tree entries in x order (bench option; measured slower). */
  rtreeOrdered?: boolean;
};

/**
 * Index every buildable (all categories) as a point box keyed by `buildable.id`.
 * `ordered` inserts in x order (bench option).
 */
export function buildRtree(db: Db, ordered = false): number {
  db.exec(
    `INSERT INTO ${TABLE_BUILDABLE_RTREE} (id, min_x, max_x, min_y, max_y)
     SELECT id, x, x, y, y FROM ${TABLE_BUILDABLE}${ordered ? ' ORDER BY x' : ''}`,
  );
  return db.changes();
}

/**
 * Bulk-load one snapshot into a **fresh** file. Safe only because nothing points at the file
 * until the manifest flips: `journal_mode=OFF`, `synchronous=OFF`, tables without primary keys
 * or indexes, every row inserted, then the unique/secondary indexes and the R*Tree built in bulk.
 * The last step re-enables `synchronous=FULL` for the small `meta` commit, which flushes the
 * whole file before the caller flips the manifest. Ends with `PRAGMA quick_check`.
 * Throws on any failure; the caller deletes the file.
 */
export function loadSnapshotFile(
  db: Db,
  snapshot: SnapshotInput,
  tables: SnapshotTables,
  split: SplitDdl,
  version: number,
  opts: LoadOptions = {},
): { timings: Record<string, number>; rows: Record<string, number> } {
  const timings: Record<string, number> = {};
  const rows: Record<string, number> = {};
  const batch = opts.insertBatch ?? LOAD_INSERT_BATCH;

  let s = now();
  db.exec(
    `PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=OFF;
     PRAGMA cache_size=-${opts.cacheKib ?? LOAD_CACHE_KIB};`,
  );
  db.exec(split.snapTables);
  timings.create = now() - s;

  db.exec('BEGIN');
  try {
    for (const t of SNAPSHOT_DATA_TABLES) {
      const list = (tables[t] ?? []) as Record<string, unknown>[];
      s = now();
      if (batch > 1) insertRowsBatched(db, t, list, snapshot.id, batch);
      else insertRows(db, t, list, snapshot.id);
      timings[t] = now() - s;
      rows[t] = list.length;
    }

    const pkNames = new Set(Object.keys(split.primaryKeys).map(pkIndexName));
    let pkMs = 0;
    let idxMs = 0;
    for (const stmt of split.snapIndexes) {
      if (/^CREATE\s+VIRTUAL/i.test(stmt)) continue;
      s = now();
      db.exec(stmt);
      const ms = now() - s;
      const name = /INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)/i.exec(stmt)?.[1] ?? '';
      if (pkNames.has(name)) pkMs += ms;
      else idxMs += ms;
    }
    timings.pk_indexes = pkMs;
    timings.indexes = idxMs;

    s = now();
    for (const stmt of split.snapIndexes) if (/^CREATE\s+VIRTUAL/i.test(stmt)) db.exec(stmt);
    rows.buildable_rtree = buildRtree(db, opts.rtreeOrdered);
    timings.buildable_rtree = now() - s;
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // journal_mode=OFF: nothing to roll back to; the caller deletes the file
    }
    throw err;
  }

  s = now();
  db.exec('PRAGMA synchronous=FULL');
  db.transaction((tx) => {
    tx.exec({
      sql: `INSERT OR REPLACE INTO ${TABLE_META} (key, value) VALUES (?, ?), (?, ?)`,
      bind: [META_SCHEMA_VERSION_KEY, String(version), META_SNAPSHOT_ID_KEY, snapshot.id],
    });
  });
  const check = db.selectValues('PRAGMA quick_check') as string[];
  if (check.length !== 1 || check[0] !== 'ok') throw new Error(`Snapshot file failed quick_check: ${check.join('; ')}`);
  timings.check = now() - s;
  db.exec('PRAGMA cache_size=-2000; PRAGMA journal_mode=DELETE;');
  return { timings, rows };
}

/**
 * The flip, in one manifest transaction:
 * - rewriting the current snapshot's id replaces it in place (`previous` is kept),
 * - otherwise the `previous` snapshot (and any snapshot with the new id) is dropped and
 *   `current` → `previous`,
 * - the new snapshot row is inserted as `current`, with its file mapping.
 * Returns the files no longer referenced, for the caller to unlink after the commit.
 */
export function flipManifest(manifest: Db, snapshot: SnapshotInput, filePath: string): string[] {
  const before = manifestFiles(manifest);
  manifest.transaction(() => {
    const currentId = manifest.selectValue(`SELECT id FROM ${TABLE_SNAPSHOT} WHERE status = 'current'`) as
      | string
      | undefined;
    if (currentId === snapshot.id) {
      manifest.exec({ sql: `DELETE FROM ${TABLE_SNAPSHOT} WHERE id = ?`, bind: [snapshot.id] });
    } else {
      manifest.exec({ sql: `DELETE FROM ${TABLE_SNAPSHOT} WHERE status = 'previous' OR id = ?`, bind: [snapshot.id] });
      manifest.exec(`UPDATE ${TABLE_SNAPSHOT} SET status = 'previous' WHERE status = 'current'`);
    }
    insertRows(manifest, TABLE_SNAPSHOT, [{ ...snapshot, status: 'current' }]);
    manifest.exec({
      sql: `INSERT OR REPLACE INTO ${TABLE_META} (key, value) VALUES (?, ?)`,
      bind: [`${META_FILE_PREFIX}${snapshot.id}`, filePath],
    });
    manifest.exec({
      sql: `DELETE FROM ${TABLE_META} WHERE key LIKE ? AND substr(key, ?) NOT IN (SELECT id FROM ${TABLE_SNAPSHOT})`,
      bind: [`${META_FILE_PREFIX}%`, META_FILE_PREFIX.length + 1],
    });
  });
  const after = new Set(manifestFiles(manifest).values());
  return [...new Set(before.values())].filter((p) => !after.has(p));
}

/** `ATTACH` another snapshot file to `db` as `schema` (read-only use: diffing in Step 6+). */
export function attachSnapshot(db: Db, attachName: string, schema: string): void {
  db.exec({ sql: `ATTACH DATABASE ? AS ${quoteIdent(schema)}`, bind: [attachName] });
}

export function detachSnapshot(db: Db, schema: string): void {
  db.exec(`DETACH DATABASE ${quoteIdent(schema)}`);
}
