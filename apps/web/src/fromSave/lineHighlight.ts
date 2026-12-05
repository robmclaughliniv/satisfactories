// What the production lines have highlighted (a line or one resource's lane), shared with the
// Floor viewer in the left sidebar so the same machines light up on the floor plan (Rob, Dec 5).
import type { ChainGraph, GraphLane } from './flowGraph';
import type { FlowChain } from './flowLayout';

export type LineHighlight = {
  /** Floor index the highlighted lines are on (null: no floor). */
  floor: number | null;
  /** What's highlighted, for the viewer's caption: "Iron Ingot line", "Screws lane". */
  label: string;
  /** Machine key → color: the highlighted machines. */
  machines: Record<string, string>;
  /** Machines of the line itself (the rest are lines it's linked to). */
  main: string[];
};

export type GraphFocus = { kind: 'row'; chain: string; key: string } | { kind: 'lane'; chain: string; from: number; item: string };

export const sameFocus = (a: GraphFocus | null, b: GraphFocus | null) =>
  !!a && !!b && a.kind === b.kind && a.chain === b.chain && (a.kind === 'row' ? a.key === (b as typeof a).key : a.from === (b as typeof a).from && a.item === (b as typeof a).item);

/** The lane a focus picks, if it's a lane. */
export function focusedLane(g: ChainGraph, f: GraphFocus | null): GraphLane | null {
  if (!f || f.kind !== 'lane') return null;
  return g.lanes.find((l) => l.from === f.from && l.item === f.item) ?? null;
}

/** Rows a focus lights up: the focused line (or the lane's maker), and the lines linked to it. */
export function focusRows(chain: FlowChain, g: ChainGraph, f: GraphFocus | null): { main: number[]; linked: Map<number, string> } {
  const linked = new Map<number, string>();
  if (!f || f.chain !== chain.key) return { main: [], linked };
  const lane = focusedLane(g, f);
  if (lane) {
    for (const c of lane.consumers) linked.set(c.row, lane.color);
    return { main: [lane.from], linked };
  }
  const r = chain.steps.findIndex((s) => s.row.key === (f as { key: string }).key);
  if (r < 0) return { main: [], linked };
  for (const l of g.lanes) {
    if (l.from === r) for (const c of l.consumers) linked.set(c.row, l.color);
    else if (l.consumers.some((c) => c.row === r)) linked.set(l.from, l.color);
  }
  return { main: [r], linked };
}

/** The Floor viewer's highlight for a focus. */
export function highlightFor(chain: FlowChain, g: ChainGraph, f: GraphFocus | null, floor: number | null, label: (key: string) => string, fallback: string): LineHighlight | null {
  const { main, linked } = focusRows(chain, g, f);
  if (main.length === 0) return null;
  const lane = focusedLane(g, f);
  const machines: Record<string, string> = {};
  for (const [r, color] of linked) for (const k of chain.steps[r].row.keys) machines[k] = color;
  const mainColor = lane?.color ?? g.nodeColor[main[0]] ?? fallback;
  const mainKeys = chain.steps[main[0]].row.keys;
  for (const k of mainKeys) machines[k] = mainColor;
  return { floor, label: lane ? `${label(lane.item)} from ${chain.steps[lane.from].row.name}` : chain.steps[main[0]].row.name, machines, main: [...mainKeys] };
}
