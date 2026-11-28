# Vendored sources

| File | Source | Version | License | Retrieved |
| --- | --- | --- | --- | --- |
| `satisfactorytools-1.2.5.0.json` | SatisfactoryTools game-data export, as loaded by https://www.satisfactorytools.com (SFTools, https://github.com/SatisfactoryTools/SFTools) | game `1.2.5.0`, `stable` branch, SFTools `buildId` `26281294`, `importedAt` `2026-11-06T12:16:26+01:00` | SFTools code is MIT; the served data has no license file (see below) | 2026-11-28, saved by Rob from the site's network panel |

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
