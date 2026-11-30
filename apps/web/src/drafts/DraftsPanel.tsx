// Phase 3 track 1d: a world's Drafts list on the Worlds screen. Save the current factories, lines
// and notes under a name, restore one (after a confirmation), or delete one. Counts only; no diff.
import { useRef, useState, type CSSProperties } from 'react';
import { useActions, useStore } from '../state/store';
import { useSaveLinks } from '../saveImport/useSaveLinks';
import { basedOnText, countsText, defaultDraftName, RESTORE_CONFIRM_TEXT } from './drafts';
import { useDrafts } from './useDrafts';

const ghostBtn: CSSProperties = {
  background: 'transparent',
  border: '1px solid #262B34',
  borderRadius: 7,
  padding: '5px 10px',
  cursor: 'pointer',
  color: '#9AA0AA',
  fontSize: 11.5,
};

function created(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** The current snapshot of a linked save, or null (no save, no snapshot, or the store is busy). */
async function currentSnapshotId(saveIdentifier: string | null): Promise<string | null> {
  if (!saveIdentifier) return null;
  try {
    const { openCurrentSnapshot } = await import('../map/machineSource');
    const opened = await openCurrentSnapshot(saveIdentifier);
    return opened?.snapshotId ?? null;
  } catch {
    return null;
  }
}

export function DraftsPanel({ worldId }: { worldId: string }) {
  const { persistence } = useStore();
  const { saveDraft, restoreDraft, deleteDraft } = useActions();
  const { links, sources } = useSaveLinks();
  const { drafts, now } = useDrafts(worldId);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set before the snapshot lookup, so a second click while it runs saves nothing.
  const saving = useRef(false);
  const [confirm, setConfirm] = useState<{
    id: string;
    kind: 'restore' | 'delete';
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const readOnly = persistence !== 'ready';
  const saveName = (id: string) => sources[id]?.saveName ?? null;
  const field = name ?? defaultDraftName(drafts);

  const run = async (p: Promise<boolean>, fail: string) => {
    setBusy(true);
    setError(null);
    const ok = await p.catch(() => false);
    setBusy(false);
    if (!ok) setError(fail);
    return ok;
  };

  const save = async () => {
    if (!field.trim() || busy || saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const snapshot = await currentSnapshotId(links[worldId] ?? null).catch(() => null);
      if (await run(saveDraft(worldId, field, snapshot), "Couldn't save the draft.")) setName(null);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="drafts-panel"
      onClick={(e) => e.stopPropagation()}
      style={{
        background: '#0B0D11',
        border: '1px solid #1C2027',
        borderTop: 'none',
        borderRadius: '0 0 12px 12px',
        padding: '12px 17px 14px',
        marginTop: -6,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          marginBottom: 10,
        }}
      >
        <span
          style={{
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: 0.4,
            color: '#7B828D',
          }}
        >
          DRAFTS
        </span>
        {now && (
          <span data-testid="drafts-now" style={{ fontSize: 11.5, color: '#7B828D' }}>
            Now: {countsText(now)}
          </span>
        )}
      </div>

      {!readOnly && (
        <div
          style={{
            display: 'flex',
            gap: 7,
            alignItems: 'center',
            marginBottom: drafts.length ? 10 : 0,
          }}
        >
          <input
            data-testid="draft-name"
            value={field}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
            maxLength={80}
            aria-label="Draft name"
            style={{
              flex: 1,
              maxWidth: 300,
              background: '#15171D',
              border: '1px solid #262B34',
              borderRadius: 7,
              padding: '5px 9px',
              color: '#E7E9ED',
              fontSize: 12.5,
            }}
          />
          <button data-testid="save-draft" onClick={() => void save()} disabled={busy || !field.trim()} style={{ ...ghostBtn, color: '#5BCB86', borderColor: '#1B3A28' }}>
            Save draft
          </button>
        </div>
      )}

      {drafts.length === 0 ? (
        <div
          data-testid="drafts-empty"
          style={{
            fontSize: 12,
            color: '#6B717B',
            marginTop: readOnly ? 0 : 2,
          }}
        >
          No drafts yet. A draft keeps a copy of this world's factories, lines and notes to come back to.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {drafts.map((d) => {
            const asking = confirm?.id === d.id ? confirm.kind : null;
            return (
              <div
                key={d.id}
                data-testid="draft-row"
                data-draft-id={d.id}
                style={{
                  border: '1px solid #1C2027',
                  borderRadius: 9,
                  padding: '8px 11px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      data-testid="draft-name-text"
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: '#E7E9ED',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {d.name}
                    </div>
                    <div data-testid="draft-meta" style={{ fontSize: 11.5, color: '#7B828D', marginTop: 2 }}>
                      {created(d.created_at)} · {basedOnText(d, saveName)}
                    </div>
                    <div data-testid="draft-counts" style={{ fontSize: 11.5, color: '#9AA0AA', marginTop: 2 }}>
                      {countsText(d.counts)}
                    </div>
                  </div>
                  {!readOnly && !asking && (
                    <div style={{ display: 'flex', gap: 6, flex: '0 0 auto' }}>
                      <button
                        data-testid="restore-draft"
                        onClick={() => setConfirm({ id: d.id, kind: 'restore' })}
                        disabled={busy}
                        style={{
                          ...ghostBtn,
                          color: '#6FA8DC',
                          borderColor: '#1E3247',
                        }}
                      >
                        Restore
                      </button>
                      <button data-testid="delete-draft" onClick={() => setConfirm({ id: d.id, kind: 'delete' })} disabled={busy} style={{ ...ghostBtn, color: '#C46A5C' }}>
                        Delete
                      </button>
                    </div>
                  )}
                </div>
                {asking && (
                  <div
                    data-testid={`confirm-${asking}-draft`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      marginTop: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span
                      style={{
                        fontSize: 11.5,
                        color: asking === 'delete' ? '#E5604D' : '#C2C8D2',
                        flex: '1 1 260px',
                      }}
                    >
                      {asking === 'restore' ? RESTORE_CONFIRM_TEXT : 'Delete this draft? The world stays as it is.'}
                    </span>
                    <button
                      data-testid={`confirm-${asking}`}
                      disabled={busy}
                      onClick={async () => {
                        const ok = await run(
                          asking === 'restore' ? restoreDraft(worldId, d.id) : deleteDraft(worldId, d.id),
                          asking === 'restore' ? "Couldn't restore the draft." : "Couldn't delete the draft.",
                        );
                        if (ok) setConfirm(null);
                      }}
                      style={
                        asking === 'restore'
                          ? {
                              ...ghostBtn,
                              color: '#6FA8DC',
                              borderColor: '#1E3247',
                            }
                          : {
                              ...ghostBtn,
                              color: '#E5604D',
                              borderColor: '#4A2020',
                            }
                      }
                    >
                      {asking === 'restore' ? 'Restore' : 'Delete'}
                    </button>
                    <button onClick={() => setConfirm(null)} style={ghostBtn}>
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {error && (
        <div role="alert" style={{ fontSize: 11.5, color: '#E5604D', marginTop: 8 }}>
          {error}
        </div>
      )}
    </div>
  );
}
