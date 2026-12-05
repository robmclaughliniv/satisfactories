import config from './basemap-tiles.json';
import { MAX_REL_ZOOM, type UnitRect } from './camera';

/**
 * The hi-res base map: a tile pyramid drawn over the 2400 px `assets/map.jpg`, which stays the
 * first paint and the fallback (offline before the tiles are cached, or a tileset that isn't
 * uploaded yet). Only the tiles on screen load, and MapLibre shows the parent tile's pixels while a
 * sharper one arrives, so the map sharpens as you zoom.
 *
 * The pyramid is a picture of the same square frame as `map.jpg` (the in-game map's frame), just
 * sharper, so it sits on the image's corners and needs no calibration of its own: whatever
 * calibration places `map.jpg` places the tiles too.
 *
 * There are several base maps of that same frame (`basemap-tiles.json`), picked with the map's
 * "Base map" dropdown and remembered in this browser (Dec 2026 feedback: the relief art's heavy
 * shading and outlines were hard to read zoomed in, so the clean in-game map is the default):
 * - Game map: the in-game map at 8192 px, the same art as `map.jpg`, sharper.
 * - Terrain: a 32k biome-coloured ground map with soft shading and no contour lines.
 * - Relief: the in-game map upscaled to 32k with strong hill shading and outlines.
 *
 * How far the map zooms follows the art's real detail (`basemapMaxRelZoom`): 1000 % on the Game
 * map, 4000 % on Terrain and Relief, whose pyramids keep their full 32k.
 *
 * `basemap-tiles.json` is written by `pnpm map:tiles` (scripts/build-map-tiles.mjs). Adding or
 * swapping art is one run of that script with a new `--id`. Tiles are served from `/tiles/<id>/`,
 * never committed: the deploy workflow uploads each tileset the bucket doesn't have yet, and in dev
 * they live in `public/tiles/` (gitignored).
 */
export interface Tileset {
  id: string;
  /** Name in the Base map dropdown. */
  label: string;
  /** Deepest level: level L is 2^L × 2^L tiles of `tileSize` px. */
  levels: number;
  tileSize: number;
  /** Path of one tile under `/tiles/<id>/`, with `{z}`, `{x}`, `{y}`. */
  path: string;
  attribution: string;
  /**
   * Width of the source art in px. The pyramid can be deeper than the art (the 8192 px in-game map
   * is cut at 16384, upscaled), and that adds no detail, so the zoom cap goes by the smaller of the
   * two. Missing: the pyramid's own width.
   */
  sourcePx?: number;
  /** Ids this base map took over from (a rebuild at a new size), so an old pick still finds it. */
  replaces?: string[];
}

/** Px across a tileset's deepest level. */
export function pyramidPx(t: Tileset): number {
  return t.tileSize * 2 ** t.levels;
}

/**
 * Source px across the image per 1× of relative zoom at the cap: the 8192 px in-game map tops out at
 * 1000 % (about one source px per screen px on a laptop-sized map view), so sharper art scales from
 * there.
 */
const SOURCE_PX_PER_MAX_REL = 8192 / MAX_REL_ZOOM;
/** The deepest any base map goes: 4000 %, where a foundation is a few dozen px wide. */
export const BASEMAP_MAX_REL_ZOOM_CEILING = 40;

/**
 * How far the map zooms on this base map, in relative zoom (10 = 1000 %): its art's real detail, so
 * zooming further would only blur it, never less than 1000 % or more than 4000 %. Null (no pyramid
 * placed, so the 2400 px image alone) is 1000 %, as before base maps.
 */
export function basemapMaxRelZoom(t: Tileset | null): number {
  if (!t) return MAX_REL_ZOOM;
  const px = Math.min(t.sourcePx ?? pyramidPx(t), pyramidPx(t));
  return Math.max(MAX_REL_ZOOM, Math.min(BASEMAP_MAX_REL_ZOOM_CEILING, px / SOURCE_PX_PER_MAX_REL));
}

/** Every base map, in the order the dropdown lists them. */
export const BASEMAPS: readonly Tileset[] = config.tilesets;

/** The base map the map opens with when this browser hasn't picked one. */
export const DEFAULT_BASEMAP: Tileset = BASEMAPS.find((t) => t.id === config.default) ?? BASEMAPS[0];

/**
 * A base map by id, or by an id it replaced (picked before a rebuild); the default for an unknown id
 * (a tileset that was removed since it was picked).
 */
export function basemapById(id: string | null | undefined): Tileset {
  if (!id) return DEFAULT_BASEMAP;
  return BASEMAPS.find((t) => t.id === id) ?? BASEMAPS.find((t) => t.replaces?.includes(id)) ?? DEFAULT_BASEMAP;
}

const BASEMAP_KEY = 'satisfactories.basemap';
let sessionBasemap: string | null = null;

/** The base map this browser picked last (kept across reloads), or the default. */
export function getRememberedBasemap(): Tileset {
  let id = sessionBasemap;
  try {
    id = localStorage.getItem(BASEMAP_KEY) ?? id;
  } catch {
    // Storage blocked: the pick lasts for this session only.
  }
  return basemapById(id);
}

export function rememberBasemap(id: string): void {
  sessionBasemap = id;
  try {
    localStorage.setItem(BASEMAP_KEY, id);
  } catch {
    // Storage blocked: remembered for this session only.
  }
}

/** Where the pyramid sits in MapLibre's tile grid. */
export interface PyramidPlacement {
  /** MapLibre tile zoom of pyramid level 0 (level = tile zoom − this). */
  zoomOffset: number;
  /** First MapLibre tile zoom whose grid lines up with the image's edges. */
  minzoom: number;
  /** MapLibre tile zoom of the deepest level; MapLibre over-zooms past it. */
  maxzoom: number;
  /** The image's top-left corner in mercator units. */
  u0: number;
  v0: number;
}

const EPS = 1e-9;

/**
 * Fit the pyramid to MapLibre's XYZ grid. MapLibre tiles the mercator unit square: at tile zoom z
 * it is 2^z tiles across. The base image is a square of side 2^−k centred in that square
 * (`MERCATOR_EXTENT` 0.5 puts it on [0.25, 0.75]), so at tile zoom z it spans 2^(z−k) whole tiles
 * from a whole-tile offset once z is deep enough, and pyramid level z − k is exactly those tiles.
 *
 * Returns null when the image isn't a square whose side is a power of two in mercator units on a
 * matching grid (a non-square calibration): the map then shows `map.jpg` alone.
 */
export function placePyramid(rect: UnitRect, levels: number): PyramidPlacement | null {
  const side = rect.u1 - rect.u0;
  if (!(side > 0) || Math.abs(rect.v1 - rect.v0 - side) > EPS) return null;
  const k = -Math.log2(side);
  if (Math.abs(k - Math.round(k)) > EPS) return null;
  const zoomOffset = Math.round(k);
  for (let z = Math.max(0, zoomOffset); z <= 24; z++) {
    const n = 2 ** z;
    if (isWhole(rect.u0 * n) && isWhole(rect.v0 * n)) {
      return { zoomOffset, minzoom: z, maxzoom: zoomOffset + levels, u0: rect.u0, v0: rect.v0 };
    }
  }
  return null;
}

function isWhole(x: number): boolean {
  return Math.abs(x - Math.round(x)) < 1e-6;
}

/** A MapLibre tile (z, x, y) → the pyramid tile, or null outside the image or the pyramid. */
export function toPyramidTile(p: PyramidPlacement, z: number, x: number, y: number): { level: number; x: number; y: number } | null {
  const level = z - p.zoomOffset;
  if (z < p.minzoom || level < 0 || z > p.maxzoom) return null;
  const n = 2 ** z;
  const px = x - Math.round(p.u0 * n);
  const py = y - Math.round(p.v0 * n);
  const across = 2 ** level;
  if (px < 0 || py < 0 || px >= across || py >= across) return null;
  return { level, x: px, y: py };
}

/**
 * The URL template MapLibre is given. It isn't fetched as is: `rewriteTileRequest` (the map's
 * `transformRequest`) turns each one into the pyramid tile's real URL. Same origin, so an
 * unrewritten request is a harmless 404.
 */
export function maplibreTileTemplate(origin: string, tileset: Tileset = DEFAULT_BASEMAP): string {
  return `${origin}/tiles/${tileset.id}/_xyz/{z}/{x}/{y}`;
}

const XYZ = /\/tiles\/([^/]+)\/_xyz\/(\d+)\/(\d+)\/(\d+)$/;

/** The tileset id a MapLibre template URL is for, or null for any other URL. */
export function tileRequestTilesetId(url: string): string | null {
  return XYZ.exec(url)?.[1] ?? null;
}

/** Real URL of a pyramid tile. */
export function pyramidTileUrl(origin: string, t: { level: number; x: number; y: number }, tileset: Tileset = DEFAULT_BASEMAP): string {
  const path = tileset.path.replace('{z}', String(t.level)).replace('{x}', String(t.x)).replace('{y}', String(t.y));
  return `${origin}/tiles/${tileset.id}/${path}`;
}

/** `transformRequest` body: a MapLibre template URL → the pyramid tile URL. Anything else: null (leave it). */
export function rewriteTileRequest(url: string, p: PyramidPlacement, tileset: Tileset = DEFAULT_BASEMAP): string | null {
  const m = XYZ.exec(url);
  if (!m || m[1] !== tileset.id) return null;
  const tile = toPyramidTile(p, Number(m[2]), Number(m[3]), Number(m[4]));
  // Outside the image or pyramid: point at a level-0 tile name that can't exist, a quick 404.
  const origin = url.slice(0, m.index);
  if (!tile) return `${origin}/tiles/${tileset.id}/_none`;
  return pyramidTileUrl(origin, tile, tileset);
}

/**
 * MapLibre picks tile levels by CSS pixels, so on a 2× screen a 256 px tile is drawn at half its
 * sharpness. Declaring 128 px tiles makes it fetch one level deeper there.
 */
export function tileSizeForPixelRatio(dpr: number, tileset: Tileset = DEFAULT_BASEMAP): number {
  return dpr >= 1.5 ? tileset.tileSize / 2 : tileset.tileSize;
}

/** Levels kept for offline: small (85 tiles for 0–3) and enough for the whole map at fit. */
export const OFFLINE_LEVELS = 3;

/** Every tile URL of levels 0–`OFFLINE_LEVELS`, for warming the offline cache. */
export function offlineTileUrls(origin: string, tileset: Tileset = DEFAULT_BASEMAP): string[] {
  const urls: string[] = [];
  for (let level = 0; level <= Math.min(OFFLINE_LEVELS, tileset.levels); level++) {
    const n = 2 ** level;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) urls.push(pyramidTileUrl(origin, { level, x, y }, tileset));
  }
  return urls;
}
