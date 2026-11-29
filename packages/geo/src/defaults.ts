import { affineFromBounds } from './transform';
import type { Calibration, WorldBounds } from './types';

/** World bounds per the Satisfactory wiki (spec §4). Verify against in-game markers: community images include ocean margins. */
export const WIKI_WORLD_BOUNDS: WorldBounds = { minX: -324_600, maxX: 425_300, minY: -375_000, maxY: 375_000 };

/**
 * The map image the app ships today: `apps/web/public/assets/map.jpg`. Despite the extension it is
 * PNG data, 2400 × 2400 px (about 6.2 MB).
 */
export const BASE_MAP_IMAGE = { imageId: 'base-2400', width: 2400, height: 2400 } as const;

/**
 * Whether game +y points up the image. Unreal is left-handed with z up, so with +x east, +y is
 * south, which is also the image's down direction: no flip. This is an assumption until the
 * calibration tool (Track 1a) checks it against real markers; if it is wrong, flip it here and
 * nowhere else.
 */
export const DEFAULT_FLIP_Y = false;

/**
 * Stub calibration until Rob commits a fitted one: the wiki bounds mapped onto the full base image.
 * Track 2 swaps in `calibration/map-base-2400.json`.
 */
export const DEFAULT_CALIBRATION: Calibration = {
  imageId: BASE_MAP_IMAGE.imageId,
  imageWidth: BASE_MAP_IMAGE.width,
  imageHeight: BASE_MAP_IMAGE.height,
  affine: affineFromBounds(WIKI_WORLD_BOUNDS, BASE_MAP_IMAGE.width, BASE_MAP_IMAGE.height, DEFAULT_FLIP_Y),
  controlPoints: [],
  residualPx: null,
};
