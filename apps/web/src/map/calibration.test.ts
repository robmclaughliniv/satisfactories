import { describe, expect, it } from 'vitest';
import { DEFAULT_CALIBRATION, affineFromBounds, type Calibration } from '@satisfactories/geo';
import { MAP_CALIBRATION, MAP_CALIBRATION_SOURCE, pickCalibration } from './calibration';

const fitted: Calibration = {
  ...DEFAULT_CALIBRATION,
  affine: affineFromBounds({ minX: -320_000, maxX: 420_000, minY: -370_000, maxY: 370_000 }, 2400, 2400, false),
  controlPoints: [
    { world: { x: 0, y: 0 }, image: { px: 1200, py: 1200 }, label: 'a' },
    { world: { x: 100_000, y: 0 }, image: { px: 1524, py: 1200 }, label: 'b' },
    { world: { x: 0, y: 100_000 }, image: { px: 1200, py: 1524 }, label: 'c' },
  ],
  residualPx: 1.4,
};

describe('pickCalibration', () => {
  it('falls back to the wiki-bounds stub when nothing is committed', () => {
    const p = pickCalibration({});
    expect(p.source).toBe('default');
    expect(p.calibration).toBe(DEFAULT_CALIBRATION);
  });

  it('uses the committed file for the shipped image', () => {
    const p = pickCalibration({ '../../../../packages/geo/calibration/map-base-2400.json': JSON.parse(JSON.stringify(fitted)) });
    expect(p.source).toBe('committed');
    expect(p.file).toBe('map-base-2400.json');
    expect(p.calibration.affine).toEqual(fitted.affine);
    expect(p.calibration.residualPx).toBe(1.4);
  });

  it('ignores a calibration for another image', () => {
    const p = pickCalibration({ '/x/map-base-4800.json': { ...fitted, imageId: 'base-4800' } });
    expect(p.source).toBe('default');
  });

  it('refuses a malformed or mismatched committed file instead of falling back quietly', () => {
    expect(() => pickCalibration({ '/x/map-base-2400.json': { ...fitted, affine: [1, 2, 3] } })).toThrow(/affine/);
    expect(() => pickCalibration({ '/x/map-base-2400.json': { ...fitted, imageId: 'other' } })).toThrow(/imageId/);
  });

  it('the app picks up whatever is committed in packages/geo/calibration (valid, or the stub)', () => {
    expect(['committed', 'default']).toContain(MAP_CALIBRATION_SOURCE);
    expect(MAP_CALIBRATION.imageId).toBe('base-2400');
  });
});
