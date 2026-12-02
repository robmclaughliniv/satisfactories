// Phase 2.2 Track 1b: membership, floors and unassigned machines from the linked save's current
// snapshot, recomputed in the worker whenever the factory shapes or overrides change. Read-only:
// the snapshot is never written, and decisions only change through commands elsewhere.
//
// No reference data or MapLibre here: the map screen (startup bundle) imports these hooks.
import { useEffect, useRef, useState } from 'react';
import type {
  FactoryFloors,
  FactoryLines,
  FactoryMembership,
  MembershipPreview,
  SaveBalance,
  UnassignedMachines,
  WorldPointCm,
} from '@satisfactories/snapshot-store';
import type { WorldShapes } from '../decisions/useFactoryShapes';
import type { SnapshotHandle } from '../map/machineSource';

/** The value of a promise once it settles (null before, and when it fails). */
export function useResolved<T>(p: Promise<T | null> | null | undefined): T | null {
  const [v, setV] = useState<T | null>(null);
  useEffect(() => {
    setV(null);
    if (!p) return;
    let alive = true;
    p.then(
      (x) => alive && setV(x),
      () => alive && setV(null),
    );
    return () => {
      alive = false;
    };
  }, [p]);
  return v;
}

/** Opens the save's current snapshot (the factory screen; the map screen has its machine source). */
export function useSaveSnapshot(saveIdentifier: string | null | undefined): SnapshotHandle | null {
  const [p, setP] = useState<Promise<SnapshotHandle | null> | null>(null);
  useEffect(() => {
    if (!saveIdentifier) {
      setP(null);
      return;
    }
    setP(import('../map/machineSource').then((m) => m.openCurrentSnapshot(saveIdentifier)).catch(() => null));
  }, [saveIdentifier]);
  return useResolved(p);
}

export type FactorySaveView = {
  membership: FactoryMembership;
  floors: FactoryFloors;
  /** Worker round trip for membership plus floors, in ms (shown as a data attribute for perf runs). */
  ms: number;
};

/**
 * The factory's members and floors. Null while loading, without a snapshot, or when the factory
 * has neither a shape nor overrides (nothing to show).
 */
export function useFactorySave(handle: SnapshotHandle | null, factoryId: string | null, shapes: WorldShapes): {
  view: FactorySaveView | null;
  error: string | null;
} {
  const [view, setView] = useState<FactorySaveView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const f = factoryId ? shapes.byId[factoryId] : undefined;
  const relevant = !!f && (!!f.polygon || f.include.length > 0 || f.exclude.length > 0);
  useEffect(() => {
    const n = ++seq.current;
    if (!handle || !f || !relevant) {
      setView(null);
      setError(null);
      return;
    }
    const { store, snapshotId } = handle;
    void (async () => {
      try {
        const t0 = performance.now();
        const membership = await store.factoryMembership(snapshotId, f.id, shapes.inputs);
        const members = membership.members.map((k) => ({ key: k, z: membership.machines[k].z as number }));
        const floors = await store.factoryFloors(snapshotId, f.polygon, f.floorSettings, members);
        if (n !== seq.current) return;
        setView({ membership, floors, ms: performance.now() - t0 });
        setError(null);
      } catch (err) {
        if (n !== seq.current) return;
        setView(null);
        setError(err instanceof Error ? err.message : String(err));
      }
    })();
    // `shapes` is a new object after every commit to this world; that is the trigger.
  }, [handle, f, relevant, shapes]);
  return { view, error };
}

/** Machines no factory owns (production, extractors, generators). Null when off or not ready. */
export function useUnassigned(handle: SnapshotHandle | null, shapes: WorldShapes, enabled = true): UnassignedMachines | null {
  const [u, setU] = useState<UnassignedMachines | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    if (!handle || !enabled) {
      setU(null);
      return;
    }
    handle.store.unassignedMachines(handle.snapshotId, shapes.inputs).then(
      (r) => n === seq.current && setU(r),
      () => n === seq.current && setU(null),
    );
  }, [handle, shapes, enabled]);
  return u;
}

/** While drawing or editing: how many machines the outline holds, debounced ~100 ms. */
/** `ms` here is the round trip from the page (the worker's own time is overwritten). */
export type TimedPreview = MembershipPreview & { ms: number };

export function useLivePreview(handle: SnapshotHandle | null, draft: WorldPointCm[] | null, delayMs = 100): TimedPreview | null {
  const [p, setP] = useState<TimedPreview | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    if (!handle || !draft || draft.length < 3) {
      setP(null);
      return;
    }
    const t = setTimeout(() => {
      const t0 = performance.now();
      handle.store.previewMembership(handle.snapshotId, draft).then(
        (r) => n === seq.current && setP({ ...r, ms: performance.now() - t0 }),
        (err) => console.warn('[shapes] live preview failed', err),
      );
    }, delayMs);
    return () => clearTimeout(t);
  }, [handle, draft, delayMs]);
  return p;
}

/**
 * Track 1c: the read-only line suggestions for a factory's members. Null while loading (the first
 * call per save derives lines over the whole save in the worker) or without members.
 */
export function useFactoryLines(handle: SnapshotHandle | null, members: readonly string[] | null): {
  lines: FactoryLines | null;
  error: string | null;
} {
  const [lines, setLines] = useState<FactoryLines | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    setLines(null);
    setError(null);
    if (!handle || !members) return;
    handle.store.factoryLines(handle.snapshotId, [...members]).then(
      (r) => n === seq.current && setLines(r),
      (err) => n === seq.current && setError(err instanceof Error ? err.message : String(err)),
    );
  }, [handle, members]);
  return { lines, error };
}

/**
 * Roadmap 4.2: configured item nets for the whole save, each factory and the unowned machines.
 * Null while loading or without a snapshot. Recomputed when the shapes change (the worker caches
 * the save's derive, so later calls are cheap).
 */
export function useWorldBalance(handle: SnapshotHandle | null, shapes: WorldShapes, enabled = true): SaveBalance | null {
  const [b, setB] = useState<SaveBalance | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    if (!handle || !enabled) {
      setB(null);
      return;
    }
    handle.store.worldBalance(handle.snapshotId, shapes.inputs).then(
      (r) => n === seq.current && setB(r),
      (err) => {
        console.warn('[balance] worldBalance failed', err);
        if (n === seq.current) setB(null);
      },
    );
  }, [handle, shapes, enabled]);
  return b;
}
