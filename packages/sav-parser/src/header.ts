import { SaveReadError } from './errors';
import type { SaveHeader } from './types';

/**
 * Our own header reader (D-6a: the library only does the body). Reads the uncompressed header at
 * the start of a `.sav` with a `DataView`, never touches the zlib body, and takes about a
 * millisecond on a 10 MB save.
 *
 * Layout (little-endian; FString = int32 length, then Latin-1 bytes + NUL, or UTF-16LE + NUL when
 * the length is negative). "From header type" is when the game added the field; every field below
 * is present in the supported range (13, 14) except `saveName`:
 *
 * | Field                 | Type         | From header type |
 * |-----------------------|--------------|------------------|
 * | headerType            | int32        | always           |
 * | saveVersion           | int32        | always           |
 * | buildVersion          | int32        | always           |
 * | saveName              | FString      | 14 (empty before: the slot name was only the file name) |
 * | mapName, mapOptions, sessionName | FString | always    |
 * | playDurationSeconds   | int32        | always           |
 * | saveDateTime          | int64 ticks  | always           |
 * | sessionVisibility     | uint8        | always           |
 * | editorObjectVersion   | int32        | 7                |
 * | modMetadata           | FString      | 8                |
 * | isModdedSave          | int32        | 8                |
 * | saveIdentifier        | FString      | 10               |
 * | partitionEnabled      | int32        | 11               |
 * | body MD5 (valid flag + 16 bytes) | int32 + bytes | 12    |
 * | creativeModeEnabled   | int32        | 13               |
 */

/**
 * Supported range: Satisfactory 1.0 and later (Rob, 2026-11-29: "anything before 1.0 can be cut").
 * 1.0 saves are header type 13 / save version 46 (`SaveCustomVersion.Version1` in the library);
 * 1.1 and 1.2 write header type 14. U8 saves are also header type 13 but save version < 46, so the
 * save version is what draws the line.
 */
export const MIN_HEADER_TYPE = 13;
export const MAX_HEADER_TYPE = 14;
/** Satisfactory 1.0 (`SaveCustomVersion.Version1`). */
export const MIN_SAVE_VERSION = 46;
/** Sanity bound only: newer versions are read (1.2 is 60 while the library calls 58 "latest"). */
const MAX_PLAUSIBLE_SAVE_VERSION = 1000;

/** .NET ticks at the Unix epoch. */
const EPOCH_TICKS = 621355968000000000n;
const TICKS_PER_MS = 10000n;

export type HeaderReadResult = { header: SaveHeader; bodyOffset: number };

class Cursor {
  offset = 0;
  constructor(private readonly view: DataView) {}

  private need(bytes: number): void {
    if (this.offset + bytes > this.view.byteLength) {
      throw new SaveReadError('truncated', `The file ends inside the header (at byte ${this.view.byteLength}).`);
    }
  }

  int32(): number {
    this.need(4);
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  uint8(): number {
    this.need(1);
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  int64(): bigint {
    this.need(8);
    const v = this.view.getBigInt64(this.offset, true);
    this.offset += 8;
    return v;
  }

  bytes(n: number): Uint8Array {
    this.need(n);
    const out = new Uint8Array(this.view.buffer, this.view.byteOffset + this.offset, n);
    this.offset += n;
    return out;
  }

  /** Unreal FString, decoded the same way as the library (Latin-1 or UTF-16 code units). */
  string(): string {
    const length = this.int32();
    if (length === 0) return '';
    const units = length > 0 ? length : -length;
    const byteLength = length > 0 ? units : units * 2;
    this.need(byteLength);
    let out = '';
    const CHUNK = 4096;
    if (length > 0) {
      const bytes = new Uint8Array(this.view.buffer, this.view.byteOffset + this.offset, units - 1);
      for (let i = 0; i < bytes.length; i += CHUNK) {
        out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
      }
    } else {
      const codes = new Array<number>(units - 1);
      for (let i = 0; i < units - 1; i++) codes[i] = this.view.getUint16(this.offset + i * 2, true);
      for (let i = 0; i < codes.length; i += CHUNK) {
        out += String.fromCharCode(...codes.slice(i, i + CHUNK));
      }
    }
    this.offset += byteLength;
    return out;
  }
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/**
 * Fallback when the header's body-MD5 valid flag is 0. Every tested 1.0+ save has a valid MD5, so
 * this is a safety net, not a path any known save takes.
 * Two 32-bit FNV-1a passes over the compressed body, as 16 hex characters, so it can't be
 * mistaken for a real 32-character MD5. Costs a few ms per MB.
 */
function fallbackBodyHash(buffer: ArrayBuffer, from: number): string {
  const bytes = new Uint8Array(buffer, from);
  let a = 0x811c9dc5;
  let b = 0x050c5d1f;
  for (let i = 0; i < bytes.length; i++) {
    const x = bytes[i]!;
    a = Math.imul(a ^ x, 0x01000193);
    b = Math.imul(b ^ x ^ (i & 0xff), 0x01000193);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

function ticksToIso(ticks: bigint): string {
  const ms = Number((ticks - EPOCH_TICKS) / TICKS_PER_MS);
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    throw new SaveReadError('not_a_save', 'The header has an impossible save date.');
  }
  return date.toISOString();
}

/** Reads the header and returns where the compressed body starts. */
export function readHeaderAt(buffer: ArrayBuffer): HeaderReadResult {
  if (!buffer || typeof buffer.byteLength !== 'number' || ArrayBuffer.isView(buffer)) {
    throw new SaveReadError('not_a_save', 'Expected an ArrayBuffer.');
  }
  const view = new DataView(buffer);
  if (view.byteLength < 12) {
    throw new SaveReadError('not_a_save', `The file is ${view.byteLength} bytes, too small to be a save.`);
  }
  const c = new Cursor(view);

  const headerVersion = c.int32();
  const saveVersion = c.int32();
  const buildVersion = c.int32();

  // Anything outside these bounds isn't a save at all (a random file, a blueprint, a zip).
  if (headerVersion < 0 || headerVersion > 64 || saveVersion < 0 || saveVersion > MAX_PLAUSIBLE_SAVE_VERSION || buildVersion <= 0) {
    throw new SaveReadError('not_a_save', 'This file does not start with a Satisfactory save header.');
  }
  if (headerVersion > MAX_HEADER_TYPE) {
    throw new SaveReadError(
      'unsupported_version',
      `Save header type ${headerVersion} is newer than this app understands (up to ${MAX_HEADER_TYPE}).`,
    );
  }
  if (headerVersion < MIN_HEADER_TYPE) {
    throw new SaveReadError(
      'unsupported_version',
      `Save header type ${headerVersion} is from before Satisfactory 1.0. Load and re-save it in 1.0 or later.`,
    );
  }
  if (saveVersion < MIN_SAVE_VERSION) {
    throw new SaveReadError(
      'unsupported_version',
      `Save version ${saveVersion} is from before Satisfactory 1.0. Load and re-save it in 1.0 or later.`,
    );
  }

  const saveName = headerVersion >= 14 ? c.string() : '';
  const mapName = c.string();
  c.string(); // mapOptions
  const sessionName = c.string();
  const playDurationSeconds = c.int32();
  const saveDateTime = ticksToIso(c.int64());
  c.uint8(); // sessionVisibility
  c.int32(); // editorObjectVersion

  const rawModMetadata = c.string();
  const modMetadata = rawModMetadata === '' ? null : rawModMetadata;
  const isModdedSave = c.int32() !== 0;

  const saveIdentifier = c.string();
  c.int32(); // partitionEnabledFlag

  const md5Valid = c.int32() === 1;
  const md5 = md5Valid ? toHex(c.bytes(16)) : null;

  const isCreativeModeEnabled = c.int32() === 1;
  const bodyOffset = c.offset;

  if (saveIdentifier === '') {
    throw new SaveReadError('unsupported_version', 'The save header has an empty save identifier.');
  }

  return {
    header: {
      headerVersion,
      saveVersion,
      buildVersion,
      saveName,
      mapName,
      sessionName,
      playDurationSeconds: Math.max(0, playDurationSeconds),
      saveDateTime,
      saveIdentifier,
      saveDataHash: md5 ?? fallbackBodyHash(buffer, bodyOffset),
      isCreativeModeEnabled,
      isModdedSave,
      modMetadata,
    },
    bodyOffset,
  };
}

/** `SaveReader.readHeader`: the header only, no inflate. Throws `SaveReadError`. */
export function readHeader(buffer: ArrayBuffer): SaveHeader {
  return readHeaderAt(buffer).header;
}
