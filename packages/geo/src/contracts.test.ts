import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CALIBRATION as cal,
  NotImplementedError,
  WIKI_WORLD_BOUNDS as b,
  fitAffine,
  imageCornersMercatorUnit,
  imageToWorld,
  mercatorUnitToWorld,
  parseCalibration,
  percentToWorld,
  worldToImage,
  worldToMercatorUnit,
  worldToPercent,
} from './index';

// Track 0 pins the conventions every track relies on. Track 1a owns the full test suite.

describe('Phase 2.1 geo contracts', () => {
  it('default calibration maps the wiki bounds onto the full image, +y down', () => {
    expect(worldToImage(cal, { x: b.minX, y: b.minY })).toEqual({ px: 0, py: 0 });
    const br = worldToImage(cal, { x: b.maxX, y: b.maxY });
    expect(br.px).toBeCloseTo(cal.imageWidth, 9);
    expect(br.py).toBeCloseTo(cal.imageHeight, 9);
  });

  it('image ↔ world and percent ↔ world invert each other', () => {
    const w = { x: 12_345, y: -67_890 };
    const back = imageToWorld(cal, worldToImage(cal, w));
    expect(back.x).toBeCloseTo(w.x, 6);
    expect(back.y).toBeCloseTo(w.y, 6);
    const pct = worldToPercent(cal, percentToWorld(cal, { x: 37.25, y: 81.5 }));
    expect(pct.x).toBeCloseTo(37.25, 9);
    expect(pct.y).toBeCloseTo(81.5, 9);
  });

  it('image corners sit centred in the mercator unit square and match the world transform', () => {
    const [tl, tr, brc, bl] = imageCornersMercatorUnit(cal);
    expect(tl).toEqual({ u: 0.25, v: 0.25 });
    expect(tr).toEqual({ u: 0.75, v: 0.25 });
    expect(brc).toEqual({ u: 0.75, v: 0.75 });
    expect(bl).toEqual({ u: 0.25, v: 0.75 });
    const m = worldToMercatorUnit(cal, { x: b.minX, y: b.minY });
    expect(m.u).toBeCloseTo(0.25, 12);
    expect(m.v).toBeCloseTo(0.25, 12);
    const w = mercatorUnitToWorld(cal, { u: 0.4, v: 0.6 });
    const again = worldToMercatorUnit(cal, w);
    expect(again.u).toBeCloseTo(0.4, 12);
    expect(again.v).toBeCloseTo(0.6, 12);
  });

  it('leaves fitAffine and parseCalibration to Track 1a', () => {
    expect(() => fitAffine([])).toThrow(NotImplementedError);
    expect(() => parseCalibration({})).toThrow(NotImplementedError);
  });
});
