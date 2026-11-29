# @satisfactories/sav-parser

Reads Satisfactory `.sav` files for the Step 6 import. **Zero app knowledge** (spec §11): this package
imports neither `@satisfactories/model` nor `@satisfactories/reference`, and nothing from `apps/web`.
The importer (`@satisfactories/importer`) turns what it returns into snapshot rows.

## API

| Export | What it does |
|---|---|
| `readHeader(buffer) → SaveHeader` | Our own `DataView` header reader. Never inflates the body. ~1 ms; budget < 10 ms (tested). Throws `SaveReadError`. |
| `parseSave(buffer, { onProgress }) → Promise<RawSave>` | Full parse with the pinned library, `throwErrors: false`. Collects warnings and counts partial objects instead of throwing. |
| `savReader` | `{ readHeader, parseSave }`: structurally model's `SaveReader<SatisfactorySave>`. Check it with `satisfies` where model is in scope (importer, snapshot-store worker). |
| `SaveReadError` | `Error` with `code`: `not_a_save` \| `unsupported_version` \| `truncated` \| `parse_failed`. Callers test `code`, not `instanceof`. |
| `walkChunks(buffer, bodyOffset)` | Walks the zlib chunk headers without inflating: chunk count, compressed and inflated size. |
| Library types | `SatisfactorySave`, `SaveEntity`, `SaveComponent`, `ObjectReference`, … re-exported (types only) so the importer codes against them through this package. |

`SaveHeader`, `RawSave` (= model's `ParsedSave<SatisfactorySave>`), `ParseWarnings` and `ParseProgress`
are declared here structurally, mirroring `packages/model/src/import/{header,reader}.ts`. A contract
change goes through Track 0 first, then here.

## Deviations (Step 6)

- **D-6a. Pinned dependency, not a fork.** `@etothepii/satisfactory-file-parser` at exactly **4.1.2**
  (MIT), wrapped behind `SaveReader`. Fork or vendor only when we need our first patch. No AGPL/GPL code.
- **D-6c.** `parseSave` is synchronous inside its promise; run it in the snapshot-store worker, never on
  the main thread.

## Behaviour worth knowing

- **Header** (`src/header.ts` has the field table): header types **10–14** are read; 13 (U8→1.0) and
  14 (1.1/1.2) are tested on real saves. Type > 14 → `unsupported_version` (newer than we know). Type < 10
  has no save identifier, which the snapshot store keys worlds by → `unsupported_version`. Save version
  < 29 (pre-U6, the library's floor) → `unsupported_version`. Newer save versions are read: 1.2 writes 60
  while the library's enum calls 58 "latest", and the spike parsed SV 60 fine.
- **`saveDataHash`** is the header's own MD5 of the body (header type 12+), lowercase hex. When the header
  has no valid MD5 (type < 12, or the valid flag is 0), it falls back to a 16-hex FNV-1a hash of the
  compressed body, so it can never collide with a real 32-hex MD5.
- **`saveName`** exists only from header type 14. Before that it is `''` (the slot name was the file name).
- **Strings** decode like the library: positive FString length = one byte per char (Latin-1), negative =
  UTF-16 code units.
- **Failing fast.** `parseSave` reads the header and walks every chunk header before the library inflates
  anything, so a cut-off file is `truncated` in a millisecond and a foreign body is `not_a_save`. Damaged
  zlib or a body the library can't read → `parse_failed`. The library's `UnsupportedVersionError` →
  `unsupported_version`.
- **Warnings.** With `throwErrors: false` the library reports problems through `console.warn`. While
  `parseSave` runs, those calls are captured (not printed: a big save can emit 100k+ lines): the first
  200 distinct messages are kept plus a total. `console.warn` is restored afterwards, even on a throw.
- **Partial objects.** After the parse it counts objects with `trailingData` (bytes left after their known
  properties) and objects with any `rawBytes` property in their tree. On every public fixture these match
  the spike's round 1 numbers exactly (see `SUPPORTED.md`).
- **Progress.** `{ fraction: 0, message: 'inflating save body' }` first, then the library's level
  progress (fraction clamped to 0..1), then `{ fraction: 1, message: 'parsed' }`.
- **Memory.** The library inflates the whole body into one buffer, then builds the object tree. Drop the
  input `ArrayBuffer` and the `RawSave` as soon as the importer is done with them.

## Tests

```sh
pnpm --filter @satisfactories/sav-parser test
```

- `header.test.ts`: the header reader against **committed header-only excerpts** in `test-data/` (the
  first 2 KB of three MIT test saves from etothepii4/satisfactory-file-parser `src/test/`), synthetic
  headers for UTF-16, ticks, mod flags, the hash fallback and header types 10–13, failure codes, and a
  speed assertion (median < 10 ms, also with a 64 MB body behind the header).
- `parse.test.ts`: failure codes on excerpts and synthetic bodies, plus warning capture, partial-object
  counts and progress with the library stubbed.
- `parse.fixtures.test.ts` (**opt-in**): every `.sav` in `<repo>/fixtures/` (from `pnpm fixtures:fetch`,
  Track 1d), `<repo>/fixtures/local/` (Rob's saves) or `$SAV_FIXTURES_DIR`. Cross-checks every header
  field against the library's own header parse and the spike's object / trailing / raw-bytes counts.
  Skipped when no fixtures are present. Whole saves are never committed (`.gitignore` here has `*.sav`).
