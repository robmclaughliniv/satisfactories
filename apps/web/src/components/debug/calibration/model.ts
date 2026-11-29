// Pure helpers for the hidden calibration tool (`?debug=calibration`, Phase 2.1 Track 1a). No React.
import {
  BASE_MAP_IMAGE,
  DEFAULT_CALIBRATION,
  WIKI_WORLD_BOUNDS,
  affineFromBounds,
  fitAffine,
  worldToImage,
  type AffineFit,
  type Calibration,
  type ControlPoint,
  type ImagePoint,
  type WorldPoint,
} from '@satisfactories/geo';
import type { SnapshotStore } from '@satisfactories/snapshot-store';

/** The map image the app ships (spec: `base-2400`). */
export const MAP_IMAGE_URL = '/assets/map.jpg';

export type ObjectKind = 'marker' | 'node' | 'production' | 'extractor' | 'generator';

export const OBJECT_KINDS: { kind: ObjectKind; label: string; color: string; on: boolean }[] = [
  { kind: 'marker', label: 'Map markers', color: '#FF4FD8', on: true },
  { kind: 'node', label: 'Resource nodes', color: '#4FD1FF', on: true },
  { kind: 'production', label: 'Production', color: '#F5C542', on: true },
  { kind: 'extractor', label: 'Extractors', color: '#7CFF6B', on: false },
  { kind: 'generator', label: 'Generators', color: '#FF7A45', on: false },
];

/** One snapshot object the tool can draw and pick as a control point's world position. */
export type CalObject = {
  kind: ObjectKind;
  key: string;
  /** Short class / resource / marker name, shown in lists. */
  name: string;
  world: WorldPoint;
};

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------

type RawRow = Record<string, unknown>;

const num = (v: unknown) => (typeof v === 'number' ? v : Number(v));
const BUILDING_KINDS = new Set<string>(['production', 'extractor', 'generator']);

/** Turn snapshot rows into tool objects. Rows with non-finite coordinates are dropped. */
export function toObjects(tables: { resource_node?: RawRow[]; map_marker?: RawRow[]; buildable?: RawRow[] }): CalObject[] {
  const out: CalObject[] = [];
  const push = (o: CalObject) => {
    if (Number.isFinite(o.world.x) && Number.isFinite(o.world.y)) out.push(o);
  };
  for (const r of tables.map_marker ?? []) {
    push({ kind: 'marker', key: String(r.id), name: String(r.name || r.icon || 'marker'), world: { x: num(r.x), y: num(r.y) } });
  }
  for (const r of tables.resource_node ?? []) {
    push({
      kind: 'node',
      key: String(r.key),
      name: `${String(r.resource_short)} (${String(r.purity)})`,
      world: { x: num(r.x), y: num(r.y) },
    });
  }
  for (const r of tables.buildable ?? []) {
    const cat = String(r.category);
    if (!BUILDING_KINDS.has(cat)) continue;
    push({ kind: cat as ObjectKind, key: String(r.key), name: String(r.class_short), world: { x: num(r.x), y: num(r.y) } });
  }
  return out;
}

/** Every buildable's (x, y) is inside this box; `buildablesInBBox` needs one. */
const EVERYWHERE = { minX: -1e9, maxX: 1e9, minY: -1e9, maxY: 1e9 };

/**
 * Markers, resource nodes and production / extractor / generator buildings of a snapshot, without
 * pulling the big tables (edges, components) across the worker boundary. Dev builds use lean
 * `debugQuery` selects; production builds have no `debugQuery`, so they read just the two small
 * tables with `snapshotTableRows` and the buildings with the R*Tree `buildablesInBBox`.
 */
export async function loadObjects(store: SnapshotStore, snapshotId: string): Promise<CalObject[]> {
  if (import.meta.env.DEV) {
    const [markers, nodes, buildings] = await Promise.all([
      store.debugQuery('SELECT id, name, icon, x, y FROM map_marker WHERE snapshot_id = ?', [snapshotId]),
      store.debugQuery('SELECT key, resource_short, purity, x, y FROM resource_node WHERE snapshot_id = ?', [snapshotId]),
      store.debugQuery(
        "SELECT key, class_short, category, x, y FROM buildable WHERE snapshot_id = ? AND category IN ('production','extractor','generator')",
        [snapshotId],
      ),
    ]);
    return toObjects({ map_marker: markers, resource_node: nodes, buildable: buildings });
  }
  const [small, buildings] = await Promise.all([
    store.snapshotTableRows(snapshotId, ['resource_node', 'map_marker']) as Promise<Record<string, RawRow[]>>,
    store.buildablesInBBox(snapshotId, EVERYWHERE, ['production', 'extractor', 'generator']),
  ]);
  return toObjects({
    resource_node: small.resource_node,
    map_marker: small.map_marker,
    buildable: buildings as unknown as RawRow[],
  });
}

/** True when an image point lies on the image (control points must). */
export function onImage(cal: Pick<Calibration, 'imageWidth' | 'imageHeight'>, p: ImagePoint): boolean {
  return p.px >= 0 && p.py >= 0 && p.px <= cal.imageWidth && p.py <= cal.imageHeight;
}

// ---------------------------------------------------------------------------------------------
// Calibration state
// ---------------------------------------------------------------------------------------------

/** The bounds-based calibration, with or without the y flip the tool lets you try. */
export function boundsCalibration(flipY: boolean): Calibration {
  return {
    ...DEFAULT_CALIBRATION,
    affine: affineFromBounds(WIKI_WORLD_BOUNDS, BASE_MAP_IMAGE.width, BASE_MAP_IMAGE.height, flipY),
  };
}

export type Solved =
  | { state: 'default'; calibration: Calibration; reason: string }
  | { state: 'fitted'; calibration: Calibration; fit: AffineFit };

/** Fit when there are ≥ 3 usable points, else fall back to `base` (and say why). */
export function solve(points: readonly ControlPoint[], base: Calibration): Solved {
  if (points.length < 3) {
    return { state: 'default', calibration: base, reason: `${points.length} of 3 control points` };
  }
  try {
    const fit = fitAffine(points);
    return {
      state: 'fitted',
      fit,
      calibration: { ...base, affine: fit.affine, controlPoints: points.map(roundPoint), residualPx: round(fit.rmsPx, 3) },
    };
  } catch (err) {
    return { state: 'default', calibration: base, reason: (err as Error).message };
  }
}

const round = (v: number, dp: number) => Math.round(v * 10 ** dp) / 10 ** dp;

/** Control points are stored at 0.1 cm and 0.01 px: clicks are nowhere near that precise. */
export function roundPoint(p: ControlPoint): ControlPoint {
  return {
    world: { x: round(p.world.x, 1), y: round(p.world.y, 1) },
    image: { px: round(p.image.px, 2), py: round(p.image.py, 2) },
    label: p.label,
  };
}

/** The committed JSON: exactly the `Calibration` keys, in contract order, two-space indented. */
export function calibrationJson(cal: Calibration): string {
  const out: Calibration = {
    imageId: cal.imageId,
    imageWidth: cal.imageWidth,
    imageHeight: cal.imageHeight,
    affine: cal.affine,
    controlPoints: cal.controlPoints.map((p) => ({ world: p.world, image: p.image, label: p.label })),
    residualPx: cal.residualPx,
  };
  return `${JSON.stringify(out, null, 2)}\n`;
}

export const calibrationFileName = (cal: Calibration) => `map-${cal.imageId}.json`;

/** Share of objects whose transformed position falls outside the image (a quick sanity number). */
export function outsideShare(cal: Calibration, objects: readonly CalObject[]): number {
  if (objects.length === 0) return 0;
  let out = 0;
  for (const o of objects) {
    const p = worldToImage(cal, o.world);
    if (p.px < 0 || p.py < 0 || p.px > cal.imageWidth || p.py > cal.imageHeight) out++;
  }
  return out / objects.length;
}

// ---------------------------------------------------------------------------------------------
// View: image px ↔ canvas css px
// ---------------------------------------------------------------------------------------------

/** screen = image · s + (tx, ty) */
export type View = { s: number; tx: number; ty: number };

export const MAX_ZOOM_PX_PER_IMAGE_PX = 16;

/** Fit the whole image in a `w` × `h` box, centred. */
export function fitView(w: number, h: number, imageW: number, imageH: number): View {
  const s = Math.min(w / imageW, h / imageH);
  return { s, tx: (w - imageW * s) / 2, ty: (h - imageH * s) / 2 };
}

export function imageToScreen(v: View, p: ImagePoint): { x: number; y: number } {
  return { x: p.px * v.s + v.tx, y: p.py * v.s + v.ty };
}

export function screenToImage(v: View, x: number, y: number): ImagePoint {
  return { px: (x - v.tx) / v.s, py: (y - v.ty) / v.s };
}

/** Zoom by `factor` keeping the screen point (x, y) fixed, clamped to [minS, max]. */
export function zoomAt(v: View, x: number, y: number, factor: number, minS: number): View {
  const s = Math.min(MAX_ZOOM_PX_PER_IMAGE_PX, Math.max(minS, v.s * factor));
  const k = s / v.s;
  return { s, tx: x - (x - v.tx) * k, ty: y - (y - v.ty) * k };
}

/** Nearest visible object to the screen point, within `radius` css px. */
export function pickNearest(
  v: View,
  cal: Calibration,
  objects: readonly CalObject[],
  visible: ReadonlySet<ObjectKind>,
  x: number,
  y: number,
  radius: number,
): CalObject | null {
  let best: CalObject | null = null;
  let bestD = radius * radius;
  for (const o of objects) {
    if (!visible.has(o.kind)) continue;
    const s = imageToScreen(v, worldToImage(cal, o.world));
    const d = (s.x - x) ** 2 + (s.y - y) ** 2;
    if (d <= bestD) {
      bestD = d;
      best = o;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Session (per-browser convenience, so a reload does not lose clicks)
// ---------------------------------------------------------------------------------------------

const SESSION_KEY = 'satisfactories.debug.calibration.v1';

export type Session = { points: ControlPoint[]; flipY: boolean };

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (!Array.isArray(s.points)) return null;
    return { points: s.points, flipY: !!s.flipY };
  } catch {
    return null;
  }
}

export function saveSession(s: Session): void {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  } catch {
    // private mode / quota: the session just won't survive a reload
  }
}

/** A world's session name, with the start of its id when two worlds share a name; the id alone when it has none. */
export function worldLabel(saveIdentifier: string, names: Record<string, string>): string {
  const name = names[saveIdentifier];
  if (!name) return saveIdentifier;
  const shared = Object.entries(names).some(([id, n]) => n === name && id !== saveIdentifier);
  return shared ? `${name} · ${saveIdentifier.slice(0, 6)}` : name;
}

/**
 * Whether a world can be opened just to read its name. A Step 4 single-file world
 * (`/worlds/<id>.sqlite3`) is deleted by `open()`, so only current-layout manifests qualify.
 */
export function hasReadableName(path: string): boolean {
  return path.endsWith('/manifest.sqlite3');
}
