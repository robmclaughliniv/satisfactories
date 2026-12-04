import type { RecipeLookup } from '../production';
import type { World } from '../schema';
import type { PlanTables } from './tables';

/** Per-machine rates at 100% clock, by class. The rules package builds it from the class reference. */
export type ClassRecipeLookup = (
  recipeClass: string,
) => { inputs: { item: string; rate: number }[]; outputs: { item: string; rate: number }[] } | undefined;

export type ParityContext = {
  /** Today's app recipes (display names), as the old editors use them. */
  v10Recipes: RecipeLookup;
  /** The class-keyed reference the plan will use (D6). */
  planRecipes: ClassRecipeLookup;
  itemClass(name: string): string | undefined;
};

/** Why a number moved. Only `conversion` is a bug; the others are expected and listed. */
export type ParityCause = 'reference_switch' | 'needs_review' | 'conversion';

export type ParityDelta = {
  factory_id: string;
  item: string;
  dir: 'produced' | 'consumed';
  v10: number;
  plan: number;
  /** The difference split by cause, items/min. Only causes above the tolerance are listed. */
  causes: Partial<Record<ParityCause, number>>;
};

export type PlanParity = {
  /** 0.01/min (design §5.5). */
  tolerance: number;
  /** Factory × item × direction cells compared. */
  cells: number;
  deltas: ParityDelta[];
  /** v10 rows whose recipe today's app data doesn't know (they add nothing on either side). */
  v10_unknown_recipes: string[];
  /** True when a difference has no cause but the conversion itself. */
  blocking: boolean;
};

/** The slice of a class-keyed recipe table `classRecipeLookup` reads (the reference dataset's `recipes`). */
export type ClassRecipeTable = Readonly<
  Record<
    string,
    {
      durationSec: number;
      ingredients: ReadonlyArray<{ item: string; amount: number }>;
      products: ReadonlyArray<{ item: string; amount: number }>;
    }
  >
>;

/** Per-machine rates at 100% clock from a class-keyed recipe table (D6: what plan rates will use). */
export function classRecipeLookup(recipes: ClassRecipeTable): ClassRecipeLookup {
  return (cls) => {
    const r = recipes[cls];
    if (!r || !(r.durationSec > 0)) return undefined;
    const perMin = 60 / r.durationSec;
    return {
      inputs: r.ingredients.map((i) => ({ item: i.item, rate: i.amount * perMin })),
      outputs: r.products.map((p) => ({ item: p.item, rate: p.amount * perMin })),
    };
  };
}

const TOLERANCE = 0.01;

type Sums = Map<string, number>;
const key = (factory: string, item: string, dir: 'produced' | 'consumed') => `${factory}\u0000${item}\u0000${dir}`;
const add = (m: Sums, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

/**
 * Nameplate parity for one world (design §5.5, the part that doesn't need `planFlows`).
 *
 * Per factory and item, produced and consumed at nameplate (recipe rate × machines), three ways:
 * - **v10**: today's recipe data × the v10 count, every row.
 * - **bridge**: today's recipe data × the plan's `machine_count × clock`, active plan lines only.
 * - **plan**: the class reference × `machine_count × clock` (× boost on outputs), active lines.
 *
 * v10 − bridge splits into lines left `needs_review` and anything else (a conversion bug);
 * bridge − plan is the reference switch (D6). Feed efficiency, claims and shipments wait for
 * `planFlows` (5.3, after D5).
 */
export function planParity(world: World, plan: PlanTables, ctx: ParityContext): PlanParity {
  const v10: Sums = new Map();
  const review: Sums = new Map();
  const bridge: Sums = new Map();
  const planned: Sums = new Map();
  const unknown = new Set<string>();
  const lineById = new Map(plan.planned_lines.map((l) => [l.id, l]));
  const cls = (name: string) => ctx.itemClass(name) ?? name;

  for (const f of world.factories) {
    for (const s of f.sections) {
      for (const row of s.rows) {
        const r = ctx.v10Recipes(row.recipeId);
        if (!r) {
          unknown.add(row.recipeId);
          continue;
        }
        const line = lineById.get(row.id);
        const active = line?.status === 'active';
        const machines = active ? line.machine_count * line.clock : 0;
        for (const o of r.outputs) {
          const k = key(f.id, cls(o.item), 'produced');
          add(v10, k, o.rate * row.count);
          if (active) add(bridge, k, o.rate * machines);
          else add(review, k, o.rate * row.count);
        }
        for (const i of r.inputs) {
          const k = key(f.id, cls(i.item), 'consumed');
          add(v10, k, i.rate * row.count);
          if (active) add(bridge, k, i.rate * machines);
          else add(review, k, i.rate * row.count);
        }
      }
    }
  }

  for (const line of plan.planned_lines) {
    if (line.status !== 'active') continue;
    const r = ctx.planRecipes(line.recipe_short);
    if (!r) continue;
    const machines = line.machine_count * line.clock;
    for (const o of r.outputs) add(planned, key(line.factory_id, o.item, 'produced'), o.rate * machines * line.boost);
    for (const i of r.inputs) add(planned, key(line.factory_id, i.item, 'consumed'), i.rate * machines);
  }

  const keys = new Set([...v10.keys(), ...planned.keys()]);
  const deltas: ParityDelta[] = [];
  let blocking = false;
  for (const k of [...keys].sort()) {
    const V = v10.get(k) ?? 0;
    const P = planned.get(k) ?? 0;
    if (Math.abs(V - P) <= TOLERANCE) continue;
    const N = review.get(k) ?? 0;
    const B = bridge.get(k) ?? 0;
    const causes: ParityDelta['causes'] = {};
    if (Math.abs(N) > TOLERANCE) causes.needs_review = round(N);
    const conversion = V - N - B;
    if (Math.abs(conversion) > TOLERANCE) {
      causes.conversion = round(conversion);
      blocking = true;
    }
    const ref = B - P;
    if (Math.abs(ref) > TOLERANCE) causes.reference_switch = round(ref);
    const [factory_id, item, dir] = k.split('\u0000') as [string, string, 'produced' | 'consumed'];
    deltas.push({ factory_id, item, dir, v10: round(V), plan: round(P), causes });
  }
  return { tolerance: TOLERANCE, cells: keys.size, deltas, v10_unknown_recipes: [...unknown].sort(), blocking };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
