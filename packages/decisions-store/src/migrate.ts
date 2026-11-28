import {
  DECISIONS_SCHEMA_VERSION,
  FavoritesRowSchema,
  v10ToDecisionsV1,
  WorldDecisionsBodySchema,
  type PersistedStateV2,
  type WorldDecisions,
} from '@satisfactories/model';
import { writeCheckpoint } from './checkpoints';
import { GLOBAL_SCOPE, type DecisionsDb } from './db';
import { clearDecisionTables, emptyGlobalScope, putAppMeta, readAppMeta, writeScopeDiff, writeWorldFull } from './tables';

/** The v10 envelope key. Read only; this package never writes or removes it. */
export const V10_STORAGE_KEY = 'satisfactories:v2';
/** Older envelope key, read when `satisfactories:v2` is absent. */
export const V10_LEGACY_STORAGE_KEY = 'satisfactories:v1';
/** Legacy "last backup" timestamp, copied into `app_meta.last_export_at`. */
export const LAST_BACKUP_STORAGE_KEY = 'satisfactories:last-backup-at';

/** Read-only view of localStorage. The type has no setItem/removeItem on purpose. */
export type ReadOnlyStorage = { getItem(key: string): string | null };

/**
 * Runs the app's existing v10 load path: parse result → `migratePersisted` (older envelopes
 * reach v10). Returns null when the envelope can't be migrated. Injected because it needs the
 * app's recipe lookup.
 */
export type V10Loader = (raw: unknown) => PersistedStateV2 | null;

export type MigrationResult =
  | { status: 'already-migrated'; migratedAt: string }
  | { status: 'dexie-nonempty' }
  | { status: 'fresh-install' }
  | {
      status: 'migrated';
      sourceKey: string;
      worlds: number;
      factories: number;
      /** `worldId` from the v10 envelope, to seed the UI's active-world preference. */
      activeWorldId: string | null;
      persisted: boolean | null;
    }
  | { status: 'failed'; error: string; sourceKey: string | null };

export type MigrationOptions = {
  db: DecisionsDb;
  storage: ReadOnlyStorage;
  loadV10: V10Loader;
  now?: () => string;
  /** `navigator.storage.persist()`; called once after a successful migration. */
  requestPersist?: () => Promise<boolean>;
  /**
   * Debug-panel recovery: ignore the marker and overwrite Dexie from the v10 key. Fails (and
   * changes nothing) when there's no v10 envelope.
   */
  force?: boolean;
};

export type PreparedV10 = {
  sourceKey: string;
  envelope: PersistedStateV2;
  worlds: WorldDecisions[];
  favorites: { world_id: null; items: string[]; factories: string[] };
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Read the v10 envelope (v2, falling back to v1). Null means nothing is stored. Throws when it can't be used. */
export function prepareFromStorage(storage: ReadOnlyStorage, loadV10: V10Loader): PreparedV10 | null {
  const found = readV10Raw(storage);
  return found ? prepareFromV10Json(found.raw, found.sourceKey, loadV10) : null;
}

/** The stored v10 envelope text and its key (v2, else v1), or null. */
export function readV10Raw(storage: ReadOnlyStorage): { sourceKey: string; raw: string } | null {
  const v2 = storage.getItem(V10_STORAGE_KEY);
  if (v2) return { sourceKey: V10_STORAGE_KEY, raw: v2 };
  const v1 = storage.getItem(V10_LEGACY_STORAGE_KEY);
  if (v1) return { sourceKey: V10_LEGACY_STORAGE_KEY, raw: v1 };
  return null;
}

/** Parse + migrate a v10 envelope (from localStorage or a legacy backup file) and convert it. Throws on any problem. */
export function prepareFromV10Json(text: string, sourceKey: string, loadV10: V10Loader): PreparedV10 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`${sourceKey} is not valid JSON (${errorText(err)})`);
  }
  return prepareFromV10Value(parsed, sourceKey, loadV10);
}

export function prepareFromV10Value(parsed: unknown, sourceKey: string, loadV10: V10Loader): PreparedV10 {
  const envelope = loadV10(parsed);
  if (!envelope) throw new Error(`${sourceKey} could not be migrated to schema v10`);
  const { worlds, favorites } = v10ToDecisionsV1(envelope);
  const ids = new Set<string>();
  for (const w of worlds) {
    const check = WorldDecisionsBodySchema.safeParse(w);
    if (!check.success) {
      throw new Error(`world "${w.world?.name ?? '?'}" doesn't fit the decisions schema: ${check.error.message}`);
    }
    const id = w.world!.id;
    if (ids.has(id)) throw new Error(`duplicate world id ${id}`);
    ids.add(id);
    const factoryIds = new Set<string>();
    for (const f of w.factories) {
      if (factoryIds.has(f.id)) throw new Error(`world "${w.world!.name}" has two factories with id ${f.id}`);
      factoryIds.add(f.id);
    }
  }
  if (ids.has(GLOBAL_SCOPE)) throw new Error(`world id ${GLOBAL_SCOPE} is reserved`);
  const fav = FavoritesRowSchema.parse(favorites);
  return {
    sourceKey,
    envelope,
    worlds,
    favorites: { world_id: null, items: fav.items, factories: fav.factories },
  };
}

function validIso(value: string | null): string | null {
  if (!value) return null;
  return Number.isFinite(new Date(value).getTime()) ? value : null;
}

/** Write prepared v10 data into empty tables. Run inside a read-write transaction over all tables. */
export async function writePrepared(db: DecisionsDb, prepared: PreparedV10, at: string): Promise<void> {
  for (const d of prepared.worlds) {
    await writeWorldFull(db, d);
    await writeCheckpoint(db, d.world!.id, 0, d, at);
  }
  const g = emptyGlobalScope();
  g.favorites = prepared.favorites;
  await writeScopeDiff(db, GLOBAL_SCOPE, emptyGlobalScope(), g);
  await writeCheckpoint(db, GLOBAL_SCOPE, 0, g, at);
}

async function setMarker(db: DecisionsDb, at: string): Promise<void> {
  await putAppMeta(db, { key: 'decisions_schema_version', value: DECISIONS_SCHEMA_VERSION });
  await putAppMeta(db, { key: 'migrated_from_v10_at', value: at });
}

/**
 * One-time v10 localStorage → decisions v1 migration (schema-design-step3 §6, amendment 3).
 * Runs before the UI renders data. Never writes to `storage`. On failure nothing is written,
 * the marker stays unset, and the caller runs read-only from localStorage.
 */
export async function runFirstBootMigration(opts: MigrationOptions): Promise<MigrationResult> {
  const { db, storage } = opts;
  const now = opts.now ?? (() => new Date().toISOString());
  let sourceKey: string | null = null;
  try {
    if (!opts.force) {
      const meta = await readAppMeta(db);
      if (meta.migrated_from_v10_at) return { status: 'already-migrated', migratedAt: meta.migrated_from_v10_at };
      if ((await db.world.count()) > 0) {
        await db.transaction('rw', db.app_meta, () => setMarker(db, now()));
        return { status: 'dexie-nonempty' };
      }
    }

    const found = readV10Raw(storage);
    if (!found) {
      if (opts.force) throw new Error('there is no v10 data in localStorage to migrate');
      await db.transaction('rw', db.app_meta, () => setMarker(db, now()));
      return { status: 'fresh-install' };
    }
    sourceKey = found.sourceKey;
    const prepared = prepareFromV10Json(found.raw, found.sourceKey, opts.loadV10);

    const at = now();
    const lastBackup = validIso(storage.getItem(LAST_BACKUP_STORAGE_KEY));
    await db.transaction('rw', db.allTables, async () => {
      if (opts.force) await clearDecisionTables(db, true);
      await writePrepared(db, prepared, at);
      if (lastBackup && !opts.force) await putAppMeta(db, { key: 'last_export_at', value: lastBackup });
      await setMarker(db, at);
    });

    let persisted: boolean | null = null;
    if (opts.requestPersist) {
      try {
        persisted = await opts.requestPersist();
      } catch {
        persisted = null;
      }
    }
    return {
      status: 'migrated',
      sourceKey: prepared.sourceKey,
      worlds: prepared.worlds.length,
      factories: prepared.worlds.reduce((n, w) => n + w.factories.length, 0),
      activeWorldId: prepared.envelope.worldId,
      persisted,
    };
  } catch (err) {
    return { status: 'failed', error: errorText(err), sourceKey };
  }
}
