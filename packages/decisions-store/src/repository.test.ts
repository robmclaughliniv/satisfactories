import { describe, expect, it } from 'vitest';
import type { World } from '@satisfactories/model';
import { createRepository, DispatchError } from './repository';
import { GLOBAL_SCOPE } from './db';
import { runFirstBootMigration, V10_STORAGE_KEY } from './migrate';
import { cmd, freshDb, loadV10, memoryStorage, v10Envelope } from './test/helpers';
import { hashWorld } from './coalesce';
import { CHECKPOINT_EVERY } from './checkpoints';

async function migratedRepo() {
  const db = freshDb();
  const env = v10Envelope();
  await runFirstBootMigration({ db, storage: memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(env) }), loadV10 });
  const repo = createRepository({ db });
  const loaded = await repo.loadAll();
  return { db, repo, env, worldId: loaded.worlds[0].world!.id, world: loaded.worlds[0].manual_world!.data as World };
}

function renamed(world: World, factoryIndex: number, name: string): World {
  const next = structuredClone(world);
  next.factories[factoryIndex].name = name;
  return next;
}

describe('repository.dispatch', () => {
  it('writes the changed rows and appends to command_log in one transaction', async () => {
    const { db, repo, worldId, world } = await migratedRepo();
    const after = renamed(world, 0, 'Renamed hub');
    const d = await repo.dispatch(
      cmd('legacyMutation', worldId, { description: 'rename', before_hash: hashWorld(world), after }),
    );
    expect(d.manual_world?.data).toEqual(after);
    expect(d.factories.find((f) => f.id === world.factories[0].id)?.name).toBe('Renamed hub');
    expect(await db.command_log.count()).toBe(1);
    const row = await db.factory.get([worldId, world.factories[0].id]);
    expect(row?.name).toBe('Renamed hub');
    expect((await db.manual_world.get(worldId))?.data).toEqual(after);

    // A fresh load sees the same thing.
    const again = await createRepository({ db }).loadAll();
    expect(again.worlds[0].manual_world?.data).toEqual(after);
  });

  it('rolls back on a failed transaction: nothing written, memory unchanged', async () => {
    const { db, repo, worldId, world } = await migratedRepo();
    const before = repo.current();
    db.command_log.hook('creating', () => {
      throw new Error('quota exceeded');
    });
    const after = renamed(world, 0, 'Should not stick');
    await expect(
      repo.dispatch(cmd('legacyMutation', worldId, { description: 'rename', before_hash: 'x', after })),
    ).rejects.toBeInstanceOf(DispatchError);
    expect(repo.current()).toEqual(before);
    expect((await db.factory.get([worldId, world.factories[0].id]))?.name).toBe(world.factories[0].name);
    expect((await db.manual_world.get(worldId))?.data).toEqual(world);
    expect(await db.command_log.count()).toBe(0);
  });

  it('rejects an invalid command without writing', async () => {
    const { db, repo, worldId } = await migratedRepo();
    await expect(repo.dispatch(cmd('renameWorld', worldId, { name: 42 }))).rejects.toBeInstanceOf(DispatchError);
    await expect(repo.dispatch(cmd('renameWorld', GLOBAL_SCOPE, { name: 'x' }))).rejects.toThrow(/global scope/);
    expect(await db.command_log.count()).toBe(0);
  });

  it('dispatchMany is all-or-nothing', async () => {
    const { db, repo, worldId } = await migratedRepo();
    await expect(
      repo.dispatchMany([cmd('renameWorld', worldId, { name: 'Good' }), cmd('renameWorld', 'no-such-world', { name: 'Bad' })]),
    ).rejects.toBeInstanceOf(DispatchError);
    expect((await db.world.get(worldId))?.name).not.toBe('Good');
    expect(await db.command_log.count()).toBe(0);
  });

  it('keeps app-wide favorites in the global scope', async () => {
    const { db, repo } = await migratedRepo();
    await repo.dispatch(cmd('toggleFavoriteItem', GLOBAL_SCOPE, { item: 'Copper Ore' }));
    await repo.dispatch(cmd('toggleFavoriteItem', GLOBAL_SCOPE, { item: 'Iron Ore' }));
    expect(repo.current().favorites).toEqual({ world_id: null, items: ['Copper Ore'], factories: expect.any(Array) });
    expect((await db.favorites.get(GLOBAL_SCOPE))?.items).toEqual(['Copper Ore']);
    expect((await createRepository({ db }).loadAll()).favorites.items).toEqual(['Copper Ore']);
  });

  it('creates, renames and deletes worlds; delete removes its log and checkpoints', async () => {
    const { db, repo, world } = await migratedRepo();
    const blank = { ...structuredClone(world), id: 'w-new', name: 'New Save 2', factories: [] };
    await repo.dispatchMany([
      cmd('createWorld', 'w-new', { name: 'New Save 2', origin: 'manual', reference_dataset_id: null }),
      cmd('legacyMutation', 'w-new', { description: 'create', before_hash: 'none', after: blank }),
    ]);
    await repo.dispatch(cmd('renameWorld', 'w-new', { name: 'Renamed' }));
    expect(repo.current().worlds.map((w) => w.world?.name)).toContain('Renamed');
    expect(await db.command_log.where('world_id').equals('w-new').count()).toBe(3);
    await repo.dispatch(cmd('deleteWorld', 'w-new', {}));
    expect(repo.current().worlds).toHaveLength(1);
    expect(await db.world.get('w-new')).toBeUndefined();
    expect(await db.command_log.where('world_id').equals('w-new').count()).toBe(0);
    expect(await db.checkpoint.where('world_id').equals('w-new').count()).toBe(0);
  });
});

describe('checkpoints and pruning', () => {
  it(`checkpoints every ${CHECKPOINT_EVERY} commands and keeps the last 2`, async () => {
    const { db, repo, worldId } = await migratedRepo();
    for (let i = 0; i < 120; i += 1) {
      await repo.dispatch(cmd('renameWorld', worldId, { name: `Name ${i}` }));
    }
    const cps = await db.checkpoint.where('world_id').equals(worldId).sortBy('seq');
    expect(cps).toHaveLength(2);
    const [older, newer] = cps;
    expect(newer.seq - older.seq).toBe(CHECKPOINT_EVERY);
    expect(newer.decisions.world?.name).toBe('Name 99');
    // Only commands after the oldest kept checkpoint remain.
    const logged = await db.command_log.where('world_id').equals(worldId).toArray();
    expect(logged.every((c) => c.seq! > older.seq)).toBe(true);
    expect(logged).toHaveLength(120 - (older.seq - 0));
    // Replaying the commands after the newest checkpoint reaches the current state.
    expect(repo.current().worlds[0].world?.name).toBe('Name 119');
  });
});
