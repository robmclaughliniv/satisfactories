// Phase 3 track 1d: a world's drafts and its current counts, re-read after every commit to it.
import { useMemo, useSyncExternalStore } from 'react';
import type { DraftRow } from '@satisfactories/model';
import { decisionsVersion, getDecisions, subscribeDecisions } from '../decisions/runtime';
import { draftCounts, sortDrafts, type DraftCounts } from './drafts';

export type WorldDrafts = {
  drafts: (DraftRow & { counts: DraftCounts })[];
  now: DraftCounts | null;
};

const EMPTY: WorldDrafts = { drafts: [], now: null };

function readWorld(worldId: string): WorldDrafts {
  let repo;
  try {
    repo = getDecisions().repo;
  } catch {
    return EMPTY;
  }
  if (!repo.loaded) return EMPTY;
  const w = repo.current().worlds.find((d) => d.world?.id === worldId);
  if (!w) return EMPTY;
  return {
    drafts: sortDrafts(w.drafts).map((d) => ({
      ...d,
      counts: draftCounts(d.decisions),
    })),
    now: draftCounts(w),
  };
}

export function useDrafts(worldId: string | null | undefined): WorldDrafts {
  const version = useSyncExternalStore(subscribeDecisions, () => (worldId ? decisionsVersion(worldId) : ''));
  return useMemo(() => (worldId ? readWorld(worldId) : EMPTY), [worldId, version]);
}
