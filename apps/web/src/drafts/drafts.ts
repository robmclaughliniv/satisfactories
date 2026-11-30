// Phase 3 track 1d: what the Drafts list shows. Pure, so the counts and labels are unit tested.
import type { DraftRow, WorldDecisionsBody } from '@satisfactories/model';

/** The restore confirmation, word for word from the Phase 3 handoff. */
export const RESTORE_CONFIRM_TEXT = "Replaces your current factories, lines and notes for this world. The game snapshot isn't affected.";

export type DraftCounts = {
  factories: number;
  lines: number;
  overrides: number;
};

type CountSource = Pick<WorldDecisionsBody, 'manual_world' | 'factories' | 'lines' | 'membership_overrides' | 'line_overrides'>;

/**
 * Factories (the manual world's, which is what the map shows; the factory rows when there is no
 * manual world), lines that aren't archived, and machine overrides (factory membership plus line
 * membership).
 */
export function draftCounts(d: CountSource): DraftCounts {
  const lineIds = new Set(d.lines.map((l) => l.id));
  const manual = d.manual_world?.data as { factories?: unknown[] } | undefined;
  return {
    factories: manual?.factories ? manual.factories.length : d.factories.length,
    lines: d.lines.filter((l) => l.status !== 'archived').length,
    // A split or merge leaves the replaced line's overrides behind (no command removes them); only
    // overrides of lines that still exist count.
    overrides: d.membership_overrides.length + d.line_overrides.filter((o) => lineIds.has(o.line_id)).length,
  };
}

/** "3 factories · 5 lines · 2 overrides". */
export function countsText(c: DraftCounts): string {
  const n = (v: number, one: string, many: string) => `${v} ${v === 1 ? one : many}`;
  return [n(c.factories, 'factory', 'factories'), n(c.lines, 'line', 'lines'), n(c.overrides, 'override', 'overrides')].join(' · ');
}

/**
 * When a snapshot was imported, read from its id (`sav-<base-36 ms>-<rand>`, see the snapshot
 * store's `newSnapshotId`). Null for any other id.
 */
export function snapshotDate(snapshotId: string | null | undefined): Date | null {
  const m = /^sav-([0-9a-z]+)-/.exec(snapshotId ?? '');
  if (!m) return null;
  const ms = parseInt(m[1], 36);
  // Anything before 2020 or past 2100 isn't one of ours.
  if (!Number.isFinite(ms) || ms < 1577836800000 || ms > 4102444800000) return null;
  return new Date(ms);
}

export function shortDate(d: Date): string {
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/**
 * "based on save L33 Andarr · Nov 29, 2026", "based on save L33 Andarr" when the date can't be
 * read, or "not based on a save" for a manual world. `saveName` looks a save identifier up.
 */
export function basedOnText(draft: Pick<DraftRow, 'based_on_snapshot' | 'decisions'>, saveName: (saveIdentifier: string) => string | null): string {
  const save = draft.decisions.world?.save_identifier ?? null;
  if (!draft.based_on_snapshot && !save) return 'not based on a save';
  const name = (save && saveName(save)) || 'a linked save';
  const date = snapshotDate(draft.based_on_snapshot);
  return `based on save ${name}${date ? ` · ${shortDate(date)}` : ''}`;
}

/** Newest first; same instant falls back to the id so the order never flickers. */
export function sortDrafts<T extends Pick<DraftRow, 'id' | 'created_at'>>(drafts: readonly T[]): T[] {
  return [...drafts].sort((a, b) => (a.created_at === b.created_at ? a.id.localeCompare(b.id) : a.created_at < b.created_at ? 1 : -1));
}

/** A default name for the Save draft field: "Draft 3" when two exist. */
export function defaultDraftName(existing: readonly { name: string }[]): string {
  const taken = new Set(existing.map((d) => d.name));
  for (let i = existing.length + 1; ; i++) if (!taken.has(`Draft ${i}`)) return `Draft ${i}`;
}
