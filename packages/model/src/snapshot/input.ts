import type {
  BuildableRow,
  ComponentRow,
  DroneRouteRow,
  NetworkPathRow,
  EdgeRow,
  FoundationTileRow,
  InventoryItemRow,
  MapMarkerRow,
  PlatformRow,
  ResourceNodeRow,
  SnapshotRow,
  StationRow,
  TimetableStopRow,
  UnknownObjectRow,
  VehicleRouteStationRow,
  VehicleRow,
} from './tables';

/**
 * Rows for every per-snapshot data table: what an importer produces and what the snapshot store
 * writes. `meta`, `snapshot` and `buildable_rtree` are written by the store itself. A table left
 * out is written empty.
 *
 * (Moved here from `@satisfactories/snapshot-store` in Step 6 Track 0 so `@satisfactories/importer`
 * can build it without depending on the store. The store re-exports it unchanged.)
 */
export type SnapshotTables = {
  unknown_object?: UnknownObjectRow[];
  buildable?: BuildableRow[];
  foundation_tile?: FoundationTileRow[];
  component?: ComponentRow[];
  edge?: EdgeRow[];
  inventory_item?: InventoryItemRow[];
  resource_node?: ResourceNodeRow[];
  station?: StationRow[];
  platform?: PlatformRow[];
  vehicle?: VehicleRow[];
  timetable_stop?: TimetableStopRow[];
  drone_route?: DroneRouteRow[];
  vehicle_route_station?: VehicleRouteStationRow[];
  map_marker?: MapMarkerRow[];
  network_path?: NetworkPathRow[];
};

export type SnapshotTableName = keyof SnapshotTables;

/** The `snapshot` row as an importer hands it to the store. `status` is set by the store (the new snapshot always becomes `current`). */
export type SnapshotInput = Omit<SnapshotRow, 'status'> & { status?: SnapshotRow['status'] };
