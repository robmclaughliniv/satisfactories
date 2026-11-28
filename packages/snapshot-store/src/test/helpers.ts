import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import ddl from '@satisfactories/model/sql/snapshot.sql?raw';
import { SNAPSHOT_SCHEMA_VERSION } from '@satisfactories/model';
import type { Db, Sqlite3 } from '../sqlite';
import type { SnapshotInput, SnapshotTables } from '../types';
import { configureConnection, loadSnapshotFile, type LoadOptions } from '../worker/db';
import { splitDdl } from '../worker/ddl';
import { createEngine, type EngineDeps } from '../worker/engine';
import { memoryFileStore, type FileStore } from '../worker/files';

let sqlite3: Promise<Sqlite3> | null = null;

export function loadSqlite(): Promise<Sqlite3> {
  sqlite3 ??= sqlite3InitModule({ print: () => {}, printErr: () => {} });
  return sqlite3;
}

export { ddl };

let seq = 0;

/** A fresh memdb file with one snapshot bulk-loaded, open for reading. */
export async function loadedSnapshotDb(
  snapshot: SnapshotInput,
  tables: SnapshotTables,
  opts?: LoadOptions & { deferPrimaryKeys?: boolean },
): Promise<{ db: Db; timings: Record<string, number>; rows: Record<string, number> }> {
  const s = await loadSqlite();
  const db = new s.oo1.DB(`file:/test/snap-${++seq}.sqlite3?vfs=memdb`, 'c');
  const res = loadSnapshotFile(db, snapshot, tables, splitDdl(ddl, opts), SNAPSHOT_SCHEMA_VERSION, opts);
  configureConnection(db);
  return { db, ...res };
}

/** An engine on the in-memory fallback whose file store the test can inspect. */
export function memoryEngine(overrides: Partial<EngineDeps> = {}): {
  engine: ReturnType<typeof createEngine>;
  files: () => FileStore;
} {
  let fs: FileStore | null = null;
  const engine = createEngine({
    ddl,
    loadSqlite,
    devValidate: true,
    allowDebugQuery: true,
    memoryFiles: (s) => (fs = memoryFileStore(s)),
    ...overrides,
  });
  return {
    engine,
    files: () => {
      if (!fs) throw new Error('engine not started');
      return fs;
    },
  };
}
