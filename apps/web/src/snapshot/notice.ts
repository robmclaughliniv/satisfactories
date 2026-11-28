// Tiny pub/sub for the snapshot store's banners. Lives in the main bundle and
// imports nothing from the store, so the worker and WASM stay out of startup.

export type SnapshotNotice = 'locked' | 'memory' | null;

let current: SnapshotNotice = null;
const listeners = new Set<(n: SnapshotNotice) => void>();
let retry: (() => Promise<void>) | null = null;

export function getSnapshotNotice(): SnapshotNotice {
  return current;
}

export function setSnapshotNotice(next: SnapshotNotice): void {
  if (next === current) return;
  current = next;
  for (const l of listeners) l(next);
}

export function subscribeSnapshotNotice(listener: (n: SnapshotNotice) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Registered by the store while it is locked; the banner calls it (Retry button, window focus). */
export function setSnapshotRetry(fn: (() => Promise<void>) | null): void {
  retry = fn;
}

export function canRetrySnapshot(): boolean {
  return retry !== null;
}

/** Ask the store to take the lock again. No-op when nothing is locked. */
export function retrySnapshot(): Promise<void> {
  return retry ? retry() : Promise.resolve();
}
