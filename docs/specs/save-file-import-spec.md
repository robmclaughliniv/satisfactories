# Save File Import & Local-First Data Layer — Spec

**Status:** Draft spec (ideas captured, not yet reconciled with the current repo)
**Date:** 2026-11-22
**Supersedes:** the S3 blob + token-gated Lambda owner-sync design and the old v1/v1.5/v2 roadmap ordering. Rob is re-thinking the roadmap separately, so this doc doesn't assign versions.
**Next step:** a repo deep-dive in Cursor/Codex to bridge this spec to what's actually built (see §12).
**Research basis:** the Advanced Research report "Satisfactories: Reading Satisfactory Save Files in a Local-First Static Web App" (2026-11-22).

---

## 1. Goal

Read a Satisfactory `.sav` (read-only, never write it) entirely in the browser, turn it into a standard normalized model, and hydrate the app from it. The app layers Rob's subjective concepts on top of that model: factories, production lines, floors, notes and plans. Re-importing refreshes the game facts without destroying Rob's work.

### Constraints
- Static hosting only (GitHub Actions → build → `aws s3 sync` → CloudFront). **No backend, no logins, no server-side user data.**
- Offline-first PWA is the target.
- Desktop/laptop Chromium is primary. Other browsers and mobile are secondary (mobile mainly imports an export file).
- Mods are out of scope (detect them and warn).
- **Baseline: fully local, with file export/import.** Any sync or concurrency gets layered on later and must never be required.

---

## 2. Core principle: four data layers

| Layer | What it holds | Source | On `.sav` re-import |
|---|---|---|---|
| **Game snapshot** | Every parsed fact: buildings, positions, recipes, clocks, somersloops/shards, belts/pipes, stations, timetables, vehicles, nodes, inventories, power | `.sav` + reference data | **Replaced** |
| **Reference data** | Items, recipes, buildings, power stats, icons | Game Docs (`CommunityResources/Docs/en-US.json`, UTF-16) + FModel icons | Replaced when a newer dataset is loaded (keyed by `BuildVersion`) |
| **Derived view** | Suggested production lines, line links, floors, transport links, rates, audit items | Pure function of (snapshot + reference + decisions) | **Recomputed** |
| **Decisions** (app data) | Factory shapes, names, notes, plans, floor settings, confirmed lines, overrides, confirmed links | Created in the app | **Kept**, then reconciled against the new snapshot |
| **Drafts** | Named saved copies of decisions | Created in the app | **Never touched** |

**Rule:** nothing from a `.sav` ever overwrites a decision. Unmatched decisions go to the audit tray. They are never silently deleted.

---

## 3. Domain hierarchy

```
World (save: SaveIdentifier)
└── Factory            ← decision: 2D vector polygon, covers all floors
    ├── Floors         ← derived (auto-detected) or decision (base elevation + floor height)
    └── Production line ← derived suggestion, confirmed as a decision
        └── Machine    ← game snapshot (stable key = instance name)
Line → Line links      ← derived from the belt/pipe graph, confirmed/editable
Imports/Exports        ← derived from stations/vehicles + factory polygons
```

---

## 4. Factories: vector polygons

- **Drawing tool:** click to place N points, forming any shape (pentagon, L-shape and so on). Points are draggable to edit. Candidate libraries: Leaflet `CRS.Simple` + Geoman, or MapLibre + Terra Draw. The choice is decided in the repo deep-dive.
- **Storage:** vertices are stored in **game world coordinates (cm)**, never pixels.
- **Membership:** a machine belongs to the factory if its (x, y) is inside the polygon (point-in-polygon, e.g. Turf `booleanPointInPolygon`), prefiltered by the SQLite R*Tree spatial index. All floors are included automatically.
- **Overrides:** explicit include/exclude by machine key, for edge cases only.

### Map ↔ world translation layer
- World bounds per the wiki: x −324,600 to 425,300 cm and y −375,000 to 375,000 cm. **Verify against known in-game marker positions**, because community map images include ocean margins.
- A single calibrated affine transform `worldToImage` / `imageToWorld` (watch for y-axis flip). It's the **only** place pixel↔world conversion happens.
- Swapping map images means re-calibrating the transform. No data migration.

---

## 5. Floors

- **Auto-detect:** cluster the Z values of lightweight foundations (the primary signal) and machines inside the factory, then suggest the clear clusters as floors.
- **Factory setting (overrides auto):** `baseElevation` + `floorHeight` (e.g. 40 m = 10 foundations at 4 m). `floor = floor((z − base) / floorHeight)`.
- **Floors are display only:** a floor filter on the map, and floor labels on machines and audit cards. They **never** define production lines.

---

## 6. Production lines: derived from the belt/pipe graph

Shapes and recipes alone can't define lines, because of verticality, multiple lines with the same recipe per factory, and many-to-many flows.

### Graph model
- Directed graph built from connection components (`ConveyorAny0/1`, `Input0`, `Output0`, pipe connectors) via `mConnectedComponent` references, each resolved to its parent actor.
- **Logistics nodes:** belts, conveyor chains/segments, lifts, splitters (incl. smart/programmable), mergers, pipes, junctions, valves, pumps.
- **Endpoints:** production machines, extractors, generators, train/truck/drone stations, storage containers, sinks, and any node outside the factory polygon.

### Manifold rule
- A **manifold** = one connected blob of logistics nodes. It ends wherever it touches an endpoint.
- Lifts are just logistics nodes, so the walk crosses floors naturally. Height is ignored.
- **Line suggestion = machines that share the same recipe, the same input manifold, and the same output manifold.**
- **Line inputs** = what feeds the input manifold from outside. **Line outputs** = what the output manifold runs into.

### Ambiguous cases → audit tray (never auto-decided)
- A main bus feeding several recipes: suggest one line per recipe per bus.
- Same recipe in two groups on one bus: suggest one line, user can split.
- A storage container mid-line: user marks it pass-through or endpoint.
- Overflow to sinks, and smart-splitter filtering.
- Machines with no wiring.

### Line identity across re-imports
- A confirmed line stores its member machine keys plus a signature (recipe + manifold endpoints).
- On re-import, match new derived groups to existing lines by **member overlap** (Jaccard). Surviving machines keep the line's identity, and new machines on the same manifold join automatically.
- **To audit:** line split, lines merged, new group with no match, a line with zero surviving members.

---

## 7. Transport: trains, drones, trucks

Stations are graph endpoints. Transport links are derived like this:

1. Line X's output manifold → freight platform in **load** mode at station S1 (inside Factory A).
2. A train's timetable includes S1 and S2.
3. S2 is inside Factory B's polygon. Its platform is in **unload** mode, feeding a manifold into Line Y.
4. ⇒ Link: **Line X → Factory B / Line Y, via train T.** It renders as a typed arrow between factory pins.

- **Drones:** port → destination port.
- **Trucks:** stations visited are inferred from the recorded route path (fuzzier).
- **Item type:** inferred from the upstream recipe output, or from platform/station filters where present. **Rates are estimates** from line output, not measured throughput.
- This turns the planned Stations & Vehicles feature from manual entry into **derived from the save, plus edits.**
- ⚠️ **Must verify:** that 1.2 saves expose platform load/unload mode, timetable stops and drone destinations as assumed. 1.2's vehicle rework and fluid trucks are the least battle-tested areas in the parsers.

---

## 8. Re-import & audit flow

1. **Change detection (cheapest first):** compare header `SaveIdentifier` (same world?) and `SaveDataHash` (MD5 of the body). If unchanged, skip the parse. Fallback: size + `lastModified`, then SHA-256.
2. Parse → normalize → write a new snapshot in one transaction.
3. **Diff** the new snapshot against the previous one by instance key: added, removed, changed (recipe, clock, transform, somersloops).
4. Recompute the derived view. Reconcile decisions (factory membership, line matching, link matching).
5. **Audit surfaces:**
   - **World level:** list of factories with review badges ("Gold Factory: 3 to review").
   - **Factory level:** an unassigned-machines tray. Each card shows recipe, clock, floor and suggested line, with one-tap accept or reassign.
   - **Per-factory change summary:** "−4 Constructors, +4 Assemblers, Iron Rod 120 → 90/min".
6. Optionally save the result as a named draft.

### Stable keys
- Actors: instance name (e.g. `Persistent_Level:PersistentLevel.Build_ConstructorMk1_C_2147169479`). Moves keep the same key.
- Lightweight buildables (foundations/walls): no actor name. Key = `(classPath, rounded position, rotation)`.
- Belts: link to segments, not conveyor-chain actors.
- Deleted machines referenced by a decision are marked `orphaned` with their last-known class and position. They are never cascade-deleted.

---

## 9. Standard data access layer

The most important piece. Everything else builds on it.

1. **Reads go through one typed API.** The UI never touches raw save structures.
   - e.g. `getFactories()`, `getMachines({ factoryId, floor, lineId })`, `getLine(lineId)`, `getLineFlows(lineId)`, `getTransportLinks({ factoryId })`, `getAuditItems({ factoryId })`.
2. **Writes are named commands.** Every write is logged.
   - e.g. `drawFactoryShape`, `renameFactory`, `setFloorSettings`, `confirmLine`, `splitLine`, `mergeLines`, `assignMachine`, `excludeMachine`, `confirmLink`, `markStoragePassThrough`, `saveDraft`, `restoreDraft`.
   - The command log gives drafts, undo, and later draft↔main diffing almost for free. A draft = a saved list of commands or a decisions snapshot.
3. **Rules are pure functions:** `derive(snapshot, reference, decisions) → DerivedView`. They're deterministic and testable against fixture saves with no UI.
4. **Schemas:** TypeScript types + Zod validators + SQL DDL generated from one source of truth. Everything is versioned with migrations.

---

## 10. Storage, engine & offline (from research)

| Concern | Choice |
|---|---|
| Parser | Fork of `@etothepii/satisfactory-file-parser` (MIT, supports 1.0/1.1/1.2) in a dedicated Web Worker. `throwErrors: false`; unknown data preserved as raw bytes |
| Decompression | Native `DecompressionStream('deflate')` per chunk |
| Game snapshot store | SQLite-WASM, `opfs-sahpool` VFS, in a DB Worker (no COOP/COEP needed) |
| Decisions / drafts store | Dexie (IndexedDB) |
| Reference data | Bundled normalized dataset per `BuildVersion` (CI), plus runtime override from a user-supplied Docs file |
| Offline | `vite-plugin-pwa`, `registerType: 'prompt'`; large assets via a runtime CacheFirst cache with versioned filenames |
| File access | File System Access API with a persisted handle ("Refresh from save") on Chromium; `<input type=file>` and drag-drop everywhere else |
| Map rendering | WebGL/canvas point layer, **production buildings only** (no foundations, walls or belts). Zoomed out: factory polygons and heat. Zoomed in: clickable machines |
| Durability | `navigator.storage.persist()` + "last exported" indicator and reminders. **The export file is the real backup** (Safari can evict storage after about 7 days of Safari use) |

**Explicitly not doing (for now):** Rust/WASM (fallback only if the test misses its budget, and written clean-room to avoid AGPL), WebGPU for parsing, SharedArrayBuffer/COOP/COEP, a graph DB, a localhost companion server.

**Licensing:** no code from AGPL/GPL parsers or SCIM. Reading format docs is fine.

### Export format
- A single `.satisfactories.json.gz` file: `{ format, schemaVersion, appVersion, exportedAt, world{saveIdentifier, sessionName, buildVersion, saveVersion, saveDataHash}, reference{datasetId}, gameData, decisions, drafts }`. The raw `.sav` can optionally be embedded.
- Importing an export replaces everything. Importing a `.sav` replaces only the game snapshot, then reconciles.

---

## 11. Repo layout (recommendation)

One repo with pnpm workspaces. Packages are separate so the parser can be lifted out later.

```
packages/sav-parser   thin fork of etothepii; zero app knowledge
packages/model        schemas, read API, write commands, storage adapters
packages/rules        manifold walk, line grouping, floors, transport links, reconciliation, rates
packages/reference    Docs normalizer (UTF-16, NativeClass grouping), keyed by BuildVersion
apps/web              Vite + React UI
fixtures/             own saves only (Git LFS), golden derived snapshots
```

Rationale: a solo developer with a fast-changing schema needs atomic cross-layer changes. The boundaries keep things clean, and extracting a package later is cheap. Effort goes into `model` and `rules`; the parser stays thin.

---

## 12. Validation test plan (≈1–2 weeks)

1. **Header reader:** parse versions, `SaveIdentifier`, `SaveDataHash` from Rob's latest save.
2. **Inflate benchmark:** chunk count, compressed and body size, wall time on the biggest save.
3. **Full parse (upstream etothepii, Worker):** time, peak memory, object count, unknown-property warnings. **Go/no-go: under ~15 s and under ~2 GB on a mid-range laptop.**
4. **Domain mapper + map:** production buildings → SQLite → WebGL points with calibrated world↔image transform.
5. **Reference join:** load `en-US.json`, compute items/min and MW. Spot-check 10 machines in-game.
6. **Belt graph test:** build the manifold graph for **one real factory** and check the suggested lines against what Rob knows is in-game. *(Validates the whole production-line model.)*
7. **Transport test:** verify platform load/unload mode, timetables and drone destinations are readable in a 1.2 save.
8. **Re-import:** move one machine, delete one, add one. Check the hash short-circuit, the diff, orphan handling, and that factory/line decisions survive.
9. **Export round-trip:** export, clear site data, import in a fresh profile and in Safari, and confirm full hydration without the `.sav`.
10. **Map markers (nice-to-have):** check whether in-game map markers are in the save. If so, offer "create factory from marker".

---

## 13. Inputs for the repo deep-dive (Cursor/Codex)

Questions the bridge plan must answer:
- Current data model: how do factories, sections, recipe rows, routes and stations map onto §2–§7? What gets migrated, and what's replaced?
- Current persistence: localStorage? IndexedDB? Any remnants of the S3/Lambda sync? (Rob believes it was never built.)
- Map stack in use (Leaflet, MapLibre, other), and how coordinates are currently stored (pixels vs world).
- Game data pipeline: is it still the greeny dataset or Docs-based? What's needed to key it by `BuildVersion`?
- Existing manual-entry features worth keeping as **decision-layer** editors versus replacing with derived data.
- Build/deploy: GitHub Actions workflow, and whether a monorepo restructure affects it.
- PWA status: is a manifest or service worker already present?

## 14. Open questions

- Draft ↔ main diff/merge UX (deferred, but the command log should support it).
- Multiple worlds per browser: one SQLite DB per world, or one DB keyed by `SaveIdentifier`?
- How much of the raw `.sav` to keep in OPFS for re-deriving after parser fixes.
- Rate estimates for transport links: is "line output ÷ destinations" good enough, or should items be tracked per platform?
