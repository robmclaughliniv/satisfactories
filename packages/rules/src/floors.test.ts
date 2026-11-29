import { describe, expect, it } from 'vitest';
import { dataset } from '@satisfactories/reference';
import { detectFloors, floorOf, nearestFloor } from './floors';
import { membersOfPolygon, pointInPolygon } from './polygon';
import { snapshotViewFromRows } from './view';
import { SnapBuilder } from './test/builder';
import { derive } from './derive';

describe('detectFloors', () => {
  it('finds one floor per cluster of foundation heights, lowest first', () => {
    const s = new SnapBuilder();
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) s.tile(x, y, 0, 1); // ground: 25 tiles at 0 m
    for (let x = 0; x < 5; x++) s.tile(x, 0, 1, 1); // a few 1 m off: same floor
    for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) s.tile(x, y, 20, 2); // 20 m up: 32
    s.tile(9, 9, 40, 1); // a lone tile at 40 m: noise
    const floors = detectFloors(s.tables().foundation_tile!);
    expect(floors).toEqual([
      { index: 0, zCm: 0, minZCm: 0, maxZCm: 100, tileCount: 30 },
      { index: 1, zCm: 2000, minZCm: 2000, maxZCm: 2000, tileCount: 32 },
    ]);
  });

  it('only counts tiles inside the bbox or polygon', () => {
    const s = new SnapBuilder();
    s.tile(0, 0, 0, 10).tile(100, 100, 50, 10);
    const tiles = s.tables().foundation_tile!;
    expect(detectFloors(tiles, { bbox: { minX: 0, minY: 0, maxX: 1600, maxY: 1600 } }).map((f) => f.zCm)).toEqual([0]);
    const square = [
      { x: 150_000, y: 150_000 },
      { x: 170_000, y: 150_000 },
      { x: 170_000, y: 170_000 },
      { x: 150_000, y: 170_000 },
    ];
    expect(detectFloors(tiles, { polygon: square }).map((f) => f.zCm)).toEqual([5000]);
    expect(detectFloors([], {})).toEqual([]);
  });
});

describe('floorOf / nearestFloor', () => {
  it('manual mode is floor((z − base) / height)', () => {
    const settings = { base_z_cm: 100, floor_height_cm: 4000 };
    expect(floorOf(100, settings)).toBe(0);
    expect(floorOf(4099, settings)).toBe(0);
    expect(floorOf(4100, settings)).toBe(1);
    expect(floorOf(-1, settings)).toBe(-1);
    expect(() => floorOf(0, { base_z_cm: 0, floor_height_cm: 0 })).toThrow();
  });

  it('auto mode picks the nearest detected floor', () => {
    const floors = [
      { index: 0, zCm: 0, minZCm: 0, maxZCm: 100, tileCount: 10 },
      { index: 1, zCm: 2000, minZCm: 2000, maxZCm: 2000, tileCount: 10 },
    ];
    expect(nearestFloor(150, floors)).toBe(0);
    expect(nearestFloor(1900, floors)).toBe(1);
    expect(nearestFloor(5000, floors)).toBe(1);
    expect(nearestFloor(0, [])).toBeNull();
  });
});

describe('pointInPolygon', () => {
  const L = [
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 20, y: 10 },
    { x: 10, y: 10 },
    { x: 10, y: 20 },
    { x: 0, y: 20 },
  ];
  it('handles a concave L-shape, edges and vertices', () => {
    expect(pointInPolygon({ x: 5, y: 5 }, L)).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, L)).toBe(true);
    expect(pointInPolygon({ x: 5, y: 15 }, L)).toBe(true);
    expect(pointInPolygon({ x: 15, y: 15 }, L)).toBe(false); // the notch
    expect(pointInPolygon({ x: 20, y: 5 }, L)).toBe(true); // on an edge
    expect(pointInPolygon({ x: 10, y: 10 }, L)).toBe(true); // on the inner vertex
    expect(pointInPolygon({ x: -1, y: 5 }, L)).toBe(false);
    expect(pointInPolygon({ x: 5, y: 5 }, L.slice(0, 2))).toBe(false);
  });
  it('does not care about winding order', () => {
    expect(pointInPolygon({ x: 15, y: 5 }, [...L].reverse())).toBe(true);
    expect(pointInPolygon({ x: 15, y: 15 }, [...L].reverse())).toBe(false);
  });
});

describe('membersOfPolygon', () => {
  it('returns machines inside on any floor, honours overrides, skips belts', () => {
    const s = new SnapBuilder();
    const inside = s.constructor_('Recipe_IronPlate_C', { x: 1000, y: 1000, z: 0 });
    const upstairs = s.constructor_('Recipe_IronPlate_C', { x: 2000, y: 2000, z: 8000 });
    const outside = s.constructor_('Recipe_IronPlate_C', { x: 50_000, y: 50_000 });
    const far = s.constructor_('Recipe_IronPlate_C', { x: 900_000, y: 900_000 });
    s.belt({ x: 1500, y: 1500 });
    const view = snapshotViewFromRows(s.tables());
    const square = [
      { x: 0, y: 0 },
      { x: 30_000, y: 0 },
      { x: 30_000, y: 30_000 },
      { x: 0, y: 30_000 },
    ];
    expect(membersOfPolygon(view, square)).toEqual([inside, upstairs].sort());
    expect(membersOfPolygon(view, square, { include: [outside, 'missing'], exclude: [upstairs] })).toEqual(
      [inside, outside].sort(),
    );
    expect(membersOfPolygon(view, [])).toEqual([]);
    expect(membersOfPolygon(view, [], { include: [far] })).toEqual([far]);
    // derive() and membership share the view without trouble
    expect(derive(s.tables(), dataset).lines).toHaveLength(4);
  });
});
