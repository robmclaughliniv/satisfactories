// Phase 3 track 2: the worker's diff, change summaries and reconcile on two snapshots written
// in a row (the previous one read through ATTACH). The district pair is the synthetic "a → b"
// re-import: variant b drops a Constructor and moves a Smelter 5 m.
import { describe, expect, it } from 'vitest';
import type { SnapshotTables } from '@satisfactories/model';
import { dataset } from '@satisfactories/reference';
import { derive } from '@satisfactories/rules';
import { generateSyntheticSnapshot } from '../synthetic';
import { DISTRICT_ORIGIN } from '../syntheticFactories';
import { memoryEngine } from '../test/helpers';
import type { ReconcileDecisionsSlice, WorldPointCm } from '../types';

const W = 'audit-w';
const square = (cx: number, cy: number, r: number): WorldPointCm[] => [
  { x: cx - r, y: cy - r },
  { x: cx + r, y: cy - r },
  { x: cx + r, y: cy + r },
  { x: cx - r, y: cy + r },
];
const polygon = square(DISTRICT_ORIGIN.x + 1500, DISTRICT_ORIGIN.y + 3000, 5000);

/** The same save with a new snapshot id (so the second write keeps the first as previous). */
function relabel(tables: SnapshotTables, id: string): SnapshotTables {
  const out: Record<string, unknown[]> = {};
  for (const [t, rows] of Object.entries(tables)) out[t] = (rows as Record<string, unknown>[]).map((r) => ({ ...r, snapshot_id: id }));
  return out as SnapshotTables;
}

function pair(later: 'b' | 'c' = 'b') {
  const size = { buildables: 300, edges: 0, foundationTiles: 0, components: 0, resourceNodes: 0, unknownObjects: 0 };
  const a = generateSyntheticSnapshot({ saveIdentifier: W, size, factories: { count: 1, variant: 'a' } });
  const b0 = generateSyntheticSnapshot({ saveIdentifier: W, size, factories: { count: 1, variant: later } });
  const bid = `${b0.snapshot.id}-b`;
  const b = { snapshot: { ...b0.snapshot, id: bid }, tables: relabel(b0.tables, bid) };
  return { a, b };
}

const slice = (lines: ReconcileDecisionsSlice['lines'] = []): ReconcileDecisionsSlice => ({
  world_id: W,
  factories: [{ id: 'f1', polygon, include: [], exclude: [] }],
  lines,
  line_overrides: [],
  links: [],
  storage_roles: [],
  dismissals: [],
});

describe('diff, summaries and reconcile on the engine', () => {
  it('has nothing to compare with one snapshot', async () => {
    const { a } = pair();
    const { engine: e } = memoryEngine({ devValidate: false });
    await e.open(W);
    expect(await e.diffCurrentPrevious()).toBeNull();
    expect(await e.factoryChangeSummaries(slice())).toEqual([]);
    await e.writeSnapshot(a.snapshot, a.tables);
    expect(await e.diffCurrentPrevious()).toBeNull();
    expect(await e.factoryChangeSummaries(slice())).toEqual([]);
    const r = await e.reconcile(slice());
    expect(r.snapshotId).toBe(a.snapshot.id);
  });

  it('diffs current against previous through ATTACH, with factory and line deltas', async () => {
    const { a, b } = pair();
    const { engine: e } = memoryEngine({ devValidate: false });
    await e.open(W);
    await e.writeSnapshot(a.snapshot, a.tables);
    await e.writeSnapshot(b.snapshot, b.tables);

    const diff = (await e.diffCurrentPrevious())!;
    expect(diff).toMatchObject({ previous_snapshot_id: a.snapshot.id, current_snapshot_id: b.snapshot.id });
    expect(diff.ms).toBeGreaterThanOrEqual(0);
    expect(diff.removed.filter((r) => r.class_short === 'Build_ConstructorMk1_C')).toHaveLength(1);
    const moved = diff.changed.filter((c) => c.class_short === 'Build_SmelterMk1_C');
    expect(moved).toHaveLength(1);
    expect(moved[0].fields).toEqual(['transform']);
    // Cached per pair: a second call returns the same lists.
    expect((await e.diffCurrentPrevious())!.removed).toEqual(diff.removed);

    // The Iron Plate line as suggested on snapshot a, confirmed.
    const plates = derive(a.tables, dataset).lines.find((l) => l.recipe_short === 'Recipe_IronPlate_C' && l.member_keys.length === 4)!;
    expect(plates).toBeDefined();
    const confirmed = [{ id: 'l1', factory_id: 'f1', name: 'Plates', recipe_short: plates.recipe_short, member_keys: plates.member_keys, status: 'confirmed' as const }];
    const [s] = await e.factoryChangeSummaries(slice(confirmed));
    expect(s.factory_id).toBe('f1');
    expect(s.removed).toMatchObject({ Build_ConstructorMk1_C: 1 });
    expect(s.changed.transform).toBe(1);
    expect(s.unchanged).toBe(false);
    const plate = s.item_rates.find((r) => r.item_short === 'Desc_IronPlate_C')!;
    expect(plate.after).toBeLessThan(plate.before);
    expect(s.line_rates.map((l) => l.line_id)).toEqual(['l1']);

    // Reconcile on the current snapshot: the confirmed line lost a member that no longer exists.
    const r = await e.reconcile(slice(confirmed));
    expect(r.snapshotId).toBe(b.snapshot.id);
    expect(r.currentLineMembers.l1).toHaveLength(3);
    expect(r.deriveMs).toBeNull(); // derived once for the summaries already
  });

  it('a decisions change needs no new derive', async () => {
    const { a, b } = pair();
    const { engine: e } = memoryEngine({ devValidate: false });
    await e.open(W);
    await e.writeSnapshot(a.snapshot, a.tables);
    await e.writeSnapshot(b.snapshot, b.tables);
    const first = await e.reconcile(slice());
    expect(first.deriveMs).not.toBeNull();
    expect(first.auditItems.some((i) => i.type === 'unassigned_machine')).toBe(true);
    const second = await e.reconcile({ ...slice(), dismissals: first.auditItems.map((i) => i.fingerprint) });
    expect(second.deriveMs).toBeNull();
    expect(second.auditItems.length).toBeLessThan(first.auditItems.length);
  });

  it('the a → c pair raises every live item type the e2e acts on', async () => {
    const { a, b: c } = pair('c');
    const { engine: e } = memoryEngine({ devValidate: false });
    await e.open(W);
    await e.writeSnapshot(a.snapshot, a.tables);
    const d = derive(a.tables, dataset);
    const mine = d.lines.filter((l) => l.member_keys.some((k) => k.includes('_D0')));
    const of = (recipe: string) => mine.find((l) => l.recipe_short === recipe)!;
    const lines = (['Recipe_IngotIron_C', 'Recipe_IronPlate_C', 'Recipe_IronPlateReinforced_C'] as const).map((r, i) => ({
      id: `l${i}`, factory_id: 'f1', name: r, recipe_short: r, member_keys: of(r).member_keys, status: 'confirmed' as const,
    }));
    const link = d.links.find((k) => k.from_line === of('Recipe_IngotIron_C').fingerprint)!;
    const constructor3 = of('Recipe_IronPlate_C').member_keys.find((k) => k.endsWith('Constructor3'))!;
    const decided: ReconcileDecisionsSlice = {
      ...slice(lines),
      line_overrides: [{ machine_key: constructor3, line_id: 'l1', kind: 'exclude' }],
      links: [{ id: 'k1', from: { kind: 'line', id: 'l0' }, to: { kind: 'line', id: 'l1' }, item_short: link.item_short, medium: 'belt', status: 'confirmed' }],
    };
    // On a, before the link is confirmed: link_unconfirmed (the e2e confirms it there).
    const first = await e.reconcile({ ...decided, links: [] });
    expect(first.auditItems.map((i) => i.type)).toContain('link_unconfirmed');
    const before = await e.reconcile(decided);
    expect(before.auditItems.filter((i) => i.factory_id === 'f1').map((i) => i.type)).not.toContain('line_split');

    await e.writeSnapshot(c.snapshot, c.tables);
    const after = await e.reconcile(decided);
    const types = new Set(after.auditItems.map((i) => i.type));
    for (const t of ['line_split', 'line_empty', 'line_unmatched', 'orphaned_override', 'link_orphaned', 'ambiguous_storage', 'unwired_machine', 'unassigned_machine'] as const) {
      expect(types, t).toContain(t);
    }
    expect(after.currentLineMembers.l1).toEqual([]);
    const [s] = await e.factoryChangeSummaries(decided);
    expect(s.removed).toMatchObject({ Build_ConstructorMk1_C: 4 });
    expect(s.added).toMatchObject({ Build_ConstructorMk1_C: 2, Build_SmelterMk1_C: 1 });
  });
});
