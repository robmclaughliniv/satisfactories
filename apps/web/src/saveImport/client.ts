// Which `importSave` the UI calls. Track 1c ships only the simulated one; Track 2 adds the real
// snapshot-store client here and keeps the mock reachable with `?mockImport=<scenario>`.
import type { ImportSave, SaveHeader } from '@satisfactories/model';
import { mockImportAllowed, mockScenario } from './feature';
import { createMockImportSave, type MockStorePort } from './mockImportSave';

export type ImportClient = {
  importSave: ImportSave;
  /** True while imports are simulated (the UI says so). */
  simulated: boolean;
};

const MOCK_SIZE = { buildables: 800, edges: 1_200, foundationTiles: 300, components: 400, resourceNodes: 40, unknownObjects: 6 };

/** The mock's view of the real snapshot store, loaded on first use. */
const storePort: MockStorePort = {
  async currentHash(saveIdentifier) {
    const { getSnapshotStore } = await import('../snapshot/store');
    const store = getSnapshotStore();
    if (!(await store.listWorlds()).some((w) => w.saveIdentifier === saveIdentifier)) return null;
    await store.open(saveIdentifier);
    const cur = await store.getCurrentSnapshot();
    return cur ? { snapshotId: cur.id, hash: cur.save_data_hash } : null;
  },
  async write(header: SaveHeader, fileSize: number) {
    const [{ getSnapshotStore, publishStatus }, { generateSyntheticSnapshot }] = await Promise.all([
      import('../snapshot/store'),
      import('@satisfactories/snapshot-store'),
    ]);
    const store = getSnapshotStore();
    const seed = parseInt(header.saveDataHash.slice(0, 6), 16);
    const generation = Math.floor(Date.now() / 1000) % 1_000_000;
    const { snapshot, tables } = generateSyntheticSnapshot({ saveIdentifier: header.saveIdentifier, size: MOCK_SIZE, seed, generation });
    const now = new Date().toISOString();
    const input = {
      ...snapshot,
      imported_at: now,
      session_name: header.sessionName,
      save_name: header.saveName,
      header_version: header.headerVersion,
      save_version: header.saveVersion,
      build_version: String(header.buildVersion),
      save_data_hash: header.saveDataHash,
      file_size: fileSize,
      file_mtime: now,
      play_seconds: header.playDurationSeconds,
      save_datetime: header.saveDateTime,
      has_mods: header.isModdedSave,
    };
    const t0 = performance.now();
    try {
      await store.open(header.saveIdentifier);
      await store.writeSnapshot(input, tables);
    } finally {
      publishStatus(await store.status().catch(() => ({ locked: false, persistent: true })));
    }
    return { snapshotId: input.id, tables, writeMs: performance.now() - t0 };
  },
};

let client: ImportClient | null = null;

export function getImportClient(): ImportClient {
  // Second guard behind the hidden UI: the mock never runs against the deployed site's storage.
  if (!mockImportAllowed()) throw new Error('The simulated .sav import only runs on a local copy of the app.');
  client ??= {
    importSave: createMockImportSave({ scenario: mockScenario() ?? 'auto', store: storePort }),
    simulated: true,
  };
  return client;
}
