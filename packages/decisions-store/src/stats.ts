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
