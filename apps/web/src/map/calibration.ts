import { BASE_MAP_IMAGE, DEFAULT_CALIBRATION, parseCalibration, type Calibration } from '@satisfactories/geo';

/**
 * The map image and the calibration every map feature goes through (spec §4).
 *
 * Track 2: the committed `packages/geo/calibration/map-<imageId>.json` for the image the app
 * ships wins. Until Rob commits one (made with `?debug=calibration`), the app uses the stub: the
 * wiki world bounds mapped onto the full image. Dropping the file in is the whole switch; nothing
 * else in the app names a calibration.
 */
export type CalibrationSource = 'committed' | 'default';

/** Committed calibration files, by path. Empty until one is committed. */
const committed = import.meta.glob<unknown>('../../../../packages/geo/calibration/map-*.json', {
  eager: true,
  import: 'default',
});

/**
 * Pick the calibration for `imageId` out of the committed files (path → parsed JSON). A file whose
 * name or `imageId` doesn't match the image is ignored; a malformed one throws, so a bad commit
 * fails the build's tests instead of quietly falling back.
 */
export function pickCalibration(
  files: Record<string, unknown>,
  imageId: string = BASE_MAP_IMAGE.imageId,
): { calibration: Calibration; source: CalibrationSource; file: string | null } {
  const name = `map-${imageId}.json`;
  for (const [path, json] of Object.entries(files)) {
    if (!path.endsWith(`/${name}`)) continue;
    const calibration = parseCalibration(json);
    if (calibration.imageId !== imageId) throw new Error(`${name} has imageId "${calibration.imageId}", expected "${imageId}"`);
    return { calibration, source: 'committed', file: name };
  }
  return { calibration: DEFAULT_CALIBRATION, source: 'default', file: null };
}

const picked = pickCalibration(committed);

export const MAP_CALIBRATION: Calibration = picked.calibration;
/** Whether the map runs on Rob's committed calibration or the wiki-bounds stub. */
export const MAP_CALIBRATION_SOURCE: CalibrationSource = picked.source;

/** Served from `public/assets`. Runtime CacheFirst in the service worker (vite.config.ts). */
export const MAP_IMAGE_URL = '/assets/map.jpg';
