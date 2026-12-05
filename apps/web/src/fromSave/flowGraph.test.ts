import { describe, expect, it } from 'vitest';
import { chainGraph, gapLanes, rowCell } from './flowGraph';
import type { FlowChain, FlowLink, FlowStep } from './flowLayout';
import type { SaveLineRow } from './lineTable';

function row(key: string, primary: string): SaveLineRow {
  return { key, kind: 'confirmed', name: key, recipe_short: key, recipeName: key, machineClass: '', building: 'Constructor', keys: [`${key}-m`], totals: { products: [], ingredients: [], powerMW: 1, unknown: 0, clocks: [] }, primary, notes: [], view: null, suggestion: null, fedBy: [], feeds: [] };
}

/** A chain in the given order; `feeds` is [from, to, item, status?]. Places are worked out like flowLayout does. */
function chain(keys: string[], feeds: [string, string, string, FlowLink['status']?][]): FlowChain {
  const steps: FlowStep[] = keys.map((k) => ({ row: row(k, k), inputs: [], outputs: [] }));
  const at = new Map(keys.map((k, i) => [k, i]));
  for (const [from, to, item, status = 'confirmed'] of feeds) {
    const f = at.get(from)!;
    const t = at.get(to)!;
    const base = { key: `${from}>${to}:${item}`, item_short: item, medium: 'belt' as const, rate: 30, status, link: null, floor: 0 };
    steps[f].outputs.push({ ...base, other: to, otherKey: to, place: t === f + 1 ? 'above' : 'chain' });
    steps[t].inputs.push({ ...base, other: from, otherKey: from, place: t === f + 1 ? 'above' : 'chain' });
  }
  return { key: 'f0:x', title: '', linked: true, steps, machines: keys.length, powerMW: keys.length };
}

// Rob's Homebase Floor 1: Iron Ingot → Iron Plate → Iron Rod → Screws → Reinforced Iron Plate → Rotor.
const homebase = chain(
  ['Ingot', 'Plate', 'Rod', 'Screws', 'RIP', 'Rotor'],
  [
    ['Ingot', 'Plate', 'Ingot'],
    ['Ingot', 'Rod', 'Ingot'],
    ['Rod', 'Screws', 'Rod'],
    ['Rod', 'Rotor', 'Rod'],
    ['Screws', 'RIP', 'Screws'],
    ['Screws', 'Rotor', 'Screws'],
    ['Plate', 'RIP', 'Plate'],
  ],
);

describe('chainGraph', () => {
  const g = chainGraph(homebase);

  it('draws every feed down the chain, one lane per resource per maker', () => {
    expect(g.lanes.map((l) => [l.item, l.from, l.to, l.consumers.map((c) => c.row)])).toEqual(
      expect.arrayContaining([
        ['Ingot', 0, 2, [1, 2]],
        ['Plate', 1, 4, [4]],
        ['Rod', 2, 5, [3, 5]],
        ['Screws', 3, 5, [4, 5]],
      ]),
    );
    expect(g.lanes).toHaveLength(4);
    for (const k of ['Ingot>Plate|Ingot', 'Ingot>Rod|Ingot', 'Rod>Rotor|Rod', 'Screws>Rotor|Screws', 'Plate>RIP|Plate']) expect(g.drawn.has(k)).toBe(true);
  });

  it('keeps lanes that are alive at the same time apart', () => {
    for (const a of g.lanes)
      for (const b of g.lanes) if (a !== b && a.lane === b.lane) expect(a.from >= b.to || b.from >= a.to).toBe(true);
    // Plate (rows 1-4), Rod (2-5) and Screws (3-5) overlap: three side lanes.
    expect(g.width).toBe(3);
  });

  it('gives each resource its own color and colors nodes by what they send down', () => {
    expect(new Set(Object.values(g.colorOf)).size).toBe(4);
    expect(g.nodeColor[0]).toBe(g.colorOf.Ingot);
    expect(g.nodeColor[5]).toBeNull(); // Rotor feeds nothing on the chain
  });

  it('runs a resource that only feeds the next line straight down the node column', () => {
    const run = chainGraph(chain(['A', 'B', 'C'], [['A', 'B', 'a'], ['B', 'C', 'b']]));
    expect(run.width).toBe(0);
    expect(run.lanes.map((l) => l.lane)).toEqual([0, 0]);
    expect(rowCell(run, 1).arrive.map((a) => a.lane.item)).toEqual(['a']);
    expect(rowCell(run, 1).leave.map((l) => l.item)).toEqual(['b']);
    expect(gapLanes(run, 0).map((l) => l.item)).toEqual(['a']);
  });

  it('branches a lane into a line in the middle and carries it on', () => {
    const c = rowCell(g, 1);
    const ingot = c.arrive.find((a) => a.lane.item === 'Ingot')!;
    expect(ingot.continues).toBe(true);
    expect(rowCell(g, 2).arrive.find((a) => a.lane.item === 'Ingot')!.continues).toBe(false);
    expect(rowCell(g, 3).through.map((l) => l.item)).toEqual(['Plate']);
  });

  it('leaves feeds back up the chain and rejected links undrawn', () => {
    const loop = chainGraph(chain(['A', 'B'], [['A', 'B', 'a'], ['B', 'A', 'b'], ['A', 'B', 'z', 'rejected']]));
    expect(loop.lanes.map((l) => l.item)).toEqual(['a']);
    expect(loop.drawn.has('B>A|b')).toBe(false);
  });

  it('dashes a lane unless every link on it is confirmed', () => {
    const mixed = chainGraph(chain(['A', 'B', 'C'], [['A', 'B', 'a'], ['A', 'C', 'a', 'suggested']]));
    expect(mixed.lanes[0].firm).toBe(false);
    expect(mixed.lanes[0].consumers).toEqual([
      { row: 1, firm: true },
      { row: 2, firm: false },
    ]);
  });
});
