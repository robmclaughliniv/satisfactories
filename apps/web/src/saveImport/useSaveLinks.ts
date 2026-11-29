// React side of world linking (Step 6 §5): links for the current worlds, and the two commands an
// import may lead to. Nothing else in decisions is touched here.
import { useCallback, useEffect } from 'react';
import {
  planLinkExistingWorld,
  planNewWorldFromSave,
  type LinkPlan,
  type LinkPlanError,
} from '@satisfactories/decisions-store';
import { getDecisions } from '../decisions/runtime';
import { useStore } from '../state/store';
import type { Screen } from '../types';
import { notifyLinksChanged, useSaveLinkState } from './controller';
import { mockImportAllowed } from './feature';

/** Links and sources, re-read whenever the worlds list changes (create, delete, import). */
export function useSaveLinks() {
  const { st, persistence } = useStore();
  const state = useSaveLinkState();
  // Ids only: ordinary edits (a dragged pin) don't need a re-read.
  const ids = st.worlds.map((w) => w.id).join('\n');
  useEffect(() => {
    if (persistence === 'ready') notifyLinksChanged();
  }, [ids, persistence]);
  return state;
}

export type LinkOutcome = { ok: true; worldId: string } | { ok: false; message: string };

function planMessage(error: LinkPlanError, worldName: (id: string) => string): string {
  switch (error.code) {
    case 'save_already_linked':
      return `This save is already linked to ${worldName(error.worldId)}.`;
    case 'world_linked_elsewhere':
      return 'That world is linked to a different save.';
    case 'world_not_found':
      return 'That world no longer exists.';
  }
}

export function useLinkActions() {
  const { st, up, runCommands, persistence } = useStore();
  // While the mock is the only importer, links are only written on a local copy (see feature.ts).
  const ready = persistence === 'ready' && mockImportAllowed();
  const worldName = useCallback((id: string) => st.worlds.find((w) => w.id === id)?.name ?? 'another world', [st.worlds]);

  const commit = useCallback(
    async (plan: LinkPlan): Promise<LinkOutcome> => {
      if (!plan.ok) return { ok: false, message: planMessage(plan.error, worldName) };
      const manual = plan.manualWorld;
      if (manual) up((s) => ({ worlds: s.worlds.concat([manual]) }));
      const ok = await runCommands(() => plan.commands);
      notifyLinksChanged();
      return ok ? { ok: true, worldId: plan.worldId } : { ok: false, message: "Couldn't save the link. Nothing was changed." };
    },
    [runCommands, up, worldName],
  );

  const createWorldFromSave = useCallback(
    (input: { saveIdentifier: string; name: string; referenceDatasetId: string | null }) => {
      if (!ready) return Promise.resolve<LinkOutcome>({ ok: false, message: 'Your worlds are read-only right now.' });
      const { repo, dispatcher } = getDecisions();
      return commit(planNewWorldFromSave(repo.current(), dispatcher.envelope, input));
    },
    [commit, ready],
  );

  const linkExistingWorld = useCallback(
    (worldId: string, saveIdentifier: string) => {
      if (!ready) return Promise.resolve<LinkOutcome>({ ok: false, message: 'Your worlds are read-only right now.' });
      const { repo, dispatcher } = getDecisions();
      return commit(planLinkExistingWorld(repo.current(), dispatcher.envelope, worldId, saveIdentifier));
    },
    [commit, ready],
  );

  const openWorld = useCallback(
    (worldId: string, screen: Screen = 'snapshot') => up({ worldId, screen, selFactory: null, mapLock: null }),
    [up],
  );

  return { createWorldFromSave, linkExistingWorld, openWorld };
}
