import { TABLE_COMPONENT, TABLE_DRONE_ROUTE, TABLE_PLATFORM, TABLE_STATION } from './tables';

/** Columns a table gained in a later schema, and the value older rows get (null = unknown). */
const ADDED_COLUMNS: [table: string, columns: string[]][] = [
  // v2 → v3: re-importing the `.sav` fills it in.
  [TABLE_COMPONENT, ['connection_state']],
  // v3 → v4 (Phase 4.1): re-importing the `.sav` fills them in.
  [TABLE_STATION, ['mode']],
  [TABLE_PLATFORM, ['smoothed_rate']],
  [TABLE_DRONE_ROUTE, ['trip_seconds', 'items_in_per_trip', 'items_out_per_trip']],
];

/**
 * Brings rows from an older snapshot schema up to the current one, so a restore of an older
 * `.satisfactories.json.gz` passes row validation.
 *
 * - v2 → v3: `component` rows without `connection_state` get `null` (unknown).
 * - v3 → v4: `station.mode`, `platform.smoothed_rate` and the `drone_route` trip columns get
 *   `null`. A v3 `platform.mode` of `unknown` stays: v3 couldn't tell an absent `mIsInLoadMode`
 *   (load) from a missing one.
 *
 * Returns new arrays for the tables it changes and leaves every other table as given.
 */
export function upgradeSnapshotTableRows(tables: Record<string, unknown[]>): Record<string, unknown[]> {
  let out = tables;
  for (const [table, columns] of ADDED_COLUMNS) {
    const rows = tables[table];
    if (!Array.isArray(rows)) continue;
    let changed = false;
    const upgraded = rows.map((row) => {
      if (!row || typeof row !== 'object') return row;
      const missing = columns.filter((c) => !(c in row));
      if (!missing.length) return row;
      changed = true;
      return { ...(row as Record<string, unknown>), ...Object.fromEntries(missing.map((c) => [c, null])) };
    });
    if (changed) out = { ...out, [table]: upgraded };
  }
  return out;
}
