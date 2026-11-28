// Pub/sub for the decisions store's banners and toasts. No imports from the store,
// so components can subscribe without pulling Dexie in themselves.

export type DecisionsNotice =
  /** First boot moved v10 localStorage into Dexie: offer an export. */
  | { kind: 'migrated' }
  /** The migration failed; the app is read-only from localStorage. */
  | { kind: 'read-only'; error: string }
  /** Another tab committed a write; this tab's view may be stale. */
  | { kind: 'other-tab' }
  /** A write failed and was rolled back. */
  | { kind: 'save-error'; message: string };

type Kind = DecisionsNotice['kind'];

const active = new Map<Kind, DecisionsNotice>();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version += 1;
  for (const l of listeners) l();
}

export function showDecisionsNotice(n: DecisionsNotice): void {
  active.set(n.kind, n);
  emit();
}

export function clearDecisionsNotice(kind: Kind): void {
  if (active.delete(kind)) emit();
}

export function getDecisionsNotices(): DecisionsNotice[] {
  return [...active.values()];
}

export function getDecisionsNoticeVersion(): number {
  return version;
}

export function subscribeDecisionsNotices(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
