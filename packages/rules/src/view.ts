import type {
  BuildableRow,
  ComponentRow,
  DroneRouteRow,
  EdgeRow,
  FoundationTileRow,
  InventoryItemRow,
  PlatformRow,
  SnapshotTables,
  StationRow,
  VehicleRouteStationRow,
  VehicleRow,
} from '@satisfactories/model';

/** The transport tables (snapshot schema v4), as given. Empty when the snapshot has none. */
export type TransportView = {
  stations: readonly StationRow[];
  platforms: readonly PlatformRow[];
  vehicles: readonly VehicleRow[];
  routeStations: readonly VehicleRouteStationRow[];
  droneRoutes: readonly DroneRouteRow[];
};

/**
 * Snapshot rows plus the lookup maps every rule needs, built once. Rules take this and never
 * reach into a store, a worker or the DOM (spec §9.3).
 *
 * Maps are keyed the way the rows reference each other: `component.parent_id` and the edge
 * columns hold `buildable.id` / `component.id` (snapshot schema v2+), so those maps use ids.
 * `byKey` is for callers that hold a stable key (decisions, overrides).
 */
export type SnapshotView = {
  buildables: readonly BuildableRow[];
  components: readonly ComponentRow[];
  edges: readonly EdgeRow[];
  inventory: readonly InventoryItemRow[];
  foundationTiles: readonly FoundationTileRow[];
  transport: TransportView;
  byKey: ReadonlyMap<string, BuildableRow>;
  byId: ReadonlyMap<number, BuildableRow>;
  componentsById: ReadonlyMap<number, ComponentRow>;
  /** buildable.id → its components. */
  componentsByParent: ReadonlyMap<number, readonly ComponentRow[]>;
  /** buildable.id → every edge with that buildable at either end. */
  edgesByBuildable: ReadonlyMap<number, readonly EdgeRow[]>;
};

/**
 * Builds a `SnapshotView` from importer / store rows. Lists keep the input order (sorting 100k+
 * keys costs more than the rest of a derive); every rule sorts its own output by key, so row
 * order never changes a result (checked by the determinism tests).
 */
export function snapshotViewFromRows(tables: SnapshotTables): SnapshotView {
  const buildables = tables.buildable ?? [];
  const components = tables.component ?? [];
  const byKey = new Map<string, BuildableRow>();
  const byId = new Map<number, BuildableRow>();
  for (const b of buildables) {
    byKey.set(b.key, b);
    byId.set(b.id, b);
  }
  const componentsById = new Map<number, ComponentRow>();
  const componentsByParent = new Map<number, ComponentRow[]>();
  for (const c of components) {
    componentsById.set(c.id, c);
    const list = componentsByParent.get(c.parent_id);
    if (list) list.push(c);
    else componentsByParent.set(c.parent_id, [c]);
  }
  const edges = tables.edge ?? [];
  const edgesByBuildable = new Map<number, EdgeRow[]>();
  const push = (id: number, e: EdgeRow) => {
    const list = edgesByBuildable.get(id);
    if (list) list.push(e);
    else edgesByBuildable.set(id, [e]);
  };
  for (const e of edges) {
    push(e.from_buildable_id, e);
    if (e.to_buildable_id !== e.from_buildable_id) push(e.to_buildable_id, e);
  }
  return {
    buildables,
    components,
    edges,
    inventory: tables.inventory_item ?? [],
    foundationTiles: tables.foundation_tile ?? [],
    transport: {
      stations: tables.station ?? [],
      platforms: tables.platform ?? [],
      vehicles: tables.vehicle ?? [],
      routeStations: tables.vehicle_route_station ?? [],
      droneRoutes: tables.drone_route ?? [],
    },
    byKey,
    byId,
    componentsById,
    componentsByParent,
    edgesByBuildable,
  };
}
