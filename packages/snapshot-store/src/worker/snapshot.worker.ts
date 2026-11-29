import * as Comlink from 'comlink';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import ddl from '@satisfactories/model/sql/snapshot.sql?raw';
import type { LoadOptions } from './db';
import { createEngine } from './engine';
import { POOL_MIN_CAPACITY } from './files';

// The only module that owns SQLite. Everything runs inside this dedicated worker,
// because opfs-sahpool needs FileSystemSyncAccessHandle (worker-only). No
// SharedArrayBuffer, so no COOP/COEP headers are needed.

/** Web Lock held for as long as this worker holds the OPFS pool. */
const POOL_LOCK = 'satisfactories-snapshot-pool';

/**
 * Take the pool lock without waiting. A second tab gets `false` and never touches the pool:
 * a failed sahpool install tries to remove the pool directory as part of its cleanup, which
 * the first tab's open handles normally block, so it is better not to attempt it at all.
 */
let releaseLock: (() => void) | null = null;

function acquirePoolLock(): Promise<boolean> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks?.request) return Promise.resolve(true);
  return new Promise((resolve) => {
    locks
      .request(POOL_LOCK, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false);
          return undefined;
        }
        resolve(true);
        // Held until the worker stops, or until releasePoolLock() when the install fails.
        return new Promise<void>((release) => {
          releaseLock = release;
        });
      })
      .catch(() => resolve(true));
  });
}

function releasePoolLock(): void {
  releaseLock?.();
  releaseLock = null;
}

/**
 * Bench-only bulk-load tuning, baked in at build time (`bench -- --load '{"insertBatch":200}'`).
 * Unset in normal builds, so the defaults in db.ts apply.
 */
const tuning: LoadOptions & { deferPrimaryKeys?: boolean } = import.meta.env.VITE_SNAPSHOT_LOAD
  ? JSON.parse(import.meta.env.VITE_SNAPSHOT_LOAD)
  : {};

const engine = createEngine({
  ddl,
  load: tuning,
  deferPrimaryKeys: tuning.deferPrimaryKeys,
  devValidate: import.meta.env.DEV,
  allowDebugQuery: import.meta.env.DEV,
  loadSqlite: () =>
    sqlite3InitModule({
      print: () => {},
      printErr: (...args: unknown[]) => console.warn('[sqlite]', ...args),
    }),
  acquirePoolLock,
  releasePoolLock,
  installPool: (sqlite3) =>
    sqlite3.installOpfsSAHPoolVfs({
      name: 'opfs-sahpool',
      directory: '/satisfactories-snapshots',
      initialCapacity: POOL_MIN_CAPACITY,
      // retryLock(): a failed install is cached by name unless this is set (missing from the .d.ts).
      forceReinitIfPreviouslyFailed: true,
    } as Parameters<typeof sqlite3.installOpfsSAHPoolVfs>[0]),
  // Step 6: the parser, importer and reference data, fetched on the first import only.
  loadImporter: () => import('./importer').then((m) => m.importerDeps),
});

// importSave's progress callback arrives as a Comlink proxy: release its port when the import ends.
const importSave = engine.importSave;
engine.importSave = async (hint, buffer, opts, onProgress) => {
  try {
    return await importSave(hint, buffer, opts, onProgress);
  } finally {
    (onProgress as Partial<Comlink.Remote<unknown>> | undefined)?.[Comlink.releaseProxy]?.();
  }
};

Comlink.expose(engine);
