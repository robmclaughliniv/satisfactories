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

/** Thrown by Track 0 stubs. Track 1a implemented them all; kept exported because it is part of the contract. */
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
 * fewer than 3 points or a degenerate set.
 *
 * The world points are centred and scaled to unit RMS radius before solving, so the normal
 * equations stay well conditioned with world values in the hundreds of thousands. With centred
 * inputs the translation decouples, leaving one 2×2 solve per image axis.
 */
export function fitAffine(points: readonly ControlPoint[]): AffineFit {
  if (points.length < 3) {
    throw new Error(`fitAffine needs at least 3 control points, got ${points.length}`);
  }
  points.forEach((p, i) => {
    const values = [p.world?.x, p.world?.y, p.image?.px, p.image?.py];
    if (!values.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      throw new Error(`Control point ${i + 1} (${p.label || 'no label'}) has a missing or non-finite coordinate`);
    }
  });

  const n = points.length;
  let mx = 0, my = 0, mpx = 0, mpy = 0;
  for (const p of points) {
    mx += p.world.x;
    my += p.world.y;
    mpx += p.image.px;
    mpy += p.image.py;
  }
  mx /= n;
  my /= n;
  mpx /= n;
  mpy /= n;

  let r2 = 0;
  for (const p of points) r2 += (p.world.x - mx) ** 2 + (p.world.y - my) ** 2;
  const s = Math.sqrt(r2 / n);
  if (!(s > 0)) throw new Error('fitAffine: every control point has the same world position');

  let sxx = 0, sxy = 0, syy = 0, sxp = 0, syp = 0, sxq = 0, syq = 0;
  for (const p of points) {
    const x = (p.world.x - mx) / s;
    const y = (p.world.y - my) / s;
    const u = p.image.px - mpx;
    const v = p.image.py - mpy;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
    sxp += x * u;
    syp += y * u;
    sxq += x * v;
    syq += y * v;
  }
  // 4·det / trace² is 1 for an evenly spread set and 0 for a collinear one, whatever the scale.
  const det = sxx * syy - sxy * sxy;
  const trace = sxx + syy;
  if (!(det > 0) || (4 * det) / (trace * trace) < 1e-10) {
    throw new Error('fitAffine: the control points are collinear in world space; spread them across the map');
  }

  const a = (sxp * syy - syp * sxy) / det / s;
  const b = (syp * sxx - sxp * sxy) / det / s;
  const d = (sxq * syy - syq * sxy) / det / s;
  const e = (syq * sxx - sxq * sxy) / det / s;
  const affine: Affine = [a, b, mpx - a * mx - b * my, d, e, mpy - d * mx - e * my];

  const linearDet = a * e - b * d;
  if (!Number.isFinite(linearDet) || Math.abs(linearDet) <= 1e-12 * (a * a + b * b + d * d + e * e)) {
    throw new Error('fitAffine: the fitted transform is singular; the image points are probably collinear');
  }

  const residualsPx = points.map((p) => {
    const px = a * p.world.x + b * p.world.y + affine[2];
    const py = d * p.world.x + e * p.world.y + affine[5];
    return Math.hypot(px - p.image.px, py - p.image.py);
  });
  const rmsPx = Math.sqrt(residualsPx.reduce((sum, r) => sum + r * r, 0) / n);
  const maxPx = Math.max(...residualsPx);
  return { affine, residualsPx, rmsPx, maxPx };
}

const CALIBRATION_KEYS = ['imageId', 'imageWidth', 'imageHeight', 'affine', 'controlPoints', 'residualPx'] as const;

/**
 * Validate parsed JSON (a committed `map-<imageId>.json` or an exported one) and return it as a
 * `Calibration`. Throws with a readable message when a key is missing, has the wrong type, an
 * unknown key is present, or the affine is not invertible. Plain TS checks, no Zod.
 */
export function parseCalibration(json: unknown): Calibration {
  const fail = (msg: string): never => {
    throw new Error(`Invalid calibration: ${msg}`);
  };
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const num = (v: unknown, where: string): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fail(`${where} must be a finite number`);

  if (!isObj(json)) return fail('expected a JSON object');
  for (const k of CALIBRATION_KEYS) if (!(k in json)) fail(`missing key "${k}"`);
  const extra = Object.keys(json).filter((k) => !(CALIBRATION_KEYS as readonly string[]).includes(k));
  if (extra.length > 0) fail(`unknown key${extra.length > 1 ? 's' : ''} ${extra.map((k) => `"${k}"`).join(', ')}`);

  const imageId = typeof json.imageId === 'string' && json.imageId.trim() !== '' ? json.imageId : fail('imageId must be a non-empty string');
  const imageWidth = num(json.imageWidth, 'imageWidth');
  const imageHeight = num(json.imageHeight, 'imageHeight');
  if (imageWidth <= 0 || imageHeight <= 0) fail('imageWidth and imageHeight must be positive');

  if (!Array.isArray(json.affine) || json.affine.length !== 6) fail('affine must be an array of 6 numbers [a, b, c, d, e, f]');
  const raw = json.affine as unknown[];
  const affine = raw.map((v, i) => num(v, `affine[${i}]`)) as unknown as Affine;
  const [a, b, , d, e] = affine;
  if (!(Math.abs(a * e - b * d) > 1e-12 * (a * a + b * b + d * d + e * e))) {
    fail('affine is singular (not invertible)');
  }

  if (!Array.isArray(json.controlPoints)) fail('controlPoints must be an array');
  const controlPoints = (json.controlPoints as unknown[]).map((cp, i): ControlPoint => {
    const where = `controlPoints[${i}]`;
    if (!isObj(cp)) return fail(`${where} must be an object`);
    if (!isObj(cp.world)) return fail(`${where}.world must be {x, y}`);
    if (!isObj(cp.image)) return fail(`${where}.image must be {px, py}`);
    if (typeof cp.label !== 'string') return fail(`${where}.label must be a string`);
    return {
      world: { x: num(cp.world.x, `${where}.world.x`), y: num(cp.world.y, `${where}.world.y`) },
      image: { px: num(cp.image.px, `${where}.image.px`), py: num(cp.image.py, `${where}.image.py`) },
      label: cp.label,
    };
  });

  const residualPx = json.residualPx === null ? null : num(json.residualPx, 'residualPx');
  if (residualPx !== null && residualPx < 0) fail('residualPx must be ≥ 0 or null');

  return { imageId, imageWidth, imageHeight, affine, controlPoints, residualPx };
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
