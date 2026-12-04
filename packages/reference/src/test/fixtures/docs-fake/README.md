# FAKE Docs fixture

`FAKE-en-US.json` is **hand-made test data**, not a copy of the game's file. It mimics the shape of
`<Satisfactory install>/CommunityResources/Docs/en-US.json` as public community parsers describe it
(greeny/SatisfactoryTools `bin/parseDocs`, lydianlights/satisfactory-docs-parser), so `fromDocs()` can be
built and tested before the real 1.2 file is available. Descriptions say `FAKE`; icon paths are made up.

What it covers on purpose:

- A top-level array of `{ NativeClass, Classes }` groups, with both the 1.0 spelling
  (`/Script/CoreUObject.Class'/Script/FactoryGame.FGRecipe'`) and the older `Class'/Script/FactoryGame.FGItemDescriptorBiomass'`.
- Every value as a string (`"4.000000"`, `"SS_MEDIUM"`, `"RF_LIQUID"`).
- Ingredient and product lists in the game's packed text format, in both the 1.0 spelling
  (`(ItemClass="/Script/Engine.BlueprintGeneratedClass'/Game/....Desc_X_C'",Amount=3)`) and the older one
  (`ItemClass=BlueprintGeneratedClass'"/Game/....Desc_X_C"'`, on `Recipe_Screw_C`).
- Fluids in mL (Water 4000 on Pure Iron Ingot) and fluid fuel energy per mL (Fuel 0.75).
- `mProducedIn` mixing machines, the workbench, `/Script/FactoryGame.FGBuildableAutomatedWorkBench`, and
  non-machine recipes (build gun, workshop-only) that the reader must skip.
- A variable-power building and recipe (Converter), extractors (Miner, Water Extractor), generators
  (Coal with water; Biomass Burner whose fuel is the native class `FGItemDescriptorBiomass`), and a
  class group the reader ignores (conveyor belt).

The file on disk is UTF-8 so it diffs cleanly. Tests re-encode it as UTF-16 LE with a BOM, the way the
game ships it. Numbers for classes that also exist in the current dataset match it, except where the
test lists a deliberate difference (fewer generator fuels).
