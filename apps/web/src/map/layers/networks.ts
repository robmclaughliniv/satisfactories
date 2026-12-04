// The Networks switches (transport-map-layers-plan.md): where the save's rail, hypertubes, truck
// paths and drone pairings actually run. A physical view, unlike the planned "routes" layer.
// Pure GeoJSON builders (no MapLibre), then the layer specs MapCanvas puts in its style.
// Offline map: line and circle layers only, no text.
import { worldToMercatorUnit, type Calibration } from '@satisfactories/geo';
import type { NetworkData, NetworkKind } from '@satisfactories/snapshot-store';
import type { LayerSpecification } from 'maplibre-gl';
import type { LngLatTuple, ToLngLat } from '../geojson';
import { NETWORK_COLOR, NETWORK_OPTIONS } from './networkKinds';

export { NETWORK_COLOR, NETWORK_KINDS, NETWORK_OPTIONS, networkCounts } from './networkKinds';

export const NETWORK_LINES_SOURCE = 'network-lines';
export const NETWORK_STOPS_SOURCE = 'network-stops';

type LineFeature = {
  type: 'Feature';
  geometry: { type: 'LineString'; coordinates: LngLatTuple[] };
  properties: { kind: NetworkKind; key: string; name: string; length_m: number; to?: string };
};
type StopFeature = {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: LngLatTuple };
  properties: { kind: NetworkKind; key: string; name: string };
};
export type NetworkLineCollection = { type: 'FeatureCollection'; features: LineFeature[] };
export type NetworkStopCollection = { type: 'FeatureCollection'; features: StopFeature[] };

export function networkGeoJSON(
  data: NetworkData | null,
  shown: ReadonlySet<NetworkKind>,
  cal: Calibration,
  toLngLat: ToLngLat,
): { lines: NetworkLineCollection; stops: NetworkStopCollection } {
  const lines: LineFeature[] = [];
  const stops: StopFeature[] = [];
  if (data && shown.size > 0) {
    const ll = (x: number, y: number) => toLngLat(worldToMercatorUnit(cal, { x, y }));
    for (const p of data.paths) {
      if (!shown.has(p.kind) || p.coords.length < 4) continue;
      const coordinates: LngLatTuple[] = [];
      for (let i = 0; i + 1 < p.coords.length; i += 2) coordinates.push(ll(p.coords[i], p.coords[i + 1]));
      lines.push({ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { kind: p.kind, key: p.key, name: p.name, length_m: p.length_m } });
    }
    if (shown.has('drone')) {
      for (const d of data.drones) {
        lines.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: [ll(d.from.x, d.from.y), ll(d.to.x, d.to.y)] },
          properties: {
            kind: 'drone',
            key: d.key,
            name: d.from.name,
            to: d.to.name,
            length_m: Math.round(Math.hypot(d.to.x - d.from.x, d.to.y - d.from.y) / 100),
          },
        });
      }
    }
    for (const s of data.stops) {
      if (!shown.has(s.kind)) continue;
      stops.push({ type: 'Feature', geometry: { type: 'Point', coordinates: ll(s.x, s.y) }, properties: { kind: s.kind, key: s.key, name: s.name } });
    }
  }
  return { lines: { type: 'FeatureCollection', features: lines }, stops: { type: 'FeatureCollection', features: stops } };
}

const colorByKind = ['match', ['get', 'kind'], ...NETWORK_OPTIONS.flatMap((o) => [o.kind, o.color]), '#ffffff'] as unknown as string;

/** Line and stop layers, in draw order. They go above the outlines and below the machine dots. */
export const NETWORK_LAYERS: LayerSpecification[] = [
  // a dark casing under rail and tubes so the bright line reads on the map image
  {
    id: 'network-casing',
    type: 'line',
    source: NETWORK_LINES_SOURCE,
    filter: ['in', ['get', 'kind'], ['literal', ['rail', 'hypertube']]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#0B0C0F', 'line-width': 4.2, 'line-opacity': 0.55 },
  },
  {
    id: 'network-solid',
    type: 'line',
    source: NETWORK_LINES_SOURCE,
    filter: ['in', ['get', 'kind'], ['literal', ['rail', 'hypertube']]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': colorByKind, 'line-width': ['case', ['==', ['get', 'kind'], 'rail'], 2.2, 2], 'line-opacity': 0.95 },
  },
  {
    id: 'network-truck',
    type: 'line',
    source: NETWORK_LINES_SOURCE,
    filter: ['==', ['get', 'kind'], 'truck'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': NETWORK_COLOR.truck, 'line-width': 2, 'line-opacity': 0.9, 'line-dasharray': [2.2, 1.4] },
  },
  {
    id: 'network-drone',
    type: 'line',
    source: NETWORK_LINES_SOURCE,
    filter: ['==', ['get', 'kind'], 'drone'],
    layout: { 'line-cap': 'butt' },
    paint: { 'line-color': NETWORK_COLOR.drone, 'line-width': 1.3, 'line-opacity': 0.85, 'line-dasharray': [1.5, 2.5] },
  },
  {
    id: 'network-stops',
    type: 'circle',
    source: NETWORK_STOPS_SOURCE,
    paint: {
      'circle-radius': 4.5,
      'circle-color': colorByKind,
      'circle-stroke-color': '#0B0C0F',
      'circle-stroke-width': 1.5,
    },
  },
] as LayerSpecification[];

/** Layer ids a click can land on, for the small popup. */
export const NETWORK_CLICK_LAYERS = ['network-stops', 'network-solid', 'network-truck', 'network-drone'];

/** One line of popup text for a clicked network feature, or null when there's nothing to say. */
export function networkPopupText(p: { kind?: string; name?: string; to?: string; length_m?: number }): string | null {
  const label = NETWORK_OPTIONS.find((o) => o.kind === p.kind)?.label ?? 'Network';
  const len = typeof p.length_m === 'number' && p.length_m > 0 ? `${p.length_m.toLocaleString('en-US')} m` : '';
  if (p.kind === 'drone' && p.to) return `Drone route: ${p.name || 'Unnamed port'} → ${p.to}${len ? ` (${len})` : ''}`;
  if (p.kind === 'truck' && p.name && len) return `Truck route: ${p.name} (${len})`;
  if (p.name) return `${label}: ${p.name}`;
  return len ? `${label} (${len})` : null;
}
