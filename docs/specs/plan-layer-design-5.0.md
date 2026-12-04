# Phase 5.0 Design — the Plan layer

**Status:** D1–D4 DECIDED 2026-12-04 (Rob took the recommendations). D5–D14 still open.
**Date:** 2026-12-04
**Builds on:** `schema-design-step3.md` (layers, commands, export), `roadmap-phases-4-6.md` (Phase 5), Phase 3 lines/links/drafts (PRs 35–40), 4.2 world balance (PR 42)
**Lives in (once approved):** `packages/model` (Zod + types, commands, migration), `packages/rules` (plan flows, compare), `packages/decisions-store` (Dexie v2 upgrade, cutover)

---

## TL;DR

- The embedded v10 `World` (`manual_world`) becomes **five small decision tables**: planned lines, planned supply, planned links, planned stations, planned routes, plus a few new fields on `factory` (cm pin, section order). Sections become labels, like save lines already use.
- The move is a **pure, re-runnable function** that first runs in **shadow mode** (rebuilt from `manual_world`, read-only, used by Compare), then a **one-way cutover** that ships with the new editors in 5.2. Backup, forced export, re-run button, and `manual_world` kept as-is.
- **Compare** works at two levels: recipe/item per factory (needs no matching) and line-to-line (needs a planned line matched to a save line). Both use "configured rate", never measured throughput.
- 14 decisions in §9. **D1–D4 decided** (Plan layer kept, separate plan tables, shadow then cutover, whole machines + clock). D5–D14 still open.

---

## 0. Design rules (in addition to Step 3 §0)

1. **Plan rows never point at machine keys.** A plan is intent; the save is fact. The only bridges are explicit, nullable mapping fields (`actual_line_id`, `actual_station_key`) and the Compare rules (§6).
2. **Plan ids keep their v10 ids.** Row, local input, allocation, route, station and vehicle ids survive the migration, so allocations, drafts and the command log stay readable.
3. **Class names everywhere** (`Recipe_IronPlate_C`, `Desc_IronPlate_C`), like the snapshot and save lines. v10's display names and app recipe ids (`iron_ingot`, `Iron Ingot`) are converted with `legacyNameToClass` (100% coverage today, `packages/reference/data/legacy-coverage.json`).
4. **Stored numbers are only what the user typed.** Machine count, clock, a link's requested rate, a supply's rate. Everything else (nameplate rates, feed efficiency, balance, power) is derived in `packages/rules` and never stored.
5. **One write path.** Every plan change is a command through `apply()`. No `legacyMutation` after cutover.
6. **Same units as Step 3:** cm, items/min (m³/min for fluids), MW, clock as a fraction (1.0 = 100%, max 2.5), boost as a multiplier.

---

## 1. Current model inventory (what v10 stores today)

Each world carries one v10 `World` in `manual_world.data` (`packages/model/src/schema.ts`, `SCHEMA_VERSION = 10`). The app reads it through `worldsFromDecisions()` and writes it through `mutateWorld` → a coalesced `legacyMutation` command (26 call sites: 22 in `state/store.tsx`, the rest in `LineEditor`, `ProductionLineConnections`, `InputSupplyModal`). `syncLegacyFactoryRows` copies factory metadata into the `factory` row on every write.

### 1.1 Fields and where they go

| v10 field | Meaning today | Fate in the plan layer |
|---|---|---|
| `World.id / name / createdAt / updatedAt` | World identity | Already on the `world` row. No change |
| `World.factories[]` | Factories | Already mirrored as `factory` rows. Plan data moves out (below) |
| `Factory.name, color, status, tier, tagline, tags, cover` | Metadata | Already on `factory`. `updateFactoryMeta` becomes the only writer |
| `Factory.x, y` | Pin, **percent of the 2400 px image** (D-P2a) | `factory.pin` in **world cm** (new). `legacy_pin_percent` kept for rollback |
| `Factory.sections[] {id, name, rows[]}` | Categories, ordered, may be empty | `planned_line.section_label` + `factory.section_order[]` (new) |
| `Row.id, name` | A production line | `planned_line.id` (kept), `.name` |
| `Row.recipeId` | **App recipe id** (`iron_ingot`) | `planned_line.recipe_short` (class) |
| `Row.count` | Machine count. **Integer** (`setRowCount` uses `parseInt`). **No clock field exists** | `planned_line.machine_count`; `clock` = 1.0 |
| `Row.allocations[] {id, item, rate, kind, targetId, transport?, reviewFor?}` | Output requests: `line` (to a line in the same factory), `factory` (export), `review` (needs a target) | `planned_link` rows (id kept) |
| `Row.sources[] {kind: local\|import, localInputId\|item, rate}` | Input claims on a local node or on the factory's pooled imports | `planned_link` rows into the line |
| `Row.destinations[]` | Pre-v10 feeds. Always `[]` after `upgradeProduction` | Dropped (migration asserts empty) |
| `Factory.localInputs[] {id, item, rate, t}` | On-site supply (miners, wells) | `planned_supply` |
| `Factory.importOrder / exportOrder` | Row order on the balance sidebar, **by display name** | Already on `factory`; keys converted to class names |
| `Factory.favoriteItems` | Pinned items, display names | Already on `factory`; keys converted |
| `Factory.stationSeq` | Station-name counter | `factory.station_seq` (new) |
| `Factory.baseline` | JSON of the last commit (sections, local inputs, orders, outbound routes, owned stations) | A **draft** per world when any factory is dirty (§5.3). Commit/Reset retire |
| `World.routes[] {id, from, to, item, rate, t}` | Factory-to-factory transport. Delivers only unclaimed raw local supply, and is "metadata" when an allocation covers the same from/to/item (`legacyRouteDelivery`, `hasFactoryAllocation`) | `planned_link` (factory → factory) or folded into the matching allocation's link (§5.2) |
| `World.stations[] {id, name, type, homeFactoryId, resourceId, role, totalRate, vehicles[]}` | Manual train/truck/drone stations, export or import | `planned_station` |
| `Vehicle {id, type, destinationStationId, perVehicleRate}` | Each vehicle's run; `perVehicleRate = totalRate / count` | `planned_route` (grouped per destination) |
| `World.resourceMetricHistory[]` | One snapshot per factory **Commit**, values keyed by display name | Merged into `metric_history` (already a table, but only filled at the Step 5 migration; later commits stayed in `manual_world`) |

### 1.2 Runtime paths that read v10 (all retire in 5.4)

| Path | What it does |
|---|---|
| `model/production.ts` `upgradeProduction` | v9 → v10 conversion of feeds into fixed allocations |
| `model/logistics.ts` | Stations, vehicles, `vehicleHops`, `legacyRouteDelivery`, precedence rules |
| `model/baseline.ts`, `state/resourceMetrics.ts` | Commit / Reset and the metric snapshot taken on Commit |
| `state/derive.ts`, `state/lineFeeds.ts`, `state/flows.ts`, `model/shipments.ts` | Factory aggregate, feed efficiency (least-supplied input), delivery pauses, shipments, rollup |
| `components/screens/FactoryScreen.tsx` "Planned lines", `LineEditor`, `ProductionLineConnections`, `RouteModal`, `StationEditModal`, `AddExportResourceModal`, `AddReceivingStationModal`, `InputSupplyModal`, `LocalInputModal` | The manual editors |
| `RollupScreen` "Plan" source | Resources from the manual model (PR 42 added the From save / Plan toggle) |
| Map pins | percent → cm at render (`map/geojson.ts`, D-P2a) |
| `data/gameData.ts` | Display-name recipe data (29 files import it) |

### 1.3 Gaps that shape the design

- **No clock in v10.** Every migrated line gets clock 1.0. Underclocking only becomes plannable after 5.2.
- **Two key spaces.** v10 uses display names and app ids; everything save-side uses classes. The migration is the one place they meet.
- **Two reference datasets.** v10 rates come from `satisfactory-game-data.json`; save rates come from the class-keyed reference (greeny 1.2.5.0, later the Docs file). Switching the plan to the class reference may move a few numbers (§5.5).
- **Metric history is split.** Commits after the Step 5 migration live only in `manual_world.resourceMetricHistory`.

---

## 2. What exists save-side that the plan sits beside

For orientation; none of this changes.

- `line` (confirmed save lines): `recipe_short`, `member_keys`, `signature`, `section_label`, `status confirmed|archived`.
- `link` (confirmed or rejected save links): endpoints `line|factory|station`, `medium belt|pipe|train|truck|drone`, `rate_override`.
- 4.2 `worldBalance` (`packages/rules/src/balance.ts`): per factory and world, `items {produced, consumed}` and `sources[]` of `{kind: recipe|extractor|generator, id, item, dir, rate, machines}`, `powerMW`, notes. **Configured rate, not throughput. Trains and drones aren't counted** (4.1 not started).

---

## 3. Proposed plan tables (decisions schema v2)

All keyed `[world_id+id]` like the v1 tables. All go into drafts, checkpoints and the export automatically (they're decision tables).

### 3.1 `planned_line`
| Field | Type | Notes |
|---|---|---|
| `id` | string | v10 `Row.id` kept |
| `world_id`, `factory_id` | string | |
| `name` | string | |
| `section_label` | string | `''` = Uncategorized. Same label space as save `line.section_label` |
| `sort` | int | Order inside its section |
| `recipe_short` | string | Class name |
| `machine_count` | int ≥ 0 | (D4) |
| `clock` | fraction 0.01–2.5 | Default 1.0. One clock for the whole line (D4) |
| `boost` | multiplier ≥ 1 | Default 1. Somersloops; hidden in the UI until wanted (D4) |
| `actual_line_id` | string \| null | Confirmed save `line.id` this line is meant to be (D10) |
| `status` | `active` \| `needs_review` \| `archived` | `needs_review` = the migration couldn't resolve its recipe. `needs_review` and `archived` lines drop out of flows and Compare |
| `review_note` | string | Why it needs review, with the original v10 name |
| `notes` | string | |
| `created_at`, `updated_at` | ISO | |

### 3.2 `planned_supply` (from `localInputs`)
| Field | Type | Notes |
|---|---|---|
| `id`, `world_id`, `factory_id` | string | v10 `LocalInput.id` kept |
| `item_short` | string | |
| `rate` | items/min | Authoritative |
| `medium` | `belt` \| `pipe` \| `unset` | From v10 `t` |
| `extractor` | `{building_short, purity, count, clock}` \| null | Optional detail; when set, the UI can show the formula rate next to `rate`. Null for all migrated rows (D5) |
| `status` | `active` \| `needs_review` | Added in 5.1a: a v10 input whose item name doesn't resolve is kept for review, like lines |
| `review_note` | string | Added in 5.1a: why it needs review, with the original v10 name |
| `notes` | string | |

### 3.3 `planned_link`
One row = one planned flow of one item at a fixed requested rate.

| Field | Type | Notes |
|---|---|---|
| `id`, `world_id` | string | Allocation id kept; claims get `src_<rowId>_<n>` |
| `from` | endpoint | See below |
| `to` | endpoint \| null | Null only while `status = needs_review` (an unresolved v10 target) |
| `item_short` | string | |
| `rate` | items/min | The request, as typed |
| `medium` | `belt` \| `pipe` \| `train` \| `truck` \| `drone` \| `unset` | |
| `via_route_id` | string \| null | A `planned_route` that carries it |
| `status` | `active` \| `needs_review` | `needs_review` = v10 `review` allocations and anything the migration couldn't resolve |
| `review_note` | string | Why it needs review |
| `origin` | `user` \| `v10_allocation` \| `v10_claim` \| `v10_route` \| `v10_vehicle` | For the migration report and debugging |

**Endpoints** (`{kind, id}`):
- `line` → a `planned_line`
- `supply` → a `planned_supply` (only as `from`)
- `factory` → a factory's **shared inbound pool** for that item. As `to` on a line's output = an export to that factory. As `from` into a line of the same factory = a claim on that factory's imports. As `from` on another factory = a factory-level shipment (v10 routes, which carry unclaimed local supply).

A `to` of null is allowed only on a `needs_review` link: the item and rate are kept, the original target text is in `review_note`, and the link adds nothing to flows until someone picks a real endpoint.

This keeps v10's "factory inputs are shared supply" rule (`AGENTS.md`) without new concepts.

### 3.4 `planned_station` (from `stations`)
| Field | Type | Notes |
|---|---|---|
| `id`, `world_id`, `factory_id` | string | v10 `Station.id` kept |
| `name` | string | |
| `type` | `train` \| `truck` \| `drone` | |
| `item_short` | string | |
| `role` | `load` \| `unload` | v10 `export` → `load`, `import` → `unload` (the game's words, matching snapshot `platform.mode`) |
| `rate` | items/min | v10 `totalRate` (reserved capacity) |
| `actual_station_key` | string \| null | Snapshot `station.key`, once 4.1 lands |
| `notes` | string | |

### 3.5 `planned_route` (from vehicles)
| Field | Type | Notes |
|---|---|---|
| `id`, `world_id` | string | First vehicle's id kept |
| `type` | `train` \| `truck` \| `drone` | |
| `from_station_id` | string | A `load` station |
| `to_station_id` | string \| null | An `unload` station. Null = no destination yet |
| `vehicles` | int ≥ 0 | How many |
| `rate` | items/min | Total for the route |
| `vehicle_ids` | string[] | v10 vehicle ids, kept for traceability |

### 3.6 Changes to existing tables
| Table | Change |
|---|---|
| `factory` | **+ `pin` `{x, y}` cm \| null** (closes D-P2a). + `section_order: string[]`. + `station_seq: int`. `legacy_pin_percent` stays, read-only |
| `metric_history` | + `source: 'plan_commit' \| 'save_import'` (D9). Values re-keyed to item classes |
| `favorites`, `factory.favorite_items`, `import_order`, `export_order` | Re-keyed to item classes |
| `manual_world` | + `frozen_at: ISO \| null`. Set at cutover; nothing writes it afterwards |
| `app_meta` | `decisions_schema_version: 2`, `plan_cutover_at`, `plan_backup_at` |
| new `plan_migration_report` | Per world: counts, conversions, items needing review, parity deltas (§5.6) |
| new `backup_v1` | Per world: the whole v1 decisions body, written just before cutover |

---

## 4. Commands (the plan's write contract)

New, all through `apply()`:

| Group | Commands |
|---|---|
| Plan lines | `createPlannedLine {factory_id, recipe_short, machine_count, clock?, section_label}`, `updatePlannedLine {id, patch}`, `movePlannedLine {id, section_label, sort}`, `archivePlannedLine`, `deletePlannedLine {id, cascade_links: true}` |
| Sections | `renameSection {factory_id, from, to}` (renames plan **and** save line labels), `reorderSections {factory_id, order}`, `deleteSection` (lines move to Uncategorized) |
| Supply | `createPlannedSupply`, `updatePlannedSupply`, `deletePlannedSupply` (claims on it become `needs_review`, like today's "removing leaves the claim") |
| Links | `setPlannedLink {id?, from, to, item_short, rate, medium}`, `deletePlannedLink`, `resolvePlannedLink {id, to}` |
| Transport | `createPlannedStation`, `updatePlannedStation`, `deletePlannedStation`, `setPlannedRoute {id?, from_station_id, to_station_id, vehicles, rate}`, `deletePlannedRoute` |
| Mapping | `matchPlannedLine {id, actual_line_id \| null}`, `matchPlannedStation {id, actual_station_key \| null}` |
| Factory | `setFactoryPin {factory_id, x, y}` (cm) |

Retired after cutover: `legacyMutation` (kept in the reducer only so old logs and drafts still parse). Commit/Reset go; drafts already cover them.

**Undo boundary:** the cutover writes a fresh checkpoint per world. Undo (6.1) never crosses it, because pre-cutover `legacyMutation`s can't replay onto v2.

---

## 5. Migration: v10 `manual_world` → plan tables

### 5.1 Shape: shadow first, then a one-way cutover (D3)

```
5.1a  planFromV10(world, reference) → PlanTables + Report      pure, tested, no writes
      Shadow mode: rebuilt from manual_world on every load and every legacyMutation.
      Read-only. Compare (5.3) and the report UI use it. Old editors keep working.
5.2   New editors ship behind the cutover. Cutover = run the same function once more,
      write the tables, freeze manual_world. From then on the plan tables are the truth.
```

Why: the function is exercised on Rob's real worlds for weeks before anything is written, Compare can be built and checked against real data before cutover, and there's never a window where two editors write two models.

### 5.2 Field rules (in order)

1. **Keys.** `recipeId` → `recipe_short`, item names → `item_short` via `legacyNameToClass`. An unknown name keeps the line but sets `planned_line.status = needs_review` with the original name in `review_note` (§3.1). It is never dropped.
2. **Sections.** Each section's rows → `planned_line` with `section_label = section.name`, `sort` = row index. `factory.section_order` = section names in order, **including empty sections**. Duplicate names get " (2)".
3. **Rows.** `machine_count = count`, `clock = 1`, `boost = 1`, `status = active`. `destinations` must be `[]` (run `upgradeProduction` first, as `migratePersisted` already does).
4. **Allocations.** `line` → `{line} → {line}`; `factory` → `{line} → {factory}` with `medium` from `transport` (`Unset` or absent → `unset`); `review` → same, `status = needs_review`, `review_note` from `targetId`/`reviewFor`. If `targetId` isn't a real line or factory id (placeholder text such as "Choose an export factory"), `to = null` (§3.3). Item and rate kept.
5. **Claims (sources).** `local` → `{supply: localInputId} → {line}`; `import` → `{factory: own id} → {line}`. Rate kept (v10 guarantees one after `upgradeProduction`).
6. **Local inputs** → `planned_supply`, `extractor = null`.
7. **Routes.** If `hasFactoryAllocation(from, to, item)` is true, the route is metadata today: **no second flow**. If the matching allocation link's medium is `unset`, it takes the route's medium; the route's rate goes into the report. Otherwise → `{factory: from} → {factory: to}`, `origin = v10_route` (D7).
8. **Stations** → `planned_station` (`export` → `load`, `import` → `unload`, `totalRate` → `rate`).
9. **Vehicles.** Group each load station's vehicles by `destinationStationId` → one `planned_route` per group (`vehicles` = group size, `rate` = Σ `perVehicleRate`). Null destination → a route with `to_station_id = null`. Then each vehicle hop: if an allocation link exists for (from factory, to factory, item), set its `via_route_id`; otherwise create a factory → factory link with `origin = v10_vehicle`, `via_route_id` set (same precedence rule as today).
10. **Pins.** `pin = percentToWorld(calibration, {x, y})`, rounded to the cm, using the calibration live at that moment (D11). `legacy_pin_percent` untouched.
11. **Orders, favorites, `stationSeq`** → re-keyed / copied.
12. **Metric history.** `resourceMetricHistory` merged into `metric_history` by `(factory_id, saved_at)`, values re-keyed, `source = plan_commit`.
13. **Baselines.** See §5.3.

### 5.3 Commit baselines become a draft (D8)

If any factory's working copy differs from its `baseline` (`isFactoryDirty`), the migration builds a second v10 world with every dirty factory reset to its baseline (`applyBaseline`), migrates it the same way, and stores it as one draft named **"Last commit (before the plan update)"**. Clean worlds get no draft. Commit/Reset buttons then go away; "Save draft" / "Restore" replace them.

### 5.4 Safety pattern (per the roadmap)

| Guard | How |
|---|---|
| **Dry run** | At cutover, run `planFromV10` for every world and every draft in memory, Zod-validate, run the parity check (§5.5). Any failure → no cutover, the app stays on shadow mode and shows what failed |
| **Backup** | Write `backup_v1` (whole v1 body per world) in the same Dexie transaction as the cutover |
| **Forced export** | The cutover prompt requires a saved export file first (the export carries `manual_world`). "Not now" keeps shadow mode; no auto-cutover (D12) |
| **Re-run button** | Settings → "Rebuild plan from the old data" per world: auto-saves the current plan as a draft, then rebuilds from the frozen `manual_world`. Confirm first |
| **Old data kept** | `manual_world` stays (frozen) through 5.4 and after. Only a later, explicit cleanup removes it (D13) |
| **Old files** | v10 backups and v1 exports stay importable: they run `v10ToDecisionsV1` then `planFromV10`. `EXPORT_FORMAT_VERSION` → 2 with an upgrader for 1 |
| **Old drafts** | Each v1 draft body is migrated at cutover. One that fails stays restorable as v1 and is flagged in the report |

### 5.5 Parity check ("every pre-migration world round-trips")

For each world, compute today's numbers from the v10 world (`aggregate`, `computeFactoryLineFeeds`, shipments, rollup) and the same numbers from the plan tables (`planFlows`, §6.1). Compare per factory and per item:

- Structural: line, supply, link, station and route counts match the rules above, and every v10 id is accounted for (kept, folded, or reported).
- Numeric: produced, consumed, net, each line's feed efficiency, and delivered shipments agree within **0.01/min**, after mapping names to classes.
- A difference caused only by the reference switch (D6) is reported as such, with both values, and doesn't block. Any other difference blocks the cutover for that world.

### 5.6 Migration report (shown once, kept in `plan_migration_report`)

Per world: lines / supplies / links / stations / routes created; routes folded into allocations (with their old rates); `needs_review` links and why; empty sections kept; draft created or not; parity deltas by cause; pins converted and the calibration used.

---

## 6. Plan vs actual (Compare)

### 6.1 Plan numbers (`packages/rules` `planFlows(plan, reference)`)
A port of `lineFeeds.ts` / `derive.ts` onto the plan tables (D5): nameplate per line = recipe rate × `machine_count` × `clock` (× `boost` on outputs); feed efficiency = least-supplied required input, capped at 100%; over-requested outputs and over-claimed pools deliver zero; circular flows start at zero; power = base × clock^1.321928 × boost² (same formula as `machineRates`). Same behaviour Rob sees today, now class-keyed.

### 6.2 What gets compared
Both sides use **configured (nameplate) rates**. The plan's feed efficiency is shown, but not used in the comparison, so "short" always means "not built or not set up", never "starved".

| Level | Plan side | Actual side | Needs matching? |
|---|---|---|---|
| **Recipe, per factory** | Σ over active planned lines with that `recipe_short`: machine-equivalents (`machine_count × clock`) and items/min (boost shows only in the rates) | 4.2 `BalanceGroup.sources` with `kind = recipe`, same `id`: machines and rates, plus machine-equivalents from members' clocks | No |
| **Item, per factory** | `planFlows` produced / consumed | 4.2 `items` | No |
| **Supply, per factory** | `planned_supply` by item | 4.2 `sources` with `kind = extractor` by item | No |
| **Line** | One planned line | Its `actual_line_id` save line: member count, Σ clock (machine-equivalents), rates (boost shows only in the rates) | Yes (D10) |
| **Power** | `planFlows` MW | 4.2 `powerMW` (generators excluded, as approved) | No |
| **In-factory links** | `{line} → {line}` | Confirmed save `link` between the matched save lines | Yes; presence and medium only (save links have no rate) |
| **Transport** | Stations, routes, factory → factory links | Not available until 4.1 | Shown as "not checked yet" |

### 6.3 States (per row)
- **On plan:** |actual − plan| ≤ tolerance (D12: 1% of plan or 0.5/min, whichever is larger; machines: 0.05 machine-equivalent).
- **Short:** actual < plan − tolerance. Shows the gap in machines and items/min ("1.5 Constructors short, −22.5 Iron Plate/min").
- **Over:** actual > plan + tolerance.
- **Missing:** planned, nothing built with that recipe.
- **Extra:** built, not in the plan (only shown when the factory has a plan at all).
- **Can't tell:** machines with no recipe or an unknown recipe, or a plan recipe the reference doesn't know. Counted, never guessed.

### 6.4 Factory and world views
- **Factory tabs (5.3):** Actual (save lines and balance, today's "Production lines · from save") · Plan (the editors) · Compare (the table above). Plan-only worlds show Plan only. A factory with `status = planned` and no members shows "Not built yet" instead of a wall of Missing.
- **World "behind plan" list:** factories with a plan and save members, ranked by count of Short + Missing rows, then by the largest item shortfall. Each row links to the factory's Compare tab.
- **Caveats always shown:** configured rate, not throughput; trains, trucks and drones not counted until 4.1; machines shared by two factories count in both (as in 4.2).

---

## 7. Interactions with other work

- **4.1 transport:** planned stations/routes are designed to match snapshot `station`/`platform`/`timetable_stop` (role names, types). 4.1 retires the manual stations editor for save-linked worlds; plan transport stays editable in both kinds of world (D14).
- **4.3 Docs file:** plan rates read the same reference as the save, so a Docs dataset changes both sides together.
- **6.1 undo/redo:** works on plan commands for free; stops at the cutover checkpoint.
- **6.3 regression net:** the parity check (§5.5) is the first golden test. Rob's caution from Dec 1 applies: run it on his real worlds (L33 Andarr, CeedaPak, Northern Stretch) before cutover.
- **Calibration redo:** the pin conversion uses whatever calibration is live (D11).

---

## 8. Proposed PR breakdown (for the 5.1–5.4 handoffs)

| Step | Contents | Parallel? |
|---|---|---|
| 5.1a | Zod tables + `planFromV10` + report + parity check + tests on Northern Stretch, v8/v9/v10 fixtures. Shadow mode wired read-only. Dexie v2 stores created empty | First |
| 5.1b | Cutover flow (dry run, backup, forced export, freeze, re-run button), drafts migration, export v2 | After 5.1a |
| 5.2 | Editors on commands: lines + sections / links + supply / stations + routes | Parallel by area, after 5.1a; ships with 5.1b |
| 5.3 | `planFlows`, Compare rules, Actual/Plan/Compare tabs, world list | Parallel with 5.2 (reads shadow tables) |
| 5.4 | Delete v10 runtime paths, `gameData.ts` users, commit/reset, percent-pin code | Last |

**5.1a as built (2026-12-04):** tables, `planFromV10`, the report and the parity check are in `packages/model/src/plan/`. Run it with `pnpm --filter @satisfactories/rules plan:report -- <export or backup>` or, in the app, `__satisfactoriesPlanReport()` in the console. Two parts moved:
- **Dexie v2 stores wait for 5.1b.** Bumping the Dexie version, even with empty stores, stops an older build in another tab from opening the database. The cutover is the first change that needs them.
- **Parity is nameplate only.** Produced and consumed per factory and item, split into reference switch (D6), needs review and conversion (a bug, blocking). Feed efficiency, claims and shipments wait for `planFlows` (5.3, after D5).

---

## 9. Open decisions for Rob

Each has a recommendation and its cost. **D1–D4 were decided on 2026-12-04 as recommended, and D7 on 2026-12-04 (yes).** D5, D6 and D8–D14 stay open until Rob calls them.

| # | Question | Recommendation | Tradeoff |
|---|---|---|---|
| **D1** ✅ | Keep planning as a Plan layer, or drop planning and go save-only? | **Keep it** (the roadmap's default). Plan-only worlds keep the app useful without a save | It's most of Phase 5's work. Dropping it makes Phase 5 "delete the manual model" and little else |
| **D2** ✅ | Separate `planned_*` tables, or one `line`/`link` table with a plan/actual flag? | **Separate tables**, linked by `actual_line_id` | Some duplication (names, sections). In exchange, Phase 3's reconcile, audit and fingerprint code stays untouched, and a plan line can never be mistaken for a save line |
| **D3** ✅ | Shadow mode first, cutover with the 5.2 editors? Or migrate for real in 5.1? | **Shadow first** | A bit of extra code that lives a few weeks. Migrating in 5.1 means the old editors keep writing `manual_world` after the move, which is two sources of truth |
| **D4** ✅ | Machine model: whole machine count + one clock per line (+ hidden boost)? Or fractional counts like online calculators? | **Whole count + clock**, as in the game. Compare uses machine-equivalents, so "8 at 93.75%" matches "7 at 100% + 1 at 50%" | A line with one odd machine is either an average clock or two lines. Fractional counts are faster to plan but never match what you build |
| **D5** | Port today's feed engine (claims, least-supplied input, delivery pauses) onto plan tables as-is? Or plan on nameplate only? | **Port as-is** | Keeps the shortage warnings you rely on, and all of their complexity. Nameplate-only is much simpler but loses "this line is starved" |
| **D6** | Plan rates from the class-keyed reference (same as the save) instead of the old game-data JSON? | **Yes, at cutover**, with any differences listed in the report | A few planned numbers may shift slightly. Keeping the old JSON means plan and save disagree on the same recipe |
| **D7** ✅ | A route or vehicle that duplicates an export allocation becomes that allocation's transport detail, not a second flow? | **Yes** (that's today's precedence rule, made explicit) | A route whose rate differed from the allocation loses its own rate; it's kept in the report |
| **D8** | Uncommitted changes: migrate the working copy, and keep the last commit as one draft per world? | **Yes** | One extra draft per world that had changes. The alternative is losing either the commit or the working copy |
| **D9** | Metric history once Commit is gone: freeze the old plan history and start a per-import save balance history (4.2's open follow-up)? Or snapshot the plan on each saved draft? | **Freeze plan history, record per import** | No new plan-side history. Per-import history tracks what you actually built across play sessions, which is what you said you wanted to watch |
| **D10** | Match planned lines to save lines automatically, or suggest and let you confirm? | **Suggest, you confirm** (only when exactly one plan line and one save line share a factory and recipe) | One tap per line. Recipe-level Compare works with no matching at all |
| **D11** | Wait for the map calibration redo before cutover? | **Yes**: pins convert with the live calibration, so a good one makes the cm pins land where you meant | Cutover waits on a desktop session. Converting now with wiki bounds could leave pins slightly off around the machines |
| **D12** | Cutover is opt-in (a prompt that needs an export first), never forced? And Compare tolerance of 1% or 0.5/min? | **Opt-in, and that tolerance** | Shadow mode could linger if you never click it. A tighter tolerance flags rounding noise |
| **D13** | After 5.4, keep the frozen `manual_world` rows until you ask for a cleanup? | **Keep** | A little extra storage and export size. Deleting removes the re-run safety net |
| **D14** | Plan transport (stations, routes) editable in both plan-only and save-linked worlds, with transport Compare waiting for 4.1? | **Yes** | Save-linked worlds show manual-looking stations next to the save's. The alternative hides planned transport where it's most useful |

---

## 10. 5.0 acceptance (this doc)
- [x] D1–D4 decided (2026-12-04, as recommended)
- [ ] Rob has made calls on D5–D14 (or deferred some on purpose)
- [x] Field names in §3 checked against the final Zod in 5.1a (`packages/model/src/plan/tables.ts`). One addition: `planned_supply.status` and `review_note`
- [ ] Handoffs for 5.1a, 5.1b, 5.2 (three areas), 5.3 and 5.4 written from this doc
