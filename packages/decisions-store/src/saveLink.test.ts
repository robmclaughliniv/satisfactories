import { describe, expect, it } from 'vitest';
import { appMetaFromRows } from '@satisfactories/model';
import { createDispatcher } from './coalesce';
import { exportAll, importFile } from './exportImport';
import { runFirstBootMigration, V10_STORAGE_KEY } from './migrate';
import { createRepository, type LoadedDecisions } from './repository';
import {
  linkableWorlds,
  listSaveSources,
  planLinkExistingWorld,
  planNewWorldFromSave,
  readSaveSource,
  recordSaveSource,
  saveLinks,
  worldForSave,
} from './saveLink';
import { readAppMeta } from './tables';
import { freshDb, loadV10, memoryStorage, v10Envelope } from './test/helpers';

const SAVE = 'Huq--U6-Kl6ROi2-s64IHg';
const OTHER_SAVE = 'N2waYk9hBeCDCcOYE6FNMQ';

async function setup() {
  const db = freshDb();
  await runFirstBootMigration({
    db,
    storage: memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(v10Envelope()) }),
    loadV10,
  });
  const repo = createRepository({ db });
  const loaded = await repo.loadAll();
  const dispatcher = createDispatcher({ repo });
  return { db, repo, dispatcher, loaded, manualId: loaded.worlds[0].world!.id };
}

/** Everything but the `world` row, per world: what an import must never touch. */
function withoutWorldRows(loaded: LoadedDecisions) {
  return loaded.worlds.map(({ world: _w, command_log: _c, ...rest }) => rest);
}

describe('planNewWorldFromSave', () => {
  it('creates a save-origin world with an empty manual world, linked in one transaction', async () => {
    const { repo, dispatcher, loaded, db } = await setup();
    const before = repo.current();
    const logBefore = await db.command_log.count();
    const plan = planNewWorldFromSave(loaded, dispatcher.envelope, {
      saveIdentifier: SAVE,
      name: '  L33 Andarr ',
      referenceDatasetId: 'greeny-1.2.5.0',
    });
    if (!plan.ok) throw new Error('expected a plan');
    expect(plan.commands.map((c) => c.name)).toEqual(['createWorld', 'legacyMutation', 'linkSave']);
    await dispatcher.dispatchMany(plan.commands);

    const after = repo.current();
    const created = worldForSave(after, SAVE)!;
    expect(created.world).toMatchObject({
      id: plan.worldId,
      name: 'L33 Andarr',
      origin: 'save',
      save_identifier: SAVE,
      reference_dataset_id: 'greeny-1.2.5.0',
    });
    expect(created.manual_world?.data).toEqual(plan.manualWorld);
    expect(created.factories).toEqual([]);
    expect(await db.command_log.count()).toBe(logBefore + 3);

    // The existing world is untouched, row for row.
    const old = after.worlds.find((d) => d.world!.id !== plan.worldId)!;
    expect(old).toEqual(before.worlds[0]);
    expect(after.favorites).toEqual(before.favorites);
  });

  it('refuses a save that is already linked', async () => {
    const { dispatcher, loaded, manualId, repo } = await setup();
    const link = planLinkExistingWorld(loaded, dispatcher.envelope, manualId, SAVE);
    if (!link.ok) throw new Error('expected a plan');
    await dispatcher.dispatchMany(link.commands);
    const plan = planNewWorldFromSave(repo.current(), dispatcher.envelope, { saveIdentifier: SAVE, name: 'x', referenceDatasetId: null });
    expect(plan).toEqual({ ok: false, error: { code: 'save_already_linked', worldId: manualId } });
  });

  it('falls back to a name when the session name is blank', async () => {
    const { dispatcher, loaded } = await setup();
    const plan = planNewWorldFromSave(loaded, dispatcher.envelope, { saveIdentifier: SAVE, name: '  ', referenceDatasetId: null });
    expect(plan.ok && plan.manualWorld?.name).toBe('Imported save');
  });
});

describe('planLinkExistingWorld', () => {
  it('sets save_identifier and nothing else', async () => {
    const { repo, dispatcher, loaded, manualId } = await setup();
    const before = repo.current();
    const plan = planLinkExistingWorld(loaded, dispatcher.envelope, manualId, SAVE);
    if (!plan.ok) throw new Error('expected a plan');
    expect(plan.commands.map((c) => c.name)).toEqual(['linkSave']);
    await dispatcher.dispatchMany(plan.commands);

    const after = repo.current();
    expect(withoutWorldRows(after)).toEqual(withoutWorldRows(before));
    const { save_identifier, updated_at, ...rest } = after.worlds[0].world!;
    const { save_identifier: s0, updated_at: _u0, ...rest0 } = before.worlds[0].world!;
    expect(s0).toBeNull();
    expect(save_identifier).toBe(SAVE);
    expect(updated_at).toBeTruthy();
    expect(rest).toEqual(rest0);
    expect(saveLinks(after)).toEqual({ [manualId]: SAVE });
    expect(linkableWorlds(after)).toEqual([]);
  });

  it('refuses a world linked to another save and an unknown world', async () => {
    const { dispatcher, loaded, manualId, repo } = await setup();
    const first = planLinkExistingWorld(loaded, dispatcher.envelope, manualId, SAVE);
    if (!first.ok) throw new Error('expected a plan');
    await dispatcher.dispatchMany(first.commands);
    expect(planLinkExistingWorld(repo.current(), dispatcher.envelope, manualId, OTHER_SAVE)).toEqual({
      ok: false,
      error: { code: 'world_linked_elsewhere', saveIdentifier: SAVE },
    });
    expect(planLinkExistingWorld(repo.current(), dispatcher.envelope, 'nope', OTHER_SAVE)).toEqual({
      ok: false,
      error: { code: 'world_not_found' },
    });
  });

  it('survives an export and import round trip', async () => {
    const { repo, dispatcher, loaded, manualId } = await setup();
    const plan = planLinkExistingWorld(loaded, dispatcher.envelope, manualId, SAVE);
    if (!plan.ok) throw new Error('expected a plan');
    await dispatcher.dispatchMany(plan.commands);
    const out = await exportAll({ repo, appVersion: 'test', recordExport: false });
    const db2 = freshDb();
    const repo2 = createRepository({ db: db2 });
    await repo2.loadAll();
    await importFile({ name: out.filename, bytes: out.bytes }, { repo: repo2, loadV10, confirm: () => true });
    expect(saveLinks(repo2.current())).toEqual({ [manualId]: SAVE });
  });
});

describe('save sources in app_meta', () => {
  it('records, merges and lists without disturbing readAppMeta', async () => {
    const { db } = await setup();
    const metaBefore = await readAppMeta(db);
    const handle = { kind: 'file', name: 'L33 Andarr_autosave_0.sav' };
    await recordSaveSource(db, {
      saveIdentifier: SAVE,
      saveName: 'L33 Andarr_autosave_0',
      sessionName: 'L33 Andarr',
      fileName: 'L33 Andarr_autosave_0.sav',
      handle,
      lastImportAt: '2026-11-29T01:00:00.000Z',
      lastCheckedAt: '2026-11-29T01:00:00.000Z',
    });
    // An unchanged re-import from <input type="file">: no handle, no new import time.
    const merged = await recordSaveSource(db, {
      saveIdentifier: SAVE,
      saveName: 'L33 Andarr_autosave_1',
      sessionName: 'L33 Andarr',
      lastCheckedAt: '2026-11-29T02:00:00.000Z',
    });
    expect(merged).toEqual({
      saveIdentifier: SAVE,
      fileName: 'L33 Andarr_autosave_0.sav',
      handle,
      saveName: 'L33 Andarr_autosave_1',
      sessionName: 'L33 Andarr',
      lastImportAt: '2026-11-29T01:00:00.000Z',
      lastCheckedAt: '2026-11-29T02:00:00.000Z',
    });
    expect(await readSaveSource(db, SAVE)).toEqual(merged);
    expect(await readSaveSource(db, OTHER_SAVE)).toBeNull();
    expect(Object.keys(await listSaveSources(db))).toEqual([SAVE]);
    expect(await readAppMeta(db)).toEqual(metaBefore);
    expect(appMetaFromRows(await db.app_meta.toArray())).toEqual(metaBefore);
  });

  it('stays out of exports', async () => {
    const { db, repo } = await setup();
    await recordSaveSource(db, { saveIdentifier: SAVE, saveName: 's', sessionName: 's', lastCheckedAt: '2026-11-29T02:00:00.000Z' });
    const out = await exportAll({ repo, appVersion: 'test', recordExport: false });
    const { gunzipSync } = await import('node:zlib');
    expect(gunzipSync(out.bytes).toString('utf8')).not.toContain('save_source:');
  });
});
