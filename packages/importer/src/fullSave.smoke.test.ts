/**
 * Opt-in smoke test on a whole parsed save. Skipped unless IMPORTER_SAVE_JSON points at JSON
 * written from `Parser.ParseSave(...)` (the library's save object). No save files are committed;
 * Track 1d's fixtures and golden reports replace this in Track 2.
 *
 *   IMPORTER_SAVE_JSON=/path/save.json pnpm --filter @satisfactories/importer test
 */
import { readFileSync } from 'node:fs';
import { ImportReportSchema, SnapshotRowSchema } from '@satisfactories/model';
import { dataset } from '@satisfactories/reference';
import { describe, expect, it } from 'vitest';
import { mapSave } from './mapSave';
import { header, opts, parsed } from './test/fixtures';

const file = process.env.IMPORTER_SAVE_JSON;

describe.skipIf(!file)('full save smoke', () => {
  it('maps without throwing and the report validates', () => {
    const save = JSON.parse(readFileSync(file!, 'utf8'));
    const { snapshot, tables, report } = mapSave(parsed(save), header(), dataset, opts());
    expect(ImportReportSchema.safeParse(report).success).toBe(true);
    expect(SnapshotRowSchema.omit({ status: true }).safeParse(snapshot).success).toBe(true);
    const summary = { ...report, unresolvedClasses: { ...report.unresolvedClasses, top: report.unresolvedClasses.top.slice(0, 15) } };
    console.log(JSON.stringify(summary, null, 1));
    console.log('edge direction unknown:', tables.edge!.filter((e) => !e.direction_known).length, 'of', tables.edge!.length);
  });
});
