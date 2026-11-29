/**
 * Shapes this package returns. They mirror the Step 6 contracts in `@satisfactories/model`
 * (`src/import/header.ts`, `src/import/reader.ts`) structurally: this package must not import
 * `model`, `reference` or the app (spec §11), so the importer and the snapshot-store worker check
 * the match with `satisfies SaveReader<RawSave['save']>`.
 *
 * Keep these in step with model. If a contract has to change, that change goes through Track 0.
 */
import type { SatisfactorySave } from '@etothepii/satisfactory-file-parser';

/** The `.sav` header, read without inflating the body. Plain JSON values only. */
export type SaveHeader = {
  /** Header type, e.g. 14. */
  headerVersion: number;
  /** Save version, e.g. 60 on 1.2. */
  saveVersion: number;
  /** Game build (changelist), e.g. 520140. */
  buildVersion: number;
  saveName: string;
  mapName: string;
  sessionName: string;
  playDurationSeconds: number;
  /** ISO 8601 UTC, converted from the header's .NET ticks. */
  saveDateTime: string;
  saveIdentifier: string;
  /** Lowercase hex. The header's MD5 of the body (header type 12+). */
  saveDataHash: string;
  isCreativeModeEnabled: boolean;
  isModdedSave: boolean;
  modMetadata: string | null;
};

export type ParseProgress = {
  fraction: number | null;
  message: string | null;
};

export type ParseWarnings = {
  rawBytesObjects: number;
  trailingDataObjects: number;
  messages: string[];
  total: number;
};

export type ParseSaveOptions = {
  onProgress?: (progress: ParseProgress) => void;
};

/** What `parseSave` resolves to: model's `ParsedSave<SatisfactorySave>`. */
export type RawSave = {
  save: SatisfactorySave;
  warnings: ParseWarnings;
  decompressedBytes: number;
  parseMs: number;
};

export type SaveReadErrorCode = 'not_a_save' | 'unsupported_version' | 'truncated' | 'parse_failed';
