// Resource nodes on the map (Dec 2026 play feedback): the resources and purities the Nodes
// dropdown lists, their labels and colours, the per-resource counts, and what an extractor's
// popup says about the node under it. No MapLibre or geo code here: the filter bar (startup
// bundle) and the machine popup import it.
import type { ResourceNodePoint } from '@satisfactories/snapshot-store';

export type NodePurity = ResourceNodePoint['purity'];

/**
 * One entry per resource a node can hold, in the order the dropdown lists them. Colours are picked
 * for the dark map image and to stay apart from each other, not taken from the item icons (several
 * ores share a hue there).
 */
export const RESOURCE_OPTIONS: readonly { resource: string; label: string; color: string }[] = [
  { resource: 'Desc_OreIron_C', label: 'Iron Ore', color: '#E06C5A' },
  { resource: 'Desc_OreCopper_C', label: 'Copper Ore', color: '#F09A3E' },
  { resource: 'Desc_Stone_C', label: 'Limestone', color: '#E8E2CF' },
  { resource: 'Desc_Coal_C', label: 'Coal', color: '#8A8F99' },
  { resource: 'Desc_OreGold_C', label: 'Caterium Ore', color: '#F5CF4B' },
  { resource: 'Desc_RawQuartz_C', label: 'Raw Quartz', color: '#F08BD6' },
  { resource: 'Desc_Sulfur_C', label: 'Sulfur', color: '#B8E04E' },
  { resource: 'Desc_OreBauxite_C', label: 'Bauxite', color: '#C9784B' },
  { resource: 'Desc_OreUranium_C', label: 'Uranium', color: '#5BE07A' },
  { resource: 'Desc_SAM_C', label: 'SAM', color: '#A77BF0' },
  { resource: 'Desc_LiquidOil_C', label: 'Crude Oil', color: '#6B7BF0' },
  { resource: 'Desc_Water_C', label: 'Water', color: '#4FC3F7' },
  { resource: 'Desc_NitrogenGas_C', label: 'Nitrogen Gas', color: '#B9E6F0' },
  { resource: 'Desc_GeothermalEnergy_C', label: 'Geothermal', color: '#FF6B3D' },
];

export const RESOURCE_KINDS: readonly string[] = RESOURCE_OPTIONS.map((o) => o.resource);

const OPTION_BY_RESOURCE = new Map(RESOURCE_OPTIONS.map((o) => [o.resource, o]));

/** A resource the list doesn't know (a modded one) still gets a readable name and a grey dot. */
export function resourceLabel(resource: string): string {
  return (
    OPTION_BY_RESOURCE.get(resource)?.label ??
    resource
      .replace(/^Desc_/, '')
      .replace(/_C$/, '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  );
}
export function resourceColor(resource: string): string {
  return OPTION_BY_RESOURCE.get(resource)?.color ?? '#9097A1';
}

export const NODE_PURITIES: readonly NodePurity[] = ['impure', 'normal', 'pure'];
export const PURITY_LABEL: Record<NodePurity, string> = { impure: 'Impure', normal: 'Normal', pure: 'Pure' };

/** How many nodes of each resource the save has, for the dropdown's counts and greyed-out rows. */
export function resourceCounts(nodes: readonly ResourceNodePoint[] | null): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(RESOURCE_KINDS.map((r) => [r, 0]));
  for (const n of nodes ?? []) out[n.resource_short] = (out[n.resource_short] ?? 0) + 1;
  return out;
}

// ---- What an extractor's popup says about its node ------------------------------------------

/** The resource and purity rows of an extractor's popup. `purity` null = the popup shows `purityNote` instead. */
export type ExtractorNodeInfo = { resource: string; purity: string | null; purityNote?: string };

/** Pressurizers sit on a well's core, which has no purity; the satellites round it are this close. */
const WELL_RADIUS_CM = 20_000;

/**
 * Looks up the node under an extractor. Miners, oil pumps, well extractors and geothermal
 * generators are linked to their node at import. Water extractors sit on water, not a node. A
 * resource well pressurizer sits on the well's core, so it takes the resource of the nearest
 * satellite; purity is per satellite, so it shows none.
 */
export function createExtractorNodeLookup(nodes: readonly ResourceNodePoint[]) {
  const byExtractor = new Map<string, ResourceNodePoint>();
  const satellites: ResourceNodePoint[] = [];
  for (const n of nodes) {
    if (n.extractor_key) byExtractor.set(n.extractor_key, n);
    if (n.key.includes('FrackingSatellite')) satellites.push(n);
  }
  return (p: { key: string; class_short: string; x: number; y: number }): ExtractorNodeInfo | null => {
    if (p.class_short === 'Build_WaterPump_C') return { resource: 'Water', purity: null };
    if (p.class_short === 'Build_FrackingSmasher_C') {
      let best: ResourceNodePoint | null = null;
      let bestD = WELL_RADIUS_CM;
      for (const s of satellites) {
        const d = Math.hypot(s.x - p.x, s.y - p.y);
        if (d <= bestD) {
          best = s;
          bestD = d;
        }
      }
      return best ? { resource: resourceLabel(best.resource_short), purity: null, purityNote: 'Set per satellite' } : null;
    }
    const n = byExtractor.get(p.key);
    return n ? { resource: resourceLabel(n.resource_short), purity: PURITY_LABEL[n.purity] } : null;
  };
}

// ---- The Nodes dropdown's state --------------------------------------------------------------

/** Which nodes the map draws. No resources picked = the layer is off. */
export type NodeFilter = { resources: readonly string[]; purities: readonly NodePurity[]; hideOccupied: boolean };

/** Every node shown, occupied ones drawn faded: what the dropdown's All link turns on. */
export const DEFAULT_NODE_FILTER: NodeFilter = { resources: RESOURCE_KINDS, purities: NODE_PURITIES, hideOccupied: false };

/** How the map opens: no nodes, since every node at once is distracting. Purities stay all on, so
 *  ticking one resource shows all of its nodes. */
export const INITIAL_NODE_FILTER: NodeFilter = { ...DEFAULT_NODE_FILTER, resources: [] };
