import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CALIBRATION,
  WIKI_WORLD_BOUNDS,
  affineFromBounds,
  mercatorUnitToWorld,
  worldToMercatorUnit,
  type Calibration,
} from '@satisfactories/geo';
import { generateSyntheticSnapshot, type BuildablePoint } from '@satisfactories/snapshot-store';
import {
  DEFAULT_MACHINE_CATEGORIES,
  MACHINE_CATEGORIES,
  MACHINE_CATEGORY_COLORS,
  MACHINE_CATEGORY_OPTIONS,
  buildMachinesGeoJSON,
  formatBoost,
  formatClock,
  formatHeight,
  humanizeClass,
  machineDisplayName,
  machinePopupModel,
  type ToLngLat,
} from './machinesData';

// MapLibre's MercatorCoordinate.toLngLat in closed form, so these tests don't load MapLibre.
const toLngLat: ToLngLat = ({ u, v }) => [u * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI];
const fromLngLat = ([lng, lat]: [number, number]) => ({
  u: (lng + 180) / 360,
  v: (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2,
});

const point = (over: Partial<BuildablePoint> = {}): BuildablePoint => ({
  key: 'Persistent_Level:PersistentLevel.Build_ConstructorMk1_C_2147',
  class_short: 'Build_ConstructorMk1_C',
  category: 'production',
  x: 0 as never,
  y: 0 as never,
  z: 1234 as never,
  recipe_short: 'Recipe_IronPlate_C',
  clock: 1 as never,
  production_boost: 1,
  ...over,
});

describe('buildMachinesGeoJSON', () => {
  it('places points through the calibration and round-trips to world within 1 cm', () => {
    const pts = [
      point({ x: WIKI_WORLD_BOUNDS.minX as never, y: WIKI_WORLD_BOUNDS.minY as never }),
      point({ x: WIKI_WORLD_BOUNDS.maxX as never, y: WIKI_WORLD_BOUNDS.maxY as never }),
      point({ x: 12_345.6 as never, y: -98_765.4 as never }),
    ];
    const fc = buildMachinesGeoJSON(pts, DEFAULT_CALIBRATION, toLngLat);
    expect(fc.features).toHaveLength(3);
    fc.features.forEach((f, i) => {
      const w = mercatorUnitToWorld(DEFAULT_CALIBRATION, fromLngLat(f.geometry.coordinates));
      expect(Math.abs(w.x - pts[i].x)).toBeLessThan(1);
      expect(Math.abs(w.y - pts[i].y)).toBeLessThan(1);
    });
  });

  it('world corners land on the image corners (same function the image source uses)', () => {
    const tl = worldToMercatorUnit(DEFAULT_CALIBRATION, { x: WIKI_WORLD_BOUNDS.minX, y: WIKI_WORLD_BOUNDS.minY });
    const br = worldToMercatorUnit(DEFAULT_CALIBRATION, { x: WIKI_WORLD_BOUNDS.maxX, y: WIKI_WORLD_BOUNDS.maxY });
    const [f0, f1] = buildMachinesGeoJSON(
      [point({ x: WIKI_WORLD_BOUNDS.minX as never, y: WIKI_WORLD_BOUNDS.minY as never }), point({ x: WIKI_WORLD_BOUNDS.maxX as never, y: WIKI_WORLD_BOUNDS.maxY as never })],
      DEFAULT_CALIBRATION,
      toLngLat,
    ).features;
    expect(f0.geometry.coordinates).toEqual(toLngLat(tl));
    expect(f1.geometry.coordinates).toEqual(toLngLat(br));
    // Image y grows downward; game +y goes down the image too (DEFAULT_FLIP_Y = false), so the
    // max-y corner is south of (below) the min-y corner.
    expect(f1.geometry.coordinates[1]).toBeLessThan(f0.geometry.coordinates[1]);
  });

  it('follows a different calibration (a flipped y axis)', () => {
    const flipped: Calibration = { ...DEFAULT_CALIBRATION, affine: affineFromBounds(WIKI_WORLD_BOUNDS, 2400, 2400, true) };
    const p = point({ x: 0 as never, y: 300_000 as never });
    const a = buildMachinesGeoJSON([p], DEFAULT_CALIBRATION, toLngLat).features[0].geometry.coordinates;
    const b = buildMachinesGeoJSON([p], flipped, toLngLat).features[0].geometry.coordinates;
    expect(a[0]).toBeCloseTo(b[0], 9);
    expect(Math.sign(a[1])).toBe(-Math.sign(b[1]));
  });

  it('keeps the index into the input as id and `i`, and drops non-machine categories', () => {
    const pts = [point(), point({ category: 'vehicle' }), point({ category: 'station' }), point({ category: 'other' })];
    const fc = buildMachinesGeoJSON(pts, DEFAULT_CALIBRATION, toLngLat);
    expect(fc.features.map((f) => [f.id, f.properties])).toEqual([
      [0, { i: 0, category: 'production' }],
      [2, { i: 2, category: 'station' }],
    ]);
  });

  it('handles a synthetic snapshot: every machine-category buildable becomes one feature, all inside the map', () => {
    const { tables } = generateSyntheticSnapshot({ saveIdentifier: 't', preset: 'small' });
    const pts: BuildablePoint[] = tables.buildable!.map(({ key, class_short, category, x, y, z, recipe_short, clock, production_boost }) => ({
      key, class_short, category, x, y, z, recipe_short, clock, production_boost,
    }));
    const fc = buildMachinesGeoJSON(pts, DEFAULT_CALIBRATION, toLngLat);
    expect(fc.features.length).toBe(pts.filter((p) => (MACHINE_CATEGORIES as readonly string[]).includes(p.category)).length);
    expect(fc.features.length).toBeGreaterThan(1000);
    for (const f of fc.features) {
      const { u, v } = fromLngLat(f.geometry.coordinates);
      expect(u).toBeGreaterThanOrEqual(0.25 - 1e-9);
      expect(u).toBeLessThanOrEqual(0.75 + 1e-9);
      expect(v).toBeGreaterThanOrEqual(0.25 - 1e-9);
      expect(v).toBeLessThanOrEqual(0.75 + 1e-9);
    }
  });

  it('builds 20k points quickly', () => {
    const pts = Array.from({ length: 20_000 }, (_, i) => point({ x: (i * 37) as never, y: (-i * 11) as never }));
    const t0 = performance.now();
    const fc = buildMachinesGeoJSON(pts, DEFAULT_CALIBRATION, toLngLat);
    expect(fc.features).toHaveLength(20_000);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('category options', () => {
  it('cover every machine category once, with the handoff defaults', () => {
    expect(MACHINE_CATEGORY_OPTIONS.map((o) => o.category).sort()).toEqual([...MACHINE_CATEGORIES].sort());
    expect(MACHINE_CATEGORY_OPTIONS.filter((o) => o.defaultOn).map((o) => o.category)).toEqual([...DEFAULT_MACHINE_CATEGORIES]);
    expect(DEFAULT_MACHINE_CATEGORIES).toEqual(['production', 'extractor', 'generator', 'station']);
    for (const c of MACHINE_CATEGORIES) expect(MACHINE_CATEGORY_COLORS[c]).toMatch(/^#[0-9A-F]{6}$/i);
  });
});

describe('popup model', () => {
  it('uses reference display names and formats clock, boost, height', () => {
    expect(machinePopupModel(point({ clock: 2.5 as never, production_boost: 2, z: 152_50 as never }))).toEqual({
      title: 'Constructor',
      categoryLabel: 'Production',
      recipe: 'Iron Plate',
      resource: null,
      purity: null,
      clock: '250%',
      boost: '×2',
      height: '152.5 m',
      key: 'Persistent_Level:PersistentLevel.Build_ConstructorMk1_C_2147',
    });
  });

  it('leaves out recipe, clock and boost when the save has none', () => {
    const m = machinePopupModel(point({ class_short: 'Build_StorageContainerMk1_C', category: 'storage', recipe_short: null, clock: null, production_boost: null, z: -50 as never }));
    expect(m).toMatchObject({ title: 'Storage Container Mk1', categoryLabel: 'Storage', recipe: null, clock: null, boost: null, height: '-0.5 m' });
  });

  it('falls back to a readable class name for unknown buildings and recipes', () => {
    expect(humanizeClass('Build_TrainDockingStation_C')).toBe('Train Docking Station');
    expect(humanizeClass('Recipe_Alternate_PureIronIngot_C')).toBe('Alternate: Pure Iron Ingot');
    expect(humanizeClass('Build_GeneratorBiomass_Automated_C')).toBe('Generator Biomass Automated');
    expect(machinePopupModel(point({ class_short: 'Build_ModdedThing_C', recipe_short: 'Recipe_ModdedThing_C' }))).toMatchObject({
      title: 'Modded Thing',
      recipe: 'Modded Thing',
    });
  });

  it('shows the resource and purity of the node under an extractor', () => {
    const miner = point({ class_short: 'Build_MinerMk3_C', category: 'extractor', recipe_short: null, key: 'Persistent_Level:PersistentLevel.Build_MinerMk3_C_1' });
    expect(machinePopupModel(miner, { resource: 'Iron Ore', purity: 'Pure' })).toMatchObject({ title: 'Miner Mk.3', resource: 'Iron Ore', purity: 'Pure' });
    expect(machinePopupModel(miner, { resource: 'Nitrogen Gas', purity: null, purityNote: 'Set per satellite' })).toMatchObject({ purity: 'Set per satellite' });
    expect(machinePopupModel(miner, { resource: 'Water', purity: null })).toMatchObject({ resource: 'Water', purity: null });
  });

  it('formatters', () => {
    expect(formatClock(1)).toBe('100%');
    expect(formatClock(0.666667)).toBe('66.67%');
    expect(formatClock(null)).toBeNull();
    expect(formatBoost(1)).toBe('None');
    expect(formatBoost(1.5)).toBe('×1.5');
    expect(formatBoost(null)).toBeNull();
    expect(formatHeight(0)).toBe('0.0 m');
    expect(formatHeight(123_456)).toBe('1,234.6 m');
  });
});

describe('machineDisplayName', () => {
  it('names the HUB burner apart from a Biomass Burner', () => {
    expect(machineDisplayName('Build_GeneratorBiomass_Automated_C')).toBe('Biomass Burner');
    expect(machineDisplayName('Build_GeneratorIntegratedBiomass_C')).toBe('Biomass Burner (HUB)');
  });
});
