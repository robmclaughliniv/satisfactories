# @satisfactories/snapshot-store

Browser-only store for parsed save-game snapshots. SQLite (official `@sqlite.org/sqlite-wasm`)
runs in a dedicated module worker on the `opfs-sahpool` VFS, so it needs no COOP/COEP headers
and no `SharedArrayBuffer`. The main thread talks to it through Comlink.

It depends on `@satisfactories/model` for the row Zod schemas, `SNAPSHOT_SCHEMA_VERSION` and
`sql/snapshot.sql`. (Spec §11 lists only `model` and `parser` as packages; this package was
added as an approved deviation.)

## Layout

```
src/
  index.ts              public exports (client, errors, synthetic generator, types)
  client.ts             createSnapshotStore(): lazy worker + Comlink proxy, storage.persist()
  errors.ts             SnapshotLockedError, SnapshotNotOpenError, reviveError()
  types.ts              SnapshotTables, BBox, StoreStatus, OpenResult, WriteTimings, ...
  columns.ts            table → column list derived from the model Zod schemas
  synthetic.ts          seeded synthetic snapshots (small / large presets)
  sqlite.ts             sqlite-wasm type aliases
  worker/
    snapshot.worker.ts  worker entry: sqlite3InitModule + installOpfsSAHPoolVfs + Comlink.expose
    engine.ts           all worker state: VFS install, open/close, lock + memory fallback,
                        world folders, snapshot files, write path
    files.ts            FileStore: the sahpool pool or memdb behind one interface; pool capacity
    ddl.ts              splits snapshot.sql into manifest DDL, load DDL and post-load indexes
    db.ts               manifest schema / version check, bulk load, manifest flip, ATTACH
    queries.ts          read queries
scripts/
  bench.mjs             production-build benchmark in headless Chrome (see Benchmark)
```

## Row ids (schema v2)

Since Step 4c, `buildable` and `component` rows carry an integer `id` (their SQLite rowid,
`INTEGER PRIMARY KEY`). Whoever builds the snapshot (the parser in Step 6, the synthetic
generator today) assigns them, unique within that snapshot. Every column that points at a
buildable or a component holds that id: `component.parent_id`, the four `edge.*_id` columns,
`inventory_item.buildable_id`, `resource_node.extractor_id`, `station.buildable_id`. The
R*Tree id is `buildable.id`.

Ids are per snapshot and not stable across saves. Each row's own path stays in `key` (unique
per snapshot), so decisions and snapshot diffs match on `key`. The provisional logistics tables
(platform, timetable, drone and vehicle routes) still refer to stations, vehicles and ports by
key; they are small and get finalized after spike round 2.

A store that holds schema v1 files recreates them on open (`schemaReset`), as for any version
mismatch.

Schema v3 (Step 6, D-6d) adds `component.connection_state` (`connected` / `unconnected` /
`partial` on belt and pipe ports, `NULL` otherwise). v2 stores recreate on open the same way.
`SnapshotTables`, `SnapshotTableName` and `SnapshotInput` now live in `@satisfactories/model`
and are re-exported from here unchanged.

## Lifecycle

- `createSnapshotStore()` is free. The worker, the WASM module and the OPFS pool start on the
  first method call, so the app's startup bundle and startup work are unchanged.
- One folder per world inside the pool directory `/satisfactories-snapshots`:

  ```
  /worlds/<enc>/manifest.sqlite3          meta (schema version) + snapshot rows (current/previous)
  /worlds/<enc>/snap-<snapshot id>.sqlite3   one file per snapshot: every data table + its R*Tree
  ```

  `<enc>` is the `encodeURIComponent`-encoded identifier (plus `!'()*~`), so only
  `[A-Za-z0-9._%-]` reach a path. The manifest's `meta` maps each snapshot id to its file
  (`file:<id>`); a rewrite of the same id goes to `snap-<id>.2.sqlite3` and so on, so the old file
  stays readable until the flip.
- Write path: validate (dev) → new snap file → bulk load → `quick_check` → one small manifest
  transaction (rotate current → previous, record the file) → unlink the files the manifest no
  longer names. A failed load unlinks the half-written file and leaves the manifest as it was.
  Prune is a file delete, so the third write costs the same as the second.
- Bulk load (snap file only, never the manifest): `journal_mode=OFF`, `synchronous=OFF`, tables
  created without their composite primary keys, secondary indexes or R*Tree; those are built
  after the inserts (primary keys as `UNIQUE` indexes named `pk_<table>`, which still reject
  duplicates). The final commit runs with `synchronous=FULL`, so the file is on disk before the
  manifest points at it. Each snap file keeps the `snapshot_id` column, so queries and the export
  format are unchanged.
- Reads go to the current snapshot's file (opened lazily, one connection per file). An id the
  manifest doesn't name reads as empty. `compareWithPrevious()` and `debugQuery()` `ATTACH` the
  previous file (and the manifest) by its `file:…?vfs=opfs-sahpool` URI.
- `open(saveIdentifier)` creates the manifest if needed. If its schema version differs, the whole
  world folder is deleted and the manifest recreated (`{ recreated: true }`). A Step 4 single-file
  world (`/worlds/<enc>.sqlite3`) is deleted the same way, and snap files the manifest doesn't
  name (an interrupted write) are removed on open.
- Pool capacity: `installOpfsSAHPoolVfs` starts with 8 slots (`POOL_MIN_CAPACITY`). Before an
  open or a write the store calls `reserveMinimumCapacity(max(8, files + 4))`. One world needs at
  most 4 files at once: the manifest, its journal during a flip, and two snap files plus the one
  being written (snap files take no journal or temp slots).
- Connection pragmas: `journal_mode=DELETE`, `temp_store=MEMORY` (keeps temp files out of the
  pool), `foreign_keys=OFF` (the DDL declares none).

### Second tab

`opfs-sahpool` takes exclusive access handles, so only one tab can hold the pool. In the second
tab the VFS install fails with a lock error: `status()` reports `locked: true` and `open()`
rejects with `SnapshotLockedError`. The worker also takes the Web Lock `satisfactories-snapshot-pool`
first and skips the install while another tab holds it (a failed sahpool install tries to delete
the pool directory as cleanup). The app shows a non-blocking banner with a Retry button, and it
retries on window focus; `retryLock()` installs the pool once the other tab is gone, with no
reload.

### No OPFS

If the VFS can't be installed for any other reason, the store falls back to in-memory databases:
`status().persistent` and `open().persistent` are `false`, nothing throws, and the app shows a
banner. Data is lost when the worker stops.

## API (all async, via Comlink)

| Method | Notes |
| --- | --- |
| `status()` | VFS, persistent, locked, VFS error, SQLite version, open world, `storage.persisted()`, `storage.estimate()` |
| `retryLock()` | Try to take the pool again after a lock; returns the new status |
| `listWorlds()` / `deleteWorld(id)` | Manifests in the pool / unlink the world's folder |
| `open(id)` / `close()` | One open world at a time |
| `writeSnapshot(snapshot, tables, { validate? })` | New snap file, bulk load, manifest flip, unlink the dropped file. Zod validation defaults to on in dev only. Returns per-phase timings. Rewriting the current snapshot's id replaces it in place. |
| `getCurrentSnapshot()` / `getPreviousSnapshot()` / `listSnapshots()` | |
| `countByCategory(snapshotId)` / `tableCounts(snapshotId)` | |
| `snapshotTableRows(snapshotId)` | Every data-table row of one snapshot, keyed by table (Step 5 export) |
| `buildablesInBBox(snapshotId, bbox, categories?)` | R*Tree over every buildable; categories filter through the join |
| `compareWithPrevious()` | Row counts per table for current and previous, via `ATTACH` |
| `buildablesByKeys(snapshotId, keys)` | Chunked `IN` (500 keys) |
| `edgesTouching(snapshotId, buildableIds)` | Edges whose from or to buildable id (`buildable.id`) is in the list |
| `foundationTilesInBBox(snapshotId, bbox)` | 16 m tiles |
| `importSave(hint, buffer, opts?)` | Step 6 `.sav` import inside the worker (see below). The buffer is transferred; `onProgress` is proxied. Never rejects for save content or storage problems: returns `imported`, `unchanged` or `failed` with a typed code |
| `requestPersist()` | `navigator.storage.persist()` on the main thread (not exposed in workers). Never called automatically. |
| `debugQuery(sql, bind)` | Dev builds only; rejects in production |
| `terminate()` | Close the DB and stop the worker |

## Import pipeline (Step 6, D-6c)

`importSave` runs header → unchanged check → parse → map → write inside the worker that owns
SQLite, so the parsed tree and the rows never cross `postMessage`. The parser, importer and
reference data load lazily (`src/worker/importer.ts`, about 474 KB), the first time a world is
imported.

- **Unchanged:** same `saveIdentifier` and header body MD5 as the world's current snapshot.
  Header only, so no parse (under 100 ms). A cut-off file with an intact header also reads as
  unchanged; that is by design.
- **Failures:** `not_a_save`, `unsupported_version`, `truncated`, `parse_failed`,
  `map_failed`, `write_failed`, `store_locked`, `unknown`. A failed write discards the
  half-written file, so the previous snapshot stays current. Decisions are never touched here.
- **Options:** `fileMtime` (defaults to the header's save time), `validate` (defaults to the dev
  setting), `includeProvisionalTransport`.
- **Timings:** per stage. `peakWorkerMemoryMb` is null in Chrome, which doesn't expose
  `performance.memory` in workers; read peak memory in DevTools.

## Export helpers (Step 5)

`exportSnapshotTables(store, saveIdentifier)` returns `{ snapshot, tables }` for a world's
current snapshot, or null. `importSnapshotTables(store, saveIdentifier, data)` deletes the
world's DB and writes `data` as its only (current) snapshot; `null` just deletes it. Both use
only the public API and restore whichever world was open. The decisions store calls them to
put snapshots in `.satisfactories.json.gz`.

## Tests

`pnpm --filter @satisfactories/snapshot-store test` runs Vitest in Node against the in-memory
fallback (memdb, which supports `ATTACH` like the pool): manifest schema and version recreate,
the bulk load, rotation and file pruning, a failed load leaving nothing behind, orphan cleanup,
`ATTACH`, lock retry, every query, synthetic data passing Zod. The OPFS path (persist across a
reload, `ATTACH` on sahpool, lock banner and retry) is covered by the Playwright test in
`apps/web/e2e`.

## Benchmark

`pnpm --filter @satisfactories/snapshot-store bench` builds the web app, serves it with
`vite preview`, and drives `/?debug=snapshot` in headless Chrome with a fresh on-disk profile:
three large writes (first, rotation, rotation + prune) and the bbox query. Production build, so
Zod validation is off. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to a local Chrome or run
`playwright install chromium`. Flags: `--runs N`, `--preset small|large`, `--no-build`,
`--json out.json`, `--load '{"insertBatch":1}'` (bake bulk-load tuning into the build to compare
variants).

Numbers (cloud Linux VM, 4 cores, headless Chrome 158, large preset: 150k buildables, 300k
edges, 40k tiles, 20k components; median of 3):

| phase | main (Step 4) | Step 4b | Step 4c (integer ids) |
| --- | --- | --- | --- |
| first write | 22.1 s | 16.8 s | 8.2 s |
| second write (rotation) | 21.8 s | 16.9 s | 8.2 s |
| third write (rotation + prune) | 28.6 s | 16.9 s | 8.5 s |
| of which prune | 7.4 s | 0.2 s (file delete) | 0.07 s |
| bbox, R*Tree categories | 28 ms | 32 ms | 22 ms |
| bbox, all categories | 191 ms | 59 ms | 49 ms |

Where a write goes:

| part | Step 4b | Step 4c |
| --- | --- | --- |
| edge inserts | 5.9 s | 1.7 s |
| buildable inserts | 3.5 s | 2.7 s |
| primary-key indexes | 1.7 s | 0.2 s |
| secondary indexes (incl. the key indexes) | 2.3 s | 1.1 s |
| R*Tree | 1.6 s | 1.1 s |
| `quick_check` | 1.5 s | 0.7 s |

The synthetic edges' ports are not `component` rows (the presets have 20k components and 300k
edges) in both columns, so the comparison is like for like. A real save has a component row,
with its path, for most ports, so its writes will cost more than the preset's. The text left in
a write is mostly `buildable.key`/`class_path` and the `snapshot_id` repeated on every row.

Variants measured (single runs, so ±1 s): 200-row multi-row INSERTs beat single-row statements
(16.2 s vs 20.1 s, kept); inline primary keys instead of deferred ones were slower (21.8 s);
SQLite's default 2 MiB cache doubled the R*Tree build (kept 64 MiB); an x-ordered R*Tree insert
was slower (kept unordered). These were measured on Step 4b; the settings are unchanged in 4c.

## Caveats

- R*Tree ids are `buildable.id`, which is the rowid alias, so `VACUUM` keeps them.
- sqlite-wasm's npm package also emits `sqlite3-worker1-bundler-friendly` and
  `sqlite3-opfs-async-proxy` assets that this store never loads. The web app keeps them out of
  the Workbox precache.
