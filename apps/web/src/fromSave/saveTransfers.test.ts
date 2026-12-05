import { describe, expect, it } from 'vitest';
import type { AuditItem, LineRow, LinkRow } from '@satisfactories/model';
import type { SaveBalance } from '@satisfactories/snapshot-store';
import { factoryTransfers, groupTransfers } from './saveTransfers';
import { coverage, saveFactoryItems } from './saveItemBalance';
import type { SaveLineRow } from './lineTable';

const line = (id: string, factory_id: string): LineRow =>
  ({ id, world_id: 'w', factory_id, name: id, section_label: '', recipe_short: 'R', member_keys: [], signature: { recipe_short: 'R', input_endpoints: [], output_endpoints: [] }, status: 'confirmed', notes: '' }) as LineRow;
const link = (p: Partial<LinkRow> & Pick<LinkRow, 'id' | 'from' | 'to' | 'medium'>): LinkRow =>
  ({ world_id: 'w', item_short: 'Desc_Wire_C', via_vehicle_key: null, rate_override: null, status: 'confirmed', ...p }) as LinkRow;

const names = { a: 'Alpha', b: 'Beta', c: 'Gamma' };
const lines = [line('la', 'a'), line('la2', 'a'), line('lb', 'b')];

describe('factoryTransfers', () => {
  it('finds confirmed train, truck, drone, belt and pipe links across the edge, both ways', () => {
    const links = [
      link({ id: 'k1', from: { kind: 'factory', id: 'b' }, to: { kind: 'factory', id: 'a' }, medium: 'train', item_short: 'Desc_Coal_C' }),
      link({ id: 'k2', from: { kind: 'line', id: 'la' }, to: { kind: 'line', id: 'lb' }, medium: 'belt', rate_override: 60 as LinkRow['rate_override'] }),
      link({ id: 'k3', from: { kind: 'factory', id: 'a' }, to: { kind: 'station', id: 'st1' }, medium: 'drone' }),
      link({ id: 'k4', from: { kind: 'line', id: 'la' }, to: { kind: 'line', id: 'la2' }, medium: 'belt' }), // inside A
      link({ id: 'k5', from: { kind: 'factory', id: 'b' }, to: { kind: 'factory', id: 'c' }, medium: 'truck' }), // not A
      link({ id: 'k6', from: { kind: 'factory', id: 'b' }, to: { kind: 'factory', id: 'a' }, medium: 'truck', status: 'rejected' }),
    ];
    const t = factoryTransfers({ factoryId: 'a', links, lines, audit: [], factoryNames: names });
    expect(t.imports.map((x) => [x.key, x.medium, x.partnerName, x.status])).toEqual([['k1', 'train', 'Beta', 'confirmed']]);
    expect(t.exports.map((x) => [x.key, x.medium, x.partnerName, x.rate])).toEqual([
      ['k3', 'drone', 'a drone station', null],
      ['k2', 'belt', 'Beta', 60],
    ]);
    expect(t.exports[1].localLineId).toBe('la');
    expect(t.exports[1].partnerLineId).toBe('lb');
  });

  it('adds the review tray suggestions from any factory, once, after the confirmed ones', () => {
    const audit = [
      {
        fingerprint: 'f1',
        world_id: 'w',
        factory_id: 'b',
        type: 'transport_link_unconfirmed',
        refs: [],
        message: '',
        detail: { kind: 'transport_link', from: { kind: 'factory', id: 'b' }, to: { kind: 'factory', id: 'a' }, from_name: 'Beta', to_name: 'Alpha', item_short: 'Desc_Coal_C', medium: 'drone', via_vehicle_key: null, measured_rate: 42 },
      },
      {
        fingerprint: 'f2',
        world_id: 'w',
        factory_id: 'a',
        type: 'transport_link_unconfirmed',
        refs: [],
        message: '',
        detail: { kind: 'transport_link', from: { kind: 'factory', id: 'a' }, to: { kind: 'station', id: 's' }, from_name: 'Alpha', to_name: 'North Yard', item_short: 'Desc_Wire_C', medium: 'train', via_vehicle_key: null },
      },
      {
        fingerprint: 'f3',
        world_id: 'w',
        factory_id: 'b',
        type: 'link_unconfirmed',
        refs: [],
        message: '',
        detail: { kind: 'link', from_line_id: 'lb', to_line_id: 'la', item_short: 'Desc_Cable_C', medium: 'pipe', suggestion_fingerprint: 'k' },
      },
      {
        fingerprint: 'f4',
        world_id: 'w',
        factory_id: 'a',
        type: 'link_unconfirmed',
        refs: [],
        message: '',
        detail: { kind: 'link', from_line_id: 'la', to_line_id: 'la2', item_short: 'Desc_Cable_C', medium: 'belt' },
      },
    ] as unknown as AuditItem[];
    const t = factoryTransfers({ factoryId: 'a', links: [], lines, audit, factoryNames: names });
    // A drone's measured rate covers the whole route (every item), so it isn't this item's rate.
    expect(t.imports.map((x) => [x.key, x.medium, x.status, x.rate, x.routeRate ?? null])).toEqual([
      ['f3', 'pipe', 'suggested', null, null], // Beta, Cable before Coal
      ['f1', 'drone', 'suggested', null, 42],
    ]);
    expect(t.exports.map((x) => [x.partnerName, x.partnerFactoryId])).toEqual([['North Yard', null]]);
  });

  it('groups by item and only sums rates when every leg has one', () => {
    const base = { dir: 'import' as const, medium: 'train' as const, status: 'confirmed' as const, partnerFactoryId: 'b', partnerName: 'Beta', localLineId: null, partnerLineId: null };
    const g = groupTransfers([
      { ...base, key: '1', item_short: 'X', rate: 10 },
      { ...base, key: '2', item_short: 'X', rate: null },
      { ...base, key: '3', item_short: 'Y', rate: 5 },
    ]);
    expect(g.map((x) => [x.item_short, x.legs.length, x.knownRate, x.allKnown])).toEqual([
      ['X', 2, 10, false],
      ['Y', 1, 5, true],
    ]);
  });
});

describe('saveFactoryItems', () => {
  const group = {
    items: { Desc_OreCopper_C: { produced: 300, consumed: 420 }, Desc_CopperIngot_C: { produced: 420, consumed: 120 }, Desc_Wire_C: { produced: 240, consumed: 0 } },
    sources: [
      { kind: 'extractor', id: 'Build_MinerMk2_C', item: 'Desc_OreCopper_C', dir: 'out', rate: 300, machines: 2 },
      { kind: 'recipe', id: 'Recipe_IngotCopper_C', item: 'Desc_CopperIngot_C', dir: 'out', rate: 420, machines: 14 },
      { kind: 'recipe', id: 'Recipe_IngotCopper_C', item: 'Desc_OreCopper_C', dir: 'in', rate: 420, machines: 14 },
      { kind: 'recipe', id: 'Recipe_Wire_C', item: 'Desc_Wire_C', dir: 'out', rate: 240, machines: 8 },
      { kind: 'recipe', id: 'Recipe_Wire_C', item: 'Desc_CopperIngot_C', dir: 'in', rate: 120, machines: 8 },
    ],
  } as unknown as SaveBalance['world'];
  const nm = { Desc_OreCopper_C: 'Copper Ore', Desc_CopperIngot_C: 'Copper Ingot', Desc_Wire_C: 'Wire', Build_MinerMk2_C: 'Miner Mk.2' };
  const row = (key: string, kind: SaveLineRow['kind'], products: [string, number][], ingredients: [string, number][]) =>
    ({ key, kind, name: key, keys: ['m1', 'm2'], totals: { products, ingredients, powerMW: 0, unknown: 0, clocks: [] } }) as unknown as SaveLineRow;

  it('splits gross, deficit and surplus, and names who makes and uses each item', () => {
    const rows = [row('Copper Ingot', 'confirmed', [['Desc_CopperIngot_C', 420]], [['Desc_OreCopper_C', 420]])];
    const imp = { key: 't', dir: 'import' as const, item_short: 'Desc_OreCopper_C', medium: 'train' as const, status: 'confirmed' as const, partnerFactoryId: 'b', partnerName: 'Beta', localLineId: null, partnerLineId: null, rate: null };
    const s = saveFactoryItems({ group, names: nm, transfers: { imports: [imp], exports: [] }, rows });
    expect(s.produced.map((e) => e.item)).toEqual(['Copper Ingot', 'Copper Ore', 'Wire']);
    expect(s.deficit.map((e) => [e.item, e.net])).toEqual([['Copper Ore', -120]]);
    expect(s.surplus.map((e) => [e.item, e.net])).toEqual([
      ['Copper Ingot', 300],
      ['Wire', 240],
    ]);
    const ore = s.byCls.Desc_OreCopper_C;
    expect(ore.makers.map((p) => [p.name, p.kind, p.rate])).toEqual([['Miner Mk.2', 'extractor', 300]]);
    expect(ore.users.map((p) => [p.name, p.kind, p.lineKey])).toEqual([['Copper Ingot', 'line', 'Copper Ingot']]);
    // Wire's recipe has no line here: it shows as machines not in a line.
    expect(s.byCls.Desc_Wire_C.makers.map((p) => [p.name, p.rate])).toEqual([['Machines not in a line', 240]]);
    expect(coverage(ore)).toBe('1 import');
    expect(coverage(s.byCls.Desc_Wire_C)).toBe('Not sent anywhere');
    expect(s.clsByName['Copper Ingot']).toBe('Desc_CopperIngot_C');
  });

  it('falls back to recipes while lines are read', () => {
    const s = saveFactoryItems({ group, names: nm, transfers: { imports: [], exports: [] }, rows: null });
    expect(s.byCls.Desc_CopperIngot_C.makers.map((p) => [p.kind, p.rate])).toEqual([['recipe', 420]]);
    expect(coverage(s.byCls.Desc_OreCopper_C)).toBe('No known source');
  });
});
