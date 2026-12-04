// Phase 5.1a shadow conversion: today's v10 worlds → plan tables, in memory only.
//
// Nothing here writes, renders or changes what the app shows. The editors keep reading the
// v10 World; the plan tables are built lazily (memoised per World object, which every edit
// replaces) so a report can be read from the console:
//
//   __satisfactoriesPlanReport()          // the open world
//   __satisfactoriesPlanReport('all')     // every world
//
// Each call prints the conversion report and nameplate parity, and returns the tables.
import {
  classRecipeLookup,
  formatPlanReport,
  planFromV10,
  planParity,
  type PlanConversion,
  type PlanConversionContext,
  type PlanParity,
  type World,
} from '@satisfactories/model';
import { dataset, legacyNameToClass } from '@satisfactories/reference';
import { percentToWorld } from '@satisfactories/geo';
import { recipeById } from '../data/gameData';
import { MAP_CALIBRATION, MAP_CALIBRATION_SOURCE } from '../map/calibration';

export type PlanShadow = PlanConversion & { parity: PlanParity; ms: number };

const context: PlanConversionContext = {
  itemClass: (name) => legacyNameToClass(name),
  recipeClass: (id) => legacyNameToClass(id, 'recipe'),
  pinToCm: (p) => percentToWorld(MAP_CALIBRATION, p),
  calibrationLabel: MAP_CALIBRATION_SOURCE,
};
const parityContext = {
  v10Recipes: recipeById,
  planRecipes: classRecipeLookup(dataset.recipes),
  itemClass: context.itemClass,
};

const memo = new WeakMap<World, PlanShadow>();

/** The shadow plan for one world. Pure: the World is only read. */
export function planShadow(world: World): PlanShadow {
  const hit = memo.get(world);
  if (hit) return hit;
  const t0 = performance.now();
  const conversion = planFromV10(world, context);
  const parity = planParity(world, conversion.tables, parityContext);
  const out = { ...conversion, parity, ms: Math.round(performance.now() - t0) };
  memo.set(world, out);
  return out;
}

type Getter = () => { worlds: World[]; worldId: string | null };

/** Installs the console helper. The store calls it once with a getter for its current state. */
export function installPlanShadowHelper(get: Getter): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as { __satisfactoriesPlanReport?: (which?: 'all' | string) => PlanShadow[] };
  w.__satisfactoriesPlanReport = (which) => {
    const { worlds, worldId } = get();
    const pick = which === 'all' ? worlds : worlds.filter((x) => x.id === (which ?? worldId));
    if (!pick.length) console.info('[plan shadow] no world open; pass "all" or a world id');
    return pick.map((world) => {
      const s = planShadow(world);
      console.info(`${formatPlanReport(s.report, s.parity)}\nConverted in ${s.ms} ms`);
      return s;
    });
  };
}
