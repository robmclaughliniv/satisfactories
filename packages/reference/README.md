# @satisfactories/reference

Class-name-keyed game reference data (items, recipes, buildings, resources) per game version, plus a
bridge map to today's display-name app data. Save files identify everything by short class name
(`Recipe_IronPlate_C`, `Desc_OreGold_C`, `Build_ConstructorMk1_C`); this package is what they join to.

## Boundary

No DOM, no React, no imports from `apps/web` (same as `@satisfactories/model`). The build script reads
the app's JSON to make the bridge map; runtime code does not.

## Layout

```
sources/        vendored raw inputs + README (url, commit, license, date) + hand overrides
data/           generated, committed: reference-<datasetId>.json, legacy-name-map.json, legacy-coverage.json
scripts/        build-reference.ts (sources → data, deterministic, sorted keys)
src/schema.ts   Zod: ReferenceDataset, LegacyNameMap
src/lookup.ts   shortClass, createLookup, joinClassNames
src/normalize/  satisfactorytools.ts (current source), docs.ts + docs-text.ts (the game's Docs file)
src/diff.ts     diffDatasets / formatDiffMarkdown: what changes between two datasets
scripts/        docs-report.ts (a Docs file → report + dataset in fixtures/local/, never data/)
src/test/fixtures/docs-fake/  FAKE hand-made Docs file for tests (not game data)
```

Regenerate after changing anything in `sources/`:

```sh
pnpm --filter @satisfactories/reference build:data
```

## Conventions

- Keys are short class names. Buildings use the `Build_*` actor class (what saves store); SFTools'
  `Desc_*` descriptors are rewritten. `getBuilding` accepts either.
- Amounts are per craft. Fluids are in **m³** (the game's Docs file uses mL; divide by 1000).
  Durations in seconds. Rates (per minute) belong to `packages/rules`, not here.
- `powerMW` on a building is its fixed draw, or the min/max range of its recipes for variable-power
  buildings (Converter, Particle Accelerator, Quantum Encoder). Variable-power recipes carry their own
  `powerMW: {min, max}`.
- `buildVersion` is null for SFTools data (`source: "greeny"`); the Docs normalizer sets it from the game's BuildVersion.

## The game's Docs file (Phase 4.3)

`fromDocs()` / `readDocs()` read `<Satisfactory install>/CommunityResources/Docs/en-US.json` into the same
`ReferenceDataset`. They are tested on a hand-made fixture only, and nothing the app loads uses them yet.

Review a real file without changing anything:

```sh
pnpm --filter @satisfactories/reference docs:report -- path/to/en-US.json --game-version 1.2.x.x --build-version <BuildVersion>
```

This writes `fixtures/local/docs-report/` (gitignored): `report.md` (skipped recipes, warnings, unused
classes, save class join, app name bridge, and a class-by-class diff against the current dataset),
`diff.json`, and the normalized `reference-docs-<version>.json`. The BuildVersion is in any save's header.

Points to confirm on the first real file (the fixture follows community parsers, not the game):
fluid `mEnergyValue` per mL; alternates that lack the `Alternate:` prefix; the Water Extractor and
Resource Well rates; any item or building class groups the reader doesn't know (listed under "Not used").

Switching the app to it is a separate change: vendor the file in `sources/`, add a docs branch to
`build:data` and `CURRENT_SOURCE`, review the diff, then rerun `build:data`.

## Switching versions

Vendor the new source in `sources/`, point `src/current.ts` and the import in `src/index.ts` at it,
and rerun `build:data`.
