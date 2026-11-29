// Phase 2.1 §3: the machine layer's data side, with no MapLibre or DOM in it so it runs in unit
// tests. `machines.ts` puts this on the map.
import { getBuilding, getRecipe } from '@satisfactories/reference';
import { worldToMercatorUnit, type Calibration, type MercatorUnitPoint } from '@satisfactories/geo';
import type { BuildableCategory, BuildablePoint } from '@satisfactories/snapshot-store';

/** The categories the machine layer can show (vehicles and `other` never go on it). */
export const MACHINE_CATEGORIES = [
  'production',
  'extractor',
  'generator',
  'station',
  'storage',
  'logistics',
  'power',
] as const satisfies readonly BuildableCategory[];
export type MachineCategory = (typeof MACHINE_CATEGORIES)[number];

/** Shown when the map opens. Logistics, power and storage start off (handoff §3b). */
export const DEFAULT_MACHINE_CATEGORIES: readonly MachineCategory[] = ['production', 'extractor', 'generator', 'station'];

/**
 * One entry per category, for the filter chips Track 2 adds to the map's filter area: label,
 * dot colour (from the app's palette), and whether it is on by default.
 */
export const MACHINE_CATEGORY_OPTIONS: readonly { category: MachineCategory; label: string; color: string; defaultOn: boolean }[] = [
  { category: 'production', label: 'Production', color: '#F5882E', defaultOn: true },
  { category: 'extractor', label: 'Extractors', color: '#5BCB86', defaultOn: true },
  { category: 'generator', label: 'Generators', color: '#F5D25B', defaultOn: true },
  { category: 'station', label: 'Stations', color: '#5BA8F5', defaultOn: true },
  { category: 'storage', label: 'Storage', color: '#B48CF0', defaultOn: false },
  { category: 'logistics', label: 'Logistics', color: '#9097A1', defaultOn: false },
  { category: 'power', label: 'Power', color: '#E5604D', defaultOn: false },
];

export const MACHINE_CATEGORY_COLORS = Object.fromEntries(
  MACHINE_CATEGORY_OPTIONS.map((o) => [o.category, o.color]),
) as Record<MachineCategory, string>;

export function isMachineCategory(c: string): c is MachineCategory {
  return (MACHINE_CATEGORIES as readonly string[]).includes(c);
}

/** Mercator unit → `[lng, lat]`. The app passes MapLibre's `MercatorCoordinate(u, v).toLngLat()`. */
export type ToLngLat = (m: MercatorUnitPoint) => [lng: number, lat: number];

/** Feature properties. `i` indexes the points array the collection was built from (the popup reads the rest there). */
export type MachineFeatureProps = { i: number; category: MachineCategory };

export type MachineFeatureCollection = {
  type: 'FeatureCollection';
  features: {
    type: 'Feature';
    id: number;
    geometry: { type: 'Point'; coordinates: [number, number] };
    properties: MachineFeatureProps;
  }[];
};

/** Where one point goes on the map: world → mercator unit (calibration) → lngLat. */
export function machineLngLat(p: { x: number; y: number }, cal: Calibration, toLngLat: ToLngLat): [number, number] {
  return toLngLat(worldToMercatorUnit(cal, { x: p.x, y: p.y }));
}

/**
 * The machine layer's GeoJSON: one point per buildable, world (x, y) → mercator unit through the
 * calibration → lngLat. Points outside the machine categories are dropped; `i` and the feature
 * id stay the index into `points`, so the caller can look the full point up on click.
 */
export function buildMachinesGeoJSON(
  points: readonly BuildablePoint[],
  cal: Calibration,
  toLngLat: ToLngLat,
): MachineFeatureCollection {
  const features: MachineFeatureCollection['features'] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!isMachineCategory(p.category)) continue;
    features.push({
      type: 'Feature',
      id: i,
      geometry: { type: 'Point', coordinates: machineLngLat(p, cal, toLngLat) },
      properties: { i, category: p.category },
    });
  }
  return { type: 'FeatureCollection', features };
}

/** What the click popup shows, already formatted. `null` rows are left out. */
export type MachinePopupModel = {
  title: string;
  categoryLabel: string;
  recipe: string | null;
  clock: string | null;
  boost: string | null;
  height: string;
  key: string;
};

const pct = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const mult = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const metres = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** `Build_StorageContainerMk1_C` → `Storage Container Mk1`: the fallback when the reference data has no entry. */
export function humanizeClass(cls: string): string {
  const s = cls
    .replace(/^(Build|Desc|Recipe)_/, '')
    .replace(/_C$/, '')
    .replace(/^Alternate_/, 'Alternate: ')
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  return s || cls;
}

export function machineDisplayName(classShort: string): string {
  return getBuilding(classShort)?.displayName ?? humanizeClass(classShort);
}

export function recipeDisplayName(recipeShort: string | null): string | null {
  if (!recipeShort) return null;
  return getRecipe(recipeShort)?.displayName ?? humanizeClass(recipeShort);
}

/** `clock` is a fraction (1 = 100%). */
export function formatClock(clock: number | null): string | null {
  return clock === null ? null : `${pct.format(clock * 100)}%`;
}

/** `production_boost` is a multiplier (1 = no Somersloops). */
export function formatBoost(boost: number | null): string | null {
  if (boost === null) return null;
  return Math.abs(boost - 1) < 1e-9 ? 'None' : `×${mult.format(boost)}`;
}

/** z is game cm; the popup shows metres. */
export function formatHeight(zCm: number): string {
  return `${metres.format(zCm / 100)} m`;
}

export function machinePopupModel(p: BuildablePoint): MachinePopupModel {
  const opt = MACHINE_CATEGORY_OPTIONS.find((o) => o.category === p.category);
  return {
    title: machineDisplayName(p.class_short),
    categoryLabel: opt?.label ?? p.category,
    recipe: recipeDisplayName(p.recipe_short),
    clock: formatClock(p.clock),
    boost: formatBoost(p.production_boost),
    height: formatHeight(p.z),
    key: p.key,
  };
}
