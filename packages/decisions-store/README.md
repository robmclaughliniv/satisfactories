# @satisfactories/decisions-store

Browser store for the user's decisions (Bridge Plan Step 5). Dexie over IndexedDB, one
database (`satisfactories-decisions`) on the main thread. It replaces the v10 localStorage
envelope as the source of truth. Everything writes through commands; the app never edits rows
directly.

Depends on `@satisfactories/model` for the row schemas, `apply()`, the command envelope,
`v10ToDecisionsV1` and the export envelope.

## Layout

```
src/
  db.ts            DecisionsDb (Dexie schema v1), GLOBAL_SCOPE, row-table map
  tables.ts        read/write one scope's rows, diff writes, app_meta helpers
  repository.ts    createRepository(): in-memory state + dispatch/dispatchMany/replaceAll/clearAll
  coalesce.ts      createDispatcher(): legacyMutation coalescing (750 ms / 5 s), hashWorld()
  checkpoints.ts   checkpoint every 50 commands, keep 2, prune older commands
  migrate.ts       runFirstBootMigration() and the v10 → decisions v1 prepare/write helpers
  exportImport.ts  exportAll(), parseImportFile(), applyImport(), importFile()
  stats.ts         readStats() for ?debug=decisions, exportReminder()
  broadcast.ts     BroadcastChannel change notices between tabs
  saveLink.ts      Step 6 world linking (plan create/link commands) and save_source app_meta rows
```

## Tables

| Table | Key | Notes |
| --- | --- | --- |
| `world` | `id` | One row per world |
| `manual_world` | `world_id` | The v10 world object, as the manual UI edits it |
| `factory`, `membership_override`, `line`, `line_override`, `link`, `storage_role`, `audit_dismissal`, `metric_history`, `draft` | `[world_id+id]` | Compound key: v10 factory ids repeat across worlds (the sample template reuses them) |
| `favorites` | out-of-line | `__global__` holds the app-wide row (`world_id: null`) |
| `command_log` | `++seq` | Global auto-increment; indexed `[world_id+seq]` |
| `checkpoint` | `++id` | `{ world_id, seq, decisions }`; `seq: 0` is a base state from migration or import |
| `app_meta` | `key` | D-5b, see below |

## Writes

`repo.dispatch(command)` / `dispatchMany(commands)`: parse the envelope, `apply()` it to the
in-memory scope, then one `rw` transaction over every table writes the changed rows, appends
the commands to `command_log` and takes a checkpoint if due. Memory changes only after the
transaction commits; a failed transaction throws `DispatchError` and leaves both memory and
the DB as they were. Writes are serialized per repository.

Favorites commands (`toggleFavoriteItem`, `toggleFavoriteFactory`) target `GLOBAL_SCOPE`. No
other command may.

The app goes through `createDispatcher()`, which coalesces `legacyMutation` per world: edits
within 750 ms of each other become one command (5 s cap), and a world's pending edit is
flushed before any other command for that world. The app flushes on `pagehide` and when the
tab is hidden.

### Checkpoints

After the 50th command since a scope's newest checkpoint, the state is stored as a new
checkpoint. Two checkpoints are kept per scope, and commands at or before the older one are
deleted. The in-memory `command_log` is always empty; the log lives only in Dexie.

## First-boot migration

`runFirstBootMigration({ db, storage, loadV10 })` runs before the UI renders data:

1. `app_meta.migrated_from_v10_at` set → skip.
2. Dexie already has worlds → set the marker, skip.
3. Read `satisfactories:v2`, falling back to `satisfactories:v1`. Neither → fresh install, set the marker.
4. Run the app's v10 load path (`loadV10`, i.e. `migratePersisted`), then `v10ToDecisionsV1`, then validate every world.
5. One transaction writes every world, a base checkpoint per scope, the favorites, the marker,
   and `last_export_at` copied from `satisfactories:last-backup-at`.
6. `storage` is typed read-only: the package never writes or removes a localStorage key.
7. Success → `navigator.storage.persist()` (via `requestPersist`). Failure → `{ status: 'failed' }`,
   nothing written, no marker; the app runs read-only from localStorage.

`force: true` (debug panel "Re-run migration") ignores the marker and replaces Dexie from
localStorage in one transaction. It fails, changing nothing, when localStorage has no envelope.

## Export and import

`exportAll()` builds a `satisfactories-export` envelope with every world (drafts included),
the current snapshot for worlds with a `save_identifier` (through an optional `SnapshotPort`),
and the global favorites, then gzips it. `decisions.command_log` is always empty in the file.
File name: `satisfactories-YYYY-MM-DD.satisfactories.json.gz`.

`parseImportFile()` accepts that file (gzip detected by its magic bytes) or a legacy
`satisfactories-backup-*.json` v10 envelope, validates everything and writes nothing.
`applyImport()` writes snapshots first, then replaces every world in one Dexie transaction
(fresh log, base checkpoints). `importFile()` adds the confirm step.

## Deviations

- **D-5a**: `legacyMutation` also upserts `factory` metadata rows (name, color, status, tier,
  tagline, tags, cover, favorite items, import/export order, `legacy_pin_percent`) from the v10
  factories in `after`. It never touches `polygon`, `floor_settings` or `notes` and never
  deletes a row. Implemented in `@satisfactories/model` `apply()`; covered by model tests.
- **D-5b**: `app_meta` table (`decisions_schema_version`, `migrated_from_v10_at`,
  `last_export_at`). Schema in `@satisfactories/model` `decisions/appMeta.ts`. Not exported.
- **D-6c** (Step 6 Track 1c): remembered save files live in `app_meta` under
  `save_source:<saveIdentifier>` (file name, FileSystemFileHandle, save and session name, last
  import). Keyed by save rather than world, so a link survives export/import while the handle
  (device-local) is not exported. The row shape is `SaveSourceSchema` / `saveSourceKey()` in
  `@satisfactories/model` `decisions/appMeta.ts`; malformed rows are skipped on read.
  `readAppMeta()` ignores these keys.
- **D-6d** (Step 6 Track 1c): "Create new world" from a save dispatches `createWorld` (origin
  `save`), a `legacyMutation` with an empty manual world (so the world shows in the UI, which
  lists worlds by their manual world), then `linkSave`. Linking never re-links: a world that
  already has a save, or a save already linked, is refused.
- **D-6e** (after Step 6): "Unlink" on a linked world dispatches one `unlinkSave
  {save_identifier}`, which clears `world.save_identifier` and nothing else. The payload names the
  save being unlinked, so a stale command fails instead of dropping a newer link. Factories,
  plans, the remembered save file and the save's snapshot (keyed by save) all stay; the next
  import of that save offers "Create new world" or "Link to existing world" again.
- **D-5c** (proposed): optional top-level `favorites` in the export envelope, because v10
  favorites are app-wide and belong to no world entry. Files without it still import.

## Tests

`pnpm --filter @satisfactories/decisions-store test` runs Vitest in Node on `fake-indexeddb`:
every migration branch, dispatch and rollback, coalescing, checkpoints and pruning, export
round-trip with a synthetic snapshot, legacy `.json` import, and the export reminder. The
browser path is covered by `apps/web/e2e/decisions-store.spec.ts`.
