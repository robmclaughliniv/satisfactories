/**
 * Transport tables (schema-design-step3 §1.3, snapshot schema v4). Paths were confirmed on
 * SaveVersion 52 by spike round 3 (CeedaPak: trains, trucks, drones) and on 265.sav (SV46);
 * 1.2's vehicle rework may move them. Anything not found is left empty and listed in
 * `missingPaths`. Nothing here throws.
 */
import type {
  DroneRouteRow,
  PlatformRow,
  StationRow,
  TimetableStopRow,
  VehicleRouteStationRow,
  VehicleRow,
} from '@satisfactories/model';
import { arrayValues, bool, num, prop, ref, shortClass, text } from './props';
import type { SaveObjectLike } from './saveLike';

export type TransportTables = {
  station: StationRow[];
  platform: PlatformRow[];
  vehicle: VehicleRow[];
  timetable_stop: TimetableStopRow[];
  drone_route: DroneRouteRow[];
  vehicle_route_station: VehicleRouteStationRow[];
};

export type TransportInput = {
  snapshotId: string;
  objects: Iterable<SaveObjectLike>;
  byName: Map<string, SaveObjectLike>;
  /** buildable key → buildable.id */
  buildableIds: Map<string, number>;
};

const TRAIN_STATION = 'Build_TrainStation_C';
const TRUCK_STATION = 'Build_TruckStation_C';

/** `mIsInLoadMode`: the game omits it at its default, which is load (spike round 3). */
function loadMode(o: SaveObjectLike | undefined): 'load' | 'unload' {
  return o && bool(o, 'mIsInLoadMode') === false ? 'unload' : 'load';
}
const DOCK_SOLID = /^Build_TrainDockingStation_C$/;
const DOCK_FLUID = /^Build_TrainDockingStationLiquid_C$/;
const PLATFORM_ANY = /^Build_Train(DockingStation|DockingStationLiquid|PlatformEmpty|PlatformEmpty_02)?_C$|^Build_TrainPlatform/;

/** Strips `propertyTagType` and other library bookkeeping so rules_json stays small and stable. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function plain(v: any): unknown {
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') {
    if ('pathName' in v && 'levelName' in v) return v.pathName ? shortClass(v.pathName) : null;
    if (v.properties && typeof v.properties === 'object') {
      return Object.fromEntries(Object.entries(v.properties).map(([k, p]) => [k, plain(p)]));
    }
    if ('values' in v && Array.isArray(v.values)) return v.values.map(plain);
    if ('value' in v) {
      const inner = v.value;
      if (typeof inner === 'string' && inner.includes('::')) return inner.slice(inner.lastIndexOf('::') + 2);
      if (inner && typeof inner === 'object' && typeof inner.value === 'string') {
        const s = inner.value as string;
        return s.includes('::') ? s.slice(s.lastIndexOf('::') + 2) : s;
      }
      return plain(inner);
    }
  }
  return v;
}

export function mapTransport({ snapshotId, objects, byName, buildableIds }: TransportInput): {
  tables: TransportTables;
  missingPaths: string[];
} {
  const t: TransportTables = { station: [], platform: [], vehicle: [], timetable_stop: [], drone_route: [], vehicle_route_station: [] };
  const missing = new Set<string>();

  const trainIds: SaveObjectLike[] = [];
  const droneInfos: SaveObjectLike[] = [];
  const dockInfos: SaveObjectLike[] = [];
  const trains: SaveObjectLike[] = [];
  const wheeled: SaveObjectLike[] = [];
  const drones: SaveObjectLike[] = [];
  const savedPaths: SaveObjectLike[] = [];
  const trainStations: SaveObjectLike[] = [];
  const truckStations: SaveObjectLike[] = [];
  for (const o of objects) {
    switch (shortClass(o.typePath)) {
      case 'FGTrainStationIdentifier': trainIds.push(o); break;
      case 'FGDroneStationInfo': droneInfos.push(o); break;
      case 'FGDockingStationInfo': dockInfos.push(o); break;
      case 'BP_Train_C': trains.push(o); break;
      case 'BP_Truck_C':
      case 'BP_Tractor_C': wheeled.push(o); break;
      case 'BP_DroneTransport_C': drones.push(o); break;
      case 'FGSavedWheeledVehiclePath': savedPaths.push(o); break;
      case TRAIN_STATION: trainStations.push(o); break;
      case TRUCK_STATION: truckStations.push(o); break;
    }
  }

  // ── station ──────────────────────────────────────────────────────────────
  const stationKeyByInfo = new Map<string, string>();
  const seenStations = new Set<string>();
  const addStation = (info: SaveObjectLike, type: StationRow['type'], name: string | null, infoPath: string) => {
    const key = ref(info, 'mStation');
    if (!key) { missing.add(infoPath); return; }
    stationKeyByInfo.set(info.instanceName, key);
    const id = buildableIds.get(key);
    if (id === undefined || seenStations.has(key)) return;
    seenStations.add(key);
    t.station.push({ snapshot_id: snapshotId, key, buildable_id: id, type, name: name ?? '', mode: type === 'truck' ? loadMode(byName.get(key)) : null });
  };
  for (const i of trainIds) addStation(i, 'train', text(i, 'mStationName'), 'FGTrainStationIdentifier.properties.mStation');
  for (const i of droneInfos) addStation(i, 'drone', text(i, 'mBuildingTag'), 'FGDroneStationInfo.properties.mStation');
  for (const i of dockInfos) addStation(i, 'truck', text(i, 'mBuildingTag'), 'FGDockingStationInfo.properties.mStation');

  // ── platform: walk PlatformConnection*.mConnectedTo from each train station ──
  // A platform can sit between two stations (station, platforms, station). Each platform gets one
  // row, owned by its nearest station; on a tie the station walked first keeps it.
  const platformByKey = new Map<string, PlatformRow>();
  for (const st of trainStations) {
    const seen = new Set<string>([st.instanceName]);
    let frontier = [st];
    let index = 0;
    while (frontier.length) {
      index++;
      const next: SaveObjectLike[] = [];
      for (const owner of frontier) {
        for (const c of owner.components ?? []) {
          if (!/\.PlatformConnection\d*$/.test(c.pathName)) continue;
          const conn = byName.get(c.pathName);
          const to = conn && ref(conn, 'mConnectedTo');
          if (!to) continue;
          const platformKey = to.slice(0, to.lastIndexOf('.'));
          if (seen.has(platformKey)) continue;
          seen.add(platformKey);
          const p = byName.get(platformKey);
          if (!p) continue;
          const cls = shortClass(p.typePath);
          if (cls === TRAIN_STATION || !PLATFORM_ANY.test(cls)) continue;
          next.push(p);
          const medium = DOCK_SOLID.test(cls) ? 'solid' : DOCK_FLUID.test(cls) ? 'fluid' : null;
          if (!medium) continue; // empty platforms count towards the index but get no row
          const held = platformByKey.get(platformKey);
          if (held && held.index <= index) continue;
          const mode = loadMode(p);
          platformByKey.set(platformKey, {
            snapshot_id: snapshotId,
            key: platformKey,
            station_key: st.instanceName,
            index,
            medium,
            mode,
            smoothed_rate: num(p, mode === 'load' ? 'mSmoothedLoadRate' : 'mSmoothedUnloadRate'),
          });
        }
      }
      frontier = next;
    }
  }
  t.platform.push(...platformByKey.values());

  // ── vehicle + timetable_stop + vehicle_route_station (trains) ───────────
  for (const tr of trains) {
    t.vehicle.push({ snapshot_id: snapshotId, key: tr.instanceName, type: 'train', name: text(tr, 'mTrainName') ?? '' });
    const ttKey = ref(tr, 'TimeTable');
    if (!ttKey) continue; // a train with no timetable is normal
    const tt = byName.get(ttKey);
    if (!tt) { missing.add('BP_Train_C.properties.TimeTable'); continue; }
    const stops = arrayValues(tt, 'mStops');
    if (!stops.length && !tt.properties?.mStops) { missing.add('FGRailroadTimeTable.properties.mStops'); continue; }
    stops.forEach((stop, seq) => {
      const idKey = stop?.properties?.Station?.value?.pathName as string | undefined;
      const stationKey = idKey ? stationKeyByInfo.get(idKey) : undefined;
      if (!stationKey) { missing.add('FGRailroadTimeTable.properties.mStops[].Station'); return; }
      const rules = stop?.properties?.DockingRuleSet;
      t.timetable_stop.push({ snapshot_id: snapshotId, vehicle_key: tr.instanceName, seq, station_key: stationKey, rules_json: JSON.stringify(rules ? plain(rules) : null) });
      t.vehicle_route_station.push({ snapshot_id: snapshotId, vehicle_key: tr.instanceName, seq, station_key: stationKey, inferred: false });
    });
  }

  // ── vehicle (trucks, tractors, drones) ───────────────────────────────────
  const pathNameByTargetList = new Map<string, string>();
  for (const sp of savedPaths) {
    const list = ref(sp, 'mTargetList');
    const name = text(sp, 'mPathName');
    if (list && name) pathNameByTargetList.set(list, name);
  }
  for (const v of wheeled) {
    const list = ref(v, 'mTargetList');
    t.vehicle.push({ snapshot_id: snapshotId, key: v.instanceName, type: 'truck', name: (list && pathNameByTargetList.get(list)) ?? '' });
  }
  // Truck stations record which trucks docked there (`mDockingVehicleStatistics`), so a truck's
  // stations come from the save. The stop order isn't recorded: rows go in station-key order and
  // are marked inferred (seen docking, not a configured route). Stale entries name no truck.
  const truckKeys = new Set(wheeled.map((v) => v.instanceName));
  const stationsOfTruck = new Map<string, Set<string>>();
  for (const st of truckStations) {
    if (!seenStations.has(st.instanceName)) continue;
    const stats = prop(st, 'mDockingVehicleStatistics') as { values?: unknown[] } | undefined;
    if (!stats) { if (wheeled.length) missing.add('Build_TruckStation_C.properties.mDockingVehicleStatistics'); continue; }
    for (const entry of Array.isArray(stats.values) ? stats.values : []) {
      const truck = Array.isArray(entry) ? (entry[0] as { pathName?: string } | undefined)?.pathName : undefined;
      if (!truck || !truckKeys.has(truck)) continue;
      (stationsOfTruck.get(truck) ?? stationsOfTruck.set(truck, new Set()).get(truck)!).add(st.instanceName);
    }
  }
  for (const truck of [...stationsOfTruck.keys()].sort()) {
    [...stationsOfTruck.get(truck)!].sort().forEach((stationKey, seq) => {
      t.vehicle_route_station.push({ snapshot_id: snapshotId, vehicle_key: truck, seq, station_key: stationKey, inferred: true });
    });
  }
  for (const d of drones) t.vehicle.push({ snapshot_id: snapshotId, key: d.instanceName, type: 'drone', name: '' });

  // ── drone_route ──────────────────────────────────────────────────────────
  for (const i of droneInfos) {
    const port = stationKeyByInfo.get(i.instanceName);
    const pairedInfo = ref(i, 'mPairedStation');
    if (!port || !pairedInfo) continue; // an unpaired port is normal
    const dest = stationKeyByInfo.get(pairedInfo);
    if (!dest) { missing.add('FGDroneStationInfo.properties.mPairedStation'); continue; }
    t.drone_route.push({ snapshot_id: snapshotId, port_key: port, destination_port_key: dest, ...droneTrips(i) });
  }

  return { tables: t, missingPaths: [...missing].sort() };
}

/** Averages of a port's `mLatestDroneTrips` (incoming = destination → home). Nulls when it has none. */
function droneTrips(info: SaveObjectLike): { trip_seconds: number | null; items_in_per_trip: number | null; items_out_per_trip: number | null } {
  const trips = arrayValues(info, 'mLatestDroneTrips')
    .map((v) => v?.properties)
    .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object');
  const avg = (name: string): number | null => {
    const xs = trips.map((p) => num({ properties: p } as never, name)).filter((x): x is number => x !== null);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  if (!trips.length) return { trip_seconds: null, items_in_per_trip: null, items_out_per_trip: null };
  return { trip_seconds: avg('TripDuration'), items_in_per_trip: avg('IncomingItemCount'), items_out_per_trip: avg('OutgoingItemCount') };
}
