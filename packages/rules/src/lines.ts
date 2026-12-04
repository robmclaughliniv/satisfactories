import type { ReferenceDataset } from '@satisfactories/reference';
import type { Graph } from './graph';
import { cmp, hashParts } from './hash';
import type { ManifoldSet } from './manifolds';

export type LineFlag =
  /** An input manifold feeds machines running more than one recipe (a main bus); split per recipe. */
  | 'bus_multi_recipe'
  /** Another suggestion with the same recipe shares an input or output manifold with this one. */
  | 'same_recipe_split_candidate'
  /** A storage container or fluid buffer touches one of this line's manifolds; its role is unknown. */
  | 'storage_in_path'
  /** A machine with no belt or pipe connection at all: a one-machine suggestion of its own. */
  | 'unwired'
  /** A direction on one of this line's manifolds was inferred by the rules or is unknown. */
  | 'direction_inferred'
  /** A member has a belt or pipe port the parser couldn't fully read (`connection_state = partial`). */
  | 'partial_ports';

export const LINE_FLAGS: readonly LineFlag[] = [
  'bus_multi_recipe',
  'same_recipe_split_candidate',
  'storage_in_path',
  'unwired',
  'direction_inferred',
  'partial_ports',
];

export type LineSuggestion = {
  /** `l_` + hash of recipe + sorted member keys. */
  fingerprint: string;
  recipe_short: string;
  /** Recipe display name from the reference, or the class when the reference doesn't know it. */
  recipe_name: string;
  /** Machine class of the members (the first one's, when a group somehow mixes classes). */
  machine_class: string;
  member_keys: string[];
  input_manifolds: string[];
  output_manifolds: string[];
  /** Manifolds touching a member through an edge of unknown direction (part of the grouping key). */
  unknown_manifolds: string[];
  flags: LineFlag[];
};

/**
 * Line suggestions (handoff §3, spec §6): production machines with a recipe, grouped by
 * (recipe, input manifold set, output manifold set). Suggestions only; nothing is written.
 *
 * - Machines with no belt/pipe edge become one-machine suggestions flagged `unwired`.
 * - Production machines with no recipe set aren't suggested at all (see `idleMachines`).
 * - Ports whose edge direction is unknown go into `unknown_manifolds`, which is part of the
 *   grouping key, and flag the line `direction_inferred`.
 * - Groups of the same recipe that share a belt or pipe no other recipe uses are one line (see
 *   `mergeDedicatedGroups`): a bank fed by one pipe whose outputs leave on separate belts is still
 *   one line.
 */
export function suggestLines(graph: Graph, manifolds: ManifoldSet, reference: ReferenceDataset): LineSuggestion[] {
  const groups = new Map<string, RecipeGroup>();
  for (const node of graph.nodes.values()) {
    if (node.kind !== 'endpoint' || node.endpointKind !== 'production' || !node.recipe_short) continue;
    const ports = manifolds.endpointPorts.get(node.id);
    const unwired = !ports;
    const inputs = ports?.inputs ?? [];
    const outputs = ports?.outputs ?? [];
    const unknown = ports?.unknown ?? [];
    const groupKey = unwired
      ? `unwired\u0001${node.key}`
      : [node.recipe_short, inputs.join(','), outputs.join(','), unknown.join(',')].join('\u0001');
    const g = groups.get(groupKey);
    if (g) g.members.push(node.id);
    else groups.set(groupKey, { recipe: node.recipe_short, members: [node.id], inputs, outputs, unknown, unwired });
  }

  mergeDedicatedGroups(groups, graph, manifolds);

  // recipes reached from each manifold, for bus_multi_recipe
  const recipesOfInput = new Map<string, Set<string>>();
  for (const g of groups.values()) {
    for (const m of g.inputs) {
      let set = recipesOfInput.get(m);
      if (!set) recipesOfInput.set(m, (set = new Set()));
      set.add(g.recipe);
    }
  }
  // groups per (recipe, manifold), for same_recipe_split_candidate
  const groupsByRecipeManifold = new Map<string, number>();
  for (const g of groups.values()) {
    if (g.unwired) continue;
    for (const m of new Set([...g.inputs, ...g.outputs])) {
      const k = `${g.recipe}\u0001${m}`;
      groupsByRecipeManifold.set(k, (groupsByRecipeManifold.get(k) ?? 0) + 1);
    }
  }

  const isStorage = (key: string) => {
    const b = graph.view.byKey.get(key);
    return b ? graph.nodes.get(b.id)?.endpointKind === 'storage' : false;
  };

  const lines: LineSuggestion[] = [];
  for (const g of groups.values()) {
    const memberKeys = g.members.map((id) => graph.nodes.get(id)!.key).sort(cmp);
    const flags = new Set<LineFlag>();
    if (g.unwired) flags.add('unwired');
    if (g.inputs.some((m) => (recipesOfInput.get(m)?.size ?? 0) > 1)) flags.add('bus_multi_recipe');
    if ([...g.inputs, ...g.outputs].some((m) => (groupsByRecipeManifold.get(`${g.recipe}\u0001${m}`) ?? 0) > 1)) {
      flags.add('same_recipe_split_candidate');
    }
    const touched = [...g.inputs, ...g.outputs, ...g.unknown].map((id) => manifolds.byId.get(id)!);
    if (touched.some((m) => [...m.upstream, ...m.downstream, ...m.undirected].some(isStorage))) flags.add('storage_in_path');
    if (g.unknown.length || touched.some((m) => m.inferredEdges > 0 || m.undirectedBoundaryEdges > 0)) {
      flags.add('direction_inferred');
    }
    if (
      g.members.some((id) =>
        (graph.view.componentsByParent.get(id) ?? []).some((c) => c.connection_state === 'partial'),
      )
    ) {
      flags.add('partial_ports');
    }
    const first = graph.nodes.get(graph.view.byKey.get(memberKeys[0])!.id)!;
    lines.push({
      fingerprint: `l_${hashParts([g.recipe, ...memberKeys])}`,
      recipe_short: g.recipe,
      recipe_name: reference.recipes[g.recipe]?.displayName ?? g.recipe,
      machine_class: first.classShort,
      member_keys: memberKeys,
      input_manifolds: g.inputs,
      output_manifolds: g.outputs,
      unknown_manifolds: g.unknown,
      flags: LINE_FLAGS.filter((f) => flags.has(f)),
    });
  }
  lines.sort((a, b) => cmp(a.recipe_short, b.recipe_short) || cmp(a.member_keys[0], b.member_keys[0]));
  return lines;
}

type RecipeGroup = {
  recipe: string;
  members: number[];
  inputs: string[];
  outputs: string[];
  unknown: string[];
  unwired: boolean;
};

/**
 * Joins same-recipe groups that share a dedicated manifold, in place. An input manifold is
 * dedicated to a recipe when every production machine it feeds runs that recipe; an output
 * manifold when every production machine feeding it does. Extractors, storage, stations and
 * sinks on the manifold don't count, and neither do machines with no recipe. A manifold that
 * also reaches another recipe (a main bus) joins nothing, so banks on a shared bus stay
 * separate lines and keep their flags.
 */
function mergeDedicatedGroups(groups: Map<string, RecipeGroup>, graph: Graph, manifolds: ManifoldSet): void {
  const recipeOfKey = (key: string): string | null | undefined => {
    const b = graph.view.byKey.get(key);
    const n = b ? graph.nodes.get(b.id) : undefined;
    if (!n || n.kind !== 'endpoint' || n.endpointKind !== 'production') return undefined; // not counted
    return n.recipe_short ?? undefined;
  };
  const dedicated = (manifoldId: string, side: 'upstream' | 'downstream', recipe: string): boolean => {
    const m = manifolds.byId.get(manifoldId);
    if (!m) return false;
    for (const k of [...m[side], ...m.undirected]) {
      const r = recipeOfKey(k);
      if (r !== undefined && r !== recipe) return false;
    }
    return true;
  };

  const keys = [...groups.keys()].filter((k) => !groups.get(k)!.unwired).sort(cmp);
  const parent = new Map(keys.map((k) => [k, k]));
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (cmp(ra, rb) < 0) parent.set(rb, ra);
    else parent.set(ra, rb);
  };
  // first group seen on each (recipe, side, manifold) that is dedicated
  const seen = new Map<string, string>();
  for (const k of keys) {
    const g = groups.get(k)!;
    const sides: [string[], 'upstream' | 'downstream', string][] = [
      [g.inputs, 'downstream', 'in'],
      [g.outputs, 'upstream', 'out'],
    ];
    for (const [ids, side, tag] of sides) {
      for (const m of ids) {
        if (!dedicated(m, side, g.recipe)) continue;
        const sk = `${g.recipe}\u0001${tag}\u0001${m}`;
        const other = seen.get(sk);
        if (other) union(other, k);
        else seen.set(sk, k);
      }
    }
  }

  const byRoot = new Map<string, string[]>();
  for (const k of keys) {
    const r = find(k);
    (byRoot.get(r) ?? byRoot.set(r, []).get(r)!).push(k);
  }
  const uniq = (xs: string[]) => [...new Set(xs)].sort(cmp);
  for (const [root, ks] of byRoot) {
    if (ks.length < 2) continue;
    const parts = ks.map((k) => groups.get(k)!);
    for (const k of ks) groups.delete(k);
    groups.set(root, {
      recipe: parts[0].recipe,
      members: parts.flatMap((g) => g.members),
      inputs: uniq(parts.flatMap((g) => g.inputs)),
      outputs: uniq(parts.flatMap((g) => g.outputs)),
      unknown: uniq(parts.flatMap((g) => g.unknown)),
      unwired: false,
    });
  }
}

/** Production machines with no recipe set: never suggested as a line. Sorted keys. */
export function idleMachines(graph: Graph): string[] {
  const keys: string[] = [];
  for (const n of graph.nodes.values()) {
    if (n.kind === 'endpoint' && n.endpointKind === 'production' && !n.recipe_short) keys.push(n.key);
  }
  return keys.sort(cmp);
}
