import { describe, expect, it, vi } from 'vitest';
import type { AuditItem, FactoryChangeSummary, LineRow, LinkRow, PerMin } from '@satisfactories/model';
import { AUDIT_ITEM_TYPES } from '@satisfactories/model';
import { MAX_ADD_TO_LINE, auditActions, auditFocus, runAuditAction, type AuditActionDeps } from './actions';
import { mockChangeSummaries, mockReconcileResult, sortAuditItems } from './mocks';
import { summaryText, summaryWeight } from './summary';

const line = (id: string, keys: string[], recipe = 'Recipe_IronPlate_C'): LineRow => ({
  id,
  world_id: 'w1',
  factory_id: 'f1',
  name: `Line ${id}`,
  section_label: '',
  recipe_short: recipe,
  member_keys: keys,
  signature: { recipe_short: recipe, input_endpoints: [], output_endpoints: [] },
  status: 'confirmed',
  notes: '',
});
const link: LinkRow = {
  id: 'k1',
  world_id: 'w1',
  from: { kind: 'line', id: 'L1' },
  to: { kind: 'line', id: 'L2' },
  item_short: 'Desc_IronIngot_C',
  medium: 'belt',
  via_vehicle_key: null,
  rate_override: null,
  status: 'confirmed',
};
const input = {
  worldId: 'w1',
  factories: [
    { id: 'f1', name: 'North' },
    { id: 'f2', name: 'South' },
    { id: 'f3', name: 'East' },
  ],
  lines: [line('L1', ['a', 'b', 'c', 'd']), line('L2', ['e', 'f'])],
  links: [link],
};

function deps(): AuditActionDeps & { calls: string[] } {
  const calls: string[] = [];
  const rec = (name: string) => (...args: unknown[]) => {
    calls.push(`${name} ${JSON.stringify(args)}`);
    return Promise.resolve(true);
  };
  return {
    calls,
    confirmLine: vi.fn((i: AuditItem) => void calls.push(`confirmLine ${i.fingerprint}`)),
    assignMachinesToLine: rec('assign'),
    splitLine: rec('split'),
    mergeLines: rec('merge'),
    archiveLine: rec('archive'),
    clearMachineOverrides: rec('clear'),
    drawFactoryAt: vi.fn((c) => void calls.push(`draw ${JSON.stringify(c)}`)),
    setStorageRole: rec('storage'),
    confirmLink: rec('confirmLink'),
    rejectLink: rec('rejectLink'),
    confirmTransportLink: rec('confirmTransportLink'),
    rejectTransportLink: rec('rejectTransportLink'),
    dismissAuditItem: rec('dismiss'),
  };
}

describe('mock reconcile result', () => {
  const r = mockReconcileResult(input);
  it('covers every audit type', () => {
    expect(new Set(r.auditItems.map((i) => i.type))).toEqual(new Set(AUDIT_ITEM_TYPES));
  });
  it('is deterministic and sorted', () => {
    expect(mockReconcileResult(input)).toEqual(r);
    expect(sortAuditItems([...r.auditItems].reverse())).toEqual(r.auditItems);
    expect(new Set(r.auditItems.map((i) => i.fingerprint)).size).toBe(r.auditItems.length);
  });
  it('puts outside items without a factory', () => {
    expect(r.auditItems.filter((i) => i.type === 'unassigned_machine').every((i) => i.factory_id === undefined)).toBe(true);
  });
  it('counts by type', () => {
    expect(Object.values(r.stats.byType).reduce((a, b) => a + b, 0)).toBe(r.auditItems.length);
  });
});

describe('audit actions', () => {
  const r = mockReconcileResult(input);
  const byType = (t: AuditItem['type']) => r.auditItems.find((i) => i.type === t)!;
  const name = (id: string) => `Line ${id}`;

  it('offers the handoff table per type', () => {
    const ids = (t: AuditItem['type']) => auditActions(byType(t), name).map((a) => a.id);
    expect(ids('line_unmatched')).toEqual(['confirm_line', 'add_to_line', 'add_to_line', 'dismiss']);
    expect(ids('line_split')).toEqual(['split_line', 'dismiss']);
    expect(ids('lines_merged')).toEqual(['merge_lines', 'dismiss']);
    expect(ids('line_empty')).toEqual(['archive_line', 'dismiss']);
    expect(ids('orphaned_override')).toEqual(['clear_override']);
    expect(ids('unassigned_machine')).toEqual(['draw_factory', 'dismiss']);
    expect(ids('ambiguous_storage')).toEqual(['storage_pass_through', 'storage_endpoint', 'dismiss']);
    expect(ids('unwired_machine')).toEqual(['dismiss']);
    expect(ids('link_unconfirmed')).toEqual(['confirm_link', 'reject_link']);
    expect(ids('link_orphaned')).toEqual(['remove_link', 'dismiss']);
    expect(auditActions(byType('line_split'), name).find((a) => a.id === 'dismiss')!.label).toBe('Keep as one');
    expect(auditActions(byType('lines_merged'), name).find((a) => a.id === 'dismiss')!.label).toBe('Keep separate');
  });

  it('caps "Add to line" buttons', () => {
    const item = { ...byType('line_unmatched') };
    item.detail = { ...(item.detail as Extract<AuditItem['detail'], { kind: 'suggestion' }>), same_recipe_line_ids: ['a', 'b', 'c', 'd', 'e'] };
    expect(auditActions(item, name).filter((a) => a.id === 'add_to_line')).toHaveLength(MAX_ADD_TO_LINE);
  });

  it('a line-scope orphaned override can only be dismissed', () => {
    const item: AuditItem = { ...byType('orphaned_override'), detail: { kind: 'overrides', scope: 'line', owner_id: 'L1', machine_keys: ['x'] } };
    expect(auditActions(item, name).map((a) => a.id)).toEqual(['dismiss']);
  });

  it('dispatches the right command', async () => {
    const d = deps();
    const run = async (t: AuditItem['type'], idx = 0) => {
      const item = byType(t);
      return runAuditAction(auditActions(item, name)[idx], item, d);
    };
    expect(await run('line_split')).toBe('done');
    expect(d.calls.at(-1)).toBe('split ["L1",["a","b"],["c","d"]]');
    expect(await run('lines_merged')).toBe('done');
    expect(d.calls.at(-1)).toBe('merge [["L1","L2"],["a","b","c","d","e","f"]]');
    expect(await run('line_empty')).toBe('done');
    expect(d.calls.at(-1)).toBe('archive ["L2"]');
    expect(await run('line_unmatched')).toBe('opened');
    expect(await run('line_unmatched', 1)).toBe('done');
    expect(d.calls.at(-1)).toMatch(/^assign \["L1",\[/);
    expect(await run('orphaned_override')).toBe('done');
    expect(d.calls.at(-1)).toMatch(/^clear \["f1",/);
    expect(await run('unassigned_machine')).toBe('opened');
    expect(d.calls.at(-1)).toBe('draw {"x":-60000,"y":40000}');
    expect(await run('ambiguous_storage', 1)).toBe('done');
    expect(d.calls.at(-1)).toMatch(/endpoint/);
    expect(await run('link_unconfirmed')).toBe('done');
    expect(d.calls.at(-1)).toMatch(/^confirmLink .*k_mock_link/);
    expect(await run('link_orphaned')).toBe('done');
    expect(d.calls.at(-1)).toMatch(/^rejectLink .*"link_id":"k1"/);
    expect(await run('transport_link_unconfirmed')).toBe('done');
    expect(d.calls.at(-1)).toMatch(/^confirmTransportLink .*"suggestion_fingerprint":"t_mock_train".*"medium":"train"/);
    expect(await run('transport_link_unconfirmed', 1)).toBe('done');
    expect(d.calls.at(-1)).toMatch(/^rejectTransportLink .*"link_id":null/);
    expect(await run('transport_link_orphaned')).toBe('done');
    expect(d.calls.at(-1)).toMatch(/^rejectTransportLink .*"link_id":"lk_mock_drone"/);
    expect(await run('unwired_machine')).toBe('done');
    expect(d.calls.at(-1)).toMatch(/^dismiss \["a_mock_/);
  });

  it('reports a failed command', async () => {
    const d = { ...deps(), archiveLine: () => Promise.resolve(false) };
    const item = byType('line_empty');
    expect(await runAuditAction(auditActions(item, name)[0], item, d)).toBe('failed');
  });

  it('focuses the machines an item is about', () => {
    expect(auditFocus(byType('line_empty'), r.currentLineMembers).keys).toEqual(['e', 'f']);
    expect(auditFocus(byType('link_unconfirmed'), r.currentLineMembers).keys).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(auditFocus(byType('unassigned_machine'), r.currentLineMembers).center).toEqual({ x: -60_000, y: 40_000 });
  });
});

describe('change summaries', () => {
  const pm = (n: number) => n as PerMin;
  const s: FactoryChangeSummary = {
    factory_id: 'f1',
    added: { Build_AssemblerMk1_C: 4 },
    removed: { Build_ConstructorMk1_C: 4 },
    changed: { recipe: 1, clock: 0, boost: 0, transform: 2 },
    item_rates: [{ item_short: 'Desc_IronRod_C', before: pm(120), after: pm(90) }],
    line_rates: [],
    unchanged: false,
  };
  it('reads as one line', () => {
    expect(summaryText(s)).toMatch(/^−4 .+s, \+4 .+s, changed: 1 recipe, 2 moved, .+ 120 → 90\/min$/);
    expect(summaryText({ ...s, unchanged: true })).toBe('No changes');
  });
  it('weighs bigger changes higher', () => {
    expect(summaryWeight(s)).toBe(4 + 4 + 1 + 2 + 1);
    expect(summaryWeight({ ...s, unchanged: true })).toBe(0);
  });
  it('mock summaries leave every third factory unchanged', () => {
    expect(mockChangeSummaries(input).map((x) => x.unchanged)).toEqual([false, false, true]);
  });
});
