import { describe, expect, it } from 'vitest';
import type { SaveBalance } from '@satisfactories/snapshot-store';
import { UNASSIGNED_ID, balanceNotes, factoryBalance, itemFactoryNetsFromSave, saveRollup, worldSummary } from './saveBalance';

type Group = SaveBalance['world'];

function group(items: Record<string, [number, number]>, sources: Group['sources'] = [], extra: Partial<Group> = {}): Group {
  return {
    items: Object.fromEntries(Object.entries(items).map(([k, [produced, consumed]]) => [k, { produced, consumed }])),
    sources,
    powerMW: 0,
    powerUnknown: 0,
    generationMW: 0,
    machines: sources.reduce((n, s) => n + s.machines, 0),
    byCategory: { production: 0, extractor: 0, generator: 0 },
    sinks: 0,
    notes: {},
    ...extra,
  } as Group;
}

const A = { id: 'a', name: 'Alpha', color: '#f00' };
const B = { id: 'b', name: 'Beta', color: '#0f0' };

const balance: SaveBalance = {
  world: group({ Desc_OreIron_C: [120, 90], Desc_IronIngot_C: [90, 60] }, [], { powerMW: 40, generationMW: 75 }),
  factories: {
    a: group({ Desc_OreIron_C: [120, 30], Desc_IronIngot_C: [30, 0] }, [
      { kind: 'extractor', id: 'Build_MinerMk2_C', item: 'Desc_OreIron_C', dir: 'out', rate: 120, machines: 1 },
      { kind: 'recipe', id: 'Recipe_IngotIron_C', item: 'Desc_IronIngot_C', dir: 'out', rate: 30, machines: 1 },
      { kind: 'recipe', id: 'Recipe_IngotIron_C', item: 'Desc_OreIron_C', dir: 'in', rate: 30, machines: 1 },
    ]),
    b: group({ Desc_OreIron_C: [0, 60], Desc_IronIngot_C: [60, 60] }),
  },
  unassigned: group({}, [], { sinks: 2, powerUnknown: 2, notes: { purity_assumed: 1, contested: 3 } }),
  names: { Desc_OreIron_C: 'Iron Ore', Desc_IronIngot_C: 'Iron Ingot', Recipe_IngotIron_C: 'Iron Ingot', Build_MinerMk2_C: 'Miner Mk.2' },
  deriveMs: null,
  ms: 1,
} as unknown as SaveBalance;

describe('saveBalance', () => {
  it('rolls up world totals by planner name, with factory shares and recipe sources', () => {
    const per = saveRollup(balance, [A, B]);
    expect(per['Iron Ore'].produced).toBe(120);
    expect(per['Iron Ore'].consumed).toBe(90);
    expect(per['Iron Ore'].producers.map((p) => p.id)).toEqual(['a']);
    expect(per['Iron Ore'].consumers.map((p) => [p.id, p.rate])).toEqual([['b', 60], ['a', 30]]);
    expect(per['Iron Ore'].recipes).toEqual([{ factoryId: 'a', recipeId: 'Build_MinerMk2_C', name: 'Miner Mk.2', rate: 120 }]);
    expect(per['Iron Ingot'].recipes.map((r) => r.name)).toEqual(['Iron Ingot']);
  });

  it('splits a factory into produced, needs and spare', () => {
    const fb = factoryBalance(balance.factories.a, balance.names);
    expect(fb.produced.map((n) => n.item)).toEqual(['Iron Ore', 'Iron Ingot']);
    expect(fb.needs).toEqual([]);
    expect(fb.spare.map((n) => [n.item, n.net])).toEqual([['Iron Ore', 90], ['Iron Ingot', 30]]);
    const fbB = factoryBalance(balance.factories.b, balance.names);
    expect(fbB.needs.map((n) => [n.item, n.net])).toEqual([['Iron Ore', -60]]);
    expect(fbB.spare).toEqual([]);
  });

  it('summarises the world and lists factory nets for one item', () => {
    const w = worldSummary(balance);
    expect(w.powerMW).toBe(40);
    expect(w.surplus.map((n) => n.item)).toEqual(['Iron Ore', 'Iron Ingot']);
    expect(w.deficit).toEqual([]);
    const rows = itemFactoryNetsFromSave(balance, 'Desc_OreIron_C', 'deficit', [A, B]);
    expect(rows.map((r) => [r.id, r.net])).toEqual([['b', -60], ['a', 90]]);
    expect(rows.some((r) => r.id === UNASSIGNED_ID)).toBe(false);
  });

  it('words the notes plainly', () => {
    expect(balanceNotes(balance.unassigned)).toEqual([
      '1 extractor at normal purity (the save didn\'t say)',
      '2 machines with unknown power draw, left out of the total',
      '3 machines shared with another factory',
      '2 AWESOME Sinks not counted (they take whatever reaches them)',
    ]);
  });
});
