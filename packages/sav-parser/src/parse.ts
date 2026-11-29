import { Parser, ParserError, UnsupportedVersionError, type SatisfactorySave } from '@etothepii/satisfactory-file-parser';
import { walkChunks } from './chunks';
import { SaveReadError, isSaveReadError } from './errors';
import { readHeaderAt } from './header';
import type { ParseSaveOptions, ParseWarnings, RawSave } from './types';

/** Distinct warning messages kept (model's `ParseWarnings.messages`: first 200). */
export const WARNING_MESSAGE_CAP = 200;

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function stringifyWarning(args: unknown[]): string {
  return args
    .map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : String(a)))
    .join(' ')
    .slice(0, 500);
}

type PropertyLike = { rawBytes?: unknown; [key: string]: unknown };

/**
 * True when any property in this object's property tree was dumped as raw bytes. Walks plain
 * objects and arrays of objects only, so the big number arrays (byte payloads, trailing data)
 * cost one `typeof` each instead of a full scan.
 */
function hasRawBytes(value: unknown, depth = 0): boolean {
  if (depth > 12 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    if (value.length === 0 || typeof value[0] !== 'object') return false;
    for (const v of value) if (hasRawBytes(v, depth + 1)) return true;
    return false;
  }
  const obj = value as PropertyLike;
  if (Array.isArray(obj.rawBytes)) return true;
  for (const key in obj) {
    if (key === 'rawBytes' || key === 'trailingData') continue;
    if (hasRawBytes(obj[key], depth + 1)) return true;
  }
  return false;
}

function countPartialObjects(save: SatisfactorySave): Pick<ParseWarnings, 'rawBytesObjects' | 'trailingDataObjects'> {
  let rawBytesObjects = 0;
  let trailingDataObjects = 0;
  for (const level of Object.values(save.levels)) {
    for (const obj of level.objects) {
      if (obj.trailingData && obj.trailingData.length > 0) trailingDataObjects += 1;
      if (hasRawBytes(obj.properties) || hasRawBytes(obj.specialProperties)) rawBytesObjects += 1;
    }
  }
  return { rawBytesObjects, trailingDataObjects };
}

function toSaveReadError(error: unknown): SaveReadError {
  if (isSaveReadError(error)) return error as SaveReadError;
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof UnsupportedVersionError) {
    return new SaveReadError('unsupported_version', message, { cause: error });
  }
  if (error instanceof ParserError && /pako|inflate|does not match the uncompressed/i.test(message)) {
    // The chunk walk already proved the file is long enough, so a bad inflate is a damaged body.
    return new SaveReadError('parse_failed', `The save body could not be decompressed: ${message}`, { cause: error });
  }
  if (error instanceof RangeError || /offset is outside the bounds|exceeds the end/i.test(message)) {
    return new SaveReadError('truncated', `The save body ended early: ${message}`, { cause: error });
  }
  return new SaveReadError('parse_failed', message, { cause: error });
}

/**
 * `SaveReader.parseSave`: the full parse with the pinned library (D-6a), `throwErrors: false`.
 *
 * - Fails fast (no inflate) on a file that isn't a save or is cut short: `readHeader` + chunk walk.
 * - Collects the library's `console.warn` output while it runs instead of printing it (a big save
 *   emits 100k+ lines), keeping the first `WARNING_MESSAGE_CAP` distinct messages and a total.
 * - Counts objects with trailing data and objects with raw-bytes properties after the parse.
 * - Rejects with a `SaveReadError` only when the body can't be read at all.
 *
 * Runs synchronously inside the promise; call it from a worker (D-6c), never the main thread.
 * The caller should drop its reference to `buffer` once this resolves.
 */
export async function parseSave(buffer: ArrayBuffer, opts: ParseSaveOptions = {}): Promise<RawSave> {
  const started = now();
  const onProgress = opts.onProgress;

  const { header, bodyOffset } = readHeaderAt(buffer);
  walkChunks(buffer, bodyOffset);
  onProgress?.({ fraction: 0, message: 'inflating save body' });

  const messages: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    total += 1;
    if (messages.length >= WARNING_MESSAGE_CAP) return;
    const text = stringifyWarning(args);
    if (!seen.has(text)) {
      seen.add(text);
      messages.push(text);
    }
  };

  let decompressedBytes = 0;
  let save: SatisfactorySave;
  try {
    save = Parser.ParseSave(header.saveName || header.sessionName, buffer, {
      throwErrors: false,
      onDecompressedSaveBody: (body) => {
        decompressedBytes = body.byteLength;
      },
      onProgressCallback: (progress, message) => {
        if (!onProgress) return;
        const fraction = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : null;
        onProgress({ fraction, message: message ?? null });
      },
    });
  } catch (error) {
    throw toSaveReadError(error);
  } finally {
    console.warn = originalWarn;
  }

  const warnings: ParseWarnings = { ...countPartialObjects(save), messages, total };
  onProgress?.({ fraction: 1, message: 'parsed' });

  return { save, warnings, decompressedBytes, parseMs: now() - started };
}
