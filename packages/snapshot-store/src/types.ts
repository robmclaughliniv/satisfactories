import type { BuildableRow } from '@satisfactories/model';
import type { LineFlag, WorldBalance } from '@satisfactories/rules';

export type {
  BuildableRow,
  ComponentRow,
  EdgeRow,
  FoundationTileRow,
  SnapshotRow,
} from '@satisfactories/model';

export type BuildableCategory = BuildableRow['category'];

// Moved to @satisfactories/model in Step 6 Track 0 so the importer can build them; re-exported unchanged.
export type { SnapshotTables, SnapshotTableName, SnapshotInput } from '@satisfactories/model';

/** Axis-aligned box in game cm. */
export type BBox = { minX: number; minY: number; maxX: number; maxY: number };

export type VfsKind = 'opfs-sahpool' | 'memory';

export type StoreStatus = {
  /** Which VFS backs the store. `memory` means the OPFS pool could not be installed. */
  vfs: VfsKind;
  /** False when running on the in-memory fallback. */
  persistent: boolean;
  /** True when another tab holds the OPFS pool. `open()` rejects with `SnapshotLockedError` while this is true. */
  locked: boolean;
  /** Why the pool failed to install, when it did. */
  vfsError: string | null;
  /** `navigator.storage.persisted()`; null when the API is missing. */
  storagePersisted: boolean | null;
  /** `navigator.storage.estimate()`; null when the API is missing. */
  estimate: { usage?: number; quota?: number } | null;
  /** SQLite library version, e.g. "3.49.2". */
  sqliteVersion: string;
  /** The world whose DB is open, if any. */
  openWorld: string | null;
};

export type OpenResult = {
  saveIdentifier: string;
  /** False on the in-memory fallback. */
  persistent: boolean;
  /** True when the DB file did not exist (or was empty) and the schema was applied. */
  created: boolean;
  /** True when a stored `snapshot_schema_version` mismatched and the DB was wiped. The UI should say "re-import needed". */
  recreated: boolean;
};

export type WorldInfo = {
  saveIdentifier: string;
  /** The world's manifest inside the VFS, e.g. `/worlds/<encoded>/manifest.sqlite3`. */
  path: string;
};

/** Row counts of the current snapshot and (read through `ATTACH`) the previous one. */
export type SnapshotComparison = {
  currentId: string;
  previousId: string | null;
  tables: Record<string, number>;
  previous: Record<string, number> | null;
};

export type WriteTimings = {
  /**
   * Milliseconds per inserted table, plus `create` (fresh file + tables), `pk_indexes` and
   * `indexes` (built after the inserts), `buildable_rtree`, `check` (flush + quick_check),
   * `flip` (manifest transaction), `prune` (unlink of the dropped file), `rotate` (flip + prune)
   * and `validate` (dev only).
   */
  tables: Record<string, number>;
  rows: Record<string, number>;
  totalMs: number;
  validated: boolean;
};

export type WriteOptions = {
  /** Validate every row with the model Zod schemas. Defaults to `import.meta.env.DEV`. */
  validate?: boolean;
};

export type CategoryCounts = Partial<Record<BuildableCategory, number>>;

/**
 * Phase 2.1 §3a: one buildable as a map point, the lean projection `buildablePoints` returns.
 * Field names and types are `BuildableRow`'s (x, y, z in game cm; `clock` a fraction, 1 = 100%).
 */
export type BuildablePoint = Pick<
  BuildableRow,
  'key' | 'class_short' | 'category' | 'x' | 'y' | 'z' | 'recipe_short' | 'clock' | 'production_boost'
>;

// ---- Phase 2.2 Track 0: factory shapes (polygons, membership, floors) ------------------------
// Contracts for the snapshot-store methods that answer "which machines are in this factory".
// Everything is computed from the snapshot plus decisions passed in; nothing here is written.

/** A point in game world cm (the factory polygon's vertex type). */
export type WorldPointCm = { x: number; y: number };

/**
 * One factory as the membership methods see it: its polygon (world cm, or null when it has no
 * shape) and its explicit overrides from `membership_override`.
 */
export type FactoryShapeInput = {
  id: string;
  polygon: readonly WorldPointCm[] | null;
  /** Machine keys with an `include` override. */
  include: readonly string[];
  /** Machine keys with an `exclude` override. */
  exclude: readonly string[];
};

/** Counts per class and per recipe. Machines with no recipe are counted under `byClass` only. */
export type MachineTally = {
  total: number;
  byClass: Record<string, number>;
  byRecipe: Record<string, number>;
  byCategory: Partial<Record<BuildableCategory, number>>;
};

/** `previewMembership`: polygon containment only (no overrides), for the live count while drawing. */
export type MembershipPreview = MachineTally & {
  /** Worker-side milliseconds for the query, for the perf report. */
  ms: number;
};

/** One member (or override target) as the factory panel and the map need it. */
export type MemberMachine = Pick<BuildableRow, 'key' | 'class_short' | 'category' | 'recipe_short' | 'z'>;

/**
 * `factoryMembership`: who is in the factory after precedence (an explicit exclude beats an
 * explicit include, which beats polygon containment), across every factory in the world.
 *
 * A machine's owners are the factories that include it, or, when none does, the factories whose
 * polygon contains it; a factory that excludes it is never an owner. A machine with two or more
 * owners is contested: it is listed in each owner's members (with the badge) and counted once in
 * world totals.
 */
export type FactoryMembership = {
  factoryId: string;
  /** Member keys, sorted. Includes contested ones. */
  members: string[];
  summary: MachineTally;
  /** Members that another factory also owns, with those other factory ids. */
  contested: { key: string; others: string[] }[];
  /** This factory's include overrides that exist in the snapshot. */
  included: string[];
  /** This factory's exclude overrides that exist in the snapshot. */
  excluded: string[];
  /** Polygon machines lost to another factory's include. */
  claimedElsewhere: { key: string; by: string[] }[];
  /** Override keys not in this snapshot (removed in game since). */
  missing: string[];
  /** Details for every key in the lists above. */
  machines: Record<string, MemberMachine>;
  ms: number;
};

/** The factory's floor settings, as stored in decisions (`factory.floor_settings`). */
export type FloorSettingsInput = { mode: 'auto' } | { mode: 'manual'; base_z_cm: number; floor_height_cm: number };

/** One floor of a factory, lowest first. */
export type FloorInfo = {
  /** 0 = lowest floor listed. The UI shows `index + 1`. */
  index: number;
  /** Floor height in cm: the busiest foundation bucket (auto) or `base + level × height` (manual). */
  zCm: number;
  /** Auto: the foundation cluster's band (bucket bottoms). Manual: the floor's band. */
  minZCm: number;
  maxZCm: number;
  /** Foundations in the cluster (auto only; null in manual mode). */
  tileCount: number | null;
  /** Members on this floor. */
  machines: number;
};

/** `factoryFloors`. */
export type FactoryFloors = {
  mode: FloorSettingsInput['mode'];
  floors: FloorInfo[];
  /** Member key → `FloorInfo.index`, or null when no floor fits (auto with no foundations). */
  floorByKey: Record<string, number | null>;
  ms: number;
};

/** One building on a factory's floor plan (`factoryFloorPlan`): position in world cm, yaw in degrees. */
export type FloorPlanItem = Pick<BuildableRow, 'key' | 'class_short' | 'category' | 'x' | 'y' | 'z' | 'recipe_short' | 'clock' | 'production_boost' | 'shards'> & {
  /** Rotation about the vertical axis, degrees (0 = facing +x, counter-clockwise in world x/y). */
  yaw: number;
  /** A member of the factory (production, extractor or generator after overrides). */
  member: boolean;
};

/** A belt or pipe piece near the factory: its top-down path and the height of the piece. */
export type FloorPlanPath = {
  kind: 'belt' | 'pipe';
  key: string;
  /** Belt tier ("Mk5") or pipe fluid ("Desc_Water_C", '' when unknown). */
  name: string;
  /** Flat `[x0, y0, x1, y1, …]` in world cm. */
  coords: number[];
  /** The piece's actor height in cm (where it starts), or null when the piece has no buildable row. */
  z: number | null;
};

/** `factoryFloorPlan`: what the floor viewer draws, for every floor at once. */
export type FactoryFloorPlan = {
  items: FloorPlanItem[];
  paths: FloorPlanPath[];
  ms: number;
};

/** `unassignedMachines`: production, extractor and generator buildables no factory owns. */
export type UnassignedMachines = {
  keys: string[];
  byCategory: Partial<Record<BuildableCategory, number>>;
  /** Machines (same categories) counted once across the world: owned + unassigned. */
  worldTotal: number;
  ms: number;
};

/** Phase 2.2 §4 (track 1c): one read-only line suggestion, cut to one factory's members. */
export type FactoryLine = {
  /** The rules' fingerprint of the whole suggestion (or `u_` + recipe for unwired machines grouped by recipe). */
  fingerprint: string;
  recipe_short: string;
  recipe_name: string;
  machine_class: string;
  /** The suggestion's machines that are members of this factory, sorted. */
  member_keys: string[];
  /** The suggestion's machines outside this factory (the line crosses its edge). */
  outside: number;
  flags: LineFlag[];
  /** Items per minute out of the members here, by item class. */
  products: Record<string, number>;
  powerMW: number;
  /** Phase 3 (track 1b): the suggestion's manifolds (`confirmLine`'s signature). */
  input_manifolds: string[];
  output_manifolds: string[];
  /** Phase 3: centroid of the members here, game cm (map arrows between lines). */
  center: { x: number; y: number };
};

/** Phase 3 (track 1b): a belt or pipe link between two of a factory's line suggestions (`rules.suggestLineLinks`). */
export type FactoryLineLink = {
  fingerprint: string;
  /** Suggestion fingerprints (`FactoryLine.fingerprint`). */
  from_line: string;
  to_line: string;
  item_short: string;
  medium: 'belt' | 'pipe' | 'mixed';
  source_rate: number;
  demand_rate: number;
};

/** Phase 3 (track 1b): a storage member on a belt or pipe between line suggestions. */
export type FactoryStorage = {
  key: string;
  class_short: string;
  center: { x: number; y: number };
  /** Suggestions whose output feeds it, and whose input it feeds (fingerprints, sorted). */
  from_lines: string[];
  to_lines: string[];
};

/** One production member's rates (`rules.machineRates`), for a line's machine list and totals. */
export type FactoryMachineRate = {
  key: string;
  class_short: string;
  recipe_short: string;
  /** Items (or m³) per minute, by item class. */
  products: Record<string, number>;
  ingredients: Record<string, number>;
  powerMW: number | null;
  /** 1 = 100%. */
  clock: number;
  /** Somersloop multiplier, 1 = none. */
  boost: number;
};

/** `factoryLines`. */
export type FactoryLines = {
  /** Wired suggestions with at least one member here, biggest first. */
  lines: FactoryLine[];
  /** Members with a recipe but no belt or pipe, one entry per recipe (flag `unwired`). */
  unwired: FactoryLine[];
  /** Production members with no recipe set (no suggestion). */
  idle: number;
  /** Phase 3: links between two of `lines` (both ends here), by from, to, item. */
  links: FactoryLineLink[];
  /** Phase 3: storage members fed by one of `lines` or feeding one. */
  storage: FactoryStorage[];
  /**
   * Rates of every production member with a recipe set, by key. Lines the user split, merged or
   * edited by hand sum these over their own members, not the suggestion's.
   */
  machineRates: Record<string, FactoryMachineRate>;
  /** Worker ms spent on the whole-save derive for this call (null when it was cached). */
  deriveMs: number | null;
  ms: number;
};

// ---- Phase 3 Track 0: re-import diff and reconciliation ---------------------------------------
// The shapes live in @satisfactories/model; these are the worker methods' contracts.
export type {
  AuditItem,
  AuditDetail,
  AuditItemType,
  FactoryChangeSummary,
  ReconcileDecisionsSlice,
  ReconcileResult,
  SnapshotDiff,
} from '@satisfactories/model';

/** `diffCurrentPrevious()` plus how long the worker took, ms. */
export type TimedDiff = import('@satisfactories/model').SnapshotDiff & { ms: number };

/**
 * Roadmap 4.2 `worldBalance`: configured items/min per item for the whole save, each factory and
 * the machines no factory owns (see `rules.worldBalance` for what is and isn't counted).
 */
export type SaveBalance = WorldBalance & {
  /**
   * Item class → the planner's item name, for every item in `world.items`; and each source's
   * recipe or building class → its display name.
   */
  names: Record<string, string>;
  /** The first call per snapshot derives the save's view (as `factoryLines`); null when cached. */
  deriveMs: number | null;
  ms: number;
};

// ---- Network map layers (transport-map-layers-plan.md) ---------------------------------------

export type NetworkKind = 'rail' | 'hypertube' | 'truck' | 'drone' | 'belt' | 'pipe' | 'power';

/**
 * Networks with far more pieces than the rest (a big save has tens of thousands of belts and
 * thousands of pipes and power lines). `networkData` only counts them; `networkPaths` loads one of them,
 * which the map does the first time its switch turns on.
 */
export type HeavyNetworkKind = 'belt' | 'pipe' | 'power';

/**
 * A stretch of rail, a tube, a saved truck path, a belt, a pipe or a power line: flat
 * `[x0, y0, x1, y1, …]` in world cm. `name` is the truck path's name, the belt's tier ("Mk5") or
 * the pipe's fluid ("Desc_Water_C", empty when the save names none).
 */
export type NetworkPathPoint = { kind: Exclude<NetworkKind, 'drone'>; key: string; name: string; coords: number[]; length_m: number };

/** A train, truck or drone station, a hypertube entrance, a power pole, or a pipeline pump or valve. */
export type NetworkStop = { kind: NetworkKind; key: string; name: string; x: number; y: number };

/** A drone port and the port it's paired with (drones fly straight). */
export type DroneLink = { key: string; from: WorldPointCm & { name: string }; to: WorldPointCm & { name: string } };

/**
 * What the Networks switches draw for one snapshot, except belts, pipes and power lines: those are only
 * counted here (`heavyCounts`, for greying out an empty switch) and loaded with `networkPaths`.
 */
export type NetworkData = {
  paths: NetworkPathPoint[];
  stops: NetworkStop[];
  drones: DroneLink[];
  heavyCounts: Record<HeavyNetworkKind, number>;
};

// ---- Resource nodes on the map (extractor popups, node dots) ----------------------------------

/**
 * One resource node, well satellite or geyser as a map point, with the key of the machine on it
 * (`null` when the node is free). x, y, z in game cm.
 */
export type ResourceNodePoint = {
  key: string;
  resource_short: string;
  purity: 'impure' | 'normal' | 'pure';
  x: number;
  y: number;
  z: number;
  extractor_key: string | null;
  extractor_class: string | null;
};
