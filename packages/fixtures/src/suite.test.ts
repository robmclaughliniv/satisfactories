// Exercises defineGoldenSuite with a stand-in importer, in a temp fixtures folder that holds
// one local save and none of the upstream ones.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defineGoldenSuite } from './vitest';
import { sampleHeader, sampleReport } from './test/sample';

const dir = mkdtempSync(join(tmpdir(), 'sf-suite-'));
mkdirSync(join(dir, 'local'));
writeFileSync(join(dir, 'local', 'Mine.sav'), new Uint8Array([9, 9, 9]));
process.env.SATISFACTORIES_FIXTURES_DIR = dir;

const seen: number[] = [];
defineGoldenSuite({
  title: 'stand-in importer',
  runImport: async (buffer) => {
    seen.push(buffer.byteLength);
    return { header: sampleHeader, report: sampleReport };
  },
});

it('ran only the local save and wrote its report', () => {
  expect(seen).toEqual([3]);
  const out = join(dir, 'local', 'Mine.report.json');
  expect(existsSync(out)).toBe(true);
  const written = JSON.parse(readFileSync(out, 'utf8'));
  expect(written.header.saveIdentifier).toBe('sample-id');
  expect(written.report.tables.buildable).toBe(3);
});
