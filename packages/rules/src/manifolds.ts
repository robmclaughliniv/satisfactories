import type { FlowMedium, Graph, GraphEdge } from './graph';
import { cmp, hashParts } from './hash';

export type ManifoldMedium = FlowMedium | 'mixed';

export type Manifold = {
  /** `m_` + a hash of the sorted node keys (or, for a direct link, of the two port keys). */
  id: string;
  /** Lowest node key, for people reading a report. */
  anchorKey: string;
  /** Logistics buildable keys in this manifold, sorted. Empty for a direct endpoint-to-endpoint link. */
  nodeKeys: string[];
  medium: ManifoldMedium;
  /** Endpoints that feed into the manifold, sorted by key. */
  upstream: string[];
  /** Endpoints the manifold feeds, sorted by key. */
  downstream: string[];
  /** Endpoints touching the manifold through an edge whose direction couldn't be decided. */
  undirected: string[];
  /** Belt/pipe edges inside the manifold or on its boundary. */
  edgeCount: number;
  /** Of those, edges the rules oriented (the snapshot didn't know). */
  inferredEdges: number;
  /** Boundary edges (to an endpoint) with no direction at all. */
  undirectedBoundaryEdges: number;
  /** True for two endpoints joined port to port with no logistics in between. */
  direct: boolean;
};

export type EndpointPorts = {
  /** Manifold ids feeding this endpoint, sorted. */
  inputs: string[];
  /** Manifold ids this endpoint feeds, sorted. */
  outputs: string[];
  /** Manifold ids touching this endpoint through an unoriented edge, sorted. */
  unknown: string[];
};

export type ManifoldSet = {
  /** Sorted by id. */
  manifolds: Manifold[];
  byId: ReadonlyMap<string, Manifold>;
  /** logistics buildable id → manifold id */
  ofNode: ReadonlyMap<number, string>;
  /** endpoint buildable id → the manifolds it touches. Only endpoints with belt/pipe edges. */
  endpointPorts: ReadonlyMap<number, EndpointPorts>;
};

/** Union-find over buildable ids (small positive integers), in typed arrays. */
class UnionFind {
  private parent: Int32Array;
  constructor(maxId: number) {
    this.parent = new Int32Array(maxId + 1).fill(-1);
  }
  add(x: number) {
    if (this.parent[x] === -1) this.parent[x] = x;
  }
  find(x: number): number {
    let root = x;
    while (this.parent[root] !== root) root = this.parent[root];
    while (x !== root) {
      const next = this.parent[x];
      this.parent[x] = root;
      x = next;
    }
    return root;
  }
  union(a: number, b: number) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra < rb) this.parent[rb] = ra;
    else if (rb < ra) this.parent[ra] = rb;
  }
}

type Draft = {
  nodeIds: number[];
  edges: Set<number>;
  media: Set<FlowMedium>;
  upstream: Set<number>;
  downstream: Set<number>;
  undirected: Set<number>;
  direct: boolean;
  directParts?: [string, string];
};

const sortedUnique = (xs: Iterable<string>) => [...new Set(xs)].sort(cmp);

/**
 * Connected components of logistics nodes (union-find over belt/pipe edges between two
 * logistics nodes, handoff §2). Lifts are logistics, so a manifold crosses floors. Each
 * manifold ends at the endpoints it touches; an endpoint is upstream when its edge points into
 * the manifold and downstream when the manifold's edge points into it. Two endpoints joined
 * port to port get a manifold of their own with no nodes (`direct`).
 */
export function findManifolds(graph: Graph): ManifoldSet {
  let maxId = 0;
  for (const id of graph.nodes.keys()) if (id > maxId) maxId = id;
  const uf = new UnionFind(maxId);
  const isLogistics = (id: number) => graph.nodes.get(id)?.kind === 'logistics';
  for (const e of graph.edges) {
    if (isLogistics(e.from)) uf.add(e.from);
    if (isLogistics(e.to)) uf.add(e.to);
    if (isLogistics(e.from) && isLogistics(e.to)) uf.union(e.from, e.to);
  }

  const drafts = new Map<number, Draft>();
  const directDrafts = new Map<string, Draft>();
  const draftFor = (root: number) => {
    let d = drafts.get(root);
    if (!d) {
      d = blank();
      drafts.set(root, d);
    }
    return d;
  };
  const blank = (): Draft => ({
    nodeIds: [],
    edges: new Set(),
    media: new Set(),
    upstream: new Set(),
    downstream: new Set(),
    undirected: new Set(),
    direct: false,
  });

  for (const [id, node] of graph.nodes) {
    if (node.kind === 'logistics' && (node.out.length || node.in.length || node.undirected.length)) {
      draftFor(uf.find(id)).nodeIds.push(id);
    }
  }

  const boundary = (d: Draft, e: GraphEdge, endpoint: number, endpointIsFrom: boolean) => {
    d.edges.add(e.index);
    d.media.add(e.medium);
    if (!e.oriented) d.undirected.add(endpoint);
    else if (endpointIsFrom) d.upstream.add(endpoint);
    else d.downstream.add(endpoint);
  };

  for (const e of graph.edges) {
    const fl = isLogistics(e.from);
    const tl = isLogistics(e.to);
    if (fl && tl) {
      const d = draftFor(uf.find(e.from));
      d.edges.add(e.index);
      d.media.add(e.medium);
    } else if (fl) {
      boundary(draftFor(uf.find(e.from)), e, e.to, false);
    } else if (tl) {
      boundary(draftFor(uf.find(e.to)), e, e.from, true);
    } else {
      // endpoint ↔ endpoint, port to port
      const ka = graph.view.componentsById.get(e.fromComponent)?.key ?? `#${e.fromComponent}`;
      const kb = graph.view.componentsById.get(e.toComponent)?.key ?? `#${e.toComponent}`;
      const parts: [string, string] = ka < kb ? [ka, kb] : [kb, ka];
      const dk = `${parts[0]}\u0001${parts[1]}`;
      let d = directDrafts.get(dk);
      if (!d) directDrafts.set(dk, (d = { ...blank(), direct: true, directParts: parts }));
      d.edges.add(e.index);
      d.media.add(e.medium);
      if (!e.oriented) {
        d.undirected.add(e.from);
        d.undirected.add(e.to);
      } else {
        d.upstream.add(e.from);
        d.downstream.add(e.to);
      }
    }
  }

  const keyOf = (id: number) => graph.nodes.get(id)!.key;
  const manifolds: Manifold[] = [];
  const ofNode = new Map<number, string>();
  const ports = new Map<number, { inputs: Set<string>; outputs: Set<string>; unknown: Set<string> }>();
  const portsFor = (id: number) => {
    let p = ports.get(id);
    if (!p) {
      p = { inputs: new Set(), outputs: new Set(), unknown: new Set() };
      ports.set(id, p);
    }
    return p;
  };

  for (const d of [...drafts.values(), ...directDrafts.values()]) {
    const nodeKeys = d.nodeIds.map(keyOf).sort(cmp);
    const id = `m_${hashParts(d.direct ? ['direct', ...d.directParts!] : nodeKeys)}`;
    let inferredEdges = 0;
    let undirectedBoundaryEdges = 0;
    for (const ei of d.edges) {
      const e = graph.edges[ei];
      if (e.inferred) inferredEdges++;
      if (!e.oriented && (!isLogistics(e.from) || !isLogistics(e.to))) undirectedBoundaryEdges++;
    }
    const media = [...d.media];
    manifolds.push({
      id,
      anchorKey: d.direct ? d.directParts![0] : nodeKeys[0],
      nodeKeys,
      medium: media.length === 1 ? media[0] : 'mixed',
      upstream: sortedUnique([...d.upstream].map(keyOf)),
      downstream: sortedUnique([...d.downstream].map(keyOf)),
      undirected: sortedUnique([...d.undirected].map(keyOf)),
      edgeCount: d.edges.size,
      inferredEdges,
      undirectedBoundaryEdges,
      direct: d.direct,
    });
    for (const n of d.nodeIds) ofNode.set(n, id);
    for (const u of d.upstream) portsFor(u).outputs.add(id);
    for (const dn of d.downstream) portsFor(dn).inputs.add(id);
    for (const un of d.undirected) portsFor(un).unknown.add(id);
  }
  manifolds.sort((a, b) => cmp(a.id, b.id));

  const endpointPorts = new Map<number, EndpointPorts>();
  for (const [id, p] of ports) {
    endpointPorts.set(id, {
      inputs: [...p.inputs].sort(cmp),
      outputs: [...p.outputs].sort(cmp),
      unknown: [...p.unknown].sort(cmp),
    });
  }
  return { manifolds, byId: new Map(manifolds.map((m) => [m.id, m])), ofNode, endpointPorts };
}
