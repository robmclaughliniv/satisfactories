import type { PlatformRow, StationRow } from '@satisfactories/model';
import type { ReferenceDataset } from '@satisfactories/reference';
import { cmp, hashParts } from './hash';
import type { LineSuggestion } from './lines';
import type { ManifoldSet } from './manifolds';
import type { SnapshotView } from './view';

export type TransportMedium = 'train' | 'truck' | 'drone';

/** Why the rules picked an item for a transport suggestion, strongest first. */
export type TransportItemSource =
  /** A line feeding the source terminal makes it and a line fed by the destination uses it. */
  | 'lines'
  /** It sits in a terminal's inventory and a line on one side makes or uses it. */
  | 'inventory_and_lines'
  /** It only sits in a terminal's inventory. */
  | 'inventory'
  /** Only a line on one side makes or uses it. */
  | 'one_side';

export type TransportSuggestion = {
  /** `t_` + hash of (medium, from terminal, to terminal, item). */
  fingerprint: string;
  medium: TransportMedium;
  /** Buildable keys of the two terminals: a freight platform, a truck station or a drone port. */
  from_terminal: string;
  to_terminal: string;
  /** Station keys (a platform's train station; the terminal itself otherwise). */
  from_station: string;
  to_station: string;
  /** Readable names (station name, plus "#n" for a platform). May be empty for unnamed truck stations. */
  from_name: string;
  to_name: string;
  item_short: string;
  item_source: TransportItemSource;
  /** Vehicles that serve the route, sorted. */
  vehicle_keys: string[];
  /** Line fingerprints feeding the source terminal / fed by the destination, sorted. */
  from_lines: string[];
  to_lines: string[];
  /** Measured items per minute for the whole route (all items), drones only; null otherwise. */
  measured_rate: number | null;
};

type Terminal = { key: string; id: number | null; station: string; name: string };

/**
 * Train, truck and drone routes as suggested links between terminals (Phase 4.1). Pure.
 *
 * - Trains: each train's stops (`vehicle_route_station`); a load platform pairs with the unload
 *   platforms at its other stops, preferring the same platform index (the same wagon).
 * - Trucks: the stations a truck docks at (inferred from docking stats); load → unload.
 * - Drones: a paired port; direction from the trip stats, else from which end is fed by belts.
 *
 * The item comes from the lines on each side and the terminals' inventories (see
 * {@link TransportItemSource}). A route whose item can't be told is left out.
 */
export function suggestTransportLinks(
  view: SnapshotView,
  lines: readonly LineSuggestion[],
  manifolds: ManifoldSet,
  reference: ReferenceDataset,
): TransportSuggestion[] {
  const t = view.transport;
  if (!t.stations.length) return [];
  const stationByKey = new Map<string, StationRow>(t.stations.map((s) => [s.key, s]));
  const platformsOf = new Map<string, PlatformRow[]>();
  for (const p of t.platforms) (platformsOf.get(p.station_key) ?? platformsOf.set(p.station_key, []).get(p.station_key)!).push(p);
  for (const list of platformsOf.values()) list.sort((a, b) => a.index - b.index || cmp(a.key, b.key));

  // Lines by the manifolds they make into / take from.
  const producersOf = new Map<string, LineSuggestion[]>();
  const consumersOf = new Map<string, LineSuggestion[]>();
  for (const l of lines) {
    for (const m of l.output_manifolds) (producersOf.get(m) ?? producersOf.set(m, []).get(m)!).push(l);
    for (const m of l.input_manifolds) (consumersOf.get(m) ?? consumersOf.set(m, []).get(m)!).push(l);
  }
  // Inventory items by buildable id (fuel and potential slots aren't cargo).
  const cargo = new Map<number, Set<string>>();
  for (const i of view.inventory) {
    if (i.role === 'fuel' || i.role === 'potential') continue;
    (cargo.get(i.buildable_id) ?? cargo.set(i.buildable_id, new Set()).get(i.buildable_id)!).add(i.item_short);
  }

  const terminal = (key: string, station: string, name: string): Terminal => ({ key, id: view.byKey.get(key)?.id ?? null, station, name });
  const feeding = (term: Terminal) => {
    const ports = term.id === null ? undefined : manifolds.endpointPorts.get(term.id);
    return uniqueLines((ports?.inputs ?? []).flatMap((m) => producersOf.get(m) ?? []));
  };
  const fedBy = (term: Terminal) => {
    const ports = term.id === null ? undefined : manifolds.endpointPorts.get(term.id);
    return uniqueLines((ports?.outputs ?? []).flatMap((m) => consumersOf.get(m) ?? []));
  };
  const products = (ls: LineSuggestion[]) => new Set(ls.flatMap((l) => reference.recipes[l.recipe_short]?.products.map((p) => p.item) ?? []));
  const ingredients = (ls: LineSuggestion[]) => new Set(ls.flatMap((l) => reference.recipes[l.recipe_short]?.ingredients.map((p) => p.item) ?? []));

  const out = new Map<string, TransportSuggestion>();
  const add = (medium: TransportMedium, from: Terminal, to: Terminal, vehicle: string | null, measured: number | null) => {
    if (from.key === to.key) return;
    const fromLines = feeding(from);
    const toLines = fedBy(to);
    const resolved = itemsFor(products(fromLines), ingredients(toLines), new Set([...(cargoOf(from) ?? []), ...(cargoOf(to) ?? [])]));
    for (const item of resolved.items) {
      const fingerprint = `t_${hashParts([medium, from.key, to.key, item])}`;
      const existing = out.get(fingerprint);
      if (existing) {
        if (vehicle && !existing.vehicle_keys.includes(vehicle)) existing.vehicle_keys = [...existing.vehicle_keys, vehicle].sort(cmp);
        continue;
      }
      out.set(fingerprint, {
        fingerprint,
        medium,
        from_terminal: from.key,
        to_terminal: to.key,
        from_station: from.station,
        to_station: to.station,
        from_name: from.name,
        to_name: to.name,
        item_short: item,
        item_source: resolved.source,
        vehicle_keys: vehicle ? [vehicle] : [],
        from_lines: fromLines.map((l) => l.fingerprint),
        to_lines: toLines.map((l) => l.fingerprint),
        measured_rate: measured,
      });
    }
  };
  const cargoOf = (term: Terminal) => (term.id === null ? undefined : cargo.get(term.id));

  // ---- vehicles' stops -------------------------------------------------------------------------
  const stopsOf = new Map<string, string[]>();
  for (const r of [...t.routeStations].sort((a, b) => cmp(a.vehicle_key, b.vehicle_key) || a.seq - b.seq)) {
    const list = stopsOf.get(r.vehicle_key) ?? stopsOf.set(r.vehicle_key, []).get(r.vehicle_key)!;
    if (!list.includes(r.station_key)) list.push(r.station_key);
  }
  const vehicleType = new Map(t.vehicles.map((v) => [v.key, v.type]));
  const stationName = (key: string) => stationByKey.get(key)?.name ?? '';
  const platformTerminal = (p: PlatformRow) => terminal(p.key, p.station_key, `${stationName(p.station_key)} #${p.index}`.trim());

  for (const [vehicle, stops] of [...stopsOf].sort((a, b) => cmp(a[0], b[0]))) {
    const type = vehicleType.get(vehicle);
    if (type === 'train') {
      for (const a of stops) {
        for (const load of platformsOf.get(a) ?? []) {
          if (load.mode !== 'load') continue;
          const unloads = stops.filter((b) => b !== a).flatMap((b) => (platformsOf.get(b) ?? []).filter((p) => p.mode === 'unload' && p.medium === load.medium));
          const same = unloads.filter((p) => p.index === load.index);
          for (const u of same.length ? same : unloads) add('train', platformTerminal(load), platformTerminal(u), vehicle, null);
        }
      }
    } else if (type === 'truck' || type === 'fluid_truck') {
      const at = stops.map((k) => stationByKey.get(k)).filter((s): s is StationRow => !!s);
      for (const l of at.filter((s) => s.mode === 'load')) {
        for (const u of at.filter((s) => s.mode === 'unload')) add('truck', terminal(l.key, l.key, l.name), terminal(u.key, u.key, u.name), vehicle, null);
      }
    }
  }

  // ---- drones ----------------------------------------------------------------------------------
  const dronesAt = new Map<string, string>();
  for (const r of t.routeStations) if (vehicleType.get(r.vehicle_key) === 'drone') dronesAt.set(r.station_key, r.vehicle_key);
  for (const r of [...t.droneRoutes].sort((a, b) => cmp(a.port_key, b.port_key) || cmp(a.destination_port_key, b.destination_port_key))) {
    const home = terminal(r.port_key, r.port_key, stationName(r.port_key));
    const dest = terminal(r.destination_port_key, r.destination_port_key, stationName(r.destination_port_key));
    const perMin = (items: number | null) => (items && r.trip_seconds ? (items / r.trip_seconds) * 60 : null);
    const vehicle = dronesAt.get(r.port_key) ?? null;
    const out_ = r.items_out_per_trip ?? 0;
    const in_ = r.items_in_per_trip ?? 0;
    if (out_ > 0) add('drone', home, dest, vehicle, perMin(out_));
    if (in_ > 0) add('drone', dest, home, vehicle, perMin(in_));
    if (out_ > 0 || in_ > 0) continue;
    // No trips yet: the end that belts feed is the source.
    const fed = (term: Terminal) => (term.id === null ? false : (manifolds.endpointPorts.get(term.id)?.inputs.length ?? 0) > 0);
    if (fed(home) && !fed(dest)) add('drone', home, dest, vehicle, null);
    else if (fed(dest) && !fed(home)) add('drone', dest, home, vehicle, null);
  }

  return [...out.values()].sort(
    (a, b) => cmp(a.medium, b.medium) || cmp(a.from_terminal, b.from_terminal) || cmp(a.to_terminal, b.to_terminal) || cmp(a.item_short, b.item_short),
  );
}

function uniqueLines(ls: LineSuggestion[]): LineSuggestion[] {
  const seen = new Map<string, LineSuggestion>();
  for (const l of ls) seen.set(l.fingerprint, l);
  return [...seen.values()].sort((a, b) => cmp(a.fingerprint, b.fingerprint));
}

/** Picks the cargo from what the source side makes, what the far side uses and what the terminals hold. */
function itemsFor(made: Set<string>, used: Set<string>, held: Set<string>): { items: string[]; source: TransportItemSource } {
  const sorted = (s: Iterable<string>) => [...new Set(s)].sort(cmp);
  const both = [...made].filter((i) => used.has(i));
  if (both.length) return { items: sorted(both), source: 'lines' };
  const sides = new Set([...made, ...used]);
  const heldAndLines = [...held].filter((i) => sides.has(i));
  if (heldAndLines.length) return { items: sorted(heldAndLines), source: 'inventory_and_lines' };
  if (held.size) return { items: sorted(held), source: 'inventory' };
  // One side only: trust it only when it names a single item.
  for (const side of [made, used]) if (side.size === 1) return { items: [...side], source: 'one_side' };
  return { items: [], source: 'one_side' };
}
