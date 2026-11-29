import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { SnapshotTables } from '@satisfactories/model';
import { mapSave } from '@satisfactories/importer';
import { dataset } from '@satisfactories/reference';
import { savReader } from '@satisfactories/sav-parser';

export type ImportedSave = {
  name: string;
  sessionName: string;
  saveVersion: number;
  tables: SnapshotTables;
  timings: { parseMs: number; mapMs: number };
};

/** The same header → parse → map the app runs in its worker, minus the SQLite write (Node only). */
export async function importSaveFile(path: string): Promise<ImportedSave> {
  const bytes = readFileSync(path);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const header = savReader.readHeader(buffer);
  const t0 = performance.now();
  const raw = await savReader.parseSave(buffer);
  const t1 = performance.now();
  const { tables } = mapSave(raw, header, dataset, {
    snapshotId: `rules-${basename(path)}`,
    importedAt: '2026-01-01T00:00:00.000Z',
    fileSize: buffer.byteLength,
    fileMtime: header.saveDateTime,
  });
  const t2 = performance.now();
  return {
    name: basename(path).replace(/\.sav$/i, ''),
    sessionName: header.sessionName,
    saveVersion: header.saveVersion,
    tables,
    timings: { parseMs: Math.round(t1 - t0), mapMs: Math.round(t2 - t1) },
  };
}
