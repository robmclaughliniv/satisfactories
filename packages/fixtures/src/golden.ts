import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { ImportReport, SaveHeader } from '@satisfactories/model';
import { GOLDEN_DIR } from './paths';

/** Counts only, so goldens survive changes to timings, warning text and class ordering. */
const CountMap = z.record(z.string(), z.number().int().nonnegative());

export const GoldenCountsSchema = z.object({
  /** Header fields that identify the file; a mismatch means the wrong save was read. */
  header: z.object({
    saveIdentifier: z.string(),
    headerVersion: z.number().int(),
    saveVersion: z.number().int(),
    buildVersion: z.number().int(),
  }),
  /** `report.tables` with zero counts dropped. */
  tables: CountMap,
  /** `report.categories` with zero counts dropped. */
  categories: CountMap,
});
export type GoldenCounts = z.infer<typeof GoldenCountsSchema>;

export const GOLDEN_VERSION = 1 as const;

const GoldenBase = z.object({
  goldenVersion: z.literal(GOLDEN_VERSION),
  fixture: z.string(),
  /** The fixture these counts were recorded from. A different file invalidates the golden. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

/** `pending` until Track 2 records it with `UPDATE_GOLDENS=1`. */
export const GoldenFileSchema = z.discriminatedUnion('status', [
  GoldenBase.extend({ status: z.literal('pending') }),
  GoldenBase.extend({
    status: z.literal('recorded'),
    /** `ImportReport.reportVersion` at recording time. */
    reportVersion: z.number().int(),
    counts: GoldenCountsSchema,
  }),
]);
export type GoldenFile = z.infer<typeof GoldenFileSchema>;

function nonZero(record: Partial<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of Object.keys(record).sort()) {
    const v = record[key];
    if (v) out[key] = v;
  }
  return out;
}

/** The part of an import that goldens compare. */
export function projectCounts(header: SaveHeader, report: ImportReport): GoldenCounts {
  return {
    header: {
      saveIdentifier: header.saveIdentifier,
      headerVersion: header.headerVersion,
      saveVersion: header.saveVersion,
      buildVersion: header.buildVersion,
    },
    tables: nonZero(report.tables),
    categories: nonZero(report.categories),
  };
}

/**
 * Differences as readable lines, e.g. `tables.buildable: expected 412, got 410`.
 * Empty when they match. A key missing on one side counts as 0.
 */
export function diffCounts(expected: GoldenCounts, actual: GoldenCounts): string[] {
  const out: string[] = [];
  for (const key of ['saveIdentifier', 'headerVersion', 'saveVersion', 'buildVersion'] as const) {
    if (expected.header[key] !== actual.header[key]) {
      out.push(`header.${key}: expected ${JSON.stringify(expected.header[key])}, got ${JSON.stringify(actual.header[key])}`);
    }
  }
  for (const group of ['tables', 'categories'] as const) {
    const keys = [...new Set([...Object.keys(expected[group]), ...Object.keys(actual[group])])].sort();
    for (const k of keys) {
      const e = expected[group][k] ?? 0;
      const a = actual[group][k] ?? 0;
      if (e !== a) out.push(`${group}.${k}: expected ${e}, got ${a}`);
    }
  }
  return out;
}

export function goldenPath(name: string, dir = GOLDEN_DIR): string {
  return join(dir, `${name}.json`);
}

/** The committed golden for a fixture, or null when there is no file. */
export function readGolden(name: string, dir = GOLDEN_DIR): GoldenFile | null {
  const path = goldenPath(name, dir);
  if (!existsSync(path)) return null;
  return GoldenFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

export function writeGolden(golden: GoldenFile, dir = GOLDEN_DIR): string {
  const path = goldenPath(golden.fixture, dir);
  writeFileSync(path, `${JSON.stringify(GoldenFileSchema.parse(golden), null, 2)}\n`);
  return path;
}

/** True when this run should record goldens instead of comparing (`UPDATE_GOLDENS=1`). */
export function updatingGoldens(): boolean {
  return process.env.UPDATE_GOLDENS === '1' || process.env.UPDATE_GOLDENS === 'true';
}
