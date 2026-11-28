import { useEffect, useState, type CSSProperties } from 'react';
import {
  clearDecisionsNotice,
  getDecisionsNotices,
  subscribeDecisionsNotices,
  type DecisionsNotice,
} from '../decisions/notice';
import { useActions } from '../state/store';

const box: CSSProperties = {
  display: 'flex',
  gap: 12,
  alignItems: 'center',
  padding: '8px 12px',
  borderRadius: 6,
  background: '#2A2110',
  border: '1px solid #F5882E',
  color: '#F3DDBF',
  fontFamily: "'IBM Plex Sans',system-ui,sans-serif",
  fontSize: 13,
  boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
};

const errorBox: CSSProperties = { ...box, background: '#2A1212', border: '1px solid #E5604D', color: '#F3CFC8' };

const btn: CSSProperties = {
  background: 'transparent',
  border: '1px solid currentColor',
  borderRadius: 6,
  padding: '4px 10px',
  color: 'inherit',
  cursor: 'pointer',
  fontSize: 12,
  whiteSpace: 'nowrap',
};

const close: CSSProperties = { background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 16 };

function useNotices(): DecisionsNotice[] {
  const [list, setList] = useState(getDecisionsNotices);
  useEffect(() => subscribeDecisionsNotices(() => setList(getDecisionsNotices())), []);
  return list;
}

/** Banners for the decisions store: migration done, read-only fallback, another tab, failed save. */
export function DecisionsBanner() {
  const notices = useNotices();
  const { exportData } = useActions();
  const [busy, setBusy] = useState(false);
  if (!notices.length) return null;

  const runExport = async () => {
    setBusy(true);
    try {
      if (await exportData()) clearDecisionsNotice('migrated');
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not export.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        top: 12,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 1001,
        maxWidth: 'min(680px, calc(100vw - 32px))',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      {notices.map((n) => {
        switch (n.kind) {
          case 'migrated':
            return (
              <div key={n.kind} role="status" data-testid="decisions-banner-migrated" style={box}>
                <span style={{ flex: 1 }}>Your data moved to a new storage engine. Export a backup now?</span>
                <button type="button" style={btn} onClick={runExport} disabled={busy} data-testid="migrated-export">
                  Export
                </button>
                <button type="button" aria-label="Dismiss" style={close} onClick={() => clearDecisionsNotice('migrated')}>
                  ×
                </button>
              </div>
            );
          case 'read-only':
            return (
              <div key={n.kind} role="alert" data-testid="decisions-banner-read-only" style={errorBox}>
                <span style={{ flex: 1 }}>
                  Couldn't move your data to the new storage engine, so changes are turned off for now. Your data is
                  untouched in this browser. Export a backup, then reload to try again. ({n.error})
                </span>
                <button type="button" style={btn} onClick={runExport} disabled={busy}>
                  Export
                </button>
              </div>
            );
          case 'other-tab':
            return (
              <div key={n.kind} role="status" data-testid="decisions-banner-other-tab" style={box}>
                <span style={{ flex: 1 }}>Updated in another tab — Reload</span>
                <button type="button" style={btn} onClick={() => window.location.reload()}>
                  Reload
                </button>
                <button type="button" aria-label="Dismiss" style={close} onClick={() => clearDecisionsNotice('other-tab')}>
                  ×
                </button>
              </div>
            );
          case 'save-error':
            return (
              <div key={n.kind} role="alert" data-testid="decisions-banner-save-error" style={errorBox}>
                <span style={{ flex: 1 }}>Couldn't save your last change, so it was undone. ({n.message})</span>
                <button type="button" aria-label="Dismiss" style={close} onClick={() => clearDecisionsNotice('save-error')}>
                  ×
                </button>
              </div>
            );
        }
      })}
    </div>
  );
}
