// Resource node dots (Dec 2026 play feedback): every node, resource well satellite and geyser in
// the save, coloured by resource and sized by purity. Pure GeoJSON builder and popup text (no
// MapLibre), then the layer spec MapCanvas puts in its style. Offline map: a circle layer, no text.
import { worldToMercatorUnit, type Calibration } from '@satisfactories/geo';
import type { ResourceNodePoint } from '@satisfactories/snapshot-store';
import type { ExpressionSpecification, LayerSpecification } from 'maplibre-gl';
import type { LngLatTuple, ToLngLat } from '../geojson';
import { formatHeight, machineDisplayName } from './machinesData';
import { PURITY_LABEL, resourceColor, resourceLabel, type NodeFilter, type NodePurity } from './resourceKinds';

export * from './resourceKinds';

export const RESOURCE_NODES_SOURCE = 'resource-nodes';
export const RESOURCE_NODES_LAYER = 'resource-nodes';

export type ResourceNodeProps = {
  key: string;
  resource: string;
  color: string;
  purity: NodePurity;
  occupied: boolean;
  extractor: string | null;
  z: number;
};
type NodeFeature = { type: 'Feature'; geometry: { type: 'Point'; coordinates: LngLatTuple }; properties: ResourceNodeProps };
export type ResourceNodeCollection = { type: 'FeatureCollection'; features: NodeFeature[] };

export function resourceNodesGeoJSON(
  nodes: readonly ResourceNodePoint[] | null,
  filter: NodeFilter,
  cal: Calibration,
  toLngLat: ToLngLat,
): ResourceNodeCollection {
  const features: NodeFeature[] = [];
  if (nodes && filter.resources.length > 0 && filter.purities.length > 0) {
    const resources = new Set(filter.resources);
    const purities = new Set(filter.purities);
    for (const n of nodes) {
      if (!resources.has(n.resource_short) || !purities.has(n.purity)) continue;
      const occupied = n.extractor_key !== null;
      if (occupied && filter.hideOccupied) continue;
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: toLngLat(worldToMercatorUnit(cal, { x: n.x, y: n.y })) },
        properties: {
          key: n.key,
          resource: n.resource_short,
          color: resourceColor(n.resource_short),
          purity: n.purity,
          occupied,
          extractor: n.extractor_class,
          z: n.z,
        },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

/** Node, well satellite or geyser, from the actor's name. */
function nodeKindLabel(key: string): string {
  if (key.includes('FrackingSatellite')) return 'well satellite';
  if (key.includes('Geyser')) return 'geyser';
  return 'node';
}

/** The node popup's lines: what it is, purity, what mines it, height. */
export function resourceNodePopupLines(p: Partial<ResourceNodeProps>): string[] {
  if (!p.resource || !p.purity) return [];
  const extractor = p.extractor && p.extractor !== 'null' ? machineDisplayName(p.extractor) : null;
  const lines = [`${resourceLabel(p.resource)} ${nodeKindLabel(p.key ?? '')}`, `Purity: ${PURITY_LABEL[p.purity] ?? p.purity}`];
  lines.push(extractor ? `Extractor: ${extractor}` : 'Free: nothing built on it');
  if (typeof p.z === 'number') lines.push(`Height: ${formatHeight(p.z)}`);
  return lines;
}

/**
 * The dot layer. Size by purity (impure small, pure large, pure ringed in white), colour by
 * resource; nodes with an extractor on them fade, since the extractor's own dot sits on top.
 * Grows a little with zoom, then stops (like the machine dots) so zooming in to 10× opens gaps;
 * `base` is the zoom where the whole map fits. A node is a touch bigger than a machine dot, so its
 * ring still shows round the extractor on it.
 */
export function resourceNodeLayer(base: number): LayerSpecification {
  const r = (impure: number, normal: number, pure: number) =>
    ['match', ['get', 'purity'], 'impure', impure, 'pure', pure, normal] as unknown as ExpressionSpecification;
  return {
    id: RESOURCE_NODES_LAYER,
    type: 'circle',
    source: RESOURCE_NODES_SOURCE,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], base, r(2.2, 3, 3.8), base + 2, r(3.2, 4.2, 5.2), base + 4, r(3.8, 5, 6.2)],
      'circle-color': ['get', 'color'],
      'circle-opacity': ['case', ['get', 'occupied'], 0.35, 0.95],
      'circle-stroke-color': ['case', ['==', ['get', 'purity'], 'pure'], '#FFFFFF', '#0B0C0F'],
      'circle-stroke-width': ['case', ['==', ['get', 'purity'], 'pure'], 1.4, 1],
      'circle-stroke-opacity': ['case', ['get', 'occupied'], 0.35, 0.9],
    },
  } as LayerSpecification;
}
