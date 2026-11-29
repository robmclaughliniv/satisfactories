import {
  mercatorUnitToWorld,
  percentToWorld,
  worldToMercatorUnit,
  worldToPercent,
  type Calibration,
  type MercatorUnitPoint,
  type PercentPoint,
} from '@satisfactories/geo';

/**
 * Pure GeoJSON builders for the map shell (pins and routes). The `toLngLat` call is MapLibre's
 * (`new MercatorCoordinate(u, v).toLngLat()`) and is passed in, so this module has no MapLibre
 * dependency and runs in unit tests.
 *
 * D-P2a: pins stay stored as percent of the image. Everything here converts percent → world (cm)
 * → mercator unit at render time through the one calibration, and back on a drag.
 */

export type LngLatTuple = [number, number];
export type ToLngLat = (m: MercatorUnitPoint) => LngLatTuple;

/** The fields of a factory that the map draws. */
export type PinSource = { id: string; x: number; y: number; color: string };
/** The fields of a map connection that the map draws. */
export type RouteSource = { key: string; a: string; b: string };

export type RouteFeature = {
  type: 'Feature';
  id: number;
  properties: { key: string; color: string };
  geometry: { type: 'LineString'; coordinates: LngLatTuple[] };
};
export type RouteCollection = { type: 'FeatureCollection'; features: RouteFeature[] };

/** Drag clamp, in stored percent. Same semantics as before: the pin stays 2.5–97.5 % into the image on each axis. */
export const PIN_CLAMP_MIN = 2.5;
export const PIN_CLAMP_MAX = 97.5;

/** Old routes bow sideways by this fraction of their length (the SVG quadratic's control point). */
const ROUTE_BOW = 0.12;
/** Points per route curve. The old SVG drew an exact quadratic; 24 segments is visually identical at 4×. */
export const ROUTE_SAMPLES = 24;

export function percentToMercatorUnit(cal: Calibration, p: PercentPoint): MercatorUnitPoint {
  return worldToMercatorUnit(cal, percentToWorld(cal, p));
}

export function mercatorUnitToPercent(cal: Calibration, m: MercatorUnitPoint): PercentPoint {
  return worldToPercent(cal, mercatorUnitToWorld(cal, m));
}

export function percentToLngLat(cal: Calibration, p: PercentPoint, toLngLat: ToLngLat): LngLatTuple {
  return toLngLat(percentToMercatorUnit(cal, p));
}

/**
 * Clamp a dragged pin to the image box. Done in percent because that is what is stored (D-P2a);
 * with an affine calibration this is exactly the world-space box `percentToWorld` maps 2.5–97.5 onto.
 */
export function clampPinPercent(p: PercentPoint): PercentPoint {
  return {
    x: Math.max(PIN_CLAMP_MIN, Math.min(PIN_CLAMP_MAX, p.x)),
    y: Math.max(PIN_CLAMP_MIN, Math.min(PIN_CLAMP_MAX, p.y)),
  };
}

/**
 * The old route curve, in percent: a quadratic from a to b whose control point sits off the
 * midpoint by 12 % of the span, rotated a quarter turn (`cx = mx − dy·0.12`, `cy = my + dx·0.12`).
 * Percent → world is affine, so sampling in percent and converting each point keeps the shape.
 */
export function routeCurvePercent(a: PercentPoint, b: PercentPoint, samples = ROUTE_SAMPLES): PercentPoint[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const cx = (a.x + b.x) / 2 - dy * ROUTE_BOW;
  const cy = (a.y + b.y) / 2 + dx * ROUTE_BOW;
  const out: PercentPoint[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const s = 1 - t;
    out.push({ x: s * s * a.x + 2 * s * t * cx + t * t * b.x, y: s * s * a.y + 2 * s * t * cy + t * t * b.y });
  }
  return out;
}

/**
 * Route lines. Colour is the source factory's, as before. Connections whose factories are not in
 * `facById` are skipped (the old SVG did the same). `overrides` moves a pin for the duration of a
 * drag so its routes follow it without a store write.
 */
export function buildRouteFeatures(
  connections: readonly RouteSource[],
  facById: Readonly<Record<string, PinSource>>,
  cal: Calibration,
  toLngLat: ToLngLat,
  overrides?: Readonly<Record<string, PercentPoint>>,
): RouteCollection {
  const features: RouteFeature[] = [];
  connections.forEach((c) => {
    const fa = facById[c.a];
    const fb = facById[c.b];
    if (!fa || !fb) return;
    const a = overrides?.[fa.id] ?? fa;
    const b = overrides?.[fb.id] ?? fb;
    features.push({
      type: 'Feature',
      id: features.length,
      properties: { key: c.key, color: fa.color },
      geometry: {
        type: 'LineString',
        coordinates: routeCurvePercent(a, b).map((p) => percentToLngLat(cal, p, toLngLat)),
      },
    });
  });
  return { type: 'FeatureCollection', features };
}

/**
 * Dash steps for the animated flow line, MapLibre `line-dasharray` style (units of line width).
 * Step `i` is the `dash gap` pattern shifted forward by `i / steps` of a period, so cycling the steps
 * moves the dashes from a to b like the old `stroke-dashoffset` animation.
 */
export function flowDashSteps(dash: number, gap: number, steps: number): number[][] {
  const period = dash + gap;
  const out: number[][] = [];
  for (let i = 0; i < steps; i++) {
    const s = (i / steps) * period;
    if (s < gap) out.push(s === 0 ? [dash, gap] : [0, s, dash, gap - s]);
    else {
      const r = s - gap;
      out.push([r, gap, dash - r]);
    }
  }
  return out;
}
