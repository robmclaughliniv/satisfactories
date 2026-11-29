import { DEFAULT_CALIBRATION, type Calibration } from '@satisfactories/geo';

/**
 * The map image and the calibration every map feature goes through (spec §4). Track 1b ships the
 * stub: the wiki world bounds mapped onto the full image. Track 2 swaps in the committed
 * `@satisfactories/geo/calibration/map-base-2400.json` here and nowhere else.
 */
export const MAP_CALIBRATION: Calibration = DEFAULT_CALIBRATION;

/** Served from `public/assets`. Runtime CacheFirst in the service worker (vite.config.ts). */
export const MAP_IMAGE_URL = '/assets/map.jpg';
