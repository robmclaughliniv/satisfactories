/**
 * What `planFromV10` did to one world (design §5.6). Built in memory in shadow mode; the
 * `plan_migration_report` table that keeps it comes with the 5.1b cutover.
 */
export type PlanConversionReport = {
  world_id: string;
  world_name: string;
  counts: {
    factories: number;
    sections: number;
    lines: number;
    supply: number;
    links: number;
    stations: number;
    routes: number;
  };
  /** Links by origin, so the report shows where each flow came from. */
  links_by_origin: Record<string, number>;
  /** Lines whose recipe didn't convert: kept, marked needs_review. */
  lines_needs_review: Array<{ id: string; factory_id: string; name: string; note: string }>;
  supply_needs_review: Array<{ id: string; factory_id: string; note: string }>;
  links_needs_review: Array<{ id: string; item: string; rate: number; note: string }>;
  /** Names that `legacyNameToClass` doesn't know, by kind. */
  unknown_names: { items: string[]; recipes: string[] };
  empty_sections: Array<{ factory_id: string; name: string }>;
  renamed_sections: Array<{ factory_id: string; from: string; to: string }>;
  /** Allocation or claim ids v10 used on more than one row: later ones get a `__n` suffix. */
  renamed_links: Array<{ from: string; to: string; line_id: string }>;
  /** v10 counts that weren't whole machines: rounded up with a matching clock (D4). */
  fractional_counts: Array<{ line_id: string; count: number; machine_count: number; clock: number }>;
  /** Supplies whose v10 transport wasn't Belt or Pipe (kept as `unset`). */
  supply_medium_unset: Array<{ id: string; was: string }>;
  /**
   * D7 (decided 2026-12-04): a route or vehicle run that carries the same item between the
   * same factories as an export becomes that export's transport, not a second flow. Its own
   * rate is kept here.
   */
  folded_transport: Array<{
    kind: 'route' | 'vehicle';
    id: string;
    from_factory_id: string;
    to_factory_id: string;
    item: string;
    transport_rate: number;
    export_rate: number;
    export_link_ids: string[];
    /** The export links that had no medium and took the route's. */
    medium_set_on: string[];
  }>;
  /** Vehicle runs with no usable destination, and stations or vehicles v10 ignores. */
  transport_notes: Array<{ id: string; note: string }>;
  pins: { converted: number; skipped: number; calibration: string | null };
  /** Open decisions this world touches. 5.1a only counts them. */
  pending: {
    /** D8: factories with changes since their last Commit. Cutover would keep the commit as a draft. */
    dirty_factories: Array<{ id: string; name: string }>;
    /** D9: metric snapshots in `manual_world` that cutover would merge into `metric_history`. */
    metric_snapshots: number;
  };
  /** Every v10 id is kept as a row id, folded into another row, or listed as missing (a bug). */
  ids: { total: number; kept: number; folded: number; missing: string[] };
  /** Zod issues on the built tables. Empty when valid. */
  validation_errors: string[];
};
