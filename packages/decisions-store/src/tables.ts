import {
  appMetaFromRows,
  emptyWorldDecisions,
  type AppMeta,
  type AppMetaRow,
  type FavoritesRow,
  type WorldDecisions,
} from '@satisfactories/model';
import { GLOBAL_SCOPE, ROW_TABLES, type DecisionsDb } from './db';

/** Row helpers shared by the repository, the migration and import. Call inside a Dexie transaction where noted. */

export function emptyGlobalFavorites(): FavoritesRow {
  return { world_id: null, items: [], factories: [] };
}

/** In-memory container for the app-wide favorites row. Only `favorites` is used. */
export function emptyGlobalScope(): WorldDecisions {
  const d = emptyWorldDecisions();
  d.favorites = emptyGlobalFavorites();
  return d;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Read one world's decisions. `command_log` is always empty in memory; the log lives only in Dexie. */
export async function readWorld(db: DecisionsDb, worldId: string): Promise<WorldDecisions | null> {
  const world = await db.world.get(worldId);
  if (!world) return null;
  const d = emptyWorldDecisions();
  d.world = world;
  d.manual_world = (await db.manual_world.get(worldId)) ?? null;
  d.favorites = (await db.favorites.get(worldId)) ?? null;
  for (const [field, table] of ROW_TABLES) {
    (d[field] as unknown[]) = await db.table(table).where('world_id').equals(worldId).toArray();
  }
  return d;
}

export async function readGlobalFavorites(db: DecisionsDb): Promise<FavoritesRow> {
  const row = await db.favorites.get(GLOBAL_SCOPE);
  return row ? { ...row, world_id: null } : emptyGlobalFavorites();
}

/**
 * Write only what changed between `before` and `after` for one scope. Must run inside a
 * read-write transaction over the decisions tables. `after.world === null` deletes the scope.
 */
export async function writeScopeDiff(
  db: DecisionsDb,
  scopeId: string,
  before: WorldDecisions,
  after: WorldDecisions,
): Promise<void> {
  if (scopeId === GLOBAL_SCOPE) {
    if (!same(before.favorites, after.favorites)) {
      await db.favorites.put({ ...(after.favorites ?? emptyGlobalFavorites()), world_id: null }, GLOBAL_SCOPE);
    }
    return;
  }
  if (!after.world) {
    await deleteWorldRows(db, scopeId);
    return;
  }
  if (!same(before.world, after.world)) await db.world.put(after.world);
  if (!same(before.manual_world, after.manual_world)) {
    if (after.manual_world) await db.manual_world.put(after.manual_world);
    else await db.manual_world.delete(scopeId);
  }
  if (!same(before.favorites, after.favorites)) {
    if (after.favorites) await db.favorites.put(after.favorites, scopeId);
    else await db.favorites.delete(scopeId);
  }
  for (const [field, tableName] of ROW_TABLES) {
    const table = db.table(tableName);
    const prev = new Map((before[field] as Array<{ id: string }>).map((r) => [r.id, r]));
    const next = after[field] as Array<{ id: string }>;
    const puts = next.filter((r) => !same(prev.get(r.id), r));
    const nextIds = new Set(next.map((r) => r.id));
    const deletes = [...prev.keys()].filter((id) => !nextIds.has(id)).map((id) => [scopeId, id]);
    if (puts.length) await table.bulkPut(puts);
    if (deletes.length) await table.bulkDelete(deletes);
  }
}

/** Write a whole world (used by the migration and import, on empty tables). */
export async function writeWorldFull(db: DecisionsDb, d: WorldDecisions): Promise<void> {
  if (!d.world) throw new Error('writeWorldFull: world row missing');
  const empty = emptyWorldDecisions();
  await writeScopeDiff(db, d.world.id, empty, { ...d, command_log: [] });
}

export async function deleteWorldRows(db: DecisionsDb, worldId: string): Promise<void> {
  await db.world.delete(worldId);
  await db.manual_world.delete(worldId);
  await db.favorites.delete(worldId);
  for (const [, tableName] of ROW_TABLES) {
    await db.table(tableName).where('world_id').equals(worldId).delete();
  }
  await db.command_log.where('world_id').equals(worldId).delete();
  await db.checkpoint.where('world_id').equals(worldId).delete();
  // Plan stores exist only at schema 2 (5.1b); nothing writes them before the cutover.
  for (const t of db.planTables) await t.where('world_id').equals(worldId).delete();
}

/** Clear every decisions table. `keepMeta` keeps `app_meta` (the migration marker and last export). */
export async function clearDecisionTables(db: DecisionsDb, keepMeta: boolean): Promise<void> {
  for (const t of db.allTables) {
    if (keepMeta && t === db.app_meta) continue;
    await t.clear();
  }
}

export async function readAppMeta(db: DecisionsDb): Promise<AppMeta> {
  return appMetaFromRows(await db.app_meta.toArray());
}

export async function putAppMeta(db: DecisionsDb, row: AppMetaRow): Promise<void> {
  await db.app_meta.put(row);
}
