import { describe, expect, it } from 'vitest';
import type { FactoryFloorPlan, FloorPlanItem } from '@satisfactories/snapshot-store';
import { floorCounts, floorForHeight, floorView, footprintCm, itemCorners, pathsAtMachines, type FloorView } from './floorPlan';
import type { FloorAssignment } from './floors';
import { itemInitials } from './FloorViewer';

const item = (key: string, z: number, extra: Record<string, unknown> = {}): FloorPlanItem => ({
  key,
  class_short: 'Build_ConstructorMk1_C',
  category: 'production',
  x: 0,
  y: 0,
  z,
  recipe_short: 'Recipe_Wire_C',
  clock: 1,
  production_boost: 1,
  shards: 0,
  yaw: 0,
  member: true,
  ...extra,
}) as unknown as FloorPlanItem;

const auto: FloorAssignment = {
  source: 'auto',
  floors: [
    { index: 0, label: 'Floor 1', zCm: 0, minZCm: 0, maxZCm: 100, machines: 2 },
    { index: 1, label: 'Floor 2', zCm: 2000, minZCm: 2000, maxZCm: 2000, machines: 1 },
  ],
  floorOf: { a: 0, b: 0, c: 1 },
};

describe('floor plan', () => {
  it('places heights on the band they sit in, or the nearest', () => {
    expect(floorForHeight(150, auto)).toBe(0);
    expect(floorForHeight(900, auto)).toBe(0);
    expect(floorForHeight(2150, auto)).toBe(1);
    // Just under Floor 2's foundations: still Floor 1's space.
    expect(floorForHeight(1900, auto)).toBe(0);
    expect(floorForHeight(9000, auto)).toBe(1);
    expect(floorForHeight(0, { source: 'auto', floors: [] })).toBeNull();
  });

  it('uses the shared answer for members and heights for the rest', () => {
    const plan = {
      items: [
        item('a', 120),
        item('b', 140, { x: 1000 }),
        // A member the shared answer put on Floor 2 even though its height reads Floor 1.
        item('c', 300, { x: 2000 }),
        item('s', 2100, { class_short: 'Build_ConveyorAttachmentSplitter_C', category: 'logistics', member: false, recipe_short: null }),
      ],
      paths: [
        { kind: 'belt', key: 'b1', name: 'Mk5', coords: [0, 0, 1000, 0], z: 150 },
        { kind: 'pipe', key: 'p1', name: 'Desc_Water_C', coords: [0, 0, 0, 1000], z: 2100 },
        { kind: 'belt', key: 'far', name: 'Mk5', coords: [900000, 0, 901000, 0], z: 150 },
      ],
      ms: 0,
    } as unknown as FactoryFloorPlan;
    const f1 = floorView(plan, auto, 0);
    expect(f1.items.map((i) => i.key)).toEqual(['a', 'b']);
    expect(f1.paths.map((p) => p.key)).toEqual(['b1']);
    const f2 = floorView(plan, auto, 1);
    expect(f2.items.map((i) => i.key)).toEqual(['c', 's']);
    expect(f2.paths.map((p) => p.key)).toEqual(['p1']);
    expect(f2.machines).toBe(1);
    expect([...floorCounts(plan, auto)]).toEqual([[0, 2], [1, 1]]);
  });

  it('sizes and turns buildings', () => {
    expect(footprintCm('Build_ConstructorMk1_C')).toEqual([800, 1000]);
    expect(footprintCm('Build_Unknown_C')).toEqual([400, 400]);
    const c = itemCorners({ x: 0, y: 0, yaw: 90, class_short: 'Build_ConstructorMk1_C' } as unknown as FloorPlanItem).map(([x, y]) => [Math.round(x), Math.round(y)]);
    // Turned 90°: 10 m along x now, 8 m along y.
    expect(Math.max(...c.map((p) => p[0])) - Math.min(...c.map((p) => p[0]))).toBe(1000);
    expect(Math.max(...c.map((p) => p[1])) - Math.min(...c.map((p) => p[1]))).toBe(800);
  });

  it('labels a box by its main product', () => {
    expect(itemInitials({ recipe_short: 'Recipe_IngotCopper_C', class_short: 'Build_SmelterMk1_C' })).toBe('CI');
    expect(itemInitials({ recipe_short: null, class_short: 'Build_StorageContainerMk2_C' })).toMatch(/^[A-Z]{2}$/);
  });
});

describe('pathsAtMachines', () => {
  // A constructor is 8 x 10 m: its footprint reaches ~6.4 m from its centre.
  const fv: FloorView = {
    floor: 0,
    items: [item('a', 0, { x: 0, y: 0 }), item('b', 0, { x: 5000, y: 0 })],
    paths: [
      { kind: 'belt', key: 'a-out', name: 'Mk2', coords: [500, 0, 2500, 0], z: 0 },
      { kind: 'belt', key: 'to-b', name: 'Mk2', coords: [2500, 0, 4400, 0], z: 0 },
      { kind: 'pipe', key: 'far', name: '', coords: [2000, 3000, 2600, 3000], z: 0 },
    ],
    bounds: null,
    allBounds: null,
    machines: 2,
  };

  it('lights the belts and pipes that end at a lit machine, in its color', () => {
    const lit = pathsAtMachines(fv, { a: '#4FC3F7' });
    expect([...lit]).toEqual([['a-out', '#4FC3F7']]);
    expect(pathsAtMachines(fv, { a: '#111', b: '#222' }).get('to-b')).toBe('#222');
    expect(pathsAtMachines(fv, {}).size).toBe(0);
  });
});
