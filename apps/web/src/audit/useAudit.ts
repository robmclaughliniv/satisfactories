// Phase 3 track 1c: a world's open audit items and change summaries, as the tray, the overview
// and the import modal read them. Dismissed fingerprints are filtered here as well as in
// `reconcile` (cheap, and it makes a dismissal show at once, before the next reconcile).
import { useMemo, useSyncExternalStore } from 'react';
import type { AuditItem, FactoryChangeSummary } from '@satisfactories/model';
import { decisionsVersion } from '../decisions/runtime';
import { useLineDecisions } from '../decisions/useLineDecisions';
import { mockChangeSummaries, mockReconcileResult } from './mocks';
import { mockAuditEnabled, useAuditSource } from './source';

export type WorldAudit = {
  /** False until there is something to show (reconciliation hasn't run, or no linked save). */
  ready: boolean;
  source: 'live' | 'mock' | null;
  items: AuditItem[];
  byFactory: Record<string, AuditItem[]>;
  /** Items outside every factory (`unassigned_machine`). */
  outside: AuditItem[];
  total: number;
  summaries: FactoryChangeSummary[] | null;
  currentLineMembers: Record<string, string[]>;
  /**
   * Hides items an action just wrote: until the next reconcile result (live) or reload (mock).
   * Without it the tray keeps showing them for the debounce plus the worker run, and a second
   * "Accept all" would confirm every line twice.
   */
  hide: (fingerprints: readonly string[]) => void;
};

// Mock mode only: items whose one-tap action went through, hidden until the page reloads (the real
// tray drops them when reconcile re-runs after the command).
const handled = new Set<string>();
const handledListeners = new Set<() => void>();
let handledVersion = 0;
export function markHandled(fingerprint: string): void {
  handled.add(fingerprint);
  handledVersion++;
  for (const l of handledListeners) l();
}
// Live mode: per world, fingerprints hidden until a reconcile result that saw the write arrives.
// The result's `decisionsVersion` is the tab's commit counter the run read before its slice; a
// result from a run that started before the write (in flight, or cached) still lists the items.
type Pending = { version: string; fps: Set<string> };
const pending = new Map<string, Pending[]>();
export function markPending(worldId: string, fingerprints: readonly string[], version = decisionsVersion(worldId)): void {
  const list = pending.get(worldId) ?? [];
  list.push({ version, fps: new Set(fingerprints) });
  pending.set(worldId, list);
  handledVersion++;
  for (const l of handledListeners) l();
}
/** Test hook. */
export function clearPending(): void {
  pending.clear();
}
/** True when version `v` (`all:scope`, both counters only grow) is at or after `mark`. */
export function versionAtLeast(v: string | undefined, mark: string): boolean {
  if (!v) return false;
  const [a, b] = v.split(':').map(Number);
  const [ma, mb] = mark.split(':').map(Number);
  return a > ma || (a === ma && b >= mb);
}
/** What `useWorldAudit` shows: the result's items less dismissed, handled (mock) and pending (live) ones. */
export function visibleItems(
  worldId: string,
  result: { auditItems: readonly AuditItem[] },
  data: { source: 'live' | 'mock'; decisionsVersion?: string },
  dismissed: ReadonlySet<string>,
): AuditItem[] {
  const open = (pending.get(worldId) ?? []).filter((p) => !versionAtLeast(data.decisionsVersion, p.version));
  if (open.length) pending.set(worldId, open);
  else pending.delete(worldId);
  return result.auditItems.filter(
    (i) => !dismissed.has(i.fingerprint) && !(data.source === 'mock' && handled.has(i.fingerprint)) && !open.some((p) => p.fps.has(i.fingerprint)),
  );
}
function subscribeHandled(fn: () => void) {
  handledListeners.add(fn);
  return () => handledListeners.delete(fn);
}

export function useWorldAudit(worldId: string | null | undefined, factories: readonly { id: string; name: string }[]): WorldAudit {
  const source = useAuditSource(worldId);
  const decisions = useLineDecisions(worldId);
  const hv = useSyncExternalStore(subscribeHandled, () => handledVersion);
  const mock = !source && !!worldId && mockAuditEnabled();
  const factoryKey = factories.map((f) => `${f.id}\u0001${f.name}`).join('\u0002');
  const data = useMemo(() => {
    if (source) return { result: source.result, summaries: source.summaries, source: source.source, decisionsVersion: source.decisionsVersion };
    if (!mock || !worldId) return null;
    const input = { worldId, factories, lines: decisions.lines, links: decisions.links };
    return { result: mockReconcileResult(input), summaries: mockChangeSummaries(input), source: 'mock' as const, decisionsVersion: undefined };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, mock, worldId, factoryKey, decisions.lines, decisions.links]);

  return useMemo((): WorldAudit => {
    if (!data?.result) {
      return { ready: false, source: data?.source ?? null, items: [], byFactory: {}, outside: [], total: 0, summaries: data?.summaries ?? null, currentLineMembers: {}, hide: () => undefined };
    }
    const hide = (fps: readonly string[]) => {
      if (!worldId || !fps.length) return;
      if (data.source === 'mock') fps.forEach(markHandled);
      else markPending(worldId, fps);
    };
    const dismissed = new Set(decisions.dismissals);
    const items = visibleItems(worldId ?? '', data.result, data, dismissed);
    const known = new Set(factories.map((f) => f.id));
    const byFactory: Record<string, AuditItem[]> = {};
    const outside: AuditItem[] = [];
    for (const i of items) {
      if (i.factory_id && known.has(i.factory_id)) (byFactory[i.factory_id] ??= []).push(i);
      else outside.push(i);
    }
    return { ready: true, source: data.source, items, byFactory, outside, total: items.length, summaries: data.summaries, currentLineMembers: data.result.currentLineMembers, hide };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, decisions.dismissals, factoryKey, hv, worldId]);
}
