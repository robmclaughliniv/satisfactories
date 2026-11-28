import { cloneWorldDecisions, type WorldDecisions } from '@satisfactories/model';
import type { CheckpointRow, DecisionsDb } from './db';

/** Take a checkpoint after this many logged commands in one scope (schema-design-step3 §4). */
export const CHECKPOINT_EVERY = 50;
/** Checkpoints kept per scope. Commands at or before the oldest kept checkpoint are pruned. */
export const CHECKPOINTS_KEPT = 2;

function forWorld(db: DecisionsDb, worldId: string) {
  return db.checkpoint.where('[world_id+seq]').between([worldId, -Infinity], [worldId, Infinity], true, true);
}

/** The newest checkpoint for a scope, or undefined. Call inside a transaction that includes `checkpoint`. */
export async function latestCheckpoint(db: DecisionsDb, worldId: string): Promise<CheckpointRow | undefined> {
  return forWorld(db, worldId).last();
}

/** Logged commands for a scope after `seq`. */
export function commandsAfter(db: DecisionsDb, worldId: string, seq: number) {
  return db.command_log.where('[world_id+seq]').between([worldId, seq], [worldId, Infinity], false, true);
}

function checkpointState(decisions: WorldDecisions): WorldDecisions {
  const copy = cloneWorldDecisions(decisions);
  copy.command_log = [];
  return copy;
}

/**
 * Write a checkpoint at `seq` (the last command it includes; 0 = a base state that no logged
 * command produced, written by the migration and by import).
 */
export async function writeCheckpoint(
  db: DecisionsDb,
  worldId: string,
  seq: number,
  decisions: WorldDecisions,
  at: string,
): Promise<void> {
  await db.checkpoint.add({ world_id: worldId, seq, created_at: at, decisions: checkpointState(decisions) });
}

/**
 * Called after commands were appended for `worldId`, inside the same transaction. When
 * `CHECKPOINT_EVERY` commands have been logged since the newest checkpoint, store the
 * current state as a new checkpoint and prune.
 */
export async function maybeCheckpoint(
  db: DecisionsDb,
  worldId: string,
  lastSeq: number,
  decisions: WorldDecisions,
  at: string,
): Promise<boolean> {
  const latest = await latestCheckpoint(db, worldId);
  const since = await commandsAfter(db, worldId, latest?.seq ?? -Infinity).count();
  if (since < CHECKPOINT_EVERY) return false;
  await writeCheckpoint(db, worldId, lastSeq, decisions, at);
  await prune(db, worldId);
  return true;
}

/** Keep the newest `CHECKPOINTS_KEPT` checkpoints and only the commands after the oldest kept one. */
export async function prune(db: DecisionsDb, worldId: string): Promise<void> {
  const all = await forWorld(db, worldId).toArray();
  if (all.length <= CHECKPOINTS_KEPT) return;
  const drop = all.slice(0, all.length - CHECKPOINTS_KEPT);
  const oldestKept = all[all.length - CHECKPOINTS_KEPT];
  await db.checkpoint.bulkDelete(drop.map((c) => c.id!));
  await db.command_log
    .where('[world_id+seq]')
    .between([worldId, -Infinity], [worldId, oldestKept.seq], true, true)
    .delete();
}
