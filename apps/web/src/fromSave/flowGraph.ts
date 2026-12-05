// Rob, Dec 5: the chain's links as a git-style graph beside the lines (like GitKraken's commit
// graph). Every line is a node; every resource a line passes down the chain gets its own colored
// lane that starts at the line making it and branches into every line further down that uses it,
// so a resource can be followed top to bottom. A resource that only goes to the line right under
// its maker runs straight down the node column. Feeds back up the chain (loops) aren't drawn:
// they stay as links under the row. Pure: no React.
import type { FlowChain } from './flowLayout';

/** Distinct on the dark table; item colors from the game data are mostly greys. */
export const LANE_PALETTE = ['#4FC3F7', '#B48CF0', '#5BCB86', '#F5A95B', '#F06292', '#E5D35B', '#4DB6AC', '#E5604D', '#9FA8DA', '#C5A46D', '#AED581', '#CE93D8', '#80DEEA', '#FF8A80'];

export type GraphLane = {
  /** 0 is the node column (straight down to the next line); 1… are the lanes to its right. */
  lane: number;
  /** Row index of the line that makes the resource. */
  from: number;
  /** Row index of the last line it feeds. */
  to: number;
  item: string;
  color: string;
  /** Lines it feeds, with whether that link is confirmed. */
  consumers: { row: number; firm: boolean }[];
  /** Every link on the lane is confirmed. */
  firm: boolean;
};

export type ChainGraph = {
  /** Lanes to the right of the node column. */
  width: number;
  lanes: GraphLane[];
  /** Row index → the color of its node (the resource it sends down), or null. */
  nodeColor: (string | null)[];
  /** Item → lane color, for the labels that go with the graph. */
  colorOf: Record<string, string>;
  /** `${from row key}>${to row key}|${item}` for every feed the graph draws. */
  drawn: Set<string>;
};

export const drawnKey = (from: string, to: string, item: string) => `${from}>${to}|${item}`;

export function chainGraph(chain: FlowChain): ChainGraph {
  const steps = chain.steps;
  const index = new Map(steps.map((s, i) => [s.row.key, i]));
  const lanes: GraphLane[] = [];
  const drawn = new Set<string>();
  if (!chain.linked) return { width: 0, lanes, nodeColor: steps.map(() => null), colorOf: {}, drawn };

  // Each line's resources going down the chain, one group per item.
  const groups: { from: number; item: string; consumers: Map<number, boolean> }[][] = steps.map((s, p) => {
    const byItem = new Map<string, Map<number, boolean>>();
    for (const o of s.outputs) {
      if (o.status === 'rejected' || (o.place !== 'above' && o.place !== 'chain')) continue;
      const c = index.get(o.otherKey);
      if (c === undefined || c <= p) continue; // a loop back up: stays a link under the row
      const m = byItem.get(o.item_short) ?? byItem.set(o.item_short, new Map()).get(o.item_short)!;
      m.set(c, (m.get(c) ?? false) || o.status === 'confirmed');
      drawn.add(drawnKey(s.row.key, o.otherKey, o.item_short));
    }
    return [...byItem].map(([item, consumers]) => ({ from: p, item, consumers }));
  });

  // Colors in the order resources first appear down the chain.
  const colorOf: Record<string, string> = {};
  let n = 0;
  for (const g of groups.flat()) if (!(g.item in colorOf)) colorOf[g.item] = LANE_PALETTE[n++ % LANE_PALETTE.length];

  const toLane = (g: (typeof groups)[number][number], lane: number): GraphLane => {
    const consumers = [...g.consumers].map(([row, firm]) => ({ row, firm })).sort((a, b) => a.row - b.row);
    return { lane, from: g.from, to: consumers[consumers.length - 1].row, item: g.item, color: colorOf[g.item], consumers, firm: consumers.every((c) => c.firm) };
  };

  // One resource that only feeds the next line runs straight down the node column (its main
  // product if it has one), so a plain run reads as a straight line.
  const side: GraphLane[] = [];
  groups.forEach((list, p) => {
    const nextOnly = list.filter((g) => g.consumers.size === 1 && g.consumers.has(p + 1));
    const primary = steps[p].row.primary;
    const straight = nextOnly.find((g) => g.item === primary) ?? nextOnly[0];
    for (const g of list) (g === straight ? lanes : side).push(toLane(g, g === straight ? 0 : -1));
  });

  // Side lanes: shortest first, each in the first lane it fits, so long lanes sit outside and
  // their crossings stay few. Lanes may touch at a row: one arrives above the node, the next leaves below.
  side.sort((a, b) => a.to - a.from - (b.to - b.from) || a.from - b.from);
  const used: GraphLane[][] = [];
  for (const l of side) {
    let k = 0;
    while (used[k]?.some((o) => l.from < o.to && o.from < l.to)) k++;
    (used[k] ??= []).push(l);
    l.lane = k + 1;
    lanes.push(l);
  }

  const nodeColor = steps.map((s, p) => {
    const mine = lanes.filter((l) => l.from === p);
    return (mine.find((l) => l.item === s.row.primary) ?? mine[0])?.color ?? null;
  });
  return { width: used.length, lanes: lanes.sort((a, b) => a.lane - b.lane || a.from - b.from), nodeColor, colorOf, drawn };
}

/** What a row's cell of the graph draws. */
export type RowCell = {
  node: string | null;
  /** Lanes passing straight through the row, top to bottom. */
  through: GraphLane[];
  /** Lanes coming in from above, ending at or branching into this node (with the link's firmness). */
  arrive: { lane: GraphLane; firm: boolean; continues: boolean }[];
  /** Lanes leaving this node downward. */
  leave: GraphLane[];
};

export function rowCell(g: ChainGraph, r: number): RowCell {
  const cell: RowCell = { node: g.nodeColor[r] ?? null, through: [], arrive: [], leave: [] };
  for (const l of g.lanes) {
    if (l.from === r) cell.leave.push(l);
    else if (l.from < r && r <= l.to) {
      const c = l.consumers.find((x) => x.row === r);
      if (c) cell.arrive.push({ lane: l, firm: c.firm, continues: r < l.to });
      else cell.through.push(l);
    }
  }
  return cell;
}

/** Lanes that run across the space between row r and row r + 1. */
export function gapLanes(g: ChainGraph, r: number): GraphLane[] {
  return g.lanes.filter((l) => l.from <= r && r + 1 <= l.to);
}
