// Roadmap 4.2: the linked save's balance for screens that don't hold a snapshot handle of their
// own (Resources, the factory screen). `linked` is true when the world has a save.
import { useFactoryShapes } from '../decisions/useFactoryShapes';
import { useSaveLinks } from '../saveImport/useSaveLinks';
import { useSaveSnapshot, useWorldBalance } from './useMembership';

export function useLinkedBalance(worldId: string | null | undefined) {
  const { links } = useSaveLinks();
  const save = worldId ? (links[worldId] ?? null) : null;
  const shapes = useFactoryShapes(worldId);
  const snapshot = useSaveSnapshot(save);
  const balance = useWorldBalance(snapshot, shapes);
  return { linked: !!save, balance, shapes };
}
