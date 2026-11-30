// Which `importSave` the UI calls: the snapshot store's real worker pipeline (Step 6 §3), or, on
// a local copy with `?mockImport=<scenario>`, the simulated one from Track 1c.
import type { ImportSave, SaveHeader } from '@satisfactories/model';
import { mockBuildables, mockFactories, mockScenario } from './feature';
import { createMockImportSave, type MockStorePort } from './mockImportSave';

/** Model's `ImportSave`, plus the file's `lastModified` for `snapshot.file_mtime` (the mock ignores it). */
export type ClientImportSave = (
  hint: Parameters<ImportSave>[0],
  buffer: ArrayBuffer,
  opts?: NonNullable<Parameters<ImportSave>[2]> & { fileMtime?: string },
) => ReturnType<ImportSave>;

export type ImportClient = {
  importSave: ClientImportSave;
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
    const { snapshot, tables } = generateSyntheticSnapshot({ saveIdentifier: header.saveIdentifier, size: { ...MOCK_SIZE, buildables: mockBuildables() ?? MOCK_SIZE.buildables }, seed, generation, factories: mockFactories() ?? undefined });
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

/** The real client: parse, map and write in the snapshot-store worker. */
const realImportSave: ClientImportSave = async (hint, buffer, opts = {}) => {
  const { getSnapshotStore, publishStatus } = await import('../snapshot/store');
  const store = getSnapshotStore();
  try {
    return await store.importSave(hint, buffer, opts);
  } finally {
    publishStatus(await store.status().catch(() => ({ locked: false, persistent: true })));
  }
};

let client: ImportClient | null = null;

export function getImportClient(): ImportClient {
  if (client) return client;
  // mockScenario() is null outside local hosts, so the deployed site always runs the real importer.
  const scenario = mockScenario();
  client = scenario
    ? { importSave: createMockImportSave({ scenario, store: storePort }), simulated: true }
    : { importSave: realImportSave, simulated: false };
  return client;
}
