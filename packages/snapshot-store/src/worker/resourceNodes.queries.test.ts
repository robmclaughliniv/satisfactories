import { describe, expect, it } from 'vitest';
import { generateSyntheticSnapshot } from '../synthetic';
import { loadedSnapshotDb } from '../test/helpers';
import { resourceNodePoints } from './queries';

describe('resourceNodePoints', () => {
  it('reads every node with its extractor, if any', async () => {
    const g = generateSyntheticSnapshot({ saveIdentifier: 'r', preset: 'small' });
    const sid = g.snapshot.id;
    const [miner] = g.tables.buildable!;
    const resource_node = [
      { snapshot_id: sid, key: 'BP_ResourceNode1', resource_short: 'Desc_OreIron_C', purity: 'pure' as const, x: 1.5, y: -2, z: 3, extractor_id: miner.id },
      { snapshot_id: sid, key: 'BP_ResourceNode2', resource_short: 'Desc_Coal_C', purity: 'impure' as const, x: 10, y: 20, z: 30, extractor_id: null },
    ];
    const { db } = await loadedSnapshotDb(g.snapshot, { ...g.tables, resource_node });

    const got = resourceNodePoints(db, sid).sort((a, b) => a.key.localeCompare(b.key));
    expect(got).toEqual([
      { key: 'BP_ResourceNode1', resource_short: 'Desc_OreIron_C', purity: 'pure', x: 1.5, y: -2, z: 3, extractor_key: miner.key, extractor_class: miner.class_short },
      { key: 'BP_ResourceNode2', resource_short: 'Desc_Coal_C', purity: 'impure', x: 10, y: 20, z: 30, extractor_key: null, extractor_class: null },
    ]);
    expect(resourceNodePoints(db, 'nope')).toEqual([]);
    db.close();
  });
});
