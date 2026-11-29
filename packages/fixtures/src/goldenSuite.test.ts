// defineGoldenSuite against a stand-in manifest whose fixtures exist: one golden recorded
// (compared and passing), one pending (skipped), plus UPDATE_GOLDENS recording in the
// pending case when run with it.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { GOLDEN_VERSION, projectCounts, readGolden, sha256Hex, writeGolden, type FixtureManifest } from './index';
import { defineGoldenSuite } from './vitest';
import { sampleHeader, sampleReport } from './test/sample';

const dir = mkdtempSync(join(tmpdir(), 'sf-golden-'));
const goldenDir = join(dir, 'golden');
mkdirSync(goldenDir);
process.env.SATISFACTORIES_FIXTURES_DIR = dir;

const entry = (name: string, bytes: Uint8Array) => {
  writeFileSync(join(dir, `${name}.sav`), bytes);
  return { name, file: `${name}.sav`, bytes: bytes.length, sha256: sha256Hex(bytes), game: 'test', notes: '' };
};
const matched = entry('Matched', new Uint8Array([1, 2, 3]));
const pending = entry('Pending', new Uint8Array([4, 5]));

const manifest: FixtureManifest = {
  manifestVersion: 1,
  source: { repo: 'test/test', license: 'MIT', ref: 'v0', commit: '0'.repeat(40), path: 'src' },
  fixtures: [matched, pending],
};

writeGolden(
  {
    goldenVersion: GOLDEN_VERSION,
    fixture: 'Matched',
    sha256: matched.sha256,
    status: 'recorded',
    reportVersion: sampleReport.reportVersion,
    counts: projectCounts(sampleHeader, sampleReport),
  },
  goldenDir,
);
writeGolden({ goldenVersion: GOLDEN_VERSION, fixture: 'Pending', sha256: pending.sha256, status: 'pending' }, goldenDir);

const imported: string[] = [];
defineGoldenSuite({
  title: 'stand-in goldens',
  manifest,
  goldenDir,
  runImport: async (_buffer, fixture) => {
    imported.push(fixture.name);
    return { header: sampleHeader, report: sampleReport };
  },
});

it('imported both present fixtures and left the pending golden pending', () => {
  expect(imported).toEqual(['Matched', 'Pending']);
  expect(readGolden('Pending', goldenDir)!.status).toBe(process.env.UPDATE_GOLDENS ? 'recorded' : 'pending');
});
