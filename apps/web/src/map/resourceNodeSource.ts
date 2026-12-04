// Where the resource node dots and the extractor popups get their nodes: one store call per
// snapshot, kept for the session like the network data. A snapshot never changes once written.
import type { ResourceNodePoint } from '@satisfactories/snapshot-store';
import type { SnapshotHandle } from './machineSource';

let cache: { snapshotId: string; data: Promise<ResourceNodePoint[]> } | null = null;

/** Test hook. */
export function clearResourceNodeCache(): void {
  cache = null;
}

export function loadResourceNodes(handle: SnapshotHandle | null): Promise<ResourceNodePoint[]> {
  if (!handle) return Promise.resolve([]);
  if (cache?.snapshotId !== handle.snapshotId) {
    const data = handle.store.resourceNodePoints(handle.snapshotId).catch(() => [] as ResourceNodePoint[]);
    cache = { snapshotId: handle.snapshotId, data };
  }
  return cache.data;
}
