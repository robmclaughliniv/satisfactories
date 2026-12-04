import { z } from 'zod';
import { WorldDecisionsBodySchema, type WorldDecisions, type WorldDecisionsBody } from '../decisions/tables';
import { planFromV10, type PlanConversion, type PlanConversionContext } from './fromV10';
import { planParity, type ParityContext, type PlanParity } from './parity';
import {
  PlannedLineRowSchema,
  PlannedLinkRowSchema,
  PlannedRouteRowSchema,
  PlannedStationRowSchema,
  PlannedSupplyRowSchema,
  type PlanTables,
} from './tables';

/**
 * Phase 5.1b groundwork (design: docs/specs/plan-layer-design-5.0.md §3.6, §5.4).
 *
 * Nothing here is wired into the app. The cutover that writes these rows ships with the 5.2
 * editors, and only after Rob's calls on D5, D6 and D8–D14. What's here doesn't depend on them:
 * the stored shapes of the plan tables, the per-world backup and report rows, and a dry run that
 * checks every world and draft would convert cleanly. The decisions schema version stays 1.
 */

/** The decisions schema version the cutover will write. `DECISIONS_SCHEMA_VERSION` stays 1 until then. */
export const PLAN_DECISIONS_SCHEMA_VERSION = 2 as const;

/** The plan tables as stored, one row array per Dexie store (factory fields go onto `factory` at cutover). */
export type PlanRows = Omit<PlanTables, 'factories'>;

export const PlanRowsSchema = z.object({
  world_id: z.string(),
  planned_lines: z.array(PlannedLineRowSchema),
  planned_supply: z.array(PlannedSupplyRowSchema),
  planned_links: z.array(PlannedLinkRowSchema),
  planned_stations: z.array(PlannedStationRowSchema),
  planned_routes: z.array(PlannedRouteRowSchema),
});

/** Row arrays of `PlanRows`, in a fixed order. */
export const PLAN_ROW_FIELDS = [
  'planned_lines',
  'planned_supply',
  'planned_links',
  'planned_stations',
  'planned_routes',
] as const;
export type PlanRowField = (typeof PLAN_ROW_FIELDS)[number];

export function emptyPlanRows(worldId: string): PlanRows {
  return {
    world_id: worldId,
    planned_lines: [],
    planned_supply: [],
    planned_links: [],
    planned_stations: [],
    planned_routes: [],
  };
}

export function planRowsFromTables(tables: PlanTables): PlanRows {
  const { factories: _factories, ...rows } = tables;
  return rows;
}

/**
 * Check rows before a write: valid against the Zod tables, every row in `worldId`, ids unique per
 * table, and every link endpoint pointing at a row that exists. With `factoryIds`, factory
 * endpoints and each station's and supply's factory are checked too. Returns the problems; empty means safe to write.
 */
export function checkPlanRows(rows: PlanRows, worldId: string, factoryIds?: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const parsed = PlanRowsSchema.safeParse(rows);
  if (!parsed.success) {
    for (const issue of parsed.error.issues.slice(0, 20)) problems.push(`${issue.path.join('.')}: ${issue.message}`);
    return problems;
  }
  if (rows.world_id !== worldId) problems.push(`rows are for world ${rows.world_id}, not ${worldId}`);
  for (const field of PLAN_ROW_FIELDS) {
    const seen = new Set<string>();
    for (const row of rows[field] as Array<{ id: string; world_id: string }>) {
      if (row.world_id !== worldId) problems.push(`${field} ${row.id} belongs to world ${row.world_id}`);
      if (seen.has(row.id)) problems.push(`${field} has id ${row.id} twice`);
      seen.add(row.id);
    }
  }
  const lineIds = new Set(rows.planned_lines.map((l) => l.id));
  const supplyIds = new Set(rows.planned_supply.map((s) => s.id));
  const stationIds = new Set(rows.planned_stations.map((s) => s.id));
  const routeIds = new Set(rows.planned_routes.map((r) => r.id));
  const endpointOk = (e: { kind: string; id: string }): boolean => {
    if (e.kind === 'line') return lineIds.has(e.id);
    if (e.kind === 'supply') return supplyIds.has(e.id);
    return factoryIds ? factoryIds.has(e.id) : true;
  };
  for (const link of rows.planned_links) {
    // A needs_review link may point at a deleted supply or line: v10 keeps such claims for review.
    if (link.status === 'active') {
      if (!endpointOk(link.from)) problems.push(`link ${link.id} comes from a missing ${link.from.kind} ${link.from.id}`);
      if (link.to && !endpointOk(link.to)) problems.push(`link ${link.id} goes to a missing ${link.to.kind} ${link.to.id}`);
    }
    if (link.via_route_id && !routeIds.has(link.via_route_id)) {
      problems.push(`link ${link.id} rides a missing route ${link.via_route_id}`);
    }
  }
  if (factoryIds) {
    for (const station of rows.planned_stations) {
      if (!factoryIds.has(station.factory_id)) problems.push(`station ${station.id} belongs to a missing factory ${station.factory_id}`);
    }
    for (const sup of rows.planned_supply) {
      if (!factoryIds.has(sup.factory_id)) problems.push(`supply ${sup.id} belongs to a missing factory ${sup.factory_id}`);
    }
  }
  for (const route of rows.planned_routes) {
    if (!stationIds.has(route.from_station_id)) problems.push(`route ${route.id} starts at a missing station`);
    if (route.to_station_id && !stationIds.has(route.to_station_id)) {
      problems.push(`route ${route.id} ends at a missing station`);
    }
  }
  return problems;
}

/** `backup_v1` (§3.6): the whole v1 body of one world, written in the cutover transaction. */
export const BackupV1RowSchema = z.object({
  world_id: z.string(),
  /** `v1_<written_at>`, so a later rebuild can keep more than one. */
  id: z.string(),
  written_at: z.string(),
  decisions_schema_version: z.literal(1),
  body: WorldDecisionsBodySchema,
});
export type BackupV1Row = z.infer<typeof BackupV1RowSchema>;

export function backupV1Row(body: WorldDecisionsBody, writtenAt: string): BackupV1Row {
  if (!body.world) throw new Error('backupV1Row: world row missing');
  const copy = JSON.parse(JSON.stringify(body)) as WorldDecisionsBody;
  // The command log lives in its own table; checkpoints cover it.
  copy.command_log = [];
  return {
    world_id: body.world.id,
    id: `v1_${writtenAt}`,
    written_at: writtenAt,
    decisions_schema_version: 1,
    body: copy,
  };
}

/** Why a world or draft can't be cut over. Any one of these keeps it on shadow mode (§5.4). */
export type DryRunProblem =
  | { kind: 'invalid_tables'; detail: string }
  | { kind: 'missing_ids'; ids: string[] }
  | { kind: 'parity'; cells: number }
  | { kind: 'conversion_error'; detail: string };

export type DryRunTarget = {
  /** `world` for the live plan, `draft` for a saved draft's copy. */
  kind: 'world' | 'draft';
  id: string;
  name: string;
  /** `no_plan`: no `manual_world` (a save-only world or draft), nothing to convert. */
  status: 'ok' | 'no_plan' | 'blocked';
  problems: DryRunProblem[];
  conversion: PlanConversion | null;
  parity: PlanParity | null;
};

/** `plan_migration_report` (§5.6): one per world, kept after a dry run or a cutover. */
export const PlanMigrationReportRowSchema = z.object({
  world_id: z.string(),
  built_at: z.string(),
  /** What produced it. Only `dry_run` exists until the cutover ships. */
  source: z.enum(['dry_run', 'cutover', 'rebuild']),
  status: z.enum(['ok', 'no_plan', 'blocked']),
  /** The conversion report and parity, as built. Shapes: `PlanConversionReport`, `PlanParity`. */
  report: z.unknown().nullable(),
  parity: z.unknown().nullable(),
  problems: z.array(z.unknown()),
  drafts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: z.enum(['ok', 'no_plan', 'blocked']),
      problems: z.array(z.unknown()),
    }),
  ),
});
export type PlanMigrationReportRow = z.infer<typeof PlanMigrationReportRowSchema>;

export type PlanDryRunContext = {
  conversion: PlanConversionContext;
  /** Nameplate parity (§5.5). Without it the dry run checks structure only. */
  parity?: ParityContext;
};

export type PlanDryRun = {
  world_id: string;
  world: DryRunTarget;
  drafts: DryRunTarget[];
  /** True when the world and every draft are `ok` or `no_plan`. */
  ok: boolean;
};

function dryRunBody(
  body: WorldDecisionsBody,
  kind: DryRunTarget['kind'],
  id: string,
  name: string,
  ctx: PlanDryRunContext,
): DryRunTarget {
  const base = { kind, id, name };
  const world = body.manual_world?.data;
  if (!world) return { ...base, status: 'no_plan', problems: [], conversion: null, parity: null };
  let conversion: PlanConversion;
  try {
    conversion = planFromV10(world, ctx.conversion);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ...base, status: 'blocked', problems: [{ kind: 'conversion_error', detail }], conversion: null, parity: null };
  }
  const problems: DryRunProblem[] = [];
  for (const detail of conversion.report.validation_errors) problems.push({ kind: 'invalid_tables', detail });
  const factoryIds = new Set(world.factories.map((f) => f.id));
  for (const detail of checkPlanRows(planRowsFromTables(conversion.tables), world.id, factoryIds)) {
    problems.push({ kind: 'invalid_tables', detail });
  }
  if (conversion.report.ids.missing.length) problems.push({ kind: 'missing_ids', ids: conversion.report.ids.missing });
  let parity: PlanParity | null = null;
  if (ctx.parity) {
    parity = planParity(world, conversion.tables, ctx.parity);
    if (parity.blocking) {
      const cells = parity.deltas.filter((d) => d.causes.conversion !== undefined).length;
      problems.push({ kind: 'parity', cells });
    }
  }
  return { ...base, status: problems.length ? 'blocked' : 'ok', problems, conversion, parity };
}

/**
 * The cutover's dry run (§5.4), for one world: convert the live `manual_world` and every draft's
 * copy in memory, validate, and run the parity check. Pure: reads `d`, writes nothing.
 *
 * It doesn't act on the open decisions. D8 (keep the last Commit as a draft) and D9 (metric
 * history) are only counted in each conversion's `report.pending`; pins stay null unless the
 * context converts them (D11).
 */
export function planCutoverDryRun(d: WorldDecisions, ctx: PlanDryRunContext): PlanDryRun {
  if (!d.world) throw new Error('planCutoverDryRun: world row missing');
  const world = dryRunBody(d, 'world', d.world.id, d.world.name, ctx);
  const drafts = d.drafts.map((draft) => dryRunBody(draft.decisions, 'draft', draft.id, draft.name, ctx));
  const ok = [world, ...drafts].every((t) => t.status !== 'blocked');
  return { world_id: d.world.id, world, drafts, ok };
}

/** The `plan_migration_report` row for a dry run. */
export function migrationReportRow(run: PlanDryRun, builtAt: string): PlanMigrationReportRow {
  return {
    world_id: run.world_id,
    built_at: builtAt,
    source: 'dry_run',
    status: run.world.status,
    report: run.world.conversion?.report ?? null,
    parity: run.world.parity,
    problems: run.world.problems,
    drafts: run.drafts.map((t) => ({ id: t.id, name: t.name, status: t.status, problems: t.problems })),
  };
}
