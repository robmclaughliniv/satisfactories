# Maintainer guide

Follow the [README setup](../README.md#development) to run the app. The
[production guide](production-lines.md) documents the user workflow, rates,
and save compatibility.

## Code map

| Area | Entry points |
| --- | --- |
| App and persistence | `apps/web/src/App.tsx` mounts screens and shared modals. `apps/web/src/state/store.tsx` handles navigation, active-world changes, and browser storage. |
| Factory editor | `apps/web/src/components/screens/FactoryScreen.tsx` composes `LineEditor.tsx` and `ProductionLineConnections.tsx` under `apps/web/src/components/`. The claim dialog lives in `apps/web/src/components/modals/InputSupplyModal.tsx`. |
| Production and rollups | Under `apps/web/src/state/`, `lineFeeds.ts` calculates effective line rates and deliveries, `inputSupply.ts` validates claims, and `derive.ts` computes aggregates and world rollups. |
| Logistics and map | `packages/model` holds pure logistics helpers; `apps/web/src/model/shipments.ts` combines them with line feeds. `apps/web/src/state/flows.ts` and map connection builders in `@satisfactories/model` assemble sidebar and map data (shipments passed in). `apps/web/src/components/screens/MapScreen.tsx` owns map filters, selection and the sidebar; the map itself is MapLibre GL in `apps/web/src/map/` (`MapCanvas.tsx`, lazy-loaded with MapLibre, plus pure `camera.ts` and `geojson.ts` with unit tests). Pins stay stored as percent of the image (D-P2a) and convert through `@satisfactories/geo` at render time; `map/calibration.ts` names the one calibration the app uses (the committed `packages/geo/calibration/map-base-2400.json` when there is one, else the wiki-bounds stub). The machine layer (`map/layers/machines.ts`, pure data in `machinesData.ts`, chip metadata in `machineCategories.ts`) shows the linked save's current snapshot under the routes; `map/machineSource.ts` starts the snapshot query when the map screen opens and keeps the last snapshot's points in memory for the session. `apps/web/src/components/SplitLayout.tsx` and `apps/web/src/styles/global.css` handle shared layout. |
| Saves and sample worlds | `@satisfactories/model` defines persisted schemas, migrations, baselines, and backup envelopes. `apps/web/src/model/backup.ts` handles browser file I/O. Worlds initialize from templates in `apps/web/src/data/templates/`. |
| Save fixtures | `fixtures/manifest.json` pins the upstream test saves that `pnpm fixtures:fetch` downloads; `fixtures/golden/` holds their committed count reports. `@satisfactories/fixtures` finds the files and runs the golden suite. See `fixtures/README.md`. |
| Game reference | `apps/web/src/data/satisfactory-game-data.json` and `apps/web/src/data/gameData.ts` supply `apps/web/src/components/screens/ReferenceScreen.tsx`. Worlds persist recipe IDs. |

## Verify changes

Run `pnpm test` and `pnpm build`. The test script is
`scripts/check-line-feeds.mjs`. It exercises model and state code through Vite,
including allocation shortages, shared claims, shipment deduplication,
version 9 migration, sample initialization, and factory snapshots. Use the
browser for interaction and layout checks.

1. Load **Northern Stretch** from **Worlds** in a disposable browser profile
   or on a separate origin. In **Factories**, select **Cygnus Iron Foundry**
   twice to open it. Set **Iron Ingot 1** to four smelters, add a 120/min Iron
   Ore node with **+ Add local input** in the sidebar, then expand the line and claim 120/min.
2. Allocate 40/min of Iron Ingot to the Iron Plate line and export 60/min to
   **Polaris Copper Junction**. Verify 20/min surplus on the smelting line,
   40/min supplied on the plate line, and 60/min on both factory flows. Check
   that the connection appears on the map. Move the plate line to another
   category and verify the allocation follows it.
3. Commit the factory, then reduce the smelter count to two. Verify 40/min
   overallocation and zero delivery. Reset and verify that 20/min surplus
   and the committed deliveries return. For save changes, reload the browser and
   round-trip a JSON backup in the disposable profile.
4. For map and layout changes, check pin placement and route alignment after
   pan and zoom, sidebar resizing, and mobile stacking (pinch zoom and pan, no
   rotation). `pnpm test:e2e` checks pin positions, a dragged pin surviving a
   reload, and the map loading offline. The map image is cached at runtime by
   name (`/assets/map.*`, CacheFirst), so a new image needs a new file name. For game data changes,
   check alternate recipes and recipes with multiple outputs.

For resource UI changes, open **Resources**, click an item to pin its sidebar,
then move across other cards and verify the selection stays highlighted. Search
for `copper` and check that the grid and expanded **Resource metrics** show the
same resources. Change metric, time range, filters, and sorting. Recipe rates
beneath each producing factory and the production share bars must reconcile
with effective output. Local node supply is included in factory production,
while the recipe share bar describes recipe output only.

The metrics accordion uses Recharts and stores world-wide rate snapshots on each
explicit factory commit. The selector shows the latest 10, 25, 50, 100, or all
commits in chronological order. Draft autosaves and reset do not create entries;
reset leaves history intact. History belongs to each world and is included in
local storage and JSON backups. Existing saves and new templates begin with an
empty history; past commits cannot be reconstructed. Snapshot metrics come from
`apps/web/src/state/resourceMetrics.ts` and use the same effective rates and configured
capacity as the resource cards. Current filters choose which resource series to
show; they never change saved snapshots.

Use `pnpm preview` to check the production build. If an old bundle appears,
check the production service worker before clearing site data.

## Plan layer shadow conversion (5.1a)

The app still edits the v10 `World`. `packages/model/src/plan/` converts it to the
plan tables in memory (design doc §3 and §5) and never writes them. To check a
world before cutover:

- **From a file:** `pnpm --filter @satisfactories/rules plan:report -- <file>`, where
  the file is a **Worlds → Export** file (`.satisfactories.json.gz`) or an older JSON
  backup. `--sample` runs the bundled Northern Stretch; `--json` prints the tables too.
  Pins aren't converted here. It exits 1 when the tables are invalid, an id is lost or
  parity finds a conversion difference.
- **In the app:** open the world, then run `__satisfactoriesPlanReport()` in the
  console (`'all'` for every world). Pins convert with the live calibration.

The report lists lines and links left for review, unknown names, fractional counts
turned into whole machines plus a clock, routes and vehicles folded into exports (D7)
and the nameplate parity check. Only a `conversion` parity cause is a bug.

## Undo and redo (6.1)

Undo restores a world's whole decisions state instead of replaying commands, so the
command log stays append-only and checkpoints don't change.

- `packages/decisions-store/src/undo.ts` keeps a per-tab history. Each committed batch
  for one world is one step, so Review tray **Accept all** undoes in one press. Edits
  inside the 750 ms legacy coalescing window are one step too.
- An undo or redo dispatches `revertWorld` (`packages/model`), which writes the saved
  state back and keeps drafts, favorites, metric history and the save link.
- History is cleared for a world on `createWorld`, `deleteWorld`, `linkSave`,
  `unlinkSave` (`UNDO_BARRIER_COMMANDS`), on restore/clear-all, and when another tab
  changes the data. It doesn't survive a reload. Snapshot (save) data is never touched.
- **New tables (5.1b):** add them to `WorldDecisionsBodySchema` and `ROW_TABLES`; guard
  tests fail if either is missed. Add the plan cutover command to
  `UNDO_BARRIER_COMMANDS` so undo never crosses the cutover checkpoint.

## Troubleshoot browser storage

Check the origin if a save appears missing. `localhost`, `127.0.0.1`, and
different ports each have separate storage. The store tries
`satisfactories:v2` first and falls back to `satisfactories:v1`. These are
storage keys. The JSON envelope carries its own schema version.
