// Review tray "Accept all": which items a group accepts, the payloads it writes in one batch, and
// the stale-tray guard (items hidden until a reconcile that saw the write).
import { afterEach, describe, expect, it } from 'vitest';
import { apply, COMMAND_SCHEMA_VERSION, emptyWorldDecisions, type AuditItem, type CommandName, type WorldDecisions } from '@satisfactories/model';
import { bulkAcceptable, bulkLabels, bulkLinePayloads, bulkLinkPayloads, type BulkLineSuggestion } from './actions';
import { clearPending, markPending, versionAtLeast, visibleItems } from './useAudit';
import { decisionsVersion } from '../decisions/runtime';

const newLine = (n: number, factory: string | null = 'f1'): AuditItem =>
  ({
    fingerprint: `a_line_${n}`,
    world_id: 'w1',
    refs: [],
    factory_id: factory ?? undefined,
    type: 'line_unmatched',
    message: `New line found: ${n}`,
    detail: { kind: 'suggestion', suggestion_fingerprint: `s_${n}`, recipe_short: `Recipe_R${n}_C`, member_keys: [`k${n}a`, `k${n}b`], same_recipe_line_ids: [] },
  }) as AuditItem;
const linkToConfirm = (n: number, fp: string | null = `lk_${n}`): AuditItem =>
  ({
    fingerprint: `a_link_${n}`,
    world_id: 'w1',
    refs: [],
    factory_id: 'f1',
    type: 'link_unconfirmed',
    message: `L${n} feeds L${n + 1}`,
    detail: { kind: 'link', suggestion_fingerprint: fp ?? undefined, from_line_id: `L${n}`, to_line_id: `L${n + 1}`, item_short: 'Desc_IronIngot_C', medium: 'belt' },
  }) as AuditItem;

const suggestionFor = (i: AuditItem): BulkLineSuggestion | null => {
  const d = i.detail;
  if (d?.kind !== 'suggestion') return null;
  return {
    fingerprint: d.suggestion_fingerprint,
    recipe_short: d.recipe_short,
    recipe_name: `Name ${d.recipe_short}`,
    member_keys: d.member_keys,
    input_manifolds: [`in_${d.suggestion_fingerprint}`],
    output_manifolds: [`out_${d.suggestion_fingerprint}`],
  };
};

let seq = 0;
const env = (name: CommandName, payload: unknown) => ({
  id: `cmd_${++seq}`,
  name,
  v: COMMAND_SCHEMA_VERSION,
  world_id: 'w1',
  at: '2026-12-04T00:00:00.000Z',
  payload,
});
function worldWithFactory(): WorldDecisions {
  const d = emptyWorldDecisions();
  d.world = { id: 'w1', name: 'T', save_identifier: null, reference_dataset_id: null, origin: 'manual', created_at: '2020-01-01T00:00:00.000Z', updated_at: '2020-01-01T00:00:00.000Z' };
  return apply(d, env('createFactory', { id: 'f1', name: 'Oasis', color: '#fff', status: 'operational', tier: 't', tagline: '', tags: [], cover: '' }));
}

describe('bulk accept: which items', () => {
  it('takes new lines with a factory and links with a suggestion, once per suggestion', () => {
    const dup = { ...newLine(1), fingerprint: 'a_line_1_again' } as AuditItem;
    const items = [newLine(1), dup, newLine(2, null), linkToConfirm(1), linkToConfirm(2, null)];
    expect(bulkAcceptable(items).map((i) => i.fingerprint)).toEqual(['a_line_1', 'a_link_1']);
  });
  it('ignores every other item type', () => {
    const other = { ...newLine(3), type: 'line_empty', detail: { kind: 'line', line_id: 'L1', member_keys: [] } } as unknown as AuditItem;
    expect(bulkAcceptable([other])).toEqual([]);
  });
});

describe('bulk accept: payloads', () => {
  it('names each new line after its recipe and carries the real suggestion signature', () => {
    const p = bulkLinePayloads([newLine(1), newLine(2)], suggestionFor);
    expect(p).toHaveLength(2);
    expect(p[0]).toEqual({
      factory_id: 'f1',
      suggestion_fingerprint: 's_1',
      name: 'Name Recipe_R1_C',
      section_label: 'Name Recipe_R1_C',
      member_keys: ['k1a', 'k1b'],
      signature: { recipe_short: 'Recipe_R1_C', input_endpoints: ['in_s_1'], output_endpoints: ['out_s_1'] },
    });
  });
  it('skips items it has no suggestion for, and links in a lines group', () => {
    expect(bulkLinePayloads([newLine(1), linkToConfirm(1)], (i) => (i.fingerprint === 'a_line_1' ? null : suggestionFor(i)))).toEqual([]);
  });
  it('builds link payloads from the item detail', () => {
    expect(bulkLinkPayloads([linkToConfirm(4), newLine(1)])).toEqual([
      { suggestion_fingerprint: 'lk_4', from_line: 'L4', to_line: 'L5', item_short: 'Desc_IronIngot_C', medium: 'belt' },
    ]);
  });
  it('86 confirmed lines in one batch pass the command schema and land as 86 lines', () => {
    const items = Array.from({ length: 86 }, (_, n) => newLine(n));
    let d = worldWithFactory();
    for (const p of bulkLinePayloads(items, suggestionFor)) d = apply(d, env('confirmLine', { id: `ln_${p.suggestion_fingerprint}`, notes: '', ...p }));
    expect(d.lines).toHaveLength(86);
    expect(new Set(d.lines.map((l) => l.id)).size).toBe(86);
    expect(d.lines.every((l) => l.status === 'confirmed' && l.factory_id === 'f1')).toBe(true);
  });
  it('link payloads pass the confirmLink schema', () => {
    let d = worldWithFactory();
    for (const p of bulkLinkPayloads([linkToConfirm(1), linkToConfirm(3)])) {
      d = apply(
        d,
        env('confirmLink', { id: `lk_${p.from_line}`, suggestion_fingerprint: p.suggestion_fingerprint, from: { kind: 'line', id: p.from_line }, to: { kind: 'line', id: p.to_line }, item_short: p.item_short, medium: p.medium, via_vehicle_key: null, rate_override: null }),
      );
    }
    expect(d.links.map((k) => k.status)).toEqual(['confirmed', 'confirmed']);
  });
});

describe('bulk accept: labels', () => {
  it('counts the whole group, singular and plural', () => {
    expect(bulkLabels('line_unmatched', 73)).toEqual({ button: 'Accept all 73', question: 'Confirm 73 new lines?' });
    expect(bulkLabels('link_unconfirmed', 11)?.question).toBe('Confirm 11 links?');
  });
  it('shows nothing below two items or for other groups', () => {
    expect(bulkLabels('line_unmatched', 1)).toBeNull();
    expect(bulkLabels('line_split', 9)).toBeNull();
  });
});

describe('stale-tray guard', () => {
  afterEach(clearPending);
  const result = { auditItems: [newLine(1), newLine(2), linkToConfirm(1)] };
  const none = new Set<string>();

  it('compares decisions versions by both counters', () => {
    expect(versionAtLeast('0:3', '0:3')).toBe(true);
    expect(versionAtLeast('0:4', '0:3')).toBe(true);
    expect(versionAtLeast('1:0', '0:9')).toBe(true);
    expect(versionAtLeast('0:2', '0:3')).toBe(false);
    expect(versionAtLeast(undefined, '0:0')).toBe(false);
  });

  it('hides accepted items until a result that saw the write, then shows what that result says', () => {
    // The write moved the world's version from 0:4 to 0:5; the tray marks at 0:5.
    const before = '0:4';
    markPending('w_guard', ['a_line_1', 'a_line_2'], '0:5');
    // A result from a run that started before the write still lists them: hidden.
    expect(visibleItems('w_guard', result, { source: 'live', decisionsVersion: before }, none).map((i) => i.fingerprint)).toEqual(['a_link_1']);
    expect(visibleItems('w_guard', result, { source: 'live', decisionsVersion: before }, none)).toHaveLength(1);
    // A run that read the rows at or after the write: its list is current.
    expect(visibleItems('w_guard', result, { source: 'live', decisionsVersion: '0:5' }, none)).toHaveLength(3);
    // The mark is spent: an older result no longer hides anything.
    expect(visibleItems('w_guard', result, { source: 'live', decisionsVersion: before }, none)).toHaveLength(3);
  });

  it('marks at the world\'s current version by default', () => {
    markPending('w_guard', ['a_line_1']);
    expect(visibleItems('w_guard', result, { source: 'live', decisionsVersion: decisionsVersion('w_guard') }, none)).toHaveLength(3);
  });

  it('only hides in the world it was marked for, and still drops dismissed items', () => {
    markPending('w_guard', ['a_line_1'], '0:9');
    expect(visibleItems('w_other', result, { source: 'live', decisionsVersion: undefined }, new Set(['a_link_1'])).map((i) => i.fingerprint)).toEqual(['a_line_1', 'a_line_2']);
  });
});
