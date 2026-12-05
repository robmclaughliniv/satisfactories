// The Networks switches (transport-map-layers-plan.md): where the save's rail, hypertubes, truck
// paths, drone pairings, belts, pipes and power lines actually run. A physical view, unlike the planned "routes" layer.
// Pure GeoJSON builders (no MapLibre), then the layer specs MapCanvas puts in its style.
// Offline map: line and circle layers only, no text.
import { worldToMercatorUnit, type Calibration } from '@satisfactories/geo';
import { getItem } from '@satisfactories/reference';
import type { HeavyNetworkKind, NetworkData, NetworkKind, NetworkPathPoint, NetworkStop } from '@satisfactories/snapshot-store';
import type { LayerSpecification } from 'maplibre-gl';
import type { LngLatTuple, ToLngLat } from '../geojson';
import { NETWORK_COLOR, NETWORK_OPTIONS } from './networkKinds';

export { HEAVY_NETWORK_KINDS, NETWORK_COLOR, NETWORK_KINDS, NETWORK_OPTIONS, isHeavyNetwork, networkCounts } from './networkKinds';

export const NETWORK_LINES_SOURCE = 'network-lines';
export const NETWORK_STOPS_SOURCE = 'network-stops';
/** Belts, pipes and power lines each get a source of their own, so a big belt set is sent to the map
 *  once and not again each time another switch flips. */
export const NETWORK_HEAVY_SOURCE: Record<HeavyNetworkKind, string> = { belt: 'network-belts', pipe: 'network-pipes', power: 'network-power' };

/**
 * Pipe colours by the fluid the save says the pipe's network holds, loosely after the game's own
 * fluid colours, lifted so they read on the dark map. Crude oil is black in game: here a purple.
 */
export const FLUID_COLOR: Readonly<Record<string, string>> = {
  Desc_Water_C: '#3B9BFF',
  Desc_LiquidOil_C: '#9A6BE0',
  Desc_HeavyOilResidue_C: '#D35BD8',
  Desc_LiquidFuel_C: '#F2933A',
  Desc_LiquidTurboFuel_C: '#E5484D',
  Desc_LiquidBiofuel_C: '#3CC98B',
  Desc_RocketFuel_C: '#FF7A5C',
  Desc_IonizedFuel_C: '#FF6FB5',
  Desc_AluminaSolution_C: '#DCE3EC',
  Desc_SulfuricAcid_C: '#E4EA5C',
  Desc_NitricAcid_C: '#F4EDB0',
  Desc_NitrogenGas_C: '#9AA7B5',
  Desc_DissolvedSilica_C: '#A9D3EE',
  Desc_DarkEnergy_C: '#7D5CFF',
  Desc_QuantumEnergy_C: '#F3E8FF',
};
/** A pipe whose network holds no fluid yet, or one the save doesn't tie to a network. */
export const PIPE_NO_FLUID_COLOR = '#6E7A88';

/** The fluid's name for a popup ("Water"), or null when the pipe has none. */
export function fluidName(fluidClass: string | undefined): string | null {
  if (!fluidClass) return null;
  return getItem(fluidClass)?.displayName ?? fluidClass.replace(/^Desc_/, '').replace(/_C$/, '');
}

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

/** A heavy network's source: its lines, plus its dots (`pole: true`): power poles, or pumps and valves. */
export type HeavyNetworkCollection = { type: 'FeatureCollection'; features: (LineFeature | PoleFeature)[] };
type PoleFeature = {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: LngLatTuple };
  properties: { kind: NetworkKind; key: string; name: string; pole: true };
};

/** One heavy network (all belts, all pipes with pumps and valves, or all power lines and poles); empty when `paths` is null. */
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
const colorByFluid = ['match', ['get', 'name'], ...Object.entries(FLUID_COLOR).flat(), PIPE_NO_FLUID_COLOR] as unknown as string;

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
  // Pipes: wider than belts, on a dark casing, each in its fluid's colour, so a pipe running beside
  // a belt reads as a pipe. Pumps and valves sit on them as ringed dots.
  {
    id: 'network-pipe-casing',
    type: 'line',
    source: NETWORK_HEAVY_SOURCE.pipe,
    filter: ['==', ['geometry-type'], 'LineString'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#0B0C0F', 'line-width': 3.6, 'line-opacity': 0.6 },
  },
  {
    id: 'network-pipe',
    type: 'line',
    source: NETWORK_HEAVY_SOURCE.pipe,
    filter: ['==', ['geometry-type'], 'LineString'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': colorByFluid, 'line-width': 2, 'line-opacity': 0.95 },
  },
  {
    id: 'network-pipe-fittings',
    type: 'circle',
    source: NETWORK_HEAVY_SOURCE.pipe,
    filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-radius': 2.6,
      'circle-color': '#0B0C0F',
      'circle-stroke-color': NETWORK_COLOR.pipe,
      'circle-stroke-width': 1.4,
    },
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
export const NETWORK_CLICK_LAYERS = ['network-stops', 'network-solid', 'network-truck', 'network-drone', 'network-belt', 'network-pipe', 'network-pipe-fittings', 'network-power', 'network-power-poles'];

/** One line of popup text for a clicked network feature, or null when there's nothing to say. */
export function networkPopupText(p: { kind?: string; name?: string; to?: string; length_m?: number; pole?: boolean }): string | null {
  const label = NETWORK_OPTIONS.find((o) => o.kind === p.kind)?.label ?? 'Network';
  const len = typeof p.length_m === 'number' && p.length_m > 0 ? `${p.length_m.toLocaleString('en-US')} m` : '';
  if (p.kind === 'drone' && p.to) return `Drone route: ${p.name || 'Unnamed port'} → ${p.to}${len ? ` (${len})` : ''}`;
  if (p.kind === 'truck' && p.name && len) return `Truck route: ${p.name} (${len})`;
  if (p.kind === 'belt') return `Belt${p.name ? ` ${p.name}` : ''}${len ? ` (${len})` : ''}`;
  if (p.kind === 'pipe' && p.pole) return p.name || 'Pipeline pump';
  if (p.kind === 'pipe') {
    const fluid = fluidName(p.name);
    return `Pipe${fluid ? `: ${fluid}` : ', no fluid'}${len ? ` (${len})` : ''}`;
  }
  if (p.kind === 'power' && p.pole) return p.name || 'Power pole';
  if (p.kind === 'power') return `Power line${len ? ` (${len})` : ''}`;
  if (p.name) return `${label}: ${p.name}`;
  return len ? `${label} (${len})` : null;
}
