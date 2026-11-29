import type { BuildableRow, ComponentRow } from '@satisfactories/model';
import type { ReferenceDataset } from '@satisfactories/reference';
import type { SnapshotView } from './view';

export type NodeKind = 'endpoint' | 'logistics';
export type EndpointKind = 'production' | 'extractor' | 'generator' | 'station' | 'storage' | 'sink' | 'other';
export type FlowMedium = 'belt' | 'pipe';

export type GraphNode = {
  id: number;
  key: string;
  classShort: string;
  kind: NodeKind;
  /** Set when `kind` is `endpoint`. */
  endpointKind?: EndpointKind;
  recipe_short: string | null;
  /** Indexes into `Graph.edges` that leave this node (after orientation). */
  out: number[];
  /** Indexes into `Graph.edges` that enter this node. */
  in: number[];
  /** Edges this node takes part in whose direction couldn't be decided. */
  undirected: number[];
};

export type GraphEdge = {
  index: number;
  /** buildable ids, after orientation. */
  from: number;
  to: number;
  fromComponent: number;
  toComponent: number;
  fromPort: string;
  toPort: string;
  medium: FlowMedium;
  /** `edge.direction_known` from the snapshot. */
  directionKnown: boolean;
  /** True when the snapshot didn't know the direction and the rules decided it. */
  inferred: boolean;
  /** False when nobody could decide the direction; `from`/`to` then keep the snapshot order. */
  oriented: boolean;
};

export type Graph = {
  view: SnapshotView;
  /** Every buildable, by id. */
  nodes: ReadonlyMap<number, GraphNode>;
  /** Belt and pipe edges only (power edges are ignored), in the view's edge order. */
  edges: readonly GraphEdge[];
};

export type BuildGraphOptions = {
  /** Used to orient pipe edges on machines from their recipe (fluid in or fluid out). */
  reference?: ReferenceDataset;
};

/**
 * Class prefixes (after `Build_`, case-insensitive) that are belt or pipe plumbing even when the
 * importer filed them under another category: belts, lifts, splitters and mergers (smart,
 * programmable and priority included), pipes, junctions, pumps, valves and floor passthroughs.
 * Pipeline flow indicators stay `other`, as the importer files them.
 */
const LOGISTICS_PREFIX =
  /^(ConveyorBelt|ConveyorLift|ConveyorAttachment|ConveyorChain|ConveyorCeiling|ConveyorWall|Pipeline(?!FlowIndicator)|PipelineJunction|PipelinePump|Valve|FoundationPassthrough|PipeHole|ConveyorHole)/i;

const SINK = /^Build_ResourceSink(?!Shop)/i;

/** Node kind from `buildable.category` plus the class-prefix list above. */
export function classifyBuildable(b: Pick<BuildableRow, 'category' | 'class_short'>): {
  kind: NodeKind;
  endpointKind?: EndpointKind;
} {
  const bare = b.class_short.replace(/^build_/i, '');
  if (b.category === 'logistics' || LOGISTICS_PREFIX.test(bare)) return { kind: 'logistics' };
  switch (b.category) {
    case 'production':
    case 'extractor':
    case 'generator':
    case 'station':
    case 'storage':
      return { kind: 'endpoint', endpointKind: b.category };
    default:
      return { kind: 'endpoint', endpointKind: SINK.test(b.class_short) ? 'sink' : 'other' };
  }
}

type Role = 'input' | 'output' | 'unknown';

/** Which way a port faces from its own name (same order as the importer's D-T3). */
export function portRoleFromName(portName: string, medium: FlowMedium): Role {
  if (/output/i.test(portName)) return 'output';
  if (/input/i.test(portName)) return 'input';
  if (medium === 'belt') {
    if (portName === 'ConveyorAny0') return 'input';
    if (portName === 'ConveyorAny1') return 'output';
  }
  return 'unknown';
}

const FLUID_FORMS = new Set(['liquid', 'gas']);

/**
 * Role of an unnamed pipe port (`FGPipeConnectionFactory`, `ConnectionAny*`) from what the
 * building is: extractors push fluid out, generators take it in, and a production machine
 * whose recipe only consumes fluids (or only makes them) takes in (or pushes out).
 */
function roleFromBuilding(node: GraphNode, reference: ReferenceDataset | undefined): Role {
  if (node.kind !== 'endpoint') return 'unknown';
  if (node.endpointKind === 'extractor') return 'output';
  if (node.endpointKind === 'generator') return 'input';
  if (node.endpointKind === 'production' && node.recipe_short && reference) {
    const recipe = reference.recipes[node.recipe_short];
    if (!recipe) return 'unknown';
    const isFluid = (item: string) => FLUID_FORMS.has(reference.items[item]?.form ?? 'solid');
    const fluidIn = recipe.ingredients.some((i) => isFluid(i.item));
    const fluidOut = recipe.products.some((p) => isFluid(p.item));
    if (fluidIn && !fluidOut) return 'input';
    if (fluidOut && !fluidIn) return 'output';
  }
  return 'unknown';
}

/**
 * The directed belt/pipe graph over buildables (handoff §1). Known edges keep the snapshot's
 * direction. Unknown ones are oriented from port names (`Output*` → `Input*`, `ConveyorAny1` →
 * `ConveyorAny0`), then from the building (extractor out, generator in, recipe fluids) and
 * marked `inferred`. Pipe-to-pipe edges usually stay unoriented: flow inside a manifold doesn't
 * change which manifold a machine sits on.
 */
export function buildGraph(view: SnapshotView, opts: BuildGraphOptions = {}): Graph {
  const nodes = new Map<number, GraphNode>();
  for (const b of view.buildables) {
    const { kind, endpointKind } = classifyBuildable(b);
    nodes.set(b.id, {
      id: b.id,
      key: b.key,
      classShort: b.class_short,
      kind,
      endpointKind,
      recipe_short: b.recipe_short,
      out: [],
      in: [],
      undirected: [],
    });
  }

  const edges: GraphEdge[] = [];
  for (const e of view.edges) {
    if (e.medium === 'power') continue;
    const fromNode = nodes.get(e.from_buildable_id);
    const toNode = nodes.get(e.to_buildable_id);
    if (!fromNode || !toNode) continue;
    const fromComp: ComponentRow | undefined = view.componentsById.get(e.from_component_id);
    const toComp: ComponentRow | undefined = view.componentsById.get(e.to_component_id);
    const fromPort = fromComp?.port_name ?? '';
    const toPort = toComp?.port_name ?? '';
    const medium: FlowMedium = e.medium;

    let a = { node: fromNode, comp: e.from_component_id, port: fromPort };
    let b = { node: toNode, comp: e.to_component_id, port: toPort };
    let oriented = true;
    let inferred = false;
    if (!e.direction_known) {
      const role = (side: typeof a): Role => {
        const byName = portRoleFromName(side.port, medium);
        return byName !== 'unknown' ? byName : roleFromBuilding(side.node, opts.reference);
      };
      const ra = role(a);
      const rb = role(b);
      if ((ra === 'output' && rb !== 'output') || (rb === 'input' && ra !== 'input')) {
        inferred = true;
      } else if ((rb === 'output' && ra !== 'output') || (ra === 'input' && rb !== 'input')) {
        [a, b] = [b, a];
        inferred = true;
      } else {
        oriented = false;
      }
    }

    const index = edges.length;
    edges.push({
      index,
      from: a.node.id,
      to: b.node.id,
      fromComponent: a.comp,
      toComponent: b.comp,
      fromPort: a.port,
      toPort: b.port,
      medium,
      directionKnown: e.direction_known,
      inferred,
      oriented,
    });
    if (oriented) {
      a.node.out.push(index);
      b.node.in.push(index);
    } else {
      a.node.undirected.push(index);
      if (b.node !== a.node) b.node.undirected.push(index);
    }
  }
  return { view, nodes, edges };
}
