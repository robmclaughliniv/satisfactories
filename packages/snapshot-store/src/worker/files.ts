import type { Db, SahPoolUtil, Sqlite3 } from '../sqlite';

/**
 * Where database files live. Two backends:
 * - `opfs-sahpool`: persistent, one OPFS access handle per file, a flat namespace of paths.
 * - memory: sqlite's `memdb` VFS. Paths starting with `/` are shared by every connection in the
 *   worker (namespaced per store), so `ATTACH` and reopen work as on OPFS. A keeper connection per file keeps it alive
 *   until it is unlinked (memdb frees a file when its last connection closes).
 */
export type FileStore = {
  readonly persistent: boolean;
  /** Every file path the backend holds. */
  list(): string[];
  /** Open (creating if missing) a connection to `path`. */
  open(path: string): Db;
  exists(path: string): boolean;
  /** Remove a file. Connections to it must be closed first. */
  unlink(path: string): void;
  /** Filename to use in `ATTACH` so the attached file is opened on the same backend. */
  attachName(path: string): string;
  /** Make sure the backend can hold `extra` more files than it holds now. */
  reserve(extra: number): Promise<void>;
};

/** Minimum pool size: one world's manifest + journal, two snapshot files and one being written, plus slack. */
export const POOL_MIN_CAPACITY = 8;
/**
 * Free slots kept before an open or a write: a new snapshot file, a manifest journal, and two
 * spare. Snapshot files are loaded with `journal_mode=OFF` and `temp_store=MEMORY`, so they take
 * no journal or temp slots.
 */
export const POOL_HEADROOM = 4;

function uriPath(path: string): string {
  return encodeURI(path).replace(/[?#]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function poolFileStore(pool: SahPoolUtil): FileStore {
  return {
    persistent: true,
    list: () => pool.getFileNames(),
    open: (path) => new pool.OpfsSAHPoolDb(path),
    exists: (path) => pool.getFileNames().includes(path),
    unlink: (path) => {
      pool.unlink(path);
    },
    attachName: (path) => `file:${uriPath(path)}?vfs=${encodeURIComponent(pool.vfsName)}`,
    reserve: async (extra) => {
      await pool.reserveMinimumCapacity(Math.max(POOL_MIN_CAPACITY, pool.getFileCount() + extra));
    },
  };
}

let memoryStores = 0;

export function memoryFileStore(sqlite3: Sqlite3): FileStore {
  const keepers = new Map<string, Db>();
  // memdb names are global to the wasm instance; give each store its own namespace.
  const ns = `/mem-${++memoryStores}`;
  const name = (path: string) => `file:${uriPath(ns + path)}?vfs=memdb`;
  return {
    persistent: false,
    list: () => [...keepers.keys()],
    open: (path) => {
      if (!keepers.has(path)) keepers.set(path, new sqlite3.oo1.DB(name(path), 'c'));
      return new sqlite3.oo1.DB(name(path), 'c');
    },
    exists: (path) => keepers.has(path),
    unlink: (path) => {
      keepers.get(path)?.close();
      keepers.delete(path);
    },
    attachName: name,
    reserve: async () => {},
  };
}
