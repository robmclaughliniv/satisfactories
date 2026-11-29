## Round 2 — Rob cloud saves (`fixtures/rob-*.sav`)

### Fixture triage

| File | Size (compressed) | H / S / B | Label | SessionName | Play (s) | modFlags | SaveIdentifier | SaveDataHash |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `rob-Ceeda-Pak_Large.sav` | 10.64 MB | 14 / **52** / 445319 | **older** (not 1.2) | CeedaPak | 904826 | 1 (modded) | `N2waYk9hBeCDCcOYE6FNMQ` | `688b001f570a03c8a3caca2403b63f28` |
| `rob-L33 Andarr_Small.sav` | 456 KB | 14 / **60** / 520140 | **1.2** | L33 Andarr | 66874 | 0 | `Huq--U6-Kl6ROi2-s64IHg` | `e5ea511b80ce6a4c776b7a6222707ca8` |

**There is no 1.2 megabase in this corpus.** The only 1.2 save is the small `rob-L33 Andarr_Small.sav` fixture; the large stress save is pre-1.2 (SaveVersion 52) and modded. **Primary fixture for schema probes 2–5:** `rob-L33 Andarr_Small.sav` (largest 1.2 available). **No before/after pair:** different `SaveIdentifier` values (see `findings/round2/stable-ids.json`).

### 1. Performance (both `rob-*.sav`, Chrome worker)

Median of 3 full parses in headless Chrome (`findings/round2/browser-performance.json`):

| File | Median parse (ms) | Objects | rawBytes | trailingData |
| --- | --- | --- | --- | --- |
| `rob-Ceeda-Pak_Large.sav` | **~4753** | 169483 | 0 | 100679 |
| `rob-L33 Andarr_Small.sav` | **~114** | 5092 | 0 | 1678 |

**Worker heap (CDP `HeapProfiler.getHeapUsage` on worker targets):** not captured in this headless run (`cdpMaxWorkerHeapMb` and in-worker `performance.memory` both null). Page-thread heap stayed ~33–41 MB and does not reflect worker RSS. **Conservative Node parse RSS** on the large save (single fresh parse): **~1.27 GB** (`findings/round2/memory-node-rss.json` and spot check). Ceeda wall time is under the ~15 s bar; memory is under ~2 GB on the **available largest personal save**, but that file is **not 1.2**.

### 2. `trailingData` breakdown (primary: L33)

Top partial classes (full top 30: `findings/round2/trailing-data.json`):

| Short class | Count (L33) |
| --- | --- |
| FGFactoryConnectionComponent | 876 |
| FGInventoryComponent | 338 |
| FGPowerConnectionComponent | 164 |
| … | … |

**Are production machines, extractors, generators, belts, lifts, splitters, mergers, pipes, stations, platforms, or vehicles affected?**

- **Placed actors (`Build_*` with transform): no** — `buildableActorTrailingCount: 0` on L33 (same on Ceeda).
- **Child components: yes** — especially `FGFactoryConnectionComponent` (876 partial on L33; **148 lack `mConnectedComponent`**). That impacts `component`, `edge`, and `buildable.partial` import health, not machine recipe/position on the actor row.

### 3. Transport probes (primary L33 + SaveVersion 52 note from Ceeda)

| Probe | Primary (L33 1.2) | Property path + example |
| --- | --- | --- |
| Train timetable stops | **absent_from_sample** (no train) | — |
| Freight platform load/unload | **absent_from_sample** | — |
| Per-stop item rules/filters | **absent_from_sample** | — |
| Drone port destination | **absent_from_sample** | — |
| Truck station / route | **absent_from_sample** | — |
| Fluid trucks | **absent_from_sample** | — |

**SaveVersion 52 note (`rob-Ceeda-Pak_Large.sav`, not primary):** see `findings/round2/transport.json` — e.g. `BP_Train_C.properties.TimeTable` → `FGRailroadTimeTable.properties.mStops` (2 stops, `DockingRuleSet` on stop), `properties.mIsInLoadMode` on dock, `FGDroneStationInfo.properties.mPairedStation`, truck `mDockingVehicleStatistics`.

### 4. Belt graph proof (primary L33)

Example line: `Build_ConstructorMk1_C_2147390204` → belts → mergers/splitters → `Build_AssemblerMk1_C_2147091062` (12 hops — `findings/round2/belt-graph.json`).

- **Direction:** `mDirection` not present on sampled `FGFactoryConnectionComponent`; **infer** from port names (`Output0` → `ConveyorAny*` / `Input0`).
- **1.2 chains:** **176** `FGConveyorChainActor*` with `specialProperties.firstBelt` / `lastBelt` / `beltsInChain`; **188** individual `Build_ConveyorBelt*` actors still present (**coexist**).

### 5. Lightweight foundations (primary L33)

- **970** lightweight buildable instances via `FGLightweightBuildableSubsystem`.
- **Positions readable:** `specialProperties.buildables[].instances[].transform.translation` (example `{-41600, -94400, 400}`) — `findings/round2/lightweight.json`.

### 6. Stable IDs

**Skipped:** `pair: null` — rob saves do not share `SaveIdentifier` (`findings/round2/stable-ids.json`).

### 7. Map markers (rob saves)

**Found** on both: `FGMapManager.properties.mMapMarkers` — L33 **7** markers (e.g. name `Crate`, icon `653`, position via `properties.Location`); Ceeda **29** markers — `findings/round2/map-markers.json`.

---

### Round 2 verdict: **GO-with-gaps**

| Criterion | Bar | Result |
| --- | --- | --- |
| 1.2 megabase parse | Production Step 6 intent | **Not met** — only small 1.2 save; largest Rob save is SV52 |
| Time (Chrome worker, largest Rob) | ≤ ~15 s | **~4.8 s** (Ceeda) |
| Memory | ≤ ~2 GB worker | **~1.27 GB Node RSS** (Ceeda); worker CDP heap **unmeasured** this run |

**Gaps → schema impact (`schema-design-step3.md` §1.3 PROVISIONAL unless noted):**

| Gap | Tables / fields |
| --- | --- |
| No late-game **1.2** megabase | All snapshot stress assumptions; Step 6 still blocked for 1.2 scale |
| Transport absent on 1.2 primary | `station`, `platform`, `vehicle`, `timetable_stop`, `drone_route`, `vehicle_route_station` — finalize against a 1.2 save that contains trains/trucks/drones |
| Belt direction not in save | `edge.direction_known` often false; inference required |
| Partial connection components | `unknown_object`, `buildable.partial`, `edge` completeness |
| `map_marker` | **Unblocked** — path confirmed; can leave PROVISIONAL until 1.2 marker sample |
| `foundation_tile` | **Unblocked** — positions confirmed on L33 (970 instances) |

### Round 2 artifacts (committed)

- `findings/round2/*.json`
- Harness: `src/round2.ts`, `scripts/round2-probes.ts`, `scripts/round2-browser.mjs` (`npm run round2:probes`, `npm run round2:browser`)