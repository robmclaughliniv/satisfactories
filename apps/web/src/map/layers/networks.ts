// The Networks switches (transport-map-layers-plan.md): where the save's rail, hypertubes, truck
// paths, drone pairings, belts and power lines actually run. A physical view, unlike the planned "routes" layer.
// Pure GeoJSON builders (no MapLibre), then the layer specs MapCanvas puts in its style.
// Offline map: line and circle layers only, no text.
import { worldToMercatorUnit, type Calibration } from '@satisfactories/geo';
import type { HeavyNetworkKind, NetworkData, NetworkKind, NetworkPathPoint, NetworkStop } from '@satisfactories/snapshot-store';
import type { LayerSpecification } from 'maplibre-gl';
import type { LngLatTuple, ToLngLat } from '../geojson';
import { NETWORK_COLOR, NETWORK_OPTIONS } from './networkKinds';

export { HEAVY_NETWORK_KINDS, NETWORK_COLOR, NETWORK_KINDS, NETWORK_OPTIONS, isHeavyNetwork, networkCounts } from './networkKinds';

export const NETWORK_LINES_SOURCE = 'network-lines';
export const NETWORK_STOPS_SOURCE = 'network-stops';
/** Belts and power lines each get a source of their own, so a big belt set is sent to the map once
 *  and not again each time another switch flips. */
export const NETWORK_HEAVY_SOURCE: Record<HeavyNetworkKind, string> = { belt: 'network-belts', power: 'network-power' };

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

/** A heavy network's source: its lines, plus the power poles as dots (`pole: true`). */
export type HeavyNetworkCollection = { type: 'FeatureCollection'; features: (LineFeature | PoleFeature)[] };
type PoleFeature = {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: LngLatTuple };
  properties: { kind: NetworkKind; key: string; name: string; pole: true };
};

/** One heavy network (all belts, or all power lines and poles); empty when `paths` is null. */
export function heavyNetworkGeoJSON(
  paths: readonly NetworkPathPoint[] | null,
  cal: Calibration,
  toLngLat: ToLngLat,
  poles: readonly NetworkStop[] = [],
): HeavyNetworkCollection {
  const ll = (x: number, y: number) => toLngLat(worldToMercatorUnit(cal, { x, y }));
  const features: (LineFeature | PoleFeature)[] = [];
  for (const p of paths ?? []) {
    if (p.coords.length < 4) continue;
    const coordinates: LngLatTuple[] = [];
    for (let i = 0; i + 1 < p.coords.length; i += 2) coordinates.push(ll(p.coords[i], p.coords[i + 1]));
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { kind: p.kind, key: p.key, name: p.name, length_m: p.length_m } });
  }
  if (paths) {
    for (const s of poles) {
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: ll(s.x, s.y) }, properties: { kind: s.kind, key: s.key, name: s.name, pole: true } });
    }
  }
  return { type: 'FeatureCollection', features };
}

const colorByKind = ['match', ['get', 'kind'], ...NETWORK_OPTIONS.flatMap((o) => [o.kind, o.color]), '#ffffff'] as unknown as string;

/** Line and stop layers, in draw order. They go above the outlines and below the machine dots. */
export const NETWORK_LAYERS: LayerSpecification[] = [
  // Power lines and belts first, so rail, tubes and the routes draw over them. Both are thin: a big
  // factory is a dense mesh of them.
  {
    id: 'network-power',
    type: 'line',
    source: NETWORK_HEAVY_SOURCE.power,
    filter: ['==', ['geometry-type'], 'LineString'],
    layout: { 'line-cap': 'round' },
    paint: { 'line-color': NETWORK_COLOR.power, 'line-width': 1, 'line-opacity': 0.75 },
  },
  {
    id: 'network-belt',
    type: 'line',
    source: NETWORK_HEAVY_SOURCE.belt,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': NETWORK_COLOR.belt, 'line-width': 1.4, 'line-opacity': 0.85 },
  },
  // Power poles: small dots (a big base has thousands), above the wires they join.
  {
    id: 'network-power-poles',
    type: 'circle',
    source: NETWORK_HEAVY_SOURCE.power,
    filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-radius': 2,
      'circle-color': NETWORK_COLOR.power,
      'circle-stroke-color': '#0B0C0F',
      'circle-stroke-width': 0.6,
    },
  },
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
export const NETWORK_CLICK_LAYERS = ['network-stops', 'network-solid', 'network-truck', 'network-drone', 'network-belt', 'network-power', 'network-power-poles'];

/** One line of popup text for a clicked network feature, or null when there's nothing to say. */
export function networkPopupText(p: { kind?: string; name?: string; to?: string; length_m?: number; pole?: boolean }): string | null {
  const label = NETWORK_OPTIONS.find((o) => o.kind === p.kind)?.label ?? 'Network';
  const len = typeof p.length_m === 'number' && p.length_m > 0 ? `${p.length_m.toLocaleString('en-US')} m` : '';
  if (p.kind === 'drone' && p.to) return `Drone route: ${p.name || 'Unnamed port'} → ${p.to}${len ? ` (${len})` : ''}`;
  if (p.kind === 'truck' && p.name && len) return `Truck route: ${p.name} (${len})`;
  if (p.kind === 'belt') return `Belt${p.name ? ` ${p.name}` : ''}${len ? ` (${len})` : ''}`;
  if (p.kind === 'power' && p.pole) return p.name || 'Power pole';
  if (p.kind === 'power') return `Power line${len ? ` (${len})` : ''}`;
  if (p.name) return `${label}: ${p.name}`;
  return len ? `${label} (${len})` : null;
}
