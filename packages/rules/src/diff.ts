import type {
  BuildableChange,
  BuildableChangeField,
  BuildableRow,
  DiffBuildable,
  FactoryChangeSummary,
  RateDelta,
  SnapshotDiff,
} from '@satisfactories/model';
import type { ReferenceDataset } from '@satisfactories/reference';
import { cmp } from './hash';
import { lineRates } from './rates';
import type { SnapshotView } from './view';

/** A buildable counts as moved when its position changed by more than this (cm, 3D). Handoff: 1 m. */
export const MOVE_THRESHOLD_CM = 100;
/** Clock and boost changes smaller than this are float noise, not a change. */
export const RATE_EPSILON = 1e-6;
/** Item rates (per min) closer than this are "unchanged" in a summary. */
export const RATE_DELTA_EPSILON = 0.01;

type DiffView = Pick<SnapshotView, 'buildables' | 'byKey'>;

const entry = (b: BuildableRow): DiffBuildable => ({
  key: b.key,
  class_short: b.class_short,
  category: b.category,
  recipe_short: b.recipe_short,
});

const state = (b: BuildableRow) => ({
  recipe_short: b.recipe_short,
  clock: b.clock as number | null,
  production_boost: b.production_boost,
  x: b.x as number,
  y: b.y as number,
  z: b.z as number,
});

const numChanged = (a: number | null, b: number | null) =>
  (a === null) !== (b === null) || (a !== null && b !== null && Math.abs(a - b) > RATE_EPSILON);

/** What changed between two rows with the same key. Sorted field names. */
export function changedFields(prev: BuildableRow, curr: BuildableRow): BuildableChangeField[] {
  const fields: BuildableChangeField[] = [];
  if (numChanged(prev.production_boost, curr.production_boost)) fields.push('boost');
  if (numChanged(prev.clock as number | null, curr.clock as number | null)) fields.push('clock');
  if ((prev.recipe_short ?? null) !== (curr.recipe_short ?? null)) fields.push('recipe');
  const dx = (curr.x as number) - (prev.x as number);
  const dy = (curr.y as number) - (prev.y as number);
  const dz = (curr.z as number) - (prev.z as number);
  if (dx * dx + dy * dy + dz * dz > MOVE_THRESHOLD_CM * MOVE_THRESHOLD_CM) fields.push('transform');
  return fields;
}

/**
 * `diffSnapshots(prev, curr)` by buildable key (spec §8.3): added, removed, and changed (recipe,
 * clock, boost, or moved more than `MOVE_THRESHOLD_CM`). Every category is compared. Sorted by key.
 */
export function diffSnapshots(
  prev: DiffView | null,
  curr: DiffView,
  ids: { previous: string | null; current: string | null } = { previous: null, current: null },
): SnapshotDiff {
  const added: DiffBuildable[] = [];
  const removed: DiffBuildable[] = [];
  const changed: BuildableChange[] = [];
  let unchanged = 0;
  for (const b of curr.buildables) {
    const p = prev?.byKey.get(b.key);
    if (!p) {
      added.push(entry(b));
      continue;
    }
    const fields = changedFields(p, b);
    if (fields.length === 0) unchanged++;
    else changed.push({ ...entry(b), fields, before: state(p), after: state(b) });
  }
  if (prev) for (const b of prev.buildables) if (!curr.byKey.has(b.key)) removed.push(entry(b));
  const byKey = (a: { key: string }, b: { key: string }) => cmp(a.key, b.key);
  return {
    previous_snapshot_id: ids.previous,
    current_snapshot_id: ids.current,
    added: added.sort(byKey),
    removed: removed.sort(byKey),
    changed: changed.sort(byKey),
    unchanged,
  };
}

/** A confirmed line as the summary sees it: its members before and after the re-import. */
export type SummaryLine = { id: string; factory_id: string; name: string; prevMembers: readonly string[]; currMembers: readonly string[] };

export type FactoryChangeSummaryInput = {
  diff: SnapshotDiff;
  prev: { view: Pick<SnapshotView, 'byKey'>; membership: ReadonlyMap<string, readonly string[]> };
  curr: { view: Pick<SnapshotView, 'byKey'>; membership: ReadonlyMap<string, readonly string[]> };
  reference: ReferenceDataset;
  /** Confirmed lines, for the per-line rate deltas. Optional. */
  lines?: readonly SummaryLine[];
};

function rateDeltas(before: Record<string, number>, after: Record<string, number>): RateDelta[] {
  const items = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort(cmp);
  const out: RateDelta[] = [];
  for (const item of items) {
    const b = before[item] ?? 0;
    const a = after[item] ?? 0;
    if (Math.abs(a - b) >= RATE_DELTA_EPSILON) out.push({ item_short: item, before: b as RateDelta['before'], after: a as RateDelta['after'] });
  }
  return out;
}

const productionOnly = (keys: readonly string[], view: Pick<SnapshotView, 'byKey'>) =>
  keys.filter((k) => view.byKey.get(k)?.category === 'production');

/**
 * Per-factory change summaries ("−4 Constructors, +4 Assemblers, Iron Rod 120 → 90/min"): the diff
 * restricted to each factory's members, previous membership against current, plus factory and
 * confirmed-line item-rate deltas through `lineRates`. One summary per factory in either
 * membership, sorted by factory id.
 */
export function factoryChangeSummaries(input: FactoryChangeSummaryInput): FactoryChangeSummary[] {
  const { diff, prev, curr, reference } = input;
  const changedByKey = new Map(diff.changed.map((c) => [c.key, c]));
  const ids = [...new Set([...prev.membership.keys(), ...curr.membership.keys()])].sort(cmp);
  const out: FactoryChangeSummary[] = [];
  for (const id of ids) {
    const before = new Set(prev.membership.get(id) ?? []);
    const after = new Set(curr.membership.get(id) ?? []);
    const added: Record<string, number> = {};
    const removed: Record<string, number> = {};
    const changed = { recipe: 0, clock: 0, boost: 0, transform: 0 };
    for (const k of after) {
      if (!before.has(k)) {
        const c = curr.view.byKey.get(k)!.class_short;
        added[c] = (added[c] ?? 0) + 1;
      } else {
        const ch = changedByKey.get(k);
        if (ch) for (const f of ch.fields) changed[f]++;
      }
    }
    for (const k of before) {
      if (after.has(k)) continue;
      const c = prev.view.byKey.get(k)?.class_short ?? 'unknown';
      removed[c] = (removed[c] ?? 0) + 1;
    }
    const item_rates = rateDeltas(
      lineRates({ member_keys: productionOnly([...before], prev.view) }, prev.view as never, reference).products,
      lineRates({ member_keys: productionOnly([...after], curr.view) }, curr.view as never, reference).products,
    );
    const line_rates = (input.lines ?? [])
      .filter((l) => l.factory_id === id)
      .map((l) => ({
        line_id: l.id,
        name: l.name,
        rates: rateDeltas(
          lineRates({ member_keys: l.prevMembers }, prev.view as never, reference).products,
          lineRates({ member_keys: l.currMembers }, curr.view as never, reference).products,
        ),
      }))
      .filter((l) => l.rates.length > 0)
      .sort((a, b) => cmp(a.line_id, b.line_id));
    const unchanged =
      Object.keys(added).length === 0 &&
      Object.keys(removed).length === 0 &&
      Object.values(changed).every((n) => n === 0) &&
      item_rates.length === 0 &&
      line_rates.length === 0;
    out.push({ factory_id: id, added: sortRec(added), removed: sortRec(removed), changed, item_rates, line_rates, unchanged });
  }
  return out;
}

function sortRec(r: Record<string, number>): Record<string, number> {
  const o: Record<string, number> = {};
  for (const k of Object.keys(r).sort(cmp)) o[k] = r[k];
  return o;
}
