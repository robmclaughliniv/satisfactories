import type { BuildingCategory, ItemForm, ReferenceDataset } from '../schema';

/**
 * Normalizer for the greeny/SatisfactoryTools `data*.json` format
 * (https://github.com/greeny/SatisfactoryTools, `data/`).
 *
 * Surprises handled here:
 * - greeny keys machines by their **descriptor** (`Desc_ConstructorMk1_C`), while save files
 *   use the **buildable actor** class (`Build_ConstructorMk1_C`). Buildings and `producedIn`
 *   are rewritten Desc_ → Build_.
 * - greeny already converts fluids from the game's mL to m³, so amounts are copied as-is.
 *   (The Docs normalizer must divide by 1000.)
 * - greeny only has a `liquid` flag. Gases are listed by hand in `sources/greeny-item-forms.json`.
 * - Alternate recipe names carry an `Alternate: ` prefix; it is kept in `displayName`.
 */

interface GreenyAmount {
  item: string;
  amount: number;
}

interface GreenyRaw {
  items: Record<string, { className: string; name: string; liquid: boolean; stackSize: number; sinkPoints: number }>;
  recipes: Record<
    string,
    {
      className: string;
      name: string;
      alternate: boolean;
      time: number;
      inMachine: boolean;
      producedIn: string[];
      ingredients: GreenyAmount[];
      products: GreenyAmount[];
      isVariablePower: boolean;
      minPower: number;
      maxPower: number;
    }
  >;
  buildings: Record<string, { className: string; name: string; metadata?: { powerConsumption?: number } }>;
  resources: Record<string, { item: string }>;
  miners: Record<string, { className: string }>;
  generators: Record<string, { className: string }>;
}

export interface GreenyOptions {
  datasetId: string;
  gameVersion: string;
  /** Item class → form, overriding greeny's `liquid` flag (used for gases). */
  itemForms?: Record<string, ItemForm>;
  /** Extra extraction buildables greeny keeps outside `miners` (descriptor class names). */
  extraExtractors?: string[];
}

export const descToBuild = (cls: string): string => (cls.startsWith('Desc_') ? `Build_${cls.slice(5)}` : cls);

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

export function fromGreeny(input: unknown, opts: GreenyOptions): ReferenceDataset {
  const raw = input as GreenyRaw;
  if (!raw || typeof raw !== 'object' || !raw.items || !raw.recipes || !raw.buildings) {
    throw new Error('fromGreeny: input is not a greeny data file (missing items/recipes/buildings)');
  }

  const items: ReferenceDataset['items'] = {};
  for (const [key, it] of Object.entries(raw.items)) {
    const override = opts.itemForms?.[key];
    items[key] = {
      className: key,
      displayName: it.name,
      form: override ?? (it.liquid ? 'liquid' : 'solid'),
      ...(it.stackSize > 0 ? { stackSize: it.stackSize } : {}),
      ...(Number.isInteger(it.sinkPoints) && it.sinkPoints >= 0 ? { sinkPoints: it.sinkPoints } : {}),
    };
  }

  // Machine recipes only: what a save's mCurrentRecipe can point at.
  const recipes: ReferenceDataset['recipes'] = {};
  const producers = new Set<string>();
  const recipePower = new Map<string, { min: number; max: number }>();
  for (const [key, r] of Object.entries(raw.recipes)) {
    if (!r.inMachine || r.producedIn.length === 0) continue;
    const producedIn = [...new Set(r.producedIn.map(descToBuild))].sort();
    producedIn.forEach((b) => producers.add(b));
    const powerMW = r.isVariablePower ? { min: r.minPower, max: r.maxPower } : undefined;
    if (powerMW) {
      for (const b of producedIn) {
        const prev = recipePower.get(b);
        recipePower.set(b, prev ? { min: Math.min(prev.min, powerMW.min), max: Math.max(prev.max, powerMW.max) } : powerMW);
      }
    }
    recipes[key] = {
      className: key,
      displayName: r.name,
      alternate: r.alternate,
      durationSec: round(r.time),
      producedIn,
      ingredients: r.ingredients.map((a) => ({ item: a.item, amount: round(a.amount) })),
      products: r.products.map((a) => ({ item: a.item, amount: round(a.amount) })),
      ...(powerMW ? { powerMW } : {}),
    };
  }

  const buildingCats = new Map<string, BuildingCategory>();
  for (const b of producers) buildingCats.set(b, 'production');
  for (const m of [...Object.keys(raw.miners ?? {}), ...(opts.extraExtractors ?? [])]) buildingCats.set(descToBuild(m), 'extraction');
  for (const g of Object.keys(raw.generators ?? {})) buildingCats.set(descToBuild(g), 'power');

  const buildings: ReferenceDataset['buildings'] = {};
  for (const [buildCls, category] of buildingCats) {
    const descCls = buildCls.replace(/^Build_/, 'Desc_');
    const b = raw.buildings[descCls];
    if (!b) throw new Error(`fromGreeny: building ${descCls} referenced but not defined`);
    // Fixed nameplate wins. Only buildings with no fixed draw (Converter, Particle Accelerator,
    // Quantum Encoder) take the min/max range of their recipes. greeny also flags a few recipes in
    // fixed-power machines as variable (e.g. Ballistic Warp Drive); those keep powerMW on the recipe.
    const fixed = b.metadata?.powerConsumption ?? 0;
    const powerMW = fixed > 0 ? fixed : recipePower.get(buildCls);
    buildings[buildCls] = {
      className: buildCls,
      displayName: b.name,
      category,
      ...(powerMW !== undefined ? { powerMW } : {}),
    };
  }

  const resources: ReferenceDataset['resources'] = {};
  for (const res of Object.values(raw.resources ?? {})) {
    const it = raw.items[res.item];
    if (!it) throw new Error(`fromGreeny: resource ${res.item} has no item entry`);
    resources[res.item] = { className: res.item, displayName: it.name };
  }

  return {
    datasetId: opts.datasetId,
    source: 'greeny',
    gameVersion: opts.gameVersion,
    buildVersion: null,
    items,
    recipes,
    buildings,
    resources,
  };
}
