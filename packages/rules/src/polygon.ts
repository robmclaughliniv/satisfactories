import type { BuildableRow } from '@satisfactories/model';
import { cmp } from './hash';
import type { SnapshotView } from './view';

export type Point = { x: number; y: number };
export type Bbox = { minX: number; minY: number; maxX: number; maxY: number };

export function bboxOf(polygon: readonly Point[]): Bbox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function onSegment(p: Point, a: Point, b: Point): boolean {
  const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  if (Math.abs(cross) > 1e-9 * Math.max(1, Math.abs(b.x - a.x) + Math.abs(b.y - a.y))) return false;
  return (
    p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y)
  );
}

/**
 * Even-odd ray cast in world cm. A point on an edge or a vertex counts as inside, so a machine
 * sitting exactly on a factory border isn't dropped. Polygons with fewer than three points
 * contain nothing. Works for any simple polygon, convex or not, in either winding order.
 */
export function pointInPolygon(point: Point, polygon: readonly Point[]): boolean {
  const n = polygon.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (onSegment(point, a, b)) return true;
    if (a.y > point.y !== b.y > point.y) {
      const xCross = ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
      if (point.x < xCross) inside = !inside;
    }
  }
  return inside;
}

/** The categories the snapshot's `buildable_rtree` covers: what factory membership is about. */
export const MEMBER_CATEGORIES: ReadonlySet<BuildableRow['category']> = new Set([
  'production',
  'extractor',
  'generator',
  'station',
  'storage',
]);

/** In-memory stand-in for `buildable_rtree`: a uniform grid over member buildables. */
export type GridIndex = { cell: number; cells: Map<string, BuildableRow[]> };

const GRID_CELL_CM = 10_000; // 100 m
const gridCache = new WeakMap<SnapshotView, GridIndex>();

export function gridIndex(view: SnapshotView, cell = GRID_CELL_CM): GridIndex {
  const cached = gridCache.get(view);
  if (cached && cached.cell === cell) return cached;
  const cells = new Map<string, BuildableRow[]>();
  for (const b of view.buildables) {
    if (!MEMBER_CATEGORIES.has(b.category)) continue;
    const k = `${Math.floor(b.x / cell)},${Math.floor(b.y / cell)}`;
    const list = cells.get(k);
    if (list) list.push(b);
    else cells.set(k, [b]);
  }
  const index = { cell, cells };
  gridCache.set(view, index);
  return index;
}

/** Member buildables whose (x, y) falls in the bbox, from the grid. Unsorted. */
export function queryBbox(index: GridIndex, box: Bbox): BuildableRow[] {
  const out: BuildableRow[] = [];
  const x0 = Math.floor(box.minX / index.cell);
  const x1 = Math.floor(box.maxX / index.cell);
  const y0 = Math.floor(box.minY / index.cell);
  const y1 = Math.floor(box.maxY / index.cell);
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      for (const b of index.cells.get(`${x},${y}`) ?? []) {
        if (b.x >= box.minX && b.x <= box.maxX && b.y >= box.minY && b.y <= box.maxY) out.push(b);
      }
    }
  }
  return out;
}

export type MembershipOverrides = {
  /** Machine keys to add even when outside the polygon (only keys present in the snapshot). */
  include?: readonly string[];
  /** Machine keys to drop even when inside. Exclude wins over include. */
  exclude?: readonly string[];
};

/**
 * Keys of the production, extractor, generator, station and storage buildables inside a factory
 * polygon (spec §4), all floors included, after overrides. Sorted.
 */
export function membersOfPolygon(
  view: SnapshotView,
  polygon: readonly Point[],
  overrides: MembershipOverrides = {},
): string[] {
  const exclude = new Set(overrides.exclude ?? []);
  const keys = new Set<string>();
  if (polygon.length >= 3) {
    for (const b of queryBbox(gridIndex(view), bboxOf(polygon))) {
      if (pointInPolygon(b, polygon)) keys.add(b.key);
    }
  }
  for (const k of overrides.include ?? []) if (view.byKey.has(k)) keys.add(k);
  return [...keys].filter((k) => !exclude.has(k)).sort(cmp);
}
