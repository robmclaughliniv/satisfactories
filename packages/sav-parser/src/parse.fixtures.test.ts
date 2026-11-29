import { Parser } from '@etothepii/satisfactory-file-parser';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MIN_SAVE_VERSION, parseSave, readHeader, SaveReadError } from './index';
import { toArrayBuffer } from './test/helpers';

/**
 * Opt-in full-save tests. Whole saves are never committed: they come from `pnpm fixtures:fetch`
 * (Track 1d, into `<repo>/fixtures/`), Rob's own saves in `<repo>/fixtures/local/`, or any
 * folder named by `SAV_FIXTURES_DIR`. With none present, every test here is skipped.
 */
const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const dirs = [process.env.SAV_FIXTURES_DIR, join(repoRoot, 'fixtures'), join(repoRoot, 'fixtures', 'local')].filter(
  (d): d is string => !!d && existsSync(d) && statSync(d).isDirectory(),
);
const files = [...new Set(dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.sav')).map((f) => join(d, f))))];

/** Counts from the spike (round 1 table, same library and options) for the public fixtures. */
const SPIKE_COUNTS: Record<string, { objects: number; trailingData: number; rawBytes: number }> = {
  'Another-1-2.sav': { objects: 1066, trailingData: 115, rawBytes: 0 },
  'Ported-11-to-12-Exp.sav': { objects: 2784, trailingData: 384, rawBytes: 0 },
  'Fresh-1.1-Dismantled.sav': { objects: 1465, trailingData: 123, rawBytes: 0 },
  'Release-032.sav': { objects: 6853, trailingData: 2172, rawBytes: 0 },
  'pep-modtest-1.sav': { objects: 135, trailingData: 54, rawBytes: 0 },
  'Dunarr-019.sav': { objects: 31388, trailingData: 15079, rawBytes: 1 },
};

describe.skipIf(files.length === 0)('full saves (fixtures present)', () => {
  for (const file of files) {
    const name = file.split(/[\\/]/).pop()!;
    it(`${name}: header matches the library, parse succeeds (or pre-1.0 is rejected)`, async () => {
      const buffer = toArrayBuffer(readFileSync(file));
      const lib = Parser.ParseSave(name, buffer.slice(0), { throwErrors: false }).header;
      if (lib.saveVersion < MIN_SAVE_VERSION) {
        expect(() => readHeader(buffer)).toThrow(SaveReadError);
        await expect(parseSave(buffer)).rejects.toMatchObject({ code: 'unsupported_version' });
        console.log(`${name}: S${lib.saveVersion} is pre-1.0, rejected as unsupported_version`);
        return;
      }
      const header = readHeader(buffer);

      expect(header.headerVersion).toBe(lib.saveHeaderType);
      expect(header.saveVersion).toBe(lib.saveVersion);
      expect(header.buildVersion).toBe(lib.buildVersion);
      expect(header.saveName).toBe(lib.saveName ?? '');
      expect(header.mapName).toBe(lib.mapName);
      expect(header.sessionName).toBe(lib.sessionName);
      expect(header.playDurationSeconds).toBe(lib.playDurationSeconds);
      expect(Date.parse(header.saveDateTime)).toBe(Number(lib.saveDateTime));
      expect(header.saveIdentifier).toBe(lib.saveIdentifier);
      if (lib.consistencyHashBytes?.isValid) {
        expect(header.saveDataHash).toBe(lib.consistencyHashBytes.hash!.map((b) => b.toString(16).padStart(2, '0')).join(''));
      }
      expect(header.isCreativeModeEnabled).toBe(lib.creativeModeEnabled ?? false);
      expect(header.isModdedSave).toBe(!!lib.isModdedSave);
      expect(header.modMetadata).toBe(lib.rawModMetadataString || null);

      const raw = await parseSave(buffer);
      const objects = Object.values(raw.save.levels).reduce((n, l) => n + l.objects.length, 0);
      expect(raw.decompressedBytes).toBeGreaterThan(buffer.byteLength);
      const expected = SPIKE_COUNTS[name];
      if (expected) {
        expect({ objects, trailingData: raw.warnings.trailingDataObjects, rawBytes: raw.warnings.rawBytesObjects }).toEqual(
          expected,
        );
      }
      console.log(
        `${name}: H${header.headerVersion}/S${header.saveVersion}/B${header.buildVersion} ` +
          `${(buffer.byteLength / 1e6).toFixed(2)} MB -> ${(raw.decompressedBytes / 1e6).toFixed(1)} MB, ` +
          `${objects} objects, trailing ${raw.warnings.trailingDataObjects}, raw ${raw.warnings.rawBytesObjects}, ` +
          `warnings ${raw.warnings.total}, parse ${raw.parseMs.toFixed(0)} ms`,
      );
    }, 120_000);
  }
});
