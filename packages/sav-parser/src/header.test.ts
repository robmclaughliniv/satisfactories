import { describe, expect, it } from 'vitest';
import { readHeader, SaveReadError, type SaveHeader, type SaveReadErrorCode } from './index';
import { excerpt, HeaderWriter, syntheticHeader } from './test/helpers';

/**
 * Committed header excerpts: the first 2 KB of three MIT test saves from
 * etothepii4/satisfactory-file-parser (src/test/), enough for the header and the first chunk
 * header, never a whole save. Expected values match the library's own header parse
 * (see parse.fixtures.test.ts, which cross-checks every field when full fixtures are present).
 */
const EXPECTED: Record<string, SaveHeader> = {
  'Another-1-2': {
    headerVersion: 14,
    saveVersion: 58,
    buildVersion: 481836,
    saveName: 'Another-1-2',
    mapName: 'Persistent_Level',
    sessionName: 'Another 1.2 Baby',
    playDurationSeconds: 74,
    saveDateTime: '2026-04-17T23:00:48.420Z',
    saveIdentifier: 'Aldw80sR2lyFn_-i2GRF8w',
    saveDataHash: 'acd2ab9e84e2abd11e2015bb4e3f2e12',
    isCreativeModeEnabled: true,
    isModdedSave: false,
    modMetadata: null,
  },
  'Release-032': {
    headerVersion: 13,
    saveVersion: 46,
    buildVersion: 368883,
    saveName: '',
    mapName: 'Persistent_Level',
    sessionName: 'Release',
    playDurationSeconds: 21644,
    saveDateTime: '2024-09-29T21:58:51.117Z',
    saveIdentifier: '17fwkUlci-RpIhGtLeQ6eQ',
    saveDataHash: '74038b3c652c081c1d43a24171afec10',
    isCreativeModeEnabled: true,
    isModdedSave: false,
    modMetadata: null,
  },
  'pep-modtest-1': {
    headerVersion: 14,
    saveVersion: 52,
    buildVersion: 433351,
    saveName: 'pep-modtest-1',
    mapName: 'SkyblockLevel',
    sessionName: 'pep-modtest',
    playDurationSeconds: 107,
    saveDateTime: '2025-09-30T15:36:14.550Z',
    saveIdentifier: 'jYudXkSlBEW2B_C7O9FeTA',
    saveDataHash: '2b11f10aded2d35b0b77bee5f235417f',
    isCreativeModeEnabled: true,
    isModdedSave: true,
    modMetadata:
      '{"Version":1,"Mods":[{"Reference":"PEP_Mod","Name":"Platform Expansion Program","Version":"1.0.13"}],"FullMapName":"/PEP_Mod/Maps/SkyblockWorld/SkyblockLevel.SkyblockLevel"}',
  },
};

function codeOf(fn: () => unknown): SaveReadErrorCode | 'no error' | 'other error' {
  try {
    fn();
    return 'no error';
  } catch (e) {
    return e instanceof SaveReadError ? e.code : 'other error';
  }
}

describe('readHeader on committed excerpts', () => {
  for (const [name, expected] of Object.entries(EXPECTED)) {
    it(`reads ${name}`, () => {
      const header = readHeader(excerpt(name));
      expect(header).toEqual(expected);
      expect(JSON.parse(JSON.stringify(header))).toEqual(header);
    });
  }

  it('takes well under 10 ms, even with a 64 MB body behind the header', () => {
    const head = new Uint8Array(excerpt('Another-1-2'));
    const big = new Uint8Array(64 * 1024 * 1024);
    big.set(head);
    const buffers = [excerpt('Another-1-2'), big.buffer];
    for (const buffer of buffers) {
      readHeader(buffer); // warm up the JIT
      const runs: number[] = [];
      for (let i = 0; i < 25; i++) {
        const t0 = performance.now();
        readHeader(buffer);
        runs.push(performance.now() - t0);
      }
      runs.sort((a, b) => a - b);
      expect(runs[Math.floor(runs.length / 2)]).toBeLessThan(10);
      expect(Math.max(...runs)).toBeLessThan(50); // generous for a loaded CI box
    }
  });
});

describe('readHeader on synthetic headers', () => {
  it('decodes UTF-16 strings (negative FString length)', () => {
    const buf = syntheticHeader({ sessionName: 'Fábrica 工場', saveName: 'Slot ✓' }).toArrayBuffer();
    const h = readHeader(buf);
    expect(h.sessionName).toBe('Fábrica 工場');
    expect(h.saveName).toBe('Slot ✓');
  });

  it('decodes Latin-1 bytes the way the library does', () => {
    const buf = syntheticHeader({ sessionName: 'Café' }).toArrayBuffer();
    expect(readHeader(buf).sessionName).toBe('Café');
  });

  it('converts .NET ticks to ISO UTC', () => {
    const ms = BigInt(Date.UTC(2026, 10, 20, 3, 12, 44));
    const ticks = 621355968000000000n + ms * 10000n;
    expect(readHeader(syntheticHeader({ ticks }).toArrayBuffer()).saveDateTime).toBe('2026-11-20T03:12:44.000Z');
  });

  it('reads the mod flag and metadata', () => {
    const h = readHeader(syntheticHeader({ modded: true, modMetadata: '{"Mods":[]}' }).toArrayBuffer());
    expect(h.isModdedSave).toBe(true);
    expect(h.modMetadata).toBe('{"Mods":[]}');
  });

  it('falls back to a 16-hex body hash when the MD5 valid flag is 0', () => {
    const withBody = (body: number[]) => syntheticHeader({ md5: null }).raw(body).toArrayBuffer();
    const a = readHeader(withBody([1, 2, 3, 4])).saveDataHash;
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(readHeader(withBody([1, 2, 3, 4])).saveDataHash).toBe(a);
    expect(readHeader(withBody([1, 2, 3, 5])).saveDataHash).not.toBe(a);
  });

  it('reads a 1.0 header (type 13: no save name)', () => {
    const h = readHeader(syntheticHeader({ headerType: 13, saveVersion: 46 }).toArrayBuffer());
    expect(h.headerVersion).toBe(13);
    expect(h.saveName).toBe('');
    expect(h.saveIdentifier).toBe('abcDEF123_-xyz');
    expect(h.saveDataHash).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('readHeader failures', () => {
  it('not_a_save for something else', () => {
    expect(codeOf(() => readHeader(new ArrayBuffer(0)))).toBe('not_a_save');
    expect(codeOf(() => readHeader(new TextEncoder().encode('PK\u0003\u0004 this is a zip file, honest').buffer))).toBe(
      'not_a_save',
    );
    expect(codeOf(() => readHeader(new Uint8Array(4096).fill(0xff).buffer))).toBe('not_a_save');
    expect(codeOf(() => readHeader(new Uint8Array(8) as unknown as ArrayBuffer))).toBe('not_a_save');
  });

  it('truncated when the file stops inside the header', () => {
    const full = new Uint8Array(excerpt('Another-1-2'));
    for (const cut of [20, 60, 120]) {
      expect(codeOf(() => readHeader(full.slice(0, cut).buffer))).toBe('truncated');
    }
  });

  it('unsupported_version for saves from before 1.0 and header types newer than 14', () => {
    expect(codeOf(() => readHeader(syntheticHeader({ headerType: 15 }).toArrayBuffer()))).toBe('unsupported_version');
    for (const headerType of [9, 10, 11, 12]) {
      expect(codeOf(() => readHeader(syntheticHeader({ headerType, saveVersion: 46 }).toArrayBuffer()))).toBe(
        'unsupported_version',
      );
    }
    // U8 writes header type 13 too; the save version (< 46) is what marks it as pre-1.0.
    expect(codeOf(() => readHeader(syntheticHeader({ headerType: 13, saveVersion: 42 }).toArrayBuffer()))).toBe(
      'unsupported_version',
    );
    expect(codeOf(() => readHeader(syntheticHeader({ saveVersion: 45 }).toArrayBuffer()))).toBe('unsupported_version');
    expect(codeOf(() => readHeader(syntheticHeader({ headerType: 13, saveVersion: 46 }).toArrayBuffer()))).toBe('no error');
    expect(codeOf(() => readHeader(syntheticHeader({ saveIdentifier: '' }).toArrayBuffer()))).toBe('unsupported_version');
  });

  it('errors carry a code callers can test without instanceof', () => {
    try {
      readHeader(new HeaderWriter().int32(99).int32(1).int32(1).toArrayBuffer());
      expect.unreachable();
    } catch (e) {
      expect((e as { code?: string }).code).toBe('not_a_save');
      expect((e as Error).name).toBe('SaveReadError');
    }
  });
});
