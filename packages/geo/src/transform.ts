import type {
  Affine,
  AffineFit,
  Calibration,
  ControlPoint,
  ImagePoint,
  MercatorUnitPoint,
  PercentPoint,
  WorldPoint,
} from './types';

/**
 * Spec §4: the only place pixel ↔ world conversion happens. Everything else (pins, routes, the
 * machine layer, polygons later) goes through these functions with one `Calibration`.
 */

/** Thrown by the Track 0 stubs that Track 1a fills in. */
export class NotImplementedError extends Error {
  constructor(what: string) {
    super(`${what} is not implemented yet (Phase 2.1 Track 1a).`);
    this.name = 'NotImplementedError';
  }
}

export function worldToImage(cal: Calibration, p: WorldPoint): ImagePoint {
  const [a, b, c, d, e, f] = cal.affine;
  return { px: a * p.x + b * p.y + c, py: d * p.x + e * p.y + f };
}

export function imageToWorld(cal: Calibration, p: ImagePoint): WorldPoint {
  const [a, b, c, d, e, f] = cal.affine;
  const det = a * e - b * d;
  if (det === 0) throw new Error(`Calibration ${cal.imageId} has a singular affine`);
  const dx = p.px - c;
  const dy = p.py - f;
  return { x: (e * dx - b * dy) / det, y: (a * dy - d * dx) / det };
}

/** Legacy pin percent (of the image) → image px → world cm. */
export function percentToWorld(cal: Calibration, p: PercentPoint): WorldPoint {
  return imageToWorld(cal, { px: (p.x / 100) * cal.imageWidth, py: (p.y / 100) * cal.imageHeight });
}

/** World cm → image px → percent of the image. No rounding or clamping: callers do that (today's `movePin` rounds to 2 dp and clamps 2.5–97.5). */
export function worldToPercent(cal: Calibration, p: WorldPoint): PercentPoint {
  const i = worldToImage(cal, p);
  return { x: (i.px / cal.imageWidth) * 100, y: (i.py / cal.imageHeight) * 100 };
}

/**
 * Side of the square, in mercator units, that the image's longer edge spans. The image is
 * centred in the unit square, so it covers [0.25, 0.75] on its longer axis. Staying clear of the
 * square's edges keeps the map away from lng ±180 and the mercator latitude limit, where bounds
 * and wrapping behave badly.
 */
export const MERCATOR_EXTENT = 0.5;

/**
 * World cm → mercator unit, linear and aspect-preserving: world → image px through the
 * calibration, then the image is scaled uniformly into the centre of the unit square. Image corners
 * therefore land exactly on `imageCornersMercatorUnit(cal)`, so the raster and every world-placed
 * feature agree with no distortion.
 */
export function worldToMercatorUnit(cal: Calibration, p: WorldPoint): MercatorUnitPoint {
  return imageToMercatorUnit(cal, worldToImage(cal, p));
}

/** Inverse of `worldToMercatorUnit`. */
export function mercatorUnitToWorld(cal: Calibration, m: MercatorUnitPoint): WorldPoint {
  const s = mercatorScale(cal);
  return imageToWorld(cal, {
    px: (m.u - 0.5) / s + cal.imageWidth / 2,
    py: (m.v - 0.5) / s + cal.imageHeight / 2,
  });
}

/**
 * The image's four corners in mercator units, in the order a MapLibre `image` source wants
 * them: top-left, top-right, bottom-right, bottom-left.
 */
export function imageCornersMercatorUnit(
  cal: Calibration,
): [MercatorUnitPoint, MercatorUnitPoint, MercatorUnitPoint, MercatorUnitPoint] {
  const { imageWidth: w, imageHeight: h } = cal;
  return [
    imageToMercatorUnit(cal, { px: 0, py: 0 }),
    imageToMercatorUnit(cal, { px: w, py: 0 }),
    imageToMercatorUnit(cal, { px: w, py: h }),
    imageToMercatorUnit(cal, { px: 0, py: h }),
  ];
}

function mercatorScale(cal: Calibration): number {
  return MERCATOR_EXTENT / Math.max(cal.imageWidth, cal.imageHeight);
}

function imageToMercatorUnit(cal: Calibration, p: ImagePoint): MercatorUnitPoint {
  const s = mercatorScale(cal);
  return { u: 0.5 + (p.px - cal.imageWidth / 2) * s, v: 0.5 + (p.py - cal.imageHeight / 2) * s };
}

/**
 * Least-squares world → image affine from ≥ 3 control points that are not collinear. Throws on
 * fewer than 3 points or a degenerate set. Track 1a.
 */
export function fitAffine(points: readonly ControlPoint[]): AffineFit {
  void points;
  throw new NotImplementedError('fitAffine');
}

/**
 * Validate parsed JSON (a committed `map-<imageId>.json` or an exported one) and return it as a
 * `Calibration`. Throws with a readable message when a key is missing, has the wrong type, or the
 * affine is not invertible. Plain TS checks, no Zod. Track 1a.
 */
export function parseCalibration(json: unknown): Calibration {
  void json;
  throw new NotImplementedError('parseCalibration');
}

/** World → image affine that maps `bounds` onto the full image. `flipY` maps maxY to the top edge. */
export function affineFromBounds(
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  imageWidth: number,
  imageHeight: number,
  flipY: boolean,
): Affine {
  const a = imageWidth / (bounds.maxX - bounds.minX);
  const c = -bounds.minX * a;
  if (flipY) {
    const e = -imageHeight / (bounds.maxY - bounds.minY);
    return [a, 0, c, 0, e, -bounds.maxY * e];
  }
  const e = imageHeight / (bounds.maxY - bounds.minY);
  return [a, 0, c, 0, e, -bounds.minY * e];
}
