import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildablePoint, SnapshotStore } from '@satisfactories/snapshot-store';
import { clearMachinePointCache, startMachineSource } from './machineSource';

const pt = (category: string, key = category): BuildablePoint =>
  ({ key, class_short: 'Build_X_C', category, x: 0, y: 0, z: 0, recipe_short: null, clock: null, production_boost: null }) as BuildablePoint;

function fakeStore() {
  const buildablePoints = vi.fn(async (_id: string, cats: string[]) => cats.map((c) => pt(c)));
  const countByCategory = vi.fn(async () => ({ production: 3, extractor: 2 }));
  return { store: { buildablePoints, countByCategory } as unknown as SnapshotStore, buildablePoints, countByCategory };
}

describe('startMachineSource', () => {
  beforeEach(() => clearMachinePointCache());

  it('prefetches the initial categories once and hands that result to the first matching call', async () => {
    const f = fakeStore();
    const src = startMachineSource('save-1', ['production', 'extractor'], async () => ({ store: f.store, snapshotId: 'snap-1' }));
    const first = await src.fetchPoints(['extractor', 'production']);
    expect(first.map((p) => p.category)).toEqual(['production', 'extractor']);
    expect(f.buildablePoints).toHaveBeenCalledTimes(1);
    // Later calls (a toggle) query again.
    await src.fetchPoints(['storage']);
    expect(f.buildablePoints).toHaveBeenCalledTimes(2);
    expect(f.buildablePoints).toHaveBeenLastCalledWith('snap-1', ['storage']);
    expect(await src.info).toEqual({ snapshotId: 'snap-1', counts: { production: 3, extractor: 2 } });
  });

  it('reopening the map on the same snapshot reads the points from memory, not the store', async () => {
    const f = fakeStore();
    const open = async () => ({ store: f.store, snapshotId: 'snap-1' });
    await startMachineSource('save-1', ['production', 'extractor'], open).fetchPoints(['production', 'extractor']);
    const again = await startMachineSource('save-1', ['production'], open).fetchPoints(['production']);
    expect(again.map((p) => p.category)).toEqual(['production']);
    expect(f.buildablePoints).toHaveBeenCalledTimes(1);
    // A new snapshot (re-import) reads again.
    await startMachineSource('save-1', ['production'], async () => ({ store: f.store, snapshotId: 'snap-2' })).fetchPoints(['production']);
    expect(f.buildablePoints).toHaveBeenCalledTimes(2);
  });

  it('a save with no snapshot gives no points and no info', async () => {
    const src = startMachineSource('save-1', ['production'], async () => null);
    expect(await src.fetchPoints(['production'])).toEqual([]);
    expect(await src.info).toBeNull();
  });

  it('a store that cannot open (locked) rejects the points and resolves info to null', async () => {
    const err = Object.assign(new Error('locked'), { name: 'SnapshotLockedError' });
    const src = startMachineSource('save-1', ['production'], () => Promise.reject(err));
    await expect(src.fetchPoints(['production'])).rejects.toThrow('locked');
    expect(await src.info).toBeNull();
  });
});
