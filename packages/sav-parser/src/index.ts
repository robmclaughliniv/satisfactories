/**
 * `@satisfactories/sav-parser`: reads Satisfactory `.sav` files. No app knowledge (spec §11):
 * this package imports neither `@satisfactories/model` nor `@satisfactories/reference`.
 *
 * - `readHeader(buffer)`: our own header reader, no inflate, about 1 ms.
 * - `parseSave(buffer, { onProgress })`: the full parse via `@etothepii/satisfactory-file-parser`
 *   pinned at exactly 4.1.2 (D-6a), with warnings counted instead of thrown.
 * - `savReader`: both, as one object matching model's `SaveReader<SatisfactorySave>`.
 */
import { parseSave } from './parse';
import { readHeader } from './header';

export { readHeader, MIN_HEADER_TYPE, MAX_HEADER_TYPE, MIN_SAVE_VERSION } from './header';
export { parseSave, WARNING_MESSAGE_CAP } from './parse';
export { walkChunks, type ChunkWalk } from './chunks';
export { SaveReadError, isSaveReadError } from './errors';
export type {
  ParseProgress,
  ParseSaveOptions,
  ParseWarnings,
  RawSave,
  SaveHeader,
  SaveReadErrorCode,
} from './types';

/** The pinned library version this package wraps (D-6a). */
export const PARSER_LIBRARY_VERSION = '4.1.2';

/** Structurally model's `SaveReader<SatisfactorySave>`; check with `satisfies` where model is in scope. */
export const savReader = { readHeader, parseSave } as const;

/**
 * The library's save types, re-exported so the importer (Track 1b) codes against them through
 * this package instead of depending on the library directly. Types only: no runtime surface.
 */
export type {
  SatisfactorySave,
  SatisfactorySaveHeader,
  Level,
  Levels,
  SaveObject,
  SaveEntity,
  SaveComponent,
  ObjectReference,
  AbstractBaseProperty,
  PropertiesMap,
  SpecialProperties,
} from '@etothepii/satisfactory-file-parser';
