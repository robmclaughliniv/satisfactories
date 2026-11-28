import type { SnapshotRow } from '@satisfactories/model';
import type { SnapshotTables } from './types';

/**
 * Step 5: move one world's current snapshot in and out of the `.satisfactories.json.gz`
 * export. Built only on the store's public API (`open`, `getCurrentSnapshot`,
 * `snapshotTableRows`, `deleteWorld`, `writeSnapshot`), so it doesn't depend on how the
 * store lays out its files.
 */
export type ExportedSnapshot = {
  snapshot: SnapshotRow;
  tables: Record<string, unknown[]>;
};

type ReadApi = {
  status(): Promise<{ openWorld: string | null }>;
  listWorlds(): Promise<Array<{ saveIdentifier: string }>>;
  open(saveIdentifier: string): Promise<unknown>;
  close(): Promise<void>;
  getCurrentSnapshot(): Promise<SnapshotRow | null>;
  snapshotTableRows(snapshotId: string): Promise<Record<string, unknown[]>>;
};

type WriteApi = ReadApi & {
  deleteWorld(saveIdentifier: string): Promise<boolean>;
  writeSnapshot(snapshot: SnapshotRow, tables: SnapshotTables, opts?: { validate?: boolean }): Promise<unknown>;
};

async function restoreOpen(store: ReadApi, previous: string | null, touched: string): Promise<void> {
  if (previous === touched) return;
  if (previous) await store.open(previous);
  else await store.close();
}

/** The world's current snapshot and all its rows, or null when it has none. Leaves the previously open world open. */
export async function exportSnapshotTables(store: ReadApi, saveIdentifier: string): Promise<ExportedSnapshot | null> {
  const known = (await store.listWorlds()).some((w) => w.saveIdentifier === saveIdentifier);
  if (!known) return null;
  const previous = (await store.status()).openWorld;
  await store.open(saveIdentifier);
  try {
    const snapshot = await store.getCurrentSnapshot();
    if (!snapshot) return null;
    const tables = await store.snapshotTableRows(snapshot.id);
    return { snapshot, tables };
  } finally {
    await restoreOpen(store, previous, saveIdentifier);
  }
}

/**
 * Replace the world's snapshot DB with exactly the exported snapshot (it becomes `current`,
 * with no `previous`). `null` deletes the world's snapshot DB.
 */
export async function importSnapshotTables(
  store: WriteApi,
  saveIdentifier: string,
  data: ExportedSnapshot | null,
): Promise<void> {
  const previous = (await store.status()).openWorld;
  await store.deleteWorld(saveIdentifier);
  if (!data) {
    if (previous && previous !== saveIdentifier) await store.open(previous);
    return;
  }
  await store.open(saveIdentifier);
  try {
    await store.writeSnapshot({ ...data.snapshot, status: 'current' }, data.tables as SnapshotTables, { validate: true });
  } finally {
    await restoreOpen(store, previous, saveIdentifier);
  }
}
