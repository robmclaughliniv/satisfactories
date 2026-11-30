// Phase 2.2 §4 (track 1c): factoryLines on the in-memory engine. Parity: each line is the 2.3
// rules' suggestion cut to the factory's members, and every member with a recipe is in exactly
// one line (wired) or one unwired group. The real-save case runs on Release-032 when downloaded.
import { describe, expect, it } from 'vitest';
import type { BuildableRow } from '@satisfactories/model';
import { readFixture, upstreamFixtures } from '@satisfactories/fixtures';
import { dataset } from '@satisfactories/reference';
import { derive, membersOfPolygon, snapshotViewFromRows, type LineSuggestion } from '@satisfactories/rules';
import { generateSyntheticSnapshot } from '../synthetic';
import { memoryEngine } from '../test/helpers';
import type { FactoryLines, WorldPointCm } from '../types';

const square = (cx: number, cy: number, r: number): WorldPointCm[] => [
  { x: cx - r, y: cy - r },
  { x: cx + r, y: cy - r },
  { x: cx + r, y: cy + r },
  { x: cx - r, y: cy + r },
];

/** Checks `got` against the rules' suggestions over the whole save, for `members`. */
function expectParity(got: FactoryLines, suggestions: readonly LineSuggestion[], members: string[], byKey: Map<string, BuildableRow>) {
  const inside = new Set(members);
  const byFp = new Map(suggestions.map((s) => [s.fingerprint, s]));
  for (const l of got.lines) {
    const s = byFp.get(l.fingerprint)!;
    expect(s).toBeDefined();
    expect(s.flags).not.toContain('unwired');
    expect(l.member_keys).toEqual(s.member_keys.filter((k) => inside.has(k)));
    expect(l.outside).toBe(s.member_keys.length - l.member_keys.length);
    expect(l.flags).toEqual(s.flags);
  }
  const wiredTouching = suggestions.filter((s) => !s.flags.includes('unwired') && s.member_keys.some((k) => inside.has(k)));
  expect(got.lines.length).toBe(wiredTouching.length);
  const covered = [...got.lines, ...got.unwired].flatMap((l) => l.member_keys).sort();
  const withRecipe = members.filter((k) => byKey.get(k)?.category === 'production' && byKey.get(k)?.recipe_short).sort();
  expect(covered).toEqual(withRecipe);
  expect(got.idle).toBe(members.filter((k) => byKey.get(k)?.category === 'production' && !byKey.get(k)?.recipe_short).length);
  for (const l of got.lines) for (const v of Object.values(l.products)) expect(v).toBeGreaterThanOrEqual(0);
  // Phase 3 track 1b: links have both ends here; storage entries are storage members
  const here = new Set(got.lines.map((l) => l.fingerprint));
  for (const k of got.links) expect(here.has(k.from_line) && here.has(k.to_line)).toBe(true);
  for (const st of got.storage) {
    expect(inside.has(st.key)).toBe(true);
    expect(byKey.get(st.key)?.category).toBe('storage');
    for (const fp of [...st.from_lines, ...st.to_lines]) expect(here.has(fp)).toBe(true);
  }
  for (const l of [...got.lines, ...got.unwired]) {
    expect(Number.isFinite(l.center.x) && Number.isFinite(l.center.y)).toBe(true);
    expect(byFp.get(l.fingerprint)?.input_manifolds ?? l.input_manifolds).toEqual(l.input_manifolds);
  }
}

/** The rules' links with both ends among `got.lines`. */
function expectLinkParity(got: FactoryLines, all: ReturnType<typeof derive>['links']) {
  const here = new Set(got.lines.map((l) => l.fingerprint));
  expect(got.links.map((k) => k.fingerprint)).toEqual(all.filter((k) => here.has(k.from_line) && here.has(k.to_line)).map((k) => k.fingerprint));
}

describe('factoryLines on a synthetic snapshot', () => {
  it('matches the rules, groups unwired machines by recipe, and derives once per snapshot', async () => {
    const g = generateSyntheticSnapshot({ saveIdentifier: 'l', preset: 'small' });
    const { engine } = memoryEngine({ devValidate: false });
    await engine.open('w');
    await engine.writeSnapshot(g.snapshot, g.tables);
    const sid = g.snapshot.id;
    const view = snapshotViewFromRows(g.tables);
    const members = membersOfPolygon(view, square(0, 0, 200_000));
    expect(members.length).toBeGreaterThan(20);

    const first = await engine.factoryLines(sid, members);
    expect(first.deriveMs).not.toBeNull();
    const all = derive(g.tables, dataset);
    expectParity(first, all.lines, members, new Map(view.byKey));
    expectLinkParity(first, all.links);
    const recipes = first.unwired.map((u) => u.recipe_short);
    expect(new Set(recipes).size).toBe(recipes.length);
    for (const u of first.unwired) expect(u.flags).toEqual(['unwired']);

    const again = await engine.factoryLines(sid, members.slice(0, 5));
    expect(again.deriveMs).toBeNull();
    expect((await engine.factoryLines(sid, [])).lines).toEqual([]);
    expect((await engine.factoryLines('nope', members)).lines).toEqual([]);
  });
});

describe('factoryLines on a real save', () => {
  const release = upstreamFixtures().find((f) => f.name === 'Release-032');
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

  it.skipIf(!release?.present)('Release-032: lines around the busiest area match the rules', async (ctx) => {
    const { engine } = memoryEngine({ devValidate: false, loadImporter: () => import('./importer').then((m) => m.importerDeps) });
    const r = await engine.importSave(null, readFixture(release!).slice(0));
    if (r.status !== 'imported') throw new Error(`import ${r.status}`);
    const sid = r.snapshotId;
    const tables = (await engine.snapshotTableRows(sid, ['buildable', 'component', 'edge'])) as Parameters<typeof derive>[0];
    const view = snapshotViewFromRows(tables);
    const prod = tables.buildable!.filter((b) => b.category === 'production');
    const P = square(median(prod.map((b) => b.x)), median(prod.map((b) => b.y)), 30_000);
    const members = membersOfPolygon(view, P);
    const got = await engine.factoryLines(sid, members);
    const all = derive(tables, dataset);
    expectParity(got, all.lines, members, new Map(view.byKey));
    expectLinkParity(got, all.links);
    expect(got.lines.length).toBeGreaterThan(0);
    const cached = await engine.factoryLines(sid, members);
    await ctx.annotate(
      `${members.length} members; ${got.lines.length} lines, ${got.links.length} links, ${got.storage.length} storage, ${got.unwired.length} unwired groups, ${got.idle} idle; derive ${got.deriveMs?.toFixed(0)} ms, cached call ${cached.ms.toFixed(1)} ms`,
    );
  }, 120_000);
});
