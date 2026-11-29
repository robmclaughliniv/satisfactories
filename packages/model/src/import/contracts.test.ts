import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  IMPORT_REPORT_VERSION,
  IMPORT_STAGES,
  ImportProgressSchema,
  ImportResultSchema,
  SaveHeaderSchema,
  type ImportReport,
  type ImportResult,
  type ImportSave,
  type MapSave,
  type ParsedSave,
  type SaveHeader,
  type SaveReader,
} from './index';
import type { SnapshotInput, SnapshotTables } from '../snapshot/input';

const header: SaveHeader = {
  headerVersion: 14,
  saveVersion: 60,
  buildVersion: 520140,
  saveName: 'L33 Andarr_autosave_0',
  mapName: 'Persistent_Level',
  sessionName: 'L33 Andarr',
  playDurationSeconds: 66874,
  saveDateTime: '2026-11-20T03:12:44.000Z',
  saveIdentifier: 'Huq--U6-Kl6ROi2-s64IHg',
  saveDataHash: 'e5ea511b80ce6a4c776b7a6222707ca8',
  isCreativeModeEnabled: false,
  isModdedSave: false,
  modMetadata: null,
};

const report: ImportReport = {
  reportVersion: IMPORT_REPORT_VERSION,
  tables: { buildable: 3, component: 6, edge: 2 },
  categories: { production: 2, logistics: 1 },
  unresolvedClasses: { top: [], distinct: 0, total: 0 },
  unresolvedProductionShare: 0,
  partial: { buildables: 0, components: 1 },
  ports: { connected: 4, unconnected: 1, partial: 1 },
  unknownObjects: { total: 1, stored: 1 },
  foundations: { lightweightInstances: 970, tiled: 900, otherArchitecture: 70 },
  provisionalTransport: { included: true, missingPaths: ['BP_Train_C.properties.TimeTable'] },
  warnings: { total: 1678, rawBytesObjects: 0, trailingDataObjects: 1678, sample: [] },
  hasMods: false,
  reference: { datasetId: 'satisfactory-tools-1.2', buildVersion: 520140, saveIsNewer: false },
  mapTimings: { buildable: 4.2, component: 3.1 },
};

const timings = { headerMs: 1, parseMs: 114, mapMs: 20, writeMs: 40, totalMs: 180, peakWorkerMemoryMb: null };

describe('import contracts', () => {
  it('accepts each ImportResult variant', () => {
    const results: ImportResult[] = [
      { status: 'imported', saveIdentifier: header.saveIdentifier, snapshotId: 's1', header, report, timings },
      {
        status: 'unchanged',
        saveIdentifier: header.saveIdentifier,
        snapshotId: 's1',
        header,
        timings: { headerMs: 1, parseMs: null, mapMs: null, writeMs: null, totalMs: 2, peakWorkerMemoryMb: null },
      },
      {
        status: 'failed',
        header,
        error: { code: 'truncated', stage: 'parse', message: 'body ended at byte 1024' },
        timings: { ...timings, mapMs: null, writeMs: null },
      },
      {
        status: 'imported',
        saveIdentifier: 'N2waYk9hBeCDCcOYE6FNMQ',
        snapshotId: 's2',
        header: { ...header, isModdedSave: true, modMetadata: '{"Mods":[]}' },
        report: { ...report, hasMods: true },
        timings,
      },
    ];
    for (const r of results) expect(ImportResultSchema.parse(r)).toEqual(r);
  });

  it('round-trips through JSON (Copy report, postMessage)', () => {
    const r: ImportResult = { status: 'imported', saveIdentifier: 'x', snapshotId: 's', header, report, timings };
    expect(ImportResultSchema.parse(JSON.parse(JSON.stringify(r)))).toEqual(r);
  });

  it('rejects an uppercase hash and an empty save identifier', () => {
    expect(SaveHeaderSchema.safeParse({ ...header, saveDataHash: 'E5EA' }).success).toBe(false);
    expect(SaveHeaderSchema.safeParse({ ...header, saveIdentifier: '' }).success).toBe(false);
  });

  it('only parse carries a fraction, stages are ordered', () => {
    expect(IMPORT_STAGES).toEqual(['header', 'parse', 'map', 'write', 'done']);
    expect(ImportProgressSchema.parse({ stage: 'parse', fraction: 0.5, message: null }).fraction).toBe(0.5);
    expect(ImportProgressSchema.safeParse({ stage: 'parse', fraction: 2, message: null }).success).toBe(false);
  });

  it('function signatures line up', () => {
    type Lib = { levels: unknown[] };
    const reader: SaveReader<Lib> = {
      readHeader: () => header,
      parseSave: async () => ({
        save: { levels: [] },
        warnings: { rawBytesObjects: 0, trailingDataObjects: 0, messages: [], total: 0 },
        decompressedBytes: 0,
        parseMs: 0,
      }),
    };
    expectTypeOf(reader.parseSave).returns.resolves.toEqualTypeOf<ParsedSave<Lib>>();
    expectTypeOf<ReturnType<MapSave<Lib, { id: string }>>>().toEqualTypeOf<{
      snapshot: SnapshotInput;
      tables: SnapshotTables;
      report: ImportReport;
    }>();
    expectTypeOf<ImportSave>().returns.resolves.toEqualTypeOf<ImportResult>();
  });
});
