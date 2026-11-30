// Phase 3 track 2: when the audit runs (see runner.ts). Mounted once, in the app shell.
// `?mockAudit=1` keeps the 1c fixtures and never starts the worker for this.
import { useEffect, useRef } from 'react';
import { subscribeDecisions } from '../decisions/runtime';
import { useImportState, useSaveLinkState } from '../saveImport/controller';
import { useStore } from '../state/store';
import { AUDIT_DEBOUNCE_MS, cancelAudit, requestAudit } from './runner';
import { mockAuditEnabled } from './source';

export function useAuditRunner(): void {
  const { st, persistence } = useStore();
  const { links } = useSaveLinkState();
  const { run } = useImportState();
  const worldId = persistence === 'loading' ? null : st.worldId;
  const save = worldId ? links[worldId] ?? null : null;
  const target = useRef<{ worldId: string; save: string } | null>(null);
  target.current = worldId && save ? { worldId, save } : null;
  const off = mockAuditEnabled();

  // App load, a world opened, a world linked: now.
  useEffect(() => {
    if (off || !worldId || !save) return;
    requestAudit(worldId, save);
    // Leaving the world (or its link) drops its waiting run; it runs again when it reopens.
    return () => cancelAudit(worldId);
  }, [off, worldId, save]);

  // Any decisions commit (this tab): 300 ms after the last one.
  useEffect(() => {
    if (off) return;
    return subscribeDecisions(() => {
      const t = target.current;
      if (t) requestAudit(t.worldId, t.save, AUDIT_DEBOUNCE_MS);
    });
  }, [off]);

  // An import finished (imported or unchanged): now, for whichever world the save is linked to,
  // open or not (its What changed step reads that world's results). A new world from the save gets
  // its run from the first effect once it is open and linked.
  const result = run?.result ?? null;
  const linksRef = useRef(links);
  linksRef.current = links;
  useEffect(() => {
    if (off || !result || result.status === 'failed') return;
    const linked = Object.entries(linksRef.current).find(([, s]) => s === result.saveIdentifier)?.[0];
    if (linked) requestAudit(linked, result.saveIdentifier);
  }, [off, result]);
}
