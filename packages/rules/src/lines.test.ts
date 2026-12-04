import { describe, expect, it } from 'vitest';
import { dataset } from '@satisfactories/reference';
import { derive } from './derive';
import { SnapBuilder } from './test/builder';

/** A 4-splitter bus → 4 Constructors → 4-merger collector. Returns the keys. */
function splitterManifold(s: SnapBuilder, recipe = 'Recipe_IronPlate_C') {
  const feed = s.belt();
  const splitters = [s.splitter(), s.splitter(), s.splitter(), s.splitter()];
  const mergers = [s.merger(), s.merger(), s.merger(), s.merger()];
  const machines = splitters.map(() => s.constructor_(recipe));
  s.link(feed, 'ConveyorAny1', splitters[0], 'Input1');
  for (let i = 0; i < 4; i++) {
    if (i < 3) s.beltBetween(splitters[i], 'Output1', splitters[i + 1], 'Input1');
    s.beltBetween(splitters[i], 'Output2', machines[i], 'Input0');
    s.beltBetween(machines[i], 'Output0', mergers[i], 'Input2');
    if (i < 3) s.beltBetween(mergers[i], 'Output1', mergers[i + 1], 'Input1');
  }
  const out = s.belt();
  s.link(mergers[3], 'Output1', out, 'ConveyorAny0');
  return { feed, splitters, mergers, machines, out };
}

describe('suggestLines', () => {
  it('a 4-splitter → 4-Constructor → 4-merger manifold is one line', () => {
    const s = new SnapBuilder();
    const { machines } = splitterManifold(s);
    const d = derive(s.tables(), dataset);
    expect(d.lines).toHaveLength(1);
    const [line] = d.lines;
    expect(line.recipe_short).toBe('Recipe_IronPlate_C');
    expect(line.recipe_name).toBe('Iron Plate');
    expect(line.member_keys).toEqual([...machines].sort());
    expect(line.input_manifolds).toHaveLength(1);
    expect(line.output_manifolds).toHaveLength(1);
    expect(line.flags).toEqual([]);
    // the whole splitter chain (feed belt included) is one manifold
    const input = d.manifolds.byId.get(line.input_manifolds[0])!;
    expect(input.nodeKeys).toHaveLength(1 + 4 + 3 + 4); // feed + splitters + chain belts + machine belts
    expect(input.downstream).toEqual([...machines].sort());
  });

  it('two same-recipe groups on separate manifolds are two lines with no flags', () => {
    const s = new SnapBuilder();
    splitterManifold(s);
    splitterManifold(s);
    const d = derive(s.tables(), dataset);
    expect(d.lines).toHaveLength(2);
    expect(d.lines.every((l) => l.flags.length === 0)).toBe(true);
    expect(d.lines.every((l) => l.member_keys.length === 4)).toBe(true);
  });

  it('a bus feeding two recipes gives two lines, both flagged bus_multi_recipe', () => {
    const s = new SnapBuilder();
    const bus = s.belt();
    const sp = s.splitter();
    s.link(bus, 'ConveyorAny1', sp, 'Input1');
    const plate = s.constructor_('Recipe_IronPlate_C');
    const rod = s.constructor_('Recipe_IronRod_C');
    s.beltBetween(sp, 'Output1', plate, 'Input0');
    s.beltBetween(sp, 'Output2', rod, 'Input0');
    const d = derive(s.tables(), dataset);
    expect(d.lines.map((l) => l.recipe_short)).toEqual(['Recipe_IronPlate_C', 'Recipe_IronRod_C']);
    expect(d.lines.every((l) => l.flags.includes('bus_multi_recipe'))).toBe(true);
    expect(d.lines[0].input_manifolds).toEqual(d.lines[1].input_manifolds);
  });

  it('the same recipe on a feed only it uses is one line, even with separate output belts', () => {
    const s = new SnapBuilder();
    const bus = s.belt();
    const sp = s.splitter();
    s.link(bus, 'ConveyorAny1', sp, 'Input1');
    const a = s.constructor_();
    const b = s.constructor_();
    s.beltBetween(sp, 'Output1', a, 'Input0');
    s.beltBetween(sp, 'Output2', b, 'Input0');
    s.beltBetween(a, 'Output0', s.storage(), 'Input0');
    const outB = s.belt();
    s.link(b, 'Output0', outB, 'ConveyorAny0');
    const d = derive(s.tables(), dataset);
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0].member_keys).toEqual([a, b].sort());
    expect(d.lines[0].output_manifolds).toHaveLength(2);
    expect(d.lines[0].flags).not.toContain('same_recipe_split_candidate');
  });

  it('pairs feeding their own belts off one shared pipe are one line (the aluminum scrap case)', () => {
    const s = new SnapBuilder();
    const feed = s.belt();
    const sps = [s.splitter(), s.splitter(), s.splitter()];
    s.link(feed, 'ConveyorAny1', sps[0], 'Input1');
    s.beltBetween(sps[0], 'Output1', sps[1], 'Input1');
    s.beltBetween(sps[1], 'Output1', sps[2], 'Input1');
    const machines: string[] = [];
    for (let i = 0; i < 3; i++) {
      const m = s.merger();
      const screws = s.constructor_('Recipe_Screw_C');
      s.beltBetween(m, 'Output1', screws, 'Input0');
      for (const port of ['Output2', 'Output3']) {
        const c = s.constructor_('Recipe_IronRod_C');
        machines.push(c);
        s.beltBetween(sps[i], port, c, 'Input0');
        s.beltBetween(c, 'Output0', m, port === 'Output2' ? 'Input1' : 'Input2');
      }
    }
    const d = derive(s.tables(), dataset);
    const rods = d.lines.filter((l) => l.recipe_short === 'Recipe_IronRod_C');
    expect(rods).toHaveLength(1);
    expect(rods[0].member_keys).toEqual([...machines].sort());
    expect(rods[0].output_manifolds).toHaveLength(3);
  });

  it('the same recipe in two groups on a mixed bus stays split and is flagged', () => {
    const s = new SnapBuilder();
    const bus = s.belt();
    const sp = s.splitter();
    const sp2 = s.splitter();
    s.link(bus, 'ConveyorAny1', sp, 'Input1');
    s.beltBetween(sp, 'Output3', sp2, 'Input1');
    const a = s.constructor_();
    const b = s.constructor_();
    const rod = s.constructor_('Recipe_IronRod_C');
    s.beltBetween(sp, 'Output1', a, 'Input0');
    s.beltBetween(sp, 'Output2', b, 'Input0');
    s.beltBetween(sp2, 'Output1', rod, 'Input0');
    s.beltBetween(a, 'Output0', s.storage(), 'Input0');
    const outB = s.belt();
    s.link(b, 'Output0', outB, 'ConveyorAny0');
    const d = derive(s.tables(), dataset);
    const plates = d.lines.filter((l) => l.recipe_short === 'Recipe_IronPlate_C');
    expect(plates).toHaveLength(2);
    for (const l of plates) expect(l.flags).toEqual(expect.arrayContaining(['same_recipe_split_candidate', 'bus_multi_recipe']));
  });

  it('a storage container between two lines flags both and gives no link', () => {
    const s = new SnapBuilder();
    const rod = s.constructor_('Recipe_IronRod_C');
    const screw = s.constructor_('Recipe_Screw_C');
    const box = s.storage();
    s.beltBetween(rod, 'Output0', box, 'Input0');
    s.beltBetween(box, 'Output0', screw, 'Input0');
    const d = derive(s.tables(), dataset);
    expect(d.lines).toHaveLength(2);
    for (const l of d.lines) expect(l.flags).toContain('storage_in_path');
    expect(d.links).toEqual([]);
  });

  it('an unwired machine is a one-machine suggestion flagged unwired', () => {
    const s = new SnapBuilder();
    const lonely = s.constructor_();
    s.port(lonely, 'Input0', 'conveyor_port', 'unconnected');
    const idle = s.add('Build_ConstructorMk1_C', 'production', { recipe: null });
    const d = derive(s.tables(), dataset);
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0]).toMatchObject({ member_keys: [lonely], flags: ['unwired'], input_manifolds: [], output_manifolds: [] });
    expect(d.idle).toEqual([idle]);
  });

  it('a lift crossing floors is the same manifold', () => {
    const s = new SnapBuilder();
    const smelter = s.add('Build_SmelterMk1_C', 'production', { recipe: 'Recipe_IngotIron_C', z: 0 });
    const plate = s.constructor_('Recipe_IronPlate_C', { z: 2000 });
    const b1 = s.belt({ z: 0 });
    const lift = s.lift({ z: 0 });
    const b2 = s.belt({ z: 2000 });
    s.link(smelter, 'Output0', b1, 'ConveyorAny0')
      .link(b1, 'ConveyorAny1', lift, 'ConveyorAny0')
      .link(lift, 'ConveyorAny1', b2, 'ConveyorAny0')
      .link(b2, 'ConveyorAny1', plate, 'Input0');
    const d = derive(s.tables(), dataset);
    expect(d.manifolds.manifolds).toHaveLength(1);
    expect(d.manifolds.manifolds[0].nodeKeys).toEqual([b1, b2, lift].sort());
    expect(d.links).toHaveLength(1);
    expect(d.links[0]).toMatchObject({ item_short: 'Desc_IronIngot_C', medium: 'belt', source_rate: 30, demand_rate: 30 });
  });

  it('flags partial_ports and direction_inferred', () => {
    const s = new SnapBuilder();
    const water = s.add('Build_WaterPump_C', 'extractor');
    const refinery = s.add('Build_OilRefinery_C', 'production', { recipe: 'Recipe_ResidualPlastic_C' });
    const p1 = s.pipe();
    const p2 = s.pipe();
    // the snapshot doesn't know any pipe direction here
    s.link(p1, 'PipelineConnection0', water, 'FGPipeConnectionFactory', { medium: 'pipe', known: false })
      .link(p1, 'PipelineConnection1', p2, 'PipelineConnection0', { medium: 'pipe', known: false })
      .link(p2, 'PipelineConnection1', refinery, 'PipeInputFactory', { medium: 'pipe', known: false });
    s.port(refinery, 'Input0', 'conveyor_port', 'partial');
    const d = derive(s.tables(), dataset);
    const edges = d.graph.edges;
    expect(edges.filter((e) => e.inferred)).toHaveLength(2); // both boundary edges
    expect(edges.filter((e) => !e.oriented)).toHaveLength(1); // pipe ↔ pipe stays undirected
    const m = d.manifolds.manifolds[0];
    expect(m).toMatchObject({ medium: 'pipe', upstream: [water], downstream: [refinery], undirectedBoundaryEdges: 0 });
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0].flags).toEqual(['direction_inferred', 'partial_ports']);
  });

  it('a pipe port it cannot orient goes into unknown_manifolds', () => {
    const s = new SnapBuilder();
    // Recipe_Plastic_C: fluid in and fluid out, so an unnamed port can't be decided
    const refinery = s.add('Build_OilRefinery_C', 'production', { recipe: 'Recipe_Plastic_C' });
    const p = s.pipe();
    s.link(p, 'PipelineConnection0', refinery, 'FGPipeConnectionFactory', { medium: 'pipe', known: false });
    const d = derive(s.tables(), dataset);
    expect(d.lines[0].unknown_manifolds).toHaveLength(1);
    expect(d.lines[0].flags).toContain('direction_inferred');
    expect(d.manifolds.manifolds[0].undirected).toEqual([refinery]);
  });

  it('two machines joined port to port get a direct manifold', () => {
    const s = new SnapBuilder();
    const a = s.constructor_('Recipe_IronRod_C');
    const b = s.constructor_('Recipe_Screw_C');
    s.link(a, 'Output0', b, 'Input0');
    const d = derive(s.tables(), dataset);
    expect(d.manifolds.manifolds).toHaveLength(1);
    expect(d.manifolds.manifolds[0]).toMatchObject({ direct: true, nodeKeys: [], upstream: [a], downstream: [b] });
    expect(d.links).toHaveLength(1);
  });
});

describe('suggestLineLinks', () => {
  it('links rods to screws with the item and both rates', () => {
    const s = new SnapBuilder();
    const rods = [s.constructor_('Recipe_IronRod_C'), s.constructor_('Recipe_IronRod_C')];
    const screw = s.constructor_('Recipe_Screw_C', { clock: 2 });
    const m = s.merger();
    s.beltBetween(rods[0], 'Output0', m, 'Input1');
    s.beltBetween(rods[1], 'Output0', m, 'Input2');
    s.beltBetween(m, 'Output1', screw, 'Input0');
    const d = derive(s.tables(), dataset);
    expect(d.lines.map((l) => [l.recipe_short, l.member_keys.length])).toEqual([
      ['Recipe_IronRod_C', 2],
      ['Recipe_Screw_C', 1],
    ]);
    expect(d.links).toHaveLength(1);
    expect(d.links[0]).toMatchObject({
      from_line: d.lines[0].fingerprint,
      to_line: d.lines[1].fingerprint,
      item_short: 'Desc_IronRod_C',
      medium: 'belt',
      source_rate: 30, // 2 × 15/min
      demand_rate: 20, // 10/min at 200%
    });
  });

  it('gives no link when the downstream recipe needs none of what upstream makes', () => {
    const s = new SnapBuilder();
    const plate = s.constructor_('Recipe_IronPlate_C');
    const screw = s.constructor_('Recipe_Screw_C');
    s.beltBetween(plate, 'Output0', screw, 'Input0');
    expect(derive(s.tables(), dataset).links).toEqual([]);
  });
});

describe('determinism', () => {
  it('row order does not change the result', () => {
    const s = new SnapBuilder();
    splitterManifold(s);
    splitterManifold(s, 'Recipe_IronRod_C');
    const t = s.tables();
    const a = derive(t, dataset);
    const rev = {
      ...t,
      buildable: [...t.buildable!].reverse(),
      component: [...t.component!].reverse(),
      edge: [...t.edge!].reverse(),
    };
    const b = derive(rev, dataset);
    expect(b.lines).toEqual(a.lines);
    expect(b.links).toEqual(a.links);
    expect(b.manifolds.manifolds).toEqual(a.manifolds.manifolds);
  });
});
