import { isFactoryDirty } from '../baseline';
import type { Factory, Row, World } from '../schema';
import { mediumFromTransport } from './medium';
import type { PlanConversionReport } from './report';
import {
  PlanTablesSchema,
  type PlanEndpoint,
  type PlanFactoryFields,
  type PlanTables,
  type PlannedLineRow,
  type PlannedLinkRow,
  type PlannedStationRow,
  type PlannedSupplyRow,
} from './tables';
import { foldTransport, type AllocationLinks } from './transport';

/**
 * Name lookups and the optional pin conversion. The model package doesn't depend on the
 * reference or geo packages, so the caller passes them in (the app and the rules CLI do).
 */
export type PlanConversionContext = {
  /** v10 item display name → item class (`legacyNameToClass(name)`). */
  itemClass(name: string): string | undefined;
  /** v10 app recipe id → recipe class (`legacyNameToClass(id, 'recipe')`). */
  recipeClass(id: string): string | undefined;
  /** Stored percent pin → world cm. Omit to leave pins null (D11: pins wait for the calibration redo). */
  pinToCm?: (p: { x: number; y: number }) => { x: number; y: number };
  /** Shown in the report next to the pin count. */
  calibrationLabel?: string;
};

export type PlanConversion = { tables: PlanTables; report: PlanConversionReport };

/** Whole machines + clock (D4) with the same machine-equivalents as the v10 count. */
function machinesFromCount(count: number): { machine_count: number; clock: number; fractional: boolean } {
  if (!Number.isFinite(count) || count <= 0) return { machine_count: 0, clock: 1, fractional: count !== 0 };
  if (Number.isInteger(count)) return { machine_count: count, clock: 1, fractional: false };
  const machine_count = Math.ceil(count);
  return { machine_count, clock: count / machine_count, fractional: true };
}

/**
 * Phase 5.1a: build the plan tables for one v10 world (design §5.2). Pure: reads `world`,
 * never changes it, and writes nothing. Re-run it whenever `manual_world` changes (shadow mode).
 *
 * `world` must already be v10 with `upgradeProduction` applied (as `migratePersisted` does), so
 * `Row.destinations` is empty and every claim has a rate.
 */
export function planFromV10(world: World, ctx: PlanConversionContext): PlanConversion {
  const worldId = world.id;
  const stamp = world.updatedAt;
  const unknownItems = new Set<string>();
  const unknownRecipes = new Set<string>();
  const validation: string[] = [];

  const itemOf = (name: string): { cls: string; known: boolean } => {
    const cls = ctx.itemClass(name);
    if (cls) return { cls, known: true };
    unknownItems.add(name);
    return { cls: name, known: false };
  };

  const report: PlanConversionReport = {
    world_id: worldId,
    world_name: world.name,
    counts: { factories: world.factories.length, sections: 0, lines: 0, supply: 0, links: 0, stations: 0, routes: 0 },
    links_by_origin: {},
    lines_needs_review: [],
    supply_needs_review: [],
    links_needs_review: [],
    unknown_names: { items: [], recipes: [] },
    empty_sections: [],
    renamed_sections: [],
    renamed_links: [],
    fractional_counts: [],
    supply_medium_unset: [],
    folded_transport: [],
    transport_notes: [],
    pins: { converted: 0, skipped: 0, calibration: ctx.pinToCm ? (ctx.calibrationLabel ?? 'given') : null },
    pending: { dirty_factories: [], metric_snapshots: world.resourceMetricHistory?.length ?? 0 },
    ids: { total: 0, kept: 0, folded: 0, missing: [] },
    validation_errors: validation,
  };

  const lines: PlannedLineRow[] = [];
  const supply: PlannedSupplyRow[] = [];
  const links: PlannedLinkRow[] = [];
  const linkIds = new Set<string>();
  const allocationLinks: AllocationLinks = new Map();
  const stations: PlannedStationRow[] = [];
  const factories: PlanFactoryFields[] = [];

  const factoryIds = new Set(world.factories.map((f) => f.id));
  /** row id → factory id, for line targets and for D7 export matching. */
  const rowFactory = new Map<string, string>();
  for (const f of world.factories) for (const s of f.sections) for (const r of s.rows) rowFactory.set(r.id, f.id);

  for (const factory of world.factories) {
    if (isFactoryDirty(factory, world.routes, world.stations ?? [])) {
      report.pending.dirty_factories.push({ id: factory.id, name: factory.name });
    }
    factories.push(factoryFields(factory, ctx, itemOf, report));
    convertSections(factory);
    convertLocalInputs(factory);
  }

  /**
   * v10 doesn't require allocation ids to be unique across rows (the Northern Stretch template
   * reuses one). Plan link ids are keys, so a repeat gets a suffix and is listed in the report.
   */
  function uniqueLink(link: PlannedLinkRow, lineId: string): PlannedLinkRow {
    if (!linkIds.has(link.id)) {
      linkIds.add(link.id);
      return link;
    }
    let id = link.id;
    for (let n = 2; linkIds.has(id); n++) id = `${link.id}__${n}`;
    linkIds.add(id);
    report.renamed_links.push({ from: link.id, to: id, line_id: lineId });
    return { ...link, id };
  }

  function convertSections(factory: Factory): void {
    const used = new Set<string>();
    for (const section of factory.sections) {
      report.counts.sections++;
      const label = uniqueLabel(section.name, used);
      if (label !== section.name) report.renamed_sections.push({ factory_id: factory.id, from: section.name, to: label });
      if (!section.rows.length) report.empty_sections.push({ factory_id: factory.id, name: label });
      section.rows.forEach((row, sort) => {
        lines.push(lineFromRow(factory, row, label, sort));
        row.allocations.forEach((a) => {
          const link = uniqueLink(linkFromAllocation(factory, row, a), row.id);
          allocationLinks.set(a, link);
          links.push(link);
        });
        row.sources.forEach((s, n) => links.push(uniqueLink(linkFromSource(factory, row, s, n), row.id)));
        if (row.destinations?.length) validation.push(`line ${row.id} still has pre-v10 destinations (run upgradeProduction first)`);
      });
    }
  }

  function lineFromRow(factory: Factory, row: Row, section_label: string, sort: number): PlannedLineRow {
    const recipe = ctx.recipeClass(row.recipeId);
    if (!recipe) unknownRecipes.add(row.recipeId);
    const m = machinesFromCount(row.count);
    if (m.fractional) report.fractional_counts.push({ line_id: row.id, count: row.count, machine_count: m.machine_count, clock: m.clock });
    const notes: string[] = [];
    if (!recipe) notes.push(`Recipe "${row.recipeId}" isn't in the reference.`);
    if (!Number.isFinite(row.count) || row.count < 0) notes.push(`Machine count was ${row.count}.`);
    const line: PlannedLineRow = {
      id: row.id,
      world_id: worldId,
      factory_id: factory.id,
      name: row.name,
      section_label,
      sort,
      recipe_short: recipe ?? row.recipeId,
      machine_count: m.machine_count,
      clock: m.clock,
      boost: 1,
      actual_line_id: null,
      status: notes.length ? 'needs_review' : 'active',
      review_note: notes.join(' '),
      notes: '',
      created_at: stamp,
      updated_at: stamp,
    };
    if (line.status === 'needs_review') {
      report.lines_needs_review.push({ id: row.id, factory_id: factory.id, name: row.name, note: line.review_note });
    }
    return line;
  }

  function linkFromAllocation(factory: Factory, row: Row, a: Row['allocations'][number]): PlannedLinkRow {
    const item = itemOf(a.item);
    const notes: string[] = [];
    if (!item.known) notes.push(`Item "${a.item}" isn't in the reference.`);
    let to: PlanEndpoint | null = null;
    let wantsFactory = a.kind === 'factory' || (a.kind === 'review' && a.reviewFor === 'factory');
    if (a.kind === 'review' && !a.reviewFor) {
      // Pre-v10 review allocations didn't say what they wanted; guess from the target id.
      wantsFactory = factoryIds.has(a.targetId);
    }
    if (wantsFactory && factoryIds.has(a.targetId)) to = { kind: 'factory', id: a.targetId };
    else if (!wantsFactory && rowFactory.get(a.targetId) === factory.id) to = { kind: 'line', id: a.targetId };
    if (a.kind === 'review') notes.push(`Needed a ${wantsFactory ? 'factory' : 'line'} in the old plan ("${a.targetId}").`);
    else if (!to) notes.push(`Target "${a.targetId}" isn't a ${a.kind === 'factory' ? 'factory' : 'line in this factory'}.`);
    if (a.kind === 'review' && to) notes.push('The target exists; pick it to resolve.');
    const status = notes.length ? 'needs_review' : 'active';
    const link: PlannedLinkRow = {
      id: a.id,
      world_id: worldId,
      from: { kind: 'line', id: row.id },
      to,
      item_short: item.cls,
      rate: a.rate,
      medium: a.kind === 'line' ? 'unset' : mediumFromTransport(a.transport),
      via_route_id: null,
      status,
      review_note: notes.join(' '),
      origin: 'v10_allocation',
    };
    if (status === 'needs_review') report.links_needs_review.push({ id: link.id, item: a.item, rate: a.rate, note: link.review_note });
    return link;
  }

  function linkFromSource(factory: Factory, row: Row, s: Row['sources'][number], n: number): PlannedLinkRow {
    const notes: string[] = [];
    let from: PlanEndpoint;
    let itemName: string;
    if (s.kind === 'local') {
      const li = factory.localInputs.find((x) => x.id === s.localInputId);
      from = { kind: 'supply', id: s.localInputId };
      itemName = li?.item ?? '';
      if (!li) notes.push(`On-site supply "${s.localInputId}" no longer exists.`);
    } else {
      from = { kind: 'factory', id: factory.id };
      itemName = s.item;
    }
    const item = itemName ? itemOf(itemName) : { cls: '', known: true };
    if (!item.known) notes.push(`Item "${itemName}" isn't in the reference.`);
    if (s.rate === undefined) notes.push('The claim had no rate.');
    const status = notes.length ? 'needs_review' : 'active';
    const link: PlannedLinkRow = {
      id: `src_${row.id}_${n}`,
      world_id: worldId,
      from,
      to: { kind: 'line', id: row.id },
      item_short: item.cls,
      rate: s.rate ?? 0,
      medium: 'unset',
      via_route_id: null,
      status,
      review_note: notes.join(' '),
      origin: 'v10_claim',
    };
    if (status === 'needs_review') report.links_needs_review.push({ id: link.id, item: itemName, rate: link.rate, note: link.review_note });
    return link;
  }

  function convertLocalInputs(factory: Factory): void {
    for (const li of factory.localInputs) {
      const item = itemOf(li.item);
      const medium = li.t === 'Belt' ? 'belt' : li.t === 'Pipe' ? 'pipe' : 'unset';
      if (medium === 'unset' && li.t !== 'Unset') report.supply_medium_unset.push({ id: li.id, was: li.t });
      const row: PlannedSupplyRow = {
        id: li.id,
        world_id: worldId,
        factory_id: factory.id,
        item_short: item.cls,
        rate: Math.max(0, li.rate),
        medium,
        extractor: null,
        status: item.known ? 'active' : 'needs_review',
        review_note: item.known ? '' : `Item "${li.item}" isn't in the reference.`,
        notes: '',
      };
      if (row.status === 'needs_review') report.supply_needs_review.push({ id: li.id, factory_id: factory.id, note: row.review_note });
      supply.push(row);
    }
  }

  for (const st of world.stations ?? []) {
    stations.push({
      id: st.id,
      world_id: worldId,
      factory_id: st.homeFactoryId,
      name: st.name,
      type: st.type,
      item_short: itemOf(st.resourceId).cls,
      role: st.role === 'export' ? 'load' : 'unload',
      rate: Math.max(0, st.totalRate),
      actual_station_key: null,
      notes: '',
    });
  }

  // Rules 7 and 9 (routes and vehicles), with D7's fold. Kept in its own module.
  const transport = foldTransport(world, allocationLinks, report, itemOf);
  links.push(...transport.links);
  for (const l of transport.links) {
    if (l.status === 'needs_review') report.links_needs_review.push({ id: l.id, item: l.item_short, rate: l.rate, note: l.review_note });
  }

  report.unknown_names = { items: [...unknownItems].sort(), recipes: [...unknownRecipes].sort() };
  report.counts.lines = lines.length;
  report.counts.supply = supply.length;
  report.counts.links = links.length;
  report.counts.stations = stations.length;
  report.counts.routes = transport.routes.length;
  for (const l of links) report.links_by_origin[l.origin] = (report.links_by_origin[l.origin] ?? 0) + 1;

  const tables: PlanTables = {
    world_id: worldId,
    planned_lines: lines,
    planned_supply: supply,
    planned_links: links,
    planned_stations: stations,
    planned_routes: transport.routes,
    factories,
  };

  const parsed = PlanTablesSchema.safeParse(tables);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) validation.push(`${issue.path.join('.')}: ${issue.message}`);
  }
  report.ids = accountIds(world, tables, transport.foldedIds);
  return { tables, report };
}

function uniqueLabel(name: string, used: Set<string>): string {
  let label = name;
  for (let n = 2; used.has(label); n++) label = `${name} (${n})`;
  used.add(label);
  return label;
}

function factoryFields(
  factory: Factory,
  ctx: PlanConversionContext,
  itemOf: (name: string) => { cls: string },
  report: PlanConversionReport,
): PlanFactoryFields {
  let pin: { x: number; y: number } | null = null;
  if (ctx.pinToCm) {
    const p = ctx.pinToCm({ x: factory.x, y: factory.y });
    pin = { x: Math.round(p.x), y: Math.round(p.y) };
    report.pins.converted++;
  } else {
    report.pins.skipped++;
  }
  const used = new Set<string>();
  return {
    factory_id: factory.id,
    pin,
    section_order: factory.sections.map((s) => uniqueLabel(s.name, used)),
    station_seq: Math.max(0, Math.floor(factory.stationSeq ?? 0)),
    import_order: factory.importOrder.map((n) => itemOf(n).cls),
    export_order: factory.exportOrder.map((n) => itemOf(n).cls),
    favorite_items: (factory.favoriteItems ?? []).map((n) => itemOf(n).cls),
  };
}

/** §5.5 structural check: every v10 id is a row id, folded into a row, or missing (a bug). */
function accountIds(world: World, tables: PlanTables, folded: Set<string>): PlanConversionReport['ids'] {
  const rowIds = new Set<string>([
    ...tables.planned_lines.map((r) => r.id),
    ...tables.planned_supply.map((r) => r.id),
    ...tables.planned_links.map((r) => r.id),
    ...tables.planned_stations.map((r) => r.id),
    ...tables.planned_routes.flatMap((r) => r.vehicle_ids),
    ...tables.factories.map((r) => r.factory_id),
  ]);
  const v10: string[] = [];
  for (const f of world.factories) {
    v10.push(f.id);
    f.localInputs.forEach((li) => v10.push(li.id));
    for (const s of f.sections) {
      for (const r of s.rows) {
        v10.push(r.id);
        r.allocations.forEach((a) => v10.push(a.id));
        r.sources.forEach((_, n) => v10.push(`src_${r.id}_${n}`));
      }
    }
  }
  world.routes.forEach((r) => v10.push(r.id));
  for (const st of world.stations ?? []) {
    v10.push(st.id);
    st.vehicles.forEach((v) => v10.push(v.id));
  }
  let kept = 0;
  let foldedCount = 0;
  const missing: string[] = [];
  for (const id of v10) {
    if (rowIds.has(id)) kept++;
    else if (folded.has(id)) foldedCount++;
    else missing.push(id);
  }
  return { total: v10.length, kept, folded: foldedCount, missing };
}
