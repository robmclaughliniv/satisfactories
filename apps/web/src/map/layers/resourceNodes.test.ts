import { describe, expect, it } from 'vitest';
import type { ResourceNodePoint } from '@satisfactories/snapshot-store';
import { MAP_CALIBRATION } from '../calibration';
import { getRememberedNodeFilter, nodeFilterLabel, rememberNodeFilter } from '../filterBar';
import {
  DEFAULT_NODE_FILTER,
  INITIAL_NODE_FILTER,
  RESOURCE_KINDS,
  RESOURCE_OPTIONS,
  createExtractorNodeLookup,
  resourceCounts,
  resourceLabel,
  resourceNodePopupLines,
  resourceNodesGeoJSON,
} from './resourceNodes';

const toLngLat = (m: { u: number; v: number }) => [m.u, m.v] as [number, number];

const node = (o: Partial<ResourceNodePoint>): ResourceNodePoint => ({
  key: 'Persistent_Level:PersistentLevel.BP_ResourceNode1',
  resource_short: 'Desc_OreIron_C',
  purity: 'normal',
  x: 0,
  y: 0,
  z: 1000,
  extractor_key: null,
  extractor_class: null,
  ...o,
});

const nodes: ResourceNodePoint[] = [
  node({ key: 'L.BP_ResourceNode1', purity: 'pure', extractor_key: 'L.Build_MinerMk3_C_1', extractor_class: 'Build_MinerMk3_C' }),
  node({ key: 'L.BP_ResourceNode2', resource_short: 'Desc_Coal_C', purity: 'impure', x: 5000 }),
  node({ key: 'L.BP_FrackingSatellite1', resource_short: 'Desc_NitrogenGas_C', purity: 'pure', x: 100_000, y: 100_000 }),
  node({ key: 'L.BP_FrackingSatellite2', resource_short: 'Desc_Water_C', purity: 'impure', x: 300_000, y: 0 }),
];

describe('resource options', () => {
  it('lists each resource once with a colour, and names unknown ones readably', () => {
    expect(new Set(RESOURCE_KINDS).size).toBe(RESOURCE_OPTIONS.length);
    for (const o of RESOURCE_OPTIONS) expect(o.color).toMatch(/^#[0-9A-F]{6}$/i);
    expect(resourceLabel('Desc_OreGold_C')).toBe('Caterium Ore');
    expect(resourceLabel('Desc_ModdedOre_C')).toBe('Modded Ore');
  });

  it('counts nodes per resource', () => {
    const c = resourceCounts(nodes);
    expect(c.Desc_OreIron_C).toBe(1);
    expect(c.Desc_Coal_C).toBe(1);
    expect(c.Desc_OreUranium_C).toBe(0);
    expect(resourceCounts(null).Desc_OreIron_C).toBe(0);
  });
});

describe('createExtractorNodeLookup', () => {
  const lookup = createExtractorNodeLookup(nodes);
  it('reads the node linked to a miner', () => {
    expect(lookup({ key: 'L.Build_MinerMk3_C_1', class_short: 'Build_MinerMk3_C', x: 0, y: 0 })).toEqual({ resource: 'Iron Ore', purity: 'Pure' });
    expect(lookup({ key: 'L.Build_MinerMk3_C_9', class_short: 'Build_MinerMk3_C', x: 0, y: 0 })).toBeNull();
  });
  it('says Water for a water extractor, with no purity', () => {
    expect(lookup({ key: 'w', class_short: 'Build_WaterPump_C', x: 0, y: 0 })).toEqual({ resource: 'Water', purity: null });
  });
  it('gives a pressurizer the nearest satellite resource, purity per satellite', () => {
    expect(lookup({ key: 'p', class_short: 'Build_FrackingSmasher_C', x: 95_000, y: 110_000 })).toEqual({
      resource: 'Nitrogen Gas',
      purity: null,
      purityNote: 'Set per satellite',
    });
    expect(lookup({ key: 'p', class_short: 'Build_FrackingSmasher_C', x: 200_000, y: 200_000 })).toBeNull();
  });
  it('says nothing for other machines', () => {
    expect(lookup({ key: 'c', class_short: 'Build_ConstructorMk1_C', x: 0, y: 0 })).toBeNull();
  });
});

describe('resourceNodesGeoJSON', () => {
  it('draws every node with the default filter, marking occupied ones', () => {
    const fc = resourceNodesGeoJSON(nodes, DEFAULT_NODE_FILTER, MAP_CALIBRATION, toLngLat);
    expect(fc.features).toHaveLength(4);
    expect(fc.features[0].properties).toMatchObject({ resource: 'Desc_OreIron_C', purity: 'pure', occupied: true, extractor: 'Build_MinerMk3_C' });
    expect(fc.features[1].properties.occupied).toBe(false);
    expect(fc.features[0].properties.color).not.toBe(fc.features[1].properties.color);
  });
  it('filters by resource, purity and occupancy', () => {
    const by = (f: Partial<typeof DEFAULT_NODE_FILTER>) =>
      resourceNodesGeoJSON(nodes, { ...DEFAULT_NODE_FILTER, ...f }, MAP_CALIBRATION, toLngLat).features.map((x) => x.properties.key);
    expect(by({ resources: ['Desc_Coal_C'] })).toEqual(['L.BP_ResourceNode2']);
    expect(by({ purities: ['pure'] })).toEqual(['L.BP_ResourceNode1', 'L.BP_FrackingSatellite1']);
    expect(by({ hideOccupied: true })).not.toContain('L.BP_ResourceNode1');
    expect(by({ resources: [] })).toEqual([]);
    expect(resourceNodesGeoJSON(null, DEFAULT_NODE_FILTER, MAP_CALIBRATION, toLngLat).features).toEqual([]);
  });
});

describe('resourceNodePopupLines', () => {
  it('names the node, its purity, what mines it and its height', () => {
    expect(resourceNodePopupLines({ key: 'L.BP_ResourceNode1', resource: 'Desc_OreIron_C', purity: 'pure', extractor: 'Build_MinerMk3_C', z: 12_345 })).toEqual([
      'Iron Ore node',
      'Purity: Pure',
      'Extractor: Miner Mk.3',
      'Height: 123.5 m',
    ]);
    expect(resourceNodePopupLines({ key: 'L.BP_FrackingSatellite1', resource: 'Desc_NitrogenGas_C', purity: 'impure', extractor: null })).toEqual([
      'Nitrogen Gas well satellite',
      'Purity: Impure',
      'Free: nothing built on it',
    ]);
    // MapLibre turns a null property into the string "null"
    expect(resourceNodePopupLines({ key: 'x', resource: 'Desc_Coal_C', purity: 'normal', extractor: 'null' as never })[2]).toBe('Free: nothing built on it');
    expect(resourceNodePopupLines({})).toEqual([]);
  });
});

describe('Nodes dropdown state', () => {
  it('labels the button', () => {
    const n = RESOURCE_KINDS.length;
    expect(nodeFilterLabel(DEFAULT_NODE_FILTER, n, resourceLabel)).toBe('All');
    expect(nodeFilterLabel({ ...DEFAULT_NODE_FILTER, resources: [] }, n, resourceLabel)).toBe('Off');
    expect(nodeFilterLabel({ ...DEFAULT_NODE_FILTER, resources: ['Desc_SAM_C'] }, n, resourceLabel)).toBe('SAM');
    expect(nodeFilterLabel({ ...DEFAULT_NODE_FILTER, resources: ['Desc_SAM_C', 'Desc_Coal_C'] }, n, resourceLabel)).toBe(`2 of ${n}`);
    expect(nodeFilterLabel({ ...DEFAULT_NODE_FILTER, hideOccupied: true }, n, resourceLabel)).toBe('Some');
  });
  it('remembers the filter for the session, starting with nodes off', () => {
    expect(getRememberedNodeFilter()).toEqual(INITIAL_NODE_FILTER);
    expect(getRememberedNodeFilter().resources).toEqual([]);
    expect(nodeFilterLabel(INITIAL_NODE_FILTER, RESOURCE_KINDS.length, resourceLabel)).toBe('Off');
    rememberNodeFilter({ resources: ['Desc_Coal_C'], purities: ['pure'], hideOccupied: true });
    expect(getRememberedNodeFilter()).toEqual({ resources: ['Desc_Coal_C'], purities: ['pure'], hideOccupied: true });
    rememberNodeFilter(INITIAL_NODE_FILTER);
  });
});
