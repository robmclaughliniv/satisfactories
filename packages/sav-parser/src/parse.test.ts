import { Parser, UnsupportedVersionError, type SatisfactorySave } from '@etothepii/satisfactory-file-parser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deflateSync } from 'node:zlib';
import { parseSave, SaveReadError, walkChunks, WARNING_MESSAGE_CAP, type SaveReadErrorCode } from './index';
import { readHeaderAt } from './header';
import { chunkHeader, excerpt, syntheticHeader } from './test/helpers';

async function codeOf(p: Promise<unknown>): Promise<SaveReadErrorCode | 'no error' | 'other error'> {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return e instanceof SaveReadError ? e.code : 'other error';
  }
}

/** A header followed by one well-formed chunk whose zlib payload is `payload` deflated. */
function saveWithBody(payload: Uint8Array, opts: { breakZlib?: boolean } = {}): ArrayBuffer {
  const z = new Uint8Array(deflateSync(payload));
  if (opts.breakZlib) z.fill(0x5a, 2);
  return syntheticHeader().raw(chunkHeader(z.length, payload.length)).raw(z).toArrayBuffer();
}

function fakeSave(objects: Array<Record<string, unknown>>): SatisfactorySave {
  return { levels: { Persistent_Level: { name: 'Persistent_Level', objects } } } as unknown as SatisfactorySave;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('chunk walk (no inflate)', () => {
  it('sums chunk sizes on a well-formed body', () => {
    const payload = new Uint8Array(5000).fill(7);
    const buf = saveWithBody(payload);
    const { bodyOffset } = readHeaderAt(buf);
    expect(walkChunks(buf, bodyOffset)).toMatchObject({ chunks: 1, uncompressedBytes: 5000 });
  });

  it('walks the real first chunk header in a committed excerpt', () => {
    const buf = excerpt('Another-1-2');
    const { bodyOffset } = readHeaderAt(buf);
    expect(() => walkChunks(buf, bodyOffset)).toThrow(/ends inside body chunk 1/);
  });
});

describe('parseSave failures', () => {
  it('truncated: a header-only excerpt (the body is cut after 2 KB)', async () => {
    const spy = vi.spyOn(Parser, 'ParseSave');
    expect(await codeOf(parseSave(excerpt('Another-1-2')))).toBe('truncated');
    expect(await codeOf(parseSave(excerpt('Release-032')))).toBe('truncated');
    expect(spy).not.toHaveBeenCalled(); // failed before the library inflated anything
  });

  it('truncated: header with no body', async () => {
    expect(await codeOf(parseSave(syntheticHeader().toArrayBuffer()))).toBe('truncated');
  });

  it('not_a_save: header followed by something that is not zlib chunks', async () => {
    const buf = syntheticHeader().raw(new Uint8Array(200).fill(1)).toArrayBuffer();
    expect(await codeOf(parseSave(buf))).toBe('not_a_save');
  });

  it('parse_failed: chunks are complete but the zlib data is damaged', async () => {
    const buf = saveWithBody(new Uint8Array(5000).fill(7), { breakZlib: true });
    expect(await codeOf(parseSave(buf))).toBe('parse_failed');
  });

  it('parse_failed: the body inflates but is not a save body', async () => {
    const buf = saveWithBody(new Uint8Array(5000).fill(7));
    expect(await codeOf(parseSave(buf))).toBe('parse_failed');
  });

  it('maps the library UnsupportedVersionError', async () => {
    vi.spyOn(Parser, 'ParseSave').mockImplementation(() => {
      throw new UnsupportedVersionError('too old');
    });
    expect(await codeOf(parseSave(saveWithBody(new Uint8Array(10))))).toBe('unsupported_version');
  });

  it('restores console.warn even when the library throws', async () => {
    const before = console.warn;
    vi.spyOn(Parser, 'ParseSave').mockImplementation(() => {
      console.warn('half way');
      throw new Error('boom');
    });
    expect(await codeOf(parseSave(saveWithBody(new Uint8Array(10))))).toBe('parse_failed');
    expect(console.warn).toBe(before);
  });
});

describe('parseSave warnings and progress (library stubbed)', () => {
  it('collects warnings instead of printing them: distinct, capped, totalled', async () => {
    const original = console.warn;
    const printed = vi.fn();
    console.warn = printed;
    try {
    vi.spyOn(Parser, 'ParseSave').mockImplementation(() => {
      for (let i = 0; i < 1000; i++) console.warn(`data of object Build_${i} could not be read fully.`);
      for (let i = 0; i < 50; i++) console.warn('same line');
      console.warn(new Error('an error object'));
      return fakeSave([]);
    });
    const { warnings } = await parseSave(saveWithBody(new Uint8Array(10)));
    expect(warnings.total).toBe(1051);
    expect(warnings.messages).toHaveLength(WARNING_MESSAGE_CAP);
    expect(new Set(warnings.messages).size).toBe(WARNING_MESSAGE_CAP);
      expect(printed).not.toHaveBeenCalled();
      expect(console.warn).toBe(printed);
    } finally {
      console.warn = original;
    }
  });

  it('counts trailing-data and raw-bytes objects', async () => {
    vi.spyOn(Parser, 'ParseSave').mockImplementation(() =>
      fakeSave([
        { trailingData: [1, 2, 3], properties: {}, specialProperties: {} },
        { trailingData: [], properties: { mFoo: { name: 'mFoo', rawBytes: [0, 1] } }, specialProperties: {} },
        {
          trailingData: [9],
          properties: { mList: [{ value: { properties: { inner: { rawBytes: [] } } } }] },
          specialProperties: {},
        },
        { trailingData: [], properties: { mBytes: { value: [1, 2, 3, 4] } }, specialProperties: { type: 'Empty' } },
      ]),
    );
    const { warnings } = await parseSave(saveWithBody(new Uint8Array(10)));
    expect(warnings.trailingDataObjects).toBe(2);
    expect(warnings.rawBytesObjects).toBe(2);
  });

  it('reports progress as a 0..1 fraction with the library message', async () => {
    vi.spyOn(Parser, 'ParseSave').mockImplementation((_n, _b, o) => {
      o?.onDecompressedSaveBody?.(new ArrayBuffer(1234));
      o?.onProgressCallback?.(0.5, 'reading level [1/2]');
      o?.onProgressCallback?.(1.7);
      return fakeSave([]);
    });
    const progress: Array<{ fraction: number | null; message: string | null }> = [];
    const raw = await parseSave(saveWithBody(new Uint8Array(10)), { onProgress: (p) => progress.push(p) });
    expect(progress).toEqual([
      { fraction: 0, message: 'inflating save body' },
      { fraction: 0.5, message: 'reading level [1/2]' },
      { fraction: 1, message: null },
      { fraction: 1, message: 'parsed' },
    ]);
    expect(raw.decompressedBytes).toBe(1234);
    expect(raw.parseMs).toBeGreaterThanOrEqual(0);
  });

  it('passes throwErrors: false to the library', async () => {
    const spy = vi.spyOn(Parser, 'ParseSave').mockImplementation(() => fakeSave([]));
    await parseSave(saveWithBody(new Uint8Array(10)));
    expect(spy.mock.calls[0]?.[2]).toMatchObject({ throwErrors: false });
  });
});
