// Step 6 §5 (world linking, and unlinking) and §4 (remembered save files).
//
// An import never changes decisions, apart from creating a world for a save or linking an
// existing world to it. This module builds exactly those commands and checks them first, so the
// UI can't link one save to two worlds or move a linked world to another save.
import {
  createEmptyWorld,
  SAVE_SOURCE_KEY_PREFIX,
  saveSourceFromRow,
  saveSourceKey,
  type CommandEnvelope,
  type SaveSource,
  type World,
  type WorldDecisions,
} from '@satisfactories/model';
import type { DecisionsDb } from './db';
import type { LoadedDecisions } from './repository';

/** Builds a command envelope (the dispatcher's `envelope`). */
export type EnvelopeFn = (name: CommandEnvelope['name'], worldId: string, payload: unknown) => CommandEnvelope;

/** The world linked to `saveIdentifier`, if any. */
export function worldForSave(loaded: LoadedDecisions, saveIdentifier: string): WorldDecisions | undefined {
  return loaded.worlds.find((d) => d.world?.save_identifier === saveIdentifier);
}

/** World id → linked save identifier, for every linked world. */
export function saveLinks(loaded: LoadedDecisions): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of loaded.worlds) {
    if (d.world?.save_identifier) out[d.world.id] = d.world.save_identifier;
  }
  return out;
}

export type LinkPlanError =
  /** Another world is already linked to this save. */
  | { code: 'save_already_linked'; worldId: string }
  /** The chosen world is linked to a different save. */
  | { code: 'world_linked_elsewhere'; saveIdentifier: string }
  | { code: 'world_not_found' };

export type LinkPlan =
  | { ok: true; worldId: string; commands: CommandEnvelope[]; manualWorld: World | null }
  | { ok: false; error: LinkPlanError };

export type NewWorldFromSave = {
  saveIdentifier: string;
  /** The header's `sessionName`. */
  name: string;
  /** `report.reference.datasetId`, when the import produced a report. */
  referenceDatasetId: string | null;
};

/**
 * "Create new world": `createWorld` (origin `save`) + an empty manual world + `linkSave`, for
 * one `dispatchMany` (one transaction). The empty manual world is what the app's Worlds list and
 * planner read, so the new world shows up and works like any other; it has no factories.
 */
export function planNewWorldFromSave(loaded: LoadedDecisions, envelope: EnvelopeFn, input: NewWorldFromSave): LinkPlan {
  const existing = worldForSave(loaded, input.saveIdentifier);
  if (existing?.world) return { ok: false, error: { code: 'save_already_linked', worldId: existing.world.id } };
  const name = input.name.trim() || 'Imported save';
  const manualWorld = createEmptyWorld(name);
  const id = manualWorld.id;
  const create = envelope('createWorld', id, { name, origin: 'save', reference_dataset_id: input.referenceDatasetId });
  return {
    ok: true,
    worldId: id,
    manualWorld,
    commands: [
      { ...create, at: manualWorld.createdAt },
      envelope('legacyMutation', id, { description: 'create world from save', before_hash: 'none', after: manualWorld }),
      envelope('linkSave', id, { save_identifier: input.saveIdentifier }),
    ],
  };
}

/**
 * "Link to existing world": one `linkSave`. Refused when the save is already linked (to this or
 * another world) or the world is linked to a different save; nothing else in the world changes.
 */
export function planLinkExistingWorld(
  loaded: LoadedDecisions,
  envelope: EnvelopeFn,
  worldId: string,
  saveIdentifier: string,
): LinkPlan {
  const target = loaded.worlds.find((d) => d.world?.id === worldId);
  if (!target?.world) return { ok: false, error: { code: 'world_not_found' } };
  const existing = worldForSave(loaded, saveIdentifier);
  if (existing?.world) return { ok: false, error: { code: 'save_already_linked', worldId: existing.world.id } };
  if (target.world.save_identifier) {
    return { ok: false, error: { code: 'world_linked_elsewhere', saveIdentifier: target.world.save_identifier } };
  }
  return { ok: true, worldId, manualWorld: null, commands: [envelope('linkSave', worldId, { save_identifier: saveIdentifier })] };
}

/** Worlds a save can be linked to: the ones with no save yet. */
export function linkableWorlds(loaded: LoadedDecisions): WorldDecisions[] {
  return loaded.worlds.filter((d) => d.world && !d.world.save_identifier);
}

/**
 * "Unlink from save": one `unlinkSave`, which clears the world's `save_identifier` and nothing
 * else. Factories, plans and the manual world stay; the save's snapshot stays on disk (it's keyed
 * by save, not world), so linking the same save again later needs no re-import. The next import of
 * that save asks "Create new world" or "Link to existing world" again.
 */
export function planUnlinkSave(loaded: LoadedDecisions, envelope: EnvelopeFn, worldId: string): UnlinkPlan {
  const target = loaded.worlds.find((d) => d.world?.id === worldId);
  if (!target?.world) return { ok: false, error: { code: 'world_not_found' } };
  const save = target.world.save_identifier;
  if (!save) return { ok: false, error: { code: 'world_not_linked' } };
  return {
    ok: true,
    worldId,
    saveIdentifier: save,
    commands: [envelope('unlinkSave', worldId, { save_identifier: save })],
  };
}

export type UnlinkPlanError = { code: 'world_not_found' } | { code: 'world_not_linked' };

export type UnlinkPlan =
  | { ok: true; worldId: string; saveIdentifier: string; commands: CommandEnvelope[] }
  | { ok: false; error: UnlinkPlanError };

// ---------------------------------------------------------------------------
// Remembered save files (§4, §6): app bookkeeping in `app_meta`, one row per save identifier.
// The row shape and key live in the model (`SaveSourceSchema`, `saveSourceKey`). Not a decision
// and not exported. `readAppMeta` ignores these keys.

export type { SaveSource };

function metaTable(db: DecisionsDb) {
  return db.app_meta;
}

export async function readSaveSource(db: DecisionsDb, saveIdentifier: string): Promise<SaveSource | null> {
  return saveSourceFromRow(await metaTable(db).get(saveSourceKey(saveIdentifier)));
}

/** Every remembered save, keyed by save identifier. */
export async function listSaveSources(db: DecisionsDb): Promise<Record<string, SaveSource>> {
  const rows = await metaTable(db).where('key').startsWith(SAVE_SOURCE_KEY_PREFIX).toArray();
  const out: Record<string, SaveSource> = {};
  for (const row of rows) {
    const source = saveSourceFromRow(row);
    if (source) out[source.saveIdentifier] = source;
  }
  return out;
}

/**
 * Record an import of `saveIdentifier`. Fields left out keep their stored value, so an
 * `unchanged` import or a file without a handle doesn't drop what an earlier pick remembered.
 */
export async function recordSaveSource(
  db: DecisionsDb,
  update: Pick<SaveSource, 'saveIdentifier' | 'saveName' | 'sessionName' | 'lastCheckedAt'> &
    Partial<Pick<SaveSource, 'fileName' | 'handle' | 'lastImportAt'>>,
): Promise<SaveSource> {
  return db.transaction('rw', metaTable(db), async () => {
    const before = await readSaveSource(db, update.saveIdentifier);
    const next: SaveSource = {
      saveIdentifier: update.saveIdentifier,
      fileName: update.fileName ?? before?.fileName ?? null,
      handle: update.handle ?? before?.handle ?? null,
      saveName: update.saveName,
      sessionName: update.sessionName,
      lastImportAt: update.lastImportAt ?? before?.lastImportAt ?? null,
      lastCheckedAt: update.lastCheckedAt,
    };
    await metaTable(db).put({ key: saveSourceKey(update.saveIdentifier), value: next });
    return next;
  });
}
