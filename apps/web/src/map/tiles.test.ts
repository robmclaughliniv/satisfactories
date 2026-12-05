import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALIBRATION } from '@satisfactories/geo';
import { imageUnitRect } from './camera';
import {
  BASEMAPS,
  BASEMAP_MAX_REL_ZOOM_CEILING,
  DEFAULT_BASEMAP,
  basemapById,
  basemapMaxRelZoom,
  getRememberedBasemap,
  pyramidPx,
  rememberBasemap,
  tileRequestTilesetId,
  offlineTileUrls,
  placePyramid,
  rewriteTileRequest,
  tileSizeForPixelRatio,
  toPyramidTile,
  type Tileset,
} from './tiles';

const TS: Tileset = { id: 'test-1024', label: 'Test', levels: 2, tileSize: 256, path: '{z}/{y}/{x}.webp', attribution: '' };
const ORIGIN = 'https://example.test';

describe('placePyramid', () => {
  it('fits the shipped square image: level 0 at tile zoom 1, grid-aligned from zoom 2', () => {
    const p = placePyramid(imageUnitRect(DEFAULT_CALIBRATION), 6);
    expect(p).toMatchObject({ zoomOffset: 1, minzoom: 2, maxzoom: 7 });
  });

  it('refuses a non-square or non-power-of-two image', () => {
    expect(placePyramid({ u0: 0.25, v0: 0.3, u1: 0.75, v1: 0.7 }, 6)).toBeNull();
    expect(placePyramid({ u0: 0.2, v0: 0.2, u1: 0.8, v1: 0.8 }, 6)).toBeNull();
  });
});

describe('toPyramidTile', () => {
  const p = placePyramid({ u0: 0.25, v0: 0.25, u1: 0.75, v1: 0.75 }, 2)!;

  it('maps the image corners at each zoom', () => {
    // Zoom 2: 4 tiles across the world; the image covers tiles 1–2 on each axis = level 1 (2 × 2).
    expect(toPyramidTile(p, 2, 1, 1)).toEqual({ level: 1, x: 0, y: 0 });
    expect(toPyramidTile(p, 2, 2, 2)).toEqual({ level: 1, x: 1, y: 1 });
    expect(toPyramidTile(p, 3, 2, 2)).toEqual({ level: 2, x: 0, y: 0 });
    expect(toPyramidTile(p, 3, 5, 4)).toEqual({ level: 2, x: 3, y: 2 });
  });

  it('is null outside the image or past the deepest level', () => {
    expect(toPyramidTile(p, 2, 0, 1)).toBeNull();
    expect(toPyramidTile(p, 2, 3, 1)).toBeNull();
    expect(toPyramidTile(p, 1, 0, 0)).toBeNull();
    expect(toPyramidTile(p, 4, 4, 4)).toBeNull();
  });
});

describe('rewriteTileRequest', () => {
  const p = placePyramid({ u0: 0.25, v0: 0.25, u1: 0.75, v1: 0.75 }, 2)!;

  it('rewrites the template URL to the pyramid file', () => {
    expect(rewriteTileRequest(`${ORIGIN}/tiles/test-1024/_xyz/3/5/4`, p, TS)).toBe(`${ORIGIN}/tiles/test-1024/2/2/3.webp`);
  });

  it('leaves other URLs and other tilesets alone', () => {
    expect(rewriteTileRequest(`${ORIGIN}/assets/map.jpg`, p, TS)).toBeNull();
    expect(rewriteTileRequest(`${ORIGIN}/tiles/other/_xyz/3/5/4`, p, TS)).toBeNull();
  });

  it('sends tiles outside the image to a missing file', () => {
    expect(rewriteTileRequest(`${ORIGIN}/tiles/test-1024/_xyz/3/0/0`, p, TS)).toBe(`${ORIGIN}/tiles/test-1024/_none`);
  });
});

describe('tileset', () => {
  it('asks for a level deeper on 2× screens', () => {
    expect(tileSizeForPixelRatio(1, TS)).toBe(256);
    expect(tileSizeForPixelRatio(2, TS)).toBe(128);
  });

  it('lists levels 0–3 for offline', () => {
    const urls = offlineTileUrls(ORIGIN, { ...TS, levels: 6 });
    expect(urls).toHaveLength(1 + 4 + 16 + 64);
    expect(urls[0]).toBe(`${ORIGIN}/tiles/test-1024/0/0/0.webp`);
    expect(urls.at(-1)).toBe(`${ORIGIN}/tiles/test-1024/3/7/7.webp`);
  });

  it('ships base maps whose ids are safe in a URL and deep enough for 1000% zoom', () => {
    expect(BASEMAPS.length).toBeGreaterThanOrEqual(2);
    expect(new Set(BASEMAPS.map((t) => t.id)).size).toBe(BASEMAPS.length);
    for (const t of BASEMAPS) {
      expect(t.id).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
      expect(t.label).not.toBe('');
      expect(t.levels).toBeGreaterThanOrEqual(6);
      expect(t.attribution).toMatch(/Coffee Stain/);
    }
  });

  it('opens on the clean in-game map, not the relief art', () => {
    expect(DEFAULT_BASEMAP.id).toBe('game-16384');
    expect(BASEMAPS.map((t) => t.label)).toEqual(['Game map', 'Terrain', 'Relief']);
  });
});

describe('base map choice', () => {
  it('falls back to the default for an unknown id', () => {
    expect(basemapById('relief-32768').label).toBe('Relief');
    expect(basemapById('gone-1')).toBe(DEFAULT_BASEMAP);
    expect(basemapById(null)).toBe(DEFAULT_BASEMAP);
  });

  it('finds a base map by the id it replaced, so a pick from before the 32k rebuild still holds', () => {
    expect(basemapById('terrain-16384').id).toBe('terrain-32768');
    expect(basemapById('relief-16384').id).toBe('relief-32768');
  });

  afterEach(() => vi.unstubAllGlobals());

  it('remembers the pick across reloads', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    expect(getRememberedBasemap()).toBe(DEFAULT_BASEMAP);
    rememberBasemap('terrain-32768');
    expect(localStorage.getItem('satisfactories.basemap')).toBe('terrain-32768');
    expect(getRememberedBasemap().id).toBe('terrain-32768');
    // Picked before the rebuild: the same art, at its new id.
    store.set('satisfactories.basemap', 'terrain-16384');
    expect(getRememberedBasemap().id).toBe('terrain-32768');
  });

  it('still remembers the pick for the session when storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    rememberBasemap('relief-32768');
    expect(getRememberedBasemap().id).toBe('relief-32768');
  });

  it('reads the tileset id from a MapLibre template URL', () => {
    expect(tileRequestTilesetId(`${ORIGIN}/tiles/terrain-32768/_xyz/3/5/4`)).toBe('terrain-32768');
    expect(tileRequestTilesetId(`${ORIGIN}/assets/map.jpg`)).toBeNull();
  });
});

describe('zoom cap per base map', () => {
  it('follows the art: 1000% on the 8192 px in-game map, 4000% on the 32k terrain and relief', () => {
    expect(basemapMaxRelZoom(basemapById('game-16384'))).toBe(10);
    expect(basemapMaxRelZoom(basemapById('terrain-32768'))).toBe(40);
    expect(basemapMaxRelZoom(basemapById('relief-32768'))).toBe(40);
  });

  it('goes by the source art when the pyramid is deeper (upscaled), and by the pyramid when it is shallower', () => {
    const t = { ...TS, levels: 7 };
    expect(pyramidPx(t)).toBe(32768);
    expect(basemapMaxRelZoom({ ...t, sourcePx: 16384 })).toBe(20);
    expect(basemapMaxRelZoom({ ...t, levels: 6, sourcePx: 32768 })).toBe(20);
    expect(basemapMaxRelZoom(t)).toBe(40);
  });

  it('never drops below 1000% or past 4000%', () => {
    expect(basemapMaxRelZoom(null)).toBe(10);
    expect(basemapMaxRelZoom({ ...TS, sourcePx: 1024 })).toBe(10);
    expect(basemapMaxRelZoom({ ...TS, levels: 9 })).toBe(BASEMAP_MAX_REL_ZOOM_CEILING);
  });

  it('keeps every shipped pyramid deep enough to show its art up to the 4000% ceiling', () => {
    for (const t of BASEMAPS) expect(pyramidPx(t)).toBeGreaterThanOrEqual(Math.min(t.sourcePx ?? 0, 32768));
  });
});
