import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  diffCounts,
  fixtureUrl,
  GOLDEN_DIR,
  localFixtures,
  projectCounts,
  readFixture,
  readGolden,
  readManifest,
  REPO_ROOT,
  sha256Hex,
  upstreamFixtures,
  writeGolden,
  type FixtureFile,
} from './index';
import { sampleHeader, sampleReport } from './test/sample';

const tmp = () => mkdtempSync(join(tmpdir(), 'sf-fixtures-'));
const savedDir = process.env.SATISFACTORIES_FIXTURES_DIR;
afterEach(() => {
  if (savedDir === undefined) delete process.env.SATISFACTORIES_FIXTURES_DIR;
  else process.env.SATISFACTORIES_FIXTURES_DIR = savedDir;
});

describe('manifest', () => {
  const manifest = readManifest();

  it('pins the three Step 6 saves to one upstream commit', () => {
    expect(manifest.source.repo).toBe('etothepii4/satisfactory-file-parser');
    expect(manifest.source.ref).toBe('v4.1.2');
    expect(manifest.fixtures.map((f) => f.file)).toEqual([
      'Another-1-2.sav',
      'Ported-11-to-12-Exp.sav',
      'Release-032.sav',
    ]);
    for (const f of manifest.fixtures) {
      expect(fixtureUrl(manifest, f)).toBe(
        `https://raw.githubusercontent.com/etothepii4/satisfactory-file-parser/${manifest.source.commit}/src/test/${f.file}`,
      );
    }
  });

  it('has unique names and a golden file for every fixture, recorded from the same bytes', () => {
    const names = manifest.fixtures.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
    for (const f of manifest.fixtures) {
      const golden = readGolden(f.name);
      expect(golden, `fixtures/golden/${f.name}.json`).not.toBeNull();
      expect(golden!.sha256).toBe(f.sha256);
    }
  });

  it('keeps whole saves out of git', () => {
    const ignore = readFileSync(join(REPO_ROOT, '.gitignore'), 'utf8');
    expect(ignore).toContain('fixtures/**/*.sav');
    expect(ignore).toContain('fixtures/local/');
  });
});

describe('fixture discovery', () => {
  it('reports upstream fixtures as absent until they are downloaded', () => {
    process.env.SATISFACTORIES_FIXTURES_DIR = tmp();
    const list = upstreamFixtures();
    expect(list).toHaveLength(3);
    expect(list.every((f) => f.kind === 'upstream' && !f.present)).toBe(true);
  });

  it('treats a file of the wrong size as absent', () => {
    const dir = tmp();
    process.env.SATISFACTORIES_FIXTURES_DIR = dir;
    writeFileSync(join(dir, 'Another-1-2.sav'), 'not the save');
    expect(upstreamFixtures().find((f) => f.name === 'Another-1-2')!.present).toBe(false);
  });

  it('lists local saves only, sorted, with no manifest entry', () => {
    const dir = tmp();
    process.env.SATISFACTORIES_FIXTURES_DIR = dir;
    expect(localFixtures()).toEqual([]);
    mkdirSync(join(dir, 'local'));
    writeFileSync(join(dir, 'local', 'L33 Andarr.sav'), 'x');
    writeFileSync(join(dir, 'local', 'CeedaPak.SAV'), 'x');
    writeFileSync(join(dir, 'local', 'CeedaPak.report.json'), '{}');
    expect(localFixtures().map((f) => [f.name, f.kind, f.entry])).toEqual([
      ['CeedaPak', 'local', null],
      ['L33 Andarr', 'local', null],
    ]);
  });

  it('readFixture returns an exact ArrayBuffer and rejects a hash mismatch', () => {
    const dir = tmp();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const path = join(dir, 'x.sav');
    writeFileSync(path, bytes);
    const entry = { name: 'x', file: 'x.sav', bytes: 4, sha256: sha256Hex(bytes), game: '', notes: '' };
    const ok: FixtureFile = { kind: 'upstream', name: 'x', path, present: true, entry };
    const buf = readFixture(ok);
    expect(buf).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(buf)]).toEqual([1, 2, 3, 4]);
    expect(() => readFixture({ ...ok, entry: { ...entry, sha256: '0'.repeat(64) } })).toThrow(/doesn't match/);
  });
});

describe('golden counts', () => {
  const counts = projectCounts(sampleHeader, sampleReport);

  it('keeps header identity, tables and categories, minus zeros, sorted', () => {
    expect(counts).toEqual({
      header: { saveIdentifier: 'sample-id', headerVersion: 14, saveVersion: 58, buildVersion: 481836 },
      tables: { buildable: 3, component: 6, edge: 2 },
      categories: { logistics: 1, production: 2 },
    });
    expect(Object.keys(counts.tables)).toEqual(['buildable', 'component', 'edge']);
  });

  it('diffs are empty on a match and name every difference', () => {
    expect(diffCounts(counts, structuredClone(counts))).toEqual([]);
    const actual = structuredClone(counts);
    actual.header.saveVersion = 60;
    actual.tables.buildable = 4;
    delete actual.tables.edge;
    actual.categories.storage = 2;
    expect(diffCounts(counts, actual)).toEqual([
      'header.saveVersion: expected 58, got 60',
      'tables.buildable: expected 3, got 4',
      'tables.edge: expected 2, got 0',
      'categories.storage: expected 0, got 2',
    ]);
  });

  it('round-trips a recorded golden', () => {
    const dir = tmp();
    const golden = {
      goldenVersion: 1 as const,
      fixture: 'Sample',
      sha256: 'a'.repeat(64),
      status: 'recorded' as const,
      reportVersion: 1,
      counts,
    };
    writeGolden(golden, dir);
    expect(readGolden('Sample', dir)).toEqual(golden);
    expect(readGolden('Missing', dir)).toBeNull();
  });

  it('ships pending goldens until Track 2 records them', () => {
    for (const f of readManifest().fixtures) {
      const g = readGolden(f.name, GOLDEN_DIR)!;
      expect(['pending', 'recorded']).toContain(g.status);
    }
  });
});
