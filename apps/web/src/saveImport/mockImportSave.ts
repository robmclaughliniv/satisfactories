// Step 6 Track 1c: a stand-in for the snapshot-store client's `importSave` (Track 2 wires the
// real worker pipeline). It doesn't parse anything: it fingerprints the bytes, makes up a header
// from that, and writes a small synthetic snapshot through the real snapshot store, so the
// unchanged check, the Snapshot tab and exports behave as they will with real imports.
//
// Outcomes (`?mockImport=<scenario>`, default `auto`):
// - auto: under 64 bytes → not a save; under 1 KB → truncated; same bytes as the world's
//   current snapshot → unchanged; otherwise imported.
// - imported / unchanged / failed / mods force that outcome (mods = imported with the mod flag).
//
// Save identifiers start with `mock-`, so they can't collide with a real save's world DB.
import {
  IMPORT_REPORT_VERSION,
  ImportResultSchema,
  type BuildableRow,
  type ImportProgress,
  type ImportReport,
  type ImportResult,
  type ImportSave,
  type ImportTimings,
  type SaveHeader,
  type SnapshotTables,
} from '@satisfactories/model';
import type { MockScenario } from './feature';

export const MOCK_SAVE_PREFIX = 'mock-';
const MOCK_DATASET_ID = 'greeny-1.2.5.0';

/** The part of the snapshot store the mock uses (the real store, lazily, in the app). */
export type MockStorePort = {
  currentHash(saveIdentifier: string): Promise<{ snapshotId: string; hash: string } | null>;
  write(header: SaveHeader, fileSize: number): Promise<{ snapshotId: string; tables: SnapshotTables; writeMs: number }>;
};

export type MockImportOptions = {
  scenario: MockScenario;
  store: MockStorePort | null;
  /** Pause per progress step, so the stages are visible. */
  stepMs?: number;
};

/** FNV-1a 32-bit over `bytes[from, to)` every `stride` bytes. */
function fnv(bytes: Uint8Array, from: number, to: number, stride: number, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = from; i < to; i += stride) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= to - from;
  return Math.imul(h, 0x01000193) >>> 0;
}

const hex = (n: number) => n.toString(16).padStart(8, '0');

/** Header made up from the bytes: the identifier from the first KB, the hash from the whole file. */
export function mockHeader(bytes: Uint8Array, scenario: MockScenario): SaveHeader {
  const id = hex(fnv(bytes, 0, Math.min(bytes.length, 1024), 1));
  const stride = Math.max(1, Math.floor(bytes.length / 65_536));
  const hash = hex(fnv(bytes, 0, bytes.length, stride)) + hex(fnv(bytes, 0, bytes.length, stride, 0x01000193));
  const sessionName = `Mock save ${id.slice(0, 4).toUpperCase()}`;
  const modded = scenario === 'mods';
  return {
    headerVersion: 14,
    saveVersion: 60,
    buildVersion: 520140,
    saveName: `${sessionName}_autosave_0`,
    mapName: 'Persistent_Level',
    sessionName,
    playDurationSeconds: 3600 + (fnv(bytes, 0, bytes.length, stride) % 500_000),
    saveDateTime: new Date().toISOString(),
    saveIdentifier: MOCK_SAVE_PREFIX + id,
    saveDataHash: hash,
    isCreativeModeEnabled: false,
    isModdedSave: modded,
    modMetadata: modded ? '{"Version":1,"Mods":[{"Reference":"RefinedPower","Name":"Refined Power","Version":"3.2.11"}]}' : null,
  };
}

/** The report the importer would produce for `tables`. */
export function mockReport(tables: SnapshotTables, header: SaveHeader): ImportReport {
  const categories: Partial<Record<BuildableRow['category'], number>> = {};
  for (const b of tables.buildable ?? []) categories[b.category] = (categories[b.category] ?? 0) + 1;
  const ports: ImportReport['ports'] = {};
  for (const c of tables.component ?? []) {
    if (c.connection_state) ports[c.connection_state] = (ports[c.connection_state] ?? 0) + 1;
  }
  const counts: Record<string, number> = {};
  for (const [name, rows] of Object.entries(tables)) if (rows && rows.length) counts[name] = rows.length;
  const top = [
    { classPath: '/Game/FactoryGame/Buildable/Factory/Mock/Build_MockThing.Build_MockThing_C', classShort: 'Build_MockThing_C', count: 3 },
  ];
  if (header.isModdedSave) {
    top.unshift({ classPath: '/RefinedPower/Buildable/Build_RP_Reactor.Build_RP_Reactor_C', classShort: 'Build_RP_Reactor_C', count: 12 });
  }
  const production = categories.production ?? 0;
  const unresolvedTotal = top.reduce((n, c) => n + c.count, 0);
  const tiled = (tables.foundation_tile ?? []).reduce((n, t) => n + t.count, 0);
  return {
    reportVersion: IMPORT_REPORT_VERSION,
    tables: counts,
    categories,
    unresolvedClasses: { top, distinct: top.length, total: unresolvedTotal },
    unresolvedProductionShare: production ? Math.min(1, 3 / (production + 3)) : 0,
    partial: {
      buildables: (tables.buildable ?? []).filter((b) => b.partial).length,
      components: Math.round((tables.component ?? []).length * 0.02),
    },
    ports,
    unknownObjects: { total: (tables.unknown_object ?? []).length, stored: (tables.unknown_object ?? []).length },
    foundations: { lightweightInstances: tiled + 140, tiled, otherArchitecture: 140 },
    provisionalTransport: { included: true, missingPaths: ['BP_Train_C.properties.TimeTable'] },
    warnings: {
      total: 41,
      rawBytesObjects: 0,
      trailingDataObjects: 41,
      sample: ['Simulated import: these rows are synthetic, not read from the save.'],
    },
    hasMods: header.isModdedSave,
    reference: { datasetId: MOCK_DATASET_ID, buildVersion: null, saveIsNewer: false },
    mapTimings: { buildable: 4.1, component: 1.2, edge: 2.3, foundation_tile: 0.8 },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function failed(header: SaveHeader | null, code: Extract<ImportResult, { status: 'failed' }>['error'], timings: ImportTimings): ImportResult {
  return { status: 'failed', header, error: code, timings };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createMockImportSave(opts: MockImportOptions): ImportSave {
  const stepMs = opts.stepMs ?? 120;
  return async (_hint, buffer, { onProgress } = {}) => {
    const progress = (p: ImportProgress) => onProgress?.(p);
    const t0 = performance.now();
    const elapsed = () => performance.now() - t0;
    const bytes = new Uint8Array(buffer);
    const fileSize = bytes.length;
    const result = await run();
    // Keep the mock honest about the contract the real client will meet.
    return ImportResultSchema.parse(result);

    async function run(): Promise<ImportResult> {
      progress({ stage: 'header', fraction: null, message: null });
      await sleep(stepMs / 2);
      if (fileSize < 64) {
        return failed(null, { code: 'not_a_save', stage: 'header', message: 'Simulated: the file is too small to be a save.' }, {
          headerMs: elapsed(), parseMs: null, mapMs: null, writeMs: null, totalMs: elapsed(), peakWorkerMemoryMb: null,
        });
      }
      const header = mockHeader(bytes, opts.scenario);
      const headerMs = elapsed();

      let current: { snapshotId: string; hash: string } | null = null;
      try {
        current = opts.store ? await opts.store.currentHash(header.saveIdentifier) : null;
      } catch {
        current = null;
      }
      const sameBytes = current?.hash === header.saveDataHash;
      if (opts.scenario === 'unchanged' || (opts.scenario === 'auto' && sameBytes && current)) {
        progress({ stage: 'done', fraction: null, message: null });
        return {
          status: 'unchanged',
          saveIdentifier: header.saveIdentifier,
          snapshotId: current?.snapshotId ?? 'mock-snapshot',
          header,
          timings: { headerMs, parseMs: null, mapMs: null, writeMs: null, totalMs: elapsed(), peakWorkerMemoryMb: null },
        };
      }

      const p0 = performance.now();
      const truncate = opts.scenario === 'failed' || (opts.scenario === 'auto' && fileSize < 1024);
      for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
        if (truncate && fraction > 0.5) {
          return failed(
            header,
            { code: 'truncated', stage: 'parse', message: `Simulated: the body ended early at byte ${fileSize}.` },
            { headerMs, parseMs: performance.now() - p0, mapMs: null, writeMs: null, totalMs: elapsed(), peakWorkerMemoryMb: null },
          );
        }
        progress({ stage: 'parse', fraction, message: null });
        await sleep(stepMs);
      }
      const parseMs = performance.now() - p0;

      progress({ stage: 'map', fraction: null, message: null });
      await sleep(stepMs);
      progress({ stage: 'write', fraction: null, message: null });
      if (!opts.store) {
        return failed(header, { code: 'write_failed', stage: 'write', message: 'Simulated: no snapshot store.' }, {
          headerMs, parseMs, mapMs: stepMs, writeMs: null, totalMs: elapsed(), peakWorkerMemoryMb: null,
        });
      }
      let written: Awaited<ReturnType<MockStorePort['write']>>;
      try {
        written = await opts.store.write(header, fileSize);
      } catch (err) {
        const locked = err instanceof Error && err.name === 'SnapshotLockedError';
        return failed(
          header,
          { code: locked ? 'store_locked' : 'write_failed', stage: 'write', message: errorMessage(err) },
          { headerMs, parseMs, mapMs: stepMs, writeMs: null, totalMs: elapsed(), peakWorkerMemoryMb: null },
        );
      }
      progress({ stage: 'done', fraction: null, message: null });
      return {
        status: 'imported',
        saveIdentifier: header.saveIdentifier,
        snapshotId: written.snapshotId,
        header,
        report: mockReport(written.tables, header),
        timings: { headerMs, parseMs, mapMs: stepMs, writeMs: written.writeMs, totalMs: elapsed(), peakWorkerMemoryMb: null },
      };
    }
  };
}
