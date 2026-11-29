// Step 6 §3: the import pipeline inside the engine, on the in-memory fallback.
// - Stub importer (always runs): unchanged check, typed failures, previous snapshot kept.
// - Real importer on the downloaded fixtures (`pnpm fixtures:fetch`; skipped when absent).
import { describe, expect, it } from 'vitest';
import type { ImportProgress, ImportResult, SaveHeader } from '@satisfactories/model';
import { readFixture, upstreamFixtures } from '@satisfactories/fixtures';
import { generateSyntheticSnapshot } from '../synthetic';
import { memoryEngine } from '../test/helpers';
import type { ImporterDeps } from './importSave';

const header = (over: Partial<SaveHeader> = {}): SaveHeader => ({
  headerVersion: 14,
  saveVersion: 60,
  buildVersion: 520140,
  saveName: 'Stub_autosave_0',
  mapName: 'Persistent_Level',
  sessionName: 'Stub',
  playDurationSeconds: 100,
  saveDateTime: '2026-11-20T03:12:44.000Z',
  saveIdentifier: 'stub-world',
  saveDataHash: 'aa',
  isCreativeModeEnabled: false,
  isModdedSave: false,
  modMetadata: null,
  ...over,
});

/** A reader whose header comes from the first byte, and a mapSave that writes a synthetic snapshot. */
function stubImporter(opts: { failParse?: string; failMap?: boolean; badRow?: boolean } = {}): ImporterDeps & { parses: number } {
  const deps = {
    parses: 0,
    reader: {
      readHeader(buffer: ArrayBuffer): SaveHeader {
        const b = new Uint8Array(buffer);
        if (b.length < 4) throw Object.assign(new Error('not a save'), { code: 'not_a_save' });
        return header({ saveDataHash: b[0].toString(16).padStart(2, '0') });
      },
      async parseSave(_buffer: ArrayBuffer, o?: { onProgress?: (p: { fraction: number | null; message: string | null }) => void }) {
        deps.parses += 1;
        o?.onProgress?.({ fraction: 0.5, message: null });
        if (opts.failParse) throw Object.assign(new Error('ended early'), { code: opts.failParse });
        return { save: {}, warnings: { rawBytesObjects: 0, trailingDataObjects: 0, messages: [], total: 0 }, decompressedBytes: 0, parseMs: 1 };
      },
    },
    mapSave(_raw: unknown, h: SaveHeader, _ref: unknown, o: { snapshotId: string; importedAt: string; fileSize: number; fileMtime: string }) {
      if (opts.failMap) throw new Error('map blew up');
      const { snapshot, tables } = generateSyntheticSnapshot({ saveIdentifier: h.saveIdentifier, preset: 'small' });
      const id = o.snapshotId;
      const rewrite = <T extends { snapshot_id: string }>(rows: T[] | undefined) => rows?.map((r) => ({ ...r, snapshot_id: id }));
      const t = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, rewrite(v as { snapshot_id: string }[])]));
      if (opts.badRow) (t.buildable as { key: string }[])[1].key = (t.buildable as { key: string }[])[0].key; // duplicate key
      return {
        snapshot: { ...snapshot, id, save_data_hash: h.saveDataHash, imported_at: o.importedAt, file_size: o.fileSize, file_mtime: o.fileMtime },
        tables: t,
        report: {
          reportVersion: 1,
          tables: {},
          categories: {},
          unresolvedClasses: { top: [], distinct: 0, total: 0 },
          unresolvedProductionShare: 0,
          partial: { buildables: 0, components: 0 },
          ports: {},
          unknownObjects: { total: 0, stored: 0 },
          foundations: { lightweightInstances: 0, tiled: 0, otherArchitecture: 0 },
          provisionalTransport: { included: true, missingPaths: [] },
          warnings: { total: 0, rawBytesObjects: 0, trailingDataObjects: 0, sample: [] },
          hasMods: false,
          reference: { datasetId: 'stub', buildVersion: null, saveIsNewer: false },
          mapTimings: {},
        },
      };
    },
    reference: {},
  };
  return deps as unknown as ImporterDeps & { parses: number };
}

const bytes = (first: number, n = 16) => {
  const b = new Uint8Array(n);
  b[0] = first;
  return b.buffer;
};

/** The same bytes with one byte of the header's body MD5 flipped, so the save reads as changed. */
function withOtherHash(buffer: ArrayBuffer, hash: string): ArrayBuffer {
  const b = new Uint8Array(buffer);
  const md5 = Uint8Array.from(hash.match(/../g)!.map((h) => parseInt(h, 16)));
  for (let i = 0; i + md5.length <= Math.min(b.length, 4096); i++) {
    if (md5.every((v, j) => b[i + j] === v)) {
      b[i] ^= 0xff;
      return buffer;
    }
  }
  throw new Error('body MD5 not found in the header');
}

function expectStatus<S extends ImportResult['status']>(r: ImportResult, s: S): asserts r is Extract<ImportResult, { status: S }> {
  if (r.status !== s) throw new Error(`expected ${s}, got ${JSON.stringify(r)}`);
}

describe('importSave with a stub importer', () => {
  it('imports, then skips an unchanged save without parsing, then imports a changed one', async () => {
    const deps = stubImporter();
    const { engine } = memoryEngine({ loadImporter: async () => deps });
    const stages: ImportProgress['stage'][] = [];
    const first = await engine.importSave(null, bytes(1), {}, (p) => stages.push(p.stage));
    expectStatus(first, 'imported');
    expect(stages[0]).toBe('header');
    expect(stages.at(-1)).toBe('done');
    expect([...new Set(stages)]).toEqual(['header', 'parse', 'map', 'write', 'done']);
    expect(first.timings.parseMs).not.toBeNull();
    expect((await engine.getCurrentSnapshot())!.id).toBe(first.snapshotId);

    const again = await engine.importSave(null, bytes(1));
    expectStatus(again, 'unchanged');
    expect(again.snapshotId).toBe(first.snapshotId);
    expect(again.timings.parseMs).toBeNull();
    expect(deps.parses).toBe(1);

    const changed = await engine.importSave(null, bytes(2));
    expectStatus(changed, 'imported');
    expect((await engine.getPreviousSnapshot())!.id).toBe(first.snapshotId);
  });

  it('types failures and keeps the previous snapshot current', async () => {
    // The engine loads the importer once, so the stub's behavior is switched through `mode`.
    const mode: Parameters<typeof stubImporter>[0] = {};
    const { engine, files } = memoryEngine({ loadImporter: async () => stubImporter(mode) });
    const ok = await engine.importSave(null, bytes(1));
    expectStatus(ok, 'imported');
    const before = files().list().sort();

    const notSave = await engine.importSave(null, bytes(1, 2));
    expectStatus(notSave, 'failed');
    expect(notSave.header).toBeNull();
    expect(notSave.error).toMatchObject({ code: 'not_a_save', stage: 'header' });

    mode.failParse = 'truncated';
    const truncated = await engine.importSave(null, bytes(3));
    expectStatus(truncated, 'failed');
    expect(truncated.error).toMatchObject({ code: 'truncated', stage: 'parse' });

    delete mode.failParse;
    mode.failMap = true;
    const mapFail = await engine.importSave(null, bytes(4));
    expectStatus(mapFail, 'failed');
    expect(mapFail.error).toMatchObject({ code: 'map_failed', stage: 'map' });

    delete mode.failMap;
    mode.badRow = true;
    const writeFail = await engine.importSave(null, bytes(5), { validate: false });
    expectStatus(writeFail, 'failed');
    expect(writeFail.error).toMatchObject({ code: 'write_failed', stage: 'write' });

    expect((await engine.getCurrentSnapshot())!.id).toBe(ok.snapshotId);
    expect(files().list().sort()).toEqual(before);
  });

  it('fails cleanly when the importer cannot load, and retries the load next time', async () => {
    let calls = 0;
    const { engine } = memoryEngine({
      loadImporter: async () => {
        calls += 1;
        if (calls === 1) throw new Error('chunk failed to load');
        return stubImporter();
      },
    });
    const r = await engine.importSave(null, bytes(1));
    expectStatus(r, 'failed');
    expect(r.error.code).toBe('unknown');
    expectStatus(await engine.importSave(null, bytes(1)), 'imported');
  });
});

describe('importSave with the real importer', () => {
  const another = upstreamFixtures().find((f) => f.name === 'Another-1-2');

  it.skipIf(!another?.present)('Another-1-2: imports, stores what the report counts, then is unchanged', async () => {
    const { engine } = memoryEngine({ devValidate: true, loadImporter: () => import('./importer').then((m) => m.importerDeps) });
    const buffer = readFixture(another!);
    const fractions: number[] = [];
    const r = await engine.importSave(null, buffer.slice(0), {}, (p) => {
      if (p.stage === 'parse' && p.fraction !== null) fractions.push(p.fraction);
    });
    expectStatus(r, 'imported');
    expect(r.header.saveVersion).toBeGreaterThanOrEqual(46);
    expect(fractions.length).toBeGreaterThan(1);
    const counts = await engine.tableCounts(r.snapshotId);
    for (const [table, n] of Object.entries(r.report.tables)) expect(counts[table], table).toBe(n);
    expect(counts.buildable).toBeGreaterThan(0);

    const t0 = performance.now();
    const again = await engine.importSave(null, buffer.slice(0));
    expectStatus(again, 'unchanged');
    expect(performance.now() - t0).toBeLessThan(100);

    // A truncated copy of the same world with another body hash (a newer save that got cut off)
    // fails and leaves this snapshot current. (With the same hash it would read as unchanged:
    // the check is header-only by design.)
    const cut = await engine.importSave(null, withOtherHash(buffer.slice(0, Math.floor(buffer.byteLength / 2)), r.header.saveDataHash));
    expectStatus(cut, 'failed');
    expect(cut.error.code).toBe('truncated');
    expect((await engine.getCurrentSnapshot())!.id).toBe(r.snapshotId);
  });
});

describe('every downloaded fixture writes rows the store accepts', () => {
  for (const f of upstreamFixtures()) {
    it.skipIf(!f.present)(`${f.name}`, async () => {
      const { engine } = memoryEngine({ devValidate: true, loadImporter: () => import('./importer').then((m) => m.importerDeps) });
      const r = await engine.importSave(null, readFixture(f));
      expectStatus(r, 'imported');
      const counts = await engine.tableCounts(r.snapshotId);
      for (const [table, n] of Object.entries(r.report.tables)) expect(counts[table], table).toBe(n);
    });
  }
});
