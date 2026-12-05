import { imageCornersMercatorUnit, type Calibration } from '@satisfactories/geo';

/**
 * The map camera, kept per world in memory (not persisted), as before MapLibre.
 *
 * `zoom` is relative to the zoom at which the whole image fits the viewport, so 1 is "fit" (100 %)
 * and 10 is 1000 %. The maximum depends on the base map (`basemapMaxRelZoom` in tiles.ts): 10 on the
 * in-game map, more on the sharper art. It survives a resize unchanged. `u`, `v` are the view centre in mercator
 * units (see `@satisfactories/geo`).
 */
export interface MapCamera {
  zoom: number;
  u: number;
  v: number;
}

export const MIN_REL_ZOOM = 1;
/**
 * 1000 %: close enough to tell neighbouring machines in a production line apart, and about where the
 * 8192 px in-game map runs out of detail. The default maximum, and the least any base map allows.
 */
export const MAX_REL_ZOOM = 10;
/**
 * The + and − buttons multiply or divide the relative zoom by this, so fit to 1000 % is seven
 * presses (fit to 400 % took seven fixed +0.45 steps before the range grew).
 */
export const ZOOM_STEP_FACTOR = 1.4;
/** MapLibre's world size at zoom 0, in CSS px. */
export const WORLD_TILE_PX = 512;

/** The image's extent in mercator units. */
export type UnitRect = { u0: number; v0: number; u1: number; v1: number };

export function imageUnitRect(cal: Calibration): UnitRect {
  const [tl, , br] = imageCornersMercatorUnit(cal);
  return { u0: tl.u, v0: tl.v, u1: br.u, v1: br.v };
}

/** MapLibre zoom at which the whole image fits a `viewW` × `viewH` viewport (relative zoom 1). */
export function fitZoom(rect: UnitRect, viewW: number, viewH: number): number {
  const w = Math.max(1, viewW);
  const h = Math.max(1, viewH);
  return Math.log2(Math.min(w / (rect.u1 - rect.u0), h / (rect.v1 - rect.v0)) / WORLD_TILE_PX);
}

export function relToZoom(rel: number, zFit: number): number {
  return zFit + Math.log2(rel);
}

export function zoomToRel(zoom: number, zFit: number): number {
  return Math.pow(2, zoom - zFit);
}

/** `rel` within 1× and `maxRel` (the base map's maximum, 10× by default). */
export function clampRel(rel: number, maxRel: number = MAX_REL_ZOOM): number {
  return Math.max(MIN_REL_ZOOM, Math.min(maxRel, rel));
}

/** The relative zoom after one + (`dir` 1) or − (`dir` −1) press from `rel`, within 1× and `maxRel`. */
export function stepRel(rel: number, dir: 1 | -1, maxRel: number = MAX_REL_ZOOM): number {
  return clampRel(dir > 0 ? rel * ZOOM_STEP_FACTOR : rel / ZOOM_STEP_FACTOR, maxRel);
}

/**
 * Today's camera rules in MapLibre terms: zoom stays within 1× and `maxRel` of fit, and on each axis the
 * image either covers the viewport (so its edges never come inside the view) or, when it is
 * smaller than the viewport on that axis, sits centred. This is what the old `clampPan` did.
 */
export function constrainView(
  rect: UnitRect,
  viewW: number,
  viewH: number,
  center: { u: number; v: number },
  zoom: number,
  maxRel: number = MAX_REL_ZOOM,
): { u: number; v: number; zoom: number } {
  const zFit = fitZoom(rect, viewW, viewH);
  const z = Math.max(zFit, Math.min(relToZoom(maxRel, zFit), zoom));
  const pxPerUnit = WORLD_TILE_PX * Math.pow(2, z);
  return {
    u: clampAxis(center.u, rect.u0, rect.u1, viewW / 2 / pxPerUnit),
    v: clampAxis(center.v, rect.v0, rect.v1, viewH / 2 / pxPerUnit),
    zoom: z,
  };
}

function clampAxis(c: number, lo: number, hi: number, half: number): number {
  // A tiny tolerance keeps float noise at exactly "fit" from flipping between the two branches.
  if (hi - lo <= 2 * half + 1e-12) return (lo + hi) / 2;
  return Math.max(lo + half, Math.min(hi - half, c));
}

/** The reset view: whole image, centred. */
export function defaultCamera(rect: UnitRect): MapCamera {
  return { zoom: 1, u: (rect.u0 + rect.u1) / 2, v: (rect.v0 + rect.v1) / 2 };
}
