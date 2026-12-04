// The app's decisions store: one Dexie DB, repository, coalescing dispatcher and
// cross-tab notifier. `bootDecisions()` runs the one-time v10 → decisions migration
// and loads everything before the UI renders data.
import {
  createChangeNotifier,
  createDispatcher,
  createRepository,
  createUndoHistory,
  DecisionsDb,
  exportAll,
  exportReminder,
  GLOBAL_SCOPE,
  importFile,
  recordExport,
  runFirstBootMigration,
  type Dispatcher,
  type ExportedSnapshot,
  type LoadedDecisions,
  type MigrationResult,
  type PreparedImport,
  type Repository,
  type SnapshotPort,
  type UndoHistory,
} from '@satisfactories/decisions-store';
import { migratePersisted, type PersistedStateV2, type World } from '@satisfactories/model';
import { recipeById } from '../data/gameData';
import { clearDecisionsNotice, showDecisionsNotice } from './notice';

/** UI preference: which world is open. Not part of the decisions data. */
export const ACTIVE_WORLD_KEY = 'satisfactories:ui:activeWorld';

export const loadV10 = (raw: unknown): PersistedStateV2 | null => migratePersisted(raw, recipeById);

/** localStorage, read-only. The migration gets only `getItem`. */
const readOnlyLocalStorage = {
  getItem(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
};

/**
 * Snapshot export/import through the app's snapshot store. Imported lazily, so the
 * worker, sqlite-wasm and Comlink still only load when a world is linked to a save.
 */
const snapshotPort: SnapshotPort = {
  async exportSnapshotTables(saveIdentifier: string): Promise<ExportedSnapshot | null> {
    const [{ getSnapshotStore }, { exportSnapshotTables }] = await Promise.all([
      import('../snapshot/store'),
      import('@satisfactories/snapshot-store'),
    ]);
    return exportSnapshotTables(getSnapshotStore(), saveIdentifier);
  },
  async importSnapshotTables(saveIdentifier: string, data: ExportedSnapshot | null): Promise<void> {
    const [{ getSnapshotStore }, { importSnapshotTables }] = await Promise.all([
      import('../snapshot/store'),
      import('@satisfactories/snapshot-store'),
    ]);
    await importSnapshotTables(getSnapshotStore(), saveIdentifier, data);
  },
};

export type DecisionsRuntime = {
  db: DecisionsDb;
  repo: Repository;
  dispatcher: Dispatcher;
  /** 6.1: this tab's undo/redo history (per world, in memory). */
  history: UndoHistory;
};

let runtime: DecisionsRuntime | null = null;
let onRemote: (() => void) | null = null;
let onSaveError: ((err: unknown, worldId: string) => void) | null = null;

/** Called when a background (coalesced) write for one world failed and was rolled back. */
export function setSaveErrorHandler(fn: ((err: unknown, worldId: string) => void) | null): void {
  onSaveError = fn;
}

/** Called when another tab committed. The store shows the reload banner. */
export function setRemoteChangeHandler(fn: (() => void) | null): void {
  onRemote = fn;
}

// ---- Local commit subscription (Phase 2.2) ----------------------------------------------------
// React reads decisions-only fields (factory polygons, floor settings, membership overrides) that
// the v10 world doesn't carry. Each committed transaction bumps the version of the scopes it
// touched ('*' for import or clear), and `useFactoryShapes` re-reads only on its world's bump.

const scopeVersions = new Map<string, number>();
let allVersion = 0;
const localListeners = new Set<() => void>();

function bumpLocal(scopes: readonly string[]): void {
  if (scopes.includes('*')) allVersion++;
  else for (const s of scopes) scopeVersions.set(s, (scopeVersions.get(s) ?? 0) + 1);
  for (const fn of localListeners) fn();
}

/** Subscribe to local commits (this tab). Returns the unsubscribe. */
export function subscribeDecisions(fn: () => void): () => void {
  localListeners.add(fn);
  return () => localListeners.delete(fn);
}

/** Changes whenever a commit touched `worldId` (or every world). Cheap; for `useSyncExternalStore`. */
export function decisionsVersion(worldId: string): string {
  return `${allVersion}:${scopeVersions.get(worldId) ?? 0}`;
}

export function getDecisions(): DecisionsRuntime {
  if (runtime) return runtime;
  const db = new DecisionsDb();
  // Undo can't safely restore over writes this tab didn't see, so another tab's commit clears it.
  const history = createUndoHistory();
  const notifier = createChangeNotifier(() => {
    history.clearAll();
    showDecisionsNotice({ kind: 'other-tab' });
    onRemote?.();
  });
  const repo = createRepository({
    db,
    onCommitted: (info) => {
      history.record(info);
      notifier.notify();
      bumpLocal(info.scopes);
    },
  });
  const dispatcher = createDispatcher({ repo, onError: (err, worldId) => onSaveError?.(err, worldId) });
  runtime = { db, repo, dispatcher, history };
  if (typeof window !== 'undefined') {
    // Don't lose a coalesced edit when the tab goes away.
    const flush = () => {
      void dispatcher.flushAll().catch(() => undefined);
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }
  return runtime;
}

/** The v10 World each decisions world carries (`manual_world.data`). */
export function worldsFromDecisions(loaded: LoadedDecisions): World[] {
  const out: World[] = [];
  for (const d of loaded.worlds) {
    const data = d.manual_world?.data as World | undefined;
    if (data) out.push(data);
    else console.warn('[decisions] world has no manual_world row; skipped', d.world?.id);
  }
  return out;
}

export type BootResult =
  | {
      mode: 'ready';
      worlds: World[];
      favItems: string[];
      favFactories: string[];
      activeWorldId: string | null;
      migration: MigrationResult;
    }
  | {
      mode: 'read-only';
      worlds: World[];
      favItems: string[];
      favFactories: string[];
      activeWorldId: string | null;
      error: string;
    };

function readStoredActiveWorld(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_WORLD_KEY);
  } catch {
    return null;
  }
}

/** Today's loader, unchanged: v2, else v1, else nothing. Used read-only when the migration failed. */
function readV10ForReadOnly(): PersistedStateV2 | null {
  for (const key of ['satisfactories:v2', 'satisfactories:v1']) {
    try {
      const raw = readOnlyLocalStorage.getItem(key);
      if (!raw) continue;
      const v = loadV10(JSON.parse(raw));
      if (v) return v;
    } catch {
      // try the next key
    }
  }
  return null;
}

let booted: Promise<BootResult> | null = null;

/** Migrate (once) and load. Safe to call more than once (StrictMode): runs one time. */
export function bootDecisions(): Promise<BootResult> {
  booted ??= (async () => {
    const { db, repo } = getDecisions();
    const migration = await runFirstBootMigration({
      db,
      storage: readOnlyLocalStorage,
      loadV10,
      requestPersist: () =>
        navigator.storage?.persist ? navigator.storage.persist() : Promise.resolve(false),
    });
    if (migration.status === 'failed') {
      console.error('[decisions] migration failed', migration.error);
      const v10 = readV10ForReadOnly();
      showDecisionsNotice({ kind: 'read-only', error: migration.error });
      return {
        mode: 'read-only',
        worlds: v10?.worlds ?? [],
        favItems: v10?.favItems ?? [],
        favFactories: v10?.favFactories ?? [],
        activeWorldId: v10?.worldId ?? null,
        error: migration.error,
      };
    }
    const loaded = await repo.loadAll();
    if (migration.status === 'migrated') showDecisionsNotice({ kind: 'migrated' });
    const stored = readStoredActiveWorld();
    return {
      mode: 'ready',
      worlds: worldsFromDecisions(loaded),
      favItems: loaded.favorites.items,
      favFactories: loaded.favorites.factories,
      activeWorldId: stored ?? (migration.status === 'migrated' ? migration.activeWorldId : null),
      migration,
    };
  })();
  return booted;
}

export const EXPORT_FILE_TYPE = {
  mime: 'application/gzip',
  description: 'Satisfactories export',
  extensions: ['.gz'],
};

/** Build the export. Call `markExported(out.exportedAt)` once the file is actually saved. */
export async function exportDecisions(): Promise<{
  bytes: Uint8Array;
  jsonBytes: number;
  filename: string;
  exportedAt: string;
}> {
  const { repo, dispatcher } = getDecisions();
  await dispatcher.flushAll();
  return exportAll({ repo, appVersion: __APP_VERSION__, snapshots: snapshotPort, recordExport: false });
}

export async function markExported(at: string): Promise<void> {
  await recordExport(getDecisions().db, at);
  clearDecisionsNotice('migrated');
}

/** Import a picked file. `confirm` shows "This replaces all worlds on this device". */
export async function importDecisions(
  file: { name: string; bytes: Uint8Array },
  confirm: (p: PreparedImport) => boolean,
): Promise<{ prepared: PreparedImport; loaded: LoadedDecisions } | null> {
  const { repo, dispatcher } = getDecisions();
  await dispatcher.flushAll().catch(() => undefined);
  if (!repo.loaded) await repo.loadAll();
  const prepared = await importFile(file, { repo, loadV10, snapshots: snapshotPort, confirm });
  if (!prepared) return null;
  dispatcher.discardPending();
  return { prepared, loaded: repo.current() };
}

export type ExportInfo = { lastExportAt: string | null; reminderDue: boolean; daysSince: number | null };

export async function readExportInfo(): Promise<ExportInfo> {
  const r = await exportReminder(getDecisions().db);
  return { lastExportAt: r.lastExportAt, reminderDue: r.due, daysSince: r.daysSince };
}

export { GLOBAL_SCOPE };
