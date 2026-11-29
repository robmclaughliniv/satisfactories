import type { BuildableRow } from '@satisfactories/model';
import type { ReferenceBuilding, ReferenceDataset } from '@satisfactories/reference';
import { cmp } from './hash';

/** log2(2.5): the game's power exponent for clock speed (wiki: Clock speed). */
export const POWER_CLOCK_EXPONENT = 1.321928;

export type RateNote =
  /** No recipe set, or the recipe isn't in the reference: no item rates. */
  | 'no_recipe'
  | 'recipe_unknown'
  /** Building isn't in the reference, or the reference gives it no power figure. */
  | 'power_unknown'
  /** Variable-power building (Converter, Particle Accelerator, Quantum Encoder): the mean of min and max. */
  | 'power_variable_mean'
  /** Extractor: items need the node's purity, which v1 doesn't join yet. Power only. */
  | 'extractor_items_skipped'
  /** Generator: the reference has no output MW yet, so neither production nor use is counted. */
  | 'generator_skipped';

export type MachineRates = {
  key: string;
  /** item class → items (or m³ for fluids) per minute. Sorted keys. */
  products: Record<string, number>;
  ingredients: Record<string, number>;
  /** Consumption in MW, or null when unknown. */
  powerMW: number | null;
  notes: RateNote[];
};

type MinMax = { min: number; max: number };
const isRange = (p: number | MinMax | undefined): p is MinMax => typeof p === 'object' && p !== null;

const sortRecord = (r: Map<string, number>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const k of [...r.keys()].sort(cmp)) out[k] = r.get(k)!;
  return out;
};

/**
 * Items/min and MW for one machine (handoff §5).
 *
 * - `clock` is a fraction (1 = 100%, 2.5 = 250%); null counts as 1.
 * - `production_boost` is a **multiplier** (importer: 1 when absent on a production building,
 *   `mCurrentProductionBoost` as saved otherwise, e.g. 2 with a full set of Somersloops). So the
 *   formula is `× boost`, not `× (1 + boost)`. Null counts as 1.
 * - Products: `amount × 60 / durationSec × clock × boost`. Ingredients: the same without `boost`
 *   (Somersloops add output for the same input, wiki: Production amplifier).
 * - Power: `base × clock^1.321928 × boost²`. Variable-power buildings use the mean of the
 *   recipe's (or else the building's) min/max.
 */
export function machineRates(
  buildable: Pick<BuildableRow, 'key' | 'class_short' | 'category' | 'recipe_short' | 'clock' | 'production_boost'>,
  reference: ReferenceDataset,
): MachineRates {
  const notes: RateNote[] = [];
  const clock = buildable.clock ?? 1;
  const boost = buildable.production_boost ?? 1;
  const products = new Map<string, number>();
  const ingredients = new Map<string, number>();
  const building: ReferenceBuilding | undefined =
    reference.buildings[buildable.class_short] ??
    reference.buildings[reference.buildingAliases?.[buildable.class_short] ?? ''];

  if (buildable.category === 'generator') {
    return { key: buildable.key, products: {}, ingredients: {}, powerMW: null, notes: ['generator_skipped'] };
  }

  const recipe = buildable.recipe_short ? reference.recipes[buildable.recipe_short] : undefined;
  if (buildable.category === 'production') {
    if (!buildable.recipe_short) notes.push('no_recipe');
    else if (!recipe) notes.push('recipe_unknown');
    else {
      const perMin = (60 / recipe.durationSec) * clock;
      for (const p of recipe.products) products.set(p.item, (products.get(p.item) ?? 0) + p.amount * perMin * boost);
      for (const i of recipe.ingredients) ingredients.set(i.item, (ingredients.get(i.item) ?? 0) + i.amount * perMin);
    }
  } else if (buildable.category === 'extractor') {
    notes.push('extractor_items_skipped');
  }

  let base: number | null = null;
  const power = recipe?.powerMW ?? building?.powerMW;
  if (isRange(power)) {
    base = (power.min + power.max) / 2;
    notes.push('power_variable_mean');
  } else if (typeof power === 'number') {
    base = power;
  } else {
    notes.push('power_unknown');
  }
  const powerMW = base === null ? null : base * clock ** POWER_CLOCK_EXPONENT * boost ** 2;
  return { key: buildable.key, products: sortRecord(products), ingredients: sortRecord(ingredients), powerMW, notes };
}

export type LineRates = {
  products: Record<string, number>;
  ingredients: Record<string, number>;
  /** Sum of known member power. */
  powerMW: number;
  /** Members whose power is unknown. */
  powerUnknown: number;
};

/** Sum of `machineRates` over a line's members (handoff §5). */
export function lineRates(
  line: { member_keys: readonly string[] },
  view: { byKey: ReadonlyMap<string, BuildableRow> },
  reference: ReferenceDataset,
): LineRates {
  const products = new Map<string, number>();
  const ingredients = new Map<string, number>();
  let powerMW = 0;
  let powerUnknown = 0;
  for (const key of line.member_keys) {
    const b = view.byKey.get(key);
    if (!b) continue;
    const r = machineRates(b, reference);
    for (const [k, v] of Object.entries(r.products)) products.set(k, (products.get(k) ?? 0) + v);
    for (const [k, v] of Object.entries(r.ingredients)) ingredients.set(k, (ingredients.get(k) ?? 0) + v);
    if (r.powerMW === null) powerUnknown++;
    else powerMW += r.powerMW;
  }
  return { products: sortRecord(products), ingredients: sortRecord(ingredients), powerMW, powerUnknown };
}
