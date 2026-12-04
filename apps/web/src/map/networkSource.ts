// Where the Networks layers get their data: one store call per snapshot, made the first time a
// Networks switch turns on (or the dropdown opens), then kept for the session like the machine
// points. A snapshot never changes once written, so the cache never goes stale.
import type { HeavyNetworkKind, NetworkData, NetworkPathPoint } from '@satisfactories/snapshot-store';
import type { SnapshotHandle } from './machineSource';

let cache: { snapshotId: string; data: Promise<NetworkData> } | null = null;
let heavyCache: { snapshotId: string; byKind: Partial<Record<HeavyNetworkKind, Promise<NetworkPathPoint[]>>> } | null = null;

/** Test hook. */
export function clearNetworkCache(): void {
  cache = null;
  heavyCache = null;
}

export const EMPTY_NETWORKS: NetworkData = { paths: [], stops: [], drones: [], heavyCounts: { belt: 0, power: 0 } };

/**
 * Every belt or every power line in the snapshot. Loaded the first time that switch turns on (a big
 * save has tens of thousands of belts), then kept for the session. Only one snapshot is kept.
 */
export function loadHeavyNetwork(handle: SnapshotHandle | null, kind: HeavyNetworkKind): Promise<NetworkPathPoint[]> {
  if (!handle) return Promise.resolve([]);
  if (heavyCache?.snapshotId !== handle.snapshotId) heavyCache = { snapshotId: handle.snapshotId, byKind: {} };
  return (heavyCache.byKind[kind] ??= handle.store.networkPaths(handle.snapshotId, kind).catch(() => []));
}

export function loadNetworkData(handle: SnapshotHandle | null): Promise<NetworkData> {
  if (!handle) return Promise.resolve(EMPTY_NETWORKS);
  if (cache?.snapshotId !== handle.snapshotId) {
    const data = handle.store.networkData(handle.snapshotId).catch(() => EMPTY_NETWORKS);
    cache = { snapshotId: handle.snapshotId, data };
  }
  return cache.data;
}
