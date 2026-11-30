// Phase 3 track 2: runs the worker's `reconcile` and `factoryChangeSummaries` for the open world
// and puts the results where the tray, the badge and the change summaries read them
// (`setAuditData`). Triggers: the app loads or the open world changes (now), an import finishes
// (now), and any decisions commit to the world (debounced `AUDIT_DEBOUNCE_MS`).
//
// Cached per world by (current snapshot id, last command_log seq of the world): when neither moved
// (a re-import that found the save unchanged, switching back to a world), the worker isn't asked.
// The tab's own commit counter is part of the key too, for writes that log no command.
//
// The snapshot store, the worker and the reference data load lazily, and only for a linked world.
import type { ReconcileDecisionsSlice, WorldDecisions } from '@satisfactories/model';
import { decisionsVersion, getDecisions } from '../decisions/runtime';
import { shapesFromRows } from '../decisions/useFactoryShapes';
import { setAuditData, type AuditData } from './source';

/** Handoff: re-run 300 ms after the last decisions command. */
export const AUDIT_DEBOUNCE_MS = 300;

export type AuditTimings = {
  /** Page round trip for `reconcile`, ms (includes the derive when `deriveMs` is set). */
  reconcileMs: number;
  /** The worker's whole-save derive, when this run paid for it. */
  deriveMs: number | null;
  /** The worker's `diffCurrentPrevious` time, ms (0 when it was cached; null with no previous snapshot). */
  diffMs: number | null;
  /** Page round trip for `factoryChangeSummaries` (null with no previous snapshot). */
  summariesMs: number | null;
  /** Items in the result. */
  items: number;
};

/** The decisions the worker's reconcile takes, from the world's rows. Pure. */
export function sliceFromDecisions(worldId: string, w: WorldDecisions): ReconcileDecisionsSlice {
  return {
    world_id: worldId,
    factories: shapesFromRows(w.factories, w.membership_overrides).inputs,
    lines: w.lines.map((l) => ({ id: l.id, factory_id: l.factory_id, name: l.name, recipe_short: l.recipe_short, member_keys: [...l.member_keys], status: l.status })),
    line_overrides: w.line_overrides.map((o) => ({ machine_key: o.machine_key, line_id: o.line_id, kind: o.kind })),
    links: w.links.map((k) => ({ id: k.id, from: k.from, to: k.to, item_short: k.item_short, medium: k.medium, status: k.status })),
    storage_roles: w.storage_roles.map((s) => ({ machine_key: s.machine_key, role: s.role })),
    dismissals: w.audit_dismissals.map((d) => d.fingerprint),
  } as ReconcileDecisionsSlice;
}

/** The world's last command_log seq (0 when it has none). */
async function lastSeq(worldId: string): Promise<number> {
  const { db } = getDecisions();
  const last = await db.command_log.where('[world_id+seq]').between([worldId, -Infinity], [worldId, Infinity], true, true).last();
  return last?.seq ?? 0;
}

const cache = new Map<string, { key: string; data: AuditData }>();
const timings = new Map<string, AuditTimings>();

/** Last run's timings per world (perf runs read them; also on `window.__auditTimings`). */
export function auditTimings(worldId: string): AuditTimings | null {
  return timings.get(worldId) ?? null;
}

/** Test hook. */
export function clearAuditCache(): void {
  cache.clear();
  timings.clear();
}

type Pending = { worldId: string; save: string; timer: ReturnType<typeof setTimeout> | null };
let pending: Pending | null = null;
let running: Promise<void> | null = null;
let again: { worldId: string; save: string } | null = null;
let runs = 0;

/** Runs so far that asked the worker (cache misses). For tests. */
export function auditRunCount(): number {
  return runs;
}

/**
 * Asks for a run for `worldId` (linked to `save`) after `delayMs`. A newer request replaces a
 * waiting one; a request while a run is going waits for it, then runs once.
 */
export function requestAudit(worldId: string, save: string, delayMs = 0): void {
  if (pending?.timer) clearTimeout(pending.timer);
  const fire = () => {
    pending = null;
    if (running) {
      again = { worldId, save };
      return;
    }
    running = runOnce(worldId, save).finally(() => {
      running = null;
      const next = again;
      again = null;
      if (next) requestAudit(next.worldId, next.save);
    });
  };
  if (delayMs <= 0) {
    pending = null;
    fire();
  } else pending = { worldId, save, timer: setTimeout(fire, delayMs) };
}

/** Drops a waiting run (the world closed, or it lost its link). */
export function cancelAudit(): void {
  if (pending?.timer) clearTimeout(pending.timer);
  pending = null;
  again = null;
}

async function runOnce(worldId: string, save: string): Promise<void> {
  try {
    const { repo } = getDecisions();
    if (!repo.loaded) return;
    const w = repo.current().worlds.find((d) => d.world?.id === worldId);
    if (!w) return;
    const { getSnapshotStore, publishStatus } = await import('../snapshot/store');
    const store = getSnapshotStore();
    await store.open(save);
    store.status().then(publishStatus, () => undefined);
    const snap = await store.getCurrentSnapshot();
    if (!snap) {
      cache.delete(worldId);
      setAuditData(worldId, null);
      return;
    }
    const key = `${snap.id}|${await lastSeq(worldId)}|${decisionsVersion(worldId)}`;
    const hit = cache.get(worldId);
    if (hit?.key === key) {
      setAuditData(worldId, hit.data);
      return;
    }
    runs++;
    const slice = sliceFromDecisions(worldId, w);
    const t0 = performance.now();
    const result = await store.reconcile(slice);
    const reconcileMs = performance.now() - t0;
    // The store is shared (the map may open another save meanwhile): only keep a result for the
    // snapshot this run opened.
    if (result.snapshotId !== snap.id) return;
    const diff = await store.diffCurrentPrevious();
    let summaries: AuditData['summaries'] = null;
    let summariesMs: number | null = null;
    if (diff) {
      const t1 = performance.now();
      summaries = await store.factoryChangeSummaries(slice);
      summariesMs = performance.now() - t1;
    }
    const data: AuditData = { result, summaries, snapshotId: snap.id, source: 'live' };
    cache.set(worldId, { key, data });
    const t: AuditTimings = { reconcileMs, deriveMs: result.deriveMs, diffMs: diff ? diff.ms : null, summariesMs, items: result.auditItems.length };
    timings.set(worldId, t);
    if (typeof window !== 'undefined') ((window as unknown as { __auditTimings?: Record<string, AuditTimings> }).__auditTimings ??= {})[worldId] = t;
    setAuditData(worldId, data);
  } catch (err) {
    console.warn('[audit] reconcile failed', err);
  }
}
