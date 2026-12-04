import { describe, expect, it } from 'vitest';
import { decisionsForDraft, WorldDecisionsBodySchema, type WorldDecisions } from '../decisions/tables';
import { v10ToDecisionsV1 } from '../migrations/decisions/v10ToDecisionsV1';
import { SCHEMA_VERSION, type World } from '../schema';
import {
  backupV1Row,
  BackupV1RowSchema,
  checkPlanRows,
  migrationReportRow,
  PlanMigrationReportRowSchema,
  planCutoverDryRun,
  planRowsFromTables,
  type PlanRows,
} from './cutover';
import { planFromV10 } from './fromV10';
import type { ParityContext } from './parity';
import { ctx, sampleWorld } from './testWorld';

function decisionsFor(world: World): WorldDecisions {
  const { worlds } = v10ToDecisionsV1({ schemaVersion: SCHEMA_VERSION, worlds: [world], worldId: world.id, favItems: [], favFactories: [] });
  return worlds[0];
}

/** Old and new reference agree: every line converts 1:1 at nameplate. */
const sameRecipes: ParityContext = {
  v10Recipes: (id) =>
    id === 'iron_ingot'
      ? { inputs: [{ item: 'Iron Ore', rate: 30 }], outputs: [{ item: 'Iron Ingot', rate: 30 }] }
      : id === 'iron_plate'
        ? { inputs: [{ item: 'Iron Ingot', rate: 30 }], outputs: [{ item: 'Iron Plate', rate: 20 }] }
        : undefined,
  planRecipes: (cls) =>
    cls === 'Recipe_IngotIron_C'
      ? { inputs: [{ item: 'Desc_OreIron_C', rate: 30 }], outputs: [{ item: 'Desc_IronIngot_C', rate: 30 }] }
      : cls === 'Recipe_IronPlate_C'
        ? { inputs: [{ item: 'Desc_IronIngot_C', rate: 30 }], outputs: [{ item: 'Desc_IronPlate_C', rate: 20 }] }
        : undefined,
  itemClass: ctx.itemClass,
};

function rowsOf(world: World): PlanRows {
  return planRowsFromTables(planFromV10(world, ctx).tables);
}

describe('5.1b dry run (pure)', () => {
  it('passes a world and its drafts, and changes nothing', () => {
    const d = decisionsFor(sampleWorld());
    d.drafts.push({ id: 'dr1', world_id: d.world!.id, name: 'Idea', created_at: '2026-01-03T00:00:00.000Z', based_on_snapshot: null, decisions: decisionsForDraft(d) });
    const before = JSON.stringify(d);
    const run = planCutoverDryRun(d, { conversion: ctx, parity: sameRecipes });
    expect(JSON.stringify(d)).toBe(before);
    expect(run.ok).toBe(true);
    expect(run.world).toMatchObject({ kind: 'world', status: 'ok', problems: [] });
    expect(run.world.parity?.blocking).toBe(false);
    expect(run.drafts).toHaveLength(1);
    expect(run.drafts[0]).toMatchObject({ kind: 'draft', id: 'dr1', status: 'ok' });
  });

  it('calls a world without manual_world "no plan", not blocked', () => {
    const d = decisionsFor(sampleWorld());
    d.manual_world = null;
    const run = planCutoverDryRun(d, { conversion: ctx });
    expect(run.world.status).toBe('no_plan');
    expect(run.ok).toBe(true);
  });

  it('blocks when the conversion throws, and keeps going for the drafts', () => {
    const d = decisionsFor(sampleWorld());
    d.drafts.push({ id: 'dr1', world_id: d.world!.id, name: 'Save only', created_at: '2026-01-03T00:00:00.000Z', based_on_snapshot: null, decisions: { ...decisionsForDraft(d), manual_world: null } });
    const boom = { ...ctx, itemClass: () => { throw new Error('reference not loaded'); } };
    const run = planCutoverDryRun(d, { conversion: boom });
    expect(run.ok).toBe(false);
    expect(run.world.problems).toEqual([{ kind: 'conversion_error', detail: 'reference not loaded' }]);
    expect(run.drafts[0].status).toBe('no_plan');
  });

  it('blocks a world whose v10 data reuses a line id', () => {
    const d = decisionsFor(sampleWorld());
    const world = d.manual_world!.data;
    const plates = world.factories[0].sections[2].rows[0];
    world.factories[1].sections.push({ id: 'sB', name: 'Copy', rows: [{ ...plates, count: 1, sources: [], allocations: [] }] });
    const run = planCutoverDryRun(d, { conversion: ctx, parity: sameRecipes });
    expect(run.ok).toBe(false);
    expect(run.world.status).toBe('blocked');
    expect(run.world.problems).toContainEqual({ kind: 'invalid_tables', detail: `planned_lines has id ${plates.id} twice` });
    // Nameplate totals still agree per factory, so only the row check can catch this one.
    expect(run.world.parity?.blocking).toBe(false);
  });

  it('records a report row that fits its schema', () => {
    const run = planCutoverDryRun(decisionsFor(sampleWorld()), { conversion: ctx, parity: sameRecipes });
    const row = migrationReportRow(run, '2026-12-04T06:00:00.000Z');
    expect(() => PlanMigrationReportRowSchema.parse(JSON.parse(JSON.stringify(row)))).not.toThrow();
    expect(row).toMatchObject({ world_id: 'w1', source: 'dry_run', status: 'ok' });
  });
});

describe('5.1b plan row checks', () => {
  const world = sampleWorld();
  const factoryIds = new Set(world.factories.map((f) => f.id));

  it('accepts what planFromV10 builds', () => {
    expect(checkPlanRows(rowsOf(world), 'w1', factoryIds)).toEqual([]);
  });

  it('catches rows from another world, duplicate ids and dangling ends', () => {
    const rows = rowsOf(world);
    rows.planned_lines.push({ ...rows.planned_lines[0] });
    rows.planned_supply[0] = { ...rows.planned_supply[0], world_id: 'w2' };
    const active = rows.planned_links.find((l) => l.status === 'active' && l.to?.kind === 'line')!;
    active.to = { kind: 'line', id: 'gone' };
    rows.planned_routes[0] = { ...rows.planned_routes[0], from_station_id: 'nowhere' };
    const problems = checkPlanRows(rows, 'w1', factoryIds);
    expect(problems).toContain(`planned_lines has id ${rows.planned_lines[0].id} twice`);
    expect(problems).toContain(`planned_supply ${rows.planned_supply[0].id} belongs to world w2`);
    expect(problems).toContain(`link ${active.id} goes to a missing line gone`);
    expect(problems).toContain(`route ${rows.planned_routes[0].id} starts at a missing station`);
  });

  it('lets a needs_review claim keep pointing at deleted supply (v10 keeps it for review)', () => {
    const rows = rowsOf(world);
    expect(rows.planned_links.find((l) => l.id === 'src_r_plate_0')).toMatchObject({ status: 'needs_review', from: { id: 'li_gone' } });
    expect(checkPlanRows(rows, 'w1', factoryIds)).toEqual([]);
  });

  it('reports Zod problems instead of throwing', () => {
    const rows = rowsOf(world);
    (rows.planned_lines[0] as { clock: number }).clock = 9;
    expect(checkPlanRows(rows, 'w1')[0]).toMatch(/^planned_lines\.0\.clock/);
  });

  it('catches a station or supply whose factory is gone', () => {
    const rows = rowsOf(world);
    rows.planned_stations[0] = { ...rows.planned_stations[0], factory_id: 'Z' };
    rows.planned_supply[0] = { ...rows.planned_supply[0], factory_id: 'Y' };
    expect(checkPlanRows(rows, 'w1')).toEqual([]);
    expect(checkPlanRows(rows, 'w1', factoryIds)).toEqual([
      `station ${rows.planned_stations[0].id} belongs to a missing factory Z`,
      `supply ${rows.planned_supply[0].id} belongs to a missing factory Y`,
    ]);
  });

  it('blocks a world with a station on a deleted factory', () => {
    const d = decisionsFor(sampleWorld());
    d.manual_world!.data.stations![0].homeFactoryId = 'gone';
    const run = planCutoverDryRun(d, { conversion: ctx });
    expect(run.world.status).toBe('blocked');
    expect(run.world.problems).toContainEqual({ kind: 'invalid_tables', detail: expect.stringContaining('belongs to a missing factory gone') });
  });

  it('checks factory endpoints only when it knows the factories', () => {
    const rows = rowsOf(world);
    const exp = rows.planned_links.find((l) => l.status === 'active' && l.to?.kind === 'factory')!;
    exp.to = { kind: 'factory', id: 'Z' };
    expect(checkPlanRows(rows, 'w1')).toEqual([]);
    expect(checkPlanRows(rows, 'w1', factoryIds)).toEqual([`link ${exp.id} goes to a missing factory Z`]);
  });
});

describe('5.1b backup_v1 row', () => {
  it('is a deep copy of the v1 body without the command log', () => {
    const d = decisionsFor(sampleWorld());
    d.command_log.push({ id: 'c1', name: 'legacyMutation', v: 1, world_id: 'w1', at: 'x', payload: {} });
    const row = backupV1Row(d, '2026-12-04T06:00:00.000Z');
    expect(row).toMatchObject({ world_id: 'w1', id: 'v1_2026-12-04T06:00:00.000Z', decisions_schema_version: 1 });
    expect(row.body.command_log).toEqual([]);
    expect(d.command_log).toHaveLength(1);
    row.body.manual_world!.data.name = 'changed';
    expect(d.manual_world!.data.name).toBe('Sample');
    expect(() => BackupV1RowSchema.parse(row)).not.toThrow();
    expect(() => WorldDecisionsBodySchema.parse(row.body)).not.toThrow();
  });
});
