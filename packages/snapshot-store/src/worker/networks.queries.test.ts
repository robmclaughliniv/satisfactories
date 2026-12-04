import { describe, expect, it } from 'vitest';
import { generateSyntheticSnapshot } from '../synthetic';
import { loadedSnapshotDb } from '../test/helpers';
import { networkData } from './queries';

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
    expect(networkData(db, 'nope')).toEqual({ paths: [], stops: [], drones: [] });

    db.close();
  });
});
