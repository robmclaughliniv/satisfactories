// Phase 3 track 1b: the factory's confirmed lines next to the save's suggestions (see lineState.ts).
import { useMemo } from 'react';
import type { FactoryLines } from '@satisfactories/snapshot-store';
import { useLineDecisions } from '../decisions/useLineDecisions';
import { factoryLineState, type FactoryLineState, type Reconciled } from './lineState';
import type { FactorySaveView } from './useMembership';

export function useFactoryLineState(
  worldId: string,
  factoryId: string | null,
  view: FactorySaveView | null,
  lines: FactoryLines | null,
  reconciled: Reconciled | null = null,
): FactoryLineState | null {
  const d = useLineDecisions(worldId);
  return useMemo(() => {
    if (!factoryId || !view) return null;
    return factoryLineState({
      factoryId,
      factoryMembers: view.membership.members,
      lines: d.lines,
      overrides: d.lineOverrides,
      links: d.links,
      storageRoles: d.storageRoles,
      suggestions: lines,
      reconciled,
    });
  }, [factoryId, view, lines, d, reconciled]);
}
