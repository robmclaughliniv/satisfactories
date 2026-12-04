/**
 * The game world's resource nodes, wells and geysers: instance name → resource, purity and position.
 *
 * Ordinary saves store every node actor (with its position) but not what it yields; that comes from
 * the map. Saves with resource overrides (randomised nodes) write `mResourceClassOverride` and
 * `mPurityOverride`, and those win over this table. Source and checks: `sources/README.md`.
 *
 * Kept out of the package's main entry (`@satisfactories/reference/world-nodes`) so the ~50 KB table
 * only loads where a save is imported.
 */
import rows from '../data/world-nodes.json';

export type WorldNodeKind = 'node' | 'well' | 'core' | 'geyser';
export type WorldNodePurity = 'impure' | 'normal' | 'pure';

export type WorldNode = {
  /** Short instance name, e.g. `BP_ResourceNode620` (the part after `PersistentLevel.`). */
  id: string;
  kind: WorldNodeKind;
  /** Item descriptor, e.g. `Desc_OreIron_C`. Geysers are `Desc_GeothermalEnergy_C`. */
  resource: string;
  /** `null` for well cores (the pressurizer's spot), which have no purity of their own. */
  purity: WorldNodePurity | null;
  /** Game cm. */
  x: number;
  y: number;
  z: number;
};

/** Save actor class → kind. */
export const WORLD_NODE_CLASSES: Record<string, WorldNodeKind> = {
  BP_ResourceNode_C: 'node',
  BP_FrackingSatellite_C: 'well',
  BP_FrackingCore_C: 'core',
  BP_ResourceNodeGeyser_C: 'geyser',
};

type Row = [id: string, kind: WorldNodeKind, resource: string, purity: WorldNodePurity | null, x: number, y: number, z: number];

export const WORLD_NODES: readonly WorldNode[] = (rows as unknown as { nodes: Row[] }).nodes.map(([id, kind, resource, purity, x, y, z]) => ({
  id,
  kind,
  resource,
  purity,
  x,
  y,
  z,
}));

/**
 * How far a save's node may sit from the table's entry and still be taken as the same node, when
 * the instance name isn't in the table (1.2 renamed at least one node). Nodes are at least 18 m
 * apart, so 5 m can't pick a neighbour.
 */
export const WORLD_NODE_MATCH_CM = 500;

/** `Persistent_Level:PersistentLevel.BP_ResourceNode620` → `BP_ResourceNode620`. */
export const shortInstanceName = (name: string) => name.slice(name.lastIndexOf('.') + 1);

export type WorldNodeLookup = {
  /** By instance name (full or short), else the nearest node of the same kind within `WORLD_NODE_MATCH_CM`. */
  resolve(instanceName: string, kind: WorldNodeKind, pos?: { x: number; y: number } | null): WorldNode | null;
};

export function createWorldNodeLookup(nodes: readonly WorldNode[] = WORLD_NODES): WorldNodeLookup {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const byKind = new Map<WorldNodeKind, WorldNode[]>();
  for (const n of nodes) byKind.set(n.kind, [...(byKind.get(n.kind) ?? []), n]);
  return {
    resolve(instanceName, kind, pos) {
      const hit = byId.get(shortInstanceName(instanceName));
      if (hit && hit.kind === kind) return hit;
      if (!pos) return null;
      let best: WorldNode | null = null;
      let bestD = WORLD_NODE_MATCH_CM;
      for (const n of byKind.get(kind) ?? []) {
        const d = Math.hypot(n.x - pos.x, n.y - pos.y);
        if (d <= bestD) {
          best = n;
          bestD = d;
        }
      }
      return best;
    },
  };
}
