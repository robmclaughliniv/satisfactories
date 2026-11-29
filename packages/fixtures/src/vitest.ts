import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ImportReportSchema, SaveHeaderSchema, type ImportReport, type SaveHeader } from '@satisfactories/model';
import { diffCounts, GOLDEN_VERSION, projectCounts, readGolden, updatingGoldens, writeGolden } from './golden';
import { localFixtures, readFixture, upstreamFixtures, type FixtureFile, type FixtureManifest } from './manifest';

export type FixtureImportResult = { header: SaveHeader; report: ImportReport };

/**
 * Runs one full import of a fixture and returns its header and report. Track 2 supplies this:
 * `readHeader` + `parseSave` from `@satisfactories/sav-parser`, then `mapSave` from
 * `@satisfactories/importer` with the bundled reference dataset.
 */
export type RunFixtureImport = (buffer: ArrayBuffer, fixture: FixtureFile) => Promise<FixtureImportResult>;

export type GoldenSuiteOptions = {
  /** Null until an importer exists; every test then skips with a note. */
  runImport: RunFixtureImport | null;
  /** Suite title. */
  title?: string;
  /** Tests only: another manifest and golden folder. */
  manifest?: FixtureManifest;
  goldenDir?: string;
};

/**
 * Registers the full-save tests:
 * - one per manifest fixture: import it and compare its counts with `fixtures/golden/<name>.json`.
 *   Skips when the file isn't downloaded (`pnpm fixtures:fetch`) or the golden is still `pending`.
 *   `UPDATE_GOLDENS=1` records the golden instead of comparing.
 * - one per `fixtures/local/*.sav`: import it, validate the report, and write
 *   `fixtures/local/<name>.report.json`. No golden.
 */
export function defineGoldenSuite({
  runImport,
  title = 'full-save fixtures',
  manifest,
  goldenDir,
}: GoldenSuiteOptions): void {
  describe(title, () => {
    for (const fixture of upstreamFixtures(manifest)) {
      it(`${fixture.name} matches its golden report`, async (ctx) => {
        if (!runImport) return ctx.skip('no importer wired in yet (Step 6 Track 2)');
        if (!fixture.present) return ctx.skip(`${fixture.entry?.file} not downloaded: run pnpm fixtures:fetch`);
        const entry = fixture.entry!;
        const result = await runImport(readFixture(fixture), fixture);
        const header = SaveHeaderSchema.parse(result.header);
        const report = ImportReportSchema.parse(result.report);
        const counts = projectCounts(header, report);

        if (updatingGoldens()) {
          const path = writeGolden(
            {
              goldenVersion: GOLDEN_VERSION,
              fixture: fixture.name,
              sha256: entry.sha256,
              status: 'recorded',
              reportVersion: report.reportVersion,
              counts,
            },
            goldenDir,
          );
          await ctx.annotate(`recorded ${path}`);
          return;
        }

        const golden = readGolden(fixture.name, goldenDir);
        if (!golden) throw new Error(`No golden for ${fixture.name}: add fixtures/golden/${fixture.name}.json`);
        if (golden.sha256 !== entry.sha256) {
          throw new Error(`Golden for ${fixture.name} was recorded from another file; re-record with UPDATE_GOLDENS=1`);
        }
        if (golden.status === 'pending') return ctx.skip(`golden pending: record it with UPDATE_GOLDENS=1 pnpm test`);
        expect(diffCounts(golden.counts, counts)).toEqual([]);
      });
    }

    for (const fixture of localFixtures()) {
      it(`local ${fixture.name} imports`, async (ctx) => {
        if (!runImport) return ctx.skip('no importer wired in yet (Step 6 Track 2)');
        const result = await runImport(readFixture(fixture), fixture);
        const header = SaveHeaderSchema.parse(result.header);
        const report = ImportReportSchema.parse(result.report);
        const out = join(dirname(fixture.path), `${fixture.name}.report.json`);
        writeFileSync(out, `${JSON.stringify({ header, report }, null, 2)}\n`);
        await ctx.annotate(`report written to ${out}`);
      });
    }
  });
}
