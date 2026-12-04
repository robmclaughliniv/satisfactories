// Where the Networks layers get their data: one store call per snapshot, made the first time a
// Networks switch turns on (or the dropdown opens), then kept for the session like the machine
// points. A snapshot never changes once written, so the cache never goes stale.
import type { NetworkData } from '@satisfactories/snapshot-store';
import type { SnapshotHandle } from './machineSource';

let cache: { snapshotId: string; data: Promise<NetworkData> } | null = null;

/** Test hook. */
export function clearNetworkCache(): void {
  cache = null;
}

export const EMPTY_NETWORKS: NetworkData = { paths: [], stops: [], drones: [] };

export function loadNetworkData(handle: SnapshotHandle | null): Promise<NetworkData> {
  if (!handle) return Promise.resolve(EMPTY_NETWORKS);
  if (cache?.snapshotId !== handle.snapshotId) {
    const data = handle.store.networkData(handle.snapshotId).catch(() => EMPTY_NETWORKS);
    cache = { snapshotId: handle.snapshotId, data };
  }
  return cache.data;
}
