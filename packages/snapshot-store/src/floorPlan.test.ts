import { describe, expect, it } from 'vitest';
import type { BuildableRow } from './types';
import { floorPlanItems, floorPlanPathsIn, onFloorPlan, yawOf } from './floorPlan';

const row = (key: string, class_short: string, category: BuildableRow['category'], x: number, y: number, yawDeg = 0): BuildableRow => {
  const h = (yawDeg * Math.PI) / 360;
  return { id: 1, snapshot_id: 's', key, class_short, class_path: '', category, x, y, z: 0, qx: 0, qy: 0, qz: Math.sin(h), qw: Math.cos(h), recipe_short: null, clock: null, production_boost: null, shards: null, partial: false };
};
const square = [
  { x: 0, y: 0 },
  { x: 1000, y: 0 },
  { x: 1000, y: 1000 },
  { x: 0, y: 1000 },
];

describe('floor plan rows', () => {
  it('reads yaw from the quaternion', () => {
    expect(yawOf(row('a', 'X', 'production', 0, 0, 90))).toBeCloseTo(90);
    expect(yawOf(row('a', 'X', 'production', 0, 0, -45))).toBeCloseTo(-45);
  });

  it('keeps members, and fittings inside the outline', () => {
    const rows = [
      row('m1', 'Build_ConstructorMk1_C', 'production', 500, 500),
      row('m2', 'Build_ConstructorMk1_C', 'production', 5000, 5000), // member by override, outside
      row('x1', 'Build_ConstructorMk1_C', 'production', 600, 600), // not a member: excluded
      row('s1', 'Build_ConveyorAttachmentSplitter_C', 'logistics', 100, 100),
      row('s2', 'Build_ConveyorAttachmentSplitter_C', 'logistics', 5000, 100), // outside
      row('b1', 'Build_ConveyorBeltMk5_C', 'logistics', 100, 100), // drawn as a path
      row('p1', 'Build_ConveyorPole_C', 'logistics', 100, 100),
      row('c1', 'Build_StorageContainerMk2_C', 'storage', 200, 200),
      row('c2', 'Build_StorageContainerMk2_C', 'storage', 300, 300), // another factory's container
      row('m1', 'Build_ConstructorMk1_C', 'production', 500, 500), // duplicate row
    ];
    const items = floorPlanItems(rows, new Set(['m1', 'm2', 'c1']), square);
    expect(items.map((i) => [i.key, i.member])).toEqual([
      ['c1', true],
      ['m1', true],
      ['m2', true],
      ['s1', false],
    ]);
    expect(onFloorPlan({ class_short: 'Build_ConveyorLiftMk6_C', category: 'logistics' })).toBe(true);
    expect(onFloorPlan({ class_short: 'Build_Wall_8x4_C', category: 'other' })).toBe(false);
  });

  it('keeps paths that touch the outline', () => {
    const paths = [
      { kind: 'belt' as const, key: 'in', name: 'Mk5', coords: [-500, 500, 500, 500], z: 0 },
      { kind: 'belt' as const, key: 'out', name: 'Mk5', coords: [-500, 5000, 500, 5000], z: 0 },
    ];
    expect(floorPlanPathsIn(paths, square).map((p) => p.key)).toEqual(['in']);
    expect(floorPlanPathsIn(paths, null)).toHaveLength(2);
  });
});
