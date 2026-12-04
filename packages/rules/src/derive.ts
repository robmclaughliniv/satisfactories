import type { SnapshotTables } from '@satisfactories/model';
import type { ReferenceDataset } from '@satisfactories/reference';
import { buildGraph, type Graph } from './graph';
import { idleMachines, LINE_FLAGS, suggestLines, type LineFlag, type LineSuggestion } from './lines';
import { suggestLineLinks, type LinkSuggestion } from './links';
import { findManifolds, type ManifoldSet } from './manifolds';
import { machineRates } from './rates';
import { suggestTransportLinks, type TransportSuggestion } from './transport';
import { snapshotViewFromRows, type SnapshotView } from './view';

export type Derived = {
  view: SnapshotView;
  graph: Graph;
  manifolds: ManifoldSet;
  lines: LineSuggestion[];
  links: LinkSuggestion[];
  /** Train, truck and drone routes as suggested links (Phase 4.1). */
  transport: TransportSuggestion[];
  idle: string[];
};

/** Everything v1 derives from one snapshot, in one call. Pure and deterministic. */
export function deriveFromView(view: SnapshotView, reference: ReferenceDataset): Derived {
  const graph = buildGraph(view, { reference });
  const manifolds = findManifolds(graph);
  const lines = suggestLines(graph, manifolds, reference);
  const links = suggestLineLinks(lines, manifolds, reference, view);
  const transport = suggestTransportLinks(view, lines, manifolds, reference);
  return { view, graph, manifolds, lines, links, transport, idle: idleMachines(graph) };
}

export function derive(tables: SnapshotTables, reference: ReferenceDataset): Derived {
  return deriveFromView(snapshotViewFromRows(tables), reference);
}

/** The counts a golden summary pins (no keys, so it only changes when the rules do). */
export type DerivedSummary = {
  productionMachines: number;
  idleMachines: number;
  manifolds: number;
  /** Wired line suggestions (unwired machines aren't counted here). */
  lines: number;
  unwiredMachines: number;
  links: number;
  flags: Record<LineFlag, number>;
  edges: { belt: number; pipe: number; inferred: number; undirected: number };
  /** Sum of production-machine power, MW, rounded to 0.1. Extractors and generators aren't included. */
  productionPowerMW: number;
  /** All known consumption (production + extractors), MW, rounded to 0.1. */
  totalPowerMW: number;
};

const round1 = (x: number) => Math.round(x * 10) / 10;

export function summarize(d: Derived, reference: ReferenceDataset): DerivedSummary {
  const flags = Object.fromEntries(LINE_FLAGS.map((f) => [f, 0])) as Record<LineFlag, number>;
  for (const l of d.lines) for (const f of l.flags) flags[f]++;
  let productionPower = 0;
  let totalPower = 0;
  let productionMachines = 0;
  for (const b of d.view.buildables) {
    if (b.category !== 'production' && b.category !== 'extractor') continue;
    if (b.category === 'production') productionMachines++;
    const p = machineRates(b, reference).powerMW ?? 0;
    totalPower += p;
    if (b.category === 'production') productionPower += p;
  }
  const edges = { belt: 0, pipe: 0, inferred: 0, undirected: 0 };
  for (const e of d.graph.edges) {
    edges[e.medium]++;
    if (e.inferred) edges.inferred++;
    if (!e.oriented) edges.undirected++;
  }
  const unwired = d.lines.filter((l) => l.flags.includes('unwired')).length;
  return {
    productionMachines,
    idleMachines: d.idle.length,
    manifolds: d.manifolds.manifolds.length,
    lines: d.lines.length - unwired,
    unwiredMachines: unwired,
    links: d.links.length,
    flags,
    edges,
    productionPowerMW: round1(productionPower),
    totalPowerMW: round1(totalPower),
  };
}
