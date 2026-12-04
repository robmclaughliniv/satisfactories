# Vendored sources

| File | Source | Version | License | Retrieved |
| --- | --- | --- | --- | --- |
| `satisfactorytools-1.2.5.0.json` | SatisfactoryTools game-data export, as loaded by https://www.satisfactorytools.com (SFTools, https://github.com/SatisfactoryTools/SFTools) | game `1.2.5.0`, `stable` branch, SFTools `buildId` `26281294`, `importedAt` `2026-11-06T12:16:26+01:00` | SFTools code is MIT; the served data has no license file (see below) | 2026-11-28, saved by Rob from the site's network panel |
| `world-resource-nodes-rockfactory.json` | rockfactory/satisfactory-logistics, `src/recipes/WorldResourceNodes.json` (https://github.com/rockfactory/satisfactory-logistics) | `main` branch as of 2026-12-04 (no tagged release) | MIT (© 2024 Leonardo Ascione) | 2026-12-04 |

SHA-256 of `satisfactorytools-1.2.5.0.json`: `24899923b1beec190edc3e1d3897b228b6be7fbe72beabd4bf15a101c8d23e83` (unmodified copy).

## License

SFTools (successor of greeny/SatisfactoryTools, both MIT) serves this file from its API, not from git,
so there is no commit to pin and no license file that covers the data itself. The values are
extracted from the game's own Docs file. No icons or images are vendored. Rob chose this file over
greeny's MIT-licensed `data1.0.json` (Nov 28) because it is 1.2 and the 1.0 → 1.2 diff is small.
When the game's `CommunityResources/Docs/en-US.json` is available, the Docs normalizer can replace it.

`buildId` is SFTools' own import id. It is not assumed to be the save header's BuildVersion, so the
dataset's `buildVersion` stays `null`.

## Hand-maintained inputs

- `extra-extractors.json`: Water Extractor and Resource Well Pressurizer, which the export doesn't mark as miners.
- `legacy-overrides.json`: app names that don't match the export (`Oil`), plus app alternates the export
  flags as non-alternate (Biocoal, Charcoal, Compacted Coal, Polyester Fabric, Turbofuel) and
  Pure Aluminum Ingot (alternate in the export, standard in the app).
- `building-aliases.json`: save actor classes that aren't the `Desc_` → `Build_` rewrite of the export's
  descriptor. Today: `Build_GeneratorBiomass_C` and the HUB's `Build_GeneratorIntegratedBiomass_C` →
  Biomass Burner (`Build_GeneratorBiomass_Automated_C`).

## World resource nodes

`world-resource-nodes-rockfactory.json` is an unmodified copy, MIT licensed (notice in `world-resource-nodes-rockfactory.LICENSE`; SHA-256
`ff70bde823006895bfb2286091046b0449f32e33f67911e1ccea6e2044a9d09f`). `pnpm --filter
@satisfactories/reference build:world-nodes` turns it into `data/world-nodes.json` (625 rows: 459 nodes,
118 well satellites, 17 well cores, 31 geysers; the one portable-miner deposit is dropped).

Why a table: ordinary saves keep every node actor and its position, but not its resource or purity
(only saves with randomised nodes write `mResourceClassOverride` / `mPurityOverride`, and those win).

Checks made on 2026-12-04:

- A second, independent MIT list (Fade97/satisfactory-logistics-map, `gamedata/resource_nodes.json`)
  agrees on all 608 nodes, wells and geysers it has (it calls oil wells `Desc_LiquidOilWell_C` and
  geysers `Desc_Geyser_C`).
- Node counts per resource and purity match the wiki's 1.0 totals (iron ore 39 impure, 42 normal, 46 pure).
- Rob's CeedaPak save (save version 52): all 608 node actors are in the table by name, within 1 m.
- Another-1-2 (1.2 fixture): 607 by name; one node 1.2 renamed (`BP_ResourceNode11` →
  `BP_ResourceNode20_UAID_04D9F5D42711A7C902_1245462149`) sits 1.3 m from the old one, so the importer
  falls back to the nearest same-kind node within 5 m (nodes are at least 18 m apart).
