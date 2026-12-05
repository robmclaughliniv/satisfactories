-- Snapshot schema v7. Zod row schemas in src/snapshot/tables.ts must match columns (parity test).
--
-- v2 (Step 4c): buildable and component rows carry an integer `id` (the rowid), assigned by
-- whoever builds the snapshot, unique within one snapshot. Every column that points at a
-- buildable or a component stores that id instead of the object's path. Each row's own path
-- stays in `key`: it is what stays stable from one save to the next, so decisions and diffs
-- match on `key`, never on `id`.
--
-- v3 (Step 6, D-6d): component.connection_state says whether a conveyor or pipe port's
-- `mConnectedComponent` resolved. NULL for components that are not belt or pipe ports.
--
-- v4 (Phase 4.1): the transport tables are final (spike round 3, confirmed on SaveVersion 52).
-- station.mode (truck stations), platform.smoothed_rate and the drone_route trip columns are new.
--
-- v5 (map Networks layers): network_path holds where rail, hypertubes and saved truck paths run.
--
-- v6: network_path also holds conveyor belts (kind 'belt', name = tier like 'Mk5') and power lines
-- (kind 'power', a straight wire between two points).
--
-- v7: network_path also holds pipelines (kind 'pipe', name = the fluid's short class like
-- 'Desc_Water_C', or '' when the save names none).

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS snapshot (
  id TEXT PRIMARY KEY NOT NULL,
  imported_at TEXT NOT NULL,
  save_identifier TEXT NOT NULL,
  session_name TEXT NOT NULL,
  save_name TEXT NOT NULL,
  header_version INTEGER NOT NULL,
  save_version INTEGER NOT NULL,
  build_version TEXT NOT NULL,
  save_data_hash TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  file_mtime TEXT NOT NULL,
  play_seconds INTEGER NOT NULL,
  save_datetime TEXT NOT NULL,
  is_creative INTEGER NOT NULL CHECK (is_creative IN (0, 1)),
  has_mods INTEGER NOT NULL CHECK (has_mods IN (0, 1)),
  parse_ms INTEGER NOT NULL,
  warning_count INTEGER NOT NULL,
  partial_count INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('current', 'previous'))
);

CREATE TABLE IF NOT EXISTS unknown_object (
  snapshot_id TEXT NOT NULL,
  key TEXT NOT NULL,
  class_path TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('raw_bytes', 'trailing_data', 'unknown_class')),
  PRIMARY KEY (snapshot_id, key)
);

CREATE TABLE IF NOT EXISTS buildable (
  id INTEGER PRIMARY KEY NOT NULL,
  snapshot_id TEXT NOT NULL,
  key TEXT NOT NULL,
  class_short TEXT NOT NULL,
  class_path TEXT NOT NULL,
  category TEXT NOT NULL CHECK (
    category IN (
      'production', 'extractor', 'generator', 'logistics', 'station',
      'storage', 'power', 'vehicle', 'other'
    )
  ),
  x REAL NOT NULL,
  y REAL NOT NULL,
  z REAL NOT NULL,
  qx REAL NOT NULL,
  qy REAL NOT NULL,
  qz REAL NOT NULL,
  qw REAL NOT NULL,
  recipe_short TEXT,
  clock REAL,
  production_boost REAL,
  shards INTEGER,
  partial INTEGER NOT NULL CHECK (partial IN (0, 1))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_buildable_snapshot_key ON buildable (snapshot_id, key);
-- Covering index for the map's machine layer (Phase 2.1): every column `buildablePoints` reads, so
-- that query and the category filters read only the index, not the whole table. It also serves
-- every (snapshot_id, category) lookup, which the narrower index it replaced was for.
CREATE INDEX IF NOT EXISTS idx_buildable_category_points ON buildable (
  snapshot_id, category, key, class_short, x, y, z, recipe_short, clock, production_boost
);
CREATE INDEX IF NOT EXISTS idx_buildable_snapshot_recipe ON buildable (snapshot_id, recipe_short);

-- `id` is buildable.id.
CREATE VIRTUAL TABLE IF NOT EXISTS buildable_rtree USING rtree(
  id,
  min_x, max_x,
  min_y, max_y
);

CREATE TABLE IF NOT EXISTS foundation_tile (
  snapshot_id TEXT NOT NULL,
  tile_x INTEGER NOT NULL,
  tile_y INTEGER NOT NULL,
  z_bucket INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (snapshot_id, tile_x, tile_y, z_bucket)
);

CREATE TABLE IF NOT EXISTS component (
  id INTEGER PRIMARY KEY NOT NULL,
  snapshot_id TEXT NOT NULL,
  key TEXT NOT NULL,
  parent_id INTEGER NOT NULL, -- buildable.id
  class_short TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (
    kind IN ('conveyor_port', 'pipe_port', 'inventory', 'potential', 'power', 'other')
  ),
  port_name TEXT NOT NULL,
  -- conveyor_port / pipe_port only; NULL for every other kind
  connection_state TEXT CHECK (
    connection_state IS NULL OR connection_state IN ('connected', 'unconnected', 'partial')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_component_snapshot_key ON component (snapshot_id, key);
CREATE INDEX IF NOT EXISTS idx_component_snapshot_parent ON component (snapshot_id, parent_id);

CREATE TABLE IF NOT EXISTS edge (
  snapshot_id TEXT NOT NULL,
  from_component_id INTEGER NOT NULL, -- component.id
  to_component_id INTEGER NOT NULL, -- component.id
  from_buildable_id INTEGER NOT NULL, -- buildable.id
  to_buildable_id INTEGER NOT NULL, -- buildable.id
  medium TEXT NOT NULL CHECK (medium IN ('belt', 'pipe', 'power')),
  direction_known INTEGER NOT NULL CHECK (direction_known IN (0, 1)),
  PRIMARY KEY (snapshot_id, from_component_id, to_component_id)
);

CREATE INDEX IF NOT EXISTS idx_edge_snapshot_from_buildable ON edge (snapshot_id, from_buildable_id);
CREATE INDEX IF NOT EXISTS idx_edge_snapshot_to_buildable ON edge (snapshot_id, to_buildable_id);

CREATE TABLE IF NOT EXISTS inventory_item (
  snapshot_id TEXT NOT NULL,
  buildable_id INTEGER NOT NULL, -- buildable.id
  role TEXT NOT NULL CHECK (role IN ('input', 'output', 'storage', 'fuel', 'potential')),
  slot INTEGER NOT NULL,
  item_short TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (snapshot_id, buildable_id, role, slot)
);

CREATE TABLE IF NOT EXISTS resource_node (
  snapshot_id TEXT NOT NULL,
  key TEXT NOT NULL,
  resource_short TEXT NOT NULL,
  purity TEXT NOT NULL CHECK (purity IN ('impure', 'normal', 'pure')),
  x REAL NOT NULL,
  y REAL NOT NULL,
  z REAL NOT NULL,
  extractor_id INTEGER, -- buildable.id
  PRIMARY KEY (snapshot_id, key)
);

CREATE TABLE IF NOT EXISTS station (
  snapshot_id TEXT NOT NULL,
  key TEXT NOT NULL,
  buildable_id INTEGER NOT NULL, -- buildable.id
  type TEXT NOT NULL CHECK (type IN ('train', 'truck', 'drone')),
  name TEXT NOT NULL,
  -- Truck stations only (`mIsInLoadMode`, absent = load). NULL for train stations and drone ports.
  mode TEXT CHECK (mode IN ('load', 'unload')),
  PRIMARY KEY (snapshot_id, key)
);

CREATE TABLE IF NOT EXISTS platform (
  snapshot_id TEXT NOT NULL,
  key TEXT NOT NULL,
  station_key TEXT NOT NULL,
  "index" INTEGER NOT NULL,
  medium TEXT NOT NULL CHECK (medium IN ('solid', 'fluid')),
  mode TEXT NOT NULL CHECK (mode IN ('load', 'unload', 'unknown')),
  -- The game's mSmoothedLoadRate / mSmoothedUnloadRate for its mode, as saved (unit unconfirmed,
  -- likely items per second). NULL when the save has none.
  smoothed_rate REAL,
  PRIMARY KEY (snapshot_id, key)
);

CREATE TABLE IF NOT EXISTS vehicle (
  snapshot_id TEXT NOT NULL,
  key TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('train', 'truck', 'fluid_truck', 'drone')),
  name TEXT NOT NULL,
  PRIMARY KEY (snapshot_id, key)
);

CREATE TABLE IF NOT EXISTS timetable_stop (
  snapshot_id TEXT NOT NULL,
  vehicle_key TEXT NOT NULL,
  seq INTEGER NOT NULL,
  station_key TEXT NOT NULL,
  rules_json TEXT NOT NULL,
  PRIMARY KEY (snapshot_id, vehicle_key, seq)
);

CREATE TABLE IF NOT EXISTS drone_route (
  snapshot_id TEXT NOT NULL,
  port_key TEXT NOT NULL,
  destination_port_key TEXT NOT NULL,
  -- Averages over the home port's mLatestDroneTrips; NULL when it has no trips.
  trip_seconds REAL,
  items_in_per_trip REAL,  -- destination → home
  items_out_per_trip REAL, -- home → destination
  PRIMARY KEY (snapshot_id, port_key)
);

CREATE TABLE IF NOT EXISTS vehicle_route_station (
  snapshot_id TEXT NOT NULL,
  vehicle_key TEXT NOT NULL,
  seq INTEGER NOT NULL,
  station_key TEXT NOT NULL,
  inferred INTEGER NOT NULL CHECK (inferred IN (0, 1)),
  PRIMARY KEY (snapshot_id, vehicle_key, seq)
);

CREATE TABLE IF NOT EXISTS map_marker (
  snapshot_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  z REAL NOT NULL,
  icon TEXT NOT NULL,
  PRIMARY KEY (snapshot_id, id)
);

-- Map Networks layers: one row per rail piece, hypertube or saved truck path. `coords` is a JSON
-- array [x0, y0, x1, y1, …] in world cm rounded to whole metres (rail and tube curves sampled
-- about every 10 m). The box is for a viewport query later.
CREATE TABLE IF NOT EXISTS network_path (
  snapshot_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('rail', 'hypertube', 'truck', 'belt', 'pipe', 'power')),
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  coords TEXT NOT NULL,
  length_m INTEGER NOT NULL,
  min_x REAL NOT NULL,
  min_y REAL NOT NULL,
  max_x REAL NOT NULL,
  max_y REAL NOT NULL,
  PRIMARY KEY (snapshot_id, key)
);
