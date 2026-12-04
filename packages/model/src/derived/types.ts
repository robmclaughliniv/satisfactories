import type { Cm, PerMin } from '../units';

export type FactoryView = {
  factoryId: string;
  memberMachineKeys: string[];
  floors: number[];
  rates: Record<string, PerMin>;
};

export type LineSuggestion = {
  fingerprint: string;
  recipe_short: string;
  member_keys: string[];
  input_manifold: unknown;
  output_manifold: unknown;
  matched_line_id?: string;
  overlap: number;
};

export type LinkEndpoint =
  | { kind: 'line'; id: string }
  | { kind: 'factory'; id: string }
  | { kind: 'station'; id: string };

export type LinkSuggestion = {
  fingerprint: string;
  from: LinkEndpoint;
  to: LinkEndpoint;
  item_short: string;
  medium: 'belt' | 'pipe' | 'train' | 'truck' | 'drone';
  via?: string;
  estimated_rate: PerMin;
};

export type AuditItemType =
  | 'unassigned_machine'
  | 'orphaned_override'
  | 'line_split'
  | 'lines_merged'
  | 'line_unmatched'
  | 'line_empty'
  | 'unwired_machine'
  | 'ambiguous_storage'
  | 'link_unconfirmed'
  /** D-P3a (Phase 3): a confirmed link whose endpoint line is gone, archived or has no current members. */
  | 'link_orphaned'
  /** Phase 4.1: a train, truck or drone route between factories (or stations) that isn't a link yet. */
  | 'transport_link_unconfirmed'
  /** Phase 4.1: a confirmed train, truck or drone link whose factory, station or route is gone. */
  | 'transport_link_orphaned';

/** Every audit type, in the order the tray groups them. */
export const AUDIT_ITEM_TYPES: readonly AuditItemType[] = [
  'line_split',
  'lines_merged',
  'line_empty',
  'line_unmatched',
  'link_orphaned',
  'transport_link_orphaned',
  'link_unconfirmed',
  'transport_link_unconfirmed',
  'orphaned_override',
  'ambiguous_storage',
  'unwired_machine',
  'unassigned_machine',
];

/**
 * What the tray needs to draw a card and dispatch its one-tap actions, by type. Optional and never
 * stored (Phase 3 track 0): `refs` stays the stable list the fingerprint is built from.
 */
export type AuditDetail =
  | { kind: 'line'; line_id: string; recipe_short: string; member_keys: string[]; suggestion_fingerprint?: string }
  | {
      kind: 'line_split';
      line_id: string;
      recipe_short: string;
      /** The suggestions the line now spans (each holding ≥ SPLIT_SHARE of its survivors), biggest first. */
      parts: { suggestion_fingerprint: string; member_keys: string[] }[];
    }
  | {
      kind: 'lines_merged';
      suggestion_fingerprint: string;
      recipe_short: string;
      member_keys: string[];
      line_ids: string[];
    }
  | {
      kind: 'suggestion';
      suggestion_fingerprint: string;
      recipe_short: string;
      member_keys: string[];
      /** Confirmed lines in the factory with the same recipe ("Add to existing line"). */
      same_recipe_line_ids: string[];
    }
  | {
      kind: 'overrides';
      scope: 'membership' | 'line';
      /** The factory (membership) or line (line overrides) the keys belong to. */
      owner_id: string;
      machine_keys: string[];
    }
  | {
      kind: 'machines';
      member_keys: string[];
      recipe_short: string | null;
      /** Centroid in game cm (for "Draw a factory here" and "Show on map"). */
      center: { x: number; y: number };
      byClass: Record<string, number>;
    }
  | { kind: 'storage'; machine_key: string; from_line_ids: string[]; to_line_ids: string[] }
  | {
      kind: 'link';
      link_id?: string;
      suggestion_fingerprint?: string;
      from_line_id: string;
      to_line_id: string;
      item_short: string;
      medium: 'belt' | 'pipe';
      reason?: 'line_missing' | 'line_archived' | 'line_empty';
    }
  | {
      /** Phase 4.1: a train, truck or drone link between factories (or stations outside any factory). */
      kind: 'transport_link';
      link_id?: string;
      /** The route suggestions behind it (`t_…`), sorted. */
      suggestion_fingerprints?: string[];
      from: LinkEndpoint;
      to: LinkEndpoint;
      from_name: string;
      to_name: string;
      item_short: string;
      medium: 'train' | 'truck' | 'drone';
      /** The platforms, truck stations or drone ports at both ends (for "Show on map"). */
      terminal_keys?: string[];
      /** One vehicle that runs the route (the first by key); null when none is known. */
      via_vehicle_key: string | null;
      /** Measured items per minute over the route's trips (drones only). */
      measured_rate?: number | null;
      reason?: 'factory_missing' | 'station_missing' | 'route_missing';
    };

export type AuditItem = {
  fingerprint: string;
  world_id: string;
  factory_id?: string;
  type: AuditItemType;
  refs: string[];
  message: string;
  detail?: AuditDetail;
};

// ---- Phase 3 track 0: re-import diff, change summary and reconciliation contracts -------------
// Shapes only. `packages/rules` computes them (pure), `snapshot-store` runs that in its worker.

/** One buildable as the diff reports it. */
export type DiffBuildable = {
  key: string;
  class_short: string;
  category: string;
  recipe_short: string | null;
};

export type BuildableChangeField = 'recipe' | 'clock' | 'transform' | 'boost';

export type BuildableChange = DiffBuildable & {
  /** Sorted, at least one. */
  fields: BuildableChangeField[];
  before: { recipe_short: string | null; clock: number | null; production_boost: number | null; x: number; y: number; z: number };
  after: { recipe_short: string | null; clock: number | null; production_boost: number | null; x: number; y: number; z: number };
};

/** `diffSnapshots(prev, curr)`: by buildable key. Lists sorted by key. */
export type SnapshotDiff = {
  previous_snapshot_id: string | null;
  current_snapshot_id: string | null;
  added: DiffBuildable[];
  removed: DiffBuildable[];
  changed: BuildableChange[];
  /** Keys present in both with no reported change. */
  unchanged: number;
};

/** An item rate before and after, per minute. */
export type RateDelta = { item_short: string; before: PerMin; after: PerMin };

/** Per-factory change summary ("−4 Constructors, +4 Assemblers, Iron Rod 120 → 90/min"). */
export type FactoryChangeSummary = {
  factory_id: string;
  /** Members that are new to the factory, by class (added in game, or newly inside). */
  added: Record<string, number>;
  /** Members gone from the factory, by class (removed in game, or now outside). */
  removed: Record<string, number>;
  /** Members (in both) whose recipe, clock, boost or position changed. */
  changed: { recipe: number; clock: number; boost: number; transform: number };
  /** Factory output by item (all production members), only items whose rate changed. */
  item_rates: RateDelta[];
  /** Confirmed lines of this factory whose output changed. */
  line_rates: { line_id: string; name: string; rates: RateDelta[] }[];
  /** True when nothing above changed. */
  unchanged: boolean;
};

/**
 * The slim decisions slice the main thread sends to the worker for `reconcile` (track 2). The
 * rules add the snapshot view and the reference (`ReconcileInput` in `packages/rules`).
 */
export type ReconcileDecisionsSlice = {
  world_id: string;
  factories: { id: string; polygon: { x: number; y: number }[] | null; include: string[]; exclude: string[]; /** For audit messages. */ name?: string }[];
  lines: {
    id: string;
    factory_id: string;
    name: string;
    recipe_short: string;
    member_keys: string[];
    status: 'confirmed' | 'archived';
  }[];
  line_overrides: { machine_key: string; line_id: string; kind: 'assign' | 'exclude' }[];
  links: {
    id: string;
    from: LinkEndpoint;
    to: LinkEndpoint;
    item_short: string;
    medium: 'belt' | 'pipe' | 'train' | 'truck' | 'drone';
    status: 'confirmed' | 'rejected';
  }[];
  storage_roles: { machine_key: string; role: 'pass_through' | 'endpoint' }[];
  /** Dismissed fingerprints. */
  dismissals: string[];
};

export type ReconcileStats = {
  lines: number;
  matched: number;
  unmatchedLines: number;
  suggestions: number;
  byType: Record<AuditItemType, number>;
  /** Items hidden by a dismissal. */
  dismissed: number;
  ms: number;
};

/** `reconcile(...)`. Reconciliation never writes decisions; this is all derived. */
export type ReconcileResult = {
  /** Confirmed (and archived) line id → the matched suggestion's fingerprint, or null. */
  lineMatches: Record<string, string | null>;
  /** Line id → current member keys (matched suggestion + assign − exclude), sorted. */
  currentLineMembers: Record<string, string[]>;
  /** Open items, dismissed ones removed. Sorted by type order, then factory, then fingerprint. */
  auditItems: AuditItem[];
  stats: ReconcileStats;
};

export type { Cm };