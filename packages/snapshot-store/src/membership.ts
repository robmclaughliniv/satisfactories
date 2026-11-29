// Phase 2.2 §2: factory membership, floors and unassigned machines. Pure functions over member
// rows; the worker feeds them from the R*Tree (engine.ts). No SQLite and no DOM in here.
import { bboxOf, detectFloors, floorOf, MEMBER_CATEGORIES, nearestFloor, pointInPolygon } from '@satisfactories/rules';
import type { FoundationTileRow } from '@satisfactories/model';
import type {
  BBox,
  BuildableCategory,
  FactoryFloors,
  FactoryMembership,
  FactoryShapeInput,
  FloorInfo,
  FloorSettingsInput,
  MachineTally,
  MemberMachine,
  UnassignedMachines,
  WorldPointCm,
} from './types';

/** What membership needs of a buildable. */
export type MemberRow = MemberMachine & { x: number; y: number };

/** The categories `unassignedMachines` reports (handoff §2): stations and storage don't count. */
export const UNASSIGNED_CATEGORIES: readonly BuildableCategory[] = ['production', 'extractor', 'generator'];

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function isMemberCategory(c: BuildableCategory): boolean {
  return MEMBER_CATEGORIES.has(c);
}

export function emptyTally(): MachineTally {
  return { total: 0, byClass: {}, byRecipe: {}, byCategory: {} };
}

export function tally(rows: Iterable<MemberMachine>): MachineTally {
  const t = emptyTally();
  for (const r of rows) {
    t.total++;
    t.byClass[r.class_short] = (t.byClass[r.class_short] ?? 0) + 1;
    if (r.recipe_short) t.byRecipe[r.recipe_short] = (t.byRecipe[r.recipe_short] ?? 0) + 1;
    t.byCategory[r.category] = (t.byCategory[r.category] ?? 0) + 1;
  }
  return t;
}

/** A polygon worth testing against: three or more points. */
export function usablePolygon(p: readonly WorldPointCm[] | null | undefined): p is readonly WorldPointCm[] {
  return !!p && p.length >= 3;
}

function inBox(p: { x: number; y: number }, b: BBox): boolean {
  return p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;
}

/** Polygon containment for member categories only (the live preview). */
export function previewFromRows(rows: readonly MemberRow[], polygon: readonly WorldPointCm[]): MachineTally {
  if (!usablePolygon(polygon)) return emptyTally();
  return tally(rows.filter((r) => isMemberCategory(r.category) && pointInPolygon(r, polygon)));
}

/** A factory prepared for repeated owner lookups. */
type Prepared = {
  id: string;
  polygon: readonly WorldPointCm[] | null;
  box: BBox | null;
  include: Set<string>;
  exclude: Set<string>;
};

export function prepareFactories(factories: readonly FactoryShapeInput[]): Prepared[] {
  return factories.map((f) => {
    const polygon = usablePolygon(f.polygon) ? f.polygon : null;
    return {
      id: f.id,
      polygon,
      box: polygon ? bboxOf(polygon) : null,
      include: new Set(f.include),
      exclude: new Set(f.exclude),
    };
  });
}

/**
 * The factories that own `row` (handoff precedence): factories that include it, or when none does,
 * the factories whose polygon contains it; a factory that excludes it never owns it. Sorted ids.
 */
export function ownersOf(row: MemberRow, factories: readonly Prepared[]): string[] {
  const includers: string[] = [];
  const containers: string[] = [];
  for (const f of factories) {
    if (f.exclude.has(row.key)) continue;
    if (f.include.has(row.key)) includers.push(f.id);
    else if (f.polygon && f.box && inBox(row, f.box) && pointInPolygon(row, f.polygon)) containers.push(f.id);
  }
  return (includers.length > 0 ? includers : containers).sort(cmp);
}

/**
 * `factoryMembership` from candidate rows: every member-category row in the factory's bbox plus
 * the rows its overrides name. `present` is the set of override keys found in the snapshot.
 */
export function membershipFromRows(
  factoryId: string,
  factories: readonly FactoryShapeInput[],
  candidates: readonly MemberRow[],
): Omit<FactoryMembership, 'ms'> {
  const prepared = prepareFactories(factories);
  const self = prepared.find((f) => f.id === factoryId);
  if (!self) throw new Error(`factory ${factoryId} is not in the factories passed`);
  const byKey = new Map<string, MemberRow>();
  for (const r of candidates) if (isMemberCategory(r.category) || self.include.has(r.key) || self.exclude.has(r.key)) byKey.set(r.key, r);

  const members: MemberRow[] = [];
  const contested: FactoryMembership['contested'] = [];
  const claimedElsewhere: FactoryMembership['claimedElsewhere'] = [];
  for (const r of byKey.values()) {
    const owners = ownersOf(r, prepared);
    if (owners.includes(factoryId)) {
      members.push(r);
      if (owners.length > 1) contested.push({ key: r.key, others: owners.filter((o) => o !== factoryId) });
    } else if (
      owners.length > 0 &&
      !self.exclude.has(r.key) &&
      self.polygon &&
      self.box &&
      inBox(r, self.box) &&
      pointInPolygon(r, self.polygon)
    ) {
      claimedElsewhere.push({ key: r.key, by: owners });
    }
  }
  members.sort((a, b) => cmp(a.key, b.key));
  contested.sort((a, b) => cmp(a.key, b.key));
  claimedElsewhere.sort((a, b) => cmp(a.key, b.key));

  const included = [...self.include].filter((k) => byKey.has(k)).sort(cmp);
  const excluded = [...self.exclude].filter((k) => byKey.has(k)).sort(cmp);
  const missing = [...new Set([...self.include, ...self.exclude])].filter((k) => !byKey.has(k)).sort(cmp);

  const machines: Record<string, MemberMachine> = {};
  const keep = (k: string) => {
    const r = byKey.get(k);
    if (r) machines[k] = { key: r.key, class_short: r.class_short, category: r.category, recipe_short: r.recipe_short, z: r.z };
  };
  for (const r of members) keep(r.key);
  for (const k of excluded) keep(k);
  for (const c of claimedElsewhere) keep(c.key);

  return {
    factoryId,
    members: members.map((r) => r.key),
    summary: tally(members),
    contested,
    included,
    excluded,
    claimedElsewhere,
    missing,
    machines,
  };
}

/** `unassignedMachines` from every production/extractor/generator row in the snapshot. */
export function unassignedFromRows(
  rows: readonly MemberRow[],
  factories: readonly FactoryShapeInput[],
): Omit<UnassignedMachines, 'ms'> {
  const prepared = prepareFactories(factories);
  const keys: string[] = [];
  const byCategory: UnassignedMachines['byCategory'] = {};
  let worldTotal = 0;
  for (const r of rows) {
    if (!UNASSIGNED_CATEGORIES.includes(r.category)) continue;
    worldTotal++;
    if (ownersOf(r, prepared).length > 0) continue;
    keys.push(r.key);
    byCategory[r.category] = (byCategory[r.category] ?? 0) + 1;
  }
  keys.sort(cmp);
  return { keys, byCategory, worldTotal };
}

/**
 * `factoryFloors`. Auto: floors from the foundation Z histogram inside the polygon, members on the
 * nearest floor band. Manual: `floor((z − base) / height)` per member; the listed floors are the
 * levels members sit on, lowest first.
 */
export function floorsFromRows(
  polygon: readonly WorldPointCm[] | null,
  settings: FloorSettingsInput,
  tiles: readonly FoundationTileRow[],
  members: readonly { key: string; z: number }[],
): Omit<FactoryFloors, 'ms'> {
  const floorByKey: Record<string, number | null> = {};
  if (settings.mode === 'manual') {
    const levelOf = new Map<string, number>();
    const levels = new Set<number>();
    for (const m of members) {
      const lvl = floorOf(m.z, settings);
      levelOf.set(m.key, lvl);
      levels.add(lvl);
    }
    const sorted = [...levels].sort((a, b) => a - b);
    const index = new Map(sorted.map((lvl, i) => [lvl, i]));
    const floors: FloorInfo[] = sorted.map((lvl, i) => {
      const z = settings.base_z_cm + lvl * settings.floor_height_cm;
      return { index: i, zCm: z, minZCm: z, maxZCm: z + settings.floor_height_cm, tileCount: null, machines: 0 };
    });
    for (const m of members) {
      const i = index.get(levelOf.get(m.key)!)!;
      floorByKey[m.key] = i;
      floors[i].machines++;
    }
    return { mode: 'manual', floors, floorByKey };
  }
  const detected = usablePolygon(polygon) ? detectFloors(tiles, { bbox: bboxOf(polygon), polygon }) : [];
  const floors: FloorInfo[] = detected.map((f) => ({
    index: f.index,
    zCm: f.zCm,
    minZCm: f.minZCm,
    maxZCm: f.maxZCm,
    tileCount: f.tileCount,
    machines: 0,
  }));
  for (const m of members) {
    const i = nearestFloor(m.z, detected);
    floorByKey[m.key] = i;
    if (i !== null) floors[i].machines++;
  }
  return { mode: 'auto', floors, floorByKey };
}
