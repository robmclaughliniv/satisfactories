// The Networks switches' kinds, labels and colours, and the per-network counts. No MapLibre or
// geo code here: the filter bar (startup bundle) imports it.
import type { NetworkData, NetworkKind } from '@satisfactories/snapshot-store';

export const NETWORK_KINDS: readonly NetworkKind[] = ['rail', 'hypertube', 'truck', 'drone'];

/** Switch labels and colours, clear of the machine, line-link and planned-route colours. */
export const NETWORK_OPTIONS: readonly { kind: NetworkKind; label: string; color: string }[] = [
  { kind: 'rail', label: 'Rail', color: '#ECE7DC' },
  { kind: 'hypertube', label: 'Hypertubes', color: '#2ED3C6' },
  { kind: 'truck', label: 'Truck routes', color: '#F07AB8' },
  { kind: 'drone', label: 'Drones', color: '#C7B8FF' },
];
export const NETWORK_COLOR = Object.fromEntries(NETWORK_OPTIONS.map((o) => [o.kind, o.color])) as Record<NetworkKind, string>;

/** How many of each network the save has: lines plus stops, for greying out empty switches. */
export function networkCounts(data: NetworkData | null): Record<NetworkKind, number> {
  const out: Record<NetworkKind, number> = { rail: 0, hypertube: 0, truck: 0, drone: 0 };
  if (!data) return out;
  for (const p of data.paths) out[p.kind]++;
  for (const s of data.stops) out[s.kind]++;
  out.drone += data.drones.length;
  return out;
}

