import { SaveReadError } from './errors';

/**
 * Walks the zlib chunk headers after the save header without inflating anything, so a truncated
 * or foreign body fails fast with a precise code instead of a pako error deep in the library.
 *
 * Each chunk: 48-byte (v1) or 49-byte (v2) header, then `compressedLength` bytes of zlib.
 * v2 header: tag u32 @0, version u32 @4, max chunk size i64 @8, algorithm u8 @16,
 * compressed i64 @17, uncompressed i64 @25, compressed i64 @33, uncompressed i64 @41.
 * v1 has no algorithm byte, so the size pairs start at 16 / 24 / 32 / 40.
 */
export const PACKAGE_FILE_TAG = 0x9e2a83c1;
const HEADER_V1 = 0x00000000;
const HEADER_V2 = 0x22222222;

export type ChunkWalk = {
  chunks: number;
  compressedBytes: number;
  /** Sum of the chunk headers' uncompressed sizes: the inflated body size. */
  uncompressedBytes: number;
};

function readSize(view: DataView, at: number): number {
  const v = view.getBigInt64(at, true);
  if (v < 0n || v > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new SaveReadError('not_a_save', `A body chunk has an impossible size at byte ${at}.`);
  }
  return Number(v);
}

export function walkChunks(buffer: ArrayBuffer, bodyOffset: number): ChunkWalk {
  const view = new DataView(buffer);
  const end = view.byteLength;
  let at = bodyOffset;
  let chunks = 0;
  let compressedBytes = 0;
  let uncompressedBytes = 0;

  if (at >= end) {
    throw new SaveReadError('truncated', 'The file ends right after the header; the save body is missing.');
  }

  while (at < end) {
    if (at + 8 > end) {
      throw new SaveReadError('truncated', `The file ends inside a body chunk header (byte ${end}).`);
    }
    const tag = view.getUint32(at, true);
    const version = view.getUint32(at + 4, true);
    if (tag !== PACKAGE_FILE_TAG || (version !== HEADER_V1 && version !== HEADER_V2)) {
      throw new SaveReadError('not_a_save', `Body chunk ${chunks + 1} at byte ${at} has no zlib chunk tag.`);
    }
    const headerSize = version === HEADER_V1 ? 48 : 49;
    if (at + headerSize > end) {
      throw new SaveReadError('truncated', `The file ends inside a body chunk header (byte ${end}).`);
    }
    const sizes = version === HEADER_V1 ? 16 : 17;
    const compressed = readSize(view, at + sizes);
    const uncompressed = readSize(view, at + sizes + 8);
    at += headerSize;
    if (at + compressed > end) {
      throw new SaveReadError(
        'truncated',
        `The file ends inside body chunk ${chunks + 1}: it needs ${compressed} bytes but only ${end - at} remain.`,
      );
    }
    at += compressed;
    chunks += 1;
    compressedBytes += compressed;
    uncompressedBytes += uncompressed;
  }

  return { chunks, compressedBytes, uncompressedBytes };
}
