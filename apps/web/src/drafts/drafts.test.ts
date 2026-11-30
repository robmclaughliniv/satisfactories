import { describe, expect, it } from 'vitest';
import { emptyWorldDecisions, type DraftRow } from '@satisfactories/model';
import { basedOnText, countsText, defaultDraftName, draftCounts, RESTORE_CONFIRM_TEXT, snapshotDate, sortDrafts } from './drafts';

const body = () => emptyWorldDecisions();

describe('drafts', () => {
  it('keeps the handoff confirmation text word for word', () => {
    expect(RESTORE_CONFIRM_TEXT).toBe("Replaces your current factories, lines and notes for this world. The game snapshot isn't affected.");
  });

  it('counts the manual world factories, live lines and both kinds of override', () => {
    const d = body();
    d.manual_world = { world_id: 'w', data: { factories: [{}, {}, {}] } as never };
    d.factories = [{} as never];
    d.lines = [{ id: 'l1', status: 'confirmed' }, { id: 'l2', status: 'archived' }, { id: 'l3', status: 'confirmed' }] as never;
    d.membership_overrides = [{}] as never;
    // The third points at a line a split or merge replaced: not counted.
    d.line_overrides = [{ line_id: 'l1' }, { line_id: 'l2' }, { line_id: 'gone' }] as never;
    expect(draftCounts(d)).toEqual({ factories: 3, lines: 2, overrides: 3 });
    expect(countsText(draftCounts(d))).toBe('3 factories · 2 lines · 3 overrides');
    expect(countsText({ factories: 1, lines: 1, overrides: 0 })).toBe('1 factory · 1 line · 0 overrides');
  });

  it('falls back to factory rows when there is no manual world', () => {
    const d = body();
    d.factories = [{}, {}] as never;
    expect(draftCounts(d).factories).toBe(2);
  });

  it('reads the import time from a snapshot id', () => {
    const at = Date.UTC(2026, 10, 29, 18, 0, 0);
    expect(snapshotDate(`sav-${at.toString(36)}-1a2b3c4d`)?.getTime()).toBe(at);
    expect(snapshotDate('synthetic')).toBeNull();
    expect(snapshotDate(null)).toBeNull();
    expect(snapshotDate('sav-1-abc')).toBeNull();
  });

  it('says which save a draft was based on', () => {
    const at = Date.UTC(2026, 10, 29, 18, 0, 0);
    const linked = { based_on_snapshot: `sav-${at.toString(36)}-x`, decisions: { ...body(), world: { save_identifier: 'S1' } as never } };
    const names = (id: string) => (id === 'S1' ? 'L33 Andarr' : null);
    expect(basedOnText(linked, names)).toMatch(/^based on save L33 Andarr · \w{3} \d{1,2}, 2026$/);
    expect(basedOnText({ ...linked, based_on_snapshot: null }, names)).toBe('based on save L33 Andarr');
    expect(basedOnText(linked, () => null)).toMatch(/^based on save a linked save · /);
    expect(basedOnText({ based_on_snapshot: null, decisions: body() }, names)).toBe('not based on a save');
  });

  it('lists newest first with a stable tie-break', () => {
    const rows = [
      { id: 'b', created_at: '2026-11-29T10:00:00Z' },
      { id: 'c', created_at: '2026-11-30T10:00:00Z' },
      { id: 'a', created_at: '2026-11-29T10:00:00Z' },
    ] as Pick<DraftRow, 'id' | 'created_at'>[];
    expect(sortDrafts(rows).map((r) => r.id)).toEqual(['c', 'a', 'b']);
  });

  it('suggests the next free default name', () => {
    expect(defaultDraftName([])).toBe('Draft 1');
    expect(defaultDraftName([{ name: 'Draft 1' }, { name: 'x' }])).toBe('Draft 3');
    expect(defaultDraftName([{ name: 'Draft 2' }])).toBe('Draft 3');
  });
});
