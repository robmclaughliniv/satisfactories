import { describe, expect, it } from 'vitest';
import { dataset } from '@satisfactories/reference';
import { BuildableRowSchema, ComponentRowSchema, EdgeRowSchema } from '@satisfactories/model';
import { deriveLines } from './lines';
import { generateSyntheticSnapshot } from './synthetic';
import { appendFactoryDistricts } from './syntheticFactories';

describe('appendFactoryDistricts', () => {
  const base = generateSyntheticSnapshot({ saveIdentifier: 's', size: { buildables: 200, edges: 300, foundationTiles: 10, components: 100, resourceNodes: 5, unknownObjects: 0 }, seed: 3 });

  it('adds wired lines of several machines with links between them', () => {
    const tables = appendFactoryDistricts(base.tables, { count: 2 });
    const d = deriveLines(tables, dataset);
    const mine = d.lines.filter((l) => l.member_keys.some((k) => k.includes('_D0')));
    const byRecipe = Object.fromEntries(mine.map((l) => [l.recipe_short, l.member_keys.length]));
    expect(byRecipe).toMatchObject({ Recipe_IngotIron_C: 4, Recipe_IronPlate_C: 4, Recipe_IronPlateReinforced_C: 1 });
    const fps = new Set(mine.map((l) => l.fingerprint));
    expect(d.links.filter((k) => fps.has(k.from_line) && fps.has(k.to_line)).length).toBeGreaterThan(0);
  });

  it('variant b drops a Constructor and moves a Smelter', () => {
    const a = appendFactoryDistricts(base.tables, { count: 1 });
    const b = appendFactoryDistricts(base.tables, { count: 1, variant: 'b' });
    const keys = (t: typeof a) => new Set(t.buildable!.map((x) => x.key));
    expect([...keys(a)].filter((k) => !keys(b).has(k)).some((k) => k.includes('Constructor3'))).toBe(true);
    const sm = (t: typeof a) => t.buildable!.find((x) => x.key.endsWith('_D0Smelter0'))!.x;
    expect(Number(sm(b)) - Number(sm(a))).toBe(500);
  });

  it('keeps ids unique', () => {
    const t = appendFactoryDistricts(base.tables, { count: 3 });
    expect(new Set(t.buildable!.map((b) => b.id)).size).toBe(t.buildable!.length);
    expect(new Set(t.component!.map((c) => c.id)).size).toBe(t.component!.length);
    const pairs = t.edge!.map((e) => `${e.from_component_id}:${e.to_component_id}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    for (const b of t.buildable!) BuildableRowSchema.parse(b);
    for (const c of t.component!) ComponentRowSchema.parse(c);
    for (const e of t.edge!) EdgeRowSchema.parse(e);
  });
});

describe('appendFactoryDistricts variant c', () => {
  const base = generateSyntheticSnapshot({ saveIdentifier: 's', size: { buildables: 50, edges: 0, foundationTiles: 0, components: 0, resourceNodes: 0, unknownObjects: 0 }, seed: 3 });
  it('splits the Smelters, drops the Iron Plate Constructors, adds Iron Rods and a lone Smelter', () => {
    const d = deriveLines(appendFactoryDistricts(base.tables, { count: 1, variant: 'c' }), dataset);
    const mine = d.lines.filter((l) => l.member_keys.some((k) => k.includes('_D0')));
    const shape = mine.map((l) => `${l.recipe_short}:${l.member_keys.length}${l.flags.includes('unwired') ? ':unwired' : ''}`).sort();
    expect(shape).toEqual([
      'Recipe_IngotIron_C:1:unwired',
      'Recipe_IngotIron_C:2',
      'Recipe_IngotIron_C:2',
      'Recipe_IronPlateReinforced_C:1',
      'Recipe_IronRod_C:2',
    ]);
    const smelter = mine.filter((l) => l.recipe_short === 'Recipe_IngotIron_C' && l.member_keys.length === 2);
    expect(smelter.map((l) => l.member_keys.map((k) => k.slice(-8)).sort())).toEqual(
      expect.arrayContaining([['Smelter0', 'Smelter1'], ['Smelter2', 'Smelter3']]),
    );
  });
});
