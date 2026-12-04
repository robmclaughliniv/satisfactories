// Phase 2.2 §4 (track 1c): read-only line suggestions for one factory. The rules derive lines over
// the whole save (belts and splitters between machines decide the grouping, so a factory's members
// alone aren't enough); this cuts that result to the factory's members. Nothing is written.
import type { SnapshotTables } from '@satisfactories/model';
import type { ReferenceDataset } from '@satisfactories/reference';
import {
  buildGraph,
  findManifolds,
  lineRates,
  machineRates as rulesMachineRates,
  snapshotViewFromRows,
  suggestLineLinks,
  suggestLines,
  suggestTransportLinks,
  type Graph,
  type LineSuggestion,
  type LinkSuggestion,
  type ManifoldSet,
  type SnapshotView,
  type TransportSuggestion,
} from '@satisfactories/rules';
import type { FactoryLine, FactoryLines, FactoryMachineRate, FactoryStorage } from './types';

/**
 * The snapshot tables the line rules read. Phase 4.1 adds the transport tables and inventories
 * (terminal cargo) for the train, truck and drone suggestions.
 */
export const LINE_TABLES = [
  'buildable',
  'component',
  'edge',
  'inventory_item',
  'station',
  'platform',
  'vehicle',
  'vehicle_route_station',
  'drone_route',
] as const;

export type DerivedLines = {
  view: SnapshotView;
  graph: Graph;
  manifolds: ManifoldSet;
  lines: readonly LineSuggestion[];
  links: readonly LinkSuggestion[];
  /** Train, truck and drone routes (Phase 4.1). */
  transport: readonly TransportSuggestion[];
  /** Buildable key → graph node id. */
  nodeOfKey: ReadonlyMap<string, number>;
};

/** Graph → manifolds → line suggestions over the whole snapshot (the 2.3 rules, unchanged). */
export function deriveLines(tables: SnapshotTables, reference: ReferenceDataset): DerivedLines {
  const view = snapshotViewFromRows(tables);
  const graph = buildGraph(view, { reference });
  const manifolds = findManifolds(graph);
  const lines = suggestLines(graph, manifolds, reference);
  const nodeOfKey = new Map([...graph.nodes.values()].map((n) => [n.key, n.id]));
  const links = suggestLineLinks(lines, manifolds, reference, view);
  const transport = suggestTransportLinks(view, lines, manifolds, reference);
  return { view, graph, manifolds, lines, links, transport, nodeOfKey };
}

const byBigFirst = (a: FactoryLine, b: FactoryLine) =>
  b.member_keys.length - a.member_keys.length || a.recipe_name.localeCompare(b.recipe_name) || a.fingerprint.localeCompare(b.fingerprint);

/** The suggestions that touch `memberKeys`, cut to those members, with rates for the part inside. */
export function factoryLinesFrom(
  d: DerivedLines,
  memberKeys: readonly string[],
  reference: ReferenceDataset,
): Omit<FactoryLines, 'deriveMs' | 'ms'> {
  const members = new Set(memberKeys);
  const lines: FactoryLine[] = [];
  const unwiredByRecipe = new Map<string, { s: LineSuggestion; keys: string[] }>();
  for (const s of d.lines) {
    const inside = s.member_keys.filter((k) => members.has(k));
    if (inside.length === 0) continue;
    if (s.flags.includes('unwired')) {
      const g = unwiredByRecipe.get(s.recipe_short);
      if (g) g.keys.push(...inside);
      else unwiredByRecipe.set(s.recipe_short, { s, keys: [...inside] });
      continue;
    }
    lines.push(cut(s, inside, s.member_keys.length - inside.length, s.flags, s.fingerprint));
  }
  const unwired = [...unwiredByRecipe.values()].map(({ s, keys }) => cut(s, keys.sort(), 0, ['unwired'], `u_${s.recipe_short}`));

  let idle = 0;
  for (const k of members) {
    const b = d.view.byKey.get(k);
    if (b && b.category === 'production' && !b.recipe_short) idle++;
  }
  // links with both ends on a line here; storage members on a line's belts or pipes
  const here = new Set(lines.map((l) => l.fingerprint));
  const links = d.links
    .filter((k) => here.has(k.from_line) && here.has(k.to_line))
    .map((k) => ({
      fingerprint: k.fingerprint,
      from_line: k.from_line,
      to_line: k.to_line,
      item_short: k.item_short,
      medium: k.medium,
      source_rate: k.source_rate,
      demand_rate: k.demand_rate,
    }));
  const outputsOf = new Map<string, string[]>();
  const inputsOf = new Map<string, string[]>();
  for (const s of d.lines) {
    if (!here.has(s.fingerprint)) continue;
    for (const m of s.output_manifolds) (outputsOf.get(m) ?? outputsOf.set(m, []).get(m)!).push(s.fingerprint);
    for (const m of s.input_manifolds) (inputsOf.get(m) ?? inputsOf.set(m, []).get(m)!).push(s.fingerprint);
  }
  const storage: FactoryStorage[] = [];
  for (const k of [...members].sort()) {
    const b = d.view.byKey.get(k);
    if (!b || b.category !== 'storage') continue;
    const nodeId = d.nodeOfKey.get(k);
    const ports = nodeId === undefined ? undefined : d.manifolds.endpointPorts.get(nodeId);
    if (!ports) continue;
    const from = [...new Set([...ports.inputs, ...ports.unknown].flatMap((m) => outputsOf.get(m) ?? []))].sort();
    const to = [...new Set([...ports.outputs, ...ports.unknown].flatMap((m) => inputsOf.get(m) ?? []))].sort();
    if (from.length === 0 && to.length === 0) continue;
    storage.push({ key: k, class_short: b.class_short, center: { x: b.x as number, y: b.y as number }, from_lines: from, to_lines: to });
  }
  const machineRates: Record<string, FactoryMachineRate> = {};
  for (const k of [...members].sort()) {
    const b = d.view.byKey.get(k);
    if (!b || b.category !== 'production' || !b.recipe_short) continue;
    const r = rulesMachineRates(b, reference);
    machineRates[k] = {
      key: k,
      class_short: b.class_short,
      recipe_short: b.recipe_short,
      products: r.products,
      ingredients: r.ingredients,
      powerMW: r.powerMW,
      clock: b.clock ?? 1,
      boost: b.production_boost ?? 1,
    };
  }
  return { lines: lines.sort(byBigFirst), unwired: unwired.sort(byBigFirst), idle, links, storage, machineRates };

  function cut(s: LineSuggestion, inside: string[], outside: number, flags: LineSuggestion['flags'], fingerprint: string): FactoryLine {
    const r = lineRates({ member_keys: inside }, d.view, reference);
    let cx = 0;
    let cy = 0;
    for (const k of inside) {
      const b = d.view.byKey.get(k)!;
      cx += b.x as number;
      cy += b.y as number;
    }
    return {
      fingerprint,
      recipe_short: s.recipe_short,
      recipe_name: s.recipe_name,
      machine_class: s.machine_class,
      member_keys: inside,
      outside,
      flags: [...flags],
      products: r.products,
      powerMW: r.powerMW,
      input_manifolds: [...s.input_manifolds],
      output_manifolds: [...s.output_manifolds],
      center: { x: cx / inside.length, y: cy / inside.length },
    };
  }
}
