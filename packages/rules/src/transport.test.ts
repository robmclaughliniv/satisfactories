import { describe, expect, it } from 'vitest';
import type { ReconcileDecisionsSlice, SnapshotTables } from '@satisfactories/model';
import { dataset } from '@satisfactories/reference';
import { deriveFromView } from './derive';
import { reconcile } from './reconcile';
import { snapshotViewFromRows } from './view';
import { SnapBuilder } from './test/builder';

const FAR = 500_000;
const square = (cx: number, r = 100_000) => [
  { x: cx - r, y: -r },
  { x: cx + r, y: -r },
  { x: cx + r, y: r },
  { x: cx - r, y: r },
];

/**
 * Factory A (x = 0) makes iron plate and loads it on a train; factory B (x = FAR) unloads it into
 * an assembler. A drone carries motors A → B; a truck carries coal from A to a station outside
 * every factory (x = -FAR).
 */
function world(opts: { train?: boolean } = {}): SnapshotTables {
  const s = new SnapBuilder();
  const plates = s.constructor_('Recipe_IronPlate_C', { name: 'plates' });
  const p1 = s.add('Build_TrainDockingStation_C', 'station', { name: 'p1' });
  const sa = s.add('Build_TrainStation_C', 'station', { name: 'sa' });
  s.beltBetween(plates, 'Output0', p1, 'Input0');
  const p2 = s.add('Build_TrainDockingStation_C', 'station', { name: 'p2', x: FAR });
  const sb = s.add('Build_TrainStation_C', 'station', { name: 'sb', x: FAR });
  const rip = s.add('Build_AssemblerMk1_C', 'production', { name: 'rip', recipe: 'Recipe_IronPlateReinforced_C', x: FAR });
  s.beltBetween(p2, 'Output0', rip, 'Input0');
  const d1 = s.add('Build_DroneStation_C', 'station', { name: 'd1' });
  const d2 = s.add('Build_DroneStation_C', 'station', { name: 'd2', x: FAR });
  const t1 = s.add('Build_TruckStation_C', 'station', { name: 't1' });
  const t2 = s.add('Build_TruckStation_C', 'station', { name: 't2', x: -FAR });

  const tables = s.tables();
  const id = (key: string) => tables.buildable!.find((b) => b.key === key)!.id;
  const station = (key: string, type: 'train' | 'truck' | 'drone', name: string, mode: 'load' | 'unload' | null = null) => ({
    snapshot_id: 't', key, buildable_id: id(key), type, name, mode,
  });
  const train = 'Persistent_Level:PersistentLevel.BP_Train_C_1';
  const truck = 'Persistent_Level:PersistentLevel.BP_Truck_C_1';
  return {
    ...tables,
    station: [
      station(sa, 'train', 'Plate Yard'),
      station(sb, 'train', 'Plate Drop'),
      station(d1, 'drone', 'Motors OUT'),
      station(d2, 'drone', 'Motors IN'),
      station(t1, 'truck', '', 'load'),
      station(t2, 'truck', '', 'unload'),
    ],
    platform: [
      { snapshot_id: 't', key: p1, station_key: sa, index: 1, medium: 'solid', mode: 'load', smoothed_rate: 10 },
      { snapshot_id: 't', key: p2, station_key: sb, index: 1, medium: 'solid', mode: 'unload', smoothed_rate: 10 },
    ],
    vehicle: [
      ...(opts.train === false ? [] : [{ snapshot_id: 't', key: train, type: 'train' as const, name: 'Plate Express' }]),
      { snapshot_id: 't', key: truck, type: 'truck', name: 'Coal run' },
    ],
    vehicle_route_station: [
      ...(opts.train === false
        ? []
        : [
            { snapshot_id: 't', vehicle_key: train, seq: 0, station_key: sa, inferred: false },
            { snapshot_id: 't', vehicle_key: train, seq: 1, station_key: sb, inferred: false },
          ]),
      { snapshot_id: 't', vehicle_key: truck, seq: 0, station_key: t1, inferred: true },
      { snapshot_id: 't', vehicle_key: truck, seq: 1, station_key: t2, inferred: true },
    ],
    drone_route: [{ snapshot_id: 't', port_key: d1, destination_port_key: d2, trip_seconds: 60, items_in_per_trip: 0, items_out_per_trip: 100 }],
    inventory_item: [
      { snapshot_id: 't', buildable_id: id(d1), role: 'input', slot: 0, item_short: 'Desc_Motor_C', count: 50 },
      { snapshot_id: 't', buildable_id: id(d1), role: 'fuel', slot: 0, item_short: 'Desc_Battery_C', count: 5 },
      { snapshot_id: 't', buildable_id: id(t1), role: 'storage', slot: 0, item_short: 'Desc_Coal_C', count: 500 },
      { snapshot_id: 't', buildable_id: id(t1), role: 'fuel', slot: 0, item_short: 'Desc_Fuel_C', count: 5 },
    ],
  } as SnapshotTables;
}

const derive = (t: SnapshotTables) => deriveFromView(snapshotViewFromRows(t), dataset);

function slice(over: Partial<ReconcileDecisionsSlice> = {}): ReconcileDecisionsSlice {
  return {
    world_id: 'w1',
    factories: [
      { id: 'fa', polygon: square(0), include: [], exclude: [], name: 'Plate Works' },
      { id: 'fb', polygon: square(FAR), include: [], exclude: [], name: 'Frame Works' },
    ],
    lines: [],
    line_overrides: [],
    links: [],
    storage_roles: [],
    dismissals: [],
    ...over,
  };
}

const run = (t: SnapshotTables, s: ReconcileDecisionsSlice) => {
  const view = snapshotViewFromRows(t);
  return reconcile({ ...s, view, reference: dataset });
};
const transportItems = (r: ReturnType<typeof run>) => r.auditItems.filter((i) => i.type.startsWith('transport_link'));

describe('suggestTransportLinks', () => {
  it('pairs load and unload terminals for trains, trucks and drones, with the cargo', () => {
    const d = derive(world());
    expect(d.transport.map((t) => [t.medium, t.from_name, t.to_name, t.item_short, t.item_source, t.vehicle_keys.length, t.measured_rate])).toEqual([
      ['drone', 'Motors OUT', 'Motors IN', 'Desc_Motor_C', 'inventory', 0, 100],
      ['train', 'Plate Yard #1', 'Plate Drop #1', 'Desc_IronPlate_C', 'lines', 1, null],
      ['truck', '', '', 'Desc_Coal_C', 'inventory', 1, null],
    ]);
    // Fuel slots are never cargo.
    expect(d.transport.some((t) => t.item_short === 'Desc_Battery_C' || t.item_short === 'Desc_Fuel_C')).toBe(false);
  });

  it('is deterministic whatever the row order', () => {
    const t = world();
    const shuffled = { ...t, station: [...t.station!].reverse(), vehicle_route_station: [...t.vehicle_route_station!].reverse(), inventory_item: [...t.inventory_item!].reverse() };
    expect(derive(shuffled).transport).toEqual(derive(t).transport);
  });

  it('suggests nothing for a snapshot without transport tables', () => {
    const t = world();
    expect(derive({ buildable: t.buildable, component: t.component, edge: t.edge }).transport).toEqual([]);
  });
});

describe('reconcile: transport links (Phase 4.1)', () => {
  it('reports each route between factories (or a factory and a loose station) once', () => {
    const items = transportItems(run(world(), slice()));
    expect(items.map((i) => [i.type, i.factory_id, i.message])).toEqual(
      expect.arrayContaining([
        ['transport_link_unconfirmed', 'fa', 'Plate Works sends Iron Plate to Frame Works by train'],
        ['transport_link_unconfirmed', 'fa', 'Plate Works sends Motor to Frame Works by drone (about 100/min)'],
        ['transport_link_unconfirmed', 'fa', 'Plate Works sends Coal to a truck station by truck'],
      ]),
    );
    expect(items).toHaveLength(3);
    const truck = items.find((i) => i.detail?.kind === 'transport_link' && i.detail.medium === 'truck')!;
    expect(truck.detail).toMatchObject({ from: { kind: 'factory', id: 'fa' }, to: { kind: 'station', id: expect.stringContaining('TruckStation_C_t2') }, via_vehicle_key: expect.stringContaining('BP_Truck_C_1') });
  });

  it('keeps a confirmed link across a re-import, and a rejected one stays quiet', () => {
    const first = transportItems(run(world(), slice()));
    const toLink = (type: 'train' | 'drone', status: 'confirmed' | 'rejected', id: string) => {
      const i = first.find((x) => x.detail?.kind === 'transport_link' && x.detail.medium === type)!;
      const d = i.detail as Extract<NonNullable<typeof i.detail>, { kind: 'transport_link' }>;
      return { id, from: d.from, to: d.to, item_short: d.item_short, medium: d.medium, status };
    };
    const links = [toLink('train', 'confirmed', 'lk1'), toLink('drone', 'rejected', 'lk2')];
    // A re-import: a fresh build of the same world (same keys, new snapshot).
    const again = transportItems(run(world(), slice({ links })));
    expect(again.map((i) => i.detail?.kind === 'transport_link' && i.detail.medium)).toEqual(['truck']);
  });

  it('flags a confirmed link whose route or factory is gone', () => {
    const first = transportItems(run(world(), slice()));
    const train = first.find((x) => x.detail?.kind === 'transport_link' && x.detail.medium === 'train')!.detail as Extract<NonNullable<(typeof first)[number]['detail']>, { kind: 'transport_link' }>;
    const link = { id: 'lk1', from: train.from, to: train.to, item_short: train.item_short, medium: train.medium, status: 'confirmed' as const };

    const noTrain = transportItems(run(world({ train: false }), slice({ links: [link] })));
    expect(noTrain.find((i) => i.type === 'transport_link_orphaned')).toMatchObject({
      refs: ['lk1', 'route_missing'],
      message: 'Plate Works → Frame Works (Iron Plate by train): no train runs it in this save',
      detail: { kind: 'transport_link', link_id: 'lk1', reason: 'route_missing' },
    });

    const noFactory = transportItems(run(world(), slice({ links: [link], factories: [slice().factories[0]] })));
    expect(noFactory.find((i) => i.type === 'transport_link_orphaned')?.detail).toMatchObject({ reason: 'factory_missing' });
  });

  it('leaves out a route inside one factory', () => {
    const one = slice({ factories: [{ id: 'all', polygon: square(0, 2 * FAR), include: [], exclude: [], name: 'Everything' }] });
    expect(transportItems(run(world(), one))).toEqual([]);
  });
});
