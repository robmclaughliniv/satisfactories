// The Networks switches' kinds, labels and colours, and the per-network counts. No MapLibre or
// geo code here: the filter bar (startup bundle) imports it.
import type { HeavyNetworkKind, NetworkData, NetworkKind } from '@satisfactories/snapshot-store';

export const NETWORK_KINDS: readonly NetworkKind[] = ['rail', 'hypertube', 'truck', 'drone', 'belt', 'pipe', 'power'];

/** Kinds loaded on their own the first time their switch turns on (tens of thousands of pieces). */
export const HEAVY_NETWORK_KINDS: readonly HeavyNetworkKind[] = ['belt', 'pipe', 'power'];
export const isHeavyNetwork = (k: NetworkKind): k is HeavyNetworkKind => k === 'belt' || k === 'pipe' || k === 'power';

/** Switch labels and colours, clear of the machine, line-link and planned-route colours. */
export const NETWORK_OPTIONS: readonly { kind: NetworkKind; label: string; color: string }[] = [
  { kind: 'rail', label: 'Rail', color: '#ECE7DC' },
  { kind: 'hypertube', label: 'Hypertubes', color: '#2ED3C6' },
  { kind: 'truck', label: 'Truck routes', color: '#F07AB8' },
  { kind: 'drone', label: 'Drones', color: '#C7B8FF' },
  { kind: 'belt', label: 'Belts', color: '#B5E655' },
  // The switch's swatch. On the map each pipe takes its fluid's colour (FLUID_COLOR in networks.ts).
  { kind: 'pipe', label: 'Pipes', color: '#3B9BFF' },
  { kind: 'power', label: 'Power', color: '#FFC94D' },
];
export const NETWORK_COLOR = Object.fromEntries(NETWORK_OPTIONS.map((o) => [o.kind, o.color])) as Record<NetworkKind, string>;

/** How many of each network the save has: lines plus stops, for greying out empty switches. */
export function networkCounts(data: NetworkData | null): Record<NetworkKind, number> {
  const out: Record<NetworkKind, number> = { rail: 0, hypertube: 0, truck: 0, drone: 0, belt: 0, pipe: 0, power: 0 };
  if (!data) return out;
  out.belt = data.heavyCounts?.belt ?? 0;
  out.pipe = data.heavyCounts?.pipe ?? 0;
  out.power = data.heavyCounts?.power ?? 0;
  for (const p of data.paths) out[p.kind]++;
  for (const s of data.stops) out[s.kind]++;
  out.drone += data.drones.length;
  return out;
}

