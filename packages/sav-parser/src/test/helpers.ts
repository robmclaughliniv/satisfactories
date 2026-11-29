import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A committed header excerpt (first 2 KB of an MIT test save from the etothepii repo). */
export function excerpt(name: string): ArrayBuffer {
  const path = fileURLToPath(new URL(`../../test-data/${name}.header.bin`, import.meta.url));
  return toArrayBuffer(readFileSync(path));
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Writes little-endian header fields, for synthetic headers the corpus doesn't have. */
export class HeaderWriter {
  private bytes: number[] = [];

  int32(v: number): this {
    const b = new DataView(new ArrayBuffer(4));
    b.setInt32(0, v, true);
    this.bytes.push(...new Uint8Array(b.buffer));
    return this;
  }

  int64(v: bigint): this {
    const b = new DataView(new ArrayBuffer(8));
    b.setBigInt64(0, v, true);
    this.bytes.push(...new Uint8Array(b.buffer));
    return this;
  }

  uint8(v: number): this {
    this.bytes.push(v & 0xff);
    return this;
  }

  raw(bytes: ArrayLike<number>): this {
    this.bytes.push(...Array.from(bytes));
    return this;
  }

  /** FString: Latin-1 when every char fits a byte, otherwise UTF-16 with a negative length. */
  string(s: string, forceUtf16 = false): this {
    if (s === '') return this.int32(0);
    const wide = forceUtf16 || [...s].some((c) => c.charCodeAt(0) > 0xff) || s.length !== [...s].length;
    if (!wide) {
      this.int32(s.length + 1);
      for (let i = 0; i < s.length; i++) this.bytes.push(s.charCodeAt(i));
      this.bytes.push(0);
    } else {
      this.int32(-(s.length + 1));
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        this.bytes.push(c & 0xff, c >> 8);
      }
      this.bytes.push(0, 0);
    }
    return this;
  }

  toArrayBuffer(): ArrayBuffer {
    return new Uint8Array(this.bytes).buffer;
  }
}

export type SyntheticHeader = {
  headerType?: number;
  saveVersion?: number;
  buildVersion?: number;
  saveName?: string;
  sessionName?: string;
  saveIdentifier?: string;
  md5?: number[] | null;
  creative?: boolean;
  modded?: boolean;
  modMetadata?: string;
  ticks?: bigint;
};

/** A header laid out exactly as the game writes it for the given header type. */
export function syntheticHeader(h: SyntheticHeader = {}): HeaderWriter {
  const t = h.headerType ?? 14;
  const w = new HeaderWriter()
    .int32(t)
    .int32(h.saveVersion ?? 60)
    .int32(h.buildVersion ?? 520140);
  if (t >= 14) w.string(h.saveName ?? 'Slot 1');
  w.string('Persistent_Level').string('?startloc=Grass Fields').string(h.sessionName ?? 'Test Session');
  w.int32(3600).int64(h.ticks ?? 639000000000000000n).uint8(1);
  if (t >= 7) w.int32(42);
  if (t >= 8) w.string(h.modMetadata ?? '').int32(h.modded ? 1 : 0);
  if (t >= 10) w.string(h.saveIdentifier ?? 'abcDEF123_-xyz');
  if (t >= 11) w.int32(0);
  if (t >= 12) {
    if (h.md5 === null) w.int32(0);
    else w.int32(1).raw(h.md5 ?? Array.from({ length: 16 }, (_, i) => i * 17));
  }
  if (t >= 13) w.int32(h.creative ? 1 : 0);
  return w;
}

/** A v2 zlib chunk header (49 bytes) for the given sizes. */
export function chunkHeader(compressed: number, uncompressed: number, tag = 0x9e2a83c1): number[] {
  const v = new DataView(new ArrayBuffer(49));
  v.setUint32(0, tag, true);
  v.setUint32(4, 0x22222222, true);
  v.setBigInt64(8, 131072n, true);
  v.setUint8(16, 3);
  v.setBigInt64(17, BigInt(compressed), true);
  v.setBigInt64(25, BigInt(uncompressed), true);
  v.setBigInt64(33, BigInt(compressed), true);
  v.setBigInt64(41, BigInt(uncompressed), true);
  return Array.from(new Uint8Array(v.buffer));
}
