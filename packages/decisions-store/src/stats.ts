import type { AppMeta } from '@satisfactories/model';
import type { DecisionsDb } from './db';
import { readAppMeta } from './tables';

export type DecisionsStats = {
  meta: AppMeta;
  /** Row count per Dexie table. */
  counts: Record<string, number>;
  commandLog: { count: number; bytes: number };
  checkpoints: { count: number; bytes: number };
};

function jsonBytes(rows: unknown[]): number {
  let n = 0;
  for (const r of rows) n += JSON.stringify(r).length;
  return n;
}

/** Counts and sizes for the `?debug=decisions` panel and test reporting. */
export async function readStats(db: DecisionsDb): Promise<DecisionsStats> {
  return db.transaction('r', db.allTables, async () => {
    const counts: Record<string, number> = {};
    for (const t of db.allTables) counts[t.name] = await t.count();
    const log = await db.command_log.toArray();
    const cps = await db.checkpoint.toArray();
    return {
      meta: await readAppMeta(db),
      counts,
      commandLog: { count: log.length, bytes: jsonBytes(log) },
      checkpoints: { count: cps.length, bytes: jsonBytes(cps) },
    };
  });
}

/** True when commands were logged after `app_meta.last_export_at` (or ever, with no export yet). */
export async function hasCommandsSinceExport(db: DecisionsDb): Promise<boolean> {
  const meta = await readAppMeta(db);
  if (!meta.last_export_at) return (await db.command_log.count()) > 0;
  const since = meta.last_export_at;
  return (await db.command_log.filter((c) => c.at > since).count()) > 0;
}

export const EXPORT_REMINDER_DAYS = 7;

/**
 * The Worlds screen's gentle reminder: more than `EXPORT_REMINDER_DAYS` since the last export
 * (or, with none, since the migration) and there are changes since then.
 */
export async function exportReminder(
  db: DecisionsDb,
  now = Date.now(),
): Promise<{ lastExportAt: string | null; due: boolean; daysSince: number | null }> {
  const meta = await readAppMeta(db);
  const ref = meta.last_export_at ?? meta.migrated_from_v10_at;
  const daysSince = ref ? Math.floor((now - new Date(ref).getTime()) / 86_400_000) : null;
  const due = daysSince !== null && daysSince > EXPORT_REMINDER_DAYS && (await hasCommandsSinceExport(db));
  return { lastExportAt: meta.last_export_at, due, daysSince };
}
