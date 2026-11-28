import type { LegacyNameMap, ReferenceBuilding, ReferenceDataset, ReferenceItem, ReferenceRecipe } from './schema';

/**
 * Short class name from a full class path or a bare name:
 * `/Game/FactoryGame/Recipes/Constructor/Recipe_IronPlate.Recipe_IronPlate_C` → `Recipe_IronPlate_C`.
 * Also strips UE's `BlueprintGeneratedClass'…'` wrapper.
 */
export function shortClass(pathOrName: string): string {
  let s = pathOrName.trim();
  const quoted = /^[A-Za-z]+'(.*)'$/.exec(s);
  if (quoted) s = quoted[1];
  s = s.replace(/^["']|["']$/g, '');
  const dot = s.lastIndexOf('.');
  return dot >= 0 ? s.slice(dot + 1) : s;
}

export interface Lookup {
  getItem(cls: string): ReferenceItem | undefined;
  getRecipe(cls: string): ReferenceRecipe | undefined;
  /** Accepts the `Build_*` actor class, its `Desc_*` descriptor, or a save class listed in `buildingAliases`. */
  getBuilding(cls: string): ReferenceBuilding | undefined;
  /** Item or building display name (today's app data) → class. For recipes pass the app recipe id. */
  legacyNameToClass(name: string, kind?: 'item' | 'building' | 'recipe'): string | undefined;
  /** Class → today's app display name (item, building or recipe). */
  classToLegacyName(cls: string): string | undefined;
}

export function createLookup(ds: ReferenceDataset, legacy: LegacyNameMap): Lookup {
  const reverse = new Map<string, string>();
  for (const [name, cls] of Object.entries(legacy.items)) reverse.set(cls, name);
  for (const [name, cls] of Object.entries(legacy.buildings)) reverse.set(cls, name);
  for (const { name, className } of Object.values(legacy.recipes)) reverse.set(className, name);

  return {
    getItem: (cls) => ds.items[shortClass(cls)],
    getRecipe: (cls) => ds.recipes[shortClass(cls)],
    getBuilding: (cls) => {
      const s = shortClass(cls);
      const alias = ds.buildingAliases?.[s];
      return ds.buildings[s] ?? ds.buildings[s.replace(/^Desc_/, 'Build_')] ?? (alias ? ds.buildings[alias] : undefined);
    },
    legacyNameToClass: (name, kind = 'item') => {
      if (kind === 'item') return legacy.items[name];
      if (kind === 'building') return legacy.buildings[name];
      return legacy.recipes[name]?.className;
    },
    classToLegacyName: (cls) => reverse.get(shortClass(cls)),
  };
}

export interface JoinReport {
  total: number;
  resolved: number;
  resolvedPct: number;
  unresolved: string[];
}

/** How many save class names (paths or short names) resolve to an item, recipe, building or resource. */
export function joinClassNames(ds: ReferenceDataset, classNames: string[]): JoinReport {
  const look = createLookup(ds, { datasetId: ds.datasetId, items: {}, buildings: {}, recipes: {} });
  const unique = [...new Set(classNames.map(shortClass))].sort();
  const unresolved = unique.filter(
    (c) => !look.getItem(c) && !look.getRecipe(c) && !look.getBuilding(c) && !ds.resources[c],
  );
  const resolved = unique.length - unresolved.length;
  return {
    total: unique.length,
    resolved,
    resolvedPct: unique.length ? Math.round((resolved / unique.length) * 1000) / 10 : 0,
    unresolved,
  };
}
