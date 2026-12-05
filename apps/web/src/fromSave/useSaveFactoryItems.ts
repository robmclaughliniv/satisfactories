// Rob, Dec 5: everything the factory screen shows per item for an imported factory (right sidebar
// lists, Favorites cards, the resource detail panel and the left panel's linked factories), read
// once in `FactoryScreen` and shared.
import { useMemo } from 'react';
import { useWorldAudit } from '../audit/useAudit';
import { useLineDecisions } from '../decisions/useLineDecisions';
import type { FactorySaveData } from './FactoryFromSave';
import { saveLineTable, type SaveLineNames, type SaveLineRow } from './lineTable';
import { saveFactoryItems, type SaveFactoryItems } from './saveItemBalance';
import { factoryTransfers, type Transfer } from './saveTransfers';

export type SaveFactoryInfo = SaveFactoryItems & {
  imports: Transfer[];
  exports: Transfer[];
  /** The factory's line rows (null while read), for the detail panel's line names. */
  rows: SaveLineRow[] | null;
};

export function useSaveFactoryItems(
  worldId: string,
  factoryId: string,
  data: FactorySaveData,
  factories: readonly { id: string; name: string }[],
): SaveFactoryInfo | null {
  const audit = useWorldAudit(data.linked ? worldId : null, factories);
  const decisions = useLineDecisions(data.linked ? worldId : null);
  const group = data.balance?.factories[factoryId] ?? null;
  const names = data.balance?.names;
  const factoryKey = factories.map((f) => `${f.id}\u0001${f.name}`).join('\u0002');

  const transfers = useMemo(
    () =>
      factoryTransfers({
        factoryId,
        links: decisions.links,
        lines: decisions.lines,
        audit: audit.items,
        factoryNames: Object.fromEntries(factories.map((f) => [f.id, f.name])),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [factoryId, decisions.links, decisions.lines, audit.items, factoryKey],
  );

  const machines = data.view?.membership.machines;
  const rows = useMemo(() => {
    if (!data.lineState || !machines || !data.lines || !names) return null;
    const n: SaveLineNames = { building: (c) => names[c] ?? c, recipe: (c) => names[c] ?? null, item: (c) => names[c] ?? c };
    return saveLineTable({ state: data.lineState, lines: data.lines, rates: data.lines.machineRates, machines, names: n }).categories.flatMap((c) => c.rows);
  }, [data.lineState, data.lines, machines, names]);

  return useMemo(() => {
    if (!data.linked || !group || !names) return null;
    return { ...saveFactoryItems({ group, names, transfers, rows }), ...transfers, rows };
  }, [data.linked, group, names, transfers, rows]);
}
