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
 */
export function suggestLines(graph: Graph, manifolds: ManifoldSet, reference: ReferenceDataset): LineSuggestion[] {
  type Group = {
    recipe: string;
    members: number[];
    inputs: string[];
    outputs: string[];
    unknown: string[];
    unwired: boolean;
  };
  const groups = new Map<string, Group>();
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

/** Production machines with no recipe set: never suggested as a line. Sorted keys. */
export function idleMachines(graph: Graph): string[] {
  const keys: string[] = [];
  for (const n of graph.nodes.values()) {
    if (n.kind === 'endpoint' && n.endpointKind === 'production' && !n.recipe_short) keys.push(n.key);
  }
  return keys.sort(cmp);
}
