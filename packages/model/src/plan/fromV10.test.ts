import { describe, expect, it } from 'vitest';
import { planFromV10 } from './fromV10';
import { PlanTablesSchema } from './tables';
import { ctx, sampleWorld } from './testWorld';

describe('planFromV10', () => {
  it('builds valid tables and accounts for every v10 id', () => {
    const { tables, report } = planFromV10(sampleWorld(), ctx);
    expect(() => PlanTablesSchema.parse(tables)).not.toThrow();
    expect(report.validation_errors).toEqual([]);
    expect(report.ids.missing).toEqual([]);
    expect(report.ids.kept + report.ids.folded).toBe(report.ids.total);
    expect(report.counts).toMatchObject({ factories: 3, sections: 3, lines: 3, supply: 2, stations: 4, routes: 3 });
  });

  it('never changes the v10 world', () => {
    const world = sampleWorld();
    const before = JSON.stringify(world);
    planFromV10(world, ctx);
    expect(JSON.stringify(world)).toBe(before);
  });

  it('is deterministic', () => {
    expect(planFromV10(sampleWorld(), ctx)).toEqual(planFromV10(sampleWorld(), ctx));
  });

  it('converts lines with class names, whole machines and a clock (D4)', () => {
    const { tables, report } = planFromV10(sampleWorld(), ctx);
    const byId = new Map(tables.planned_lines.map((l) => [l.id, l]));
    expect(byId.get('r_ingot')).toMatchObject({ recipe_short: 'Recipe_IngotIron_C', machine_count: 4, clock: 1, boost: 1, status: 'active', section_label: 'Smelting', sort: 0 });
    // 2.5 machines → 3 at 83.3%: same machine-equivalents.
    const plate = byId.get('r_plate')!;
    expect(plate.machine_count).toBe(3);
    expect(plate.machine_count * plate.clock).toBeCloseTo(2.5, 10);
    expect(report.fractional_counts).toEqual([{ line_id: 'r_plate', count: 2.5, machine_count: 3, clock: 2.5 / 3 }]);
  });

  it('keeps a line with an unknown recipe as needs_review with the original id', () => {
    const { tables, report } = planFromV10(sampleWorld(), ctx);
    const line = tables.planned_lines.find((l) => l.id === 'r_mystery')!;
    expect(line.status).toBe('needs_review');
    expect(line.recipe_short).toBe('not_a_recipe');
    expect(line.review_note).toContain('not_a_recipe');
    expect(report.unknown_names.recipes).toEqual(['not_a_recipe']);
  });

  it('keeps sections as labels, including empty ones, and renames duplicates', () => {
    const { tables, report } = planFromV10(sampleWorld(), ctx);
    const a = tables.factories.find((f) => f.factory_id === 'A')!;
    expect(a.section_order).toEqual(['Smelting', 'Smelting (2)', 'Plates']);
    expect(report.empty_sections).toEqual([{ factory_id: 'A', name: 'Smelting (2)' }]);
    expect(report.renamed_sections).toEqual([{ factory_id: 'A', from: 'Smelting', to: 'Smelting (2)' }]);
  });

  it('converts allocations and claims to links', () => {
    const { tables } = planFromV10(sampleWorld(), ctx);
    const byId = new Map(tables.planned_links.map((l) => [l.id, l]));
    expect(byId.get('a_to_plate')).toMatchObject({ from: { kind: 'line', id: 'r_ingot' }, to: { kind: 'line', id: 'r_plate' }, item_short: 'Desc_IronIngot_C', rate: 60, status: 'active' });
    expect(byId.get('a_export_c')).toMatchObject({ to: { kind: 'factory', id: 'C' }, medium: 'belt', status: 'active' });
    expect(byId.get('src_r_ingot_0')).toMatchObject({ from: { kind: 'supply', id: 'li_ore' }, to: { kind: 'line', id: 'r_ingot' }, item_short: 'Desc_OreIron_C', rate: 120, origin: 'v10_claim' });
    expect(byId.get('src_r_mystery_0')).toMatchObject({ from: { kind: 'factory', id: 'A' }, item_short: 'Desc_IronPlate_C', rate: 10 });
  });

  it('gives a review allocation on a placeholder a null destination (§3.3)', () => {
    const { tables, report } = planFromV10(sampleWorld(), ctx);
    const link = tables.planned_links.find((l) => l.id === 'a_review')!;
    expect(link).toMatchObject({ to: null, status: 'needs_review', rate: 15, item_short: 'Desc_IronIngot_C' });
    expect(link.review_note).toContain('Choose an export factory');
    expect(report.links_needs_review.map((l) => l.id)).toContain('a_review');
  });

  it('renames an allocation id that v10 reuses on another row, and keeps both flows', () => {
    const world = sampleWorld();
    const ingot = world.factories[0].sections[0].rows[0];
    const plate = world.factories[0].sections[2].rows[0];
    const reused = ingot.allocations.find((a) => a.id === 'a_to_plate')!;
    plate.allocations.push({ ...reused, rate: 5 });
    const { tables, report } = planFromV10(world, ctx);
    const ids = tables.planned_links.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(tables.planned_links.find((l) => l.id === 'a_to_plate')).toMatchObject({ rate: 60 });
    expect(tables.planned_links.find((l) => l.id === 'a_to_plate__2')).toMatchObject({ rate: 5, from: { kind: 'line', id: plate.id } });
    expect(report.renamed_links).toEqual([{ from: 'a_to_plate', to: 'a_to_plate__2', line_id: plate.id }]);
    expect(report.ids.missing).toEqual([]);
  });

  it('D7 still folds a route into the right export when a line allocation took its id first', () => {
    const world = sampleWorld();
    const ingot = world.factories[0].sections[0].rows[0];
    ingot.allocations.find((a) => a.id === 'a_to_plate')!.id = 'a_export_b';
    const { tables, report } = planFromV10(world, ctx);
    expect(tables.planned_links.find((l) => l.id === 'a_export_b')).toMatchObject({ to: { kind: 'line', id: 'r_plate' }, medium: 'unset' });
    expect(tables.planned_links.find((l) => l.id === 'a_export_b__2')).toMatchObject({ to: { kind: 'factory', id: 'B' }, medium: 'belt' });
    expect(report.folded_transport.find((f) => f.id === 'rt_fold')).toMatchObject({ export_link_ids: ['a_export_b__2'], export_rate: 30 });
  });

  it('flags a claim on on-site supply that no longer exists', () => {
    const { tables } = planFromV10(sampleWorld(), ctx);
    expect(tables.planned_links.find((l) => l.id === 'src_r_plate_0')).toMatchObject({ status: 'needs_review', from: { kind: 'supply', id: 'li_gone' } });
  });

  it('D7: a route matching an export folds into it and its rate goes in the report', () => {
    const { tables, report } = planFromV10(sampleWorld(), ctx);
    expect(tables.planned_links.some((l) => l.id === 'rt_fold')).toBe(false);
    expect(tables.planned_links.find((l) => l.id === 'a_export_b')).toMatchObject({ medium: 'belt', rate: 30 });
    expect(report.folded_transport).toContainEqual({
      kind: 'route',
      id: 'rt_fold',
      from_factory_id: 'A',
      to_factory_id: 'B',
      item: 'Iron Ingot',
      transport_rate: 45,
      export_rate: 30,
      export_link_ids: ['a_export_b'],
      medium_set_on: ['a_export_b'],
    });
  });

  it('a route no export covers becomes a factory → factory link', () => {
    const { tables } = planFromV10(sampleWorld(), ctx);
    expect(tables.planned_links.find((l) => l.id === 'rt_ore')).toMatchObject({
      from: { kind: 'factory', id: 'A' },
      to: { kind: 'factory', id: 'C' },
      item_short: 'Desc_OreIron_C',
      rate: 20,
      medium: 'belt',
      origin: 'v10_route',
    });
  });

  it('groups vehicles into routes; D7 folds a matching run into the export', () => {
    const { tables, report } = planFromV10(sampleWorld(), ctx);
    expect(tables.planned_routes).toEqual([
      { id: 'vh1', world_id: 'w1', type: 'train', from_station_id: 'st_a_ingot', to_station_id: 'st_c_ingot', vehicles: 2, rate: 20, vehicle_ids: ['vh1', 'vh2'] },
      { id: 'vh3', world_id: 'w1', type: 'train', from_station_id: 'st_a_ingot', to_station_id: null, vehicles: 1, rate: 10, vehicle_ids: ['vh3'] },
      { id: 'vh4', world_id: 'w1', type: 'truck', from_station_id: 'st_a_coal', to_station_id: 'st_b_coal', vehicles: 1, rate: 20, vehicle_ids: ['vh4'] },
    ]);
    // A → C ingots: export a_export_c exists (medium belt already set), so the train run is its transport.
    expect(tables.planned_links.find((l) => l.id === 'a_export_c')).toMatchObject({ via_route_id: 'vh1', medium: 'belt' });
    expect(report.folded_transport.find((f) => f.id === 'vh1')).toMatchObject({ kind: 'vehicle', transport_rate: 20, export_rate: 15, medium_set_on: [] });
    // A → B coal: no export, so its own link riding the route.
    expect(tables.planned_links.find((l) => l.id === 'veh_vh4')).toMatchObject({ from: { kind: 'factory', id: 'A' }, to: { kind: 'factory', id: 'B' }, item_short: 'Desc_Coal_C', rate: 20, medium: 'truck', via_route_id: 'vh4', origin: 'v10_vehicle' });
    expect(report.transport_notes.map((n) => n.id)).toContain('vh3');
  });

  it('converts stations, supply and factory fields', () => {
    const { tables, report } = planFromV10(sampleWorld(), { ...ctx, pinToCm: (p) => ({ x: p.x * 1000.4, y: -p.y * 1000 }), calibrationLabel: 'test' });
    expect(tables.planned_stations.find((s) => s.id === 'st_a_ingot')).toMatchObject({ role: 'load', item_short: 'Desc_IronIngot_C', rate: 30, factory_id: 'A' });
    expect(tables.planned_stations.find((s) => s.id === 'st_c_ingot')).toMatchObject({ role: 'unload' });
    expect(tables.planned_supply.find((s) => s.id === 'li_coal')).toMatchObject({ medium: 'unset', item_short: 'Desc_Coal_C', extractor: null });
    expect(report.supply_medium_unset).toEqual([{ id: 'li_coal', was: 'Train' }]);
    const a = tables.factories.find((f) => f.factory_id === 'A')!;
    expect(a).toMatchObject({ pin: { x: 50020, y: -25000 }, station_seq: 3, import_order: ['Desc_IronPlate_C'], favorite_items: ['Desc_OreIron_C'] });
    // Unknown names are kept as they were and listed.
    expect(a.export_order).toEqual(['Desc_IronIngot_C', 'Unobtainium']);
    expect(report.unknown_names.items).toEqual(['Unobtainium']);
    expect(report.pins).toEqual({ converted: 3, skipped: 0, calibration: 'test' });
  });

  it('leaves pins null without a calibration', () => {
    const { tables, report } = planFromV10(sampleWorld(), ctx);
    expect(tables.factories.every((f) => f.pin === null)).toBe(true);
    expect(report.pins).toEqual({ converted: 0, skipped: 3, calibration: null });
  });

  it('counts factories with uncommitted changes (D8 pending)', () => {
    const world = sampleWorld();
    expect(planFromV10(world, ctx).report.pending.dirty_factories).toEqual([]);
    world.factories[1].localInputs.push({ id: 'li_new', item: 'Coal', rate: 10, t: 'Belt' });
    expect(planFromV10(world, ctx).report.pending.dirty_factories).toEqual([{ id: 'B', name: 'B' }]);
  });
});
