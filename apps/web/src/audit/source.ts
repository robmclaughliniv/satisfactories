// Phase 3 track 1c: where the audit tray and the change summaries read their data. Track 2 puts
// the worker's real `reconcile` / `factoryChangeSummaries` results here with `setAuditData`; until
// then (and in tests) `?mockAudit=1` on a local copy fills it with fixtures (`mocks.ts`).
import { useSyncExternalStore } from 'react';
import type { FactoryChangeSummary, ReconcileResult } from '@satisfactories/model';
import { mockImportAllowed } from '../saveImport/feature';

export type AuditData = {
  /** Null while reconciliation hasn't run for this world (no linked save, or still running). */
  result: ReconcileResult | null;
  /** Per-factory change summaries for the last import; null when there's no previous snapshot. */
  summaries: FactoryChangeSummary[] | null;
  /** The snapshot the data is for. */
  snapshotId: string | null;
  source: 'live' | 'mock';
  /** Live runs: the tab's decisions version the run read before its slice (`decisionsVersion`). */
  decisionsVersion?: string;
};

const byWorld = new Map<string, AuditData>();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version++;
  for (const l of listeners) l();
}

export function setAuditData(worldId: string, data: AuditData | null): void {
  if (data) byWorld.set(worldId, data);
  else byWorld.delete(worldId);
  emit();
}

export function getAuditData(worldId: string | null | undefined): AuditData | null {
  return worldId ? byWorld.get(worldId) ?? null : null;
}

export function subscribeAudit(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The world's audit data as last set, re-read when it changes. */
export function useAuditSource(worldId: string | null | undefined): AuditData | null {
  useSyncExternalStore(subscribeAudit, () => version);
  return getAuditData(worldId);
}

/** `?mockAudit=1` (local hosts only): the tray and change summaries show fixtures. */
export function mockAuditEnabled(): boolean {
  if (!mockImportAllowed() || typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('mockAudit') === '1';
}
