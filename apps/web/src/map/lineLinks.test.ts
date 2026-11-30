import { DEFAULT_CALIBRATION, mercatorUnitToWorld, type MercatorUnitPoint } from '@satisfactories/geo';
import { describe, expect, it } from 'vitest';
import type { LngLatTuple } from './geojson';
import { lineLinksGeoJSON } from './lineLinks';

const cal = DEFAULT_CALIBRATION;
// Identity-ish projection: keep mercator units as "lngLat" so we can map back to world cm.
const toLngLat = (m: MercatorUnitPoint): LngLatTuple => [m.u, m.v];
const back = ([u, v]: LngLatTuple) => mercatorUnitToWorld(cal, { u, v });

describe('lineLinksGeoJSON', () => {
  it('draws a trimmed shaft and a chevron pointing downstream', () => {
    const fc = lineLinksGeoJSON([{ key: 'k1', from: { x: 0, y: 0 }, to: { x: 10_000, y: 0 }, status: 'confirmed', medium: 'belt' }], cal, toLngLat);
    expect(fc.features).toHaveLength(2);
    const [shaft, head] = fc.features;
    expect(shaft.properties).toEqual({ key: 'k1', status: 'confirmed', medium: 'belt', part: 'shaft' });
    const [s, e] = (shaft.geometry.coordinates as LngLatTuple[]).map(back);
    expect(s.x).toBeCloseTo(1200, 0);
    expect(e.x).toBeCloseTo(8800, 0);
    expect(head.properties.part).toBe('head');
    const arms = head.geometry.coordinates as LngLatTuple[][];
    for (const [armEnd, tip] of arms.map((a) => a.map(back))) {
      expect(tip.x).toBeCloseTo(5500, 0);
      // arms swept back (upstream) from the tip
      expect(armEnd.x).toBeLessThan(tip.x);
    }
    // one arm on each side
    const ys = arms.map((a) => back(a[0]).y);
    expect(Math.sign(ys[0])).toBe(-Math.sign(ys[1]));
  });

  it('skips links between lines on top of each other', () => {
    expect(lineLinksGeoJSON([{ key: 'k', from: { x: 0, y: 0 }, to: { x: 50, y: 50 }, status: 'suggested', medium: 'pipe' }], cal, toLngLat).features).toEqual([]);
  });
});
