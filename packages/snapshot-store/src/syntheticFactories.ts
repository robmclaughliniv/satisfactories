// Phase 3: small, fully wired factory districts appended to a synthetic snapshot, so the simulated
// import has real line suggestions (several machines on one recipe sharing belts) and links
// between them. The random part of the synthetic snapshot wires machines at random, which only
// gives one-machine suggestions.
//
// One district: 4 Smelters (iron ingot) → merger → a bus of 4 splitters → 4 Constructors (iron
// plate) → merger chain → a storage container → an Assembler (reinforced plate). Variant 'b' (a
// "later save") drops the last Constructor and moves the first Smelter 5 m, for re-import tests.
// Variant 'c' (a later save with more going on, for the live audit e2e): the Smelter moved as in
// 'b'; Smelters 0-1 still feed the bus, Smelters 2-3 now feed their own merger and two new Iron Rod
// Constructors; every Iron Plate Constructor is gone (the bus ends in the storage container); and
// one Smelter with no belts stands beside the district.
import type { BuildableRow, ComponentRow, EdgeRow, SnapshotTables } from '@satisfactories/model';

export type FactoryDistrictOptions = {
  count: number;
  /** World cm of the first district; the rest go on a grid from there. */
  origin?: { x: number; y: number };
  /** Distance between districts, cm. */
  spacing?: number;
  variant?: 'a' | 'b' | 'c';
};

/** Default origin: near the middle of the map, where the e2e tests draw their outlines. */
export const DISTRICT_ORIGIN = { x: 20_000, y: -10_000 };
export const DISTRICT_SPACING = 12_000;

export function appendFactoryDistricts(tables: SnapshotTables, opts: FactoryDistrictOptions): SnapshotTables {
  const buildables = [...(tables.buildable ?? [])];
  const components = [...(tables.component ?? [])];
  const edges = [...(tables.edge ?? [])];
  const snapshotId = buildables[0]?.snapshot_id ?? 'synthetic';
  let nextBuildable = buildables.reduce((m, b) => Math.max(m, b.id), 0) + 1;
  let nextComponent =
    Math.max(
      components.reduce((m, c) => Math.max(m, c.id), 0),
      edges.reduce((m, e) => Math.max(m, e.from_component_id, e.to_component_id), 0),
    ) + 1;
  const origin = opts.origin ?? DISTRICT_ORIGIN;
  const spacing = opts.spacing ?? DISTRICT_SPACING;
  const variant = opts.variant ?? 'a';
  const side = Math.max(1, Math.ceil(Math.sqrt(opts.count)));
  const ports = new Map<string, ComponentRow>();
  const idOf = new Map<string, number>();

  const add = (district: number, role: string, classShort: string, category: BuildableRow['category'], x: number, y: number, recipe: string | null = null) => {
    const key = `Persistent_Level:PersistentLevel.${classShort}_D${district}${role}`;
    const id = nextBuildable++;
    idOf.set(key, id);
    buildables.push({
      id,
      snapshot_id: snapshotId,
      key,
      class_short: classShort,
      class_path: `/Game/FactoryGame/Buildable/${classShort}.${classShort}`,
      category,
      x: x as BuildableRow['x'],
      y: y as BuildableRow['y'],
      z: 0 as BuildableRow['z'],
      qx: 0,
      qy: 0,
      qz: 0,
      qw: 1,
      recipe_short: recipe,
      clock: (category === 'production' ? 1 : null) as BuildableRow['clock'],
      production_boost: category === 'production' ? 1 : null,
      shards: category === 'production' ? 0 : null,
      partial: false,
    });
    return key;
  };
  const port = (key: string, name: string) => {
    const k = `${key}.${name}`;
    let c = ports.get(k);
    if (!c) {
      c = {
        id: nextComponent++,
        snapshot_id: snapshotId,
        key: k,
        parent_id: idOf.get(key)!,
        class_short: 'FGFactoryConnectionComponent',
        kind: 'conveyor_port',
        port_name: name,
        connection_state: 'connected',
      };
      ports.set(k, c);
      components.push(c);
    }
    return c;
  };
  const link = (from: string, fromPort: string, to: string, toPort: string) => {
    const a = port(from, fromPort);
    const b = port(to, toPort);
    edges.push({
      snapshot_id: snapshotId,
      from_component_id: a.id,
      to_component_id: b.id,
      from_buildable_id: a.parent_id,
      to_buildable_id: b.parent_id,
      medium: 'belt',
      direction_known: true,
    } satisfies EdgeRow);
  };
  let belts = 0;
  const beltBetween = (d: number, from: string, fromPort: string, to: string, toPort: string, x: number, y: number) => {
    const belt = add(d, `Belt${belts++}`, 'Build_ConveyorBeltMk1_C', 'logistics', x, y);
    link(from, fromPort, belt, 'ConveyorAny0');
    link(belt, 'ConveyorAny1', to, toPort);
  };

  /** Variant 'c' after the four Smelters and the input merger (see the header). */
  const appendVariantC = (d: number, ox: number, oy: number, smelters: string[], inMerger: string) => {
    for (const s of smelters.slice(0, 2)) beltBetween(d, s, 'Output0', inMerger, 'Input1', ox + 800, oy + 500);
    const box = add(d, 'Storage', 'Build_StorageContainerMk1_C', 'storage', ox + 1200, oy + 4800);
    beltBetween(d, inMerger, 'Output1', box, 'Input0', ox + 1200, oy + 3000);
    const asm = add(d, 'Assembler', 'Build_AssemblerMk1_C', 'production', ox + 1200, oy + 6000, 'Recipe_IronPlateReinforced_C');
    beltBetween(d, box, 'Output0', asm, 'Input0', ox + 1200, oy + 5400);
    const rodMerger = add(d, 'RodMerger', 'Build_ConveyorAttachmentMerger_C', 'logistics', ox + 2800, oy + 1000);
    for (const s of smelters.slice(2)) beltBetween(d, s, 'Output0', rodMerger, 'Input1', ox + 2800, oy + 500);
    const rodSplitter = add(d, 'RodSplitter', 'Build_ConveyorAttachmentSplitter_C', 'logistics', ox + 2800, oy + 2000);
    beltBetween(d, rodMerger, 'Output1', rodSplitter, 'Input1', ox + 2800, oy + 1500);
    for (let i = 0; i < 2; i++) {
      const c = add(d, `RodConstructor${i}`, 'Build_ConstructorMk1_C', 'production', ox + 2400 + i * 800, oy + 3000, 'Recipe_IronRod_C');
      beltBetween(d, rodSplitter, `Output${i + 1}`, c, 'Input0', ox + 2400 + i * 800, oy + 2500);
    }
    add(d, 'LoneSmelter', 'Build_SmelterMk1_C', 'production', ox + 3600, oy + 6000, 'Recipe_IngotIron_C');
  };

  for (let d = 0; d < opts.count; d++) {
    const ox = origin.x + (d % side) * spacing;
    const oy = origin.y + Math.floor(d / side) * spacing;
    belts = 0;
    const smelters = [0, 1, 2, 3].map((i) =>
      add(d, `Smelter${i}`, 'Build_SmelterMk1_C', 'production', ox + i * 800 + (variant !== 'a' && i === 0 ? 500 : 0), oy, 'Recipe_IngotIron_C'),
    );
    const inMerger = add(d, 'InMerger', 'Build_ConveyorAttachmentMerger_C', 'logistics', ox + 1200, oy + 1000);
    if (variant === 'c') {
      appendVariantC(d, ox, oy, smelters, inMerger);
      continue;
    }
    for (const s of smelters) beltBetween(d, s, 'Output0', inMerger, 'Input1', ox + 1200, oy + 500);
    let prev = inMerger;
    const constructors: string[] = [];
    const nConstructors = variant === 'b' ? 3 : 4;
    for (let i = 0; i < nConstructors; i++) {
      const sp = add(d, `Splitter${i}`, 'Build_ConveyorAttachmentSplitter_C', 'logistics', ox + i * 800, oy + 2000);
      beltBetween(d, prev, 'Output1', sp, 'Input1', ox + i * 800, oy + 1500);
      const c = add(d, `Constructor${i}`, 'Build_ConstructorMk1_C', 'production', ox + i * 800, oy + 3000, 'Recipe_IronPlate_C');
      beltBetween(d, sp, 'Output2', c, 'Input0', ox + i * 800, oy + 2500);
      constructors.push(c);
      prev = sp;
    }
    let collector = add(d, 'OutMerger0', 'Build_ConveyorAttachmentMerger_C', 'logistics', ox, oy + 4000);
    constructors.forEach((c, i) => {
      beltBetween(d, c, 'Output0', collector, 'Input2', ox + i * 800, oy + 3500);
      const next = add(d, `OutMerger${i + 1}`, 'Build_ConveyorAttachmentMerger_C', 'logistics', ox + (i + 1) * 800, oy + 4000);
      beltBetween(d, collector, 'Output1', next, 'Input1', ox + i * 800 + 400, oy + 4000);
      collector = next;
    });
    const box = add(d, 'Storage', 'Build_StorageContainerMk1_C', 'storage', ox + 1200, oy + 4800);
    beltBetween(d, collector, 'Output1', box, 'Input0', ox + 1200, oy + 4400);
    const asm = add(d, 'Assembler', 'Build_AssemblerMk1_C', 'production', ox + 1200, oy + 6000, 'Recipe_IronPlateReinforced_C');
    beltBetween(d, box, 'Output0', asm, 'Input0', ox + 1200, oy + 5400);
  }
  return { ...tables, buildable: buildables, component: components, edge: edges };
}
