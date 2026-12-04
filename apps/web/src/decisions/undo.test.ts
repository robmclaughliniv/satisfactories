import { describe, expect, it } from 'vitest';
import { isDialogOpen, isTextEditingTarget, undoShortcut } from './undo';

const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe('undoShortcut', () => {
  it('maps Ctrl/Cmd+Z to undo and the redo chords to redo', () => {
    expect(undoShortcut(key('z', { ctrlKey: true }))).toBe('undo');
    expect(undoShortcut(key('z', { metaKey: true }))).toBe('undo');
    expect(undoShortcut(key('Z', { ctrlKey: true, shiftKey: true }))).toBe('redo');
    expect(undoShortcut(key('Z', { metaKey: true, shiftKey: true }))).toBe('redo');
    expect(undoShortcut(key('y', { ctrlKey: true }))).toBe('redo');
  });

  it('ignores plain keys, Alt chords and Cmd+Y', () => {
    expect(undoShortcut(key('z'))).toBeNull();
    expect(undoShortcut(key('z', { ctrlKey: true, altKey: true }))).toBeNull();
    expect(undoShortcut(key('y', { metaKey: true }))).toBeNull();
    expect(undoShortcut(key('x', { ctrlKey: true }))).toBeNull();
  });
});

describe('isTextEditingTarget', () => {
  const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, isContentEditable: false, closest: () => null, ...extra }) as unknown as EventTarget;

  it('leaves text fields their own undo', () => {
    expect(isTextEditingTarget(el('INPUT', { type: 'text' }))).toBe(true);
    expect(isTextEditingTarget(el('INPUT', { type: 'number' }))).toBe(true);
    expect(isTextEditingTarget(el('INPUT', { type: '' }))).toBe(true);
    expect(isTextEditingTarget(el('TEXTAREA'))).toBe(true);
    expect(isTextEditingTarget(el('SELECT'))).toBe(true);
    expect(isTextEditingTarget(el('DIV', { isContentEditable: true }))).toBe(true);
  });

  it('lets buttons, checkboxes and the page take the shortcut', () => {
    expect(isTextEditingTarget(el('INPUT', { type: 'checkbox' }))).toBe(false);
    expect(isTextEditingTarget(el('BUTTON'))).toBe(false);
    expect(isTextEditingTarget(el('DIV'))).toBe(false);
    expect(isTextEditingTarget(null)).toBe(false);
    expect(isTextEditingTarget({} as EventTarget)).toBe(false);
  });
});

describe('isDialogOpen', () => {
  const dialog = (hidden: boolean) => ({ closest: (sel: string) => (sel === '[hidden]' && hidden ? {} : null) }) as unknown as Element;
  const root = (...els: Element[]) => {
    const seen: string[] = [];
    return { seen, querySelectorAll: (sel: string) => (seen.push(sel), els) as unknown as NodeListOf<Element> };
  };

  it('sees any visible dialog on the page, not only the store-tracked modals', () => {
    const r = root(dialog(false));
    expect(isDialogOpen(r)).toBe(true);
    expect(r.seen[0]).toContain('[role="dialog"]');
    expect(isDialogOpen(root(dialog(true), dialog(false)))).toBe(true);
  });

  it('ignores dialogs that are mounted but hidden (the map filter panels)', () => {
    expect(isDialogOpen(root(dialog(true)))).toBe(false);
    expect(isDialogOpen(root())).toBe(false);
    expect(isDialogOpen(null)).toBe(false);
  });
});
