/**
 * Unit tests from small save excerpts. Object shapes follow `@etothepii/satisfactory-file-parser`
 * 4.1.2's JSON output for the public test saves in etothepii4/satisfactory-file-parser
 * (commit 9574911, src/test/*.sav): Release-032 (SV46), 265 (SV46, modded), Ported-11-to-12-Exp
 * (SV58) and Another-1-2 (SV60). Instance ids are shortened; property names and nesting are as
 * the library writes them.
 */
import { ImportReportSchema, SnapshotRowSchema } from '@satisfactories/model';
import { dataset } from '@satisfactories/reference';
import { describe, expect, it } from 'vitest';
import { mapSave } from './mapSave';
import type { SaveObjectLike } from './saveLike';
import {
  CLS,
  component,
  entity,
  enumProp,
  floatProp,
  header,
  intProp,
  key,
  objProp,
  opts,
  parsed,
  saveOf,
  stack,
  stacks,
} from './test/fixtures';

const run = (objects: SaveObjectLike[], o = opts()) => mapSave(parsed(saveOf(objects)), header(), dataset, o);

/** A smelter with input/output ports, both inventories and a potential inventory, as on Release-032. */
function smelter(id: string, props: Record<string, unknown> = {}, at = { x: 100, y: 200, z: 300 }) {
  const suffixes = ['InputInventory', 'OutputInventory', 'InventoryPotential', 'Input0', 'Output0', 'PowerInput'];
  return [
    entity(CLS.smelter, id, {
      mCurrentRecipe: objProp('mCurrentRecipe', '/Game/FactoryGame/Recipes/Smelter/Recipe_IngotIron.Recipe_IngotIron_C'),
      mInputInventory: objProp('mInputInventory', key(`${id}.InputInventory`)),
      mOutputInventory: objProp('mOutputInventory', key(`${id}.OutputInventory`)),
      mInventoryPotential: objProp('mInventoryPotential', key(`${id}.InventoryPotential`)),
      ...props,
    }, suffixes, at),
    component(CLS.inventory, id, 'InputInventory', { mInventoryStacks: stacks(stack('/Game/FactoryGame/Resource/RawResources/OreIron/Desc_OreIron.Desc_OreIron_C', 42)) }),
    component(CLS.inventory, id, 'OutputInventory', { mInventoryStacks: stacks(stack('', 0)) }),
    component(CLS.inventory, id, 'InventoryPotential', { mInventoryStacks: stacks() }),
    component(CLS.factoryConn, id, 'Input0'),
    component(CLS.factoryConn, id, 'Output0'),
    component(CLS.power, id, 'PowerInput'),
  ];
}

/** A belt whose ConveyorAny0 (input end) and ConveyorAny1 (output end) are linked as given. */
function belt(id: string, any0To?: string, any1To?: string) {
  return [
    entity(CLS.belt, id, {}, ['ConveyorAny0', 'ConveyorAny1']),
    component(CLS.factoryConn, id, 'ConveyorAny0', any0To ? { mConnectedComponent: objProp('mConnectedComponent', key(any0To)) } : {}),
    component(CLS.factoryConn, id, 'ConveyorAny1', any1To ? { mConnectedComponent: objProp('mConnectedComponent', key(any1To)) } : {}),
  ];
}

/** Links `a` → `b` both ways, as the game writes it (mConnectedComponent is symmetric on every test save). */
function link(objects: SaveObjectLike[], a: string, b: string) {
  for (const [from, to] of [[a, b], [b, a]]) {
    const o = objects.find((x) => x.instanceName === key(from))!;
    o.properties.mConnectedComponent = objProp('mConnectedComponent', key(to));
  }
}

describe('snapshot row and report', () => {
  it('fills the snapshot row from the header and options, and the report validates', () => {
    const { snapshot, report } = mapSave(parsed(saveOf(smelter('Build_SmelterMk1_C_1')), { parseMs: 99.6 }), header({ buildVersion: 520140, isModdedSave: true }), dataset, opts());
    expect(SnapshotRowSchema.omit({ status: true }).parse(snapshot)).toMatchObject({
      id: 'snap-1',
      save_identifier: 'test-world',
      build_version: '520140',
      parse_ms: 100,
      has_mods: true,
      file_size: 1234,
    });
    expect(ImportReportSchema.safeParse(report).success).toBe(true);
    expect(report.hasMods).toBe(true);
    expect(report.reference).toEqual({ datasetId: dataset.datasetId, buildVersion: dataset.buildVersion, saveIsNewer: false });
    expect(Object.keys(report.mapTimings)).toEqual(expect.arrayContaining(['buildable', 'component', 'edge', 'foundation_tile']));
  });

  it('flags a save newer than a dataset that records its build', () => {
    const { report } = mapSave(parsed(saveOf([])), header({ buildVersion: 600000 }), { ...dataset, buildVersion: 500000 }, opts());
    expect(report.reference.saveIsNewer).toBe(true);
  });

  it('adds parser warnings to its own', () => {
    const { report, snapshot } = mapSave(
      parsed(saveOf([]), { warnings: { rawBytesObjects: 2, trailingDataObjects: 3, messages: ['bad object'], total: 7 } }),
      header(),
      dataset,
      opts(),
    );
    expect(report.warnings.rawBytesObjects).toBe(2);
    expect(report.warnings.trailingDataObjects).toBe(3);
    expect(report.warnings.sample).toContain('bad object');
    expect(report.warnings.total).toBeGreaterThanOrEqual(7);
    expect(snapshot.warning_count).toBe(report.warnings.total);
  });

  it('never throws on objects with odd or missing fields', () => {
    const odd = [
      { typePath: '/Game/X/Build_Weird.Build_Weird_C', instanceName: key('Build_Weird_C_1'), properties: { mCurrentRecipe: { type: 'ObjectProperty', value: null } } },
      { typePath: '/Script/FactoryGame.FGMapManager', instanceName: key('MapManager'), properties: { mMapMarkers: { type: 'ArrayProperty', values: [null, { properties: {} }] } } },
      { typePath: '/Script/FactoryGame.FGLightweightBuildableSubsystem', instanceName: key('LW'), properties: {}, specialProperties: { type: 'x', buildables: [{}, { typeReference: null, instances: [{}] }] } },
      { typePath: '/Game/FactoryGame/Buildable/Vehicle/Train/-Shared/BP_Train.BP_Train_C', instanceName: key('BP_Train_C_1'), properties: { TimeTable: objProp('TimeTable', key('Nowhere')) } },
    ] as unknown as SaveObjectLike[];
    expect(() => run(odd)).not.toThrow();
  });
});

describe('buildable', () => {
  it('reads position, rotation, recipe and defaults clock, boost and shards', () => {
    const { tables } = run(smelter('Build_SmelterMk1_C_1'));
    expect(tables.buildable).toHaveLength(1);
    expect(tables.buildable![0]).toMatchObject({
      id: 1,
      key: key('Build_SmelterMk1_C_1'),
      class_short: 'Build_SmelterMk1_C',
      category: 'production',
      x: 100,
      y: 200,
      z: 300,
      qw: 1,
      recipe_short: 'Recipe_IngotIron_C',
      clock: 1, // mCurrentPotential is left out at 100% (Release-032)
      production_boost: 1,
      shards: 0,
      partial: false,
    });
  });

  it('reads clock, boost and shards from mCurrentPotential, mCurrentProductionBoost and the potential inventory', () => {
    const objects = smelter('Build_SmelterMk1_C_1', {
      mCurrentPotential: floatProp('mCurrentPotential', 2.5),
      mCurrentProductionBoost: floatProp('mCurrentProductionBoost', 2),
    });
    const pot = objects.find((o) => o.instanceName.endsWith('.InventoryPotential'))!;
    pot.properties.mInventoryStacks = stacks(
      stack('/Game/FactoryGame/Resource/Environment/Crystal/Desc_CrystalShard.Desc_CrystalShard_C', 1),
      stack('/Game/FactoryGame/Resource/Environment/Crystal/Desc_CrystalShard.Desc_CrystalShard_C', 1),
      stack('/Game/FactoryGame/Resource/Environment/Crystal/Desc_CrystalShard.Desc_CrystalShard_C', 1),
      stack('/Game/FactoryGame/Prototype/WAT/Desc_WAT1.Desc_WAT1_C', 1),
    );
    const { tables } = run(objects);
    expect(tables.buildable![0]).toMatchObject({ clock: 2.5, production_boost: 2, shards: 3 });
    expect(tables.inventory_item!.filter((i) => i.role === 'potential').map((i) => i.item_short)).toEqual([
      'Desc_CrystalShard_C',
      'Desc_CrystalShard_C',
      'Desc_CrystalShard_C',
      'Desc_WAT1_C',
    ]);
  });

  it('falls back to the class prefix, keeps known buildings in other, and lists the rest as unresolved', () => {
    const { tables, report } = run([
      entity('/Game/FactoryGame/Buildable/Factory/StorageContainerMk1/Build_StorageContainerMk1.Build_StorageContainerMk1_C', 'Build_StorageContainerMk1_C_1'),
      entity('/Game/FactoryGame/Buildable/Factory/PowerPoleMk1/Build_PowerPoleMk1.Build_PowerPoleMk1_C', 'Build_PowerPoleMk1_C_1'),
      entity('/Game/FactoryGame/Buildable/Factory/Train/Station/Build_TrainStation.Build_TrainStation_C', 'Build_TrainStation_C_1'),
      entity('/Game/FactoryGame/Buildable/Factory/MinerMK1/Build_MinerMk1.Build_MinerMk1_C', 'Build_MinerMk1_C_1'),
      entity('/Game/FactoryGame/Buildable/Building/Foundation/Build_Foundation_8x4_01.Build_Foundation_8x4_01_C', 'Build_Foundation_8x4_01_C_1'),
      entity('/Game/FactoryGame/Buildable/Factory/HubTerminal/Build_HubTerminal.Build_HubTerminal_C', 'Build_HubTerminal_C_1'),
      entity('/Game/FactoryGame/Buildable/Factory/ConveyorMonitor/Build_ConveyorMonitor.Build_ConveyorMonitor_C', 'Build_ConveyorMonitor_C_1'),
      entity('/Game/FactoryGame/Buildable/Factory/PipelineFlowIndicator/Build_PipelineFlowIndicator.Build_PipelineFlowIndicator_C', 'Build_PipelineFlowIndicator_C_1'),
      // modded, from 265.sav
      entity('/SS_Mod/Builders/WireFence/Build_WireFence_Wall_8x2.Build_WireFence_Wall_8x2_C', 'Build_WireFence_Wall_8x2_C_1'),
      entity('/SS_Mod/Builders/WireFence/Build_WireFence_Wall_8x2.Build_WireFence_Wall_8x2_C', 'Build_WireFence_Wall_8x2_C_2'),
      entity('/Mod/Belts/Build_Beltmk7.build_Beltmk7_C', 'build_Beltmk7_C_1'),
      // vehicles
      entity('/Game/FactoryGame/Buildable/Vehicle/Tractor/BP_Tractor.BP_Tractor_C', 'BP_Tractor_C_1'),
      // not buildables
      entity('/Game/FactoryGame/Buildable/Vehicle/Train/-Shared/BP_Train.BP_Train_C', 'BP_Train_C_1'),
      entity('/Game/FactoryGame/Character/Player/BP_PlayerState.BP_PlayerState_C', 'BP_PlayerState_C_1'),
    ]);
    const cat = Object.fromEntries(tables.buildable!.map((b) => [b.class_short, b.category]));
    expect(cat).toEqual({
      Build_StorageContainerMk1_C: 'storage',
      Build_PowerPoleMk1_C: 'power',
      Build_TrainStation_C: 'station',
      Build_MinerMk1_C: 'extractor',
      Build_Foundation_8x4_01_C: 'other',
      Build_HubTerminal_C: 'other',
      Build_ConveyorMonitor_C: 'other',
      Build_PipelineFlowIndicator_C: 'other',
      Build_WireFence_Wall_8x2_C: 'other',
      build_Beltmk7_C: 'logistics',
      BP_Tractor_C: 'vehicle',
    });
    expect(report.unresolvedClasses).toEqual({
      top: [{ classPath: '/SS_Mod/Builders/WireFence/Build_WireFence_Wall_8x2.Build_WireFence_Wall_8x2_C', classShort: 'Build_WireFence_Wall_8x2_C', count: 2 }],
      distinct: 1,
      total: 2,
    });
    expect(tables.unknown_object!.map((u) => u.reason)).toEqual(['unknown_class', 'unknown_class']);
    expect(report.categories).toMatchObject({ other: 6, vehicle: 1, storage: 1 });
  });

  it('resolves aliased reference buildings (Build_GeneratorIntegratedBiomass_C)', () => {
    const { tables } = run([entity('/Game/FactoryGame/Buildable/Factory/GeneratorBiomass/Build_GeneratorIntegratedBiomass.Build_GeneratorIntegratedBiomass_C', 'Build_GeneratorIntegratedBiomass_C_1')]);
    expect(tables.buildable![0].category).toBe('generator');
  });

  it('counts unresolved production-like buildables in unresolvedProductionShare', () => {
    const { report } = run([
      ...smelter('Build_SmelterMk1_C_1'),
      entity('/Mod/X/Build_ModSmelter.Build_ModSmelter_C', 'Build_ModSmelter_C_1', {
        mCurrentRecipe: objProp('mCurrentRecipe', '/Mod/X/Recipe_ModIngot.Recipe_ModIngot_C'),
      }),
    ]);
    expect(report.unresolvedProductionShare).toBe(0.5);
  });
});

describe('trailing data and partial', () => {
  it('treats four zero bytes as fully read and anything else as partial', () => {
    const objects = smelter('Build_SmelterMk1_C_1');
    const { report: clean } = run(objects);
    expect(clean.partial).toEqual({ buildables: 0, components: 0 });
    expect(clean.warnings.sample.some((m) => m.startsWith('Objects ending in four zero bytes'))).toBe(true);

    objects.find((o) => o.instanceName.endsWith('.Output0'))!.trailingData = [1, 0, 0, 0, 7];
    const { tables, report, snapshot } = run(objects);
    expect(report.partial).toEqual({ buildables: 1, components: 1 });
    expect(tables.buildable![0].partial).toBe(true);
    expect(tables.component!.find((c) => c.port_name === 'Output0')!.connection_state).toBe('partial');
    expect(tables.unknown_object).toEqual([expect.objectContaining({ key: key('Build_SmelterMk1_C_1.Output0'), reason: 'trailing_data' })]);
    expect(snapshot.partial_count).toBe(2);
  });

  it('records raw bytes ahead of trailing data', () => {
    const o = entity(CLS.constructor, 'Build_ConstructorMk1_C_1', { mBlob: { type: 'StructProperty', name: 'mBlob', rawBytes: [1, 2, 3] } });
    o.trailingData = [9, 9];
    const { tables } = run([o]);
    expect(tables.unknown_object![0].reason).toBe('raw_bytes');
    expect(tables.buildable![0].partial).toBe(true);
  });

  it('caps stored unknown objects and reports the total', () => {
    const objects = Array.from({ length: 5 }, (_, i) => entity('/Mod/X/Build_Thing.Build_Thing_C', `Build_Thing_C_${i}`));
    const { tables, report } = run(objects, opts({ unknownObjectCap: 2 }));
    expect(tables.unknown_object).toHaveLength(2);
    expect(report.unknownObjects).toEqual({ total: 5, stored: 2 });
  });
});

describe('component, edge and inventory', () => {
  it('names ports from the instance suffix and sets kinds', () => {
    const { tables } = run(smelter('Build_SmelterMk1_C_1'));
    const kinds = Object.fromEntries(tables.component!.map((c) => [c.port_name, c.kind]));
    expect(kinds).toEqual({
      InputInventory: 'inventory',
      OutputInventory: 'inventory',
      InventoryPotential: 'potential',
      Input0: 'conveyor_port',
      Output0: 'conveyor_port',
      PowerInput: 'power',
    });
    expect(tables.component!.every((c) => c.parent_id === 1)).toBe(true);
    expect(tables.component!.find((c) => c.kind === 'power')!.connection_state).toBeNull();
  });

  it('builds one belt edge per connected pair, ordered output → input', () => {
    // smelter A Output0 → belt (Any0 … Any1) → smelter B Input0
    const objects = [...smelter('Build_SmelterMk1_C_A'), ...belt('Build_ConveyorBeltMk1_C_1'), ...smelter('Build_SmelterMk1_C_B')];
    link(objects, 'Build_SmelterMk1_C_A.Output0', 'Build_ConveyorBeltMk1_C_1.ConveyorAny0');
    link(objects, 'Build_ConveyorBeltMk1_C_1.ConveyorAny1', 'Build_SmelterMk1_C_B.Input0');
    const { tables, report } = run(objects);
    const name = new Map(tables.component!.map((c) => [c.id, tables.buildable![c.parent_id - 1].key.split('.').pop() + '.' + c.port_name]));
    expect(tables.edge!.map((e) => [name.get(e.from_component_id), name.get(e.to_component_id), e.medium, e.direction_known])).toEqual([
      ['Build_SmelterMk1_C_A.Output0', 'Build_ConveyorBeltMk1_C_1.ConveyorAny0', 'belt', true],
      ['Build_ConveyorBeltMk1_C_1.ConveyorAny1', 'Build_SmelterMk1_C_B.Input0', 'belt', true],
    ]);
    expect(report.ports).toEqual({ connected: 4, unconnected: 2 });
  });

  it('orders belt-to-belt links by ConveyorAny1 (output end) → ConveyorAny0 (input end)', () => {
    const objects = [...belt('Build_ConveyorBeltMk1_C_1'), ...belt('Build_ConveyorBeltMk1_C_2')];
    link(objects, 'Build_ConveyorBeltMk1_C_2.ConveyorAny0', 'Build_ConveyorBeltMk1_C_1.ConveyorAny1');
    const { tables } = run(objects);
    expect(tables.edge).toHaveLength(1);
    expect(tables.edge![0]).toMatchObject({ from_buildable_id: 1, to_buildable_id: 2, direction_known: true });
  });

  it('uses mDirection when the save has it (SV46 lifts)', () => {
    const objects = [...belt('Build_ConveyorLiftMk1_C_1'), ...belt('Build_ConveyorBeltMk1_C_2')];
    objects[0].typePath = '/Game/FactoryGame/Buildable/Factory/ConveyorLiftMk1/Build_ConveyorLiftMk1.Build_ConveyorLiftMk1_C';
    // On the lift, ConveyorAny0 is marked as the output here.
    objects[1].properties.mDirection = enumProp('mDirection', 'EFactoryConnectionDirection', 'FCD_OUTPUT');
    objects[2].properties.mDirection = enumProp('mDirection', 'EFactoryConnectionDirection', 'FCD_INPUT');
    link(objects, 'Build_ConveyorLiftMk1_C_1.ConveyorAny0', 'Build_ConveyorBeltMk1_C_2.ConveyorAny0');
    const { tables } = run(objects);
    expect(tables.edge![0]).toMatchObject({ from_buildable_id: 1, to_buildable_id: 2, direction_known: true });
  });

  it('keeps pipe edges between two bidirectional ports with direction_known false', () => {
    const objects = [
      entity(CLS.pipe, 'Build_Pipeline_C_1', {}, ['PipelineConnection0', 'PipelineConnection1']),
      component(CLS.pipeConn, 'Build_Pipeline_C_1', 'PipelineConnection0'),
      component(CLS.pipeConn, 'Build_Pipeline_C_1', 'PipelineConnection1'),
      entity('/Game/FactoryGame/Buildable/Factory/PipeJunction/Build_PipelineJunction_Cross.Build_PipelineJunction_Cross_C', 'Build_PipelineJunction_Cross_C_1', {}, ['Connection0']),
      component(CLS.pipeConn, 'Build_PipelineJunction_Cross_C_1', 'Connection0'),
      entity('/Game/FactoryGame/Buildable/Factory/OilRefinery/Build_OilRefinery.Build_OilRefinery_C', 'Build_OilRefinery_C_1', {}, ['PipeInputFactory']),
      component(CLS.pipeFactory, 'Build_OilRefinery_C_1', 'PipeInputFactory'),
    ];
    link(objects, 'Build_Pipeline_C_1.PipelineConnection0', 'Build_PipelineJunction_Cross_C_1.Connection0');
    link(objects, 'Build_Pipeline_C_1.PipelineConnection1', 'Build_OilRefinery_C_1.PipeInputFactory');
    const { tables } = run(objects);
    expect(tables.edge!.map((e) => [e.medium, e.direction_known, e.to_buildable_id])).toEqual([
      ['pipe', false, 2],
      ['pipe', true, 3],
    ]);
  });

  it('stores a port whose target is missing as unconnected and warns', () => {
    const objects = belt('Build_ConveyorBeltMk1_C_1', 'Gone_C_1.Input0');
    const { tables, report } = run(objects);
    expect(tables.component!.map((c) => c.connection_state)).toEqual(['unconnected', 'unconnected']);
    expect(tables.edge).toEqual([]);
    expect(report.warnings.sample.some((m) => m.startsWith('Ports whose mConnectedComponent'))).toBe(true);
  });

  it('writes inventory rows with roles and skips empty slots', () => {
    const { tables } = run(smelter('Build_SmelterMk1_C_1'));
    expect(tables.inventory_item).toEqual([
      { snapshot_id: 'snap-1', buildable_id: 1, role: 'input', slot: 0, item_short: 'Desc_OreIron_C', count: 42 },
    ]);
  });

  it('finds components listed only by parentEntityName', () => {
    const e = entity(CLS.constructor, 'Build_ConstructorMk1_C_1', {}, []);
    const c = component(CLS.factoryConn, 'Build_ConstructorMk1_C_1', 'Output0');
    const { tables } = run([e, c]);
    expect(tables.component!.map((x) => x.port_name)).toEqual(['Output0']);
  });
});

describe('resource_node', () => {
  const node = (id: string, props: Record<string, unknown>, at = { x: 10, y: 20, z: 30 }) =>
    entity('/Game/FactoryGame/Resource/BP_ResourceNode.BP_ResourceNode_C', id, props, [], at);

  it('reads overrides first (randomised saves) and links the extractor', () => {
    const { tables } = run([
      node('BP_ResourceNode11', {
        mPurityOverride: enumProp('mPurityOverride', 'EResourcePurity', 'RP_Inpure'),
        mResourceClassOverride: objProp('mResourceClassOverride', '/Game/FactoryGame/Resource/RawResources/Coal/Desc_Coal.Desc_Coal_C'),
      }),
      entity(CLS.minerMk1, 'Build_MinerMk1_C_1', { mExtractableResource: objProp('mExtractableResource', key('BP_ResourceNode11')) }),
    ]);
    expect(tables.resource_node).toEqual([
      { snapshot_id: 'snap-1', key: key('BP_ResourceNode11'), resource_short: 'Desc_Coal_C', purity: 'impure', x: 10, y: 20, z: 30, extractor_id: 1 },
    ]);
  });

  it('fills ordinary saves from the bundled node list: by name, then by position', () => {
    const at = { x: -278906, y: -186363, z: 338 };
    const { tables, report } = run([
      // In the list by name (limestone, pure). The save's position is kept.
      node('BP_ResourceNode11', {}),
      // Renamed in 1.2; 1.3 m from BP_ResourceNode11, so it resolves to the same node.
      node('BP_ResourceNode20_UAID_04D9F5D42711A7C902_1245462149', {}, at),
      // Neither name nor position known: skipped and counted.
      node('BP_ResourceNode_Modded', {}, { x: 1, y: 2, z: 3 }),
      entity('/Game/FactoryGame/Resource/BP_ResourceNodeGeyser.BP_ResourceNodeGeyser_C', 'BP_ResourceNodeGeyser_C_UAID_40B076DF2F79ADDD01_1602669012', {}, [], at),
      entity('/Game/FactoryGame/Resource/BP_FrackingSatellite.BP_FrackingSatellite_C', 'BP_FrackingSatellite13', {}, [], at),
      // Cores have no purity: not a resource_node row.
      entity('/Game/FactoryGame/Resource/BP_FrackingCore.BP_FrackingCore_C', 'BP_FrackingCore2', {}, [], at),
    ]);
    const rows = tables.resource_node!.map((r) => [r.key.split('.').pop(), r.resource_short, r.purity, r.x]);
    expect(rows).toEqual([
      ['BP_ResourceNode11', 'Desc_Stone_C', 'pure', 10],
      ['BP_ResourceNode20_UAID_04D9F5D42711A7C902_1245462149', 'Desc_Stone_C', 'pure', at.x],
      ['BP_ResourceNodeGeyser_C_UAID_40B076DF2F79ADDD01_1602669012', 'Desc_GeothermalEnergy_C', 'pure', at.x],
      ['BP_FrackingSatellite13', 'Desc_NitrogenGas_C', 'pure', at.x],
    ]);
    expect(report.warnings.sample.some((m) => m.startsWith('Resource nodes not in the bundled node list') && m.endsWith('(1)'))).toBe(true);
  });
});

describe('foundation_tile', () => {
  it('folds lightweight foundations and floors into 16 m tiles and counts other architecture', () => {
    const at = (x: number, y: number, z: number) => ({ transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, translation: { x, y, z }, scale3d: { x: 1, y: 1, z: 1 } } });
    const subsystem: SaveObjectLike = {
      typePath: '/Script/FactoryGame.FGLightweightBuildableSubsystem',
      instanceName: key('LightweightBuildableSubsystem'),
      properties: {},
      specialProperties: {
        type: 'BuildableSubsystemSpecialProperties',
        buildables: [
          {
            typeReference: { levelName: '', pathName: '/Game/FactoryGame/Buildable/Building/Foundation/Build_Foundation_8x4_01.Build_Foundation_8x4_01_C' },
            instances: [at(-80800, 248000, -2800), at(-80500, 248500, -2750), at(0, 0, 0)],
          },
          {
            typeReference: { levelName: '', pathName: '/Game/FactoryGame/Buildable/Building/Floor/Build_Flat_Frame_01.Build_Flat_Frame_01_C' },
            instances: [at(-1, -1, -1)],
          },
          {
            typeReference: { levelName: '', pathName: '/Game/FactoryGame/Buildable/Building/Wall/Build_Wall_8x4_01.Build_Wall_8x4_01_C' },
            instances: [at(0, 0, 0), at(0, 0, 0)],
          },
        ],
      },
    };
    const { tables, report } = run([subsystem]);
    expect(tables.foundation_tile).toEqual([
      { snapshot_id: 'snap-1', tile_x: -51, tile_y: 155, z_bucket: -28, count: 2 },
      { snapshot_id: 'snap-1', tile_x: 0, tile_y: 0, z_bucket: 0, count: 1 },
      { snapshot_id: 'snap-1', tile_x: -1, tile_y: -1, z_bucket: -1, count: 1 },
    ]);
    expect(report.foundations).toEqual({ lightweightInstances: 6, tiled: 4, otherArchitecture: 2 });
  });
});

describe('map_marker', () => {
  it('reads FGMapManager.mMapMarkers (265.sav shape)', () => {
    const marker = (id: number | null, name: string) => ({
      type: 'MapMarker',
      properties: {
        ...(id === null ? {} : { MarkerID: { type: 'ByteProperty', name: 'MarkerID', value: { type: 'None', value: id } } }),
        Location: {
          type: 'StructProperty',
          name: 'Location',
          value: { type: 'Vector_NetQuantize', properties: { X: { type: 'DoubleProperty', value: -47865.7 }, Y: { type: 'DoubleProperty', value: 256375.7 }, Z: { type: 'DoubleProperty', value: -3814.5 } } },
        },
        Name: { type: 'StrProperty', name: 'Name', value: name },
        IconID: intProp('IconID', 661),
      },
    });
    const mm: SaveObjectLike = {
      typePath: '/Script/FactoryGame.FGMapManager',
      instanceName: key('MapManager'),
      properties: { mMapMarkers: { type: 'StructArrayProperty', name: 'mMapMarkers', values: [marker(0, 'Mass Storage'), marker(null, 'No id')] } },
    };
    const { tables } = run([mm]);
    expect(tables.map_marker).toEqual([
      { snapshot_id: 'snap-1', id: '0', name: 'Mass Storage', x: -47865.7, y: 256375.7, z: -3814.5, icon: '661' },
      { snapshot_id: 'snap-1', id: '1', name: 'No id', x: -47865.7, y: 256375.7, z: -3814.5, icon: '661' },
    ]);
  });
});

describe('transport (schema v4)', () => {
  const STATION = '/Game/FactoryGame/Buildable/Factory/Train/Station/Build_TrainStation.Build_TrainStation_C';
  const DOCK = '/Game/FactoryGame/Buildable/Factory/Train/Station/Build_TrainDockingStation.Build_TrainDockingStation_C';
  const EMPTY = '/Game/FactoryGame/Buildable/Factory/Train/Station/Build_TrainPlatformEmpty.Build_TrainPlatformEmpty_C';
  const PLATFORM_CONN = '/Script/FactoryGame.FGTrainPlatformConnection';
  const text = (name: string, value: string) => ({ type: 'TextProperty', name, value: { flags: 18, historyType: 255, hasCultureInvariantString: true, value } });

  /** Station — empty platform — freight platform, chained by PlatformConnection0/1 (265.sav). */
  function railYard(): SaveObjectLike[] {
    const conn = (parent: string, n: number, to?: string) =>
      component(PLATFORM_CONN, parent, `PlatformConnection${n}`, to ? { mConnectedTo: objProp('mConnectedTo', key(to)) } : {});
    return [
      entity(STATION, 'Build_TrainStation_C_1', {}, ['PlatformConnection0', 'PlatformConnection1']),
      conn('Build_TrainStation_C_1', 0),
      conn('Build_TrainStation_C_1', 1, 'Build_TrainPlatformEmpty_C_1.PlatformConnection0'),
      entity(EMPTY, 'Build_TrainPlatformEmpty_C_1', {}, ['PlatformConnection0', 'PlatformConnection1']),
      conn('Build_TrainPlatformEmpty_C_1', 0, 'Build_TrainStation_C_1.PlatformConnection1'),
      conn('Build_TrainPlatformEmpty_C_1', 1, 'Build_TrainDockingStation_C_1.PlatformConnection0'),
      entity(DOCK, 'Build_TrainDockingStation_C_1', { mIsInLoadMode: { type: 'BoolProperty', name: 'mIsInLoadMode', value: false } }, ['PlatformConnection0', 'PlatformConnection1']),
      conn('Build_TrainDockingStation_C_1', 0, 'Build_TrainPlatformEmpty_C_1.PlatformConnection1'),
      conn('Build_TrainDockingStation_C_1', 1),
      entity(STATION, 'Build_TrainStation_C_2'),
      { typePath: '/Script/FactoryGame.FGTrainStationIdentifier', instanceName: key('FGTrainStationIdentifier_1'), properties: { mStation: objProp('mStation', key('Build_TrainStation_C_1')), mStationName: text('mStationName', 'DB Headquarter') } },
      { typePath: '/Script/FactoryGame.FGTrainStationIdentifier', instanceName: key('FGTrainStationIdentifier_2'), properties: { mStation: objProp('mStation', key('Build_TrainStation_C_2')), mStationName: text('mStationName', 'Kyiv') } },
      {
        typePath: '/Game/FactoryGame/Buildable/Vehicle/Train/-Shared/BP_Train.BP_Train_C',
        instanceName: key('BP_Train_C_1'),
        properties: { mTrainName: text('mTrainName', 'Transit Train'), TimeTable: objProp('TimeTable', key('FGRailroadTimeTable_1')) },
      },
      {
        typePath: '/Script/FactoryGame.FGRailroadTimeTable',
        instanceName: key('FGRailroadTimeTable_1'),
        properties: {
          mStops: {
            type: 'StructArrayProperty',
            name: 'mStops',
            values: ['FGTrainStationIdentifier_1', 'FGTrainStationIdentifier_2'].map((s) => ({
              type: 'TimeTableStop',
              properties: {
                Station: objProp('Station', key(s)),
                DockingRuleSet: {
                  type: 'StructProperty',
                  name: 'DockingRuleSet',
                  value: { type: 'TrainDockingRuleSet', properties: { DockingDefinition: enumProp('DockingDefinition', 'ETrainDockingDefinition', 'TDD_LoadUnloadOnce'), DockForDuration: floatProp('DockForDuration', 15) } },
                },
              },
            })),
          },
        },
      },
    ] as SaveObjectLike[];
  }

  function drones(): SaveObjectLike[] {
    const D = '/Game/FactoryGame/Buildable/Factory/DroneStation/Build_DroneStation.Build_DroneStation_C';
    const info = (n: number, paired?: number) => ({
      typePath: '/Script/FactoryGame.FGDroneStationInfo',
      instanceName: key(`FGDroneStationInfo_${n}`),
      properties: {
        mStation: objProp('mStation', key(`Build_DroneStation_C_${n}`)),
        mBuildingTag: { type: 'StrProperty', name: 'mBuildingTag', value: `Port ${n}` },
        ...(paired ? { mPairedStation: objProp('mPairedStation', key(`FGDroneStationInfo_${paired}`)) } : {}),
      },
    });
    return [entity(D, 'Build_DroneStation_C_1'), entity(D, 'Build_DroneStation_C_2'), info(1, 2), info(2)] as SaveObjectLike[];
  }

  it('reads stations, platforms, a train timetable and a drone route', () => {
    const { tables, report } = run([...railYard(), ...drones()]);
    expect(tables.station!.map((s) => [s.type, s.name])).toEqual([
      ['train', 'DB Headquarter'],
      ['train', 'Kyiv'],
      ['drone', 'Port 1'],
      ['drone', 'Port 2'],
    ]);
    expect(tables.platform).toEqual([
      { snapshot_id: 'snap-1', key: key('Build_TrainDockingStation_C_1'), station_key: key('Build_TrainStation_C_1'), index: 2, medium: 'solid', mode: 'unload', smoothed_rate: null },
    ]);
    expect(tables.vehicle).toEqual([{ snapshot_id: 'snap-1', key: key('BP_Train_C_1'), type: 'train', name: 'Transit Train' }]);
    expect(tables.timetable_stop!.map((s) => [s.seq, s.station_key, JSON.parse(s.rules_json)])).toEqual([
      [0, key('Build_TrainStation_C_1'), { DockingDefinition: 'TDD_LoadUnloadOnce', DockForDuration: 15 }],
      [1, key('Build_TrainStation_C_2'), { DockingDefinition: 'TDD_LoadUnloadOnce', DockForDuration: 15 }],
    ]);
    expect(tables.vehicle_route_station!.map((s) => [s.seq, s.inferred])).toEqual([[0, false], [1, false]]);
    expect(tables.station!.map((s) => s.mode)).toEqual([null, null, null, null]);
    expect(tables.drone_route).toEqual([
      { snapshot_id: 'snap-1', port_key: key('Build_DroneStation_C_1'), destination_port_key: key('Build_DroneStation_C_2'), trip_seconds: null, items_in_per_trip: null, items_out_per_trip: null },
    ]);
    expect(report.provisionalTransport).toEqual({ included: true, missingPaths: [] });
  });

  it('gives a platform between two stations one row, owned by the nearer station (CeedaPak)', () => {
    const conn = (parent: string, n: number, to?: string) =>
      component(PLATFORM_CONN, parent, `PlatformConnection${n}`, to ? { mConnectedTo: objProp('mConnectedTo', key(to)) } : {});
    // Station A — dock 1 — dock 2 — station B: dock 1 is nearer A, dock 2 is nearer B.
    const objects = [
      entity(STATION, 'Build_TrainStation_C_A', {}, ['PlatformConnection0', 'PlatformConnection1']),
      conn('Build_TrainStation_C_A', 0),
      conn('Build_TrainStation_C_A', 1, 'Build_TrainDockingStation_C_1.PlatformConnection0'),
      entity(DOCK, 'Build_TrainDockingStation_C_1', {}, ['PlatformConnection0', 'PlatformConnection1']),
      conn('Build_TrainDockingStation_C_1', 0, 'Build_TrainStation_C_A.PlatformConnection1'),
      conn('Build_TrainDockingStation_C_1', 1, 'Build_TrainDockingStation_C_2.PlatformConnection0'),
      entity(DOCK, 'Build_TrainDockingStation_C_2', {}, ['PlatformConnection0', 'PlatformConnection1']),
      conn('Build_TrainDockingStation_C_2', 0, 'Build_TrainDockingStation_C_1.PlatformConnection1'),
      conn('Build_TrainDockingStation_C_2', 1, 'Build_TrainStation_C_B.PlatformConnection1'),
      entity(STATION, 'Build_TrainStation_C_B', {}, ['PlatformConnection0', 'PlatformConnection1']),
      conn('Build_TrainStation_C_B', 0),
      conn('Build_TrainStation_C_B', 1, 'Build_TrainDockingStation_C_2.PlatformConnection1'),
    ] as SaveObjectLike[];
    const { tables } = run(objects);
    expect(tables.platform!.map((p) => [p.key, p.station_key, p.index])).toEqual([
      [key('Build_TrainDockingStation_C_1'), key('Build_TrainStation_C_A'), 1],
      [key('Build_TrainDockingStation_C_2'), key('Build_TrainStation_C_B'), 1],
    ]);
  });

  it('reads a platform with no mIsInLoadMode as load, with the load rate (spike round 3)', () => {
    const objects = railYard().map((o) =>
      o.instanceName === key('Build_TrainDockingStation_C_1')
        ? { ...o, properties: { mSmoothedLoadRate: floatProp('mSmoothedLoadRate', 13.75), mSmoothedUnloadRate: floatProp('mSmoothedUnloadRate', 2) } }
        : o,
    ) as SaveObjectLike[];
    const { tables } = run(objects);
    expect(tables.platform!.map((p) => [p.mode, p.smoothed_rate])).toEqual([['load', 13.75]]);
  });

  it('reads truck stations, their mode and the trucks that docked there', () => {
    const TS = '/Game/FactoryGame/Buildable/Factory/TruckStation/Build_TruckStation.Build_TruckStation_C';
    const TRUCK = '/Game/FactoryGame/Buildable/Vehicle/Truck/BP_Truck.BP_Truck_C';
    const truckRef = (name: string) => ({ levelName: 'Persistent_Level', pathName: name ? key(name) : '' });
    const docked = (...trucks: string[]) => ({
      mDockingVehicleStatistics: { type: 'MapProperty', name: 'mDockingVehicleStatistics', values: trucks.map((t) => [truckRef(t), { type: 'DockingVehicleStatistics', properties: {} }]) },
    });
    const dockInfo = (n: number) => ({
      typePath: '/Script/FactoryGame.FGDockingStationInfo',
      instanceName: key(`FGDockingStationInfo_${n}`),
      properties: { mStation: objProp('mStation', key(`Build_TruckStation_C_${n}`)) },
    });
    const objects = [
      entity(TS, 'Build_TruckStation_C_1', docked('BP_Truck_C_1')),
      entity(TS, 'Build_TruckStation_C_2', { mIsInLoadMode: { type: 'BoolProperty', name: 'mIsInLoadMode', value: false }, ...docked('BP_Truck_C_1', '') }),
      dockInfo(1),
      dockInfo(2),
      entity(TRUCK, 'BP_Truck_C_1'),
    ] as SaveObjectLike[];
    const { tables, report } = run(objects);
    expect(tables.station!.map((s) => [s.type, s.mode])).toEqual([['truck', 'load'], ['truck', 'unload']]);
    expect(tables.vehicle_route_station!.map((r) => [r.vehicle_key, r.seq, r.station_key, r.inferred])).toEqual([
      [key('BP_Truck_C_1'), 0, key('Build_TruckStation_C_1'), true],
      [key('BP_Truck_C_1'), 1, key('Build_TruckStation_C_2'), true],
    ]);
    expect(report.provisionalTransport.missingPaths).toEqual([]);
  });

  it('averages a drone port\'s latest trips onto its route', () => {
    const trip = (secs: number, inc: number, out: number) => ({
      type: 'DroneTripInformation',
      properties: { TripDuration: floatProp('TripDuration', secs), IncomingItemCount: { type: 'IntProperty', name: 'IncomingItemCount', value: inc }, OutgoingItemCount: { type: 'IntProperty', name: 'OutgoingItemCount', value: out } },
    });
    const objects = drones().map((o) =>
      o.instanceName === key('FGDroneStationInfo_1')
        ? { ...o, properties: { ...o.properties, mLatestDroneTrips: { type: 'StructArrayProperty', name: 'mLatestDroneTrips', values: [trip(100, 400, 0), trip(120, 500, 10)] } } }
        : o,
    ) as SaveObjectLike[];
    const { tables } = run(objects);
    expect(tables.drone_route!.map((d) => [d.trip_seconds, d.items_in_per_trip, d.items_out_per_trip])).toEqual([[110, 450, 5]]);
  });

  it('leaves tables empty and lists what is missing instead of throwing', () => {
    const objects = railYard().filter((o) => !o.typePath.endsWith('FGRailroadTimeTable'));
    const { tables, report } = run(objects);
    expect(tables.timetable_stop).toEqual([]);
    expect(report.provisionalTransport.missingPaths).toContain('BP_Train_C.properties.TimeTable');
  });

  it('skips the transport tables when includeProvisionalTransport is false', () => {
    const { tables, report } = run([...railYard(), ...drones()], opts({ includeProvisionalTransport: false }));
    expect(tables.station).toBeUndefined();
    expect(tables.vehicle).toBeUndefined();
    expect(report.provisionalTransport).toEqual({ included: false, missingPaths: [] });
  });
});
