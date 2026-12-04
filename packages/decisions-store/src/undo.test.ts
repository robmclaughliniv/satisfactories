import { describe, expect, it } from 'vitest';
import { emptyWorldDecisions, type CommandEnvelope, type World } from '@satisfactories/model';
import { createRepository, type CommittedInfo } from './repository';
import { createDispatcher } from './coalesce';
import { GLOBAL_SCOPE, ROW_TABLES } from './db';
import { runFirstBootMigration, V10_STORAGE_KEY } from './migrate';
import { cmd, freshDb, loadV10, memoryStorage, v10Envelope } from './test/helpers';
import { createUndoHistory, restorableHash, undoLabel, UNDO_BARRIER_COMMANDS, type UndoHistory } from './undo';

async function setup(opts: { maxSteps?: number; maxChars?: number } = {}) {
  const db = freshDb();
  await runFirstBootMigration({
    db,
    storage: memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(v10Envelope()) }),
    loadV10,
  });
  let history: UndoHistory | null = null;
  const commits: CommittedInfo[] = [];
  const repo = createRepository({
    db,
    onCommitted: (info) => {
      commits.push(info);
      history?.record(info);
    },
  });
  history = createUndoHistory(opts);
  const loaded = await repo.loadAll();
  const dispatcher = createDispatcher({ repo, windowMs: 5, maxWaitMs: 50 });
  const worldId = loaded.worlds[0].world!.id;
  const world = loaded.worlds[0].manual_world!.data as World;
  const deps = { currentWorld: repo.currentWorld, dispatch: dispatcher.dispatch, envelope: dispatcher.envelope };
  return { db, repo, history, dispatcher, deps, worldId, world, commits };
}

function confirmLine(worldId: string, factoryId: string, n: number): CommandEnvelope {
  return cmd('confirmLine', worldId, {
    id: `ln_${n}`,
    factory_id: factoryId,
    suggestion_fingerprint: `fp_${n}`,
    name: `Line ${n}`,
    section_label: 'Smelting',
    member_keys: [`m_${n}_a`, `m_${n}_b`],
    signature: { recipe_short: 'IronIngot', input_endpoints: [], output_endpoints: [] },
    notes: '',
  });
}

function renamed(world: World, name: string): World {
  const next = structuredClone(world);
  next.factories[0].name = name;
  return next;
}

describe('undo history', () => {
  it('undoes and redoes an "Accept all" batch as one step', async () => {
    const { repo, history, dispatcher, deps, worldId, world } = await setup();
    const fid = world.factories[0].id;
    await dispatcher.dispatchMany([1, 2, 3].map((n) => confirmLine(worldId, fid, n)));
    expect(repo.currentWorld(worldId)!.lines).toHaveLength(3);
    expect(history.state(worldId)).toMatchObject({ canUndo: true, undoLabel: 'Accept 3 lines', canRedo: false });

    const undone = await history.undo(worldId, deps);
    expect(undone).toMatchObject({ ok: true, label: 'Accept 3 lines', direction: 'undo' });
    expect(repo.currentWorld(worldId)!.lines).toHaveLength(0);
    expect(history.state(worldId)).toMatchObject({ canUndo: false, canRedo: true, redoLabel: 'Accept 3 lines' });

    const redone = await history.redo(worldId, deps);
    expect(redone).toMatchObject({ ok: true, direction: 'redo' });
    expect(repo.currentWorld(worldId)!.lines.map((l) => l.id)).toEqual(['ln_1', 'ln_2', 'ln_3']);
    expect(history.state(worldId)).toMatchObject({ canUndo: true, canRedo: false });
  });

  it('walks back through several steps, including coalesced manual edits, and forward again', async () => {
    const { repo, history, dispatcher, deps, worldId, world } = await setup();
    const fid = world.factories[0].id;
    const original = world.factories[0].name;
    dispatcher.legacy(worldId, world, renamed(world, 'A'));
    dispatcher.legacy(worldId, world, renamed(world, 'AB')); // same run: one step
    await dispatcher.flushAll();
    await dispatcher.dispatch(confirmLine(worldId, fid, 1));
    await dispatcher.dispatch(cmd('renameWorld', worldId, { name: 'Renamed world' }));
    expect(history.state(worldId).undoCount).toBe(3);

    const manual = () => (repo.currentWorld(worldId)!.manual_world!.data as World).factories[0].name;
    expect((await history.undo(worldId, deps)).ok).toBe(true);
    expect(repo.currentWorld(worldId)!.world!.name).not.toBe('Renamed world');
    expect((await history.undo(worldId, deps)).ok).toBe(true);
    expect(repo.currentWorld(worldId)!.lines).toHaveLength(0);
    expect(manual()).toBe('AB');
    expect((await history.undo(worldId, deps)).ok).toBe(true);
    expect(manual()).toBe(original);
    expect(repo.currentWorld(worldId)!.factories.find((f) => f.id === fid)!.name).toBe(original);
    expect(history.state(worldId)).toMatchObject({ canUndo: false, redoCount: 3 });

    for (let i = 0; i < 3; i++) expect((await history.redo(worldId, deps)).ok).toBe(true);
    expect(manual()).toBe('AB');
    expect(repo.currentWorld(worldId)!.lines).toHaveLength(1);
    expect(repo.currentWorld(worldId)!.world!.name).toBe('Renamed world');
  });

  it('survives a reload: what undo wrote is what Dexie has', async () => {
    const { db, history, dispatcher, deps, worldId, world } = await setup();
    await dispatcher.dispatch(confirmLine(worldId, world.factories[0].id, 1));
    await history.undo(worldId, deps);
    const again = await createRepository({ db }).loadAll();
    expect(again.worlds[0].lines).toHaveLength(0);
    const logged = await db.command_log.where('world_id').equals(worldId).toArray();
    expect(logged.map((r) => r.name)).toEqual(['confirmLine', 'revertWorld']);
  });

  it('a new change clears redo', async () => {
    const { history, dispatcher, deps, worldId, world } = await setup();
    await dispatcher.dispatch(confirmLine(worldId, world.factories[0].id, 1));
    await history.undo(worldId, deps);
    expect(history.state(worldId).canRedo).toBe(true);
    await dispatcher.dispatch(cmd('renameWorld', worldId, { name: 'Other' }));
    expect(history.state(worldId)).toMatchObject({ canRedo: false, undoCount: 1, undoLabel: 'Rename world' });
  });

  it('keeps drafts and favorites: saving a draft is not a step and does not block undo', async () => {
    const { repo, history, dispatcher, deps, worldId, world } = await setup();
    await dispatcher.dispatch(confirmLine(worldId, world.factories[0].id, 1));
    await dispatcher.dispatch(cmd('saveDraft', worldId, { id: 'dr1', name: 'Keep me' }));
    await dispatcher.dispatch(cmd('toggleFavoriteItem', GLOBAL_SCOPE, { item: 'Iron Ore' }));
    expect(history.state(worldId).undoCount).toBe(1);
    expect((await history.undo(worldId, deps)).ok).toBe(true);
    const d = repo.currentWorld(worldId)!;
    expect(d.lines).toHaveLength(0);
    expect(d.drafts.map((x) => x.id)).toEqual(['dr1']);
  });

  it('restoring a draft can be undone', async () => {
    const { repo, history, dispatcher, deps, worldId, world } = await setup();
    await dispatcher.dispatch(cmd('saveDraft', worldId, { id: 'dr1', name: 'Empty' }));
    await dispatcher.dispatch(confirmLine(worldId, world.factories[0].id, 1));
    await dispatcher.dispatch(cmd('restoreDraft', worldId, { draft_id: 'dr1' }));
    expect(repo.currentWorld(worldId)!.lines).toHaveLength(0);
    expect(history.state(worldId).undoLabel).toBe('Restore draft');
    await history.undo(worldId, deps);
    expect(repo.currentWorld(worldId)!.lines).toHaveLength(1);
  });

  it('clears the world on a barrier command and everything on import', async () => {
    const { repo, history, dispatcher, worldId, world } = await setup();
    await dispatcher.dispatch(confirmLine(worldId, world.factories[0].id, 1));
    await dispatcher.dispatch(cmd('linkSave', worldId, { save_identifier: 'save:x' }));
    expect(history.state(worldId).canUndo).toBe(false);
    await dispatcher.dispatch(confirmLine(worldId, world.factories[0].id, 2));
    expect(history.state(worldId).canUndo).toBe(true);
    await repo.replaceAll(repo.current());
    expect(history.state(worldId).canUndo).toBe(false);
  });

  it('refuses and clears when the world no longer matches (another tab, a missed write)', async () => {
    const { db, repo, history, dispatcher, deps, worldId, world } = await setup();
    await dispatcher.dispatch(confirmLine(worldId, world.factories[0].id, 1));
    // A second repository on the same DB (another tab) changes the world; this tab's
    // memory is stale, so the check runs against a state this history never saw.
    const other = createRepository({ db });
    await other.loadAll();
    await other.dispatch(cmd('renameWorld', worldId, { name: 'From the other tab' }));
    await repo.loadWorld(worldId);
    const r = await history.undo(worldId, deps);
    expect(r).toMatchObject({ ok: false, reason: 'changed', label: 'Confirm line' });
    expect(history.state(worldId).canUndo).toBe(false);
    expect(repo.currentWorld(worldId)!.lines).toHaveLength(1);
  });

  it('a failed write keeps the step', async () => {
    const { db, history, dispatcher, deps, worldId, world } = await setup();
    await dispatcher.dispatch(confirmLine(worldId, world.factories[0].id, 1));
    db.command_log.hook('creating', () => {
      throw new Error('quota exceeded');
    });
    const r = await history.undo(worldId, deps);
    expect(r).toMatchObject({ ok: false, reason: 'failed' });
    expect(history.state(worldId)).toMatchObject({ canUndo: true, canRedo: false });
  });

  it('caps the number of steps and the memory held', async () => {
    const { history, dispatcher, deps, worldId } = await setup({ maxSteps: 3 });
    for (let i = 0; i < 5; i++) await dispatcher.dispatch(cmd('renameWorld', worldId, { name: `N${i}` }));
    expect(history.state(worldId).undoCount).toBe(3);
    for (let i = 0; i < 3; i++) expect((await history.undo(worldId, deps)).ok).toBe(true);
    expect(history.state(worldId).canUndo).toBe(false);

    const small = await setup({ maxChars: 1 });
    for (let i = 0; i < 3; i++) await small.dispatcher.dispatch(cmd('renameWorld', small.worldId, { name: `N${i}` }));
    // Over the budget, but the newest step always stays.
    expect(small.history.state(small.worldId).undoCount).toBe(1);
  });

  it('ignores concurrent presses while a step is in flight', async () => {
    const { history, dispatcher, deps, worldId, world } = await setup();
    await dispatcher.dispatch(confirmLine(worldId, world.factories[0].id, 1));
    await dispatcher.dispatch(confirmLine(worldId, world.factories[0].id, 2));
    const [a, b] = await Promise.all([history.undo(worldId, deps), history.undo(worldId, deps)]);
    expect(a.ok).toBe(true);
    expect(b).toEqual({ ok: false, reason: 'busy' });
    expect(history.state(worldId).undoCount).toBe(1);
  });

  it('notifies subscribers', async () => {
    const { history, dispatcher, worldId } = await setup();
    let calls = 0;
    const off = history.subscribe(() => calls++);
    await dispatcher.dispatch(cmd('renameWorld', worldId, { name: 'X' }));
    expect(calls).toBe(1);
    off();
  });
});

describe('undo labels and guards', () => {
  it('labels batches', () => {
    const w = 'w';
    expect(undoLabel([confirmLine(w, 'f', 1)])).toBe('Confirm line');
    expect(undoLabel([confirmLine(w, 'f', 1), confirmLine(w, 'f', 2)])).toBe('Accept 2 lines');
    expect(undoLabel([cmd('legacyMutation', w, {}), cmd('drawFactoryShape', w, {})])).toBe('Draw factory outline');
    expect(undoLabel([cmd('legacyMutation', w, {})])).toBe('Edit');
  });

  it('hashes ignore key order and the world timestamp', () => {
    const a = emptyWorldDecisions();
    a.world = { id: 'w', name: 'n', save_identifier: null, reference_dataset_id: null, origin: 'manual', created_at: 'c', updated_at: 'u1' };
    const b = emptyWorldDecisions();
    b.world = { updated_at: 'u2', created_at: 'c', origin: 'manual', reference_dataset_id: null, save_identifier: null, name: 'n', id: 'w' };
    expect(restorableHash(a)).toBe(restorableHash(b));
    b.world.name = 'm';
    expect(restorableHash(a)).not.toBe(restorableHash(b));
  });

  it('every array table of WorldDecisions is written by the repository (5.1b: add new tables to ROW_TABLES)', () => {
    const arrays = Object.entries(emptyWorldDecisions())
      .filter(([, v]) => Array.isArray(v))
      .map(([k]) => k)
      .filter((k) => k !== 'command_log')
      .sort();
    expect(ROW_TABLES.map(([field]) => field).sort()).toEqual(arrays);
  });

  it('save link changes are barriers', () => {
    expect([...UNDO_BARRIER_COMMANDS].sort()).toEqual(['createWorld', 'deleteWorld', 'linkSave', 'unlinkSave']);
  });
});
