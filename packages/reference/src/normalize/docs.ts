import { ReferenceDatasetSchema, type BuildingCategory, type ItemForm, type ReferenceDataset } from '../schema';
import { classRef, decodeDocs, packedList, type Packed } from './docs-text';

/**
 * Normalizer for the game's own Docs file: `CommunityResources/Docs/en-US.json`
 * (UTF-16 LE with BOM in the shipped game). Same `ReferenceDataset` contract as `fromSatisfactoryTools`.
 *
 * Built against a hand-made fixture (`src/test/fixtures/docs-fake/`) that follows the format as public
 * community parsers describe it. Points to confirm against the real 1.2 file are marked VERIFY; the
 * `docs:report` script shows each of them as a diff against the current dataset.
 *
 * - The file is an array of `{ NativeClass, Classes }`. `NativeClass` is matched on its last
 *   `FactoryGame.<Name>'` segment, so the 1.0 and older spellings both work.
 * - Every value is a string. Lists (ingredients, producers, allowed forms) use Unreal's packed text
 *   format (`docs-text.ts`).
 * - Keys are short class names. Buildables are already the `Build_*` actor class saves use.
 * - Fluid amounts are mL in the file; stored as m³ (÷1000) using the item's `mForm`.
 *   VERIFY: fluid `mEnergyValue` is per mL (Fuel 0.75 → 750 MJ/m³).
 * - Machine recipes only: a recipe is kept when `mProducedIn` names a production building. Build gun,
 *   workbench-only and workshop-only recipes are skipped and counted in the report.
 * - `alternate` follows the display name (`Alternate: …`), like the SFTools export.
 *   VERIFY: a few alternates may not carry the prefix (SFTools special-cases Turbofuel).
 * - Variable-power recipes: `mVariablePowerConsumptionConstant` (min MW) + `…Factor` (range) when the
 *   constant is above 0. Variable-power buildings use `mEstimatedMininum/MaximumPowerConsumption`
 *   (the game's own spelling), falling back to the range of their recipes.
 * - Extractors: `mItemsPerCycle / mExtractCycleTime × 60` per minute (÷1000 for fluid-only extractors).
 * - Generators: `mFuel` entries. A fuel class that is a native class (`FGItemDescriptorBiomass`) means
 *   every burnable solid item in that group.
 */
export interface DocsOptions {
  gameVersion: string;
  /** The game's BuildVersion (matches a save header). Null if unknown. */
  buildVersion: number | null;
  /** Defaults to `docs-<gameVersion>`. */
  datasetId?: string;
  /** Extraction rates keyed by `Build_*` class, for extractors whose Docs entry gives none. */
  extractionOverrides?: Record<string, { perMin: number; purity: boolean }>;
  /** Save actor class → dataset building (sources/building-aliases.json). */
  buildingAliases?: Record<string, string>;
}

export interface DocsReport {
  /** Every NativeClass group in the file, with its class count and whether the reader used it. */
  nativeClasses: Array<{ name: string; classes: number; used: boolean }>;
  /** Recipes not kept, by reason, with their class names. */
  skippedRecipes: Record<string, string[]>;
  /** Anything unexpected: unknown enum values, broken references, duplicate classes. */
  warnings: string[];
}

type DocsClass = Record<string, unknown> & { ClassName: string };

const ITEM_GROUPS = new Set([
  'FGItemDescriptor',
  'FGResourceDescriptor',
  'FGItemDescriptorBiomass',
  'FGItemDescriptorNuclearFuel',
  'FGItemDescriptorPowerBoosterFuel',
  'FGPowerShardDescriptor',
  'FGConsumableDescriptor',
  'FGEquipmentDescriptor',
]);
const isItemGroup = (name: string) => ITEM_GROUPS.has(name) || /^FGItemDesc|^FGAmmoType/.test(name);

const PRODUCTION_GROUPS = new Set(['FGBuildableManufacturer', 'FGBuildableManufacturerVariablePower']);
const EXTRACTION_GROUPS = new Set([
  'FGBuildableResourceExtractor',
  'FGBuildableWaterPump',
  'FGBuildableFrackingExtractor',
  'FGBuildableFrackingActivator',
]);
const POWER_GROUPS = new Set(['FGBuildableGeneratorFuel', 'FGBuildableGeneratorNuclear', 'FGBuildableGeneratorGeoThermal']);
/** Extractors where node purity doesn't apply. */
const NO_PURITY_GROUPS = new Set(['FGBuildableWaterPump']);

const STACK_SIZES: Record<string, number> = { SS_ONE: 1, SS_SMALL: 50, SS_MEDIUM: 100, SS_BIG: 200, SS_HUGE: 500 };
const FORMS: Record<string, ItemForm> = { RF_SOLID: 'solid', RF_LIQUID: 'liquid', RF_GAS: 'gas', RF_INVALID: 'solid' };

const round = (n: number): number => Math.round(n * 1e6) / 1e6;
const str = (c: DocsClass, key: string): string | undefined => (typeof c[key] === 'string' ? (c[key] as string) : undefined);
const num = (c: DocsClass, key: string): number | undefined => {
  const v = str(c, key);
  if (v === undefined || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** `FactoryGame.FGRecipe'` from either spelling of NativeClass. */
export function nativeClassName(nativeClass: string): string {
  const m = /FactoryGame\.([A-Za-z0-9_]+)'?\s*$/.exec(nativeClass);
  if (!m) throw new Error(`fromDocs: can't read NativeClass ${JSON.stringify(nativeClass)}`);
  return m[1]!;
}

function amountsOf(text: string | undefined): Array<{ item: string; amount: number }> {
  return packedList(text).map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`expected (ItemClass=…,Amount=…), got ${JSON.stringify(entry)}`);
    const rec = entry as Record<string, Packed>;
    const item = classRef(String(rec.ItemClass ?? ''));
    const amount = Number(rec.Amount);
    if (!item || !Number.isFinite(amount)) throw new Error(`bad item amount ${JSON.stringify(entry)}`);
    return { item, amount };
  });
}

/** Read the Docs file and report what was used, skipped or odd. */
export function readDocs(input: ArrayBuffer | Uint8Array | string, opts: DocsOptions): { dataset: ReferenceDataset; report: DocsReport } {
  const parsed: unknown = JSON.parse(decodeDocs(input));
  if (!Array.isArray(parsed)) throw new Error('fromDocs: not a Docs file (top level is not an array)');

  const warnings: string[] = [];
  const skippedRecipes: Record<string, string[]> = {};
  const skip = (reason: string, cls: string) => (skippedRecipes[reason] ??= []).push(cls);

  // Group classes by native class name. A class seen twice: the later one wins, with a warning.
  const groups = new Map<string, DocsClass[]>();
  const groupOf = new Map<string, string>();
  for (const [index, entry] of parsed.entries()) {
    const e = entry as { NativeClass?: unknown; Classes?: unknown };
    if (typeof e?.NativeClass !== 'string' || !Array.isArray(e.Classes)) throw new Error(`fromDocs: entry ${index} has no NativeClass/Classes`);
    const name = nativeClassName(e.NativeClass);
    const list = groups.get(name) ?? [];
    for (const c of e.Classes as DocsClass[]) {
      if (typeof c?.ClassName !== 'string') throw new Error(`fromDocs: a class in ${name} has no ClassName`);
      const prev = groupOf.get(c.ClassName);
      if (prev) warnings.push(`${c.ClassName} appears in ${prev} and ${name}; the later one is used`);
      groupOf.set(c.ClassName, name);
      list.push(c);
    }
    groups.set(name, list);
  }
  const used = new Set<string>();
  const each = (pred: (group: string) => boolean, fn: (c: DocsClass, group: string) => void) => {
    for (const [group, list] of groups) {
      if (!pred(group)) continue;
      used.add(group);
      for (const c of list) fn(c, group);
    }
  };

  // Items.
  const items: ReferenceDataset['items'] = {};
  const itemsByGroup = new Map<string, string[]>();
  each(isItemGroup, (c, group) => {
    const formRaw = str(c, 'mForm') ?? 'RF_SOLID';
    const form = FORMS[formRaw];
    if (!form) warnings.push(`${c.ClassName}: unknown mForm ${formRaw}, treated as solid`);
    const f: ItemForm = form ?? 'solid';
    const stackRaw = str(c, 'mStackSize');
    const stackSize = f === 'solid' && stackRaw ? STACK_SIZES[stackRaw] : undefined;
    if (f === 'solid' && stackRaw && stackSize === undefined) warnings.push(`${c.ClassName}: unknown mStackSize ${stackRaw}`);
    const sink = num(c, 'mResourceSinkPoints');
    const energy = num(c, 'mEnergyValue');
    const energyMJ = energy !== undefined && energy > 0 ? round(f === 'solid' ? energy : energy * 1000) : undefined;
    const displayName = str(c, 'mDisplayName')?.trim() || c.ClassName;
    items[c.ClassName] = {
      className: c.ClassName,
      displayName,
      form: f,
      ...(stackSize !== undefined ? { stackSize } : {}),
      ...(sink !== undefined && Number.isInteger(sink) && sink >= 0 ? { sinkPoints: sink } : {}),
      ...(energyMJ !== undefined ? { energyMJ } : {}),
    };
    itemsByGroup.set(group, [...(itemsByGroup.get(group) ?? []), c.ClassName]);
  });

  // Buildings.
  const buildings: ReferenceDataset['buildings'] = {};
  const fixedPower = new Map<string, number>();
  const estimatedPower = new Map<string, { min: number; max: number }>();
  const categoryOf = (group: string): BuildingCategory | null =>
    PRODUCTION_GROUPS.has(group) ? 'production' : EXTRACTION_GROUPS.has(group) ? 'extraction' : POWER_GROUPS.has(group) ? 'power' : null;
  each(
    (g) => categoryOf(g) !== null,
    (c, group) => {
      const category = categoryOf(group)!;
      const power = num(c, 'mPowerConsumption') ?? 0;
      if (power > 0) fixedPower.set(c.ClassName, round(power));
      const estMin = num(c, 'mEstimatedMininumPowerConsumption');
      const estMax = num(c, 'mEstimatedMaximumPowerConsumption');
      if (estMin !== undefined && estMax !== undefined && estMax > 0) estimatedPower.set(c.ClassName, { min: round(estMin), max: round(estMax) });
      const slots = num(c, 'mProductionShardSlotSize');

      let extraction: { perMin: number; purity: boolean } | undefined = opts.extractionOverrides?.[c.ClassName];
      if (!extraction && category === 'extraction') {
        const perCycle = num(c, 'mItemsPerCycle') ?? 0;
        const cycle = num(c, 'mExtractCycleTime') ?? 0;
        if (perCycle > 0 && cycle > 0) {
          const forms = packedList(str(c, 'mAllowedResourceForms')).map(String);
          const fluidOnly = forms.length > 0 && forms.every((x) => x === 'RF_LIQUID' || x === 'RF_GAS');
          extraction = { perMin: round(((perCycle / cycle) * 60) / (fluidOnly ? 1000 : 1)), purity: !NO_PURITY_GROUPS.has(group) };
        }
      }

      let generation: ReferenceDataset['buildings'][string]['generation'];
      if (category === 'power') {
        const powerMW = num(c, 'mPowerProduction') ?? 0;
        const fuels = fuelsOf(c, itemsByGroup, items, warnings);
        const ratio = num(c, 'mSupplementalToPowerRatio') ?? 0;
        if (powerMW > 0 && fuels.length > 0) {
          generation = { powerMW: round(powerMW), fuels, ...(ratio > 0 ? { supplementPerMW: round((ratio * 60) / 1000) } : {}) };
        }
      }

      buildings[c.ClassName] = {
        className: c.ClassName,
        displayName: str(c, 'mDisplayName')?.trim() || c.ClassName,
        category,
        ...(slots !== undefined && slots > 0 ? { somersloopSlots: Math.round(slots) } : {}),
        ...(extraction ? { extraction } : {}),
        ...(generation ? { generation } : {}),
      };
    },
  );

  // Recipes (machine recipes only).
  const recipes: ReferenceDataset['recipes'] = {};
  const recipePower = new Map<string, { min: number; max: number }>();
  each(
    (g) => g === 'FGRecipe',
    (c) => {
      const producers = packedList(str(c, 'mProducedIn')).map((p) => classRef(String(p)));
      const producedIn = [...new Set(producers.filter((p) => buildings[p]?.category === 'production'))].sort();
      if (producedIn.length === 0) {
        const reason = producers.some((p) => /BuildGun/.test(p))
          ? 'build gun'
          : producers.some((p) => /Workshop|WorkBench/.test(p))
            ? 'workbench or workshop only'
            : producers.length === 0
              ? 'no producer'
              : 'no production building';
        skip(reason, c.ClassName);
        return;
      }
      let ingredients: Array<{ item: string; amount: number }>;
      let products: Array<{ item: string; amount: number }>;
      try {
        ingredients = amountsOf(str(c, 'mIngredients'));
        products = amountsOf(str(c, 'mProduct'));
      } catch (err) {
        warnings.push(`${c.ClassName}: ${(err as Error).message}`);
        skip('unreadable ingredients or products', c.ClassName);
        return;
      }
      const missing = [...ingredients, ...products].map((a) => a.item).filter((it) => !items[it]);
      if (missing.length) {
        warnings.push(`${c.ClassName}: unknown item ${[...new Set(missing)].join(', ')}`);
        skip('unknown item', c.ClassName);
        return;
      }
      const duration = num(c, 'mManufactoringDuration') ?? 0;
      if (!(duration > 0) || products.length === 0) {
        skip('no duration or products', c.ClassName);
        return;
      }
      const toUnits = (a: { item: string; amount: number }) => ({
        item: a.item,
        amount: round(items[a.item]!.form === 'solid' ? a.amount : a.amount / 1000),
      });
      const constant = num(c, 'mVariablePowerConsumptionConstant') ?? 0;
      const factor = num(c, 'mVariablePowerConsumptionFactor') ?? 0;
      const powerMW = constant > 0 ? { min: round(constant), max: round(constant + factor) } : undefined;
      if (powerMW) {
        for (const b of producedIn) {
          const prev = recipePower.get(b);
          recipePower.set(b, prev ? { min: Math.min(prev.min, powerMW.min), max: Math.max(prev.max, powerMW.max) } : powerMW);
        }
      }
      const displayName = str(c, 'mDisplayName')?.trim() || c.ClassName;
      recipes[c.ClassName] = {
        className: c.ClassName,
        displayName,
        alternate: displayName.startsWith('Alternate:'),
        durationSec: round(duration),
        producedIn,
        ingredients: ingredients.map(toUnits),
        products: products.map(toUnits),
        ...(powerMW ? { powerMW } : {}),
      };
    },
  );

  // Building power: fixed nameplate, else the building's estimate, else its recipes' range.
  for (const b of Object.values(buildings)) {
    const powerMW = fixedPower.get(b.className) ?? estimatedPower.get(b.className) ?? recipePower.get(b.className);
    if (powerMW !== undefined) b.powerMW = powerMW;
  }

  const resources: ReferenceDataset['resources'] = {};
  for (const cls of itemsByGroup.get('FGResourceDescriptor') ?? []) resources[cls] = { className: cls, displayName: items[cls]!.displayName };

  const aliases = Object.fromEntries(Object.entries(opts.buildingAliases ?? {}).filter(([from, to]) => {
    if (buildings[to] && !buildings[from]) return true;
    warnings.push(`building alias ${from} → ${to} dropped (${buildings[from] ? `${from} is a building` : `${to} is not a building`})`);
    return false;
  }));

  const dataset = ReferenceDatasetSchema.parse({
    datasetId: opts.datasetId ?? `docs-${opts.gameVersion}`,
    source: 'docs',
    gameVersion: opts.gameVersion,
    buildVersion: opts.buildVersion,
    items,
    recipes,
    buildings,
    resources,
    ...(Object.keys(aliases).length ? { buildingAliases: aliases } : {}),
  });

  const nativeClasses = [...groups].map(([name, list]) => ({ name, classes: list.length, used: used.has(name) })).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const reasons of Object.values(skippedRecipes)) reasons.sort();
  return { dataset, report: { nativeClasses, skippedRecipes, warnings } };
}

function fuelsOf(
  c: DocsClass,
  itemsByGroup: Map<string, string[]>,
  items: ReferenceDataset['items'],
  warnings: string[],
): NonNullable<ReferenceDataset['buildings'][string]['generation']>['fuels'] {
  const raw = c.mFuel;
  const entries: Array<Record<string, unknown>> = Array.isArray(raw)
    ? (raw as Array<Record<string, unknown>>)
    : typeof raw === 'string'
      ? (packedList(raw).filter((e) => e && typeof e === 'object' && !Array.isArray(e)) as Array<Record<string, unknown>>)
      : [];
  const out: NonNullable<ReferenceDataset['buildings'][string]['generation']>['fuels'] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const fuelRef = classRef(String(e.mFuelClass ?? ''));
    const supplement = classRef(String(e.mSupplementalResourceClass ?? ''));
    const byproduct = classRef(String(e.mByproduct ?? ''));
    const byproductAmount = Number(e.mByproductAmount ?? 0);
    // A native class (no `_C`) stands for every burnable solid item in that group.
    const fuelItems = fuelRef.endsWith('_C')
      ? [fuelRef]
      : (itemsByGroup.get(fuelRef) ?? []).filter((it) => items[it]!.form === 'solid' && (items[it]!.energyMJ ?? 0) > 0);
    if (fuelItems.length === 0) warnings.push(`${c.ClassName}: fuel ${fuelRef || '(empty)'} matches no item`);
    for (const item of fuelItems) {
      if (seen.has(item)) continue;
      seen.add(item);
      if (!items[item]) {
        warnings.push(`${c.ClassName}: fuel ${item} is not an item`);
        continue;
      }
      out.push({
        item,
        ...(supplement && items[supplement] ? { supplement } : {}),
        ...(byproduct && items[byproduct] && byproductAmount > 0 ? { byproduct, byproductPerFuel: round(byproductAmount) } : {}),
      });
    }
  }
  return out;
}

/** The dataset alone. `readDocs` also returns a report of what was skipped. */
export function fromDocs(input: ArrayBuffer | Uint8Array | string, opts: DocsOptions): ReferenceDataset {
  return readDocs(input, opts).dataset;
}
