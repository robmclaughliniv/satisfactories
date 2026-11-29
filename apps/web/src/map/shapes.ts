// Phase 2.2 §1: factory shapes on the map, without MapLibre or the DOM (unit-tested).
// Shapes are stored in world cm (decisions `factory.polygon`). On screen they go world →
// mercator unit (calibration) → lngLat, the same path the machine dots take, so a shape and the
// machines inside it stay together whatever the calibration.
import {
  mercatorUnitToWorld,
  worldToMercatorUnit,
  worldToPercent,
  type Calibration,
  type MercatorUnitPoint,
  type PercentPoint,
} from '@satisfactories/geo';
import { polygonSelfIntersects, type PointCm } from '@satisfactories/model';
import type { WorldPointCm } from '@satisfactories/snapshot-store';
import type { LngLatTuple, ToLngLat } from './geojson';

export type FromLngLat = (ll: { lng: number; lat: number }) => MercatorUnitPoint;

/** Stored precision: whole centimetres (a vertex is placed by hand; 1 cm is far below a click). */
const roundCm = (v: number) => Math.round(v);

/** A drawn ring (lngLat, closed or open) → world cm vertices, open, closing point dropped. */
export function ringToWorld(cal: Calibration, ring: readonly (readonly number[])[], fromLngLat: FromLngLat): WorldPointCm[] {
  const pts = ring.map(([lng, lat]) => {
    const w = mercatorUnitToWorld(cal, fromLngLat({ lng, lat }));
    return { x: roundCm(w.x), y: roundCm(w.y) };
  });
  if (pts.length > 1) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (a.x === b.x && a.y === b.y) pts.pop();
  }
  // Drop consecutive duplicates (a double-click can add one).
  return pts.filter((p, i) => i === 0 || p.x !== pts[i - 1].x || p.y !== pts[i - 1].y);
}

/** World cm vertices → a closed lngLat ring for GeoJSON. */
export function worldToRing(cal: Calibration, polygon: readonly WorldPointCm[], toLngLat: ToLngLat): LngLatTuple[] {
  const ring = polygon.map((p) => toLngLat(worldToMercatorUnit(cal, p)));
  if (ring.length > 0) ring.push(ring[0]);
  return ring;
}

/** Signed area in cm² (shoelace). */
export function polygonArea(polygon: readonly WorldPointCm[]): number {
  let a = 0;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i];
    const q = polygon[(i + 1) % polygon.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** Area-weighted centroid; the vertex mean when the area is ~0. */
export function polygonCentroid(polygon: readonly WorldPointCm[]): WorldPointCm {
  const a = polygonArea(polygon);
  if (Math.abs(a) < 1e-6) {
    const n = polygon.length || 1;
    return { x: polygon.reduce((s, p) => s + p.x, 0) / n, y: polygon.reduce((s, p) => s + p.y, 0) / n };
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i];
    const q = polygon[(i + 1) % polygon.length];
    const k = p.x * q.y - q.x * p.y;
    cx += (p.x + q.x) * k;
    cy += (p.y + q.y) * k;
  }
  return { x: cx / (6 * a), y: cy / (6 * a) };
}

/** Where "Move pin to shape center" puts the pin: the centroid as stored percent (D-P2a). */
export function centroidPercent(cal: Calibration, polygon: readonly WorldPointCm[]): PercentPoint {
  return worldToPercent(cal, polygonCentroid(polygon));
}

/** 1 m²: anything smaller is a slip of the mouse, not a factory. */
const MIN_AREA_CM2 = 100 * 100;

/** Why a shape can't be saved, in words for the toolbar, or null when it can. */
export function shapeProblem(polygon: readonly WorldPointCm[]): string | null {
  if (polygon.length < 3) return 'A shape needs at least 3 corners.';
  if (polygonSelfIntersects(polygon as PointCm[])) return 'The outline crosses itself. Move a corner so no edges cross.';
  if (Math.abs(polygonArea(polygon)) < MIN_AREA_CM2) return 'The shape is too small.';
  return null;
}

export type ShapeFeatureProps = { id: string; color: string; selected: boolean };

export type ShapeFeatureCollection = {
  type: 'FeatureCollection';
  features: {
    type: 'Feature';
    id: number;
    geometry: { type: 'Polygon'; coordinates: LngLatTuple[][] };
    properties: ShapeFeatureProps;
  }[];
};

/** The saved-shapes layer's data: one polygon per visible factory that has one. */
export function shapesGeoJSON(
  shapes: readonly { id: string; color: string; polygon: readonly WorldPointCm[] | null }[],
  cal: Calibration,
  toLngLat: ToLngLat,
  selectedId: string | null,
  hiddenId: string | null = null,
): ShapeFeatureCollection {
  const features: ShapeFeatureCollection['features'] = [];
  shapes.forEach((s, i) => {
    if (!s.polygon || s.polygon.length < 3 || s.id === hiddenId) return;
    features.push({
      type: 'Feature',
      id: i,
      geometry: { type: 'Polygon', coordinates: [worldToRing(cal, s.polygon, toLngLat)] },
      properties: { id: s.id, color: s.color, selected: s.id === selectedId },
    });
  });
  return { type: 'FeatureCollection', features };
}

/**
 * What the map's shape tool is doing. `token` changes whenever the tool restarts, so drawing a
 * second outline in a row (or reloading one for editing) starts fresh.
 */
export type ShapeTool =
  | { kind: 'idle' }
  | { kind: 'draw'; color: string; token: number }
  | {
      kind: 'edit';
      color: string;
      /** The outline to start from, world cm. */
      polygon: WorldPointCm[];
      /** The saved factory outline to hide while its copy is being edited. */
      hideFactoryId: string | null;
      token: number;
    };
