// Phase 3 track 1c: a world's open audit items and change summaries, as the tray, the overview
// and the import modal read them. Dismissed fingerprints are filtered here as well as in
// `reconcile` (cheap, and it makes a dismissal show at once, before the next reconcile).
import { useMemo, useSyncExternalStore } from 'react';
import type { AuditItem, FactoryChangeSummary } from '@satisfactories/model';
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
    if (source) return { result: source.result, summaries: source.summaries, source: source.source };
    if (!mock || !worldId) return null;
    const input = { worldId, factories, lines: decisions.lines, links: decisions.links };
    return { result: mockReconcileResult(input), summaries: mockChangeSummaries(input), source: 'mock' as const };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, mock, worldId, factoryKey, decisions.lines, decisions.links]);

  return useMemo((): WorldAudit => {
    if (!data?.result) {
      return { ready: false, source: data?.source ?? null, items: [], byFactory: {}, outside: [], total: 0, summaries: data?.summaries ?? null, currentLineMembers: {} };
    }
    const dismissed = new Set(decisions.dismissals);
    const items = data.result.auditItems.filter((i) => !dismissed.has(i.fingerprint) && !(data.source === 'mock' && handled.has(i.fingerprint)));
    const known = new Set(factories.map((f) => f.id));
    const byFactory: Record<string, AuditItem[]> = {};
    const outside: AuditItem[] = [];
    for (const i of items) {
      if (i.factory_id && known.has(i.factory_id)) (byFactory[i.factory_id] ??= []).push(i);
      else outside.push(i);
    }
    return { ready: true, source: data.source, items, byFactory, outside, total: items.length, summaries: data.summaries, currentLineMembers: data.result.currentLineMembers };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, decisions.dismissals, factoryKey, hv]);
}
