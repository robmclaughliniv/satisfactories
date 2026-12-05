import { describe, expect, it } from 'vitest';
import { generateSyntheticSnapshot } from '../synthetic';
import { loadedSnapshotDb } from '../test/helpers';
import { floorPlanPaths, networkData, networkPaths, pipeFittingName, pipeFittings, powerPoleName, powerPoles } from './queries';

describe('networkData', () => {
  it('reads paths and places stations, tube entrances and drone pairs', async () => {
    const g = generateSyntheticSnapshot({ saveIdentifier: 'n', preset: 'small' });
    const sid = g.snapshot.id;
    const [a, b, c, d] = g.tables.buildable!.slice(0, 4);
    const buildable = g.tables.buildable!.map((r) => (r.key === d.key ? { ...r, class_short: 'Build_PipeHyperStart_C' } : r));
    const station = [
      { snapshot_id: sid, key: a.key, buildable_id: a.id, type: 'drone' as const, name: 'Coal port' },
      { snapshot_id: sid, key: b.key, buildable_id: b.id, type: 'drone' as const, name: 'Base port' },
      { snapshot_id: sid, key: c.key, buildable_id: c.id, type: 'train' as const, name: 'North' },
    ];
    const drone_route = [{ snapshot_id: sid, port_key: a.key, destination_port_key: b.key }];
    const network_path = [
      { snapshot_id: sid, kind: 'truck' as const, key: 'L1', name: 'Coal run', coords: '[0,0,1000,0]', length_m: 10, min_x: 0 as never, min_y: 0 as never, max_x: 1000 as never, max_y: 0 as never },
      { snapshot_id: sid, kind: 'belt' as const, key: 'B1', name: 'Mk5', coords: '[0,0,500,0]', length_m: 5, min_x: 0 as never, min_y: 0 as never, max_x: 500 as never, max_y: 0 as never },
      { snapshot_id: sid, kind: 'belt' as const, key: 'B2', name: 'Mk6', coords: '[0,100,500,100]', length_m: 5, min_x: 0 as never, min_y: 100 as never, max_x: 500 as never, max_y: 100 as never },
      { snapshot_id: sid, kind: 'pipe' as const, key: 'F1', name: 'Desc_Water_C', coords: '[0,200,800,200]', length_m: 8, min_x: 0 as never, min_y: 200 as never, max_x: 800 as never, max_y: 200 as never },
      { snapshot_id: sid, kind: 'power' as const, key: 'P1', name: '', coords: '[0,0,0,3000]', length_m: 30, min_x: 0 as never, min_y: 0 as never, max_x: 0 as never, max_y: 3000 as never },
    ];
    const { db } = await loadedSnapshotDb(g.snapshot, { ...g.tables, buildable, station, drone_route, network_path });

    const got = networkData(db, sid);
    expect(got.paths).toEqual([{ kind: 'truck', key: 'L1', name: 'Coal run', coords: [0, 0, 1000, 0], length_m: 10 }]);
    expect(got.stops).toEqual(
      expect.arrayContaining([
        { kind: 'drone', key: a.key, name: 'Coal port', x: a.x, y: a.y },
        { kind: 'train', key: c.key, name: 'North', x: c.x, y: c.y },
        { kind: 'hypertube', key: d.key, name: '', x: d.x, y: d.y },
      ]),
    );
    expect(got.stops).toHaveLength(4);
    expect(got.drones).toEqual([{ key: a.key, from: { x: a.x, y: a.y, name: 'Coal port' }, to: { x: b.x, y: b.y, name: 'Base port' } }]);
    expect(got.heavyCounts).toEqual({ belt: 2, pipe: 1, power: 1 });
    expect(networkPaths(db, sid, 'belt').map((p) => [p.key, p.name, p.coords])).toEqual(
      expect.arrayContaining([['B1', 'Mk5', [0, 0, 500, 0]], ['B2', 'Mk6', [0, 100, 500, 100]]]),
    );
    expect(networkPaths(db, sid, 'power')).toEqual([{ kind: 'power', key: 'P1', name: '', coords: [0, 0, 0, 3000], length_m: 30 }]);
    expect(networkPaths(db, sid, 'pipe')).toEqual([{ kind: 'pipe', key: 'F1', name: 'Desc_Water_C', coords: [0, 200, 800, 200], length_m: 8 }]);
    expect(networkPaths(db, 'nope', 'belt')).toEqual([]);
    expect(pipeFittings(db, 'nope')).toEqual([]);
    expect(powerPoles(db, 'nope')).toEqual([]);
    expect(networkData(db, 'nope')).toEqual({ paths: [], stops: [], drones: [], heavyCounts: { belt: 0, pipe: 0, power: 0 } });

    db.close();
  });
});

describe('pipeFittings', () => {
  it('reads pipeline pumps and valves as pipe dots, not junctions or pipes', async () => {
    const g = generateSyntheticSnapshot({ saveIdentifier: 'f', preset: 'small' });
    const sid = g.snapshot.id;
    const [a, b, c, d] = g.tables.buildable!.slice(0, 4);
    const as: Record<string, string> = {
      [a.key]: 'Build_PipelinePump_C',
      [b.key]: 'Build_PipelinePumpMk2_C',
      [c.key]: 'Build_Valve_C',
      [d.key]: 'Build_PipelineJunction_Cross_C',
    };
    const buildable = g.tables.buildable!.map((r) => (as[r.key] ? { ...r, class_short: as[r.key], category: 'logistics' as never } : r));
    const { db } = await loadedSnapshotDb(g.snapshot, { ...g.tables, buildable });
    expect(pipeFittings(db, sid)).toEqual(
      expect.arrayContaining([
        { kind: 'pipe', key: a.key, name: 'Pipeline pump Mk1', x: a.x, y: a.y },
        { kind: 'pipe', key: b.key, name: 'Pipeline pump Mk2', x: b.x, y: b.y },
        { kind: 'pipe', key: c.key, name: 'Valve', x: c.x, y: c.y },
      ]),
    );
    expect(pipeFittings(db, sid)).toHaveLength(3);
    db.close();
  });

  it('names each kind of fitting', () => {
    expect(['Build_PipelinePump_C', 'Build_PipelinePumpMk2_C', 'Build_Valve_C'].map(pipeFittingName)).toEqual(['Pipeline pump Mk1', 'Pipeline pump Mk2', 'Valve']);
  });
});

describe('powerPoles', () => {
  it('reads poles, wall outlets and towers as power dots, not other power buildings', async () => {
    const g = generateSyntheticSnapshot({ saveIdentifier: 'p', preset: 'small' });
    const sid = g.snapshot.id;
    const [a, b, c, d] = g.tables.buildable!.slice(0, 4);
    const as: Record<string, [string, string]> = {
      [a.key]: ['Build_PowerPoleMk2_C', 'power'],
      [b.key]: ['Build_PowerPoleWallDouble_C', 'power'],
      [c.key]: ['Build_PowerStorageMk1_C', 'power'],
      [d.key]: ['Build_PowerTowerPlatform_C', 'power'],
    };
    const buildable = g.tables.buildable!.map((r) =>
      as[r.key] ? { ...r, class_short: as[r.key][0], category: as[r.key][1] as never } : r.category === 'power' ? { ...r, category: 'other' as never } : r,
    );
    const { db } = await loadedSnapshotDb(g.snapshot, { ...g.tables, buildable });
    expect(powerPoles(db, sid)).toEqual(
      expect.arrayContaining([
        { kind: 'power', key: a.key, name: 'Power pole Mk2', x: a.x, y: a.y },
        { kind: 'power', key: b.key, name: 'Double wall outlet Mk1', x: b.x, y: b.y },
        { kind: 'power', key: d.key, name: 'Power tower platform', x: d.x, y: d.y },
      ]),
    );
    expect(powerPoles(db, sid)).toHaveLength(3);
    db.close();
  });

  it('names each kind of pole', () => {
    expect(['Build_PowerPoleMk1_C', 'Build_PowerPoleWallMk3_C', 'Build_PowerTower_C', 'Build_PowerPoleThing_C'].map(powerPoleName)).toEqual([
      'Power pole Mk1',
      'Wall outlet Mk3',
      'Power tower',
      'Power pole',
    ]);
  });
});

describe('floorPlanPaths', () => {
  it('reads belts and pipes in a box with their piece height', async () => {
    const g = generateSyntheticSnapshot({ saveIdentifier: 'fp', preset: 'small' });
    const sid = g.snapshot.id;
    const a = g.tables.buildable![0];
    const n = (o: object) => o as never;
    const network_path = [
      n({ snapshot_id: sid, kind: 'belt', key: a.key, name: 'Mk5', coords: '[0,0,500,0]', length_m: 5, min_x: 0, min_y: 0, max_x: 500, max_y: 0 }),
      n({ snapshot_id: sid, kind: 'pipe', key: 'F1', name: 'Desc_Water_C', coords: '[0,200,800,200]', length_m: 8, min_x: 0, min_y: 200, max_x: 800, max_y: 200 }),
      n({ snapshot_id: sid, kind: 'belt', key: 'FAR', name: 'Mk5', coords: '[90000,0,90500,0]', length_m: 5, min_x: 90000, min_y: 0, max_x: 90500, max_y: 0 }),
      n({ snapshot_id: sid, kind: 'power', key: 'P1', name: '', coords: '[0,0,0,300]', length_m: 3, min_x: 0, min_y: 0, max_x: 0, max_y: 300 }),
    ];
    const { db } = await loadedSnapshotDb(g.snapshot, { ...g.tables, network_path });
    const got = floorPlanPaths(db, sid, { minX: -100, minY: -100, maxX: 1000, maxY: 1000 });
    expect(got).toEqual(
      expect.arrayContaining([
        { kind: 'belt', key: a.key, name: 'Mk5', coords: [0, 0, 500, 0], z: a.z },
        { kind: 'pipe', key: 'F1', name: 'Desc_Water_C', coords: [0, 200, 800, 200], z: null },
      ]),
    );
    expect(got).toHaveLength(2);
    db.close();
  });
});
