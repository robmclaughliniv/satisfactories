import type { CommandEnvelope, CommandName, WorldDecisions } from '@satisfactories/model';
import { GLOBAL_SCOPE } from './db';
import type { CommittedInfo } from './repository';

/**
 * 6.1 undo/redo: a per-tab, per-world history of the user's committed changes.
 *
 * Each step stores the world's restorable state from before the change (as JSON) and a hash
 * of the state after it. Undo checks that the world still matches that hash, then dispatches
 * one logged `revertWorld` command that puts the old state back. Redo does the same in the
 * other direction. The command log stays append-only, so checkpoints and replay are untouched.
 *
 * - One dispatch (one transaction) is one step: "Accept all" undoes as a whole.
 * - Coalesced manual edits (`legacyMutation`, 750 ms window) are one step per flush.
 * - The history lives in memory for this tab only. It's cleared on import/clear (`'*'`),
 *   on a barrier command (save link changes, world create/delete), and when the world no
 *   longer matches what the history expects (another tab, a missed write).
 */

/** Restoring across these would be wrong or surprising; they clear the world's history. */
export const UNDO_BARRIER_COMMANDS: ReadonlySet<CommandName> = new Set<CommandName>([
  'createWorld',
  'deleteWorld',
  'linkSave',
  'unlinkSave',
]);

/** Fields `revertWorld` never restores (it keeps the current ones). Changes to only these aren't steps. */
const KEPT_FIELDS = ['drafts', 'metric_history', 'favorites', 'command_log'] as const;

export const UNDO_MAX_STEPS = 50;
/** Rough cap on the JSON held across every world's undo and redo stacks (UTF-16, so ~2 bytes/char). */
export const UNDO_MAX_CHARS = 16 * 1024 * 1024;

type UndoStep = { label: string; at: string; before: string; afterHash: string };
type RedoStep = { label: string; at: string; after: string; beforeHash: string };
type WorldHistory = { undo: UndoStep[]; redo: RedoStep[] };

export type UndoState = {
  canUndo: boolean;
  canRedo: boolean;
  /** Label of the step Undo would take back, e.g. "Accept 12 lines". */
  undoLabel: string | null;
  redoLabel: string | null;
  undoCount: number;
  redoCount: number;
};

export type UndoResult =
  | { ok: true; label: string; direction: 'undo' | 'redo'; decisions: WorldDecisions }
  | { ok: false; reason: 'empty' | 'busy' }
  | { ok: false; reason: 'changed'; label: string }
  | { ok: false; reason: 'failed'; label: string; error: unknown };

export type UndoDeps = {
  /** The world's current committed state (repository memory), or null. */
  currentWorld: (worldId: string) => WorldDecisions | null;
  /** Commit a command (through the dispatcher, so pending edits for other worlds are kept). */
  dispatch: (cmd: CommandEnvelope) => Promise<WorldDecisions>;
  envelope: (name: CommandName, worldId: string, payload: unknown) => CommandEnvelope;
};

/** The state `revertWorld` restores: kept fields emptied and the world's `updated_at` blanked. */
export function restorableView(d: WorldDecisions): WorldDecisions {
  const copy = JSON.parse(JSON.stringify(d)) as WorldDecisions;
  copy.drafts = [];
  copy.metric_history = [];
  copy.favorites = null;
  copy.command_log = [];
  if (copy.world) copy.world.updated_at = '';
  return copy;
}

/** JSON with sorted object keys, so key order (schema parsing, Dexie reads) never changes a hash. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

function fnv1a(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}:${s.length}`;
}

/** Hash of a world's restorable state. Equal hashes mean undo would restore exactly that state. */
export function restorableHash(d: WorldDecisions): string {
  return fnv1a(canonicalJson(restorableView(d)));
}

const LABELS: Partial<Record<CommandName, [one: string, many: (n: number) => string]>> = {
  renameWorld: ['Rename world', () => 'Rename world'],
  createFactory: ['Create factory', (n) => `Create ${n} factories`],
  updateFactoryMeta: ['Edit factory', (n) => `Edit ${n} factories`],
  drawFactoryShape: ['Draw factory outline', (n) => `Draw ${n} outlines`],
  editFactoryShape: ['Edit factory outline', (n) => `Edit ${n} outlines`],
  clearFactoryShape: ['Clear factory outline', (n) => `Clear ${n} outlines`],
  setFloorSettings: ['Change floors', () => 'Change floors'],
  deleteFactory: ['Delete factory', (n) => `Delete ${n} factories`],
  includeMachine: ['Include machine', (n) => `Include ${n} machines`],
  excludeMachine: ['Exclude machine', (n) => `Exclude ${n} machines`],
  clearMachineOverride: ['Reset machine', (n) => `Reset ${n} machines`],
  confirmLine: ['Confirm line', (n) => `Accept ${n} lines`],
  renameLine: ['Rename line', (n) => `Rename ${n} lines`],
  splitLine: ['Split line', (n) => `Split ${n} lines`],
  mergeLines: ['Merge lines', () => 'Merge lines'],
  assignMachineToLine: ['Move machine to line', (n) => `Move ${n} machines`],
  removeMachineFromLine: ['Remove machine from line', (n) => `Remove ${n} machines from lines`],
  archiveLine: ['Archive line', (n) => `Archive ${n} lines`],
  confirmLink: ['Confirm connection', (n) => `Accept ${n} connections`],
  rejectLink: ['Reject connection', (n) => `Reject ${n} connections`],
  setLinkRateOverride: ['Change connection rate', () => 'Change connection rates'],
  setStorageRole: ['Set storage role', (n) => `Set ${n} storage roles`],
  dismissAuditItem: ['Dismiss review item', (n) => `Dismiss ${n} review items`],
  undismissAuditItem: ['Restore review item', (n) => `Restore ${n} review items`],
  restoreDraft: ['Restore draft', () => 'Restore draft'],
  legacyMutation: ['Edit', () => 'Edits'],
};

/** A short, human label for one committed batch of commands (all in one world). */
export function undoLabel(commands: readonly CommandEnvelope[]): string {
  // A pending manual edit is flushed ahead of the batch; label the batch by what the user did.
  const meaningful = commands.filter((c) => c.name !== 'legacyMutation');
  const list = meaningful.length ? meaningful : commands;
  const names = new Set(list.map((c) => c.name));
  if (names.size === 1) {
    const name = list[0].name;
    const entry = LABELS[name];
    if (!entry) return 'Change';
    return list.length === 1 ? entry[0] : entry[1](list.length);
  }
  if (names.has('confirmLine') || names.has('confirmLink')) return 'Accept suggestions';
  return `${list.length} changes`;
}

export type UndoHistory = ReturnType<typeof createUndoHistory>;

export function createUndoHistory(opts: { maxSteps?: number; maxChars?: number; now?: () => string } = {}) {
  const maxSteps = opts.maxSteps ?? UNDO_MAX_STEPS;
  const maxChars = opts.maxChars ?? UNDO_MAX_CHARS;
  const now = opts.now ?? (() => new Date().toISOString());
  const worlds = new Map<string, WorldHistory>();
  const listeners = new Set<() => void>();
  let version = 0;
  let busy = false;

  function emit() {
    version++;
    for (const fn of listeners) fn();
  }

  function historyFor(worldId: string): WorldHistory {
    let h = worlds.get(worldId);
    if (!h) {
      h = { undo: [], redo: [] };
      worlds.set(worldId, h);
    }
    return h;
  }

  function charsHeld(): number {
    let n = 0;
    for (const h of worlds.values()) {
      for (const s of h.undo) n += s.before.length;
      for (const s of h.redo) n += s.after.length;
    }
    return n;
  }

  /** Drop the oldest steps until under the caps. The newest undo step of `keepWorld` always stays. */
  function enforceCaps(keepWorld: string): void {
    const h = worlds.get(keepWorld);
    if (h && h.undo.length > maxSteps) h.undo.splice(0, h.undo.length - maxSteps);
    let total = charsHeld();
    while (total > maxChars) {
      // Oldest undo step anywhere, other worlds first.
      let victim: WorldHistory | null = null;
      for (const [id, other] of worlds) {
        if (id !== keepWorld && (other.undo.length || other.redo.length)) {
          victim = other;
          break;
        }
      }
      if (victim) {
        const s = victim.undo.length ? victim.undo.shift()! : null;
        if (s) total -= s.before.length;
        else total -= victim.redo.shift()!.after.length;
        continue;
      }
      if (h && h.redo.length) {
        total -= h.redo.shift()!.after.length;
        continue;
      }
      if (h && h.undo.length > 1) {
        total -= h.undo.shift()!.before.length;
        continue;
      }
      break;
    }
  }

  function clearWorld(worldId: string): void {
    const h = worlds.get(worldId);
    if (h && (h.undo.length || h.redo.length)) {
      worlds.delete(worldId);
      emit();
    } else worlds.delete(worldId);
  }

  function clearAll(): void {
    const had = [...worlds.values()].some((h) => h.undo.length || h.redo.length);
    worlds.clear();
    if (had) emit();
  }

  /** Feed every committed transaction here (the repository's `onCommitted`). */
  function record(info: CommittedInfo): void {
    if (info.scopes.includes('*')) {
      clearAll();
      return;
    }
    if (!info.changes) return;
    // Undo and redo update the stacks themselves.
    if (info.commands.some((c) => c.name === 'revertWorld')) return;
    let changed = false;
    for (const { scope, before, after } of info.changes) {
      if (scope === GLOBAL_SCOPE) continue;
      const cmds = info.commands.filter((c) => c.world_id === scope);
      if (!after.world || cmds.some((c) => UNDO_BARRIER_COMMANDS.has(c.name))) {
        if (worlds.has(scope)) {
          worlds.delete(scope);
          changed = true;
        }
        continue;
      }
      const beforeView = JSON.stringify(restorableView(before));
      const beforeHash = fnv1a(canonicalJson(JSON.parse(beforeView)));
      const afterHash = restorableHash(after);
      if (beforeHash === afterHash) continue; // only drafts/favorites/history changed: not a step
      const h = historyFor(scope);
      // A change the history didn't see (e.g. a missed write) would make older steps restore
      // wrong state: start over from here.
      const top = h.undo[h.undo.length - 1];
      if (top && top.afterHash !== beforeHash) h.undo = [];
      h.undo.push({ label: undoLabel(cmds), at: now(), before: beforeView, afterHash });
      h.redo = [];
      enforceCaps(scope);
      changed = true;
    }
    if (changed) emit();
  }

  function state(worldId: string | null): UndoState {
    const h = worldId ? worlds.get(worldId) : undefined;
    const u = h?.undo[h.undo.length - 1];
    const r = h?.redo[h.redo.length - 1];
    return {
      canUndo: !!u && !busy,
      canRedo: !!r && !busy,
      undoLabel: u?.label ?? null,
      redoLabel: r?.label ?? null,
      undoCount: h?.undo.length ?? 0,
      redoCount: h?.redo.length ?? 0,
    };
  }

  async function step(worldId: string, direction: 'undo' | 'redo', deps: UndoDeps): Promise<UndoResult> {
    if (busy) return { ok: false, reason: 'busy' };
    const h = worlds.get(worldId);
    const from = direction === 'undo' ? h?.undo : h?.redo;
    const top = from?.[from.length - 1];
    if (!h || !top) return { ok: false, reason: 'empty' };
    const label = top.label;
    const current = deps.currentWorld(worldId);
    const expected = direction === 'undo' ? (top as UndoStep).afterHash : (top as RedoStep).beforeHash;
    if (!current || !current.world || restorableHash(current) !== expected) {
      clearWorld(worldId);
      return { ok: false, reason: 'changed', label };
    }
    const target = JSON.parse(direction === 'undo' ? (top as UndoStep).before : (top as RedoStep).after) as WorldDecisions;
    const currentView = JSON.stringify(restorableView(current));
    busy = true;
    emit();
    try {
      const cmd = deps.envelope('revertWorld', worldId, { direction, label, decisions: target });
      const result = await deps.dispatch(cmd);
      // The world may have been cleared (e.g. an import) while the write was in flight.
      const live = worlds.get(worldId);
      if (live === h && from[from.length - 1] === top) {
        from.pop();
        const resultHash = restorableHash(result);
        if (direction === 'undo') h.redo.push({ label, at: now(), after: currentView, beforeHash: resultHash });
        else h.undo.push({ label, at: now(), before: currentView, afterHash: resultHash });
        enforceCaps(worldId);
      }
      return { ok: true, label, direction, decisions: result };
    } catch (error) {
      return { ok: false, reason: 'failed', label, error };
    } finally {
      busy = false;
      emit();
    }
  }

  return {
    record,
    state,
    undo: (worldId: string, deps: UndoDeps) => step(worldId, 'undo', deps),
    redo: (worldId: string, deps: UndoDeps) => step(worldId, 'redo', deps),
    clearWorld,
    clearAll,
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    version: () => version,
    get busy() {
      return busy;
    },
  };
}
