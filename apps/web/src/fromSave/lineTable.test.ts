import { describe, expect, it } from 'vitest';
import type { LineRow, LinkRow } from '@satisfactories/model';
import type { FactoryLine, FactoryLineLink, FactoryLines, FactoryMachineRate, MemberMachine } from '@satisfactories/snapshot-store';
import { factoryLineState } from './lineState';
import { buildingCategory, customLabel, saveLineTable, type SaveLineNames } from './lineTable';

const W = 'w1';
const F = 'f1';
const REF = 'Recipe_Alternate_AluminumScrap_C';
const PLATE = 'Recipe_IronPlate_C';
const INGOT = 'Recipe_IngotIron_C';

const CLASS: Record<string, string> = { [REF]: 'Build_OilRefinery_C', [PLATE]: 'Build_ConstructorMk1_C', [INGOT]: 'Build_SmelterMk1_C' };
const NAME: Record<string, string> = { [REF]: 'Aluminum Scrap', [PLATE]: 'Iron Plate', [INGOT]: 'Iron Ingot' };
/** By-products, by recipe. */
const EXTRA: Record<string, Record<string, number>> = {};
const OUT: Record<string, [string, number]> = { [REF]: ['Desc_AluminumScrap_C', 360], [PLATE]: ['Desc_IronPlate_C', 20], [INGOT]: ['Desc_IronIngot_C', 30] };

const names: SaveLineNames = {
  building: (c) => ({ Build_OilRefinery_C: 'Refinery', Build_ConstructorMk1_C: 'Constructor', Build_SmelterMk1_C: 'Smelter' })[c] ?? c,
  recipe: (r) => NAME[r] ?? null,
  item: (i) => i.replace('Desc_', '').replace('_C', ''),
};

function sug(fp: string, recipe: string, keys: string[]): FactoryLine {
  return {
    fingerprint: fp,
    recipe_short: recipe,
    recipe_name: NAME[recipe],
    machine_class: CLASS[recipe],
    member_keys: [...keys].sort(),
    outside: 0,
    flags: [],
    products: {},
    powerMW: 0,
    input_manifolds: [`in_${fp}`],
    output_manifolds: [`out_${fp}`],
    center: { x: 0, y: 0 },
  };
}

function line(id: string, recipe: string, keys: string[], over: Partial<LineRow> = {}): LineRow {
  return {
    id,
    world_id: W,
    factory_id: F,
    name: id,
    section_label: NAME[recipe],
    recipe_short: recipe,
    member_keys: keys,
    signature: { recipe_short: recipe, input_endpoints: [], output_endpoints: [] },
    status: 'confirmed',
    notes: '',
    ...over,
  };
}

const keys = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i}`);

function world(groups: [string, string[]][]) {
  const machines: Record<string, MemberMachine> = {};
  const rates: Record<string, FactoryMachineRate> = {};
  for (const [recipe, ks] of groups)
    for (const k of ks) {
      machines[k] = { key: k, class_short: CLASS[recipe], category: 'production', recipe_short: recipe, z: 0 } as MemberMachine;
      const [item, r] = OUT[recipe];
      rates[k] = { key: k, class_short: CLASS[recipe], recipe_short: recipe, products: { ...EXTRA[recipe], [item]: r }, ingredients: {}, powerMW: 4, clock: 1, boost: 1 };
    }
  return { machines, rates };
}

function build(opts: { lines?: LineRow[]; suggestions: FactoryLine[]; unwired?: FactoryLine[]; links?: FactoryLineLink[]; linkRows?: LinkRow[] }) {
  const all = [...opts.suggestions, ...(opts.unwired ?? [])];
  const { machines, rates } = world(all.map((s) => [s.recipe_short, s.member_keys]));
  const lines = { lines: opts.suggestions, unwired: opts.unwired ?? [], idle: 0, links: opts.links ?? [], storage: [], machineRates: rates, deriveMs: 0, ms: 0 } as FactoryLines;
  const state = factoryLineState({
    factoryId: F,
    factoryMembers: Object.keys(machines),
    lines: opts.lines ?? [],
    overrides: [],
    links: opts.linkRows ?? [],
    storageRoles: [],
    suggestions: lines,
  });
  return saveLineTable({ state, lines, rates, machines, names });
}

const link = (fp: string, from: string, to: string, item: string): FactoryLineLink => ({ fingerprint: fp, from_line: from, to_line: to, item_short: item, medium: 'belt', source_rate: 60, demand_rate: 40 });

describe('customLabel / buildingCategory', () => {
  it('treats the recipe-name default and blanks as no label', () => {
    expect(customLabel('Aluminum Scrap', ['Aluminum Scrap'])).toBeNull();
    expect(customLabel('  aluminum scrap ', ['Aluminum Scrap'])).toBeNull();
    expect(customLabel('', ['Aluminum Scrap'])).toBeNull();
    expect(customLabel('Aluminum', ['Aluminum Scrap'])).toBe('Aluminum');
  });

  it('groups buildings, keeping unknown ones by their own name', () => {
    expect(buildingCategory('Smelter')).toBe('Smelting');
    expect(buildingCategory('Foundry')).toBe('Smelting');
    expect(buildingCategory('Refinery')).toBe('Refining');
    expect(buildingCategory('Hadron Thing')).toBe('Hadron Thing');
    expect(buildingCategory('')).toBe('Other');
  });
});

describe('saveLineTable', () => {
  it('one row per line, grouped by building in production order', () => {
    const t = build({
      lines: [line('Scrap A', REF, keys('r', 12))],
      suggestions: [sug('s-ref', REF, keys('r', 12)), sug('s-plate', PLATE, keys('p', 4)), sug('s-ingot', INGOT, keys('i', 6))],
    });
    expect(t.categories.map((c) => c.label)).toEqual(['Smelting', 'Refining', 'Constructors']);
    const ref = t.categories[1];
    expect(ref.rows).toHaveLength(1);
    expect(ref.rows[0]).toMatchObject({ kind: 'confirmed', name: 'Scrap A', building: 'Refinery', primary: 'Desc_AluminumScrap_C' });
    expect(ref.rows[0].keys).toHaveLength(12);
    expect(ref.rows[0].totals.products).toEqual([['Desc_AluminumScrap_C', 4320]]);
    expect(ref.machines).toBe(12);
    expect(ref.powerMW).toBe(48);
    expect(t.categories[0].rows[0].kind).toBe('suggested');
    expect(t).toMatchObject({ confirmed: 1, suggested: 2, machines: 22 });
  });

  it('puts a line under the section label the user chose, first', () => {
    const t = build({
      lines: [line('Scrap A', REF, keys('r', 2), { section_label: 'Aluminum' }), line('Plates', PLATE, keys('p', 2), { section_label: 'Aluminum' })],
      suggestions: [sug('s-ref', REF, keys('r', 2)), sug('s-plate', PLATE, keys('p', 2)), sug('s-ingot', INGOT, keys('i', 2))],
    });
    expect(t.categories.map((c) => [c.label, c.custom, c.rows.map((r) => r.name)])).toEqual([
      ['Aluminum', true, ['Scrap A', 'Plates']],
      ['Smelting', false, ['Iron Ingot']],
    ]);
  });

  it("drops machines a confirmed line already holds from a suggestion's row", () => {
    const t = build({
      lines: [line('Plates', PLATE, ['p0', 'p1', 'p2', 'x0'])],
      suggestions: [sug('s-plate', PLATE, ['p0', 'p1', 'p2']), sug('s-other', PLATE, ['x0', 'x1'])],
    });
    const rows = t.categories[0].rows;
    expect(rows.map((r) => [r.kind, r.keys])).toEqual([
      ['confirmed', ['p0', 'p1', 'p2']],
      ['suggested', ['x0', 'x1']],
    ]);
  });

  it('lists unwired machines as their own row, and skips rows left empty', () => {
    const t = build({
      lines: [line('Plates', PLATE, keys('p', 2))],
      suggestions: [sug('s-plate', PLATE, keys('p', 2))],
      unwired: [sug('u-ingot', INGOT, ['u0'])],
    });
    expect(t.categories.flatMap((c) => c.rows.map((r) => r.kind))).toEqual(['unwired', 'confirmed']);
  });

  it('shows links between confirmed lines with their status, and save links to unconfirmed lines', () => {
    const t = build({
      lines: [line('Ingots', INGOT, keys('i', 2)), line('Plates', PLATE, keys('p', 2))],
      suggestions: [sug('s-ingot', INGOT, keys('i', 2)), sug('s-plate', PLATE, keys('p', 2)), sug('s-ref', REF, keys('r', 1))],
      links: [link('k1', 's-ingot', 's-plate', 'IronIngot'), link('k2', 's-ref', 's-plate', 'AluminumScrap')],
    });
    const rows = Object.fromEntries(t.categories.flatMap((c) => c.rows).map((r) => [r.name, r]));
    expect(rows.Ingots.feeds.map((c) => [c.other, c.status, c.rate])).toEqual([['Plates', 'suggested', 40]]);
    expect(rows.Plates.fedBy.map((c) => [c.other, c.status])).toEqual([
      ['Ingots', 'suggested'],
      ['Aluminum Scrap', 'unconfirmed'],
    ]);
    expect(rows['Aluminum Scrap'].feeds[0].link).toBeNull();
    expect(t.linksToReview).toBe(1);
  });
});

describe('saveLineTable main product', () => {
  it('prefers the product named like the recipe over a by-product made as fast', () => {
    const RUBBER = 'Recipe_Rubber_C';
    CLASS[RUBBER] = 'Build_OilRefinery_C';
    NAME[RUBBER] = 'Rubber';
    OUT[RUBBER] = ['Desc_Rubber_C', 20];
    EXTRA[RUBBER] = { Desc_HeavyOilResidue_C: 20 };
    const t = build({ suggestions: [sug('s-rub', RUBBER, keys('x', 2))] });
    expect(t.categories[0].rows[0].primary).toBe('Desc_Rubber_C');
    // With no product named like the recipe, the fastest one.
    EXTRA[RUBBER] = { Desc_HeavyOilResidue_C: 30 };
    OUT[RUBBER] = ['Desc_Polymer_C', 10];
    expect(build({ suggestions: [sug('s-rub', RUBBER, keys('x', 2))] }).categories[0].rows[0].primary).toBe('Desc_HeavyOilResidue_C');
  });
});
