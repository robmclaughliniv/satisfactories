import type { LegacyNameMap, ReferenceDataset } from './schema';

/** Shape of today's `apps/web/src/data/satisfactory-game-data.json` (only the fields we match on). */
export interface LegacyGameData {
  items: Record<string, unknown>;
  buildings: Record<string, unknown>;
  recipes: Array<{
    id: string;
    name: string;
    building: string;
    alt: boolean;
    inputs: Array<{ item: string }>;
    outputs: Array<{ item: string }>;
  }>;
}

/** Hand fixes for names the matcher can't resolve on its own (`sources/legacy-overrides.json`). */
export interface LegacyOverrides {
  items?: Record<string, string>;
  buildings?: Record<string, string>;
  /** App recipe id → recipe class. */
  recipes?: Record<string, string>;
}

export interface CoverageSection {
  total: number;
  matched: number;
  overridden: string[];
  unmatched: string[];
  ambiguous: Array<{ name: string; candidates: string[] }>;
}

export interface LegacyCoverage {
  datasetId: string;
  items: CoverageSection;
  buildings: CoverageSection;
  recipes: CoverageSection;
  /** Keys of `resource-unlocks.json` (item display names) checked against the item map. */
  resourceUnlocks: { total: number; matched: number; unmatched: string[] };
}

const stripAlt = (name: string) => name.replace(/^Alternate:\s*/, '');
const section = (total: number): CoverageSection => ({ total, matched: 0, overridden: [], unmatched: [], ambiguous: [] });
const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);

function byName<T extends { displayName: string }>(rec: Record<string, T>, norm: (s: string) => string = (s) => s) {
  const idx = new Map<string, string[]>();
  for (const [cls, v] of Object.entries(rec)) {
    const k = norm(v.displayName);
    idx.set(k, [...(idx.get(k) ?? []), cls]);
  }
  return idx;
}

/**
 * Match today's display-name data to class names. Pure: no file I/O.
 * Display name first; recipes also check building + alternate flag, then ingredient/product sets on clashes.
 */
export function buildLegacyMap(
  ds: ReferenceDataset,
  legacy: LegacyGameData,
  unlockNames: string[],
  overrides: LegacyOverrides = {},
): { map: LegacyNameMap; coverage: LegacyCoverage } {
  const map: LegacyNameMap = { datasetId: ds.datasetId, items: {}, buildings: {}, recipes: {} };

  const matchSimple = <T extends { displayName: string }>(
    names: string[],
    rec: Record<string, T>,
    over: Record<string, string>,
    out: Record<string, string>,
  ): CoverageSection => {
    const cov = section(names.length);
    const idx = byName(rec);
    for (const name of names) {
      if (over[name]) {
        if (!rec[over[name]]) throw new Error(`override ${name} → ${over[name]} is not in ${ds.datasetId}`);
        out[name] = over[name];
        cov.overridden.push(name);
        cov.matched++;
        continue;
      }
      const hits = idx.get(name) ?? [];
      if (hits.length === 1) {
        out[name] = hits[0];
        cov.matched++;
      } else if (hits.length === 0) cov.unmatched.push(name);
      else cov.ambiguous.push({ name, candidates: hits.sort() });
    }
    return cov;
  };

  const items = matchSimple(Object.keys(legacy.items).sort(), ds.items, overrides.items ?? {}, map.items);
  const buildings = matchSimple(Object.keys(legacy.buildings).sort(), ds.buildings, overrides.buildings ?? {}, map.buildings);

  const recipes = section(legacy.recipes.length);
  const recipeIdx = byName(ds.recipes, stripAlt);
  const itemCls = (n: string) => map.items[n] ?? `?${n}`;
  for (const r of [...legacy.recipes].sort((a, b) => a.id.localeCompare(b.id))) {
    const over = overrides.recipes?.[r.id];
    if (over) {
      if (!ds.recipes[over]) throw new Error(`override recipe ${r.id} → ${over} is not in ${ds.datasetId}`);
      map.recipes[r.id] = { name: r.name, className: over };
      recipes.overridden.push(r.id);
      recipes.matched++;
      continue;
    }
    const building = map.buildings[r.building];
    let hits = (recipeIdx.get(stripAlt(r.name)) ?? []).filter((cls) => {
      const rec = ds.recipes[cls];
      return rec.alternate === r.alt && (!building || rec.producedIn.includes(building));
    });
    if (hits.length > 1) {
      const ins = r.inputs.map((x) => itemCls(x.item));
      const outs = r.outputs.map((x) => itemCls(x.item));
      hits = hits.filter((cls) => {
        const rec = ds.recipes[cls];
        return sameSet(rec.ingredients.map((x) => x.item), ins) && sameSet(rec.products.map((x) => x.item), outs);
      });
    }
    if (hits.length === 1) {
      map.recipes[r.id] = { name: r.name, className: hits[0] };
      recipes.matched++;
    } else if (hits.length === 0) recipes.unmatched.push(r.id);
    else recipes.ambiguous.push({ name: r.id, candidates: hits.sort() });
  }

  const unlockMissing = unlockNames.filter((n) => !map.items[n]).sort();
  const coverage: LegacyCoverage = {
    datasetId: ds.datasetId,
    items,
    buildings,
    recipes,
    resourceUnlocks: { total: unlockNames.length, matched: unlockNames.length - unlockMissing.length, unmatched: unlockMissing },
  };
  return { map, coverage };
}
