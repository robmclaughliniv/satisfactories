import { beforeAll, describe, expect, it } from 'vitest';
import type { BuildableRow } from '@satisfactories/model';
import { FOUNDATION_TILE_CM, RTREE_CATEGORIES } from '../columns';
import { SAMPLE_BBOX, generateSyntheticSnapshot } from '../synthetic';
import { loadedSnapshotDb } from '../test/helpers';
import type { Db } from '../sqlite';
import type { BBox } from '../types';
import {
  buildablePoints,
  buildablesByKeys,
  buildablesInBBox,
  countByCategory,
  edgesTouching,
  foundationTilesInBBox,
  POINT_INDEX,
  snapshotTableRows,
  snapshotTablesJson,
} from './queries';

const inBox = (b: BBox) => (r: { x: number; y: number }) =>
  r.x >= b.minX && r.x <= b.maxX && r.y >= b.minY && r.y <= b.maxY;
const keys = (rows: { key: string }[]) => rows.map((r) => r.key).sort();

describe('read queries', () => {
  let db: Db;
  const prev = generateSyntheticSnapshot({ saveIdentifier: 'q', preset: 'small', generation: 0 });
  const cur = generateSyntheticSnapshot({ saveIdentifier: 'q', preset: 'small', generation: 1 });
  const sid = cur.snapshot.id;
  const B = cur.tables.buildable!;
  const box: BBox = { minX: -150_000, maxX: 150_000, minY: -100_000, maxY: 200_000 };

  beforeAll(async () => {
    ({ db } = await loadedSnapshotDb(cur.snapshot, cur.tables));
  });

  it('countByCategory matches the input', () => {
    const expected: Record<string, number> = {};
    for (const b of B) expected[b.category] = (expected[b.category] ?? 0) + 1;
    expect(countByCategory(db, sid)).toEqual(expected);
    expect(countByCategory(db, 'nope')).toEqual({});
  });

  it('buildablesInBBox without categories returns every buildable in the box', () => {
    const got = buildablesInBBox(db, sid, box);
    expect(keys(got)).toEqual(keys(B.filter(inBox(box))));
    expect(got.every((r) => r.snapshot_id === sid)).toBe(true);
    expect(got.every((r) => typeof r.partial === 'boolean')).toBe(true);
  });

  it('buildablesInBBox with R*Tree and non-R*Tree categories', () => {
    for (const cats of [['production'], ['production', 'storage'], ['logistics'], ['station', 'power']] as const) {
      const got = buildablesInBBox(db, sid, box, [...cats]);
      expect(keys(got), cats.join(',')).toEqual(keys(B.filter(inBox(box)).filter((b) => cats.includes(b.category as never))));
    }
  });

  it('buildablesInBBox handles an inverted box and the fixed sample box', () => {
    const inverted = { minX: box.maxX, maxX: box.minX, minY: box.maxY, maxY: box.minY };
    expect(buildablesInBBox(db, sid, inverted).length).toBe(B.filter(inBox(box)).length);
    expect(buildablesInBBox(db, sid, SAMPLE_BBOX).length).toBe(B.filter(inBox(SAMPLE_BBOX)).length);
  });

  it('buildablesInBBox rechecks exact coordinates after the R*Tree prefilter', async () => {
    // R*Tree stores 32-bit floats rounded outward, so a point just outside the box can pass the
    // index test. 100000.004 is not representable; its R*Tree min_x rounds down to 100000.
    const g = generateSyntheticSnapshot({ saveIdentifier: 'f', preset: 'small' });
    const tables = { ...g.tables, buildable: [{ ...g.tables.buildable!.find((b) => b.category === 'production')!, x: 100_000.004 as never, y: 0 as never }] };
    const { db: d } = await loadedSnapshotDb(g.snapshot, tables);
    const edgeBox = { minX: 99_999, maxX: 100_000.003, minY: -1, maxY: 1 };
    const rtreeHit = d.selectValue(
      'SELECT count(*) FROM buildable_rtree WHERE min_x <= ? AND max_x >= ? AND min_y <= ? AND max_y >= ?',
      [edgeBox.maxX, edgeBox.minX, edgeBox.maxY, edgeBox.minY],
    );
    expect(rtreeHit).toBe(1); // the index alone admits it
    expect(buildablesInBBox(d, g.snapshot.id, edgeBox, ['production'])).toEqual([]);
    expect(buildablesInBBox(d, g.snapshot.id, { ...edgeBox, maxX: 100_000.005 }, ['production'])).toHaveLength(1);
    d.close();
  });

  it('every category, logistics included, goes through the R*Tree', () => {
    expect(RTREE_CATEGORIES).not.toContain('logistics');
    const logistics = buildablesInBBox(db, sid, box, ['logistics']);
    expect(logistics.length).toBeGreaterThan(0);
    expect(keys(logistics)).toEqual(keys(B.filter(inBox(box)).filter((b) => b.category === 'logistics')));
    const plan = db
      .selectObjects(
        `EXPLAIN QUERY PLAN SELECT b.* FROM buildable_rtree r CROSS JOIN buildable b ON b.id = r.id
         WHERE r.min_x <= 1 AND r.max_x >= 0 AND r.min_y <= 1 AND r.max_y >= 0 AND b.snapshot_id = 'x' AND b.category IN ('logistics')`,
      )
      .map((r) => String(r.detail));
    expect(plan[0]).toMatch(/VIRTUAL TABLE INDEX/);
  });

  it('buildablesByKeys chunks large inputs and ignores unknown keys', () => {
    const want = B.slice(0, 1_234).map((b) => b.key);
    const got = buildablesByKeys(db, sid, [...want, 'missing', want[0]]);
    expect(keys(got)).toEqual([...want].sort());
    expect(buildablesByKeys(db, sid, prev.tables.buildable!.slice(0, 5).map((b) => b.key))).toEqual([]);
    expect(buildablesByKeys(db, sid, [])).toEqual([]);
  });

  it('buildablePoints returns the lean projection for the asked categories only', () => {
    const cats = ['production', 'extractor', 'generator', 'station'] as const;
    const got = buildablePoints(db, sid, [...cats]);
    const expected = B.filter((b) => cats.includes(b.category as never));
    expect(expected.length).toBeGreaterThan(0);
    expect(keys(got)).toEqual(keys(expected));
    const byKey = new Map(expected.map((b) => [b.key, b]));
    for (const p of got) {
      expect(Object.keys(p).sort()).toEqual(
        ['category', 'class_short', 'clock', 'key', 'production_boost', 'recipe_short', 'x', 'y', 'z'],
      );
      const b = byKey.get(p.key)!;
      expect(p).toEqual({
        key: b.key,
        class_short: b.class_short,
        category: b.category,
        x: b.x,
        y: b.y,
        z: b.z,
        recipe_short: b.recipe_short,
        clock: b.clock,
        production_boost: b.production_boost,
      });
    }
  });

  it('buildablePoints: empty categories, duplicates, other snapshots', () => {
    expect(buildablePoints(db, sid, [])).toEqual([]);
    const once = buildablePoints(db, sid, ['logistics']);
    expect(once.length).toBe(B.filter((b) => b.category === 'logistics').length);
    expect(buildablePoints(db, sid, ['logistics', 'logistics']).length).toBe(once.length);
    expect(buildablePoints(db, prev.snapshot.id, ['production'])).toEqual([]);
  });

  it('buildablePoints returns reals bit-identical and keeps nulls', async () => {
    const g = generateSyntheticSnapshot({ saveIdentifier: 'r', preset: 'small' });
    const base = g.tables.buildable!.find((b) => b.category === 'production')!;
    const awkward = [
      { ...base, id: 1, key: 'a', x: 12_345.678901234567, y: -324_600.00000000006, z: 0.1 + 0.2, clock: 2 / 3, production_boost: 1.0000000000000002 },
      { ...base, id: 2, key: 'b', x: -1e-7, y: 123_456_789.12345679, z: -0, clock: null, production_boost: null, recipe_short: null },
    ] as BuildableRow[];
    const { db: d } = await loadedSnapshotDb(g.snapshot, { ...g.tables, buildable: awkward });
    const got = buildablePoints(d, g.snapshot.id, ['production']).sort((p, q) => p.key.localeCompare(q.key));
    for (const [i, p] of got.entries()) {
      const b = awkward[i];
      for (const k of ['x', 'y', 'z', 'clock', 'production_boost', 'recipe_short'] as const) {
        expect(Object.is(p[k], b[k]) || (k === 'z' && p[k] === 0), `${p.key}.${k}`).toBe(true);
      }
    }
    d.close();
  });

  it('buildablePoints reads only the covering index, for one category or several', () => {
    for (const cats of [['production'], ['production', 'extractor', 'generator', 'station']]) {
      const plan = db
        .selectObjects(
          `EXPLAIN QUERY PLAN SELECT json_group_array(json_array(key, class_short, category, x, y, z, recipe_short, clock, production_boost))
             FROM buildable WHERE snapshot_id = 'x' AND category IN (${cats.map((c) => `'${c}'`).join(', ')})`,
        )
        .map((r) => String(r.detail));
      expect(plan.join(' '), cats.join(',')).toMatch(new RegExp(`USING COVERING INDEX ${POINT_INDEX}`));
    }
  });

  it('edgesTouching returns each edge once, from or to the set', () => {
    const set = new Set(B.slice(0, 900).map((b) => b.id));
    const got = edgesTouching(db, sid, [...set]);
    const expected = cur.tables.edge!.filter((e) => set.has(e.from_buildable_id) || set.has(e.to_buildable_id));
    expect(expected.length).toBeGreaterThan(0);
    const id = (e: { from_component_id: number; to_component_id: number }) => `${e.from_component_id}|${e.to_component_id}`;
    expect(got.map(id).sort()).toEqual(expected.map(id).sort());
    expect(got.every((e) => typeof e.direction_known === 'boolean')).toBe(true);
  });

  it('foundationTilesInBBox selects tiles by 16 m tile coordinates', () => {
    const tb: BBox = { minX: -10 * FOUNDATION_TILE_CM, maxX: 5 * FOUNDATION_TILE_CM - 1, minY: -3 * FOUNDATION_TILE_CM, maxY: 0 };
    const got = foundationTilesInBBox(db, sid, tb);
    const expected = cur.tables.foundation_tile!.filter(
      (t) => t.tile_x >= -10 && t.tile_x <= 4 && t.tile_y >= -3 && t.tile_y <= 0,
    );
    expect(got.length).toBe(expected.length);
    expect(got.length).toBeGreaterThan(0);
  });

  it('returned buildables equal the inserted rows', () => {
    const sample = B[17] as BuildableRow;
    expect(buildablesByKeys(db, sid, [sample.key])[0]).toEqual(sample);
  });
});

describe('tableRowsJson', () => {
  it('reads the same rows as SELECT * (reals exact, booleans mapped)', async () => {
    const g = generateSyntheticSnapshot({ saveIdentifier: 'j', preset: 'small', factories: { count: 2 } });
    const { db } = await loadedSnapshotDb(g.snapshot, g.tables);
    const t = ['buildable', 'component', 'edge', 'foundation_tile'];
    expect(snapshotTablesJson(db, g.snapshot.id, t)).toEqual(snapshotTableRows(db, g.snapshot.id, t));
    expect(snapshotTablesJson(db, 'nope', t)).toEqual({});
    const b = snapshotTablesJson(db, g.snapshot.id, ['buildable']).buildable as BuildableRow[];
    expect(b.some((r) => !Number.isInteger(r.qz))).toBe(true);
    expect(typeof b[0].partial).toBe('boolean');
  });
});
