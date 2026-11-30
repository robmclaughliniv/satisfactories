// Phase 2.1 Track 2: where the map's machine layer gets its points. Started by the map screen as
// soon as it opens, so the snapshot worker boots and the first query runs while the MapLibre chunk
// is still downloading. No MapLibre and no reference data in here (it is in the startup bundle).
import type { BuildablePoint, SnapshotStore } from '@satisfactories/snapshot-store';
import type { MachineCategory } from './layers/machineCategories';

export type MachineSourceInfo = {
  snapshotId: string;
  /** Buildables per category in the snapshot, for the filter chips. */
  counts: Record<string, number>;
};

export type MachineSource = {
  saveIdentifier: string;
  /** `performance.now()` when the map screen started the source: "map screen opens" for the < 1 s target. */
  startedAt: number;
  /** Milliseconds from `startedAt`: snapshot opened, initial points back from the worker. For the perf report. */
  timings: { openedMs: number | null; pointsMs: number | null };
  /** The current snapshot and its counts, or null when the save has no snapshot or the store can't be opened. */
  info: Promise<MachineSourceInfo | null>;
  /** The machine layer's loader. The first call for the initial categories gets the prefetched result. */
  fetchPoints: (categories: MachineCategory[]) => Promise<BuildablePoint[]>;
  /** Phase 2.2: the opened store and current snapshot, for the membership queries. */
  snapshot: Promise<SnapshotHandle | null>;
};

export type SnapshotHandle = { store: SnapshotStore; snapshotId: string };
type Opened = SnapshotHandle | null;

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Points already read this session, per category, for the most recent snapshot only. A snapshot
 * never changes once written (a re-import makes a new one), so reopening the map skips the query,
 * which is most of the wait (reading the buildable table from OPFS). One snapshot, to bound memory.
 */
let cache: { snapshotId: string; byCategory: Map<string, BuildablePoint[]> } | null = null;

/** Test hook. */
export function clearMachinePointCache(): void {
  cache = null;
}

async function cachedPoints(store: SnapshotStore, snapshotId: string, cats: readonly MachineCategory[]): Promise<BuildablePoint[]> {
  if (cache?.snapshotId !== snapshotId) cache = { snapshotId, byCategory: new Map() };
  const entry = cache;
  const missing = cats.filter((c) => !entry.byCategory.has(c));
  if (missing.length > 0) {
    const fresh = await store.buildablePoints(snapshotId, [...missing]);
    const split = new Map<string, BuildablePoint[]>(missing.map((c) => [c, []]));
    for (const p of fresh) split.get(p.category)?.push(p);
    for (const [c, list] of split) entry.byCategory.set(c, list);
  }
  return cats.flatMap((c) => entry.byCategory.get(c) ?? []);
}

/** Default loader: the app's snapshot store, imported lazily so it stays out of startup. */
export async function openCurrentSnapshot(saveIdentifier: string): Promise<Opened> {
  const { getSnapshotStore, publishStatus } = await import('../snapshot/store');
  const store = getSnapshotStore();
  try {
    await store.open(saveIdentifier);
    const snap = await store.getCurrentSnapshot();
    return snap ? { store, snapshotId: snap.id } : null;
  } finally {
    store.status().then(publishStatus, () => undefined);
  }
}

/**
 * Open the save's current snapshot and prefetch points for `initial`. Failures (no snapshot, the
 * store locked by another tab) resolve `info` to null and the layer simply stays empty.
 */
export function startMachineSource(
  saveIdentifier: string,
  initial: readonly MachineCategory[],
  open: (saveIdentifier: string) => Promise<Opened> = openCurrentSnapshot,
): MachineSource {
  const startedAt = performance.now();
  const timings: MachineSource['timings'] = { openedMs: null, pointsMs: null };
  const opened = open(saveIdentifier).then((o) => {
    timings.openedMs = performance.now() - startedAt;
    return o;
  });
  const load = (cats: readonly MachineCategory[]) =>
    opened.then((o) => (o ? cachedPoints(o.store, o.snapshotId, cats) : []));

  let prefetch: { cats: readonly MachineCategory[]; points: Promise<BuildablePoint[]> } | null = {
    cats: [...initial],
    points: load(initial).then((p) => {
      timings.pointsMs = performance.now() - startedAt;
      return p;
    }),
  };
  // Counts go after the prefetch so they never delay the first dots.
  const info = prefetch.points
    .catch(() => undefined)
    .then(() => opened)
    .then(async (o) => (o ? { snapshotId: o.snapshotId, counts: (await o.store.countByCategory(o.snapshotId)) as Record<string, number> } : null))
    .catch(() => null);
  // Nobody may ever consume the prefetch (the map closes first); don't report it as unhandled.
  prefetch.points.catch(() => undefined);

  return {
    saveIdentifier,
    startedAt,
    timings,
    info,
    snapshot: opened.catch(() => null),
    fetchPoints(categories) {
      if (prefetch && sameSet(categories, prefetch.cats)) {
        const { points } = prefetch;
        prefetch = null;
        return points;
      }
      return load(categories);
    },
  };
}
