/**
 * Test-only sample world for the plan conversion tests (5.1a `fromV10.test.ts`, 5.1b
 * `cutover.test.ts`). Not exported from the package.
 */
import { captureBaseline } from '../baseline';
import type { Factory, World } from '../schema';
import { WorldSchema } from '../schema';
import type { PlanConversionContext } from './fromV10';

const ITEMS: Record<string, string> = {
  'Iron Ore': 'Desc_OreIron_C',
  'Iron Ingot': 'Desc_IronIngot_C',
  'Iron Plate': 'Desc_IronPlate_C',
  Coal: 'Desc_Coal_C',
};
const RECIPES: Record<string, string> = { iron_ingot: 'Recipe_IngotIron_C', iron_plate: 'Recipe_IronPlate_C' };

export const ctx: PlanConversionContext = {
  itemClass: (n) => ITEMS[n],
  recipeClass: (id) => RECIPES[id],
};

export function factory(id: string, over: Partial<Factory> = {}): Factory {
  return {
    id,
    name: id.toUpperCase(),
    color: '#F5882E',
    status: 'planned',
    tier: 'Mini-factory',
    tagline: '',
    tags: [],
    cover: '',
    x: 50,
    y: 25,
    sections: [],
    localInputs: [],
    importOrder: [],
    exportOrder: [],
    stationSeq: 0,
    baseline: '',
    ...over,
  };
}

/** A small world that touches every rule in design §5.2. */
export function sampleWorld(): World {
  const a = factory('A', {
    localInputs: [
      { id: 'li_ore', item: 'Iron Ore', rate: 120, t: 'Belt' },
      { id: 'li_coal', item: 'Coal', rate: 60, t: 'Train' },
    ],
    sections: [
      {
        id: 's1',
        name: 'Smelting',
        rows: [
          {
            id: 'r_ingot',
            name: 'Ingots',
            recipeId: 'iron_ingot',
            count: 4,
            destinations: [],
            sources: [{ kind: 'local', localInputId: 'li_ore', rate: 120 }],
            allocations: [
              { id: 'a_to_plate', item: 'Iron Ingot', rate: 60, kind: 'line', targetId: 'r_plate' },
              { id: 'a_export_b', item: 'Iron Ingot', rate: 30, kind: 'factory', targetId: 'B' },
              { id: 'a_export_c', item: 'Iron Ingot', rate: 15, kind: 'factory', targetId: 'C', transport: 'Belt' },
              { id: 'a_review', item: 'Iron Ingot', rate: 15, kind: 'review', reviewFor: 'factory', targetId: 'Choose an export factory' },
            ],
          },
        ],
      },
      { id: 's2', name: 'Smelting', rows: [] },
      {
        id: 's3',
        name: 'Plates',
        rows: [
          {
            id: 'r_plate',
            name: 'Plates',
            recipeId: 'iron_plate',
            count: 2.5,
            destinations: [],
            sources: [{ kind: 'local', localInputId: 'li_gone', rate: 5 }],
            allocations: [],
          },
          {
            id: 'r_mystery',
            name: 'Mystery',
            recipeId: 'not_a_recipe',
            count: 1,
            destinations: [],
            sources: [{ kind: 'import', item: 'Iron Plate', rate: 10 }],
            allocations: [],
          },
        ],
      },
    ],
    importOrder: ['Iron Plate'],
    exportOrder: ['Iron Ingot', 'Unobtainium'],
    favoriteItems: ['Iron Ore'],
    stationSeq: 3,
  });
  const world: World = {
    id: 'w1',
    name: 'Sample',
    factories: [a, factory('B'), factory('C')],
    routes: [
      // Matches export a_export_b (A → B, Iron Ingot): folds into it (D7) and gives it a medium.
      { id: 'rt_fold', from: 'A', to: 'B', item: 'Iron Ingot', rate: 45, t: 'Belt' },
      // No export covers raw ore A → C: its own flow.
      { id: 'rt_ore', from: 'A', to: 'C', item: 'Iron Ore', rate: 20, t: 'Belt' },
    ],
    stations: [
      {
        id: 'st_a_ingot',
        name: 'a-ingot-1',
        type: 'train',
        homeFactoryId: 'A',
        resourceId: 'Iron Ingot',
        role: 'export',
        totalRate: 30,
        vehicles: [
          { id: 'vh1', type: 'train', destinationStationId: 'st_c_ingot', perVehicleRate: 10 },
          { id: 'vh2', type: 'train', destinationStationId: 'st_c_ingot', perVehicleRate: 10 },
          { id: 'vh3', type: 'train', destinationStationId: null, perVehicleRate: 10 },
        ],
      },
      { id: 'st_c_ingot', name: 'c-ingot-1', type: 'train', homeFactoryId: 'C', resourceId: 'Iron Ingot', role: 'import', totalRate: 0, vehicles: [] },
      {
        id: 'st_a_coal',
        name: 'a-coal-1',
        type: 'truck',
        homeFactoryId: 'A',
        resourceId: 'Coal',
        role: 'export',
        totalRate: 20,
        vehicles: [{ id: 'vh4', type: 'truck', destinationStationId: 'st_b_coal', perVehicleRate: 20 }],
      },
      { id: 'st_b_coal', name: 'b-coal-1', type: 'truck', homeFactoryId: 'B', resourceId: 'Coal', role: 'import', totalRate: 0, vehicles: [] },
    ],
    resourceMetricHistory: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  };
  const parsed = WorldSchema.parse(world);
  for (const f of parsed.factories) f.baseline = captureBaseline(f, parsed.routes, parsed.stations);
  return parsed;
}
