import { describe, expect, it } from 'vitest';
import type { BuildableRow } from '@satisfactories/model';
import { dataset } from '@satisfactories/reference';
import { lineRates, machineRates } from './rates';
import { snapshotViewFromRows } from './view';
import { SnapBuilder } from './test/builder';

const machine = (over: Partial<BuildableRow>) =>
  ({
    key: 'k',
    class_short: 'Build_ConstructorMk1_C',
    category: 'production',
    recipe_short: 'Recipe_IronPlate_C',
    clock: 1,
    production_boost: 1,
    ...over,
  }) as BuildableRow;

describe('machineRates', () => {
  it('Iron Plate in a Constructor at 100% is 20/min from 30 ingots, 4 MW', () => {
    const r = machineRates(machine({}), dataset);
    expect(r.products).toEqual({ Desc_IronPlate_C: 20 });
    expect(r.ingredients).toEqual({ Desc_IronIngot_C: 30 });
    expect(r.powerMW).toBe(4);
    expect(r.notes).toEqual([]);
  });

  it('at 250% it is 50/min, and power scales by 2.5^1.321928', () => {
    const r = machineRates(machine({ clock: 2.5 as BuildableRow['clock'] }), dataset);
    expect(r.products.Desc_IronPlate_C).toBeCloseTo(50, 9);
    expect(r.ingredients.Desc_IronIngot_C).toBeCloseTo(75, 9);
    expect(r.powerMW!).toBeCloseTo(4 * 2.5 ** 1.321928, 9);
    expect(r.powerMW!).toBeCloseTo(13.43, 2);
  });

  it('power is monotonic in clock and 50% is about 40% of base', () => {
    const at = (c: number) => machineRates(machine({ clock: c as BuildableRow['clock'] }), dataset).powerMW!;
    expect(at(0.5) / at(1)).toBeCloseTo(0.4, 1);
    expect(at(0.5)).toBeLessThan(at(1));
    expect(at(1)).toBeLessThan(at(2));
  });

  it('production_boost is a multiplier: ×2 doubles output, not input, and quadruples power', () => {
    const r = machineRates(machine({ production_boost: 2 }), dataset);
    expect(r.products.Desc_IronPlate_C).toBe(40);
    expect(r.ingredients.Desc_IronIngot_C).toBe(30);
    expect(r.powerMW).toBe(16);
  });

  it('variable-power recipes report the mean of min and max', () => {
    const r = machineRates(
      machine({ class_short: 'Build_HadronCollider_C', recipe_short: 'Recipe_Alternate_DarkMatter_Trap_C' }),
      dataset,
    );
    expect(r.powerMW).toBe(1000);
    expect(r.notes).toContain('power_variable_mean');
  });

  it('notes what it could not compute', () => {
    expect(machineRates(machine({ recipe_short: null }), dataset).notes).toEqual(['no_recipe']);
    expect(machineRates(machine({ recipe_short: 'Recipe_Nope_C' }), dataset).notes).toEqual(['recipe_unknown']);
    const miner = machineRates(
      machine({ class_short: 'Build_MinerMk1_C', category: 'extractor', recipe_short: null, production_boost: null }),
      dataset,
    );
    expect(miner).toMatchObject({ products: {}, powerMW: 5, notes: ['extractor_items_skipped'] });
    expect(machineRates(machine({ class_short: 'Build_GeneratorCoal_C', category: 'generator' }), dataset)).toMatchObject({
      powerMW: null,
      notes: ['generator_skipped'],
    });
    expect(machineRates(machine({ class_short: 'Build_Mystery_C' }), dataset).notes).toEqual(['power_unknown']);
  });

  it('null clock and boost count as 1', () => {
    const r = machineRates(machine({ clock: null, production_boost: null }), dataset);
    expect(r.products.Desc_IronPlate_C).toBe(20);
    expect(r.powerMW).toBe(4);
  });
});

describe('lineRates', () => {
  it('sums members', () => {
    const s = new SnapBuilder();
    const a = s.constructor_('Recipe_IronPlate_C');
    const b = s.constructor_('Recipe_IronPlate_C', { clock: 2.5 });
    const view = snapshotViewFromRows(s.tables());
    const r = lineRates({ member_keys: [a, b] }, view, dataset);
    expect(r.products.Desc_IronPlate_C).toBeCloseTo(70, 9);
    expect(r.ingredients.Desc_IronIngot_C).toBeCloseTo(105, 9);
    expect(r.powerMW).toBeCloseTo(4 + 4 * 2.5 ** 1.321928, 9);
    expect(r.powerUnknown).toBe(0);
  });
});
