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

function pair() {
  const size = { buildables: 300, edges: 0, foundationTiles: 0, components: 0, resourceNodes: 0, unknownObjects: 0 };
  const a = generateSyntheticSnapshot({ saveIdentifier: W, size, factories: { count: 1, variant: 'a' } });
  const b0 = generateSyntheticSnapshot({ saveIdentifier: W, size, factories: { count: 1, variant: 'b' } });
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
});
