import type { BuildableRow, InventoryItemRow, ResourceNodeRow } from '@satisfactories/model';
import type { ReferenceBuilding, ReferenceDataset } from '@satisfactories/reference';
import { cmp } from './hash';
import type { WorldMembership } from './membership';
import { machineRates } from './rates';
import type { SnapshotView } from './view';

/**
 * Roadmap 4.2 (factory-level nets): items/min produced and consumed per item, per factory and for
 * the whole save, from what the machines are **configured** to do (nameplate rates, not measured
 * throughput: a starved machine still counts at full rate). Transport between factories is not
 * modelled yet (4.1), so a factory's deficit is "must come from elsewhere", not a known import.
 *
 * - Production machines: `machineRates` (recipe, clock, Somersloop boost as a multiplier).
 * - Extractors: the building's base rate × node purity × clock. The resource and purity come from
 *   the save's `resource_node` row for the extractor; without one, the resource comes from the
 *   extractor's output inventory and purity is assumed normal (noted).
 * - Generators: fuel use from nameplate MW × clock (linear, as in 1.0+) ÷ the fuel's energy, plus
 *   water and waste. Their output MW is reported as `generationMW` and never added to `powerMW`
 *   (the approved rule: generators are excluded from power totals).
 * - AWESOME Sinks take whatever reaches them, which the save can't tell us: counted, not netted.
 *
 * Pure and deterministic: every output is sorted. Reference lookups go through `reference`, so a
 * Docs-file dataset (4.3) drops in without changes here.
 */

export type BalanceNote =
  /** Production machine with no recipe set, or a recipe the reference doesn't know. */
  | 'no_recipe'
  | 'recipe_unknown'
  /** Building the reference has no power figure for. */
  | 'power_unknown'
  /** Extractor whose node purity isn't in the save: counted at normal purity. */
  | 'purity_assumed'
  /** Extractor whose resource couldn't be worked out: power only. */
  | 'resource_unknown'
  /** Extractor or generator the reference has no rate for (e.g. the pressurizer, geothermal). */
  | 'rate_unknown'
  /** Generator with nothing in its fuel slot and more than one possible fuel: output only. */
  | 'fuel_unknown'
  /** Machine also inside another factory's shape (counted in both factories). */
  | 'contested';

export type BalanceSourceKind = 'recipe' | 'extractor' | 'generator';

/** One (machine kind, item, direction) total: a recipe making Iron Plate, miners pulling Iron Ore… */
export type BalanceSource = {
  kind: BalanceSourceKind;
  /** Recipe class for `recipe`, building class for `extractor` and `generator`. */
  id: string;
  item: string;
  dir: 'out' | 'in';
  rate: number;
  machines: number;
};

export type ItemFlow = { produced: number; consumed: number };

export type BalanceGroup = {
  /** Item class → items (or m³) per minute. Sorted keys. */
  items: Record<string, ItemFlow>;
  /** Sorted by item, then dir, kind and id. */
  sources: BalanceSource[];
  /** Known consumption of production machines and extractors, MW. Generators never add to it. */
  powerMW: number;
  /** Production machines and extractors whose power is unknown. */
  powerUnknown: number;
  /** Nameplate output of generators × clock, MW (shown separately; not netted against draw). */
  generationMW: number;
  /** Production machines, extractors and generators. */
  machines: number;
  byCategory: { production: number; extractor: number; generator: number };
  /** AWESOME Sinks in the group (they absorb items; the save doesn't say how many). */
  sinks: number;
  notes: Partial<Record<BalanceNote, number>>;
};

export type WorldBalance = {
  world: BalanceGroup;
  /** Factory id → its members' balance. Factories with no members are present and empty. */
  factories: Record<string, BalanceGroup>;
  /** Machines no factory owns. */
  unassigned: BalanceGroup;
};

export type BalanceInput = {
  view: Pick<SnapshotView, 'buildables' | 'byKey'>;
  reference: ReferenceDataset;
  /** The save's resource nodes (only overrides; see the importer's gaps). */
  nodes?: readonly ResourceNodeRow[];
  /** Fuel and output slots of extractors and generators (other rows are ignored). */
  inventory?: readonly InventoryItemRow[];
  /** From `worldMembership`; omit for the world only. */
  membership?: WorldMembership;
};

export type MachineFlow = {
  kind: BalanceSourceKind;
  id: string;
  products: Record<string, number>;
  ingredients: Record<string, number>;
  powerMW: number | null;
  generationMW: number;
  notes: BalanceNote[];
};

const PURITY = { impure: 0.5, normal: 1, pure: 2 } as const;
/** Extractors that only ever pull one resource, for when the save names none. */
const SINGLE_RESOURCE: Record<string, string> = {
  Build_WaterPump_C: 'Desc_Water_C',
  Build_OilPump_C: 'Desc_LiquidOil_C',
};
const BALANCE_CATEGORIES = new Set<BuildableRow['category']>(['production', 'extractor', 'generator']);
const isSink = (b: Pick<BuildableRow, 'class_short'>) => b.class_short === 'Build_ResourceSink_C';

function buildingOf(reference: ReferenceDataset, cls: string): ReferenceBuilding | undefined {
  return reference.buildings[cls] ?? reference.buildings[reference.buildingAliases?.[cls] ?? ''];
}

type Context = {
  reference: ReferenceDataset;
  nodeByExtractor: ReadonlyMap<number, ResourceNodeRow>;
  outputItem: ReadonlyMap<number, string>;
  fuelItem: ReadonlyMap<number, string>;
};

function context(input: BalanceInput): Context {
  const nodeByExtractor = new Map<number, ResourceNodeRow>();
  for (const n of input.nodes ?? []) if (n.extractor_id !== null && !nodeByExtractor.has(n.extractor_id)) nodeByExtractor.set(n.extractor_id, n);
  const outputItem = new Map<number, string>();
  const fuelItem = new Map<number, string>();
  // Lowest slot wins, so the result doesn't depend on row order.
  const slotOf = new Map<string, number>();
  for (const r of input.inventory ?? []) {
    if (r.role !== 'output' && r.role !== 'fuel') continue;
    const target = r.role === 'output' ? outputItem : fuelItem;
    const k = `${r.role}:${r.buildable_id}`;
    const prev = slotOf.get(k);
    if (prev !== undefined && (prev < r.slot || (prev === r.slot && target.get(r.buildable_id)! <= r.item_short))) continue;
    slotOf.set(k, r.slot);
    target.set(r.buildable_id, r.item_short);
  }
  return { reference: input.reference, nodeByExtractor, outputItem, fuelItem };
}

const add = (rec: Record<string, number>, k: string, v: number) => {
  if (v > 0) rec[k] = (rec[k] ?? 0) + v;
};

/** What one machine makes and uses per minute, with its power (see the module notes). */
export function machineFlow(b: BuildableRow, ctx: Context): MachineFlow {
  const building = buildingOf(ctx.reference, b.class_short);
  const clock = b.clock ?? 1;
  if (b.category === 'production') {
    const r = machineRates(b, ctx.reference);
    const notes = r.notes.flatMap((n): BalanceNote[] => (n === 'no_recipe' || n === 'recipe_unknown' || n === 'power_unknown' ? [n] : []));
    return { kind: 'recipe', id: b.recipe_short ?? '', products: r.products, ingredients: r.ingredients, powerMW: r.powerMW, generationMW: 0, notes };
  }
  if (b.category === 'extractor') {
    const r = machineRates(b, ctx.reference);
    const notes: BalanceNote[] = r.powerMW === null ? ['power_unknown'] : [];
    const products: Record<string, number> = {};
    const ex = building?.extraction;
    const node = ctx.nodeByExtractor.get(b.id);
    const resource = node?.resource_short ?? ctx.outputItem.get(b.id) ?? SINGLE_RESOURCE[b.class_short] ?? null;
    if (!ex) notes.push('rate_unknown');
    else if (!resource) notes.push('resource_unknown');
    else {
      let purity = 1;
      if (ex.purity) {
        if (node) purity = PURITY[node.purity];
        else notes.push('purity_assumed');
      }
      add(products, resource, ex.perMin * purity * clock);
    }
    return { kind: 'extractor', id: b.class_short, products, ingredients: {}, powerMW: r.powerMW, generationMW: 0, notes };
  }
  // generator
  const gen = building?.generation;
  const ingredients: Record<string, number> = {};
  const products: Record<string, number> = {};
  if (!gen) return { kind: 'generator', id: b.class_short, products, ingredients, powerMW: 0, generationMW: 0, notes: ['rate_unknown'] };
  const generationMW = gen.powerMW * clock;
  const loaded = ctx.fuelItem.get(b.id);
  const fuel = gen.fuels.find((f) => f.item === loaded) ?? (gen.fuels.length === 1 ? gen.fuels[0] : undefined);
  const energy = fuel ? ctx.reference.items[fuel.item]?.energyMJ : undefined;
  if (!fuel || !energy) return { kind: 'generator', id: b.class_short, products, ingredients, powerMW: 0, generationMW, notes: ['fuel_unknown'] };
  const fuelPerMin = (generationMW * 60) / energy;
  add(ingredients, fuel.item, fuelPerMin);
  if (fuel.supplement && gen.supplementPerMW) add(ingredients, fuel.supplement, generationMW * gen.supplementPerMW);
  if (fuel.byproduct && fuel.byproductPerFuel) add(products, fuel.byproduct, fuelPerMin * fuel.byproductPerFuel);
  return { kind: 'generator', id: b.class_short, products, ingredients, powerMW: 0, generationMW, notes: [] };
}

class Acc {
  items = new Map<string, ItemFlow>();
  sources = new Map<string, BalanceSource>();
  powerMW = 0;
  powerUnknown = 0;
  generationMW = 0;
  machines = 0;
  byCategory = { production: 0, extractor: 0, generator: 0 };
  sinks = 0;
  notes = new Map<BalanceNote, number>();

  addMachine(b: BuildableRow, f: MachineFlow, extra: BalanceNote[] = []) {
    this.machines++;
    this.byCategory[b.category as keyof Acc['byCategory']]++;
    if (b.category !== 'generator') {
      if (f.powerMW === null) this.powerUnknown++;
      else this.powerMW += f.powerMW;
    }
    this.generationMW += f.generationMW;
    for (const n of [...f.notes, ...extra]) this.notes.set(n, (this.notes.get(n) ?? 0) + 1);
    const flow = (dir: 'out' | 'in', rec: Record<string, number>) => {
      for (const [item, rate] of Object.entries(rec)) {
        const it = this.items.get(item) ?? { produced: 0, consumed: 0 };
        if (dir === 'out') it.produced += rate;
        else it.consumed += rate;
        this.items.set(item, it);
        const k = `${f.kind}|${f.id}|${dir}|${item}`;
        const s = this.sources.get(k);
        if (s) {
          s.rate += rate;
          s.machines++;
        } else this.sources.set(k, { kind: f.kind, id: f.id, item, dir, rate, machines: 1 });
      }
    };
    flow('out', f.products);
    flow('in', f.ingredients);
  }

  done(): BalanceGroup {
    const items: Record<string, ItemFlow> = {};
    for (const k of [...this.items.keys()].sort(cmp)) items[k] = this.items.get(k)!;
    const sources = [...this.sources.values()].sort(
      (a, b) => cmp(a.item, b.item) || cmp(a.dir, b.dir) || cmp(a.kind, b.kind) || cmp(a.id, b.id),
    );
    const notes: Partial<Record<BalanceNote, number>> = {};
    for (const k of [...this.notes.keys()].sort(cmp)) notes[k] = this.notes.get(k)!;
    return {
      items,
      sources,
      powerMW: this.powerMW,
      powerUnknown: this.powerUnknown,
      generationMW: this.generationMW,
      machines: this.machines,
      byCategory: { ...this.byCategory },
      sinks: this.sinks,
      notes,
    };
  }
}

export function emptyBalanceGroup(): BalanceGroup {
  return new Acc().done();
}

/** Per-item nets for the whole save, each factory in `membership`, and the machines nobody owns. */
export function worldBalance(input: BalanceInput): WorldBalance {
  const ctx = context(input);
  const world = new Acc();
  const unassigned = new Acc();
  const factories = new Map<string, Acc>();
  const owners = input.membership?.owners;
  if (input.membership) for (const id of [...input.membership.members.keys()].sort(cmp)) factories.set(id, new Acc());
  for (const b of input.view.buildables) {
    const own = owners?.get(b.key) ?? [];
    if (isSink(b)) {
      world.sinks++;
      if (own.length === 0) unassigned.sinks++;
      for (const id of own) if (factories.has(id)) factories.get(id)!.sinks++;
      continue;
    }
    if (!BALANCE_CATEGORIES.has(b.category)) continue;
    const f = machineFlow(b, ctx);
    world.addMachine(b, f);
    if (own.length === 0) unassigned.addMachine(b, f);
    for (const id of own) factories.get(id)?.addMachine(b, f, own.length > 1 ? ['contested'] : []);
  }
  const out: Record<string, BalanceGroup> = {};
  for (const [id, acc] of factories) out[id] = acc.done();
  return { world: world.done(), factories: out, unassigned: unassigned.done() };
}

/** `machineFlow` without building a balance (tests, the report). */
export function machineFlowOf(b: BuildableRow, input: Omit<BalanceInput, 'view' | 'membership'>): MachineFlow {
  return machineFlow(b, context({ ...input, view: { buildables: [], byKey: new Map() } }));
}
