import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { World } from '@satisfactories/model';
import { createDispatcher, COALESCE_WINDOW_MS, COALESCE_MAX_WAIT_MS } from './coalesce';
import { createRepository } from './repository';
import { runFirstBootMigration, V10_STORAGE_KEY } from './migrate';
import { cmd, freshDb, loadV10, memoryStorage, v10Envelope } from './test/helpers';

async function setup() {
  const db = freshDb();
  await runFirstBootMigration({
    db,
    storage: memoryStorage({ [V10_STORAGE_KEY]: JSON.stringify(v10Envelope()) }),
    loadV10,
  });
  const repo = createRepository({ db });
  const loaded = await repo.loadAll();
  const world = loaded.worlds[0].manual_world!.data as World;
  return { db, repo, worldId: world.id, world };
}

function withPin(world: World, x: number): World {
  const next = structuredClone(world);
  next.factories[0].x = x;
  return next;
}

describe('legacyMutation coalescing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('turns edits within the window into one command', async () => {
    const { db, repo, worldId, world } = await setup();
    const dispatcher = createDispatcher({ repo });
    let prev = world;
    for (let i = 1; i <= 10; i += 1) {
      const next = withPin(prev, i);
      dispatcher.legacy(worldId, prev, next, 'move pin');
      prev = next;
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(await db.command_log.count()).toBe(0);
    await vi.advanceTimersByTimeAsync(COALESCE_WINDOW_MS);
    await dispatcher.flushAll();
    const log = await db.command_log.toArray();
    expect(log).toHaveLength(1);
    expect(log[0].command.payload).toMatchObject({ description: 'move pin' });
    expect((await db.manual_world.get(worldId))?.data).toEqual(prev);
    expect((await db.factory.get([worldId, world.factories[0].id]))?.legacy_pin_percent?.x).toBe(10);
  });

  it('edits further apart than the window are separate commands', async () => {
    const { db, repo, worldId, world } = await setup();
    const dispatcher = createDispatcher({ repo });
    const a = withPin(world, 1);
    dispatcher.legacy(worldId, world, a, 'edit');
    await vi.advanceTimersByTimeAsync(COALESCE_WINDOW_MS + 10);
    dispatcher.legacy(worldId, a, withPin(a, 2), 'edit');
    await vi.advanceTimersByTimeAsync(COALESCE_WINDOW_MS + 10);
    await dispatcher.flushAll();
    expect(await db.command_log.count()).toBe(2);
  });

  it('a long run of edits still saves after the max wait', async () => {
    const { db, repo, worldId, world } = await setup();
    const dispatcher = createDispatcher({ repo });
    let prev = world;
    for (let t = 0; t < COALESCE_MAX_WAIT_MS + 1000; t += 200) {
      const next = withPin(prev, t);
      dispatcher.legacy(worldId, prev, next, 'drag');
      prev = next;
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(await db.command_log.count()).toBeGreaterThanOrEqual(1);
    await dispatcher.flushAll();
  });

  it('flushes a pending edit before another command for the same world', async () => {
    const { db, repo, worldId, world } = await setup();
    const dispatcher = createDispatcher({ repo });
    dispatcher.legacy(worldId, world, withPin(world, 7), 'move pin');
    await dispatcher.dispatch(cmd('renameWorld', worldId, { name: 'After pin' }));
    const names = (await db.command_log.orderBy('seq').toArray()).map((c) => c.name);
    expect(names).toEqual(['legacyMutation', 'renameWorld']);
    expect(dispatcher.hasPending()).toBe(false);
  });

  it('reports a failed background flush', async () => {
    const { db, repo, worldId, world } = await setup();
    const errors: unknown[] = [];
    const dispatcher = createDispatcher({ repo, onError: (e) => errors.push(e) });
    db.command_log.hook('creating', () => {
      throw new Error('boom');
    });
    dispatcher.legacy(worldId, world, withPin(world, 3), 'move pin');
    await vi.advanceTimersByTimeAsync(COALESCE_WINDOW_MS + 10);
    await repo.idle();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(errors).toHaveLength(1);
    expect(await db.command_log.count()).toBe(0);
  });

  it('discardPending(ids) drops only those worlds', async () => {
    const { db, repo, worldId, world } = await setup();
    const dispatched: string[] = [];
    const dispatcher = createDispatcher({
      repo: {
        dispatch: (c) => repo.dispatch(c),
        dispatchMany: (cs) => {
          dispatched.push(...cs.map((c: { world_id: string }) => c.world_id));
          return repo.dispatchMany(cs);
        },
      },
    });
    const other = { ...structuredClone(world), id: 'other-world' };
    dispatcher.legacy(worldId, world, withPin(world, 3));
    dispatcher.legacy('other-world', other, withPin(other, 4));
    dispatcher.discardPending(['other-world']);
    expect(dispatcher.hasPending()).toBe(true);
    await dispatcher.flushAll();
    expect(dispatcher.hasPending()).toBe(false);
    expect(await db.command_log.where('world_id').equals('other-world').count()).toBe(0);
    expect(await db.command_log.where('world_id').equals(worldId).count()).toBe(1);
    expect(dispatched).toEqual([]);
  });
});
