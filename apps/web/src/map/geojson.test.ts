import { DEFAULT_CALIBRATION, type MercatorUnitPoint } from '@satisfactories/geo';
import { describe, expect, it } from 'vitest';
import {
  PIN_CLAMP_MAX,
  PIN_CLAMP_MIN,
  ROUTE_SAMPLES,
  buildRouteFeatures,
  clampPinPercent,
  flowDashSteps,
  mercatorUnitToPercent,
  percentToLngLat,
  percentToMercatorUnit,
  routeCurvePercent,
  type LngLatTuple,
  type PinSource,
} from './geojson';

const cal = DEFAULT_CALIBRATION;

// MapLibre's `MercatorCoordinate.toLngLat`, written out so these tests need no MapLibre (or WebGL).
const toLngLat = (m: MercatorUnitPoint): LngLatTuple => [
  m.u * 360 - 180,
  (360 / Math.PI) * Math.atan(Math.exp(((180 - m.v * 360) * Math.PI) / 180)) - 90,
];

// The sample world's six pin positions (fixtures: northern-stretch); colours are arbitrary.
const pins: PinSource[] = [
  { id: 'cygnus', x: 27, y: 31, color: '#F28C38' },
  { id: 'polaris', x: 19, y: 56, color: '#5FBF7F' },
  { id: 'vulcan', x: 49, y: 51, color: '#E2553D' },
  { id: 'aurum', x: 71, y: 23, color: '#E8C24A' },
  { id: 'atlas', x: 67, y: 47, color: '#4FB3D1' },
  { id: 'meridian', x: 47, y: 70, color: '#9B7FD4' },
];
const facById = Object.fromEntries(pins.map((p) => [p.id, p]));

describe('percent ↔ mercator unit (D-P2a: stored percent, converted at render)', () => {
  it('maps the image corners onto the image extent', () => {
    // The default image is square, so it covers [0.25, 0.75] on both axes.
    const tl = percentToMercatorUnit(cal, { x: 0, y: 0 });
    const br = percentToMercatorUnit(cal, { x: 100, y: 100 });
    expect(tl.u).toBeCloseTo(0.25, 12);
    expect(tl.v).toBeCloseTo(0.25, 12);
    expect(br.u).toBeCloseTo(0.75, 12);
    expect(br.v).toBeCloseTo(0.75, 12);
  });

  it('is linear in percent, like the old CSS left/top', () => {
    for (const p of pins) {
      const m = percentToMercatorUnit(cal, p);
      expect(m.u).toBeCloseTo(0.25 + (p.x / 100) * 0.5, 12);
      expect(m.v).toBeCloseTo(0.25 + (p.y / 100) * 0.5, 12);
    }
  });

  it('round-trips every sample pin', () => {
    for (const p of pins) {
      const back = mercatorUnitToPercent(cal, percentToMercatorUnit(cal, p));
      expect(back.x).toBeCloseTo(p.x, 9);
      expect(back.y).toBeCloseTo(p.y, 9);
    }
  });

  it('puts the image centre at lng/lat 0, 0 and keeps north up', () => {
    const [lng, lat] = percentToLngLat(cal, { x: 50, y: 50 }, toLngLat);
    expect(lng).toBeCloseTo(0, 9);
    expect(lat).toBeCloseTo(0, 9);
    const [, latTop] = percentToLngLat(cal, { x: 50, y: 10 }, toLngLat);
    expect(latTop).toBeGreaterThan(0);
  });
});

describe('clampPinPercent', () => {
  it('keeps a dragged pin 2.5–97.5 % into the image, as before', () => {
    expect(clampPinPercent({ x: -10, y: 120 })).toEqual({ x: PIN_CLAMP_MIN, y: PIN_CLAMP_MAX });
    expect(clampPinPercent({ x: 50, y: 2 })).toEqual({ x: 50, y: 2.5 });
    expect(clampPinPercent({ x: 33.3, y: 66.6 })).toEqual({ x: 33.3, y: 66.6 });
  });
});

describe('routeCurvePercent', () => {
  it('starts and ends on the two pins', () => {
    const a = { x: 10, y: 20 };
    const b = { x: 70, y: 40 };
    const pts = routeCurvePercent(a, b);
    expect(pts).toHaveLength(ROUTE_SAMPLES + 1);
    expect(pts[0]).toEqual(a);
    expect(pts[pts.length - 1].x).toBeCloseTo(b.x, 12);
    expect(pts[pts.length - 1].y).toBeCloseTo(b.y, 12);
  });

  it('bows like the old SVG quadratic (control point off the midpoint by 12 % of the span)', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 100, y: 0 };
    // Control point (50, 12); the quadratic's midpoint is halfway between chord midpoint and control point.
    const mid = routeCurvePercent(a, b, 2)[1];
    expect(mid.x).toBeCloseTo(50, 12);
    expect(mid.y).toBeCloseTo(6, 12);
  });
});

describe('buildRouteFeatures', () => {
  const connections = [
    { key: 'cygnus>vulcan', a: 'cygnus', b: 'vulcan' },
    { key: 'gone>vulcan', a: 'gone', b: 'vulcan' },
    { key: 'aurum>polaris', a: 'aurum', b: 'polaris' },
  ];

  it('builds one LineString per connection between known factories, coloured by the source', () => {
    const fc = buildRouteFeatures(connections, facById, cal, toLngLat);
    expect(fc.type).toBe('FeatureCollection');
    expect(fc.features.map((f) => f.properties)).toEqual([
      { key: 'cygnus>vulcan', color: '#F28C38' },
      { key: 'aurum>polaris', color: '#E8C24A' },
    ]);
    expect(fc.features.map((f) => f.id)).toEqual([0, 1]);
    for (const f of fc.features) {
      expect(f.geometry.type).toBe('LineString');
      expect(f.geometry.coordinates).toHaveLength(ROUTE_SAMPLES + 1);
    }
  });

  it('ends each line exactly on its pins', () => {
    const [f] = buildRouteFeatures(connections, facById, cal, toLngLat).features;
    const first = f.geometry.coordinates[0];
    const last = f.geometry.coordinates[f.geometry.coordinates.length - 1];
    const ea = percentToLngLat(cal, facById.cygnus, toLngLat);
    const eb = percentToLngLat(cal, facById.vulcan, toLngLat);
    expect(first[0]).toBeCloseTo(ea[0], 9);
    expect(first[1]).toBeCloseTo(ea[1], 9);
    expect(last[0]).toBeCloseTo(eb[0], 9);
    expect(last[1]).toBeCloseTo(eb[1], 9);
  });

  it('follows a pin being dragged through overrides, without touching the stored pins', () => {
    const overrides = { vulcan: { x: 90, y: 90 } };
    const [f] = buildRouteFeatures(connections, facById, cal, toLngLat, overrides).features;
    const last = f.geometry.coordinates[f.geometry.coordinates.length - 1];
    const moved = percentToLngLat(cal, overrides.vulcan, toLngLat);
    expect(last[0]).toBeCloseTo(moved[0], 9);
    expect(last[1]).toBeCloseTo(moved[1], 9);
    expect(facById.vulcan).toMatchObject({ x: 49, y: 51 });
  });

  it('is empty with no connections', () => {
    expect(buildRouteFeatures([], facById, cal, toLngLat).features).toEqual([]);
  });
});

describe('flowDashSteps', () => {
  it('keeps every step one dash and one gap long', () => {
    const steps = flowDashSteps(1.6, 3.2, 8);
    expect(steps).toHaveLength(8);
    expect(steps[0]).toEqual([1.6, 3.2]);
    for (const s of steps) {
      expect(s.reduce((sum, n) => sum + n, 0)).toBeCloseTo(4.8, 12);
      for (const n of s) expect(n).toBeGreaterThanOrEqual(0);
      // Even: dash, gap pairs. Odd (3): MapLibre joins the last dash to the first, so the period is unchanged.
      expect([2, 3, 4]).toContain(s.length);
    }
  });
});
