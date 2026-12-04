import { useEffect, useRef, type CSSProperties } from 'react';
import { useStore } from '../state/store';
import { isDialogOpen, isTextEditingTarget, undoShortcut, useUndoMessage, useUndoState } from '../decisions/undo';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const UNDO_KEYS = IS_MAC ? '⌘Z' : 'Ctrl+Z';
const REDO_KEYS = IS_MAC ? '⇧⌘Z' : 'Ctrl+Y';

const btn: CSSProperties = {
  width: 30,
  height: 28,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: '#15171D',
  border: '1px solid #262B34',
  borderRadius: 7,
  color: '#C9CDD4',
  cursor: 'pointer',
  padding: 0,
};

const disabledBtn: CSSProperties = { ...btn, color: '#4B515B', cursor: 'default' };

function Arrow({ flip }: { flip?: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={flip ? { transform: 'scaleX(-1)' } : undefined} aria-hidden="true">
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
}

/**
 * 6.1: Undo/Redo buttons for the open world, the keyboard shortcuts, and a short message after
 * each step. Shortcuts are left to text fields (their own undo) and ignored while a modal is open.
 */
export function UndoControls() {
  const { st, world, persistence, undo, redo } = useStore();
  const ready = persistence === 'ready';
  const state = useUndoState(world?.id ?? null, ready);
  const message = useUndoMessage();

  const modalOpen =
    !!st.factoryModal ||
    !!st.routeModal ||
    !!st.localInputModal ||
    !!st.addExportResourceModal ||
    !!st.addReceivingStationModal ||
    !!st.stationEditModal ||
    !!st.picker;
  const live = useRef({ undo, redo, blocked: true });
  live.current = { undo, redo, blocked: !ready || !world || modalOpen };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const which = undoShortcut(e);
      if (!which || e.defaultPrevented || e.repeat) return;
      if (isTextEditingTarget(e.target)) return;
      if (live.current.blocked || isDialogOpen()) return;
      e.preventDefault();
      void (which === 'undo' ? live.current.undo() : live.current.redo());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!ready || !world) return null;

  const undoTitle = state.undoLabel ? `Undo ${state.undoLabel} (${UNDO_KEYS})` : 'Nothing to undo';
  const redoTitle = state.redoLabel ? `Redo ${state.redoLabel} (${REDO_KEYS})` : 'Nothing to redo';

  return (
    <div data-testid="undo-controls" style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
      {message && (
        <span
          data-testid="undo-message"
          role="status"
          style={{
            fontSize: 12,
            color: message.tone === 'warn' ? '#F3B37A' : '#9AA0AA',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            maxWidth: 360,
            animation: 'scFade .12s ease',
          }}
        >
          {message.text}
        </span>
      )}
      <button
        type="button"
        data-testid="undo-button"
        aria-label={undoTitle}
        title={undoTitle}
        disabled={!state.canUndo || modalOpen}
        style={state.canUndo && !modalOpen ? btn : disabledBtn}
        onClick={() => void undo()}
      >
        <Arrow />
      </button>
      <button
        type="button"
        data-testid="redo-button"
        aria-label={redoTitle}
        title={redoTitle}
        disabled={!state.canRedo || modalOpen}
        style={state.canRedo && !modalOpen ? btn : disabledBtn}
        onClick={() => void redo()}
      >
        <Arrow flip />
      </button>
    </div>
  );
}
