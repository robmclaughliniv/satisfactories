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
    if (off) return;
    if (!worldId || !save) {
      cancelAudit();
      return;
    }
    requestAudit(worldId, save);
  }, [off, worldId, save]);

  // Any decisions commit (this tab): 300 ms after the last one.
  useEffect(() => {
    if (off) return;
    return subscribeDecisions(() => {
      const t = target.current;
      if (t) requestAudit(t.worldId, t.save, AUDIT_DEBOUNCE_MS);
    });
  }, [off]);

  // An import finished (imported or unchanged): now. A new world from the save gets its run from
  // the first effect once it is open and linked.
  const result = run?.result ?? null;
  useEffect(() => {
    if (off || !result || result.status === 'failed') return;
    const t = target.current;
    if (t && t.save === result.saveIdentifier) requestAudit(t.worldId, t.save);
  }, [off, result]);
}
