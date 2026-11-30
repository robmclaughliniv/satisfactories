import { DEFAULT_CALIBRATION, worldToPercent, type MercatorUnitPoint } from '@satisfactories/geo';
import { describe, expect, it } from 'vitest';
import type { LngLatTuple } from './geojson';
import {
  centroidPercent,
  polygonArea,
  polygonCentroid,
  ringToWorld,
  shapeProblem,
  shapesGeoJSON,
  worldToRing,
  type FromLngLat,
} from './shapes';

const cal = DEFAULT_CALIBRATION;

// MapLibre's MercatorCoordinate, written out (no WebGL in unit tests).
const toLngLat = (m: MercatorUnitPoint): LngLatTuple => [
  m.u * 360 - 180,
  (360 / Math.PI) * Math.atan(Math.exp(((180 - m.v * 360) * Math.PI) / 180)) - 90,
];
const fromLngLat: FromLngLat = ({ lng, lat }) => ({
  u: (180 + lng) / 360,
  v: (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360,
});

const square = [
  { x: -100_000, y: -50_000 },
  { x: 20_000, y: -50_000 },
  { x: 20_000, y: 70_000 },
  { x: -100_000, y: 70_000 },
];

describe('world cm ↔ map ring', () => {
  it('round-trips to the centimetre and drops the closing point', () => {
    const ring = worldToRing(cal, square, toLngLat);
    expect(ring).toHaveLength(5);
    expect(ring[0]).toEqual(ring[4]);
    expect(ringToWorld(cal, ring, fromLngLat)).toEqual(square);
  });

  it('drops a doubled vertex from a double-click', () => {
    const ring = worldToRing(cal, square, toLngLat);
    const doubled = [ring[0], ring[1], ring[1], ring[2], ring[3], ring[0]];
    expect(ringToWorld(cal, doubled, fromLngLat)).toEqual(square);
  });
});

describe('centroid and validation', () => {
  it('area and centroid of a rectangle', () => {
    expect(Math.abs(polygonArea(square))).toBe(120_000 * 120_000);
    expect(polygonCentroid(square)).toEqual({ x: -40_000, y: 10_000 });
    expect(centroidPercent(cal, square)).toEqual(worldToPercent(cal, { x: -40_000, y: 10_000 }));
  });

  it('rejects fewer than three corners, a bow-tie and a sliver', () => {
    expect(shapeProblem(square)).toBeNull();
    expect(shapeProblem(square.slice(0, 2))).toMatch(/at least 3/);
    expect(shapeProblem([square[0], square[2], square[1], square[3]])).toMatch(/crosses itself/);
    expect(shapeProblem([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 10 }])).toMatch(/too small/);
  });
});

describe('shapesGeoJSON', () => {
  it('one polygon per factory with a shape; selected flagged; hidden one left out', () => {
    const fc = shapesGeoJSON(
      [
        { id: 'a', color: '#f00', polygon: square },
        { id: 'b', color: '#0f0', polygon: null },
        { id: 'c', color: '#00f', polygon: square },
      ],
      cal,
      toLngLat,
      'c',
      'a',
    );
    expect(fc.features.map((f) => [f.properties.id, f.properties.selected])).toEqual([['c', true]]);
    expect(fc.features[0].geometry.coordinates[0]).toHaveLength(5);
  });
});
