import { z } from 'zod';
import { SaveHeaderSchema } from './header';
import { ImportReportSchema } from './report';

/** Import stages, in order. `parse` carries a fraction; the others don't. */
export const IMPORT_STAGES = ['header', 'parse', 'map', 'write', 'done'] as const;
export const ImportStageSchema = z.enum(IMPORT_STAGES);
export type ImportStage = z.infer<typeof ImportStageSchema>;

/** Sent to `onProgress` while an import runs. */
export const ImportProgressSchema = z.object({
  stage: ImportStageSchema,
  /** 0..1 within the stage; only `parse` reports it, null elsewhere. */
  fraction: z.number().min(0).max(1).nullable(),
  message: z.string().nullable(),
});
export type ImportProgress = z.infer<typeof ImportProgressSchema>;

const Ms = z.number().nonnegative();

/** Wall times in milliseconds. A stage that didn't run is null. */
export const ImportTimingsSchema = z.object({
  headerMs: Ms,
  parseMs: Ms.nullable(),
  mapMs: Ms.nullable(),
  writeMs: Ms.nullable(),
  totalMs: Ms,
  /** Peak worker heap in MB where the browser exposes it, else null. */
  peakWorkerMemoryMb: z.number().nonnegative().nullable(),
});
export type ImportTimings = z.infer<typeof ImportTimingsSchema>;

export const IMPORT_ERROR_CODES = [
  /** The file isn't a Satisfactory save (bad header). */
  'not_a_save',
  /** Header or save version outside `sav-parser/SUPPORTED.md`. */
  'unsupported_version',
  /** The body ended early. */
  'truncated',
  /** The parser threw on the body. */
  'parse_failed',
  /** `mapSave` threw. */
  'map_failed',
  /** The snapshot file couldn't be written; the half-written file was discarded. */
  'write_failed',
  /** Another tab holds the snapshot store. */
  'store_locked',
  'unknown',
] as const;
export const ImportErrorCodeSchema = z.enum(IMPORT_ERROR_CODES);
export type ImportErrorCode = z.infer<typeof ImportErrorCodeSchema>;

export const ImportErrorSchema = z.object({
  code: ImportErrorCodeSchema,
  /** The stage that failed. */
  stage: ImportStageSchema,
  message: z.string(),
});
export type ImportError = z.infer<typeof ImportErrorSchema>;

/**
 * What `importSave` resolves with. Expected failures resolve as `failed` rather than rejecting,
 * so the UI renders every outcome from one value. On `failed` the previous snapshot stays
 * current and decisions are untouched.
 */
export const ImportResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('imported'),
    saveIdentifier: z.string(),
    /** The new current snapshot. */
    snapshotId: z.string(),
    header: SaveHeaderSchema,
    report: ImportReportSchema,
    timings: ImportTimingsSchema,
  }),
  z.object({
    /** Same `saveIdentifier` and `saveDataHash` as the current snapshot: nothing was parsed. */
    status: z.literal('unchanged'),
    saveIdentifier: z.string(),
    /** The snapshot that stays current. */
    snapshotId: z.string(),
    header: SaveHeaderSchema,
    timings: ImportTimingsSchema,
  }),
  z.object({
    status: z.literal('failed'),
    /** Null when the header itself couldn't be read. */
    header: SaveHeaderSchema.nullable(),
    error: ImportErrorSchema,
    timings: ImportTimingsSchema,
  }),
]);
export type ImportResult = z.infer<typeof ImportResultSchema>;
export type ImportStatus = ImportResult['status'];

export type ImportSaveOptions = {
  onProgress?: (progress: ImportProgress) => void;
};

/**
 * The snapshot-store client method (wired in Track 2; mocked in Track 1c).
 * `buffer` is transferred to the worker, so the caller can't use it afterwards.
 * `saveIdentifierHint` is the world the UI expects (from a stored file handle), or null; the
 * header's `saveIdentifier` always wins.
 */
export type ImportSave = (
  saveIdentifierHint: string | null,
  buffer: ArrayBuffer,
  opts?: ImportSaveOptions,
) => Promise<ImportResult>;
