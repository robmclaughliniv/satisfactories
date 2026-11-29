// Step 6 §3 (D-6c): the `.sav` import pipeline, run inside the worker that owns SQLite so the
// parsed tree and the hundreds of thousands of rows never cross `postMessage`.
//
// header → (unchanged check) → parse → map → write → done. Every expected failure resolves as
// `{ status: 'failed' }` with a typed code; the previous snapshot stays current (the write path
// discards a half-written file) and decisions are never touched here.
import {
  IMPORT_ERROR_CODES,
  ImportResultSchema,
  SaveHeaderSchema,
  type ImportError,
  type ImportErrorCode,
  type ImportProgress,
  type ImportResult,
  type ImportTimings,
  type MapSave,
  type SaveHeader,
  type SaveReader,
  type SnapshotInput,
  type SnapshotRow,
  type SnapshotTables,
} from '@satisfactories/model';
import type { WriteOptions, WriteTimings } from '../types';

/**
 * What the pipeline needs from the parser, the importer and the reference data. Loaded lazily
 * (`./importer.ts` in the app), so a worker that never imports doesn't pay for the parser.
 */
export type ImporterDeps = {
  // `any`: the engine stays independent of the library's save type and the reference dataset;
  // `./importer.ts` checks the real pair with `satisfies`.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  reader: SaveReader<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mapSave: MapSave<any, any>;
  reference: unknown;
};

/** Extra options the store's `importSave` takes beyond model's `ImportSaveOptions`. */
export type StoreImportOptions = {
  /** The file's `lastModified` as ISO 8601 (`snapshot.file_mtime`). Defaults to the header's save time. */
  fileMtime?: string;
  /** Validate every row with the model Zod schemas before writing. Defaults to the store's dev setting. */
  validate?: boolean;
  /** `opts.includeProvisionalTransport` for `mapSave` (default true). */
  includeProvisionalTransport?: boolean;
};

/** The engine methods the pipeline calls (unwrapped, so they don't queue behind the import). */
export type PipelineStore = {
  worldExists(saveIdentifier: string): boolean;
  open(saveIdentifier: string): Promise<unknown>;
  getCurrentSnapshot(): Promise<SnapshotRow | null>;
  writeSnapshot(snapshot: SnapshotInput, tables: SnapshotTables, opts?: WriteOptions): Promise<WriteTimings>;
};

const now = () => performance.now();

/** Peak JS heap in MB where Chromium exposes `performance.memory`, else null. */
function heapMb(): number | null {
  const mem = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory;
  return typeof mem?.usedJSHeapSize === 'number' ? mem.usedJSHeapSize / (1024 * 1024) : null;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function readerCode(err: unknown, fallback: ImportErrorCode): ImportErrorCode {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (IMPORT_ERROR_CODES as readonly string[]).includes(code) ? (code as ImportErrorCode) : fallback;
}

function isLocked(err: unknown): boolean {
  return err instanceof Error && err.name === 'SnapshotLockedError';
}

/** Unique enough per world and file-name safe. */
function newSnapshotId(): string {
  const rand = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(16).slice(2, 10);
  return `sav-${Date.now().toString(36)}-${rand}`;
}

/**
 * Run one import. `onProgress` is called with `header` → `parse` (fractions, throttled) →
 * `map` → `write` → `done`. Never rejects for save content or storage problems; only a bug
 * escapes as a rejection.
 */
export async function runImport(
  deps: { loadImporter: () => Promise<ImporterDeps>; store: PipelineStore; devValidate: boolean },
  _saveIdentifierHint: string | null,
  input: ArrayBuffer,
  opts: StoreImportOptions = {},
  onProgress?: (progress: ImportProgress) => void,
): Promise<ImportResult> {
  const t0 = now();
  let peak = heapMb();
  const sample = () => {
    const m = heapMb();
    if (m !== null && (peak === null || m > peak)) peak = m;
  };
  const timings: ImportTimings = { headerMs: 0, parseMs: null, mapMs: null, writeMs: null, totalMs: 0, peakWorkerMemoryMb: null };
  const finish = (): ImportTimings => {
    sample();
    return { ...timings, totalMs: now() - t0, peakWorkerMemoryMb: peak === null ? null : Math.round(peak * 10) / 10 };
  };
  const progress = (p: ImportProgress) => {
    try {
      onProgress?.(p);
    } catch {
      // a broken listener never fails the import
    }
  };
  const fail = (header: SaveHeader | null, error: ImportError): ImportResult => ({ status: 'failed', header, error, timings: finish() });

  // Held in a box so the parsed tree and the file bytes can be dropped before the write.
  const hold: { buffer: ArrayBuffer | null } = { buffer: input };
  const fileSize = input.byteLength;

  // ── header ───────────────────────────────────────────────────────────────
  progress({ stage: 'header', fraction: null, message: null });
  let importer: ImporterDeps;
  let header: SaveHeader;
  try {
    importer = await deps.loadImporter();
  } catch (err) {
    timings.headerMs = now() - t0;
    return fail(null, { code: 'unknown', stage: 'header', message: `The save reader could not be loaded: ${message(err)}` });
  }
  try {
    header = SaveHeaderSchema.parse(importer.reader.readHeader(hold.buffer!));
  } catch (err) {
    timings.headerMs = now() - t0;
    return fail(null, { code: readerCode(err, 'not_a_save'), stage: 'header', message: message(err) });
  }
  timings.headerMs = now() - t0;

  // Same save identifier and body hash as the current snapshot: nothing to do.
  try {
    if (deps.store.worldExists(header.saveIdentifier)) {
      await deps.store.open(header.saveIdentifier);
      const cur = await deps.store.getCurrentSnapshot();
      if (cur && cur.save_data_hash === header.saveDataHash) {
        progress({ stage: 'done', fraction: null, message: null });
        return { status: 'unchanged', saveIdentifier: header.saveIdentifier, snapshotId: cur.id, header, timings: finish() };
      }
    }
  } catch (err) {
    if (isLocked(err)) return fail(header, { code: 'store_locked', stage: 'header', message: message(err) });
    return fail(header, { code: 'unknown', stage: 'header', message: message(err) });
  }

  // ── parse ────────────────────────────────────────────────────────────────
  progress({ stage: 'parse', fraction: 0, message: null });
  let lastFraction = -1;
  let lastAt = 0;
  const p0 = now();
  let parsed: Awaited<ReturnType<SaveReader['parseSave']>> | null;
  try {
    parsed = await importer.reader.parseSave(hold.buffer!, {
      onProgress: ({ fraction, message: msg }) => {
        if (fraction === null) return;
        const t = now();
        // Throttle: every postMessage to the page costs time inside a synchronous parse.
        if (fraction < 1 && fraction - lastFraction < 0.01 && t - lastAt < 250) return;
        lastFraction = fraction;
        lastAt = t;
        progress({ stage: 'parse', fraction, message: msg });
      },
    });
  } catch (err) {
    timings.parseMs = now() - p0;
    return fail(header, { code: readerCode(err, 'parse_failed'), stage: 'parse', message: message(err) });
  }
  timings.parseMs = now() - p0;
  hold.buffer = null;
  sample();

  // ── map ──────────────────────────────────────────────────────────────────
  progress({ stage: 'map', fraction: null, message: null });
  const m0 = now();
  let mapped: ReturnType<MapSave> | null;
  try {
    const importedAt = new Date().toISOString();
    mapped = importer.mapSave(parsed, header, importer.reference, {
      snapshotId: newSnapshotId(),
      importedAt,
      fileSize,
      fileMtime: opts.fileMtime ?? header.saveDateTime,
      includeProvisionalTransport: opts.includeProvisionalTransport,
    });
  } catch (err) {
    timings.mapMs = now() - m0;
    return fail(header, { code: 'map_failed', stage: 'map', message: message(err) });
  } finally {
    sample();
    // The result holds no reference to the parsed tree (importer README): let the GC have it.
    parsed = null;
  }
  timings.mapMs = now() - m0;

  // ── write ────────────────────────────────────────────────────────────────
  progress({ stage: 'write', fraction: null, message: null });
  const w0 = now();
  const { snapshot, tables, report } = mapped;
  mapped = null;
  try {
    await deps.store.open(header.saveIdentifier);
    await deps.store.writeSnapshot(snapshot, tables, { validate: opts.validate ?? deps.devValidate });
  } catch (err) {
    timings.writeMs = now() - w0;
    return fail(header, { code: isLocked(err) ? 'store_locked' : 'write_failed', stage: 'write', message: message(err) });
  }
  timings.writeMs = now() - w0;

  progress({ stage: 'done', fraction: null, message: null });
  const result: ImportResult = {
    status: 'imported',
    saveIdentifier: header.saveIdentifier,
    snapshotId: snapshot.id,
    header,
    report,
    timings: finish(),
  };
  // Small (the report holds counts and capped lists): keep the contract honest.
  return ImportResultSchema.parse(result);
}
