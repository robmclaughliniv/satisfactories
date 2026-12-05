import { describe, expect, it } from 'vitest';
import { dataset } from '@satisfactories/reference';
import type { NetworkData } from '@satisfactories/snapshot-store';
import { MAP_CALIBRATION } from '../calibration';
import { FLUID_COLOR, heavyNetworkGeoJSON, isHeavyNetwork, networkCounts, networkGeoJSON, networkPopupText } from './networks';

const toLngLat = (m: { u: number; v: number }) => [m.u, m.v] as [number, number];

const data: NetworkData = {
  paths: [
    { kind: 'rail', key: 'r1', name: '', coords: [0, 0, 10000, 0, 20000, 500], length_m: 200 },
    { kind: 'hypertube', key: 't1', name: '', coords: [0, 0, 0, 5000], length_m: 50 },
    { kind: 'truck', key: 'L1', name: 'Coal run', coords: [0, 0, 30000, 40000], length_m: 500 },
    { kind: 'rail', key: 'bad', name: '', coords: [0, 0], length_m: 0 },
  ],
  stops: [
    { kind: 'train', key: 's1', name: 'North', x: 0, y: 0 } as never,
    { kind: 'hypertube', key: 'e1', name: '', x: 0, y: 0 },
    { kind: 'drone', key: 'p1', name: 'Coal port', x: 0, y: 0 },
  ],
  drones: [{ key: 'p1', from: { x: 0, y: 0, name: 'Coal port' }, to: { x: 60000, y: 80000, name: 'Base' } }],
  heavyCounts: { belt: 3, pipe: 4, power: 0 },
};

describe('networkGeoJSON', () => {
  it('draws nothing while every switch is off', () => {
    const { lines, stops } = networkGeoJSON(data, new Set(), MAP_CALIBRATION, toLngLat);
    expect(lines.features).toEqual([]);
    expect(stops.features).toEqual([]);
  });

  it('draws only the networks that are on, skipping paths with one point', () => {
    const { lines, stops } = networkGeoJSON(data, new Set(['rail', 'drone']), MAP_CALIBRATION, toLngLat);
    expect(lines.features.map((f) => f.properties.key)).toEqual(['r1', 'p1']);
    expect(lines.features[0].geometry.coordinates).toHaveLength(3);
    expect(lines.features[1].properties).toMatchObject({ kind: 'drone', name: 'Coal port', to: 'Base', length_m: 1000 });
    expect(stops.features.map((f) => f.properties.key)).toEqual(['p1']);
  });

  it('puts points through the calibration', () => {
    const { lines } = networkGeoJSON(data, new Set(['hypertube']), MAP_CALIBRATION, toLngLat);
    const [a, b] = lines.features[0].geometry.coordinates;
    expect(a).not.toEqual(b);
    expect(Number.isFinite(a[0]) && Number.isFinite(a[1])).toBe(true);
  });
});

describe('heavyNetworkGeoJSON', () => {
  it('builds one line per belt or power line, skipping single points; empty before loading', () => {
    const belts = [
      { kind: 'belt' as const, key: 'b1', name: 'Mk5', coords: [0, 0, 1200, 0], length_m: 12 },
      { kind: 'belt' as const, key: 'b2', name: 'Mk6', coords: [0, 0], length_m: 0 },
    ];
    const fc = heavyNetworkGeoJSON(belts, MAP_CALIBRATION, toLngLat);
    expect(fc.features.map((f) => [f.properties.key, f.properties.name, f.geometry.coordinates.length])).toEqual([['b1', 'Mk5', 2]]);
    expect(heavyNetworkGeoJSON(null, MAP_CALIBRATION, toLngLat).features).toEqual([]);
  });

  it('adds power poles as dots after the lines', () => {
    const lines = [{ kind: 'power' as const, key: 'w1', name: '', coords: [0, 0, 3000, 4000], length_m: 50 }];
    const poles = [{ kind: 'power' as const, key: 'p1', name: 'Power pole Mk1', x: 0, y: 0 }];
    const fc = heavyNetworkGeoJSON(lines, MAP_CALIBRATION, toLngLat, poles);
    expect(fc.features.map((f) => [f.geometry.type, f.properties.key])).toEqual([
      ['LineString', 'w1'],
      ['Point', 'p1'],
    ]);
    expect(fc.features[1].properties).toMatchObject({ kind: 'power', name: 'Power pole Mk1', pole: true });
    expect(heavyNetworkGeoJSON(null, MAP_CALIBRATION, toLngLat, poles).features).toEqual([]);
  });

  it('marks belts, pipes and power as the kinds loaded on their own', () => {
    expect(['rail', 'hypertube', 'truck', 'drone', 'belt', 'pipe', 'power'].filter((k) => isHeavyNetwork(k as never))).toEqual(['belt', 'pipe', 'power']);
  });
});

describe('networkCounts', () => {
  it('counts lines and stops per network, zero without data', () => {
    expect(networkCounts(null)).toEqual({ rail: 0, hypertube: 0, truck: 0, drone: 0, belt: 0, pipe: 0, power: 0 });
    expect(networkCounts({ ...data, stops: data.stops.filter((s) => s.kind !== ('train' as never)) })).toEqual({
      rail: 2,
      hypertube: 2,
      truck: 1,
      drone: 2,
      belt: 3, // belts, pipes and power lines are counted by the store, not loaded with the rest
      pipe: 4,
      power: 0,
    });
  });
});

describe('networkPopupText', () => {
  it('describes what was clicked', () => {
    expect(networkPopupText({ kind: 'drone', name: 'Coal port', to: 'Base', length_m: 1000 })).toBe('Drone route: Coal port → Base (1,000 m)');
    expect(networkPopupText({ kind: 'truck', name: 'Coal run', length_m: 500 })).toBe('Truck route: Coal run (500 m)');
    expect(networkPopupText({ kind: 'rail', name: 'North' })).toBe('Rail: North');
    expect(networkPopupText({ kind: 'hypertube', name: '', length_m: 50 })).toBe('Hypertubes (50 m)');
    expect(networkPopupText({ kind: 'hypertube', name: '' })).toBeNull();
    expect(networkPopupText({ kind: 'belt', name: 'Mk5', length_m: 12 })).toBe('Belt Mk5 (12 m)');
    expect(networkPopupText({ kind: 'power', name: '', length_m: 30 })).toBe('Power line (30 m)');
    expect(networkPopupText({ kind: 'power', name: 'Wall outlet Mk2', pole: true })).toBe('Wall outlet Mk2');
    expect(networkPopupText({ kind: 'pipe', name: 'Desc_Water_C', length_m: 8 })).toBe('Pipe: Water (8 m)');
    expect(networkPopupText({ kind: 'pipe', name: 'Desc_LiquidOil_C', length_m: 8 })).toBe('Pipe: Crude Oil (8 m)');
    expect(networkPopupText({ kind: 'pipe', name: '', length_m: 8 })).toBe('Pipe, no fluid (8 m)');
    expect(networkPopupText({ kind: 'pipe', name: 'Valve', pole: true })).toBe('Valve');
  });
});

describe('FLUID_COLOR', () => {
  it('has a colour for every liquid and gas in the game data', () => {
    const fluids = Object.values(dataset.items).filter((i) => i.form !== 'solid').map((i) => i.className);
    expect(fluids.length).toBeGreaterThan(10);
    expect(fluids.filter((c) => !FLUID_COLOR[c])).toEqual([]);
  });
});
