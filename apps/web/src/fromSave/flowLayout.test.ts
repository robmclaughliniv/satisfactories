import { describe, expect, it } from 'vitest';
import type { FloorAssignment } from './floors';
import { flowLayout } from './flowLayout';
import type { SaveLineConnection, SaveLineRow } from './lineTable';

function row(key: string, building: string, keys: string[]): SaveLineRow {
  return { key, kind: 'confirmed', name: key, recipe_short: key, recipeName: key, machineClass: '', building, keys, totals: { products: [], ingredients: [], powerMW: 1, unknown: 0, clocks: [] }, primary: null, notes: [], view: null, suggestion: null, fedBy: [], feeds: [] };
}
function link(from: SaveLineRow, to: SaveLineRow, status: SaveLineConnection['status'] = 'confirmed') {
  const base = { key: `${from.key}>${to.key}`, item_short: 'X', medium: 'belt' as const, rate: 60, status, link: null };
  from.feeds.push({ ...base, other: to.name, otherKey: to.key });
  to.fedBy.push({ ...base, other: from.name, otherKey: from.key });
}

describe('flowLayout', () => {
  const copper = row('Copper Ingot', 'Smelter', ['c1', 'c2']);
  const wire = row('Wire', 'Constructor', ['w1']);
  const cable = row('Cable', 'Constructor', ['k1']);
  const iron = row('Iron Ingot', 'Smelter', ['i1']);
  const plate = row('Iron Plate', 'Constructor', ['p1']);
  const screw = row('Screws', 'Constructor', ['s1', 's2', 's3']);
  const lone = row('Concrete', 'Constructor', ['x1']);
  link(copper, wire);
  link(wire, cable);
  link(iron, plate);
  link(plate, screw);
  link(plate, cable, 'rejected');
  const floors: FloorAssignment = {
    source: 'auto',
    floors: [
      { index: 0, label: 'Floor 1', zCm: 0, minZCm: 0, maxZCm: 0, machines: 7 },
      { index: 1, label: 'Floor 2', zCm: 800, minZCm: 800, maxZCm: 800, machines: 3 },
    ],
    floorOf: { c1: 0, c2: 0, w1: 0, k1: 0, i1: 0, p1: 0, x1: 0, s1: 1, s2: 1, s3: 0 },
  };
  // Shuffled on purpose: the order has to come from the links.
  const t = flowLayout([lone, cable, screw, plate, wire, iron, copper], floors, (r) => r.name);

  it('groups by floor, then chains in feed order, unlinked lines last', () => {
    expect(t.floors.map((f) => f.label)).toEqual(['Floor 1', 'Floor 2']);
    const f1 = t.floors[0];
    expect(f1.chains.map((c) => c.title)).toEqual(['Copper Ingot → Cable', 'Iron Ingot → Iron Plate', 'Lines with no link on this floor']);
    expect(f1.chains[0].steps.map((s) => s.row.key)).toEqual(['Copper Ingot', 'Wire', 'Cable']);
    expect(f1.chains[2].linked).toBe(false);
    expect(t.floors[1].chains[0].steps.map((s) => s.row.key)).toEqual(['Screws']);
    expect(t.locate['Wire']).toEqual({ floor: 'f0', chain: 'f0:Copper Ingot' });
  });

  it('says where each input comes from', () => {
    const wireStep = t.floors[0].chains[0].steps[1];
    expect(wireStep.inputs.map((i) => [i.other, i.place])).toEqual([['Copper Ingot', 'above']]);
    const screwStep = t.floors[1].chains[0].steps[0];
    expect(screwStep.inputs.map((i) => [i.other, i.place, i.floor])).toEqual([['Iron Plate', 'other-floor', 0]]);
    const cableStep = t.floors[0].chains[0].steps[2];
    expect(cableStep.inputs.find((i) => i.other === 'Iron Plate')?.place).toBe('floor');
  });

  it('runs a branch straight down before starting the next, and survives loops', () => {
    const a = row('A', 'Smelter', ['a']);
    const b = row('B', 'Constructor', ['b']);
    const c = row('C', 'Assembler', ['c']);
    const d = row('D', 'Constructor', ['d']);
    link(a, b);
    link(a, d);
    link(b, c);
    link(c, b); // loop
    const l = flowLayout([d, c, b, a], null, (r) => r.name);
    expect(l.floors[0].label).toBe('No floor');
    expect(l.floors[0].chains[0].steps.map((s) => s.row.key)).toEqual(['A', 'B', 'C', 'D']);
  });
});
