// Jumping to a production line row from outside the lines table (the resource detail dialog).
// Everything starts closed on page load (Rob, Dec 5), so the table may not be mounted yet when a
// jump is asked for: the factory screen opens its Production lines section on the event, and the
// table picks the pending jump up once it has read the save.

/** A window event whose detail is a line row's key: open its floor and chain, scroll to it, flash it. */
export const JUMP_TO_LINE_EVENT = 'satisfactories:jump-to-line';

let pending: string | null = null;

/** Asks the centre panel's lines table to open, scroll to and flash a line's row (by row key). */
export function requestLineJump(rowKey: string) {
  pending = rowKey;
  window.dispatchEvent(new CustomEvent(JUMP_TO_LINE_EVENT, { detail: rowKey }));
}

/** The jump still waiting for a table, if any. */
export function pendingLineJump(): string | null {
  return pending;
}

/** The table handled it (or it can't be handled here). */
export function clearLineJump(rowKey?: string) {
  if (rowKey === undefined || pending === rowKey) pending = null;
}
