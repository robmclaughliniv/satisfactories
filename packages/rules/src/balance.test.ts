import { describe, expect, it } from 'vitest';
import type { InventoryItemRow, ResourceNodeRow } from '@satisfactories/model';
import { dataset } from '@satisfactories/reference';
import { worldBalance } from './balance';
import { worldMembership } from './membership';
import { snapshotViewFromRows } from './view';
import { SnapBuilder } from './test/builder';

const node = (extractor_id: number, resource_short: string, purity: ResourceNodeRow['purity']): ResourceNodeRow =>
  ({ snapshot_id: 't', key: `node${extractor_id}`, resource_short, purity, x: 0, y: 0, z: 0, extractor_id }) as ResourceNodeRow;
const inv = (buildable_id: number, role: InventoryItemRow['role'], item_short: string, slot = 0): InventoryItemRow => ({
  snapshot_id: 't',
  buildable_id,
  role,
  slot,
  item_short,
  count: 1,
});

function setup(build: (b: SnapBuilder) => void) {
  const b = new SnapBuilder();
  build(b);
  const view = snapshotViewFromRows(b.tables());
  return { view, id: (key: string) => view.byKey.get(key)!.id };
}

describe('worldBalance', () => {
  it('nets a miner → smelter → constructor chain', () => {
    let miner = '';
    const { view, id } = setup((b) => {
      miner = b.add('Build_MinerMk1_C', 'extractor');
      b.add('Build_SmelterMk1_C', 'production', { recipe: 'Recipe_IngotIron_C' });
      b.add('Build_SmelterMk1_C', 'production', { recipe: 'Recipe_IngotIron_C' });
      b.constructor_('Recipe_IronPlate_C');
    });
    const r = worldBalance({ view, reference: dataset, nodes: [node(id(miner), 'Desc_OreIron_C', 'normal')] });
    expect(r.world.items.Desc_OreIron_C).toEqual({ produced: 60, consumed: 60 });
    expect(r.world.items.Desc_IronIngot_C).toEqual({ produced: 60, consumed: 30 });
    expect(r.world.items.Desc_IronPlate_C).toEqual({ produced: 20, consumed: 0 });
    expect(r.world.machines).toBe(4);
    expect(r.world.byCategory).toEqual({ production: 3, extractor: 1, generator: 0 });
    expect(r.world.powerMW).toBeCloseTo(5 + 4 + 4 + 4, 9);
    expect(r.world.notes).toEqual({});
    expect(r.unassigned).toEqual(r.world);
    expect(r.factories).toEqual({});
  });

  it('scales extractors by purity and clock, and assumes normal purity without a node', () => {
    let pure = '';
    let unknown = '';
    const { view, id } = setup((b) => {
      pure = b.add('Build_MinerMk2_C', 'extractor', { clock: 1.5 });
      unknown = b.add('Build_MinerMk1_C', 'extractor');
    });
    const r = worldBalance({
      view,
      reference: dataset,
      nodes: [node(id(pure), 'Desc_OreCopper_C', 'pure')],
      inventory: [inv(id(unknown), 'output', 'Desc_Stone_C')],
    });
    expect(r.world.items.Desc_OreCopper_C.produced).toBeCloseTo(120 * 2 * 1.5, 9);
    expect(r.world.items.Desc_Stone_C.produced).toBe(60);
    expect(r.world.notes).toEqual({ purity_assumed: 1 });
  });

  it('counts water extractors without purity, and notes extractors with no resource', () => {
    const { view } = setup((b) => {
      b.add('Build_WaterPump_C', 'extractor');
      b.add('Build_MinerMk1_C', 'extractor');
    });
    const r = worldBalance({ view, reference: dataset });
    expect(r.world.items.Desc_Water_C.produced).toBe(120);
    expect(r.world.notes).toEqual({ resource_unknown: 1 });
  });

  it('burns fuel in generators, reports their MW apart, and never adds it to power draw', () => {
    let coal = '';
    let nuke = '';
    const { view, id } = setup((b) => {
      coal = b.add('Build_GeneratorCoal_C', 'generator');
      nuke = b.add('Build_GeneratorNuclear_C', 'generator');
      b.add('Build_GeneratorBiomass_C', 'generator');
    });
    const r = worldBalance({
      view,
      reference: dataset,
      inventory: [inv(id(coal), 'fuel', 'Desc_Coal_C'), inv(id(nuke), 'fuel', 'Desc_NuclearFuelRod_C')],
    });
    expect(r.world.items.Desc_Coal_C.consumed).toBeCloseTo(15, 9);
    expect(r.world.items.Desc_Water_C.consumed).toBeCloseTo(45 + 240, 9);
    expect(r.world.items.Desc_NuclearFuelRod_C.consumed).toBeCloseTo(0.2, 9);
    expect(r.world.items.Desc_NuclearWaste_C.produced).toBeCloseTo(10, 9);
    expect(r.world.generationMW).toBe(75 + 2500 + 30);
    expect(r.world.powerMW).toBe(0);
    expect(r.world.notes).toEqual({ fuel_unknown: 1 });
  });

  it('splits by factory, counts contested machines in both, and keeps sinks out of the nets', () => {
    let a = '';
    let shared = '';
    const { view } = setup((b) => {
      a = b.constructor_('Recipe_IronPlate_C', { x: 0, y: 0 });
      shared = b.constructor_('Recipe_IronRod_C', { x: 500, y: 0 });
      b.constructor_('Recipe_IronPlate_C', { x: 5000, y: 5000 });
      b.add('Build_ResourceSink_C', 'other', { x: 5000, y: 5000 });
    });
    const membership = worldMembership(view, [
      { id: 'f1', polygon: null, include: [a, shared], exclude: [] },
      { id: 'f2', polygon: null, include: [shared], exclude: [] },
      { id: 'f3', polygon: null, include: [], exclude: [] },
    ]);
    const r = worldBalance({ view, reference: dataset, membership });
    expect(Object.keys(r.factories)).toEqual(['f1', 'f2', 'f3']);
    expect(r.factories.f1.machines).toBe(2);
    expect(r.factories.f1.notes).toEqual({ contested: 1 });
    expect(r.factories.f2.items).toEqual({ Desc_IronIngot_C: { produced: 0, consumed: 15 }, Desc_IronRod_C: { produced: 15, consumed: 0 } });
    expect(r.factories.f3.machines).toBe(0);
    expect(r.unassigned.machines).toBe(1);
    expect(r.unassigned.sinks).toBe(1);
    expect(r.world.machines).toBe(3);
    expect(r.world.sources.find((s) => s.item === 'Desc_IronPlate_C')).toEqual({
      kind: 'recipe',
      id: 'Recipe_IronPlate_C',
      item: 'Desc_IronPlate_C',
      dir: 'out',
      rate: 40,
      machines: 2,
    });
  });
});
