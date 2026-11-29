import type { FoundationTileRow } from '@satisfactories/model';
import { pointInPolygon, type Bbox, type Point } from './polygon';

/** `foundation_tile` geometry (importer): 16 m tiles, 1 m z buckets. */
export const TILE_CM = 1600;
export const Z_BUCKET_CM = 100;

export type Floor = {
  /** 0 = lowest detected floor. */
  index: number;
  /** Bottom of the busiest 1 m bucket in the cluster (`z_bucket × 100`). */
  zCm: number;
  /** Lowest and highest bucket in the cluster, in cm (bucket bottoms). */
  minZCm: number;
  maxZCm: number;
  /** Foundations and floors counted in the cluster. */
  tileCount: number;
};

export type DetectFloorsOptions = {
  /** Count only tiles whose centre is in this box (world cm). */
  bbox?: Bbox;
  /** Count only tiles whose centre is in this polygon (world cm). Applied after `bbox`. */
  polygon?: readonly Point[];
  /** Buckets this close (in 1 m buckets) or closer join one cluster. Default 2 (so ±2 m). */
  mergeGapBuckets?: number;
  /** A cluster needs at least this many foundations to count as a floor. Default 4. */
  minTiles?: number;
  /** …and at least this share of all counted foundations. Default 0.02 (2%). */
  minShare?: number;
};

const tileCentre = (t: FoundationTileRow): Point => ({ x: (t.tile_x + 0.5) * TILE_CM, y: (t.tile_y + 0.5) * TILE_CM });

/**
 * Floors from a Z histogram of foundations (spec §5, handoff §6). Buckets are summed over the
 * tiles inside the area, neighbouring buckets (gap ≤ `mergeGapBuckets`) are clustered, and
 * clusters big enough to matter become floors, lowest first. A thick base of stacked foundations
 * can read as more than one floor; the factory's manual setting is the way out of that.
 */
export function detectFloors(tiles: readonly FoundationTileRow[], opts: DetectFloorsOptions = {}): Floor[] {
  const gap = opts.mergeGapBuckets ?? 2;
  const minTiles = opts.minTiles ?? 4;
  const minShare = opts.minShare ?? 0.02;
  const hist = new Map<number, number>();
  let total = 0;
  for (const t of tiles) {
    if (opts.bbox || opts.polygon) {
      const c = tileCentre(t);
      const b = opts.bbox;
      if (b && (c.x < b.minX || c.x > b.maxX || c.y < b.minY || c.y > b.maxY)) continue;
      if (opts.polygon && !pointInPolygon(c, opts.polygon)) continue;
    }
    hist.set(t.z_bucket, (hist.get(t.z_bucket) ?? 0) + t.count);
    total += t.count;
  }
  const buckets = [...hist.keys()].sort((a, b) => a - b);
  const clusters: { buckets: number[]; count: number }[] = [];
  for (const z of buckets) {
    const last = clusters[clusters.length - 1];
    if (last && z - last.buckets[last.buckets.length - 1] <= gap) {
      last.buckets.push(z);
      last.count += hist.get(z)!;
    } else {
      clusters.push({ buckets: [z], count: hist.get(z)! });
    }
  }
  const floors: Floor[] = [];
  for (const c of clusters) {
    if (c.count < minTiles || c.count < total * minShare) continue;
    let peak = c.buckets[0];
    for (const z of c.buckets) if (hist.get(z)! > hist.get(peak)!) peak = z;
    floors.push({
      index: floors.length,
      zCm: peak * Z_BUCKET_CM,
      minZCm: c.buckets[0] * Z_BUCKET_CM,
      maxZCm: c.buckets[c.buckets.length - 1] * Z_BUCKET_CM,
      tileCount: c.count,
    });
  }
  return floors;
}

export type ManualFloorSettings = { base_z_cm: number; floor_height_cm: number };

/** The factory's manual mode (decisions `floor_settings`): `floor((z − base) / height)`. */
export function floorOf(z: number, settings: ManualFloorSettings): number {
  if (!(settings.floor_height_cm > 0)) throw new RangeError('floor_height_cm must be > 0');
  return Math.floor((z - settings.base_z_cm) / settings.floor_height_cm);
}

/** Auto mode: the detected floor whose band is nearest to `z` (ties go to the lower floor). */
export function nearestFloor(z: number, floors: readonly Floor[]): number | null {
  let best: Floor | null = null;
  let bestDist = Infinity;
  for (const f of floors) {
    const d = z < f.minZCm ? f.minZCm - z : z > f.maxZCm + Z_BUCKET_CM ? z - (f.maxZCm + Z_BUCKET_CM) : 0;
    if (d < bestDist) {
      best = f;
      bestDist = d;
    }
  }
  return best ? best.index : null;
}
