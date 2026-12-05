/**
 * Network geometry for the map's Networks layers (transport-map-layers-plan.md): where rail track,
 * hypertubes, recorded truck paths, conveyor belts, pipelines and power lines run. Physical shapes only; which factory feeds which is 4.1's
 * transport links. Drones need nothing here: `drone_route` and the port buildables already place them.
 *
 * - Rail and hypertubes: each piece's `mSplineData` (points with arrive/leave tangents, in the
 *   actor's local space) is put through the actor transform and sampled as a cubic Hermite curve,
 *   the same curve the game draws.
 * - Belts and pipelines: the same spline sampling. Power lines: a straight wire between two world points.
 * - A pipeline's fluid comes from the `FGPipeNetwork` that lists it (`mFluidIntegrantScriptInterfaces`,
 *   `mFluidDescriptor`); empty when no network lists it or the network holds no fluid yet.
 * - Trucks: each `FGDrivingTargetList` walked from `mFirst` via `mNext`; every target point is an
 *   actor with a position. The name comes from the `FGSavedWheeledVehiclePath` sharing the list.
 *
 * Coordinates are world cm rounded to whole metres (the map is ~3 m/px). Nothing here throws:
 * pieces that can't be read are skipped and counted in `skipped`.
 */
import { arrayValues, ref, shortClass, text } from './props';
import type { SaveObjectLike, SaveTransform, Vec3 } from './saveLike';

export type NetworkKind = 'rail' | 'hypertube' | 'truck' | 'belt' | 'pipe' | 'power';

export type NetworkPath = {
  kind: NetworkKind;
  /** The piece's or the target list's instance name. */
  key: string;
  /** Truck path name, the belt's tier ("Mk5") or the pipe's fluid ("Desc_Water_C"); empty for rail,
   *  tubes, power lines and pipes with no known fluid. */
  name: string;
  /** Flat `[x0, y0, x1, y1, …]` in world cm, rounded to whole metres. At least two points. */
  coords: number[];
  /** Along the sampled line, x/y only, in metres. */
  length_m: number;
  min_x: number;
  min_y: number;
  max_x: number;
  max_y: number;
};

export type NetworksResult = {
  paths: NetworkPath[];
  /** Pieces or lists that matched a network class but had no usable geometry, by kind. Power lines
   *  that run straight up are left out without counting: they're fine, just invisible from above. */
  skipped: Record<NetworkKind, number>;
};

/** Rail track pieces, including the track built into stations and platforms. */
const RAIL = /^Build_RailroadTrack(Integrated)?_C$/;
/** Hypertube pieces (not entrances, supports or passthroughs, which are points). */
const HYPERTUBE = /^Build_PipeHyper_C$/;
/** Conveyor belt pieces. Lifts are left out: they run straight up, so from above they're a point. */
const BELT = /^Build_ConveyorBeltMk(\d+)_C$/;
/** Power lines. Each holds its two end points in world space (`mWireInstances[].Locations`).
 *  Decorative light strings (`Build_XmassLightsLine_C`) are left out. */
const POWER = /^Build_PowerLine_C$/;
/** Pipeline pieces, Mk1 and Mk2, with or without flow indicators. Pipe lifts run straight up. */
const PIPE = /^Build_Pipeline(MK2)?(_NoIndicator)?_C$/;

/** One sample per this many cm along a curve's chord, at least one segment per spline section. */
const SAMPLE_STEP_CM = 1000;
const ROUND_CM = 100;

const round = (v: number) => Math.round(v / ROUND_CM) * ROUND_CM;

/** Rotates `v` by the unit quaternion `q` (Unreal's x/y/z/w order). */
export function rotate(q: { x: number; y: number; z: number; w: number }, v: Vec3): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

function toWorldPoint(t: SaveTransform, p: Vec3): Vec3 {
  const s = t.scale3d ?? { x: 1, y: 1, z: 1 };
  const r = rotate(t.rotation, { x: p.x * s.x, y: p.y * s.y, z: p.z * s.z });
  return { x: r.x + t.translation.x, y: r.y + t.translation.y, z: r.z + t.translation.z };
}

function toWorldVector(t: SaveTransform, v: Vec3): Vec3 {
  const s = t.scale3d ?? { x: 1, y: 1, z: 1 };
  return rotate(t.rotation, { x: v.x * s.x, y: v.y * s.y, z: v.z * s.z });
}

/** Unreal's `FMath::CubicInterp`: Hermite between p0 and p1 with tangents t0 and t1. */
export function hermite(p0: Vec3, t0: Vec3, p1: Vec3, t1: Vec3, a: number): Vec3 {
  const a2 = a * a;
  const a3 = a2 * a;
  const h00 = 2 * a3 - 3 * a2 + 1;
  const h10 = a3 - 2 * a2 + a;
  const h01 = -2 * a3 + 3 * a2;
  const h11 = a3 - a2;
  return {
    x: h00 * p0.x + h10 * t0.x + h01 * p1.x + h11 * t1.x,
    y: h00 * p0.y + h10 * t0.y + h01 * p1.y + h11 * t1.y,
    z: h00 * p0.z + h10 * t0.z + h01 * p1.z + h11 * t1.z,
  };
}

const isVec = (v: unknown): v is Vec3 =>
  !!v && typeof v === 'object' && Number.isFinite((v as Vec3).x) && Number.isFinite((v as Vec3).y) && Number.isFinite((v as Vec3).z);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const vecOf = (point: any, name: string): Vec3 | null => {
  const v = point?.properties?.[name]?.value;
  return isVec(v) ? v : null;
};

/** World-space x/y samples along one spline actor, or null when it has no readable spline. */
export function sampleSpline(obj: SaveObjectLike): number[] | null {
  const t = obj.transform;
  if (!t) return null;
  const pts = arrayValues(obj, 'mSplineData')
    .map((p) => ({ loc: vecOf(p, 'Location'), arrive: vecOf(p, 'ArriveTangent'), leave: vecOf(p, 'LeaveTangent') }))
    .filter((p): p is { loc: Vec3; arrive: Vec3 | null; leave: Vec3 | null } => p.loc !== null);
  if (pts.length < 2) return null;
  const world = pts.map((p) => ({
    loc: toWorldPoint(t, p.loc),
    arrive: p.arrive ? toWorldVector(t, p.arrive) : { x: 0, y: 0, z: 0 },
    leave: p.leave ? toWorldVector(t, p.leave) : { x: 0, y: 0, z: 0 },
  }));
  const out: number[] = [world[0].loc.x, world[0].loc.y];
  for (let i = 1; i < world.length; i++) {
    const a = world[i - 1];
    const b = world[i];
    const chord = Math.hypot(b.loc.x - a.loc.x, b.loc.y - a.loc.y, b.loc.z - a.loc.z);
    const steps = Math.max(1, Math.ceil(chord / SAMPLE_STEP_CM));
    for (let s = 1; s <= steps; s++) {
      const p = hermite(a.loc, a.leave, b.loc, b.arrive, s / steps);
      out.push(p.x, p.y);
    }
  }
  return out;
}

/** A power line's two ends, world x/y, or null when the wire has none. */
export function wireEnds(obj: SaveObjectLike): number[] | null {
  const inst = arrayValues(obj, 'mWireInstances')[0] as { properties?: { Locations?: unknown[] } } | undefined;
  const locs = (inst?.properties?.Locations ?? []).map((l) => {
    const v = (l as { value?: unknown })?.value ?? l;
    return isVec(v) ? v : null;
  });
  if (locs.length < 2 || !locs[0] || !locs[1]) return null;
  return [locs[0].x, locs[0].y, locs[1].x, locs[1].y];
}

/** Rounds, drops repeated and in-line points and builds the row. Null when fewer than two distinct points remain. */
export function pathRow(kind: NetworkKind, key: string, name: string, raw: number[]): NetworkPath | null {
  const coords: number[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const x = round(raw[i]);
    const y = round(raw[i + 1]);
    const n = coords.length;
    if (n >= 2 && coords[n - 2] === x && coords[n - 1] === y) continue;
    // Drop the previous point when it sits exactly on the line from the one before to this one
    // (straight runs, common on belts): same drawing, fewer vertices.
    if (n >= 4) {
      const ax = coords[n - 4], ay = coords[n - 3], bx = coords[n - 2], by = coords[n - 1];
      const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      const forward = (bx - ax) * (x - bx) + (by - ay) * (y - by) > 0;
      if (cross === 0 && forward) coords.length = n - 2;
    }
    coords.push(x, y);
  }
  if (coords.length < 4) return null;
  let length = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < coords.length; i += 2) {
    const x = coords[i];
    const y = coords[i + 1];
    if (i >= 2) length += Math.hypot(x - coords[i - 2], y - coords[i - 1]);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { kind, key, name, coords, length_m: Math.round(length / 100), min_x: minX, min_y: minY, max_x: maxX, max_y: maxY };
}

export function mapNetworks(objects: Iterable<SaveObjectLike>, byName: Map<string, SaveObjectLike>): NetworksResult {
  const paths: NetworkPath[] = [];
  const skipped: Record<NetworkKind, number> = { rail: 0, hypertube: 0, truck: 0, belt: 0, pipe: 0, power: 0 };
  const lists: SaveObjectLike[] = [];
  const pipes: NetworkPath[] = [];
  /** Pipe piece instance name → the short class of the fluid its network holds. */
  const fluidByPipe = new Map<string, string>();
  const pathNameByList = new Map<string, string>();

  for (const o of objects) {
    const cls = shortClass(o.typePath);
    const kind: NetworkKind | null = RAIL.test(cls) ? 'rail' : HYPERTUBE.test(cls) ? 'hypertube' : null;
    if (kind) {
      const raw = sampleSpline(o);
      const row = raw && pathRow(kind, o.instanceName, '', raw);
      if (row) paths.push(row);
      else skipped[kind]++;
      continue;
    }
    const belt = BELT.exec(cls);
    if (belt) {
      const raw = sampleSpline(o);
      const row = raw && pathRow('belt', o.instanceName, `Mk${belt[1]}`, raw);
      if (row) paths.push(row);
      else skipped.belt++;
      continue;
    }
    if (PIPE.test(cls)) {
      const raw = sampleSpline(o);
      const row = raw && pathRow('pipe', o.instanceName, '', raw);
      if (row) pipes.push(row);
      else skipped.pipe++;
      continue;
    }
    if (cls === 'FGPipeNetwork') {
      const fluid = ref(o, 'mFluidDescriptor');
      if (fluid) {
        const fluidShort = shortClass(fluid);
        for (const m of arrayValues(o, 'mFluidIntegrantScriptInterfaces')) {
          const name = (m as { pathName?: unknown })?.pathName;
          if (typeof name === 'string' && name) fluidByPipe.set(name, fluidShort);
        }
      }
      continue;
    }
    if (POWER.test(cls)) {
      const raw = wireEnds(o);
      if (!raw) skipped.power++;
      else {
        // A wire straight up (a tower to its platform) has no length from above: nothing to draw.
        const row = pathRow('power', o.instanceName, '', raw);
        if (row) paths.push(row);
      }
      continue;
    }
    if (cls === 'FGDrivingTargetList') lists.push(o);
    else if (cls === 'FGSavedWheeledVehiclePath') {
      const list = ref(o, 'mTargetList');
      const name = text(o, 'mPathName');
      if (list && name) pathNameByList.set(list, name);
    }
  }

  for (const list of lists) {
    const raw: number[] = [];
    const seen = new Set<string>();
    let at = ref(list, 'mFirst');
    while (at && !seen.has(at)) {
      seen.add(at);
      const point = byName.get(at);
      const p = point?.transform?.translation;
      if (!point || !isVec(p)) break;
      raw.push(p.x, p.y);
      at = ref(point, 'mNext');
    }
    const row = pathRow('truck', list.instanceName, pathNameByList.get(list.instanceName) ?? '', raw);
    if (row) paths.push(row);
    else skipped.truck++;
  }

  // Networks can come before or after the pipes they list, so the fluid is filled in once both are read.
  for (const p of pipes) {
    p.name = fluidByPipe.get(p.key) ?? '';
    paths.push(p);
  }

  // Stable order: by kind, then key, so re-imports of the same save give the same rows.
  const order: Record<NetworkKind, number> = { rail: 0, hypertube: 1, truck: 2, belt: 3, pipe: 4, power: 5 };
  paths.sort((a, b) => order[a.kind] - order[b.kind] || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { paths, skipped };
}
