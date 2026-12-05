// Rob, Dec 5: production lines by floor, then by flow. Each floor lists its lines as chains of what
// feeds what (Copper Ingot → Wire → Cable), not by building type. A chain is the lines on one floor
// that belts or pipes join; inside it, a line comes after the lines that feed it. Anything fed in
// from another chain or floor is an injected input. Pure: no React.
import { floorLabel, majorityFloor, type FloorAssignment } from './floors';
import { buildingStage, type SaveLineConnection, type SaveLineRow } from './lineTable';

/** Where a line's input comes from (or an output goes), relative to the line. */
export type FlowPlace =
  /** The step right above it (input) or right below it (output) in the same chain: the connector. */
  | 'above'
  /** Another step of the same chain. */
  | 'chain'
  /** Another chain on the same floor. */
  | 'floor'
  /** A line on another floor. */
  | 'other-floor';

export type FlowLink = SaveLineConnection & { place: FlowPlace; floor: number | null };

export type FlowStep = {
  row: SaveLineRow;
  /** Everything that feeds the line, with where it comes from. */
  inputs: FlowLink[];
  /** Everything the line feeds, with where it goes. */
  outputs: FlowLink[];
};

export type FlowChain = {
  key: string;
  /** "Copper Ingot → Cable". */
  title: string;
  /** False for the floor's block of lines with no link to another line on this floor. */
  linked: boolean;
  steps: FlowStep[];
  machines: number;
  powerMW: number;
};

export type FlowFloor = {
  /** `f0`, `f1`… or `none`. */
  key: string;
  index: number | null;
  label: string;
  chains: FlowChain[];
  lines: number;
  machines: number;
  powerMW: number;
};

export type FlowLayout = {
  floors: FlowFloor[];
  /** Row key → its floor and chain keys, to open them when jumping to a line. */
  locate: Record<string, { floor: string; chain: string }>;
  /** Row key → floor index (null: no floor). */
  floorOfRow: Record<string, number | null>;
};

const live = (c: SaveLineConnection) => c.status !== 'rejected';
const floorKey = (i: number | null) => (i === null ? 'none' : `f${i}`);

export function flowLayout(rows: readonly SaveLineRow[], floors: FloorAssignment | null, label: (row: SaveLineRow) => string): FlowLayout {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const floorOfRow: Record<string, number | null> = {};
  for (const r of rows) floorOfRow[r.key] = floors ? majorityFloor(r.keys, floors.floorOf) : null;

  // Lines by floor.
  const onFloor = new Map<number | null, SaveLineRow[]>();
  for (const r of rows) {
    const f = floorOfRow[r.key];
    (onFloor.get(f) ?? onFloor.set(f, []).get(f)!).push(r);
  }

  const sameFloor = (a: string, b: string) => byKey.has(b) && floorOfRow[a] === floorOfRow[b];
  const byStage = (a: SaveLineRow, b: SaveLineRow) =>
    buildingStage(a.building) - buildingStage(b.building) || label(a).localeCompare(label(b)) || b.keys.length - a.keys.length || (a.key < b.key ? -1 : 1);

  const locate: FlowLayout['locate'] = {};
  const out: FlowFloor[] = [];
  const floorIndexes = [...onFloor.keys()].sort((a, b) => (a === null ? 1 : b === null ? -1 : a - b));

  for (const fi of floorIndexes) {
    const list = onFloor.get(fi)!;
    const fk = floorKey(fi);
    // Chains: lines joined by a live belt or pipe on this floor (either direction).
    const seen = new Set<string>();
    const groups: SaveLineRow[][] = [];
    for (const start of [...list].sort(byStage)) {
      if (seen.has(start.key)) continue;
      const group: SaveLineRow[] = [];
      const stack = [start];
      seen.add(start.key);
      while (stack.length) {
        const r = stack.pop()!;
        group.push(r);
        for (const c of [...r.fedBy, ...r.feeds]) {
          if (!live(c) || seen.has(c.otherKey) || !sameFloor(r.key, c.otherKey)) continue;
          seen.add(c.otherKey);
          stack.push(byKey.get(c.otherKey)!);
        }
      }
      groups.push(group);
    }

    const step = (row: SaveLineRow): FlowStep => ({ row, inputs: [], outputs: [] });
    const chains: FlowChain[] = [];
    const singles: SaveLineRow[] = [];
    for (const g of groups) {
      if (g.length === 1) singles.push(g[0]);
      else chains.push({ key: '', title: '', linked: true, steps: orderChain(g, byStage).map(step), machines: 0, powerMW: 0 });
    }
    // Chains built on raw materials first, then bigger chains first.
    const firstStage = (c: FlowChain) => Math.min(...c.steps.map((s) => buildingStage(s.row.building)));
    chains.sort((a, b) => firstStage(a) - firstStage(b) || b.steps.length - a.steps.length || label(a.steps[0].row).localeCompare(label(b.steps[0].row)));
    if (singles.length) chains.push({ key: '', title: '', linked: false, steps: singles.sort(byStage).map(step), machines: 0, powerMW: 0 });

    for (const c of chains) {
      c.key = c.linked ? `${fk}:${c.steps[0].row.key}` : `${fk}:other`;
      c.title = c.linked ? chainTitle(c, label) : 'Lines with no link on this floor';
      for (const s of c.steps) {
        locate[s.row.key] = { floor: fk, chain: c.key };
        c.machines += s.row.keys.length;
        c.powerMW += s.row.totals.powerMW;
      }
    }
    out.push({
      key: fk,
      index: fi,
      label: fi === null ? 'No floor' : (floors?.floors.find((f) => f.index === fi)?.label ?? floorLabel(fi)),
      chains,
      lines: list.length,
      machines: chains.reduce((n, c) => n + c.machines, 0),
      powerMW: chains.reduce((n, c) => n + c.powerMW, 0),
    });
  }

  // Where each input comes from and each output goes, once every line has its chain.
  for (const f of out) {
    for (const c of f.chains) {
      c.steps.forEach((s, i) => {
        const prev = c.linked && i > 0 ? c.steps[i - 1].row.key : null;
        const next = c.linked && i + 1 < c.steps.length ? c.steps[i + 1].row.key : null;
        const place = (other: string, adjacent: string | null): FlowPlace => {
          const at = locate[other];
          if (!at || at.floor !== f.key) return 'other-floor';
          if (at.chain !== c.key || !c.linked) return 'floor';
          return other === adjacent ? 'above' : 'chain';
        };
        s.inputs = s.row.fedBy.map((k) => ({ ...k, place: place(k.otherKey, prev), floor: floorOfRow[k.otherKey] ?? null }));
        s.outputs = s.row.feeds.map((k) => ({ ...k, place: place(k.otherKey, next), floor: floorOfRow[k.otherKey] ?? null }));
      });
    }
  }
  return { floors: out, locate, floorOfRow };
}

/**
 * Lines in feed order: a line comes after every line on the chain that feeds it. Among the lines
 * that are ready, the one fed by the most recently placed line goes next, so a run reads straight
 * down (Copper Ingot → Wire → Cable) before the next branch starts. In a loop (a line fed by one it
 * feeds, directly or not), the feed coming back round doesn't hold the line up.
 */
function orderChain(group: SaveLineRow[], byStage: (a: SaveLineRow, b: SaveLineRow) => number): SaveLineRow[] {
  const keys = new Set(group.map((r) => r.key));
  const parents = new Map(group.map((r) => [r.key, new Set(r.fedBy.filter((c) => live(c) && c.otherKey !== r.key && keys.has(c.otherKey)).map((c) => c.otherKey))]));
  const children = new Map<string, string[]>(group.map((r) => [r.key, []]));
  for (const [k, ps] of parents) for (const p of ps) children.get(p)!.push(k);
  const downstream = (from: string) => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      for (const c of children.get(stack.pop()!)!) {
        if (seen.has(c)) continue;
        seen.add(c);
        stack.push(c);
      }
    }
    return seen;
  };
  // Feeders that are also downstream of the line close a loop: they don't hold it up.
  const blocking = new Map(
    group.map((r) => {
      const down = downstream(r.key);
      return [r.key, [...parents.get(r.key)!].filter((p) => !down.has(p))] as const;
    }),
  );
  const placedAt = new Map<string, number>();
  const order: SaveLineRow[] = [];
  const waiting = (r: SaveLineRow) => blocking.get(r.key)!.filter((p) => !placedAt.has(p)).length;
  const lastParent = (r: SaveLineRow) => Math.max(-1, ...[...parents.get(r.key)!].map((p) => placedAt.get(p) ?? -1));
  while (order.length < group.length) {
    const left = group.filter((r) => !placedAt.has(r.key));
    let ready = left.filter((r) => waiting(r) === 0);
    if (ready.length === 0) {
      const least = Math.min(...left.map(waiting));
      ready = left.filter((r) => waiting(r) === least);
    }
    ready.sort((a, b) => lastParent(b) - lastParent(a) || byStage(a, b));
    placedAt.set(ready[0].key, order.length);
    order.push(ready[0]);
  }
  return order;
}

/** "Copper Ingot → Cable": the first line's product → what the chain's last lines make. */
function chainTitle(c: FlowChain, label: (row: SaveLineRow) => string): string {
  const keys = new Set(c.steps.map((s) => s.row.key));
  const ends = c.steps.filter((s) => !s.row.feeds.some((k) => live(k) && keys.has(k.otherKey) && k.otherKey !== s.row.key));
  const first = label(c.steps[0].row);
  const last = [...new Set(ends.map((s) => label(s.row)))].filter((n) => n !== first);
  if (last.length === 0) return first;
  return `${first} → ${last.slice(0, 2).join(', ')}${last.length > 2 ? ` +${last.length - 2}` : ''}`;
}
