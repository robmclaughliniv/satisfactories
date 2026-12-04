import { describe, expect, it } from 'vitest';
import type { ReconcileDecisionsSlice } from '@satisfactories/model';
import { dataset } from '@satisfactories/reference';
import { deriveFromView } from './derive';
import { diffSnapshots, factoryChangeSummaries } from './diff';
import { worldMembership } from './membership';
import {
  auditFingerprint,
  clusters,
  MATCH_JACCARD,
  MATCH_SURVIVOR_SHARE,
  reconcile,
  SPLIT_SHARE,
  UNASSIGNED_CLUSTER_CM,
} from './reconcile';
import { snapshotViewFromRows } from './view';
import { SnapBuilder } from './test/builder';

const CTOR = 'Build_ConstructorMk1_C';
const key = (name: string, cls = CTOR) => `Persistent_Level:PersistentLevel.${cls}_${name}`;
const keys = (...names: string[]) => names.map((n) => key(n)).sort();

/** A splitter bus → named Constructors → merger collector. Machine keys come from the names, so
 * two builds with the same names share keys (a re-import). Returns the feed and output belts. */
function group(s: SnapBuilder, names: string[], opts: { recipe?: string; x?: number; y?: number } = {}) {
  const recipe = opts.recipe ?? 'Recipe_IronPlate_C';
  const feed = s.belt();
  const out = s.belt();
  let prevSplit: string | null = null;
  let prevMerge: string | null = null;
  names.forEach((name, i) => {
    const sp = s.splitter();
    const mg = s.merger();
    if (prevSplit) s.beltBetween(prevSplit, 'Output1', sp, 'Input1');
    else s.link(feed, 'ConveyorAny1', sp, 'Input1');
    const m = s.constructor_(recipe, { name, x: (opts.x ?? 0) + i * 100, y: opts.y ?? 0 });
    s.beltBetween(sp, 'Output2', m, 'Input0');
    s.beltBetween(m, 'Output0', mg, 'Input2');
    if (prevMerge) s.beltBetween(prevMerge, 'Output1', mg, 'Input1');
    prevSplit = sp;
    prevMerge = mg;
  });
  s.link(prevMerge!, 'Output1', out, 'ConveyorAny0');
  return { feed, out };
}

const BIG = 100_000;
const square = (c = 0, r = BIG) => [
  { x: c - r, y: -r },
  { x: c + r, y: -r },
  { x: c + r, y: r },
  { x: c - r, y: r },
];

function slice(over: Partial<ReconcileDecisionsSlice> = {}): ReconcileDecisionsSlice {
  return {
    world_id: 'w1',
    factories: [{ id: 'f1', polygon: square(), include: [], exclude: [] }],
    lines: [],
    line_overrides: [],
    links: [],
    storage_roles: [],
    dismissals: [],
    ...over,
  };
}

const line = (id: string, member_keys: string[], over: Partial<ReconcileDecisionsSlice['lines'][number]> = {}) => ({
  id,
  factory_id: 'f1',
  name: `Line ${id}`,
  recipe_short: 'Recipe_IronPlate_C',
  member_keys,
  status: 'confirmed' as const,
  ...over,
});

function run(s: SnapBuilder, decisions: ReconcileDecisionsSlice) {
  const view = snapshotViewFromRows(s.tables());
  return reconcile({ ...decisions, view, reference: dataset });
}

const types = (r: ReturnType<typeof reconcile>) => r.auditItems.map((i) => i.type);

describe('reconcile constants', () => {
  it('match the approved handoff values', () => {
    expect(MATCH_JACCARD).toBe(0.5);
    expect(MATCH_SURVIVOR_SHARE).toBe(0.5);
    expect(SPLIT_SHARE).toBe(0.25);
    expect(UNASSIGNED_CLUSTER_CM).toBe(6400);
  });
});

describe('reconcile: lines against a re-import', () => {
  const five = ['a1', 'a2', 'a3', 'a4', 'a5'];

  it('delete 2 of 5: still matched, current members are the 3 left', () => {
    const after = new SnapBuilder();
    group(after, ['a1', 'a2', 'a3']);
    const r = run(after, slice({ lines: [line('L1', keys(...five))] }));
    expect(r.lineMatches.L1).not.toBeNull();
    expect(r.currentLineMembers.L1).toEqual(keys('a1', 'a2', 'a3'));
    expect(types(r)).toEqual([]);
  });

  it('add 2 on the same manifold: auto-joined', () => {
    const after = new SnapBuilder();
    group(after, [...five, 'a6', 'a7']);
    const r = run(after, slice({ lines: [line('L1', keys(...five))] }));
    expect(r.lineMatches.L1).not.toBeNull();
    expect(r.currentLineMembers.L1).toEqual(keys(...five, 'a6', 'a7'));
    expect(types(r)).toEqual([]);
  });

  it('a line that grew a lot still matches by survivor share (Jaccard below 0.5)', () => {
    const after = new SnapBuilder();
    group(after, ['a1', 'a2', 'n1', 'n2', 'n3', 'n4', 'n5']);
    // overlap 2, union 7 → Jaccard 0.29; overlap is 100% of the 2 survivors → match
    const r = run(after, slice({ lines: [line('L1', keys('a1', 'a2'))] }));
    expect(r.lineMatches.L1).not.toBeNull();
    expect(r.currentLineMembers.L1).toHaveLength(7);
  });

  it('split one manifold into two: line_split, matched to one part, no line_unmatched', () => {
    const after = new SnapBuilder();
    group(after, ['a1', 'a2', 'a3']);
    group(after, ['a4', 'a5', 'a6']);
    const r = run(after, slice({ lines: [line('L1', keys('a1', 'a2', 'a3', 'a4', 'a5', 'a6'))] }));
    expect(types(r)).toEqual(['line_split']);
    const item = r.auditItems[0];
    expect(item.factory_id).toBe('f1');
    expect(item.detail?.kind).toBe('line_split');
    if (item.detail?.kind === 'line_split') {
      expect(item.detail.parts.map((p) => p.member_keys)).toEqual(
        expect.arrayContaining([keys('a1', 'a2', 'a3'), keys('a4', 'a5', 'a6')]),
      );
    }
    expect(r.lineMatches.L1).not.toBeNull();
    expect(r.currentLineMembers.L1).toHaveLength(3);
  });

  it('a small leftover part (under SPLIT_SHARE) is not a split', () => {
    const after = new SnapBuilder();
    group(after, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']);
    group(after, ['a8']); // 1 of 8 = 12.5% < 25%
    const r = run(after, slice({ lines: [line('L1', keys('a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'))] }));
    expect(types(r)).toEqual(['line_unmatched']);
  });

  it('join two manifolds: lines_merged; one line keeps the suggestion', () => {
    const after = new SnapBuilder();
    group(after, ['a1', 'a2', 'a3', 'b1', 'b2', 'b3']);
    const r = run(after, slice({ lines: [line('L1', keys('a1', 'a2', 'a3')), line('L2', keys('b1', 'b2', 'b3'))] }));
    expect(types(r)).toEqual(['lines_merged']);
    const item = r.auditItems[0];
    if (item.detail?.kind !== 'lines_merged') throw new Error('detail');
    expect(item.detail.line_ids).toEqual(['L1', 'L2']);
    // tie on Jaccard (0.5 each) → the lower line id wins (fingerprints are the same suggestion)
    expect(r.lineMatches.L1).not.toBeNull();
    expect(r.lineMatches.L2).toBeNull();
    expect(r.currentLineMembers.L2).toEqual([]);
  });

  it('many small lines now in one big group: one lines_merged naming the count', () => {
    const after = new SnapBuilder();
    group(after, ['a1', 'a2', 'b1', 'b2', 'c1', 'c2', 'd1', 'd2', 'e1', 'e2']);
    const r = run(
      after,
      slice({
        lines: ['a', 'b', 'c', 'd', 'e'].map((n) => line(n.toUpperCase(), keys(`${n}1`, `${n}2`), { name: 'Iron Plate' })),
      }),
    );
    expect(types(r)).toEqual(['lines_merged']);
    expect(r.auditItems[0].message).toBe('5 Iron Plate lines now run as one line (10 machines)');
  });

  it('a split done by hand (each part pinned) raises nothing and each part keeps its own machines', () => {
    const after = new SnapBuilder();
    group(after, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']);
    const A = keys('a1', 'a2', 'a3');
    const B = keys('a4', 'a5', 'a6');
    const pins = (id: string, mine: string[], theirs: string[]) => [
      ...mine.map((k) => ({ machine_key: k, line_id: id, kind: 'assign' as const })),
      ...theirs.map((k) => ({ machine_key: k, line_id: id, kind: 'exclude' as const })),
    ];
    const r = run(after, slice({ lines: [line('LA', A), line('LB', B)], line_overrides: [...pins('LA', A, B), ...pins('LB', B, A)] }));
    expect(types(r)).toEqual([]);
    expect(r.currentLineMembers.LA).toEqual(A);
    expect(r.currentLineMembers.LB).toEqual(B);
  });

  it('a merge done by hand (keeper pinned) raises no split and no new line', () => {
    const after = new SnapBuilder();
    group(after, ['a1', 'a2', 'a3']);
    group(after, ['b1', 'b2', 'b3']);
    const all = keys('a1', 'a2', 'a3', 'b1', 'b2', 'b3');
    const r = run(
      after,
      slice({ lines: [line('L1', all)], line_overrides: all.map((k) => ({ machine_key: k, line_id: 'L1', kind: 'assign' as const })) }),
    );
    expect(types(r)).toEqual([]);
    expect(r.currentLineMembers.L1).toEqual(all);
  });

  it('a machine pinned to another line leaves this line, even though its suggestion holds it', () => {
    const after = new SnapBuilder();
    group(after, ['a1', 'a2', 'a3', 'a4']);
    const r = run(
      after,
      slice({
        lines: [line('L1', keys('a1', 'a2', 'a3', 'a4')), line('L2', [key('a4')])],
        line_overrides: [{ machine_key: key('a4'), line_id: 'L2', kind: 'assign' }],
      }),
    );
    expect(r.currentLineMembers.L1).toEqual(keys('a1', 'a2', 'a3'));
    expect(r.currentLineMembers.L2).toEqual([key('a4')]);
  });

  it('delete all: line_empty', () => {
    const after = new SnapBuilder();
    group(after, ['z1'], { x: 500_000 }); // something else, outside the factory
    const r = run(after, slice({ lines: [line('L1', keys(...five))] }));
    expect(types(r)).toContain('line_empty');
    expect(r.lineMatches.L1).toBeNull();
    expect(r.currentLineMembers.L1).toEqual([]);
  });

  it('a new group: line_unmatched with the same-recipe lines listed', () => {
    const after = new SnapBuilder();
    group(after, five);
    group(after, ['c1', 'c2']);
    const r = run(after, slice({ lines: [line('L1', keys(...five))] }));
    expect(types(r)).toEqual(['line_unmatched']);
    const d = r.auditItems[0].detail;
    if (d?.kind !== 'suggestion') throw new Error('detail');
    expect(d.member_keys).toEqual(keys('c1', 'c2'));
    expect(d.same_recipe_line_ids).toEqual(['L1']);
  });

  it('a different recipe never matches', () => {
    const after = new SnapBuilder();
    group(after, five, { recipe: 'Recipe_IronRod_C' });
    const r = run(after, slice({ lines: [line('L1', keys(...five))] }));
    expect(r.lineMatches.L1).toBeNull();
    expect(types(r)).toEqual(['line_unmatched']);
  });

  it('matching is per factory: a group in another factory does not match', () => {
    const after = new SnapBuilder();
    group(after, five, { x: 300_000 });
    const r = run(
      after,
      slice({
        factories: [
          { id: 'f1', polygon: square(), include: [], exclude: [] },
          { id: 'f2', polygon: square(300_000, 10_000), include: [], exclude: [] },
        ],
        lines: [line('L1', keys(...five))],
      }),
    );
    expect(r.lineMatches.L1).toBeNull();
    expect(types(r)).toEqual(['line_empty', 'line_unmatched']);
    expect(r.auditItems[1].factory_id).toBe('f2');
  });

  it('an override key deleted: orphaned_override (line and factory overrides, grouped)', () => {
    const after = new SnapBuilder();
    group(after, five);
    const r = run(
      after,
      slice({
        factories: [{ id: 'f1', polygon: square(), include: [key('gone1')], exclude: [key('gone2')] }],
        lines: [line('L1', keys(...five))],
        line_overrides: [
          { machine_key: key('gone3'), line_id: 'L1', kind: 'assign' },
          { machine_key: key('gone4'), line_id: 'L1', kind: 'exclude' },
        ],
      }),
    );
    expect(types(r)).toEqual(['orphaned_override', 'orphaned_override']);
    const scopes = r.auditItems.map((i) => (i.detail?.kind === 'overrides' ? [i.detail.scope, i.detail.machine_keys.length] : null));
    expect(scopes).toEqual(expect.arrayContaining([['membership', 2], ['line', 2]]));
    expect(r.currentLineMembers.L1).toEqual(keys(...five)); // the missing assign is not a member
  });

  it('assign and exclude overrides shape the current members', () => {
    const after = new SnapBuilder();
    group(after, five);
    group(after, ['x1'], { recipe: 'Recipe_IronRod_C' });
    const r = run(
      after,
      slice({
        lines: [line('L1', keys(...five))],
        line_overrides: [
          { machine_key: key('x1'), line_id: 'L1', kind: 'assign' },
          { machine_key: key('a5'), line_id: 'L1', kind: 'exclude' },
        ],
      }),
    );
    expect(r.currentLineMembers.L1).toEqual(keys('a1', 'a2', 'a3', 'a4', 'x1'));
  });

  it('a moved machine (same key): changed in the diff, stays matched', () => {
    const before = new SnapBuilder();
    group(before, five);
    const after = new SnapBuilder();
    group(after, five, { x: 500 }); // every machine 5 m east
    const prev = snapshotViewFromRows(before.tables());
    const curr = snapshotViewFromRows(after.tables());
    const diff = diffSnapshots(prev, curr);
    const moved = diff.changed.filter((c) => c.class_short === CTOR);
    expect(moved).toHaveLength(5);
    expect(moved.every((c) => c.fields.includes('transform'))).toBe(true);
    const r = reconcile({ ...slice({ lines: [line('L1', keys(...five))] }), view: curr, reference: dataset });
    expect(r.currentLineMembers.L1).toEqual(keys(...five));
    expect(types(r)).toEqual([]);
  });

  it('an archived line takes its suggestion but gets no audits', () => {
    const after = new SnapBuilder();
    group(after, ['a1', 'a2', 'a3']);
    group(after, ['a4', 'a5', 'a6']);
    const r = run(after, slice({ lines: [line('L1', keys('a1', 'a2', 'a3', 'a4', 'a5', 'a6'), { status: 'archived' })] }));
    expect(r.lineMatches.L1).not.toBeNull();
    expect(types(r)).toEqual(['line_unmatched']); // the other half is new; no line_split for an archived line
  });

  it('one-to-one: two lines on one suggestion → the higher Jaccard wins', () => {
    const after = new SnapBuilder();
    group(after, five);
    const r = run(after, slice({ lines: [line('L1', keys('a1', 'a2')), line('L2', keys('a1', 'a2', 'a3', 'a4'))] }));
    expect(r.lineMatches.L2).not.toBeNull();
    expect(r.lineMatches.L1).toBeNull();
  });
});

describe('reconcile: fingerprints and dismissals', () => {
  function scenario(extra: string[] = [], far = false) {
    const s = new SnapBuilder();
    group(s, ['a1', 'a2', 'a3']);
    group(s, ['c1', 'c2', ...extra]);
    if (far) group(s, ['far1'], { recipe: 'Recipe_IronRod_C', x: 900_000 });
    return s;
  }
  const decisions = (dismissals: string[] = []) => slice({ lines: [line('L1', keys('a1', 'a2', 'a3'))], dismissals });

  it('the same situation gives the same fingerprint, even with unrelated changes elsewhere', () => {
    const a = run(scenario(), decisions());
    const b = run(scenario([], true), decisions());
    const ua = a.auditItems.filter((i) => i.type === 'line_unmatched');
    const ub = b.auditItems.filter((i) => i.type === 'line_unmatched');
    expect(ua).toHaveLength(1);
    expect(ub[0].fingerprint).toBe(ua[0].fingerprint);
    expect(ua[0].fingerprint).toBe(auditFingerprint('line_unmatched', 'f1', ['Recipe_IronPlate_C', ...keys('c1', 'c2')]));
  });

  it('a dismissal hides the item; a changed situation gives a new fingerprint', () => {
    const first = run(scenario(), decisions());
    const fp = first.auditItems[0].fingerprint;
    const hidden = run(scenario(), decisions([fp]));
    expect(hidden.auditItems).toEqual([]);
    expect(hidden.stats.dismissed).toBe(1);
    const changed = run(scenario(['c3']), decisions([fp]));
    expect(changed.auditItems).toHaveLength(1);
    expect(changed.auditItems[0].fingerprint).not.toBe(fp);
  });

  it('refs are sorted and fingerprints are order independent', () => {
    expect(auditFingerprint('line_empty', 'f', ['b', 'a'])).toBe(auditFingerprint('line_empty', 'f', ['a', 'b']));
    expect(auditFingerprint('line_empty', 'f', ['a'])).not.toBe(auditFingerprint('line_empty', 'g', ['a']));
  });

  it('is deterministic', () => {
    expect(run(scenario(), decisions()).auditItems).toEqual(run(scenario(), decisions()).auditItems);
  });
});

describe('reconcile: machine audits', () => {
  it('unassigned machines outside factories: one item per suggested line, never per machine', () => {
    const s = new SnapBuilder();
    group(s, ['o1', 'o2', 'o3'], { x: 500_000 });
    const r = run(s, slice());
    expect(types(r)).toEqual(['unassigned_machine']);
    expect(r.auditItems[0].factory_id).toBeUndefined();
    const d = r.auditItems[0].detail;
    if (d?.kind !== 'machines') throw new Error('detail');
    expect(d.member_keys).toHaveLength(3);
    expect(d.recipe_short).toBe('Recipe_IronPlate_C');
  });

  it('loose machines outside factories cluster by 64 m', () => {
    const s = new SnapBuilder();
    s.constructor_('Recipe_IronPlate_C', { name: 'u1', x: 500_000 });
    s.constructor_('Recipe_IronRod_C', { name: 'u2', x: 503_000 });
    s.constructor_('Recipe_IronRod_C', { name: 'u3', x: 508_000 }); // 50 m from u2: chained
    s.constructor_('Recipe_IronRod_C', { name: 'u4', x: 700_000 }); // far
    const r = run(s, slice());
    // all four are unwired single-machine suggestions → loose
    const items = r.auditItems.filter((i) => i.type === 'unassigned_machine');
    expect(items.map((i) => (i.detail?.kind === 'machines' ? i.detail.member_keys.length : 0)).sort()).toEqual([1, 3]);
  });

  it('unwired machines inside a factory: one item per recipe', () => {
    const s = new SnapBuilder();
    s.constructor_('Recipe_IronPlate_C', { name: 'w1' });
    s.constructor_('Recipe_IronPlate_C', { name: 'w2' });
    s.constructor_('Recipe_IronRod_C', { name: 'w3' });
    const r = run(s, slice());
    expect(types(r)).toEqual(['unwired_machine', 'unwired_machine']);
  });

  it('clusters() is single linkage and deterministic', () => {
    const pts = [
      { key: 'c', x: 0, y: 0 },
      { key: 'a', x: 6000, y: 0 },
      { key: 'b', x: 12_000, y: 0 },
      { key: 'd', x: 30_000, y: 0 },
    ];
    expect(clusters(pts, 6400)).toEqual([['a', 'b', 'c'], ['d']]);
  });
});

describe('reconcile: storage and links', () => {
  it('storage between two lines with no role: ambiguous_storage; a role clears it', () => {
    const s = new SnapBuilder();
    const a = group(s, ['r1', 'r2'], { recipe: 'Recipe_IronRod_C' });
    const box = s.storage();
    const b = group(s, ['s1', 's2'], { recipe: 'Recipe_Screw_C' });
    s.link(a.out, 'ConveyorAny1', box, 'Input0');
    s.link(box, 'Output0', b.feed, 'ConveyorAny0');
    const open = run(s, slice());
    expect(types(open)).toContain('ambiguous_storage');
    const boxKey = open.auditItems.find((i) => i.type === 'ambiguous_storage')!.refs[0];
    const set = run(s, slice({ storage_roles: [{ machine_key: boxKey, role: 'pass_through' }] }));
    expect(types(set)).not.toContain('ambiguous_storage');
  });

  function linked() {
    const s = new SnapBuilder();
    const a = group(s, ['r1', 'r2'], { recipe: 'Recipe_IronRod_C' });
    const b = group(s, ['s1', 's2'], { recipe: 'Recipe_Screw_C' });
    s.link(a.out, 'ConveyorAny1', b.feed, 'ConveyorAny0');
    return s;
  }
  const rods = line('LR', keys('r1', 'r2'), { recipe_short: 'Recipe_IronRod_C', name: 'Rods' });
  const screws = line('LS', keys('s1', 's2'), { recipe_short: 'Recipe_Screw_C', name: 'Screws' });

  it('a belt between two confirmed lines with no link row: link_unconfirmed', () => {
    const r = run(linked(), slice({ lines: [rods, screws] }));
    expect(types(r)).toEqual(['link_unconfirmed']);
    const d = r.auditItems[0].detail;
    if (d?.kind !== 'link') throw new Error('detail');
    expect([d.from_line_id, d.to_line_id, d.item_short, d.medium]).toEqual(['LR', 'LS', 'Desc_IronRod_C', 'belt']);
  });

  it('a confirmed or rejected link row clears link_unconfirmed', () => {
    for (const status of ['confirmed', 'rejected'] as const) {
      const r = run(
        linked(),
        slice({
          lines: [rods, screws],
          links: [{ id: 'k1', from: { kind: 'line', id: 'LR' }, to: { kind: 'line', id: 'LS' }, item_short: 'Desc_IronRod_C', medium: 'belt', status }],
        }),
      );
      expect(types(r)).toEqual([]);
    }
  });

  it('a confirmed link whose line is gone, archived or empty: link_orphaned', () => {
    const link = { id: 'k1', from: { kind: 'line' as const, id: 'LR' }, to: { kind: 'line' as const, id: 'LS' }, item_short: 'Desc_IronRod_C', medium: 'belt' as const, status: 'confirmed' as const };
    const missing = run(linked(), slice({ lines: [rods], links: [link] }));
    expect(missing.auditItems.find((i) => i.type === 'link_orphaned')?.detail).toMatchObject({ reason: 'line_missing' });
    const archived = run(linked(), slice({ lines: [rods, { ...screws, status: 'archived' }], links: [link] }));
    expect(archived.auditItems.find((i) => i.type === 'link_orphaned')?.detail).toMatchObject({ reason: 'line_archived' });
    const empty = run(linked(), slice({ lines: [rods, { ...screws, member_keys: keys('gone') }], links: [link] }));
    expect(empty.auditItems.find((i) => i.type === 'link_orphaned')?.detail).toMatchObject({ reason: 'line_empty' });
  });

  it('vehicle links are out of Phase 3 scope: never link_orphaned, never shown as a belt', () => {
    for (const medium of ['train', 'truck', 'drone'] as const) {
      const link = { id: 'k1', from: { kind: 'line' as const, id: 'LR' }, to: { kind: 'line' as const, id: 'LS' }, item_short: 'Desc_IronRod_C', medium, status: 'confirmed' as const };
      const r = run(linked(), slice({ lines: [rods], links: [link] }));
      expect(types(r)).not.toContain('link_orphaned');
    }
  });
});

describe('diff and change summaries', () => {
  it('added, removed, changed recipe/clock/boost; moves under 1 m are not changes', () => {
    const before = new SnapBuilder();
    before.constructor_('Recipe_IronPlate_C', { name: 'k1' });
    before.constructor_('Recipe_IronPlate_C', { name: 'k2' });
    before.constructor_('Recipe_IronPlate_C', { name: 'k3', clock: 1 });
    before.constructor_('Recipe_IronPlate_C', { name: 'k4' });
    before.constructor_('Recipe_IronPlate_C', { name: 'k5' });
    const after = new SnapBuilder();
    after.constructor_('Recipe_IronRod_C', { name: 'k1' });
    after.constructor_('Recipe_IronPlate_C', { name: 'k2', x: 99 }); // 0.99 m
    after.constructor_('Recipe_IronPlate_C', { name: 'k3', clock: 0.5 });
    after.constructor_('Recipe_IronPlate_C', { name: 'k4', boost: 2 });
    after.constructor_('Recipe_IronPlate_C', { name: 'k6' });
    const d = diffSnapshots(snapshotViewFromRows(before.tables()), snapshotViewFromRows(after.tables()), { previous: 'p', current: 'c' });
    expect(d.added.map((b) => b.key)).toEqual(keys('k6'));
    expect(d.removed.map((b) => b.key)).toEqual(keys('k5'));
    expect(d.changed.map((c) => [c.key, c.fields])).toEqual([
      [key('k1'), ['recipe']],
      [key('k3'), ['clock']],
      [key('k4'), ['boost']],
    ]);
    expect(d.unchanged).toBe(1);
    expect([d.previous_snapshot_id, d.current_snapshot_id]).toEqual(['p', 'c']);
  });

  it('a first import has everything added', () => {
    const s = new SnapBuilder();
    group(s, ['a1']);
    const d = diffSnapshots(null, snapshotViewFromRows(s.tables()));
    expect(d.removed).toEqual([]);
    expect(d.added.length).toBeGreaterThan(1);
  });

  it('per-factory summary counts classes and line rate deltas', () => {
    const before = new SnapBuilder();
    group(before, ['a1', 'a2', 'a3', 'a4']);
    const after = new SnapBuilder();
    group(after, ['a1', 'a2']);
    after.add('Build_AssemblerMk1_C', 'production', { recipe: 'Recipe_IronPlateReinforced_C', name: 'asm1' });
    const prev = snapshotViewFromRows(before.tables());
    const curr = snapshotViewFromRows(after.tables());
    const f = slice().factories;
    const prevM = worldMembership(prev, f);
    const currM = worldMembership(curr, f);
    const d = diffSnapshots(prev, curr);
    const r = reconcile({ ...slice({ lines: [line('L1', keys('a1', 'a2', 'a3', 'a4'))] }), view: curr, reference: dataset });
    const [summary] = factoryChangeSummaries({
      diff: d,
      prev: { view: prev, membership: prevM.members },
      curr: { view: curr, membership: currM.members },
      reference: dataset,
      lines: [{ id: 'L1', factory_id: 'f1', name: 'Plates', prevMembers: keys('a1', 'a2', 'a3', 'a4'), currMembers: r.currentLineMembers.L1 }],
    });
    expect(summary.factory_id).toBe('f1');
    expect(summary.removed).toEqual({ [CTOR]: 2 });
    expect(summary.added).toEqual({ Build_AssemblerMk1_C: 1 });
    expect(summary.unchanged).toBe(false);
    const plate = summary.line_rates[0].rates.find((x) => x.item_short === 'Desc_IronPlate_C')!;
    expect(plate.after).toBeCloseTo(plate.before / 2);
    expect(summary.item_rates.some((x) => x.item_short === 'Desc_IronPlateReinforced_C')).toBe(true);
  });

  it('an untouched factory is unchanged', () => {
    const s = new SnapBuilder();
    group(s, ['a1', 'a2']);
    const v = snapshotViewFromRows(s.tables());
    const m = worldMembership(v, slice().factories);
    const [summary] = factoryChangeSummaries({
      diff: diffSnapshots(v, v),
      prev: { view: v, membership: m.members },
      curr: { view: v, membership: m.members },
      reference: dataset,
    });
    expect(summary.unchanged).toBe(true);
  });
});

describe('reconcile perf (synthetic, not Rob’s machine)', () => {
  it('a large synthetic base with many confirmed lines reconciles in under 1 s', async (ctx) => {
    const s = new SnapBuilder();
    const lines: ReturnType<typeof line>[] = [];
    for (let g = 0; g < 800; g++) {
      const names = [0, 1, 2, 3, 4].map((i) => `g${g}_${i}`);
      group(s, names, { x: (g % 40) * 8000 - 160_000, y: Math.floor(g / 40) * 8000 - 80_000 });
      if (g % 2 === 0) lines.push(line(`L${g}`, keys(...names.slice(0, 4))));
    }
    const view = snapshotViewFromRows(s.tables());
    const derived = deriveFromView(view, dataset);
    const decisions = slice({ factories: [{ id: 'f1', polygon: square(0, 400_000), include: [], exclude: [] }], lines });
    const t0 = performance.now();
    const r = reconcile({ ...decisions, view, reference: dataset, derived });
    const ms = performance.now() - t0;
    await ctx.annotate(`reconcile ${ms.toFixed(1)} ms for ${view.buildables.length} buildables, ${lines.length} lines`);
    expect(r.stats.matched).toBe(lines.length);
    expect(r.stats.byType.line_unmatched).toBe(400);
    expect(ms).toBeLessThan(1000);
  });
});
