import {
  BackupV1RowSchema,
  checkPlanRows,
  emptyPlanRows,
  PlanMigrationReportRowSchema,
  PlanRowsSchema,
  type BackupV1Row,
  type PlanMigrationReportRow,
  type PlanRows,
} from '@satisfactories/model';
import type { Table } from 'dexie';
import { requirePlanSchema, type DecisionsDb } from './db';

/**
 * Read and write helpers for the Phase 5.1b plan stores (design §3, §3.6, §5.6).
 *
 * Not wired into the app: nothing calls these outside tests until the cutover ships with the 5.2
 * editors. Every helper needs a database opened with `{ schema: 2 }` and throws otherwise.
 */

type RowTable = Table<{ world_id: string; id: string }, [string, string]>;

function rowTables(db: DecisionsDb): Array<[keyof Omit<PlanRows, 'world_id'>, RowTable]> {
  return [
    ['planned_lines', db.planned_line as unknown as RowTable],
    ['planned_supply', db.planned_supply as unknown as RowTable],
    ['planned_links', db.planned_link as unknown as RowTable],
    ['planned_stations', db.planned_station as unknown as RowTable],
    ['planned_routes', db.planned_route as unknown as RowTable],
  ];
}

/** One world's plan rows, validated. Empty arrays when nothing has been written. */
export async function readPlanRows(db: DecisionsDb, worldId: string): Promise<PlanRows> {
  requirePlanSchema(db);
  const rows = emptyPlanRows(worldId);
  await db.transaction('r', rowTables(db).map(([, t]) => t), async () => {
    for (const [field, table] of rowTables(db)) {
      (rows[field] as unknown[]) = await table.where('world_id').equals(worldId).toArray();
    }
  });
  return PlanRowsSchema.parse(rows) as PlanRows;
}

/**
 * Replace one world's plan rows in one transaction. Refuses (and writes nothing) when
 * `checkPlanRows` finds a problem. `factoryIds` lets it check factory endpoints too.
 */
export async function replacePlanRows(
  db: DecisionsDb,
  rows: PlanRows,
  factoryIds?: ReadonlySet<string>,
): Promise<void> {
  requirePlanSchema(db);
  const problems = checkPlanRows(rows, rows.world_id, factoryIds);
  if (problems.length) throw new Error(`plan rows for ${rows.world_id} are not valid: ${problems.join('; ')}`);
  await db.transaction('rw', rowTables(db).map(([, t]) => t), async () => {
    for (const [field, table] of rowTables(db)) {
      await table.where('world_id').equals(rows.world_id).delete();
      await table.bulkPut(rows[field] as Array<{ world_id: string; id: string }>);
    }
  });
}

/** Remove one world's plan rows (not its backups or report). */
export async function deletePlanRows(db: DecisionsDb, worldId: string): Promise<void> {
  requirePlanSchema(db);
  await db.transaction('rw', rowTables(db).map(([, t]) => t), async () => {
    for (const [, table] of rowTables(db)) await table.where('world_id').equals(worldId).delete();
  });
}

/** Add a `backup_v1` row. Backups are never overwritten: a second write with the same id throws. */
export async function writeBackupV1(db: DecisionsDb, row: BackupV1Row): Promise<void> {
  requirePlanSchema(db);
  await db.backup_v1.add(BackupV1RowSchema.parse(row));
}

/** A world's `backup_v1` rows, oldest first. */
export async function readBackupsV1(db: DecisionsDb, worldId: string): Promise<BackupV1Row[]> {
  requirePlanSchema(db);
  const rows = await db.backup_v1.where('world_id').equals(worldId).toArray();
  return rows.map((r) => BackupV1RowSchema.parse(r)).sort((a, b) => a.written_at.localeCompare(b.written_at));
}

/** Keep the latest report for a world (one row per world). */
export async function putPlanMigrationReport(db: DecisionsDb, row: PlanMigrationReportRow): Promise<void> {
  requirePlanSchema(db);
  // `report` and `parity` are `unknown` in the schema; a JSON round trip keeps the stored row plain data.
  await db.plan_migration_report.put(PlanMigrationReportRowSchema.parse(JSON.parse(JSON.stringify(row))));
}

export async function readPlanMigrationReport(db: DecisionsDb, worldId: string): Promise<PlanMigrationReportRow | null> {
  requirePlanSchema(db);
  const row = await db.plan_migration_report.get(worldId);
  return row ? PlanMigrationReportRowSchema.parse(row) : null;
}
