// Phase 3 track 1c: UI state the audit pieces share across screens: whether the overview panel
// is open, and a map request from a card ("Show on map", "Draw a factory here").
import { useSyncExternalStore } from 'react';

export type AuditMapRequest = {
  worldId: string;
  fingerprint: string;
  /** Machines to highlight. */
  keys: string[];
  /** Game cm to center on, when the item has a place. */
  center: { x: number; y: number } | null;
  /** The factory to select, when the item belongs to one. */
  factoryId: string | null;
  /** "Draw a factory here": start the draw tool once centered. */
  draw: boolean;
  /** Bumps on every request, so the same card can ask twice. */
  token: number;
};

type State = { overviewOpen: boolean; mapRequest: AuditMapRequest | null };

let state: State = { overviewOpen: false, mapRequest: null };
let token = 0;
const listeners = new Set<() => void>();
function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const l of listeners) l();
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useAuditUi(): State {
  return useSyncExternalStore(subscribe, () => state);
}
export function getAuditUi(): State {
  return state;
}
export function openAuditOverview(): void {
  set({ overviewOpen: true });
}
export function closeAuditOverview(): void {
  set({ overviewOpen: false });
}
export function requestAuditMap(r: Omit<AuditMapRequest, 'token'>): void {
  set({ mapRequest: { ...r, token: ++token } });
}
export function clearAuditMap(): void {
  if (state.mapRequest) set({ mapRequest: null });
}
