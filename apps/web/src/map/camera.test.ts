import { DEFAULT_CALIBRATION } from '@satisfactories/geo';
import { describe, expect, it } from 'vitest';
import {
  MAX_REL_ZOOM,
  WORLD_TILE_PX,
  ZOOM_STEP_FACTOR,
  clampRel,
  constrainView,
  defaultCamera,
  fitZoom,
  imageUnitRect,
  relToZoom,
  stepRel,
  zoomToRel,
} from './camera';

const rect = imageUnitRect(DEFAULT_CALIBRATION);

describe('imageUnitRect', () => {
  it('is the square image centred in the mercator square', () => {
    expect(rect.u0).toBeCloseTo(0.25, 12);
    expect(rect.v0).toBeCloseTo(0.25, 12);
    expect(rect.u1).toBeCloseTo(0.75, 12);
    expect(rect.v1).toBeCloseTo(0.75, 12);
  });
});

describe('fitZoom', () => {
  it('fits the image side to the shorter viewport side, like the old baseSize', () => {
    for (const [w, h] of [
      [890, 700],
      [400, 900],
      [1200, 1200],
    ]) {
      const z = fitZoom(rect, w, h);
      const sidePx = (rect.u1 - rect.u0) * WORLD_TILE_PX * Math.pow(2, z);
      expect(sidePx).toBeCloseTo(Math.min(w, h), 6);
    }
  });
});

describe('relative zoom', () => {
  it('converts both ways', () => {
    const zFit = fitZoom(rect, 890, 700);
    expect(relToZoom(1, zFit)).toBeCloseTo(zFit, 12);
    expect(relToZoom(4, zFit)).toBeCloseTo(zFit + 2, 12);
    expect(zoomToRel(relToZoom(2.44, zFit), zFit)).toBeCloseTo(2.44, 12);
  });

  it('clamps to 1–10×', () => {
    expect(MAX_REL_ZOOM).toBe(10);
    expect(clampRel(0.5)).toBe(1);
    expect(clampRel(12)).toBe(MAX_REL_ZOOM);
    expect(clampRel(9)).toBe(9);
    expect(clampRel(2)).toBe(2);
  });

  it('steps the + and − buttons by a factor, fit to 1000 % in seven presses', () => {
    let rel = 1;
    let presses = 0;
    while (rel < MAX_REL_ZOOM) {
      rel = stepRel(rel, 1);
      presses++;
    }
    expect(presses).toBe(7);
    expect(rel).toBe(MAX_REL_ZOOM);
    expect(stepRel(2, 1)).toBeCloseTo(2 * ZOOM_STEP_FACTOR, 12);
    expect(stepRel(2, -1)).toBeCloseTo(2 / ZOOM_STEP_FACTOR, 12);
    expect(stepRel(1.2, -1)).toBe(1);
  });

  it('takes a higher cap for sharper base maps: fit to 4000% in eleven presses', () => {
    expect(clampRel(30, 40)).toBe(30);
    expect(clampRel(55, 40)).toBe(40);
    expect(clampRel(30)).toBe(MAX_REL_ZOOM);
    let rel = 1;
    let presses = 0;
    while (rel < 40) {
      rel = stepRel(rel, 1, 40);
      presses++;
    }
    expect(presses).toBe(11);
    expect(rel).toBe(40);
    expect(stepRel(38, 1, 40)).toBe(40);
  });
});

describe('constrainView', () => {
  const w = 890;
  const h = 700;
  const zFit = fitZoom(rect, w, h);
  const centre = defaultCamera(rect);

  it('keeps zoom between fit and 10× fit', () => {
    expect(constrainView(rect, w, h, centre, zFit - 3).zoom).toBeCloseTo(zFit, 12);
    expect(constrainView(rect, w, h, centre, zFit + 5).zoom).toBeCloseTo(zFit + Math.log2(10), 12);
    expect(constrainView(rect, w, h, centre, zFit + 3).zoom).toBeCloseTo(zFit + 3, 12);
    expect(constrainView(rect, w, h, centre, zFit + 1).zoom).toBeCloseTo(zFit + 1, 12);
  });

  it('lets a base map with a higher cap zoom to 40× fit', () => {
    expect(constrainView(rect, w, h, centre, zFit + 5, 40).zoom).toBeCloseTo(zFit + 5, 12);
    expect(constrainView(rect, w, h, centre, zFit + 7, 40).zoom).toBeCloseTo(zFit + Math.log2(40), 12);
  });

  it('centres the image at fit, wherever the camera was', () => {
    const v = constrainView(rect, w, h, { u: 0.1, v: 0.9 }, zFit);
    expect(v.u).toBeCloseTo(0.5, 12);
    expect(v.v).toBeCloseTo(0.5, 12);
  });

  it('never lets an image edge come inside the view once zoomed past it', () => {
    const z = zFit + 1; // 2×
    const v = constrainView(rect, w, h, { u: 0, v: 1 }, z);
    const pxPerUnit = WORLD_TILE_PX * Math.pow(2, z);
    expect(v.u - w / 2 / pxPerUnit).toBeCloseTo(rect.u0, 12); // left edge flush with the view
    expect(v.v + h / 2 / pxPerUnit).toBeCloseTo(rect.v1, 12); // bottom edge flush with the view
  });

  it('leaves a camera that is already inside alone', () => {
    const z = zFit + 2;
    const v = constrainView(rect, w, h, { u: 0.52, v: 0.47 }, z);
    expect(v).toEqual({ u: 0.52, v: 0.47, zoom: z });
  });

  it('centres an axis where the image is narrower than the view (wide viewport at fit)', () => {
    const wide = constrainView(rect, 1600, 600, { u: 0.3, v: 0.5 }, fitZoom(rect, 1600, 600) + Math.log2(1.5));
    expect(wide.u).toBeCloseTo(0.5, 12);
  });
});
