/**
 * Phase 2.1 Track 0 contracts. Only Track 0 changes these types; a parallel track that needs a
 * change stops and asks for one.
 */

/** A point in game world coordinates, in centimetres (the units the save file uses). */
export type WorldPoint = { x: number; y: number };

/** A point on the map image, in pixels. Origin is the image's top-left corner; `py` grows downward. */
export type ImagePoint = { px: number; py: number };

/**
 * A legacy factory pin: percent of the map image, 0–100 on each axis, origin top-left, `y` grows
 * downward. This is what the manual v10 model stores today (D-P2a: stays in storage as percent).
 */
export type PercentPoint = { x: number; y: number };

/**
 * A point in MapLibre's mercator unit square (`MercatorCoordinate` x, y): both 0–1, origin
 * top-left (north-west), `v` grows downward (south). The app turns it into a `LngLat` with
 * `new maplibregl.MercatorCoordinate(u, v).toLngLat()`; geo itself has no MapLibre dependency.
 */
export type MercatorUnitPoint = { u: number; v: number };

/**
 * World → image affine transform, `[a, b, c, d, e, f]`:
 *
 *     px = a·x + b·y + c
 *     py = d·x + e·y + f
 *
 * (row-major 2×3, world cm in, image px out). It must be invertible.
 */
export type Affine = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

/** One world ↔ image correspondence used to fit a calibration. `label` is free text for people. */
export type ControlPoint = { world: WorldPoint; image: ImagePoint; label: string };

/**
 * A calibration for one map image. This is also the committed JSON format, at
 * `packages/geo/calibration/map-<imageId>.json`, exactly these keys.
 */
export type Calibration = {
  /** Names the image this calibration belongs to. A new image means a new id and a new file. */
  imageId: string;
  /** Natural size of the image in pixels. */
  imageWidth: number;
  imageHeight: number;
  /** World → image. */
  affine: Affine;
  /** The points the affine was fitted from. Empty for the default (bounds-based) calibration. */
  controlPoints: ControlPoint[];
  /**
   * RMS distance in image px between each control point's image position and its world
   * position pushed through `affine`. `null` when there are no control points (not fitted).
   */
  residualPx: number | null;
};

/** What `fitAffine` returns. */
export type AffineFit = {
  affine: Affine;
  /** Per control point, in input order: image-px distance between the given and fitted position. */
  residualsPx: number[];
  /** RMS of `residualsPx` (this goes into `Calibration.residualPx`). */
  rmsPx: number;
  /** Largest of `residualsPx`. */
  maxPx: number;
};

/** Axis-aligned world box in cm. Same shape as `@satisfactories/snapshot-store`'s `BBox`. */
export type WorldBounds = { minX: number; maxX: number; minY: number; maxY: number };
