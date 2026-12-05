// The Floor viewer's geometry (Rob, Dec 5): which buildings, belts and pipes sit on one floor of a
// factory, how big each building is from above, and the box that frames them. Pure: no React.
//
// Floors come from the shared `FloorAssignment` (floors.ts), so the viewer and the production lines
// agree. Members use its per-machine answer; everything else (splitters, lifts, containers, belts,
// pipes) goes on the floor whose band is nearest its height.
import type { FactoryFloorPlan, FloorPlanItem, FloorPlanPath } from '@satisfactories/snapshot-store';
import type { FloorAssignment, FloorBand } from './floors';

/**
 * Footprints from above in metres: `[w, l]`, `w` across the building's local x axis and `l` along
 * its local y axis (the side its belt ports come out of; checked against the CeedaPak save, where
 * constructor, smelter, refinery and assembler ports sit at ± local y). Sizes are the game's
 * build sizes, rounded; anything unlisted gets a small square.
 */
const FOOTPRINT_M: [RegExp, [number, number]][] = [
  [/^Build_SmelterMk1_C$/, [6, 9]],
  [/^Build_ConstructorMk1_C$/, [8, 10]],
  [/^Build_AssemblerMk1_C$/, [10, 15]],
  [/^Build_FoundryMk1_C$/, [10, 9]],
  [/^Build_ManufacturerMk1_C$/, [18, 20]],
  [/^Build_OilRefinery_C$/, [10, 20]],
  [/^Build_Blender_C$/, [18, 16]],
  [/^Build_Packager_C$/, [8, 8]],
  [/^Build_HadronCollider_C$/, [24, 38]],
  [/^Build_Converter_C$/, [16, 16]],
  [/^Build_QuantumEncoder_C$/, [22, 48]],
  [/^Build_MinerMk\d_C$/, [6, 14]],
  [/^Build_WaterPump_C$/, [20, 20]],
  [/^Build_OilPump_C$/, [8, 14]],
  [/^Build_FrackingSmasher_C$/, [20, 20]],
  [/^Build_FrackingExtractor_C$/, [4, 4]],
  [/^Build_GeneratorFuel_C$/, [20, 20]],
  [/^Build_GeneratorCoal_C$/, [10, 26]],
  [/^Build_GeneratorNuclear_C$/, [36, 43]],
  [/^Build_GeneratorGeoThermal_C$/, [20, 20]],
  [/^Build_Generator(Biomass|IntegratedBiomass)/, [8, 8]],
  [/^Build_StorageContainerMk\d_C$/, [5, 10]],
  [/^Build_CentralStorage_C$/, [4, 4]],
  [/^Build_IndustrialTank_C$/, [13, 13]],
  [/^Build_PipeStorageTank_C$/, [8, 8]],
  [/^Build_DroneStation_C$/, [24, 24]],
  [/^Build_TruckStation_C$/, [22, 30]],
  [/^Build_(TrainStation|TrainDockingStation|TrainDockingStationLiquid|TrainPlatformEmpty)/, [16, 32]],
  [/^Build_ConveyorAttachment/, [3, 3]],
  [/^Build_ConveyorLift/, [2, 2]],
  [/^Build_(PipelineJunction|Valve)/, [2, 2]],
  [/^Build_PipelinePump/, [2, 3]],
];

/** A building's footprint from above in cm, `[w, l]` (see `FOOTPRINT_M`). */
export function footprintCm(classShort: string): [number, number] {
  for (const [re, [w, l]] of FOOTPRINT_M) if (re.test(classShort)) return [w * 100, l * 100];
  return [400, 400];
}

/** Small parts (splitters, lifts, junctions): drawn as dots, never labelled. */
export function isFitting(item: Pick<FloorPlanItem, 'category' | 'class_short'>): boolean {
  return item.category === 'logistics';
}

/**
 * The floor a height falls on: the band it sits in, else the nearest one. Auto bands are 1 m
 * foundation buckets, so their top is `maxZCm + 100`. Null when there are no floors.
 */
export function floorForHeight(z: number, assignment: Pick<FloorAssignment, 'floors' | 'source'>): number | null {
  let best: FloorBand | null = null;
  let bestDist = Infinity;
  const top = assignment.source === 'auto' ? 100 : 0;
  for (const f of assignment.floors) {
    // Belts and machines stand on the floor, so a floor's reach runs from its band up toward the next.
    const d = z < f.minZCm ? f.minZCm - z : z > f.maxZCm + top ? z - (f.maxZCm + top) : 0;
    if (d < bestDist || (d === bestDist && best && f.index < best.index)) {
      best = f;
      bestDist = d;
    }
  }
  // Something just under a floor's foundations (a belt slung beneath it) reads with the floor below.
  if (best && bestDist > 0 && z < best.minZCm && best.index > 0) {
    const below = assignment.floors[best.index - 1];
    if (below && z >= below.minZCm) return below.index;
  }
  return best ? best.index : null;
}

/** Each item's floor: the shared answer for members, the nearest band for the rest. */
export function itemFloor(item: FloorPlanItem, assignment: FloorAssignment): number | null {
  if (item.member && item.key in assignment.floorOf) return assignment.floorOf[item.key];
  return floorForHeight(item.z, assignment);
}

export type PlanBounds = { minX: number; minY: number; maxX: number; maxY: number };

export type FloorView = {
  floor: number;
  items: FloorPlanItem[];
  paths: FloorPlanPath[];
  /** Box (world cm) around this floor's buildings and paths, with a margin; null when empty. */
  bounds: PlanBounds | null;
  /** The whole factory's box, so every floor can share one frame. */
  allBounds: PlanBounds | null;
  /** Members on this floor. */
  machines: number;
};

function grow(b: PlanBounds | null, x: number, y: number, r = 0): PlanBounds {
  if (!b) return { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r };
  return { minX: Math.min(b.minX, x - r), minY: Math.min(b.minY, y - r), maxX: Math.max(b.maxX, x + r), maxY: Math.max(b.maxY, y + r) };
}

function pad(b: PlanBounds | null, m: number): PlanBounds | null {
  return b && { minX: b.minX - m, minY: b.minY - m, maxX: b.maxX + m, maxY: b.maxY + m };
}

/** Bounds of buildings only (paths can run far off to other factories). */
function itemBounds(items: readonly FloorPlanItem[]): PlanBounds | null {
  let b: PlanBounds | null = null;
  for (const it of items) {
    const [w, l] = footprintCm(it.class_short);
    b = grow(b, it.x, it.y, Math.hypot(w, l) / 2);
  }
  return b;
}

/** Paths cut to the parts near the frame (a belt heading off to another factory stops at its edge). */
function pathsNear(paths: readonly FloorPlanPath[], b: PlanBounds | null): FloorPlanPath[] {
  if (!b) return [];
  const m = 3000;
  const inside = (x: number, y: number) => x >= b.minX - m && x <= b.maxX + m && y >= b.minY - m && y <= b.maxY + m;
  return paths.filter((p) => {
    for (let i = 0; i < p.coords.length; i += 2) if (inside(p.coords[i], p.coords[i + 1])) return true;
    return false;
  });
}

/** Everything on one floor, and the frames to draw it in. */
export function floorView(plan: FactoryFloorPlan, assignment: FloorAssignment, floor: number): FloorView {
  const all = itemBounds(plan.items.filter((i) => i.member));
  const items = plan.items.filter((i) => itemFloor(i, assignment) === floor);
  const onFloor = plan.paths.filter((p) => p.z !== null && floorForHeight(p.z, assignment) === floor);
  const own = itemBounds(items.filter((i) => i.member)) ?? itemBounds(items);
  const frame = pad(own ?? all, 800);
  const allFrame = pad(all ?? own, 800);
  return {
    floor,
    items,
    paths: pathsNear(onFloor, allFrame),
    bounds: frame,
    allBounds: allFrame,
    machines: items.filter((i) => i.member).length,
  };
}

/** Machines per floor for the floor tabs, from the same per-item answer the plan draws. */
export function floorCounts(plan: FactoryFloorPlan, assignment: FloorAssignment): Map<number, number> {
  const n = new Map<number, number>();
  for (const i of plan.items) {
    if (!i.member) continue;
    const f = itemFloor(i, assignment);
    if (f !== null) n.set(f, (n.get(f) ?? 0) + 1);
  }
  return n;
}

/** Item corners in world cm (for tests and hit checks): the footprint turned by the item's yaw. */
export function itemCorners(item: Pick<FloorPlanItem, 'x' | 'y' | 'yaw' | 'class_short'>): [number, number][] {
  const [w, l] = footprintCm(item.class_short);
  const a = (item.yaw * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [
    [-w / 2, -l / 2],
    [w / 2, -l / 2],
    [w / 2, l / 2],
    [-w / 2, l / 2],
  ].map(([x, y]) => [item.x + x * c - y * s, item.y + x * s + y * c]);
}

/**
 * Belts and pipes with an end at one of the lit machines (Rob, Dec 5: a line highlighted in the
 * production lines lights up here). The save gives pieces, not what they connect, so this is the
 * pieces that end at a lit machine's footprint, in that machine's color.
 */
export function pathsAtMachines(fv: FloorView, lit: Record<string, string>): Map<string, string> {
  const at = fv.items.filter((i) => i.key in lit).map((i) => {
    const [w, l] = footprintCm(i.class_short);
    return { x: i.x, y: i.y, r: Math.hypot(w, l) / 2 + 150, color: lit[i.key] };
  });
  const out = new Map<string, string>();
  if (at.length === 0) return out;
  for (const p of fv.paths) {
    const n = p.coords.length;
    if (n < 4) continue;
    for (const [x, y] of [
      [p.coords[0], p.coords[1]],
      [p.coords[n - 2], p.coords[n - 1]],
    ]) {
      const m = at.find((a) => Math.hypot(a.x - x, a.y - y) <= a.r);
      if (m) {
        out.set(p.key, m.color);
        break;
      }
    }
  }
  return out;
}
