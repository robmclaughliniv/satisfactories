import { describe, expect, it } from 'vitest';
import type { LineOverrideRow, LineRow, LinkRow, StorageRoleRow } from '@satisfactories/model';
import type { FactoryLine, FactoryLines, FactoryMachineRate } from '@satisfactories/snapshot-store';
import { confirmDefaults, confirmPayload, factoryLineState, lineNotes, lineTotals, matchLines, mergeCandidates, splitProblem, splitPins } from './lineState';

const W = 'w1';
const F = 'f1';

function sug(fp: string, recipe: string, keys: string[], over: Partial<FactoryLine> = {}): FactoryLine {
  return {
    fingerprint: fp,
    recipe_short: recipe,
    recipe_name: recipe.replace('Recipe_', '').replace('_C', ''),
    machine_class: 'Build_ConstructorMk1_C',
    member_keys: [...keys].sort(),
    outside: 0,
    flags: [],
    products: {},
    powerMW: 0,
    input_manifolds: [`in_${fp}`],
    output_manifolds: [`out_${fp}`],
    center: { x: 100, y: 200 },
    ...over,
  };
}

function line(id: string, recipe: string, keys: string[], over: Partial<LineRow> = {}): LineRow {
  return {
    id,
    world_id: W,
    factory_id: F,
    name: id,
    section_label: '',
    recipe_short: recipe,
    member_keys: keys,
    signature: { recipe_short: recipe, input_endpoints: [], output_endpoints: [] },
    status: 'confirmed',
    notes: '',
    ...over,
  };
}

const ov = (id: string, line_id: string, machine_key: string, kind: 'assign' | 'exclude'): LineOverrideRow => ({ id, world_id: W, line_id, machine_key, kind });

function lines(ls: FactoryLine[], extra: Partial<FactoryLines> = {}): FactoryLines {
  return { lines: ls, unwired: [], idle: 0, links: [], storage: [], deriveMs: 0, ms: 0, ...extra } as FactoryLines;
}

const R = 'Recipe_IronPlate_C';
const keys = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i}`);

describe('matchLines', () => {
  it('matches on Jaccard ≥ 0.5 within the recipe', () => {
    const s = sug('s1', R, keys('a', 4));
    expect(matchLines([line('l1', R, keys('a', 2))], [s], new Set(keys('a', 4)))).toEqual({ l1: 's1' });
    expect(matchLines([line('l1', 'Recipe_Other_C', keys('a', 4))], [s], new Set(keys('a', 4)))).toEqual({ l1: null });
  });

  it('matches when the overlap holds half of the survivors even with low Jaccard', () => {
    // line kept 2 machines, both now in a big suggestion of 10: Jaccard 0.2, survivor share 1.0
    const s = sug('s1', R, keys('a', 10));
    expect(matchLines([line('l1', R, ['a0', 'a1', 'gone'])], [s], new Set(keys('a', 10)))).toEqual({ l1: 's1' });
  });

  it('is one-to-one: the higher Jaccard wins, the other line gets nothing', () => {
    const s = sug('s1', R, keys('a', 4));
    const m = matchLines([line('l1', R, keys('a', 4)), line('l2', R, ['a0', 'a1'])], [s], new Set(keys('a', 4)));
    expect(m).toEqual({ l1: 's1', l2: null });
  });

  it('breaks ties by fingerprint', () => {
    const m = matchLines([line('l1', R, ['a0', 'b0'])], [sug('s2', R, ['b0']), sug('s1', R, ['a0'])], new Set(['a0', 'b0']));
    expect(m.l1).toBe('s1');
  });
});

describe('factoryLineState', () => {
  const base = {
    factoryId: F,
    factoryMembers: [...keys('a', 4), ...keys('b', 3), 'st0'],
    overrides: [] as LineOverrideRow[],
    links: [] as LinkRow[],
    storageRoles: [] as StorageRoleRow[],
  };

  it('splits lines into confirmed, archived and open suggestions', () => {
    const st = factoryLineState({
      ...base,
      lines: [line('l1', R, keys('a', 4)), line('l2', 'Recipe_Screw_C', keys('b', 3), { status: 'archived' }), line('other', R, ['x'], { factory_id: 'f2' })],
      suggestions: lines([sug('s1', R, keys('a', 4)), sug('s2', 'Recipe_Screw_C', keys('b', 3)), sug('s3', 'Recipe_Rod_C', ['c0'])]),
    });
    expect(st.confirmed.map((v) => v.line.id)).toEqual(['l1']);
    expect(st.archived.map((v) => v.line.id)).toEqual(['l2']);
    // archived lines still hold their suggestion, so it isn't offered again
    expect(st.open.map((s) => s.fingerprint)).toEqual(['s3']);
    expect(st.heldBy.s2.line.id).toBe('l2');
  });

  it('current members = matched suggestion + assign − exclude', () => {
    const st = factoryLineState({
      ...base,
      lines: [line('l1', R, keys('a', 4))],
      overrides: [ov('o1', 'l1', 'b0', 'assign'), ov('o2', 'l1', 'a3', 'exclude'), ov('o3', 'lx', 'a2', 'exclude')],
      suggestions: lines([sug('s1', R, keys('a', 4))]),
    });
    expect(st.confirmed[0].current).toEqual(['a0', 'a1', 'a2', 'b0']);
    expect(st.confirmed[0].assigned).toEqual(['b0']);
    expect(st.confirmed[0].excluded).toEqual(['a3']);
  });

  it('a line with no match keeps only its assigned machines', () => {
    const st = factoryLineState({ ...base, lines: [line('l1', R, ['gone'])], overrides: [ov('o1', 'l1', 'b0', 'assign')], suggestions: lines([]) });
    expect(st.confirmed[0].matched).toBeNull();
    expect(st.confirmed[0].current).toEqual(['b0']);
    expect(st.confirmed[0].center).toBeNull();
  });

  it('uses the reconciled result when given', () => {
    const st = factoryLineState({
      ...base,
      lines: [line('l1', R, keys('a', 4))],
      suggestions: lines([sug('s1', R, keys('a', 4))]),
      reconciled: { lineMatches: { l1: null }, currentLineMembers: { l1: ['zz'] } },
    });
    expect(st.confirmed[0].matched).toBeNull();
    expect(st.confirmed[0].current).toEqual(['zz']);
    expect(st.open.map((s) => s.fingerprint)).toEqual(['s1']);
  });

  it('lists links between confirmed lines with their row status', () => {
    const k = (fp: string, from: string, to: string, item: string) => ({ fingerprint: fp, from_line: from, to_line: to, item_short: item, medium: 'belt' as const, source_rate: 30, demand_rate: 30 });
    const row: LinkRow = { id: 'k1row', world_id: W, from: { kind: 'line', id: 'l1' }, to: { kind: 'line', id: 'l2' }, item_short: 'IronPlate', medium: 'belt', via_vehicle_key: null, rate_override: null, status: 'rejected' };
    const kept: LinkRow = { ...row, id: 'k9row', item_short: 'OldItem', status: 'confirmed' };
    const st = factoryLineState({
      ...base,
      lines: [line('l1', R, keys('a', 4)), line('l2', 'Recipe_Screw_C', keys('b', 3)), line('l3', 'Recipe_Rod_C', ['c0'], { status: 'archived' })],
      links: [row, kept],
      suggestions: lines([sug('s1', R, keys('a', 4)), sug('s2', 'Recipe_Screw_C', keys('b', 3)), sug('s3', 'Recipe_Rod_C', ['c0'])], {
        links: [k('k1', 's1', 's2', 'IronPlate'), k('k2', 's2', 's1', 'Screw'), k('k3', 's1', 's3', 'IronPlate'), { ...k('k4', 's1', 's2', 'Water'), medium: 'mixed' }],
      }),
    });
    expect(st.links.map((l) => [l.key, l.status, l.link_id])).toEqual([
      ['k2', 'suggested', null],
      ['k9row', 'confirmed', 'k9row'],
      ['k1', 'rejected', 'k1row'],
    ]);
  });

  it('attaches storage roles and the lines on each side', () => {
    const st = factoryLineState({
      ...base,
      lines: [line('l1', R, keys('a', 4))],
      storageRoles: [{ id: 'r1', world_id: W, machine_key: 'st0', role: 'endpoint' }],
      suggestions: lines([sug('s1', R, keys('a', 4))], {
        storage: [{ key: 'st0', class_short: 'Build_StorageContainerMk1_C', center: { x: 0, y: 0 }, from_lines: ['s1'], to_lines: ['s9'] }],
      }),
    });
    expect(st.storage[0].role).toBe('endpoint');
    expect(st.storage[0].fromLines.map((v) => v.line.id)).toEqual(['l1']);
    expect(st.storage[0].toLines).toEqual([]);
  });
});

describe('helpers', () => {
  it('merge candidates are confirmed lines of the same recipe', () => {
    const st = factoryLineState({
      factoryId: F,
      factoryMembers: [],
      lines: [line('l1', R, []), line('l2', R, []), line('l3', 'Recipe_Screw_C', []), line('l4', R, [], { status: 'archived' })],
      overrides: [],
      links: [],
      storageRoles: [],
      suggestions: null,
    });
    expect(mergeCandidates(st, st.confirmed.find((v) => v.line.id === 'l1')!.line).map((v) => v.line.id)).toEqual(['l2']);
  });

  it('split needs two non-empty, disjoint parts of the line', () => {
    expect(splitProblem(['a', 'b', 'c'], ['a'], [])).toMatch(/each part/);
    expect(splitProblem(['a', 'b', 'c'], ['a', 'b'], ['b'])).toMatch(/both/);
    expect(splitProblem(['a', 'b'], ['a'], ['z'])).toMatch(/not in this line/);
    expect(splitProblem(['a', 'b', 'c'], ['a'], ['b', 'c'])).toBeNull();
  });

  it('confirm defaults to the recipe display name and carries the manifolds', () => {
    const s = sug('s1', R, ['a1', 'a0']);
    expect(confirmDefaults(s)).toEqual({ name: 'IronPlate', section_label: 'IronPlate' });
    expect(confirmPayload(F, s, '  ', ' Smelting ')).toEqual({
      factory_id: F,
      suggestion_fingerprint: 's1',
      name: 'IronPlate',
      section_label: 'Smelting',
      member_keys: ['a0', 'a1'],
      signature: { recipe_short: R, input_endpoints: ['in_s1'], output_endpoints: ['out_s1'] },
    });
  });
});

describe('splitPins', () => {
  it('keeps each part of a split inside one manifold on its own machines', () => {
    const pins = splitPins('A', ['a0', 'a1', 'a2'], 'B', ['a3']).map((p, i) => ov(`p${i}`, p.line_id, p.machine_key, p.kind));
    const st = factoryLineState({
      factoryId: F,
      factoryMembers: keys('a', 4),
      overrides: pins,
      links: [],
      storageRoles: [],
      lines: [line('A', R, ['a0', 'a1', 'a2']), line('B', R, ['a3'])],
      suggestions: lines([sug('s1', R, keys('a', 4))]),
    });
    const cur = Object.fromEntries(st.confirmed.map((v) => [v.line.id, v.current]));
    expect(cur).toEqual({ A: ['a0', 'a1', 'a2'], B: ['a3'] });
    // the matched part says where the rest went; the other part was picked by hand. Neither
    // claims machines were "removed".
    const notes = Object.fromEntries(st.confirmed.map((v) => [v.line.id, lineNotes(v).map((n) => n.text)]));
    expect(notes).toEqual({ A: ['1 on B'], B: ['picked by hand'] });
  });
});

describe('line notes and totals', () => {
  const rate = (key: string, clock = 1, out = 360): FactoryMachineRate => ({
    key,
    class_short: 'Build_OilRefinery_C',
    recipe_short: R,
    products: { Desc_AluminumScrap_C: out * clock },
    ingredients: { Desc_AluminaSolution_C: 240 * clock },
    powerMW: 30 * clock,
    clock,
    boost: 1,
  });

  it('a merged line counts the machines it gained, a machine pinned elsewhere leaves it', () => {
    const st = factoryLineState({
      factoryId: F,
      factoryMembers: [...keys('a', 4), ...keys('b', 2)],
      overrides: [...['a0', 'a1', 'a2', 'b0', 'b1'].map((k, i) => ov(`k${i}`, 'K', k, 'assign')), ov('x', 'O', 'a3', 'assign')],
      links: [],
      storageRoles: [],
      lines: [line('K', R, ['a0', 'a1', 'a2', 'b0', 'b1']), line('O', R, ['a3'])],
      suggestions: lines([sug('s1', R, keys('a', 4)), sug('s2', R, keys('b', 2))]),
    });
    const k = st.confirmed.find((v) => v.line.id === 'K')!;
    expect(k.current).toEqual(['a0', 'a1', 'a2', 'b0', 'b1']);
    expect(lineNotes(k).map((n) => n.text)).toEqual(['+2 added by hand', '1 on O']);
  });

  it('an empty line says so instead of a count of edits', () => {
    const st = factoryLineState({
      factoryId: F,
      factoryMembers: keys('a', 2),
      overrides: [],
      links: [],
      storageRoles: [],
      lines: [line('L', R, ['gone'])],
      suggestions: lines([]),
    });
    expect(lineNotes(st.confirmed[0])).toEqual([{ text: 'not found in this save', tone: 'warn' }]);
  });

  it('totals add up over the line’s own machines', () => {
    const rates = { a0: rate('a0'), a1: rate('a1'), a2: rate('a2', 0.5) };
    const t = lineTotals(['a0', 'a1', 'a2', 'nope'], rates);
    expect(t.products).toEqual([['Desc_AluminumScrap_C', 900]]);
    expect(t.ingredients).toEqual([['Desc_AluminaSolution_C', 600]]);
    expect(t.powerMW).toBe(75);
    expect(t.unknown).toBe(1);
    expect(t.clocks).toEqual([
      [1, 2],
      [0.5, 1],
    ]);
    // a split's parts add back up to the whole
    const a = lineTotals(['a0', 'a1'], rates);
    const b = lineTotals(['a2'], rates);
    expect(a.products[0][1] + b.products[0][1]).toBe(900);
  });
});
