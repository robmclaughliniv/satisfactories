import { describe, expect, it } from 'vitest';
import type { FactoryFloors } from '@satisfactories/snapshot-store';
import { assignFloors, floorsFromHeights, majorityFloor } from './floors';

const machines = { a: { z: 0 }, b: { z: 150 }, c: { z: 1200 }, d: { z: 1300 }, e: { z: 3000 } };

describe('floors', () => {
  it('uses the factory floors when members land on them', () => {
    const f: FactoryFloors = {
      mode: 'auto',
      floors: [
        { index: 0, zCm: 0, minZCm: 0, maxZCm: 100, tileCount: 40, machines: 2 },
        { index: 1, zCm: 1200, minZCm: 1200, maxZCm: 1200, tileCount: 30, machines: 1 },
      ],
      floorByKey: { a: 0, b: 0, c: 1 },
      ms: 1,
    };
    const a = assignFloors(f, machines);
    expect(a.source).toBe('auto');
    expect(a.floors.map((x) => x.label)).toEqual(['Floor 1', 'Floor 2']);
    expect(a.floorOf).toEqual({ a: 0, b: 0, c: 1 });
  });

  it('falls back to machine heights when no floor fits', () => {
    const f: FactoryFloors = { mode: 'auto', floors: [], floorByKey: { a: null, b: null, c: null, d: null, e: null }, ms: 1 };
    const a = assignFloors(f, machines);
    expect(a.source).toBe('machines');
    expect(a.floors.map((x) => x.machines)).toEqual([2, 2, 1]);
    expect(a.floorOf).toEqual({ a: 0, b: 0, c: 1, d: 1, e: 2 });
    expect(floorsFromHeights([], machines).floors).toEqual([]);
  });

  it('puts a line on the floor most of its machines are on', () => {
    expect(majorityFloor(['a', 'b', 'c'], { a: 1, b: 1, c: 0 })).toBe(1);
    expect(majorityFloor(['a', 'c'], { a: 1, c: 0 })).toBe(0);
    expect(majorityFloor(['x'], { x: null })).toBeNull();
  });
});
