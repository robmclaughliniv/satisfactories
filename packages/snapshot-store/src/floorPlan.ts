// The factory floor viewer's data (Rob, Dec 5): the buildings on a factory's floors, drawn top-down
// at their spot and rotation, and the belts and pipes that join them. Pure helpers here; the
// worker's `factoryFloorPlan` reads the rows and the web app draws them.
import { MEMBER_CATEGORIES, pointInPolygon } from '@satisfactories/rules';
import type { BuildableRow, FloorPlanItem, FloorPlanPath, WorldPointCm } from './types';

const MEMBERS = new Set<string>(MEMBER_CATEGORIES);

/**
 * Logistics that read as part of a floor's layout: splitters, mergers, lifts, pumps, valves,
 * junctions, fluid tanks (containers and stations are member categories, drawn when members). Belt and pipe pieces come as paths instead, and
 * supports, poles, walls and the like are left out (they'd bury the machines).
 */
const LOGISTICS_KEEP = /^Build_(ConveyorAttachment|ConveyorLift|PipelineJunction|PipelinePump|Valve|PipeStorageTank|IndustrialTank)/i;

/** Whether a buildable belongs on the floor plan as a box (members are always drawn). */
export function onFloorPlan(row: Pick<BuildableRow, 'class_short' | 'category'>): boolean {
  if (MEMBERS.has(row.category)) return true;
  if (row.category === 'logistics') return LOGISTICS_KEEP.test(row.class_short);
  return false;
}

/** Rotation about the vertical axis in degrees, from the actor's quaternion. */
export function yawOf(q: { qx: number; qy: number; qz: number; qw: number }): number {
  const siny = 2 * (q.qw * q.qz + q.qx * q.qy);
  const cosy = 1 - 2 * (q.qy * q.qy + q.qz * q.qz);
  const deg = (Math.atan2(siny, cosy) * 180) / Math.PI;
  return Math.round(deg * 100) / 100;
}

/**
 * The plan's boxes: the factory's members (from `members`, wherever they stand), plus the
 * logistics fittings inside the polygon. Machines of a member category that aren't members
 * (excluded, or owned by another factory) are left out.
 */
export function floorPlanItems(
  rows: readonly BuildableRow[],
  members: ReadonlySet<string>,
  polygon: readonly WorldPointCm[] | null,
): FloorPlanItem[] {
  const out: FloorPlanItem[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.key)) continue;
    const member = members.has(r.key);
    if (MEMBERS.has(r.category) ? !member : !onFloorPlan(r)) continue;
    if (!member && polygon && !pointInPolygon(r, polygon)) continue;
    seen.add(r.key);
    out.push({
      key: r.key,
      class_short: r.class_short,
      category: r.category,
      x: r.x,
      y: r.y,
      z: r.z,
      recipe_short: r.recipe_short,
      clock: r.clock,
      production_boost: r.production_boost,
      shards: r.shards,
      yaw: yawOf(r),
      member,
    });
  }
  out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}

/** Paths with at least one vertex inside the polygon (all of them when there's no polygon). */
export function floorPlanPathsIn(paths: readonly FloorPlanPath[], polygon: readonly WorldPointCm[] | null): FloorPlanPath[] {
  if (!polygon) return [...paths];
  return paths.filter((p) => {
    for (let i = 0; i < p.coords.length; i += 2) if (pointInPolygon({ x: p.coords[i], y: p.coords[i + 1] }, polygon)) return true;
    return false;
  });
}
