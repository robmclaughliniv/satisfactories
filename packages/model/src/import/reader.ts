import type { SaveHeader } from './header';

/** Progress from inside a parse, as the library reports it. */
export type ParseProgress = {
  /** 0..1, or null when the library gives a message with no fraction. */
  fraction: number | null;
  message: string | null;
};

/** What `throwErrors: false` let through: counted, never thrown. */
export type ParseWarnings = {
  /** Objects the library kept as raw bytes because it could not parse them. */
  rawBytesObjects: number;
  /** Objects with bytes left over after their known properties (partial objects). */
  trailingDataObjects: number;
  /** Distinct warning messages, capped by the reader (first 200). */
  messages: string[];
  /** Every warning, including ones past the cap. */
  total: number;
};

/**
 * A parsed save. `TSave` is the library's own save object
 * (`@etothepii/satisfactory-file-parser` 4.1.2, D-6a); `@satisfactories/model` never imports it.
 */
export type ParsedSave<TSave = unknown> = {
  save: TSave;
  warnings: ParseWarnings;
  /** Inflated body size in bytes. */
  decompressedBytes: number;
  /** Wall time of the whole parse in milliseconds. */
  parseMs: number;
};

export type ParseSaveOptions = {
  onProgress?: (progress: ParseProgress) => void;
};

/**
 * What `@satisfactories/sav-parser` provides (Step 6 Track 1a). The parser package does not
 * import `@satisfactories/model` (spec §11), so it implements this shape structurally; the
 * importer and the snapshot-store worker check it with `satisfies SaveReader<RawSave>`.
 */
export interface SaveReader<TSave = unknown> {
  /** Reads the header only. Must not inflate the body; budget < 10 ms. Throws `SaveReadError` on a file that isn't a save. */
  readHeader(buffer: ArrayBuffer): SaveHeader;
  /** Full parse with `throwErrors: false`. Rejects only when the body can't be read at all (e.g. truncated). */
  parseSave(buffer: ArrayBuffer, opts?: ParseSaveOptions): Promise<ParsedSave<TSave>>;
}

/** Why a reader gave up. Mirrors the failure codes in `ImportErrorCode` that come from the parser. */
export type SaveReadErrorCode = 'not_a_save' | 'unsupported_version' | 'truncated' | 'parse_failed';

/**
 * Shape of the error a `SaveReader` throws: an `Error` with a `code`. Name the class
 * `SaveReadError` in sav-parser; callers test `code`, not `instanceof`, since the class lives in
 * another package.
 */
export type SaveReadErrorLike = Error & { code: SaveReadErrorCode };
