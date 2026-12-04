import { describe, expect, it } from 'vitest';
import { instantiateTemplate } from '@satisfactories/model';
import { recipeById } from '../data/gameData';
import { SAMPLE_WORLD } from '../data/templates';
import { planShadow } from './planShadow';

describe('5.1a shadow conversion with the app’s own data', () => {
  const world = instantiateTemplate(SAMPLE_WORLD, recipeById);
  const before = JSON.stringify(world);
  const s = planShadow(world);

  it('converts the sample without touching it', () => {
    expect(JSON.stringify(world)).toBe(before);
    expect(s.report.validation_errors).toEqual([]);
    expect(s.report.ids.missing).toEqual([]);
    expect(s.parity.blocking).toBe(false);
  });

  it('converts every pin with the app calibration', () => {
    expect(s.report.pins.converted).toBe(world.factories.length);
    expect(s.report.pins.calibration).toMatch(/default|committed/);
    for (const f of s.tables.factories) expect(Number.isFinite(f.pin?.x) && Number.isFinite(f.pin?.y)).toBe(true);
  });

  it('memoises per World object', () => {
    expect(planShadow(world)).toBe(s);
  });
});
