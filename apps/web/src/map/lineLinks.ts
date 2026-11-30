// Phase 3 track 1b: arrows between confirmed lines on the map (belt and pipe links), without
// MapLibre or the DOM. One shaft from the source line's centroid to the target's, shortened at both
// ends so it doesn't sit on the dots, and a chevron at its middle pointing downstream. World cm →
// mercator unit → lngLat, the path the machine dots take. Line layers only (no symbols offline).
import { worldToMercatorUnit, type Calibration } from '@satisfactories/geo';
import type { WorldPointCm } from '@satisfactories/snapshot-store';
import type { LngLatTuple, ToLngLat } from './geojson';

export type LineLinkArrow = {
  key: string;
  from: WorldPointCm;
  to: WorldPointCm;
  status: 'suggested' | 'confirmed';
  medium: 'belt' | 'pipe';
};

type ArrowFeature = {
  type: 'Feature';
  geometry: { type: 'LineString'; coordinates: LngLatTuple[] } | { type: 'MultiLineString'; coordinates: LngLatTuple[][] };
  properties: { key: string; part: 'shaft' | 'head'; status: LineLinkArrow['status']; medium: LineLinkArrow['medium'] };
};
export type ArrowFeatureCollection = { type: 'FeatureCollection'; features: ArrowFeature[] };

/** Trim at each end, as a share of the length (capped in cm). */
const TRIM_SHARE = 0.12;
const TRIM_MAX_CM = 1500;
/** Chevron arm, as a share of the length (clamped in cm), and its half-angle. */
const HEAD_SHARE = 0.18;
const HEAD_MIN_CM = 300;
const HEAD_MAX_CM = 2500;
const HEAD_ANGLE = Math.PI / 7;
/** Shorter than this (two lines on top of each other) draws nothing. */
const MIN_LENGTH_CM = 200;

export function lineLinksGeoJSON(arrows: readonly LineLinkArrow[], cal: Calibration, toLngLat: ToLngLat): ArrowFeatureCollection {
  const ll = (p: WorldPointCm) => toLngLat(worldToMercatorUnit(cal, p));
  const features: ArrowFeature[] = [];
  for (const a of arrows) {
    const dx = a.to.x - a.from.x;
    const dy = a.to.y - a.from.y;
    const len = Math.hypot(dx, dy);
    if (len < MIN_LENGTH_CM) continue;
    const ux = dx / len;
    const uy = dy / len;
    const trim = Math.min(len * TRIM_SHARE, TRIM_MAX_CM);
    const start = { x: a.from.x + ux * trim, y: a.from.y + uy * trim };
    const end = { x: a.to.x - ux * trim, y: a.to.y - uy * trim };
    const props = { key: a.key, status: a.status, medium: a.medium };
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [ll(start), ll(end)] }, properties: { ...props, part: 'shaft' } });
    // chevron tip a little past the middle, arms swept back from it
    const tip = { x: a.from.x + dx * 0.55, y: a.from.y + dy * 0.55 };
    const arm = Math.min(Math.max(len * HEAD_SHARE, HEAD_MIN_CM), HEAD_MAX_CM, len * 0.4);
    const back = (sign: number) => {
      const c = Math.cos(Math.PI - sign * HEAD_ANGLE);
      const s = Math.sin(Math.PI - sign * HEAD_ANGLE);
      return { x: tip.x + (ux * c - uy * s) * arm, y: tip.y + (ux * s + uy * c) * arm };
    };
    features.push({
      type: 'Feature',
      geometry: { type: 'MultiLineString', coordinates: [[ll(back(1)), ll(tip)], [ll(back(-1)), ll(tip)]] },
      properties: { ...props, part: 'head' },
    });
  }
  return { type: 'FeatureCollection', features };
}
