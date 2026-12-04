// 6.1 undo/redo: React bindings for the tab's undo history and the short message the header
// shows after an undo or redo ("Undid Accept 12 lines").
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { UndoState } from '@satisfactories/decisions-store';
import { getDecisions } from './runtime';

const EMPTY: UndoState = { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null, undoCount: 0, redoCount: 0 };

/** Undo/redo availability for one world. Re-renders when the history changes. */
export function useUndoState(worldId: string | null, enabled: boolean): UndoState {
  const history = enabled ? getDecisions().history : null;
  const subscribe = useCallback((fn: () => void) => (history ? history.subscribe(fn) : () => undefined), [history]);
  const version = useSyncExternalStore(subscribe, () => (history ? history.version() : 0));
  // `version` only drives re-renders; the state is cheap to read.
  void version;
  return history && worldId ? history.state(worldId) : EMPTY;
}

export type UndoMessage = { id: number; text: string; tone: 'info' | 'warn' };

let message: UndoMessage | null = null;
let seq = 0;
const listeners = new Set<() => void>();

export function showUndoMessage(text: string, tone: UndoMessage['tone'] = 'info'): void {
  seq += 1;
  message = { id: seq, text, tone };
  for (const fn of listeners) fn();
}

function subscribeMessage(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The latest message, cleared after a few seconds. */
export function useUndoMessage(ttlMs = 4000): UndoMessage | null {
  const current = useSyncExternalStore(subscribeMessage, () => message);
  const [hidden, setHidden] = useState<number | null>(null);
  useEffect(() => {
    if (!current) return;
    const t = setTimeout(() => setHidden(current.id), ttlMs);
    return () => clearTimeout(t);
  }, [current, ttlMs]);
  return current && hidden !== current.id ? current : null;
}

/** True when a key event is meant for a text field (its own undo), not the app. */
export function isTextEditingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const el = target as HTMLElement;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !['button', 'checkbox', 'radio', 'range', 'color', 'submit', 'reset', 'file', 'image'].includes(type);
  }
  return false;
}

/**
 * True when a dialog is on screen. Covers dialogs that aren't in the store's modal fields (the
 * confirm-line dialog, the import dialog, the audit overview), so a shortcut never undoes the
 * world behind one. Dialogs kept mounted but hidden (the map filter panels) don't count.
 */
export function isDialogOpen(root: Pick<ParentNode, 'querySelectorAll'> | null = typeof document === 'undefined' ? null : document): boolean {
  if (!root) return false;
  for (const el of Array.from(root.querySelectorAll('[role="dialog"], [aria-modal="true"]'))) {
    if (!el.closest('[hidden]')) return true;
  }
  return false;
}

export type UndoShortcut = 'undo' | 'redo' | null;

/** Ctrl/Cmd+Z undoes; Ctrl/Cmd+Shift+Z and Ctrl+Y redo. */
export function undoShortcut(e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): UndoShortcut {
  if (e.altKey || !(e.ctrlKey || e.metaKey)) return null;
  const key = e.key.toLowerCase();
  if (key === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && e.ctrlKey && !e.metaKey && !e.shiftKey) return 'redo';
  return null;
}
