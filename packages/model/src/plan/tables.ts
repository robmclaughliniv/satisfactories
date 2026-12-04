import { z } from 'zod';

/**
 * Phase 5.1a plan tables (design: docs/specs/plan-layer-design-5.0.md §3).
 *
 * Shadow mode only: these rows are rebuilt from `manual_world` in memory and never written.
 * The Dexie v2 stores and the cutover that writes them come with 5.1b. Field names follow §3;
 * units are plain numbers here (items/min, cm, clock fraction) so the shadow stays cheap to build.
 */

export const PlannedLineStatusSchema = z.enum(['active', 'needs_review', 'archived']);
export type PlannedLineStatus = z.infer<typeof PlannedLineStatusSchema>;

export const PlannedLineRowSchema = z.object({
  id: z.string(),
  world_id: z.string(),
  factory_id: z.string(),
  name: z.string(),
  /** `''` = Uncategorized. Same label space as save `line.section_label`. */
  section_label: z.string(),
  /** Order inside its section. */
  sort: z.number().int().nonnegative(),
  /** Recipe class, or the original v10 recipe id while `needs_review`. */
  recipe_short: z.string(),
  machine_count: z.number().int().nonnegative(),
  /** Fraction, 1.0 = 100% (D4). */
  clock: z.number().min(0.01).max(2.5),
  /** Somersloop multiplier (D4), hidden until wanted. */
  boost: z.number().min(1),
  actual_line_id: z.string().nullable(),
  status: PlannedLineStatusSchema,
  review_note: z.string(),
  notes: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type PlannedLineRow = z.infer<typeof PlannedLineRowSchema>;

export const SupplyMediumSchema = z.enum(['belt', 'pipe', 'unset']);

export const PlannedSupplyRowSchema = z.object({
  id: z.string(),
  world_id: z.string(),
  factory_id: z.string(),
  /** Item class, or the original v10 name while `needs_review`. */
  item_short: z.string(),
  rate: z.number().nonnegative(),
  medium: SupplyMediumSchema,
  extractor: z
    .object({
      building_short: z.string(),
      purity: z.enum(['impure', 'normal', 'pure']),
      count: z.number().int().nonnegative(),
      clock: z.number().min(0.01).max(2.5),
    })
    .nullable(),
  status: z.enum(['active', 'needs_review']),
  review_note: z.string(),
  notes: z.string(),
});
export type PlannedSupplyRow = z.infer<typeof PlannedSupplyRowSchema>;

export const PlanEndpointSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('line'), id: z.string() }),
  z.object({ kind: z.literal('supply'), id: z.string() }),
  z.object({ kind: z.literal('factory'), id: z.string() }),
]);
export type PlanEndpoint = z.infer<typeof PlanEndpointSchema>;

export const PlanMediumSchema = z.enum(['belt', 'pipe', 'train', 'truck', 'drone', 'unset']);
export type PlanMedium = z.infer<typeof PlanMediumSchema>;

export const PlannedLinkOriginSchema = z.enum(['user', 'v10_allocation', 'v10_claim', 'v10_route', 'v10_vehicle']);
export type PlannedLinkOrigin = z.infer<typeof PlannedLinkOriginSchema>;

export const PlannedLinkRowSchema = z
  .object({
    id: z.string(),
    world_id: z.string(),
    from: PlanEndpointSchema,
    /** Null only while `needs_review` (an unresolved v10 target, §3.3). */
    to: PlanEndpointSchema.nullable(),
    item_short: z.string(),
    rate: z.number().nonnegative(),
    medium: PlanMediumSchema,
    via_route_id: z.string().nullable(),
    status: z.enum(['active', 'needs_review']),
    review_note: z.string(),
    origin: PlannedLinkOriginSchema,
  })
  .superRefine((link, ctx) => {
    if (link.to === null && link.status !== 'needs_review') {
      ctx.addIssue({ code: 'custom', message: 'a link with no destination must be needs_review' });
    }
    if (link.to?.kind === 'supply') {
      ctx.addIssue({ code: 'custom', message: 'a supply can only be a link source' });
    }
  });
export type PlannedLinkRow = z.infer<typeof PlannedLinkRowSchema>;

export const PlannedStationRowSchema = z.object({
  id: z.string(),
  world_id: z.string(),
  factory_id: z.string(),
  name: z.string(),
  type: z.enum(['train', 'truck', 'drone']),
  item_short: z.string(),
  /** v10 `export` → `load`, `import` → `unload` (the game's words). */
  role: z.enum(['load', 'unload']),
  rate: z.number().nonnegative(),
  actual_station_key: z.string().nullable(),
  notes: z.string(),
});
export type PlannedStationRow = z.infer<typeof PlannedStationRowSchema>;

export const PlannedRouteRowSchema = z.object({
  id: z.string(),
  world_id: z.string(),
  type: z.enum(['train', 'truck', 'drone']),
  from_station_id: z.string(),
  to_station_id: z.string().nullable(),
  vehicles: z.number().int().nonnegative(),
  rate: z.number().nonnegative(),
  vehicle_ids: z.array(z.string()),
});
export type PlannedRouteRow = z.infer<typeof PlannedRouteRowSchema>;

/** The new `factory` fields from §3.6, plus the re-keyed orders. Applied to the factory row at cutover. */
export const PlanFactoryFieldsSchema = z.object({
  factory_id: z.string(),
  /** World cm, rounded; null when no calibration was given. */
  pin: z.object({ x: z.number(), y: z.number() }).nullable(),
  section_order: z.array(z.string()),
  station_seq: z.number().int().nonnegative(),
  import_order: z.array(z.string()),
  export_order: z.array(z.string()),
  favorite_items: z.array(z.string()),
});
export type PlanFactoryFields = z.infer<typeof PlanFactoryFieldsSchema>;

export const PlanTablesSchema = z.object({
  world_id: z.string(),
  planned_lines: z.array(PlannedLineRowSchema),
  planned_supply: z.array(PlannedSupplyRowSchema),
  planned_links: z.array(PlannedLinkRowSchema),
  planned_stations: z.array(PlannedStationRowSchema),
  planned_routes: z.array(PlannedRouteRowSchema),
  factories: z.array(PlanFactoryFieldsSchema),
});
export type PlanTables = z.infer<typeof PlanTablesSchema>;
