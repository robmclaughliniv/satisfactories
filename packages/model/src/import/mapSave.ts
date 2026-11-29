import type { SaveHeader } from './header';
import type { ParsedSave } from './reader';
import type { ImportReport } from './report';
import type { SnapshotInput, SnapshotTables } from '../snapshot/input';

/** Inputs to `mapSave` that don't come from the save itself. */
export type MapSaveOptions = {
  /** Id for the new `snapshot` row (the store's writer uses it as the file name). */
  snapshotId: string;
  /** ISO 8601. */
  importedAt: string;
  /** Size of the `.sav` in bytes. */
  fileSize: number;
  /** The file's `lastModified` as ISO 8601. */
  fileMtime: string;
  /** Read the provisional transport tables (Step 6 handoff §2). Default true. */
  includeProvisionalTransport?: boolean;
  /** Cap on stored `unknown_object` rows. Default 10 000. */
  unknownObjectCap?: number;
};

export type MapSaveResult = {
  snapshot: SnapshotInput;
  tables: SnapshotTables;
  report: ImportReport;
};

/**
 * `@satisfactories/importer`'s entry point (Track 1b). Pure: no worker, no DOM, no I/O.
 * `TSave` is the parser library's save type; `TReference` is `@satisfactories/reference`'s
 * `ReferenceDataset`. Both are type parameters so this package depends on neither.
 * Ids: assign `buildable.id` and `component.id` from 1 within the snapshot (see `RowIdSchema`).
 */
export type MapSave<TSave = unknown, TReference = unknown> = (
  raw: ParsedSave<TSave>,
  header: SaveHeader,
  reference: TReference,
  opts: MapSaveOptions,
) => MapSaveResult;
