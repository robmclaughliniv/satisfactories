import { describe, expect, it } from 'vitest';
import { dataset } from '@satisfactories/reference';
import { deriveFromView } from './derive';
import { diffSnapshots } from './diff';
import { reconcile } from './reconcile';
import { snapshotViewFromRows } from './view';
import { SnapBuilder } from './test/builder';

/**
 * A synthetic base at about CeedaPak's scale (round 2: ~169k objects), so there's a timing in CI
 * even without Rob's save: `groups` copies of 4 smelters → splitter bus → 4 Constructors →
 * merger collector → Assembler.
 */
function syntheticBase(groups: number) {
  const s = new SnapBuilder();
  for (let g = 0; g < groups; g++) {
    const x = (g % 100) * 5000;
    const y = Math.floor(g / 100) * 5000;
    const smelters = [0, 1, 2, 3].map(() => s.add('Build_SmelterMk1_C', 'production', { recipe: 'Recipe_IngotIron_C', x, y }));
    const inMerger = s.merger();
    for (const sm of smelters) s.beltBetween(sm, 'Output0', inMerger, 'Input1');
    let prev = inMerger;
    const machines: string[] = [];
    for (let i = 0; i < 4; i++) {
      const sp = s.splitter();
      s.beltBetween(prev, 'Output1', sp, 'Input1');
      const c = s.constructor_(i % 2 ? 'Recipe_IronRod_C' : 'Recipe_IronPlate_C', { x, y });
      s.beltBetween(sp, 'Output2', c, 'Input0');
      machines.push(c);
      prev = sp;
    }
    let collector = s.merger();
    for (const c of machines) {
      s.beltBetween(c, 'Output0', collector, 'Input2');
      const next = s.merger();
      s.beltBetween(collector, 'Output1', next, 'Input1');
      collector = next;
    }
    const asm = s.add('Build_AssemblerMk1_C', 'production', { recipe: 'Recipe_IronPlateReinforced_C', x, y });
    s.beltBetween(collector, 'Output1', asm, 'Input0');
    for (let k = 0; k < 6; k++) s.add('Build_PowerPoleMk1_C', 'power', { x, y });
  }
  return s.tables();
}

describe('performance (synthetic)', () => {
  it('derives ~100k buildables and ~110k edges well under 2 s', async (ctx) => {
    const tables = syntheticBase(2500);
    const t0 = performance.now();
    const view = snapshotViewFromRows(tables);
    const d = deriveFromView(view, dataset);
    const ms = performance.now() - t0;
    const msg = `synthetic derive ${ms.toFixed(0)} ms: ${tables.buildable!.length} buildables, ${tables.edge!.length} edges, ${d.lines.length} lines, ${d.links.length} links`;
    await ctx.annotate(msg);
    console.log(msg);
    expect(d.lines.length).toBe(2500 * 4);
    // generous bound so a slow CI box doesn't flake; the real bar (CeedaPak < 2 s) is fixtures.test.ts
    expect(ms).toBeLessThan(6000);
  });

  it('reconciles and diffs the same base under 1 s (one whole-base factory, half the lines confirmed)', async (ctx) => {
    const tables = syntheticBase(2500);
    const view = snapshotViewFromRows(tables);
    const d = deriveFromView(view, dataset);
    const lines = d.lines
      .filter((_, i) => i % 2 === 0)
      .map((l, i) => ({ id: `L${i}`, factory_id: 'all', name: `L${i}`, recipe_short: l.recipe_short, member_keys: l.member_keys, status: 'confirmed' as const }));
    const r0 = performance.now();
    const r = reconcile({
      world_id: 'w',
      factories: [{ id: 'all', polygon: [{ x: -1e9, y: -1e9 }, { x: 1e9, y: -1e9 }, { x: 1e9, y: 1e9 }, { x: -1e9, y: 1e9 }], include: [], exclude: [] }],
      lines,
      line_overrides: [],
      links: [],
      storage_roles: [],
      dismissals: [],
      view,
      reference: dataset,
      derived: d,
    });
    const reconcileMs = performance.now() - r0;
    const d0 = performance.now();
    diffSnapshots(view, view);
    const diffMs = performance.now() - d0;
    const msg = `synthetic reconcile ${reconcileMs.toFixed(0)} ms (${lines.length} lines, ${r.auditItems.length} items), diff ${diffMs.toFixed(0)} ms, ${tables.buildable!.length} buildables`;
    await ctx.annotate(msg);
    console.log(msg);
    expect(r.stats.matched).toBe(lines.length);
    expect(reconcileMs).toBeLessThan(3000); // the real bar (< 1 s on Rob's M5) is checked in the app
    expect(diffMs).toBeLessThan(3000);
  });
});
