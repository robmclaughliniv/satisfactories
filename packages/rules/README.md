# @satisfactories/rules

Phase 2.3, v1. Pure, deterministic functions that turn snapshot rows plus reference data into the
derived-view pieces Phase 2.2 and 3 need (spec §5, §6, §9.3). **Suggestions only: nothing here
writes decisions.** No imports from `apps/web`, `snapshot-store` or the DOM; Node-tested with Vitest.

```ts
import { derive, summarize } from '@satisfactories/rules';
import { dataset } from '@satisfactories/reference';

const d = derive(tables, dataset); // tables: SnapshotTables (importer output or store rows)
d.lines;  // LineSuggestion[]
d.links;  // LinkSuggestion[]
summarize(d, dataset); // counts, as pinned by the goldens
```

## API

| Function | What it returns |
| --- | --- |
| `snapshotViewFromRows(tables)` | `SnapshotView`: the row arrays plus `byKey`, `byId`, `componentsById`, `componentsByParent`, `edgesByBuildable` (id-keyed, since rows reference ids) |
| `buildGraph(view, { reference? })` | `Graph`: every buildable as a node (`endpoint` or `logistics`, with an `endpointKind`), belt and pipe edges oriented, `inferred` / `oriented` per edge |
| `findManifolds(graph)` | `ManifoldSet`: union-find components of logistics nodes, each with `upstream` / `downstream` / `undirected` endpoints, `medium`, edge counts; `endpointPorts` per endpoint |
| `suggestLines(graph, manifolds, reference)` | `LineSuggestion[]`: `fingerprint`, `recipe_short`, `recipe_name`, `machine_class`, `member_keys`, `input_manifolds`, `output_manifolds`, `unknown_manifolds`, `flags` |
| `idleMachines(graph)` | Production machines with no recipe set |
| `suggestLineLinks(lines, manifolds, reference, view?)` | `LinkSuggestion[]`: `from_line` → `to_line`, `item_short`, `medium`, `via_manifolds`, `source_rate`, `demand_rate` (rates need `view`) |
| `machineRates(buildable, reference)` / `lineRates(line, view, reference)` | items/min per product and ingredient, MW, notes |
| `detectFloors(tiles, { bbox?, polygon?, … })` / `floorOf(z, settings)` / `nearestFloor(z, floors)` | Floors from the `foundation_tile` Z histogram; the manual `{base_z_cm, floor_height_cm}` mode |
| `pointInPolygon(point, polygon)` / `membersOfPolygon(view, polygon, overrides)` | Factory membership, prefiltered by an in-memory grid (the `buildable_rtree` stand-in) |
| `derive(tables, reference)` / `deriveFromView(view, reference)` / `summarize(d, reference)` | All of the above in one call, and its counts |
| `formatReport(d, reference, meta)` | The readable report the CLI prints |

All outputs are sorted and fingerprinted (`stableHash`, a 64-bit cyrb53-style hash), so the same
snapshot gives deep-equal output whatever its row order.

### Line flags

| Flag | When |
| --- | --- |
| `bus_multi_recipe` | One of the line's input manifolds feeds machines with more than one recipe |
| `same_recipe_split_candidate` | Another suggestion with the same recipe shares an input or output manifold |
| `storage_in_path` | A storage container or fluid buffer touches one of the line's manifolds |
| `unwired` | A machine with no belt or pipe edge: a one-machine suggestion of its own |
| `direction_inferred` | An edge on the line's manifolds was oriented by the rules, or a boundary edge has no direction |
| `partial_ports` | A member has a port with `connection_state = partial` |

## Rule decisions (where the spec or handoff left room)

1. **`production_boost` is a multiplier, not a fraction.** The importer stores
   `mCurrentProductionBoost` as saved and writes 1 when it's absent on a production building
   (`packages/importer/src/mapSave.ts`), and Release-032 has 2 on a boosted Smelter. So rates use
   `× boost`, not the handoff's `× (1 + boost)`, and power uses `× boost²`.
2. **Somersloop boost multiplies products only.** Ingredients use `amount × 60 / duration × clock`;
   products add `× boost` (amplification adds output for the same input).
3. **Variable power** uses the recipe's `powerMW` range if it has one, else the building's, and
   reports the mean, with the clock and boost factors applied on top.
4. **Extractors** get power only (items need node purity, which isn't joined yet), and
   **generators** get nothing: the greeny dataset has no generator MW. Both are noted per machine.
   `summarize` power totals therefore leave generators out.
5. **Unwired machines** become one-machine suggestions flagged `unwired` (so Phase 3 can turn them
   into `unwired_machine` audit items); the summary counts them apart from wired lines.
   **Production machines with no recipe** aren't suggested; `idleMachines` lists them.
6. **Ports of unknown direction** (an unnamed pipe port the rules can't orient) are grouped in a third
   set, `unknown_manifolds`, which is part of the grouping key, and flag `direction_inferred`.
7. **Edge orientation for `direction_known = false`:** port names first (`*Output*` → out, `*Input*`
   → in, `ConveyorAny1` → `ConveyorAny0`), then the building (extractor pushes out, generator takes
   in, a recipe with only fluid inputs takes in, only fluid outputs pushes out). Pipe-to-pipe edges
   stay unoriented on purpose: direction inside a manifold doesn't change which manifold a machine
   sits on, so they don't set `direction_inferred` either.
8. **Endpoints vs logistics:** category `logistics`, plus the class prefixes in `src/graph.ts`
   (belts, lifts, splitters/mergers of every kind, pipes, junctions, pumps, valves, passthroughs).
   Everything else with a belt or pipe edge is an endpoint: production, extractor, generator,
   station, storage, `sink` (the AWESOME Sink) or `other` (Space Elevator, portals, …).
9. **Direct links:** two endpoints joined port to port get a manifold with no nodes (`direct`).
10. **Manifold ids** hash the sorted node keys, so a manifold keeps its id across re-imports only
    while its nodes don't change. Line fingerprints hash recipe + sorted member keys (handoff §3).
11. **Links** need A's product to be one of B's ingredients; one link per (A, B, item). A storage
    container in between ends the walk (no link; both lines get `storage_in_path`).
    `source_rate` is all of A's output of the item, not split across consumers.
12. **Floors:** 1 m buckets are summed over the area, buckets within 2 m cluster, and a cluster needs
    at least 4 foundations and 2% of the area's total. A floor's `zCm` is the bottom of its busiest
    bucket. A thick base of stacked foundations can show up as extra floors; the manual setting
    covers that.
13. **Polygons:** a point on an edge or vertex is inside. Membership covers the `buildable_rtree`
    categories (production, extractor, generator, station, storage). Exclude wins over include, and
    an include whose key isn't in the snapshot is dropped.
14. `packages/model/src/derived/types.ts` keeps its Step 3 placeholder shapes; the v1 types live here
    (plural manifolds, flags, rates). Phase 3 can fold them together.

## Phase 3: diff and reconciliation

| Function | What it returns |
| --- | --- |
| `diffSnapshots(prev, curr, ids?)` | `SnapshotDiff`: `added`, `removed`, `changed` (fields `recipe`, `clock`, `boost`, `transform`), `unchanged`, by buildable key, every category |
| `factoryChangeSummaries({ diff, prev, curr, reference, lines? })` | `FactoryChangeSummary[]`: per factory, members added / removed by class, changed counts, factory item-rate deltas and confirmed-line rate deltas (`lineRates`) |
| `worldMembership(view, factories)` | `{ members, owners }`: the same precedence as `snapshot-store`'s factory membership (exclude > include > polygon) |
| `reconcile({ ...ReconcileDecisionsSlice, view, reference, derived?, membership? })` | `ReconcileResult`: `lineMatches`, `currentLineMembers`, open `auditItems` (dismissed ones removed), `stats` |
| `auditFingerprint(type, factoryId, refs)` | `a_` + hash(type + factory id + sorted refs) |

Constants (approved in the Phase 3 handoff; tested in `src/reconcile.test.ts`):

| Constant | Value | Meaning |
| --- | --- | --- |
| `MATCH_JACCARD` | 0.5 | A line matches a suggestion when overlap / union ≥ this |
| `MATCH_SURVIVOR_SHARE` | 0.5 | …or when the overlap is ≥ this share of the line's surviving members |
| `SPLIT_SHARE` | 0.25 | A split / merge part counts when it holds ≥ this share |
| `UNASSIGNED_CLUSTER_CM` | 6400 | Loose machines outside factories within 64 m (2D, single linkage) are one item |
| `MOVE_THRESHOLD_CM` | 100 | A same-key buildable moved more than 1 m (3D) is `changed` with `transform` |

**D-P3a:** a new audit type, `link_orphaned` (a confirmed link whose endpoint line is gone,
archived or has no current members). It's a type-only change in `packages/model`; no table or
schema changed.

Judgment calls in `reconcile` (where the handoff left room):

1. **Union** for Jaccard uses all of the line's stored `member_keys` (deleted ones included), so a
   line that lost most of its machines falls back on the survivor-share rule.
2. **Survivors** are the line's stored members still in the save and still in its factory.
3. **Suggestions are cut per factory** (a suggestion straddling two factories is a part in each),
   and keep the whole suggestion's fingerprint.
4. **Archived lines** take part in matching (they keep their suggestion, so it isn't offered as new)
   but get no audits of their own.
5. On **`line_split`** the line still matches one part (the best by Jaccard) and its current
   members are that part; the other parts aren't also reported as `line_unmatched`. The same for
   the suggestion behind **`lines_merged`**.
6. **`orphaned_override`** is one item per factory (membership overrides) and one per line (line
   overrides), never per key. A missing `assign` key isn't a current member.
7. **`unwired_machine`** is one item per factory per recipe.
8. **`unassigned_machine`** covers production, extractors and generators outside every factory:
   one item per wired suggested line, the rest clustered at 64 m.
9. **`ambiguous_storage`**: a storage container inside a factory with no `storage_role`, fed by some
   suggestion's output manifold and feeding some suggestion's input manifold (an unknown-direction
   port counts both ways).
10. **`link_unconfirmed`**: a belt or pipe link suggestion between two matched, confirmed lines with
    no link row (confirmed or rejected) for the same lines and item. `mixed`-medium links are
    skipped. Its factory is the source line's.
11. **`link_orphaned`** reasons: `line_missing`, `line_archived`, `line_empty`, first one found
    (from end, then to end).
12. **Transform** compares position only (rotation isn't a change).

## Tests

`pnpm --filter @satisfactories/rules test`:

- **Unit** (`lines`, `rates`, `floors` tests): hand-built snapshots (`src/test/builder.ts`) for every
  rule and flag, Iron Plate rates at 100% / 250%, power scaling, polygons, floors, determinism.
- **Fixtures** (`src/fixtures.test.ts`, opt-in, skipped when the saves are missing): imports each
  `pnpm fixtures:fetch` save, runs the rules and compares `summarize` with
  `fixtures/golden/rules/<name>.json`. Refresh after a deliberate rules change:
  `UPDATE_GOLDENS=1 pnpm --filter @satisfactories/rules test`.
- **Rob's saves** in `fixtures/local/`: each gets `fixtures/local/<name>.rules.txt` (the readable
  report). With an L33 Andarr save there, the spike round 2 regression runs (Constructor
  `…2147390204` → Assembler `…2147091062` must be a line → link). With a CeedaPak save there, the
  derive must take under 2 s.
- **Performance** (`src/perf.test.ts`): a synthetic ~115k-buildable base, so CI has a timing too.
- **Reconcile** (`src/reconcile.test.ts`): every before/after case in the Phase 3 handoff, fingerprint
  stability and dismissals, the diff and change summaries, and a synthetic 800-group timing.
  `src/reconcile.fixtures.test.ts` (opt-in) reconciles each fixture save with empty decisions and
  with one whole-save factory, and prints the counts and timings.

## Report

```bash
pnpm --filter @satisfactories/rules report -- fixtures/local/<file>.sav        # readable
pnpm --filter @satisfactories/rules report -- fixtures/local/<file>.sav --json # everything
```

```bash
pnpm --filter @satisfactories/rules report:diff -- before.sav after.sav
```

`report:diff` prints what changed between two saves of one world (added / removed / changed, member
machines by class, output deltas) and the audit tray with one whole-save factory and no lines.

Paths are taken from where you ran pnpm. It prints every suggested line with its recipe, machine
count, items/min and MW, the unwired machines by recipe, and the links, plus parse / map / derive
timings.
