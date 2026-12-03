import type { BuildingCategory, ReferenceDataset } from '../schema';

/**
 * Normalizer for the SatisfactoryTools (SFTools) game-data export, the JSON that
 * https://www.satisfactorytools.com loads for a game version: `{ data: {...}, metadata: {...} }`.
 * The older greeny/SatisfactoryTools `data*.json` files use the same class-name keys.
 *
 * Surprises handled here:
 * - SFTools keys machines by their **descriptor** (`Desc_ConstructorMk1_C`), while save files
 *   use the **buildable actor** class (`Build_ConstructorMk1_C`). Buildings and `producedIn`
 *   are rewritten Desc_ → Build_.
 * - SFTools already converts recipe fluid amounts from the game's mL to m³, so amounts are copied
 *   as-is. (The Docs normalizer must divide by 1000.) Fluid `stackSize` is still in mL, so it is
 *   dropped for liquids and gases.
 * - Variable-power recipes store `variablePowerDrawConstant` (min MW) and
 *   `variablePowerDrawFactor` (range), so max = constant + factor.
 * - Alternate recipe names carry an `Alternate: ` prefix; it is kept in `displayName`.
 */

interface SftAmount {
  item: string;
  amount: number;
}

interface SftData {
  items: Record<string, { className: string; name: string; form: 'solid' | 'liquid' | 'gas'; stackSize: number; sinkPoints: number; energy?: number }>;
  recipes: Record<
    string,
    {
      className: string;
      name: string;
      alternate: boolean;
      time: number;
      producedIn: string[];
      ingredients: SftAmount[];
      products: SftAmount[];
      variablePowerDraw: boolean;
      variablePowerDrawConstant: number;
      variablePowerDrawFactor: number;
    }
  >;
  buildings: Record<
    string,
    {
      className: string;
      name: string;
      powerUsage: number;
      powerProduction: number;
      sloopSlots: number;
      miningRatePerCycle: number;
      miningCycleLength?: number;
      allowedResources: string[];
      supplementalToPowerRatio?: number;
      fuel?: { item: string; supplementalItem: string | null; byproduct: string | null; byproductAmount: number }[];
      isVehicle: boolean;
    }
  >;
  resources: string[];
}

export interface SatisfactoryToolsOptions {
  datasetId: string;
  gameVersion: string;
  /** Extraction buildables SFTools doesn't mark as miners (descriptor class names). */
  extraExtractors?: string[];
  /** Extraction rates SFTools leaves at 0 (descriptor class names), e.g. the Water Extractor. */
  extractionOverrides?: Record<string, { perMin: number; purity: boolean }>;
}

export const descToBuild = (cls: string): string => (cls.startsWith('Desc_') ? `Build_${cls.slice(5)}` : cls);

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

type SftBuilding = SftData['buildings'][string];

/**
 * Extraction per minute at 100% clock on a normal node. SFTools gives `miningRatePerCycle` per
 * `miningCycleLength` seconds, in items for solids and mL for fluids (an extractor whose allowed
 * resources are all fluids).
 */
function extractionOf(descCls: string, b: SftBuilding, category: BuildingCategory, raw: SftData, opts: SatisfactoryToolsOptions) {
  if (category !== 'extraction') return {};
  const override = opts.extractionOverrides?.[descCls];
  if (override) return { extraction: { perMin: override.perMin, purity: override.purity } };
  const cycle = b.miningCycleLength ?? 0;
  if (!(b.miningRatePerCycle > 0) || !(cycle > 0)) return {};
  const fluid = b.allowedResources.length > 0 && b.allowedResources.every((r) => raw.items[r]?.form !== 'solid');
  const perMin = ((b.miningRatePerCycle / cycle) * 60) / (fluid ? 1000 : 1);
  return { extraction: { perMin: round(perMin), purity: true } };
}

/** Fixed-output generators: nameplate MW, fuels, and water per MW (SFTools' ratio is L per MJ). */
function generationOf(b: SftBuilding, category: BuildingCategory) {
  if (category !== 'power' || !(b.powerProduction > 0) || !b.fuel?.length) return {};
  const fuels = b.fuel.map((f) => ({
    item: f.item,
    ...(f.supplementalItem ? { supplement: f.supplementalItem } : {}),
    ...(f.byproduct && f.byproductAmount > 0 ? { byproduct: f.byproduct, byproductPerFuel: round(f.byproductAmount) } : {}),
  }));
  const ratio = b.supplementalToPowerRatio ?? 0;
  return {
    generation: {
      powerMW: round(b.powerProduction),
      fuels,
      ...(ratio > 0 ? { supplementPerMW: round((ratio * 60) / 1000) } : {}),
    },
  };
}

export function fromSatisfactoryTools(input: unknown, opts: SatisfactoryToolsOptions): ReferenceDataset {
  const raw = (input as { data?: SftData })?.data;
  if (!raw || typeof raw !== 'object' || !raw.items || !raw.recipes || !raw.buildings) {
    throw new Error('fromSatisfactoryTools: input is not an SFTools export (missing data.items/recipes/buildings)');
  }

  const items: ReferenceDataset['items'] = {};
  for (const [key, it] of Object.entries(raw.items)) {
    items[key] = {
      className: key,
      displayName: it.name,
      form: it.form,
      ...(it.form === 'solid' && it.stackSize > 0 ? { stackSize: it.stackSize } : {}),
      ...(Number.isInteger(it.sinkPoints) && it.sinkPoints >= 0 ? { sinkPoints: it.sinkPoints } : {}),
      ...(typeof it.energy === 'number' && it.energy > 0 ? { energyMJ: round(it.energy) } : {}),
    };
  }

  // Machine recipes only: what a save's mCurrentRecipe can point at.
  const recipes: ReferenceDataset['recipes'] = {};
  const producers = new Set<string>();
  const recipePower = new Map<string, { min: number; max: number }>();
  for (const [key, r] of Object.entries(raw.recipes)) {
    if (r.producedIn.length === 0) continue;
    const producedIn = [...new Set(r.producedIn.map(descToBuild))].sort();
    producedIn.forEach((b) => producers.add(b));
    const powerMW = r.variablePowerDraw
      ? { min: round(r.variablePowerDrawConstant), max: round(r.variablePowerDrawConstant + r.variablePowerDrawFactor) }
      : undefined;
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
  for (const b of Object.values(raw.buildings)) {
    if (b.isVehicle) continue;
    if (b.miningRatePerCycle > 0 || b.allowedResources.length > 0) buildingCats.set(descToBuild(b.className), 'extraction');
    else if (b.className.startsWith('Desc_Generator')) buildingCats.set(descToBuild(b.className), 'power');
  }
  for (const e of opts.extraExtractors ?? []) buildingCats.set(descToBuild(e), 'extraction');

  const buildings: ReferenceDataset['buildings'] = {};
  for (const [buildCls, category] of [...buildingCats].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const descCls = buildCls.replace(/^Build_/, 'Desc_');
    const b = raw.buildings[descCls];
    if (!b) throw new Error(`fromSatisfactoryTools: building ${descCls} referenced but not defined`);
    // Fixed nameplate wins. Only buildings with no fixed draw (Converter, Particle Accelerator,
    // Quantum Encoder) take the min/max range of their recipes. A few recipes in fixed-power
    // machines are also variable (e.g. Ballistic Warp Drive); those keep powerMW on the recipe.
    const fixed = b.powerUsage ?? 0;
    const powerMW = fixed > 0 ? round(fixed) : recipePower.get(buildCls);
    buildings[buildCls] = {
      className: buildCls,
      displayName: b.name,
      category,
      ...(powerMW !== undefined ? { powerMW } : {}),
      ...(b.sloopSlots > 0 ? { somersloopSlots: b.sloopSlots } : {}),
      ...extractionOf(descCls, b, category, raw, opts),
      ...generationOf(b, category),
    };
  }

  const resources: ReferenceDataset['resources'] = {};
  for (const res of raw.resources ?? []) {
    const it = raw.items[res];
    if (!it) throw new Error(`fromSatisfactoryTools: resource ${res} has no item entry`);
    resources[res] = { className: res, displayName: it.name };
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
