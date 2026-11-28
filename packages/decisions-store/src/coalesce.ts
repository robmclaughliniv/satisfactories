import { COMMAND_SCHEMA_VERSION, type CommandEnvelope, type World, type WorldDecisions } from '@satisfactories/model';
import type { Repository } from './repository';

/** `legacyMutation`s for one world within this window become one command (e.g. dragging a pin). */
export const COALESCE_WINDOW_MS = 750;
/** Upper bound on how long a run of edits can stay unsaved. */
export const COALESCE_MAX_WAIT_MS = 5000;

/** FNV-1a (32-bit) over the world's JSON. Cheap, sync, only used to label `before_hash`. */
export function hashWorld(world: World): string {
  const s = JSON.stringify(world);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `fnv1a32:${h.toString(16).padStart(8, '0')}`;
}

type Pending = {
  beforeHash: string;
  descriptions: string[];
  after: World;
  firstAt: number;
  timer: ReturnType<typeof setTimeout> | null;
};

export type DispatcherOptions = {
  repo: Pick<Repository, 'dispatch' | 'dispatchMany'>;
  windowMs?: number;
  maxWaitMs?: number;
  newId?: () => string;
  now?: () => string;
  clock?: () => number;
  /** A background flush failed. Nothing was written for that run of edits. */
  onError?: (err: unknown, worldId: string) => void;
  /** A flush committed. */
  onFlushed?: (worldId: string, decisions: WorldDecisions) => void;
};

export type Dispatcher = ReturnType<typeof createDispatcher>;

function defaultId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  return `cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Wraps the repository for the app: coalesces `legacyMutation` per world and makes sure a
 * world's pending legacy edit is written before any other command for that world.
 */
export function createDispatcher(opts: DispatcherOptions) {
  const windowMs = opts.windowMs ?? COALESCE_WINDOW_MS;
  const maxWaitMs = opts.maxWaitMs ?? COALESCE_MAX_WAIT_MS;
  const newId = opts.newId ?? defaultId;
  const now = opts.now ?? (() => new Date().toISOString());
  const clock = opts.clock ?? (() => Date.now());
  const pending = new Map<string, Pending>();
  const inflight = new Set<Promise<unknown>>();

  function envelope(name: CommandEnvelope['name'], worldId: string, payload: unknown): CommandEnvelope {
    return { id: newId(), name, v: COMMAND_SCHEMA_VERSION, world_id: worldId, at: now(), payload };
  }

  function track<T>(p: Promise<T>): Promise<T> {
    inflight.add(p);
    p.then(
      () => inflight.delete(p),
      () => inflight.delete(p),
    );
    return p;
  }

  function flushWorld(worldId: string): Promise<WorldDecisions | null> {
    const p = pending.get(worldId);
    if (!p) return Promise.resolve(null);
    if (p.timer) clearTimeout(p.timer);
    pending.delete(worldId);
    const description =
      p.descriptions.length === 1 ? p.descriptions[0] : `${p.descriptions[0]} (+${p.descriptions.length - 1} more)`;
    const cmd = envelope('legacyMutation', worldId, { description, before_hash: p.beforeHash, after: p.after });
    return track(
      opts.repo.dispatch(cmd).then((d) => {
        opts.onFlushed?.(worldId, d);
        return d;
      }),
    );
  }

  function schedule(worldId: string, p: Pending): void {
    if (p.timer) clearTimeout(p.timer);
    const waited = clock() - p.firstAt;
    const delay = Math.max(0, Math.min(windowMs, maxWaitMs - waited));
    p.timer = setTimeout(() => {
      flushWorld(worldId).catch((err) => opts.onError?.(err, worldId));
    }, delay);
  }

  /** Queue the manual world after an edit. `before` is the world as of the last queued state. */
  function legacy(worldId: string, before: World, after: World, description = 'edit'): void {
    let p = pending.get(worldId);
    if (!p) {
      p = { beforeHash: hashWorld(before), descriptions: [], after, firstAt: clock(), timer: null };
      pending.set(worldId, p);
    }
    p.after = after;
    if (p.descriptions[p.descriptions.length - 1] !== description) p.descriptions.push(description);
    schedule(worldId, p);
  }

  /** Write any pending legacy edit for these worlds, then dispatch the commands in one transaction. */
  async function dispatchMany(commands: CommandEnvelope[]): Promise<WorldDecisions[]> {
    const ids = [...new Set(commands.map((c) => c.world_id))];
    for (const id of ids) await flushWorld(id);
    return track(opts.repo.dispatchMany(commands));
  }

  async function dispatch(command: CommandEnvelope): Promise<WorldDecisions> {
    const [d] = await dispatchMany([command]);
    return d;
  }

  /** Flush every pending world and wait for in-flight writes. Rejects with the first error. */
  async function flushAll(): Promise<void> {
    const flushes = [...pending.keys()].map((id) => flushWorld(id));
    await Promise.all([...flushes, ...inflight]);
  }

  /** Drop pending (unsaved) edits: for the given worlds, or all (e.g. after an import replaced everything). */
  function discardPending(worldIds?: Iterable<string>): void {
    const ids = worldIds ? [...worldIds] : [...pending.keys()];
    for (const id of ids) {
      const p = pending.get(id);
      if (p?.timer) clearTimeout(p.timer);
      pending.delete(id);
    }
  }

  return {
    legacy,
    dispatch,
    dispatchMany,
    flushWorld,
    flushAll,
    discardPending,
    envelope,
    hasPending: () => pending.size > 0 || inflight.size > 0,
  };
}
