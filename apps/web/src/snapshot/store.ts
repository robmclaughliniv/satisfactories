// The app's single snapshot store. Only imported from lazily loaded code (today,
// the hidden debug panel), so the worker, sqlite-wasm and Comlink never load on
// the normal startup path.
import { createSnapshotStore, type SnapshotStore, type StoreStatus } from '@satisfactories/snapshot-store';
import { setSnapshotNotice, setSnapshotRetry } from './notice';

let store: SnapshotStore | null = null;
let retrying: Promise<void> | null = null;

export function getSnapshotStore(): SnapshotStore {
  store ??= createSnapshotStore();
  return store;
}

/** Try to take the pool lock again (another tab may have closed). Concurrent calls share one try. */
function retryLock(): Promise<void> {
  retrying ??= getSnapshotStore()
    .retryLock()
    .then(publishStatus, () => undefined)
    .finally(() => {
      retrying = null;
    });
  return retrying;
}

/** Push the store's state to the banners. */
export function publishStatus(status: Pick<StoreStatus, 'locked' | 'persistent'>): void {
  setSnapshotRetry(status.locked ? retryLock : null);
  setSnapshotNotice(status.locked ? 'locked' : status.persistent ? null : 'memory');
}
