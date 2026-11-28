import {
  buildExport,
  cloneWorldDecisions,
  parseExport,
  webStreamsGzipCodec,
  type ByteCodec,
  type ExportEnvelope,
  type FavoritesRow,
  type SnapshotRow,
  type WorldDecisions,
} from '@satisfactories/model';
import { putAppMeta } from './tables';
import { prepareFromV10Value, type V10Loader } from './migrate';
import type { Repository } from './repository';
import type { DecisionsDb } from './db';

/** Snapshot of one world as the export carries it (matches `@satisfactories/snapshot-store`'s `ExportedSnapshot`). */
export type ExportedSnapshot = { snapshot: SnapshotRow; tables: Record<string, unknown[]> };

/** The parts of the snapshot store export/import needs. Optional: with none, snapshots export as null. */
export type SnapshotPort = {
  exportSnapshotTables(saveIdentifier: string): Promise<ExportedSnapshot | null>;
  importSnapshotTables(saveIdentifier: string, data: ExportedSnapshot | null): Promise<void>;
};

export const EXPORT_EXTENSION = '.satisfactories.json.gz';
export const DEFAULT_REFERENCE_DATASET_ID = 'default';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** `satisfactories-YYYY-MM-DD.satisfactories.json.gz`, local date. */
export function exportFilename(date = new Date()): string {
  return `satisfactories-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}${EXPORT_EXTENSION}`;
}

export type ExportResult = {
  bytes: Uint8Array;
  /** Uncompressed JSON size, for reporting. */
  jsonBytes: number;
  filename: string;
  envelope: ExportEnvelope;
  exportedAt: string;
};

export type ExportOptions = {
  repo: Repository;
  appVersion: string;
  snapshots?: SnapshotPort;
  codec?: ByteCodec;
  now?: () => Date;
  referenceDatasetId?: string;
  /** Default true: record `app_meta.last_export_at`. */
  recordExport?: boolean;
};

/**
 * Every world (drafts included) → `buildExport()` → gzip. Worlds linked to a save carry their
 * current snapshot. The command log stays on the device: `decisions.command_log` is always
 * empty in the file, and import starts a fresh log from a base checkpoint.
 */
export async function exportAll(opts: ExportOptions): Promise<ExportResult> {
  const codec = opts.codec ?? webStreamsGzipCodec;
  const date = (opts.now ?? (() => new Date()))();
  const exportedAt = date.toISOString();
  await opts.repo.idle();
  const { worlds, favorites } = opts.repo.current();
  const entries: Array<{ decisions: WorldDecisions; snapshot: ExportedSnapshot | null }> = [];
  for (const d of worlds) {
    const decisions = { ...cloneWorldDecisions(d), command_log: [] };
    const saveId = d.world?.save_identifier ?? null;
    const snapshot = saveId && opts.snapshots ? await opts.snapshots.exportSnapshotTables(saveId) : null;
    entries.push({ decisions, snapshot });
  }
  const envelope = buildExport({
    appVersion: opts.appVersion,
    exportedAt,
    reference: { datasetId: opts.referenceDatasetId ?? DEFAULT_REFERENCE_DATASET_ID },
    favorites,
    worlds: entries,
  });
  const json = new TextEncoder().encode(JSON.stringify(envelope));
  const bytes = await codec.compress(json);
  if (opts.recordExport !== false) await recordExport(opts.repo.db, exportedAt);
  return { bytes, jsonBytes: json.byteLength, filename: exportFilename(date), envelope, exportedAt };
}

/** Set `app_meta.last_export_at` (call after the file was actually saved). */
export async function recordExport(db: DecisionsDb, at: string): Promise<void> {
  await db.transaction('rw', db.app_meta, () => putAppMeta(db, { key: 'last_export_at', value: at }));
}

export type PreparedImport = {
  kind: 'export' | 'legacy-backup';
  worlds: WorldDecisions[];
  favorites: FavoritesRow;
  /** Export files only: snapshot per linked save identifier (null = the world had none). */
  snapshots: Map<string, ExportedSnapshot | null>;
  /** Legacy backups carry the active world id; exports don't. */
  activeWorldId: string | null;
  summary: { worlds: number; factories: number; drafts: number; snapshots: number };
};

export type ImportFileInput = { name: string; bytes: Uint8Array };

function isGzip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Read a `.satisfactories.json.gz` export or a legacy `satisfactories-backup-*.json` (v10
 * envelope → v10 migrations → `v10ToDecisionsV1`). Validates everything; writes nothing.
 */
export async function parseImportFile(
  file: ImportFileInput,
  opts: { loadV10: V10Loader; codec?: ByteCodec },
): Promise<PreparedImport> {
  const codec = opts.codec ?? webStreamsGzipCodec;
  let text: string;
  try {
    const plain = isGzip(file.bytes) ? await codec.decompress(file.bytes) : file.bytes;
    text = new TextDecoder().decode(plain);
  } catch {
    throw new Error(`Couldn't read ${file.name}: it isn't a valid gzip file.`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Couldn't read ${file.name}: it isn't valid JSON.`);
  }

  if (typeof json === 'object' && json !== null && (json as { format?: unknown }).format === 'satisfactories-export') {
    let env: ExportEnvelope;
    try {
      env = parseExport(json);
    } catch (err) {
      throw new Error(`${file.name} isn't a valid Satisfactories export: ${err instanceof Error ? err.message : err}`);
    }
    const snapshots = new Map<string, ExportedSnapshot | null>();
    const worlds = env.worlds.map((w) => {
      const d = { ...cloneWorldDecisions(w.decisions), command_log: [] };
      const saveId = d.world?.save_identifier;
      if (saveId) snapshots.set(saveId, w.snapshot as ExportedSnapshot | null);
      return d;
    });
    const favorites = env.favorites
      ? { ...env.favorites, world_id: null }
      : { world_id: null, items: [], factories: [] };
    return {
      kind: 'export',
      worlds,
      favorites,
      snapshots,
      activeWorldId: null,
      summary: summarize(worlds, [...snapshots.values()].filter(Boolean).length),
    };
  }

  let prepared;
  try {
    prepared = prepareFromV10Value(json, file.name, opts.loadV10);
  } catch (err) {
    throw new Error(`${file.name} isn't a Satisfactories backup or export: ${err instanceof Error ? err.message : err}`);
  }
  return {
    kind: 'legacy-backup',
    worlds: prepared.worlds,
    favorites: prepared.favorites,
    snapshots: new Map(),
    activeWorldId: prepared.envelope.worldId,
    summary: summarize(prepared.worlds, 0),
  };
}

function summarize(worlds: WorldDecisions[], snapshots: number): PreparedImport['summary'] {
  return {
    worlds: worlds.length,
    factories: worlds.reduce((n, w) => n + w.factories.length, 0),
    drafts: worlds.reduce((n, w) => n + w.drafts.length, 0),
    snapshots,
  };
}

/**
 * Replace every world on this device with the prepared import. Snapshots for included worlds
 * are written first (each in its own SQLite transaction; they live in a different store), then
 * all decisions are replaced in one Dexie transaction. If a snapshot write fails, decisions
 * are not touched.
 */
export async function applyImport(
  prepared: PreparedImport,
  opts: { repo: Repository; snapshots?: SnapshotPort },
): Promise<void> {
  if (opts.snapshots) {
    for (const [saveId, data] of prepared.snapshots) {
      await opts.snapshots.importSnapshotTables(saveId, data);
    }
  }
  await opts.repo.replaceAll({ worlds: prepared.worlds, favorites: prepared.favorites });
}

/**
 * Parse, confirm, apply. `confirm` gets the summary and returns false to cancel (the UI shows
 * "This replaces all worlds on this device"). Returns null when cancelled.
 */
export async function importFile(
  file: ImportFileInput,
  opts: {
    repo: Repository;
    loadV10: V10Loader;
    snapshots?: SnapshotPort;
    codec?: ByteCodec;
    confirm: (prepared: PreparedImport) => boolean | Promise<boolean>;
  },
): Promise<PreparedImport | null> {
  const prepared = await parseImportFile(file, opts);
  if (!(await opts.confirm(prepared))) return null;
  await applyImport(prepared, opts);
  return prepared;
}
