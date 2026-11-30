// Phase 3 track 1b: the world's confirmed lines, line overrides, links and storage roles, live.
// Read-only: these rows only change through the line commands (`confirmLine`, `splitLine`, …).
import { useMemo, useSyncExternalStore } from 'react';
import type { LineOverrideRow, LineRow, LinkRow, StorageRoleRow } from '@satisfactories/model';
import { decisionsVersion, getDecisions, subscribeDecisions } from './runtime';

export type WorldLineDecisions = {
  lines: LineRow[];
  lineOverrides: LineOverrideRow[];
  links: LinkRow[];
  storageRoles: StorageRoleRow[];
  /** Phase 3 track 1c: dismissed audit fingerprints. */
  dismissals: string[];
};

const EMPTY: WorldLineDecisions = { lines: [], lineOverrides: [], links: [], storageRoles: [], dismissals: [] };

function readWorld(worldId: string): WorldLineDecisions {
  let repo;
  try {
    repo = getDecisions().repo;
  } catch {
    return EMPTY;
  }
  if (!repo.loaded) return EMPTY;
  const w = repo.current().worlds.find((d) => d.world?.id === worldId);
  return w ? { lines: w.lines, lineOverrides: w.line_overrides, links: w.links, storageRoles: w.storage_roles, dismissals: w.audit_dismissals.map((a) => a.fingerprint) } : EMPTY;
}

/** The world's line decisions, re-read after every local commit to it. */
export function useLineDecisions(worldId: string | null | undefined): WorldLineDecisions {
  const version = useSyncExternalStore(subscribeDecisions, () => (worldId ? decisionsVersion(worldId) : ''));
  return useMemo(() => (worldId ? readWorld(worldId) : EMPTY), [worldId, version]);
}
