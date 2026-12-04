import { describe, expect, it } from 'vitest';
import { DEFAULT_CALIBRATION } from '@satisfactories/geo';
import { imageUnitRect } from './camera';
import {
  BASEMAP_TILESET,
  offlineTileUrls,
  placePyramid,
  rewriteTileRequest,
  tileSizeForPixelRatio,
  toPyramidTile,
  type Tileset,
} from './tiles';

const TS: Tileset = { id: 'test-1024', levels: 2, tileSize: 256, path: '{z}/{y}/{x}.webp', attribution: '' };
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

  it('ships a tileset whose id is safe in a URL and deep enough for 1000% zoom', () => {
    expect(BASEMAP_TILESET.id).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
    expect(BASEMAP_TILESET.levels).toBeGreaterThanOrEqual(6);
    expect(BASEMAP_TILESET.attribution).toMatch(/Coffee Stain/);
  });
});
