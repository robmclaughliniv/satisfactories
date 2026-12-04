# Spike round 3: transport in a real save (CeedaPak)

**Date:** 2026-12-04 · **Save:** CeedaPak_Large (SaveVersion 52, build 445319; not 1.2) · **For:** Phase 4.1 (transport) and the map-layers plan

**Caveat:** every path below is confirmed on **SaveVersion 52 only**. 1.2 saves are SaveVersion 58 and its vehicle rework may move some of
them. Re-run `pnpm --filter @satisfactories/rules spike:transport` and `spike:import` on the first 1.2 save with transport before trusting them there.
The importer already lists anything it can't find in `provisionalTransport.missingPaths`, so a moved path shows up at import, not as wrong data.

## What CeedaPak holds
| Thing | Count | Class |
|---|---|---|
| Trains (with timetables) | 6 (6 locomotives, 15 freight wagons) | `BP_Train_C`, `FGRailroadTimeTable` |
| Train stations | 17 | `Build_TrainStation_C` + `FGTrainStationIdentifier` |
| Freight platforms | 31 (no fluid platforms, no empty platforms) | `Build_TrainDockingStation_C` |
| Drone ports / drones | 42 ports (22 paired) / 20 drones | `Build_DroneStation_C` + `FGDroneStationInfo`, `BP_DroneTransport_C` |
| Truck stations / trucks | 6 / 2 (5 saved paths) | `Build_TruckStation_C` + `FGDockingStationInfo`, `BP_Truck_C` |
| Hypertubes | 218 tubes, 58 entrances, 18 passthroughs | `Build_PipeHyper_C`, `Build_PipeHyperStart_C`, … (people only, not 4.1 links) |
| Rail | 443 tracks + 48 integrated, 165 signals | `Build_RailroadTrack_C`, … |

## Confirmed paths (v52)
| Need | Path | Notes |
|---|---|---|
| Train → timetable | `BP_Train_C.properties.TimeTable` → `FGRailroadTimeTable` | All 6 trains had one |
| Stops | `FGRailroadTimeTable.properties.mStops[]` (`TimeTableStop`) | `.Station` → `FGTrainStationIdentifier`, whose `mStation` is the station buildable and `mStationName` its name |
| Per-stop rules | `mStops[].DockingRuleSet` (`TrainDockingRuleSet`) | `DockingDefinition` (all `TDD_LoadUnloadOnce` here), `DockForDuration`, `IsDurationAndRule`, `IgnoreFullLoadUnloadIfTransferBlockedByFilters`, `LoadFilterDescriptors[]`, `UnloadFilterDescriptors[]` (all empty in CeedaPak) |
| Platforms of a station | `PlatformConnection0/1.mConnectedTo` chain from the station (the importer already walks it) | Index 1 = next to the station. A station with platforms on both sides gets two "#1"s |
| Platform load/unload | `Build_TrainDockingStation_C.properties.mIsInLoadMode` | **New:** the game omits it when true. Absent = **load**, `false` = unload. Confirmed by the transfer timers and rates on all 31 platforms. Was mapped to `unknown`; fixed in 4.1 |
| Truck station mode | `Build_TruckStation_C.properties.mIsInLoadMode` | Same rule: absent = load |
| Trucks at a station | `Build_TruckStation_C.properties.mDockingVehicleStatistics` (map: truck → `mTimeSinceLastDocking`, `mWeightedAverageTimeBetweenDocks`, `mWeightedAverageItemsTransferred`) | **New:** this names which trucks dock where, so truck routes don't need path inference. Stale entries have an empty truck ref; skip them. Stop order isn't recorded (the path is `mTargetList` → target points; 18 of 387 points carry `mWaitTime`, i.e. stops) |
| Truck name | `FGSavedWheeledVehiclePath.mPathName` via the shared `mTargetList` | Truck stations have no name in v52 (`FGDockingStationInfo` only has `mStation`) |
| Drone pairing | `FGDroneStationInfo.properties.mPairedStation` → the other port's info | 22 of 42 ports paired. Names in `mBuildingTag` |
| Drone home / drone | `Build_DroneStation_C.mStationDrone`, `BP_DroneTransport_C.mHomeStation` | The paired port is the destination; the port with the drone is home |
| Drone direction + rate | `FGDroneStationInfo.properties.mLatestDroneTrips[]` (`TripDuration` s, `IncomingItemCount`, `OutgoingItemCount`, `…Stacks`) | Incoming = destination → home, outgoing = home → destination. Matched every port's IN/OUT name in CeedaPak |

## Measured rates (useful for 4.2's "configured rate" limitation)
The save does store real throughput, in three places:
- **Production machines and miners:** `mLastProductivityMeasurementProduceDuration ÷ mLastProductivityMeasurementDuration` is the share of the last ~5-minute window spent producing (CeedaPak: 734 of 2,243 sampled machines at 0%, 639 at 100%, the rest between). `mProductivityMonitorEnabled`, `mCurrentProductivityMeasurement*` sit beside it. This is the game's own productivity %, so 4.2 could show "configured × productivity" as a measured rate. Not built in 4.1; a follow-up.
- **Freight platforms:** `mSmoothedLoadRate` / `mSmoothedUnloadRate` (likely items per second; the CeedaPak values pair up across each train's load and unload ends, e.g. 13.74 and 13.75). Stored raw as `platform.smoothed_rate`; the unit isn't confirmed, so the app doesn't show it yet.
- **Drones:** items per trip ÷ trip seconds (above). Stored on `drone_route`.

## Schema changes this drives (snapshot schema v4)
- `platform.mode`: absent property now maps to `load`. `unknown` stays for platforms whose class we don't recognise.
- `platform.smoothed_rate` REAL null (raw, from the property for its mode).
- `station.mode` (`load`/`unload`/null): truck stations only.
- `drone_route.trip_seconds`, `items_in_per_trip`, `items_out_per_trip` REAL null (averages of `mLatestDroneTrips` on the home port).
- `vehicle_route_station` for trucks: one row per truck per station from `mDockingVehicleStatistics`, `inferred = 1` (seen docking, not a configured order), ordered by station key.
- All transport tables lose `@provisional` (still flagged "v52-confirmed" until a 1.2 save checks them).

## For the map-layers plan
- Train lines: station → station from each train's stops (12 stops across 6 trains). Rail geometry is the 491 track pieces if you want to draw the actual rails.
- Drones: port → paired port, with direction from the trip stats.
- Trucks: truck → the stations in its docking stats; the driven path is the chain of `BP_VehicleTargetPoint_C` actors (`mNext`) from the truck's target list, each with a transform.
- Hypertubes: `Build_PipeHyper_C` pieces plus `Build_PipeHyperStart_C` entrances; connections are `FGPipeConnectionComponentHyper` (761). Not parsed into the snapshot today.

## Expected links in CeedaPak (4.1 acceptance)
- **Trains (6):** Coal 1 (TTS - Coal 1 → ST - Coal IN 1), Quartz (TTS - Quartz 1 → ST - Quartz IN), SAM (GS - SAM OUT → Iris - SAM IN), Limestone (GS - Limestone OUT 1 → Iris - Limestone IN 1), Coal (GS - Coal OUT → Iris - Coal IN 1), Coal 2 (GS - Coal 2 OUT → Iris - Coal IN 2).
- **Drones:** 22 pairings, 20 with trip stats (e.g. ST - Aluminum Casings OUT → CC - Aluminum Casings IN). The other 2 are ports paired back to a port that already points at them (both ends set `mPairedStation`); count those once.
- **Trucks (2):** truck 1 loads at one station and unloads at two; truck 2 runs one load → one unload.
