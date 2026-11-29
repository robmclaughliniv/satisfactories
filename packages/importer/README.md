# @satisfactories/importer

Step 6 Track 1b. `mapSave(parsed, header, reference, opts)` turns a parsed `.sav` into the snapshot
row, the per-snapshot table rows and an `ImportReport` (contracts in `@satisfactories/model`,
`src/import`). Pure TypeScript, no worker, DOM or I/O. It never throws on odd save content: what it
can't read is counted in the report.

```ts
import { mapSave } from '@satisfactories/importer';
import { dataset } from '@satisfactories/reference';

const { snapshot, tables, report } = mapSave(parsed, header, dataset, { snapshotId, importedAt, fileSize, fileMtime });
```

For Track 2: drop the `parsed` tree as soon as `mapSave` returns (the result holds no reference to
it). The save type is the structural `SaveLike` (`src/saveLike.ts`); `saveLike.typetest.ts` checks
that the library's `SatisfactorySave` fits it, so `tsc` fails if a library upgrade moves a field we
read. Swap in sav-parser's `RawSave` type there once Track 1a lands.

## Evidence

The spike repo (`satisfactories-sav-spike`) is not on GitHub yet, so the property paths below were
checked by parsing the public test saves in
[etothepii4/satisfactory-file-parser](https://github.com/etothepii4/satisfactory-file-parser) at
commit `9574911`, `src/test/`, with the same library version (4.1.2, `throwErrors: false`):

| Save | SaveVersion | Notes |
|---|---|---|
| Release-032 | 46 | 1,098 buildables; trains, trucks, drones; lifts with `mDirection` |
| 265 | 46 | 30,926 buildables, modded; map markers, timetables, overclocks and shards |
| Ported-11-to-12-Exp | 58 | 1.1 save opened in 1.2 |
| Another-1-2 | 60 | 1.2 game-mode save with resource overrides |

None of them is a 1.2 save of L33 Andarr's size, so the 1.2-specific paths are the ones to recheck
against the spike's `findings/` (see "Gaps" below). Unit tests use small excerpts shaped like these
saves; no `.sav` is committed. `src/fullSave.smoke.test.ts` runs the whole mapping on a save's JSON
when `IMPORTER_SAVE_JSON` is set.

Whole-save timings on this machine (Node 22): 265.sav maps in about 0.8 s, Release-032 in 45 ms.

## Mapping

| Table | Source | Notes |
|---|---|---|
| `buildable` | Every actor whose short class matches `/^build_/i` (mods use `build_Beltmk7_C`, `BUILD_Potty_mk1_C`), plus vehicles (`BP_Locomotive_C`, `BP_FreightWagon_C`, `BP_Tractor_C`, `BP_Truck_C`, `BP_Explorer_C`, `BP_Golfcart*_C`, `BP_DroneTransport_C` and other `BP_*` under `/Buildable/Vehicle/`, except `BP_Train_C` and target points) | key = `instanceName`; x/y/z and quaternion from `transform` |
| `buildable.category` | `reference.getBuilding(class)` (handles `Desc_`→`Build_` and `buildingAliases`): production → production, extraction → extractor, power → generator. Else ordered class-prefix rules in `src/categories.ts` (station, logistics, storage, generator, power, extractor). Else `other` | Known non-factory buildings (HUB, architecture, decor, signs, lights…) go to `other` without being listed as unresolved; anything else is listed in `report.unresolvedClasses` and stored as `unknown_object` (`unknown_class`) |
| `buildable.recipe_short` | `mCurrentRecipe` (ObjectProperty) | |
| `buildable.clock` | `mCurrentPotential` (FloatProperty, 2.5 = 250%) | The game leaves it out at 100%. 1.0 when absent on a machine (has `mInventoryPotential`, or category production / extractor / generator); null otherwise. 265.sav: 51 machines at 2, 2.5, 1.5, 0.2 |
| `buildable.production_boost` | `mCurrentProductionBoost` (FloatProperty) | 1 when absent on a production building, null otherwise. Release-032: 2 on a Smelter and a Converter |
| `buildable.shards` | Sum of `NumItems` for `Desc_CrystalShard_C` in the component named by `mInventoryPotential` (`mInventoryStacks.values[i].properties.Item.value.itemReference.pathName`) | 0 when the machine has a potential slot but no shards; null for buildings without one |
| `buildable.partial` | The actor, or any of its components, has raw-bytes properties or trailing data other than `[0,0,0,0]` | See D-T1 below |
| `component` | The actor's `components[]`, then any object whose `parentEntityName` is a buildable | `port_name` = instance-name suffix after the parent's name |
| `component.kind` | `FGFactoryConnectionComponent` → conveyor_port; `FGPipeConnectionComponent`, `FGPipeConnectionFactory` → pipe_port; `FGInventoryComponent*` → inventory, or potential when it is the actor's `mInventoryPotential`; `FGPowerConnectionComponent`, `FGPowerInfoComponent` → power; else other | Hypertube ports (`FGPipeConnectionComponentHyper`) are other |
| `component.connection_state` | `mConnectedComponent` resolves to an object in the save → connected; else partial when the port has meaningful trailing data; else unconnected | Ports only. An unresolved target is stored as unconnected and warned |
| `edge` | One row per connected port pair, deduped; belt for conveyor ports, pipe for pipe ports | `mConnectedComponent` is symmetric on every test save (0 one-sided links). See D-T3 for direction |
| `inventory_item` | Every inventory / potential component's `mInventoryStacks`; empty slots (no item or 0) skipped | role from the actor property that names the component (`mInputInventory` input, `mOutputInventory` output, `mFuelInventory` fuel, `mInventoryPotential` potential, `mStorageInventory` / `mInventory` storage), else from the suffix, else storage |
| `resource_node` | `BP_ResourceNode_C`, `BP_FrackingSatellite_C` with both `mResourceClassOverride` (ObjectProperty → `Desc_*`) and `mPurityOverride` (`EResourcePurity::RP_Inpure / RP_Normal / RP_Pure`) | `extractor_id` from any buildable's `mExtractableResource`. Nodes without overrides are skipped and counted in a warning (see Gaps) |
| `foundation_tile` | `FGLightweightBuildableSubsystem.specialProperties.buildables[]` (`typeReference.pathName`, `instances[].transform.translation`) for `Build_Foundation*`, `Build_Flat_Frame*`, `Build_Floor*` | tile = `floor(x/1600), floor(y/1600)`, z bucket = `floor(z/100)`. Other lightweight classes (walls, ramps, beams, pillars) are counted in `report.foundations.otherArchitecture` only. Foundations saved as actors stay `buildable` rows (`other`) |
| `map_marker` | `FGMapManager.mMapMarkers.values[]`: `MarkerID` (ByteProperty, `value.value`), `Location` (Vector_NetQuantize `X/Y/Z`), `Name`, `IconID` | id falls back to the array index when `MarkerID` is absent |
| `unknown_object` | One row per object: raw bytes > meaningful trailing data > unresolved `Build_*` class | Capped at `opts.unknownObjectCap` (10,000); `report.unknownObjects.total` has the full count |

### Transport (provisional, `opts.includeProvisionalTransport`, default on)

| Table | Source |
|---|---|
| `station` | `FGTrainStationIdentifier.mStation` + `mStationName` (TextProperty); `FGDroneStationInfo.mStation` + `mBuildingTag`; `FGDockingStationInfo.mStation` (truck) + `mBuildingTag` |
| `platform` | From each `Build_TrainStation_C`, walk `PlatformConnection0/1.mConnectedTo` (`FGTrainPlatformConnection`); index = steps from the station. `Build_TrainDockingStation_C` → solid, `…Liquid_C` → fluid; empty platforms count towards the index but get no row. mode from `mIsInLoadMode`, unknown when absent |
| `vehicle` | `BP_Train_C` (name `mTrainName`), `BP_Truck_C` / `BP_Tractor_C` (truck; name from `FGSavedWheeledVehiclePath.mPathName` with the same `mTargetList`), `BP_DroneTransport_C` |
| `timetable_stop` | `BP_Train_C.TimeTable` → `FGRailroadTimeTable.mStops[]`: `Station` (→ identifier → station) and `DockingRuleSet` flattened to JSON |
| `vehicle_route_station` | Trains: the timetable stops, `inferred = false` |
| `drone_route` | `FGDroneStationInfo.mPairedStation` |

Missing pieces leave tables empty and land in `report.provisionalTransport.missingPaths`. Trucks
always add one entry: the save stores a truck route as driving target points, not as stations, so
truck `vehicle_route_station` rows aren't produced.

## Deviations and decisions

- **D-T1 Benign trailing data.** In 4.1.2 nearly every component ends with four zero bytes the
  library doesn't consume (2,171 of 2,194 components on Release-032; every component with trailing
  data on Ported-11-to-12-Exp and Another-1-2 had exactly `[0,0,0,0]`). Counting those as partial
  would mark almost every port partial, so they are treated as fully read and only counted in a
  warning. Any other trailing data counts as partial. The round-2 report's 1,678 trailing-data
  objects on L33 are likely these.
- **D-T2 Unresolved means unknown.** Known non-factory buildings (HUB, architecture, decor and the
  like, `KNOWN_OTHER` in `src/categories.ts`) go to `other` without counting as unresolved, so
  `unresolvedClasses` lists only classes we can't place. On 265.sav (modded) all 46 unresolved
  classes are mod classes.
- **D-T3 Edge direction.** Output → input by `mDirection` when present (SV46 writes it on belt and
  lift `ConveyorAny*` ports; 1.2 leaves it out), else by port name (`*Output*` / `*Input*`,
  case-insensitive: `InPut3` exists), else belts and lifts use `ConveyorAny0` = input end,
  `ConveyorAny1` = output end. All 434 `ConveyorAny*` ports with `mDirection` on Release-032 follow
  that, and no `ConveyorAny0`↔`ConveyorAny0` link exists on 265 or Ported. Belt edges with unknown
  direction: 0 of 13,515 on 265.sav. Pipe `Connection*` / `PipelineConnection*` pairs stay
  `direction_known = false`.
- **D-T4 No power edges.** Power links are `mWires` on `FGPowerConnectionComponent`, not
  `mConnectedComponent`. Left for a later step.
- **D-T5 Partial counts.** `snapshot.partial_count` = partial buildables + partial components;
  `snapshot.warning_count` = `report.warnings.total` (parser warnings + one per importer warning kind).
- **D-T6 Dataset build.** The current dataset (`greeny-1.2.5.0`) has `buildVersion: null`, so
  `saveIsNewer` is always false and a warning says so.

## Gaps

- **Resource nodes on ordinary saves.** Saves without game-mode overrides don't store a node's
  resource or purity; those come from the map. Until a static node table (instance name → resource,
  purity, position) is bundled, `resource_node` is filled only from overrides (577 rows on
  Another-1-2, 0 on the others).
- **1.2 at scale.** Port names, `mCurrentPotential`, trailing data and the transport paths were only
  checked on the saves above. The spike's L33 Andarr data would confirm them on a large 1.2 save.
