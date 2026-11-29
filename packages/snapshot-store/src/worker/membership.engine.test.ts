// Phase 2.2 §2: the worker's membership, floors and unassigned methods on the in-memory engine.
// Parity: factoryMembership for one factory equals rules.membersOfPolygon over the same rows.
// The real-save case runs on Release-032 when it's downloaded (`pnpm fixtures:fetch`).
import { describe, expect, it } from 'vitest';
import type { BuildableRow } from '@satisfactories/model';
import { readFixture, upstreamFixtures } from '@satisfactories/fixtures';
import { membersOfPolygon, MEMBER_CATEGORIES, snapshotViewFromRows } from '@satisfactories/rules';
import { MAP_BOUNDS, generateSyntheticSnapshot } from '../synthetic';
import { memoryEngine } from '../test/helpers';
import type { FactoryShapeInput, WorldPointCm } from '../types';

/** An irregular (concave) octagon around (cx, cy) with radius r. */
function blob(cx: number, cy: number, r: number): WorldPointCm[] {
  const k = [1, 0.55, 1, 0.8, 1, 0.5, 0.9, 0.7];
  return k.map((f, i) => {
    const a = (i / k.length) * Math.PI * 2;
    return { x: cx + Math.cos(a) * r * f, y: cy + Math.sin(a) * r * f };
  });
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function engineWith(tables: ReturnType<typeof generateSyntheticSnapshot>) {
  const { engine } = memoryEngine({ devValidate: false });
  await engine.open('w');
  await engine.writeSnapshot(tables.snapshot, tables.tables);
  return engine;
}

describe('membership methods on a synthetic snapshot', () => {
  const g = generateSyntheticSnapshot({ saveIdentifier: 'm', preset: 'small' });
  const B = g.tables.buildable!;
  const sid = g.snapshot.id;
  const view = snapshotViewFromRows(g.tables);
  const P = blob(0, 0, 200_000);
  const Q = blob(150_000, 0, 150_000); // overlaps P

  it('previewMembership counts what rules.membersOfPolygon finds', async () => {
    const e = await engineWith(g);
    const want = membersOfPolygon(view, P);
    expect(want.length).toBeGreaterThan(50);
    const p = await e.previewMembership(sid, P);
    expect(p.total).toBe(want.length);
    expect(Object.values(p.byCategory).reduce((a, b) => a + b, 0)).toBe(want.length);
    expect((await e.previewMembership(sid, P.slice(0, 2))).total).toBe(0);
  });

  it('factoryMembership for one factory equals membersOfPolygon with the same overrides', async () => {
    const e = await engineWith(g);
    const inside = membersOfPolygon(view, P);
    const outsideProd = B.find((b) => b.category === 'production' && !inside.includes(b.key))!;
    const include = [outsideProd.key, 'not-in-save'];
    const exclude = [inside[0], inside[1]];
    const f: FactoryShapeInput = { id: 'A', polygon: P, include, exclude };
    const m = await e.factoryMembership(sid, 'A', [f]);
    expect(m.members).toEqual(membersOfPolygon(view, P, { include, exclude }));
    expect(m.included).toEqual([outsideProd.key]);
    expect(m.excluded).toEqual([...exclude].sort());
    expect(m.missing).toEqual(['not-in-save']);
    expect(m.contested).toEqual([]);
  });

  it('two overlapping shapes: shared machines are contested in both, counted once in unassigned', async () => {
    const e = await engineWith(g);
    const fs: FactoryShapeInput[] = [
      { id: 'A', polygon: P, include: [], exclude: [] },
      { id: 'B', polygon: Q, include: [], exclude: [] },
    ];
    const a = await e.factoryMembership(sid, 'A', fs);
    const b = await e.factoryMembership(sid, 'B', fs);
    const shared = a.members.filter((k) => b.members.includes(k));
    expect(shared.length).toBeGreaterThan(0);
    expect(a.contested.map((c) => c.key)).toEqual(shared);
    expect(b.contested.map((c) => c.key)).toEqual(shared);

    // Resolve one by including it in A: B loses it and lists it as claimed elsewhere.
    const k = shared[0];
    fs[0] = { ...fs[0], include: [k] };
    const b2 = await e.factoryMembership(sid, 'B', fs);
    expect(b2.members).not.toContain(k);
    expect(b2.claimedElsewhere.map((c) => c.key)).toContain(k);
    expect((await e.factoryMembership(sid, 'A', fs)).contested.map((c) => c.key)).not.toContain(k);

    const u = await e.unassignedMachines(sid, fs);
    const owned = new Set([...a.members, ...b.members]);
    const counted = B.filter((r) => ['production', 'extractor', 'generator'].includes(r.category));
    expect(u.worldTotal).toBe(counted.length);
    expect(u.keys).toEqual(counted.filter((r) => !owned.has(r.key)).map((r) => r.key).sort());
  });

  it('factoryFloors: auto from foundations, manual by height', async () => {
    const e = await engineWith(g);
    const m = await e.factoryMembership(sid, 'A', [{ id: 'A', polygon: P, include: [], exclude: [] }]);
    const zs = m.members.map((k) => ({ key: k, z: m.machines[k].z }));
    const auto = await e.factoryFloors(sid, P, { mode: 'auto' }, zs);
    expect(auto.mode).toBe('auto');
    expect(Object.keys(auto.floorByKey).length).toBe(m.members.length);
    const manual = await e.factoryFloors(sid, P, { mode: 'manual', base_z_cm: 0, floor_height_cm: 400 }, zs);
    expect(manual.floors.reduce((s, f) => s + f.machines, 0)).toBe(m.members.length);
    const coarser = await e.factoryFloors(sid, P, { mode: 'manual', base_z_cm: 0, floor_height_cm: 4_000 }, zs);
    expect(coarser.floors.length).toBeLessThanOrEqual(manual.floors.length);
  });

  it('unknown snapshot reads as empty', async () => {
    const e = await engineWith(g);
    expect((await e.previewMembership('nope', P)).total).toBe(0);
    expect((await e.factoryMembership('nope', 'A', [{ id: 'A', polygon: P, include: [], exclude: [] }])).members).toEqual([]);
    expect((await e.unassignedMachines('nope', [])).worldTotal).toBe(0);
  });
});

describe('membership performance (handoff: < 100 ms for 2k machines)', () => {
  it('a dense 2,400-machine factory in a 150k-buildable world', async (ctx) => {
    // The large preset spreads buildables over the whole map; real factories are dense. Move
    // 2,400 member machines and 3,000 foundation tiles (three decks) into a ~500 m square.
    const g = generateSyntheticSnapshot({ saveIdentifier: 'perf', preset: 'large' });
    const C = { x: -200_000, y: 150_000 };
    const S = 50_000;
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let moved = 0;
    g.tables.buildable = g.tables.buildable!.map((b) => {
      if (moved >= 2_400 || !MEMBER_CATEGORIES.has(b.category)) return b;
      moved++;
      const deck = moved % 3;
      return { ...b, x: (C.x + (rand() - 0.5) * S) as never, y: (C.y + (rand() - 0.5) * S) as never, z: (deck * 800 + 100) as never };
    });
    const t0x = Math.floor((C.x - S / 2) / 1600);
    const t0y = Math.floor((C.y - S / 2) / 1600);
    const extra = [];
    for (let i = 0; i < 1_000; i++) {
      for (const deck of [0, 8, 16]) {
        extra.push({ snapshot_id: g.snapshot.id, tile_x: t0x + (i % 32), tile_y: t0y + Math.floor(i / 32), z_bucket: deck, count: 1 });
      }
    }
    const taken = new Set(extra.map((t) => `${t.tile_x},${t.tile_y},${t.z_bucket}`));
    g.tables.foundation_tile = [...g.tables.foundation_tile!.filter((t) => !taken.has(`${t.tile_x},${t.tile_y},${t.z_bucket}`)), ...extra];
    const e = await engineWith(g);
    const view = snapshotViewFromRows(g.tables);
    const P = blob(C.x, C.y, S * 0.75);
    const fs: FactoryShapeInput[] = [
      { id: 'A', polygon: P, include: [], exclude: [] },
      { id: 'B', polygon: blob(C.x + S, C.y, S / 2), include: [], exclude: [] },
    ];
    const n = membersOfPolygon(view, P).length;
    // Warm up (the first unassigned call per snapshot reads every machine once and caches it).
    await e.previewMembership(g.snapshot.id, P);
    await e.unassignedMachines(g.snapshot.id, fs);
    const best = async (f: () => Promise<{ ms: number }>) => {
      let ms = Infinity;
      for (let i = 0; i < 5; i++) ms = Math.min(ms, (await f()).ms);
      return ms;
    };
    const m = await e.factoryMembership(g.snapshot.id, 'A', fs);
    expect(m.members).toEqual(membersOfPolygon(view, P));
    const zs = m.members.map((k) => ({ key: k, z: m.machines[k].z }));
    const preview = await best(() => e.previewMembership(g.snapshot.id, P));
    const member = await best(() => e.factoryMembership(g.snapshot.id, 'A', fs));
    const floors = await best(() => e.factoryFloors(g.snapshot.id, P, { mode: 'auto' }, zs));
    const unassigned = await best(() => e.unassignedMachines(g.snapshot.id, fs));
    const f = await e.factoryFloors(g.snapshot.id, P, { mode: 'auto' }, zs);
    await ctx.annotate(
      `${n} members of ${g.tables.buildable!.length} buildables, ${f.floors.length} floors: preview ${preview.toFixed(1)} ms, membership ${member.toFixed(1)} ms, floors ${floors.toFixed(1)} ms, unassigned ${unassigned.toFixed(1)} ms`,
    );
    expect(n).toBeGreaterThanOrEqual(2_000);
    expect(f.floors.map((x) => x.zCm)).toEqual([0, 800, 1_600]);
    expect(preview).toBeLessThan(100);
    expect(member).toBeLessThan(100);
    expect(floors).toBeLessThan(100);
    expect(unassigned).toBeLessThan(100);
  }, 120_000);
});

describe('membership on a real save', () => {
  const release = upstreamFixtures().find((f) => f.name === 'Release-032');

  it.skipIf(!release?.present)('Release-032: factoryMembership matches membersOfPolygon around the busiest area', async (ctx) => {
    const { engine } = memoryEngine({ devValidate: false, loadImporter: () => import('./importer').then((m) => m.importerDeps) });
    const r = await engine.importSave(null, readFixture(release!).slice(0));
    if (r.status !== 'imported') throw new Error(`import ${r.status}`);
    const sid = r.snapshotId;
    const all = (await engine.buildablesInBBox(sid, {
      minX: -1e7,
      maxX: 1e7,
      minY: -1e7,
      maxY: 1e7,
    })) as BuildableRow[];
    const prod = all.filter((b) => b.category === 'production');
    expect(prod.length).toBeGreaterThan(0);
    const cx = median(prod.map((b) => b.x));
    const cy = median(prod.map((b) => b.y));
    const view = snapshotViewFromRows({ buildable: all });
    const P = blob(cx, cy, 30_000); // ~300 m
    const want = membersOfPolygon(view, P);
    const m = await engine.factoryMembership(sid, 'A', [{ id: 'A', polygon: P, include: [], exclude: [] }]);
    expect(m.members).toEqual(want);
    expect((await engine.previewMembership(sid, P)).total).toBe(want.length);
    const floors = await engine.factoryFloors(sid, P, { mode: 'auto' }, m.members.map((k) => ({ key: k, z: m.machines[k].z })));
    const u = await engine.unassignedMachines(sid, [{ id: 'A', polygon: P, include: [], exclude: [] }]);
    const counted = all.filter((b) => ['production', 'extractor', 'generator'].includes(b.category));
    expect(u.worldTotal).toBe(counted.length);
    expect(u.keys.length).toBe(counted.filter((b) => !want.includes(b.key)).length);
    expect(all.filter((b) => MEMBER_CATEGORIES.has(b.category)).length).toBeGreaterThanOrEqual(want.length);
    await ctx.annotate(
      `${want.length} members; ${floors.floors.length} auto floors (${floors.floors.map((f) => `${f.zCm / 100} m: ${f.machines}`).join(', ')}); ${u.keys.length} unassigned of ${u.worldTotal}; membership ${m.ms.toFixed(1)} ms`,
    );
  }, 120_000);
});
