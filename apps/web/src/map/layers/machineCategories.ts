// Phase 2.1 §3: the machine layer's categories, chip labels and colours. No dependencies, so the
// map screen's filter chips can use it without pulling the reference data or MapLibre into the
// startup bundle.
import type { BuildableCategory } from '@satisfactories/snapshot-store';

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
