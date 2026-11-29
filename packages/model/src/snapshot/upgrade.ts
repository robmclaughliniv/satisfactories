import { TABLE_COMPONENT } from './tables';

/**
 * Brings rows from an older snapshot schema up to the current one, so a restore of an older
 * `.satisfactories.json.gz` passes row validation.
 *
 * - v2 → v3: `component` rows without `connection_state` get `null` (unknown). Re-importing the
 *   `.sav` fills it in.
 *
 * Returns new arrays for the tables it changes and leaves every other table as given.
 */
export function upgradeSnapshotTableRows(tables: Record<string, unknown[]>): Record<string, unknown[]> {
  const components = tables[TABLE_COMPONENT];
  if (!Array.isArray(components)) return tables;
  let changed = false;
  const upgraded = components.map((row) => {
    if (row && typeof row === 'object' && !('connection_state' in row)) {
      changed = true;
      return { ...(row as Record<string, unknown>), connection_state: null };
    }
    return row;
  });
  return changed ? { ...tables, [TABLE_COMPONENT]: upgraded } : tables;
}
