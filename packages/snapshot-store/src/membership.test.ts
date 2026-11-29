import { describe, expect, it } from 'vitest';
import type { FoundationTileRow } from '@satisfactories/model';
import {
  floorsFromRows,
  membershipFromRows,
  ownersOf,
  prepareFactories,
  previewFromRows,
  unassignedFromRows,
  type MemberRow,
} from './membership';
import type { FactoryShapeInput, WorldPointCm } from './types';

const square = (x0: number, y0: number, x1: number, y1: number): WorldPointCm[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

const row = (key: string, x: number, y: number, over: Partial<MemberRow> = {}): MemberRow => ({
  key,
  class_short: 'Build_ConstructorMk1_C',
  category: 'production',
  recipe_short: 'Recipe_IronPlate_C',
  x,
  y,
  z: 0,
  ...over,
});

const factory = (id: string, polygon: WorldPointCm[] | null, include: string[] = [], exclude: string[] = []): FactoryShapeInput => ({
  id,
  polygon,
  include,
  exclude,
});

// A at 0..100, B at 50..150 (overlap 50..100).
const A = square(0, 0, 100, 100);
const B = square(50, 0, 150, 100);
const rows: MemberRow[] = [
  row('a-only', 20, 50),
  row('overlap', 75, 50),
  row('b-only', 120, 50),
  row('outside', 500, 500),
  row('storage', 30, 30, { category: 'storage', class_short: 'Build_StorageContainerMk2_C', recipe_short: null }),
  row('belt', 40, 40, { category: 'logistics', class_short: 'Build_ConveyorBeltMk5_C', recipe_short: null }),
];

describe('previewFromRows', () => {
  it('counts member categories inside the polygon by class, recipe and category', () => {
    const t = previewFromRows(rows, A);
    expect(t.total).toBe(3); // a-only, overlap, storage; the belt is not a member category
    expect(t.byCategory).toEqual({ production: 2, storage: 1 });
    expect(t.byClass).toEqual({ Build_ConstructorMk1_C: 2, Build_StorageContainerMk2_C: 1 });
    expect(t.byRecipe).toEqual({ Recipe_IronPlate_C: 2 });
  });

  it('is empty for fewer than three points', () => {
    expect(previewFromRows(rows, A.slice(0, 2)).total).toBe(0);
  });
});

describe('ownersOf: exclude > include > polygon', () => {
  const r = rows[1]; // overlap
  it('a machine in two shapes with no override is owned by both (contested)', () => {
    expect(ownersOf(r, prepareFactories([factory('A', A), factory('B', B)]))).toEqual(['A', 'B']);
  });
  it('an include on one factory wins over the other polygon', () => {
    expect(ownersOf(r, prepareFactories([factory('A', A, ['overlap']), factory('B', B)]))).toEqual(['A']);
  });
  it('an exclude drops it from that factory only', () => {
    expect(ownersOf(r, prepareFactories([factory('A', A), factory('B', B, [], ['overlap'])]))).toEqual(['A']);
  });
  it('exclude beats include on the same factory', () => {
    expect(ownersOf(r, prepareFactories([factory('A', A, ['overlap'], ['overlap']), factory('B', B)]))).toEqual(['B']);
  });
  it('an include reaches a machine outside every polygon', () => {
    expect(ownersOf(rows[3], prepareFactories([factory('A', A, ['outside']), factory('B', B)]))).toEqual(['A']);
  });
});

describe('membershipFromRows', () => {
  it('reports members, contested, overrides and missing keys', () => {
    const fs = [factory('A', A, ['outside', 'gone'], ['storage']), factory('B', B)];
    const m = membershipFromRows('A', fs, rows);
    expect(m.members).toEqual(['a-only', 'outside', 'overlap']);
    expect(m.contested).toEqual([{ key: 'overlap', others: ['B'] }]);
    expect(m.included).toEqual(['outside']);
    expect(m.excluded).toEqual(['storage']);
    expect(m.missing).toEqual(['gone']);
    expect(m.claimedElsewhere).toEqual([]);
    expect(m.summary.total).toBe(3);
    expect(Object.keys(m.machines).sort()).toEqual(['a-only', 'outside', 'overlap', 'storage']);
  });

  it('an include on another factory takes a machine out of this one and says so', () => {
    const fs = [factory('A', A), factory('B', B, ['overlap'])];
    const a = membershipFromRows('A', fs, rows);
    expect(a.members).toEqual(['a-only', 'storage']);
    expect(a.contested).toEqual([]);
    expect(a.claimedElsewhere).toEqual([{ key: 'overlap', by: ['B'] }]);
    const b = membershipFromRows('B', fs, rows);
    expect(b.members).toEqual(['b-only', 'overlap']);
    expect(b.contested).toEqual([]);
  });

  it('an include of a non-member category still counts (matches rules.membersOfPolygon)', () => {
    const m = membershipFromRows('A', [factory('A', A, ['belt'])], rows);
    expect(m.members).toContain('belt');
  });

  it('a factory without a shape has only its includes', () => {
    const m = membershipFromRows('A', [factory('A', null, ['b-only'])], rows);
    expect(m.members).toEqual(['b-only']);
  });

  it('throws when the factory is not in the list', () => {
    expect(() => membershipFromRows('Z', [factory('A', A)], rows)).toThrow(/not in the factories/);
  });
});

describe('unassignedFromRows', () => {
  it('counts production, extractor and generator rows no factory owns', () => {
    const all = [
      ...rows,
      row('miner', 300, 300, { category: 'extractor', class_short: 'Build_MinerMk2_C', recipe_short: null }),
      row('station', 300, 310, { category: 'station', class_short: 'Build_TrainStation_C', recipe_short: null }),
    ];
    const u = unassignedFromRows(all, [factory('A', A), factory('B', B, [], ['b-only'])]);
    expect(u.keys).toEqual(['b-only', 'miner', 'outside']);
    expect(u.byCategory).toEqual({ production: 2, extractor: 1 });
    expect(u.worldTotal).toBe(5); // a-only, overlap, b-only, outside, miner
  });

  it('every machine is unassigned with no factories', () => {
    expect(unassignedFromRows(rows, []).keys).toEqual(['a-only', 'b-only', 'outside', 'overlap']);
  });
});

describe('floorsFromRows', () => {
  const members = [
    { key: 'g1', z: 50 },
    { key: 'g2', z: 120 },
    { key: 'f2', z: 800 },
    { key: 'f3', z: 1_700 },
  ];

  it('manual: floor((z - base) / height), lowest level first', () => {
    const f = floorsFromRows(A, { mode: 'manual', base_z_cm: 0, floor_height_cm: 800 }, [], members);
    expect(f.mode).toBe('manual');
    expect(f.floors.map((x) => [x.index, x.zCm, x.machines])).toEqual([
      [0, 0, 2],
      [1, 800, 1],
      [2, 1_600, 1],
    ]);
    expect(f.floorByKey).toEqual({ g1: 0, g2: 0, f2: 1, f3: 2 });
  });

  it('manual: changing the floor height regroups members', () => {
    const f = floorsFromRows(A, { mode: 'manual', base_z_cm: 0, floor_height_cm: 2_000 }, [], members);
    expect(f.floors).toHaveLength(1);
    expect(f.floors[0].machines).toBe(4);
  });

  it('auto: floors from foundation tiles inside the polygon, members on the nearest one', () => {
    const tile = (tx: number, ty: number, z: number, count = 4): FoundationTileRow =>
      ({ snapshot_id: 's', tile_x: tx, tile_y: ty, z_bucket: z / 100, count }) as unknown as FoundationTileRow;
    // Two decks inside A (tile 0,0 covers 0..1600 cm, so use a polygon that covers whole tiles).
    const P = square(0, 0, 3_200, 3_200);
    const tiles = [tile(0, 0, 0), tile(1, 0, 0), tile(0, 1, 0), tile(0, 0, 800), tile(1, 0, 800), tile(1, 1, 800)];
    const f = floorsFromRows(P, { mode: 'auto' }, tiles, members);
    expect(f.mode).toBe('auto');
    expect(f.floors.length).toBeGreaterThanOrEqual(2);
    expect(f.floorByKey.g1).toBe(0);
    expect(f.floorByKey.f2).toBe(1);
    expect(f.floors.reduce((s, x) => s + x.machines, 0)).toBe(Object.values(f.floorByKey).filter((v) => v !== null).length);
  });

  it('auto with no shape has no floors and no floor per member', () => {
    const f = floorsFromRows(null, { mode: 'auto' }, [], members);
    expect(f.floors).toEqual([]);
    expect(f.floorByKey.g1).toBeNull();
  });
});
