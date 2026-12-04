import type { Station, World } from '../schema';
import { mediumFromTransport } from './medium';
import type { PlanConversionReport } from './report';
import type { PlannedLinkRow, PlannedRouteRow } from './tables';

/**
 * Design §5.2 rules 7 (routes) and 9 (vehicles), with D7.
 *
 * D7 (Rob, 2026-12-04: "Yes to D7"): a route or vehicle run that carries the same item between
 * the same two factories as an export allocation becomes that export's transport, not a second
 * flow. This is v10's own precedence rule (`hasFactoryAllocation`: matching transport is
 * metadata and delivers nothing), made explicit. The transport's own rate goes into the report.
 *
 * Everything that depends on D7 lives in this file.
 */
export type TransportResult = {
  /** New factory → factory links for transport no export covers. */
  links: PlannedLinkRow[];
  routes: PlannedRouteRow[];
  /** v10 ids that became part of another row (folded routes). */
  foldedIds: Set<string>;
};

/** The export links (allocation links to a factory) a v10 `hasFactoryAllocation` call would find. */
function matchingExports(
  world: World,
  allocationLinks: AllocationLinks,
  from: string,
  to: string,
  item: string,
): PlannedLinkRow[] {
  const factory = world.factories.find((f) => f.id === from);
  if (!factory) return [];
  const out: PlannedLinkRow[] = [];
  for (const s of factory.sections) {
    for (const r of s.rows) {
      for (const a of r.allocations) {
        if (a.kind !== 'factory' || a.targetId !== to || a.item !== item) continue;
        const link = allocationLinks.get(a);
        if (link) out.push(link);
      }
    }
  }
  return out;
}

/**
 * The link built for each v10 allocation, keyed by the allocation object itself: v10 can reuse an
 * allocation id on two rows, and the second link is renamed, so the id doesn't find the right one.
 */
export type AllocationLinks = Map<object, PlannedLinkRow>;

/** `allocationLinks` holds the links built from v10 allocations; matching export links are updated in place. */
export function foldTransport(
  world: World,
  allocationLinks: AllocationLinks,
  report: PlanConversionReport,
  itemOf: (name: string) => { cls: string; known: boolean },
): TransportResult {
  const worldId = world.id;
  const out: PlannedLinkRow[] = [];
  const routes: PlannedRouteRow[] = [];
  const foldedIds = new Set<string>();
  const factoryIds = new Set(world.factories.map((f) => f.id));

  // Rule 7: belt / pipe routes (v6→v7 moved train routes to stations; others may remain).
  for (const route of world.routes) {
    const medium = mediumFromTransport(route.t);
    const exports = matchingExports(world, allocationLinks, route.from, route.to, route.item);
    if (exports.length) {
      const setOn = exports.filter((l) => l.medium === 'unset' && medium !== 'unset');
      setOn.forEach((l) => (l.medium = medium));
      foldedIds.add(route.id);
      report.folded_transport.push({
        kind: 'route',
        id: route.id,
        from_factory_id: route.from,
        to_factory_id: route.to,
        item: route.item,
        transport_rate: route.rate,
        export_rate: exports.reduce((n, l) => n + l.rate, 0),
        export_link_ids: exports.map((l) => l.id),
        medium_set_on: setOn.map((l) => l.id),
      });
      continue;
    }
    const ends = factoryIds.has(route.from) && factoryIds.has(route.to);
    const item = itemOf(route.item);
    const notes: string[] = [];
    if (!ends) notes.push(`Route between "${route.from}" and "${route.to}": a factory no longer exists.`);
    if (!item.known) notes.push(`Item "${route.item}" isn't in the reference.`);
    out.push({
      id: route.id,
      world_id: worldId,
      from: { kind: 'factory', id: route.from },
      to: factoryIds.has(route.to) ? { kind: 'factory', id: route.to } : null,
      item_short: item.cls,
      rate: Math.max(0, route.rate),
      medium,
      via_route_id: null,
      status: notes.length ? 'needs_review' : 'active',
      review_note: notes.join(' '),
      origin: 'v10_route',
    });
  }

  // Rule 9: vehicles, grouped per (load station, destination) into one planned route.
  const stations = world.stations ?? [];
  const byId = new Map(stations.map((s) => [s.id, s]));
  for (const station of stations) {
    if (station.role !== 'export') {
      if (station.vehicles.length) {
        report.transport_notes.push({
          id: station.id,
          note: `${station.vehicles.length} vehicle(s) on an unload station; the old plan ignores them.`,
        });
        station.vehicles.forEach((v) => foldedIds.add(v.id));
      }
      continue;
    }
    const groups = new Map<string, Station['vehicles']>();
    for (const v of station.vehicles) {
      const key = v.destinationStationId ?? '';
      groups.set(key, [...(groups.get(key) ?? []), v]);
    }
    for (const [destId, vehicles] of groups) {
      const dest = destId ? byId.get(destId) : undefined;
      const usable = !!dest && dest.role === 'import';
      const routeId = vehicles[0].id;
      const rate = vehicles.reduce((n, v) => n + v.perVehicleRate, 0);
      routes.push({
        id: routeId,
        world_id: worldId,
        type: station.type,
        from_station_id: station.id,
        to_station_id: usable ? dest.id : null,
        vehicles: vehicles.length,
        rate: Math.max(0, rate),
        vehicle_ids: vehicles.map((v) => v.id),
      });
      if (!usable) {
        report.transport_notes.push({
          id: routeId,
          note: destId
            ? `Vehicle run from "${station.name}" points at a station that is ${dest ? 'a load station' : 'gone'}; kept with no destination.`
            : `Vehicle run from "${station.name}" has no destination yet.`,
        });
        continue;
      }
      const exports = matchingExports(world, allocationLinks, station.homeFactoryId, dest.homeFactoryId, station.resourceId);
      if (exports.length) {
        const setOn: string[] = [];
        for (const l of exports) {
          if (l.via_route_id && l.via_route_id !== routeId) {
            report.transport_notes.push({ id: routeId, note: `Export ${l.id} already rides route ${l.via_route_id}; kept that one.` });
            continue;
          }
          l.via_route_id = routeId;
          if (l.medium === 'unset') {
            l.medium = station.type;
            setOn.push(l.id);
          }
        }
        report.folded_transport.push({
          kind: 'vehicle',
          id: routeId,
          from_factory_id: station.homeFactoryId,
          to_factory_id: dest.homeFactoryId,
          item: station.resourceId,
          transport_rate: rate,
          export_rate: exports.reduce((n, l) => n + l.rate, 0),
          export_link_ids: exports.map((l) => l.id),
          medium_set_on: setOn,
        });
        continue;
      }
      const item = itemOf(station.resourceId);
      out.push({
        id: `veh_${routeId}`,
        world_id: worldId,
        from: { kind: 'factory', id: station.homeFactoryId },
        to: { kind: 'factory', id: dest.homeFactoryId },
        item_short: item.cls,
        rate: Math.max(0, rate),
        medium: station.type,
        via_route_id: routeId,
        status: item.known ? 'active' : 'needs_review',
        review_note: item.known ? '' : `Item "${station.resourceId}" isn't in the reference.`,
        origin: 'v10_vehicle',
      });
    }
  }
  return { links: out, routes, foldedIds };
}
