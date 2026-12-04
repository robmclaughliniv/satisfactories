import {
  apply,
  cloneWorldDecisions,
  emptyWorldDecisions,
  parseCommandEnvelope,
  type CommandEnvelope,
  type FavoritesRow,
  type WorldDecisions,
} from '@satisfactories/model';
import { maybeCheckpoint, writeCheckpoint } from './checkpoints';
import { GLOBAL_SCOPE, type DecisionsDb } from './db';
import {
  clearDecisionTables,
  emptyGlobalScope,
  readGlobalFavorites,
  readWorld,
  writeScopeDiff,
  writeWorldFull,
} from './tables';

const FAVORITE_COMMANDS = new Set(['toggleFavoriteItem', 'toggleFavoriteFactory']);

/** A dispatch failed and nothing was written. The in-memory state is unchanged. */
export class DispatchError extends Error {
  readonly cause: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    this.name = 'DispatchError';
    this.cause = cause;
  }
}

export type LoadedDecisions = {
  /** Every world, sorted by `created_at` then id (the order the app lists them in). */
  worlds: WorldDecisions[];
  /** The app-wide favorites row (`world_id: null`). */
  favorites: FavoritesRow;
};

/** One scope a dispatch changed: its state before and after (shared with memory; don't mutate). */
export type ScopeChange = { scope: string; before: WorldDecisions; after: WorldDecisions };

export type CommittedInfo = {
  scopes: string[];
  commands: CommandEnvelope[];
  /** Per-scope before/after for `dispatch`/`dispatchMany` (6.1 undo). Absent for replaceAll and clearAll. */
  changes?: ScopeChange[];
};

export type RepositoryOptions = {
  db: DecisionsDb;
  now?: () => string;
  /** Called after every committed transaction (dispatch, replaceAll). */
  onCommitted?: (info: CommittedInfo) => void;
};

function sortWorlds(list: WorldDecisions[]): WorldDecisions[] {
  return list.sort((a, b) => {
    const ca = a.world?.created_at ?? '';
    const cb = b.world?.created_at ?? '';
    if (ca !== cb) return ca < cb ? -1 : 1;
    return (a.world?.id ?? '') < (b.world?.id ?? '') ? -1 : 1;
  });
}

export type Repository = ReturnType<typeof createRepository>;

/**
 * Main-thread repository over the decisions DB. Keeps every scope's `WorldDecisions` in memory
 * (command_log always empty in memory). Writes go through `dispatch`/`dispatchMany`:
 * validate → `apply()` → one Dexie transaction that writes the changed rows, appends to
 * `command_log` and checkpoints. Memory only changes after the transaction commits.
 */
export function createRepository(opts: RepositoryOptions) {
  const { db } = opts;
  const now = opts.now ?? (() => new Date().toISOString());
  const worlds = new Map<string, WorldDecisions>();
  let global: WorldDecisions = emptyGlobalScope();
  let loaded = false;

  // Serialize writes: each dispatch diffs against memory as of the previous commit.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn);
    chain = run.catch(() => undefined);
    return run;
  }

  function scopeState(id: string): WorldDecisions | undefined {
    return id === GLOBAL_SCOPE ? global : worlds.get(id);
  }

  function snapshot(): LoadedDecisions {
    return {
      worlds: sortWorlds([...worlds.values()].map(cloneWorldDecisions)),
      favorites: cloneWorldDecisions(global).favorites ?? { world_id: null, items: [], factories: [] },
    };
  }

  async function loadAll(): Promise<LoadedDecisions> {
    await db.transaction('r', db.allTables, async () => {
      worlds.clear();
      const ids = (await db.world.toCollection().primaryKeys()) as string[];
      for (const id of ids) {
        const d = await readWorld(db, id);
        if (d) worlds.set(id, d);
      }
      global = emptyGlobalScope();
      global.favorites = await readGlobalFavorites(db);
    });
    loaded = true;
    return snapshot();
  }

  async function loadWorld(id: string): Promise<WorldDecisions | null> {
    const d = await readWorld(db, id);
    if (d) worlds.set(id, d);
    else worlds.delete(id);
    return d ? cloneWorldDecisions(d) : null;
  }

  function dispatchMany(commands: unknown[]): Promise<WorldDecisions[]> {
    return serial(async () => {
      if (!loaded) throw new DispatchError('repository not loaded', null);
      const parsed: CommandEnvelope[] = [];
      const working = new Map<string, WorldDecisions>();
      const results: WorldDecisions[] = [];
      try {
        for (const raw of commands) {
          const cmd = parseCommandEnvelope(raw);
          if (cmd.world_id === GLOBAL_SCOPE && !FAVORITE_COMMANDS.has(cmd.name)) {
            throw new Error(`${cmd.name} can't target the global scope`);
          }
          const base = working.get(cmd.world_id) ?? scopeState(cmd.world_id) ?? emptyWorldDecisions();
          const next = apply(base, cmd);
          next.command_log = [];
          if (cmd.world_id === GLOBAL_SCOPE && next.favorites) next.favorites.world_id = null;
          working.set(cmd.world_id, next);
          parsed.push(cmd);
          results.push(next);
        }
      } catch (err) {
        throw new DispatchError(err instanceof Error ? err.message : String(err), err);
      }

      const at = now();
      try {
        await db.transaction('rw', db.allTables, async () => {
          const lastSeq = new Map<string, number>();
          for (const [scope, after] of working) {
            const before = scopeState(scope) ?? emptyWorldDecisions();
            await writeScopeDiff(db, scope, before, after);
          }
          for (const cmd of parsed) {
            const after = working.get(cmd.world_id)!;
            if (cmd.world_id !== GLOBAL_SCOPE && !after.world) continue; // deleted world: log removed with it
            const seq = await db.command_log.add({ world_id: cmd.world_id, at: cmd.at, name: cmd.name, command: cmd });
            lastSeq.set(cmd.world_id, seq);
          }
          for (const [scope, seq] of lastSeq) {
            await maybeCheckpoint(db, scope, seq, working.get(scope)!, at);
          }
        });
      } catch (err) {
        throw new DispatchError(
          `Couldn't save the change: ${err instanceof Error ? err.message : String(err)}`,
          err,
        );
      }

      const changes: ScopeChange[] = [...working].map(([scope, after]) => ({
        scope,
        before: scopeState(scope) ?? emptyWorldDecisions(),
        after,
      }));
      for (const [scope, after] of working) {
        if (scope === GLOBAL_SCOPE) global = after;
        else if (after.world) worlds.set(scope, after);
        else worlds.delete(scope);
      }
      opts.onCommitted?.({ scopes: [...working.keys()], commands: parsed, changes });
      return results.map(cloneWorldDecisions);
    });
  }

  async function dispatch(command: unknown): Promise<WorldDecisions> {
    const [result] = await dispatchMany([command]);
    return result;
  }

  /**
   * Replace every world and the global favorites in one transaction (import, re-run
   * migration). Clears the command log and checkpoints, then writes a base checkpoint per
   * scope. `app_meta` is kept.
   */
  function replaceAll(next: LoadedDecisions, extra?: () => Promise<void>): Promise<LoadedDecisions> {
    return serial(async () => {
      const at = now();
      await db.transaction('rw', db.allTables, async () => {
        await clearDecisionTables(db, true);
        for (const d of next.worlds) {
          const clean = { ...cloneWorldDecisions(d), command_log: [] };
          await writeWorldFull(db, clean);
          await writeCheckpoint(db, clean.world!.id, 0, clean, at);
        }
        const g = emptyGlobalScope();
        g.favorites = { ...next.favorites, world_id: null };
        await writeScopeDiff(db, GLOBAL_SCOPE, emptyGlobalScope(), g);
        await writeCheckpoint(db, GLOBAL_SCOPE, 0, g, at);
        if (extra) await extra();
      });
      const result = await loadAll();
      opts.onCommitted?.({ scopes: ['*'], commands: [] });
      return result;
    });
  }

  /** Delete every decisions row, `app_meta` included (the next boot migrates again). */
  function clearAll(): Promise<void> {
    return serial(async () => {
      await db.transaction('rw', db.allTables, () => clearDecisionTables(db, false));
      worlds.clear();
      global = emptyGlobalScope();
      opts.onCommitted?.({ scopes: ['*'], commands: [] });
    });
  }

  /** Wait for queued writes to settle. */
  function idle(): Promise<void> {
    return chain.then(() => undefined);
  }

  return {
    db,
    loadAll,
    loadWorld,
    dispatch,
    dispatchMany,
    replaceAll,
    clearAll,
    idle,
    /** Current in-memory state (deep copies). */
    current: snapshot,
    /** One world's current in-memory state (a deep copy), or null. */
    currentWorld(id: string): WorldDecisions | null {
      const d = worlds.get(id);
      return d ? cloneWorldDecisions(d) : null;
    },
    get loaded() {
      return loaded;
    },
  };
}

