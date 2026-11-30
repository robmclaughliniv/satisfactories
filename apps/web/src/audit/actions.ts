// Phase 3 track 1c: the one-tap actions on an audit card, by item type, and what each one
// dispatches. Pure apart from `runAuditAction`, which only calls the commands it is handed.
import type { AuditItem, AuditItemType } from '@satisfactories/model';

export type AuditActionId =
  | 'confirm_line'
  | 'add_to_line'
  | 'split_line'
  | 'merge_lines'
  | 'archive_line'
  | 'clear_override'
  | 'draw_factory'
  | 'storage_pass_through'
  | 'storage_endpoint'
  | 'confirm_link'
  | 'reject_link'
  | 'remove_link'
  | 'dismiss';

export type AuditAction = {
  id: AuditActionId;
  label: string;
  /** For `add_to_line`: the line to add the machines to. */
  target?: string;
  primary?: boolean;
};

/** How many "Add to <line>" buttons a new-line card offers before the rest are left out. */
export const MAX_ADD_TO_LINE = 3;

export const AUDIT_TYPE_LABEL: Record<AuditItemType, string> = {
  line_split: 'Line split',
  lines_merged: 'Lines merged',
  line_empty: 'Line empty',
  line_unmatched: 'New line found',
  link_orphaned: 'Link lost a line',
  link_unconfirmed: 'Link to confirm',
  orphaned_override: 'Override for a missing machine',
  ambiguous_storage: 'Storage between lines',
  unwired_machine: 'Not on belts or pipes',
  unassigned_machine: 'Outside every factory',
};

const dismiss = (label = 'Dismiss'): AuditAction => ({ id: 'dismiss', label });

/** The buttons for an item, in display order. `lineName` names a line id (null when unknown). */
export function auditActions(item: AuditItem, lineName: (id: string) => string | null): AuditAction[] {
  const d = item.detail;
  switch (item.type) {
    case 'line_unmatched': {
      const out: AuditAction[] = [{ id: 'confirm_line', label: 'Confirm as new line', primary: true }];
      if (d?.kind === 'suggestion') {
        for (const id of d.same_recipe_line_ids.slice(0, MAX_ADD_TO_LINE)) {
          out.push({ id: 'add_to_line', label: `Add to ${lineName(id) ?? 'line'}`, target: id });
        }
      }
      return [...out, dismiss()];
    }
    case 'line_split':
      return d?.kind === 'line_split' && d.parts.length >= 2
        ? [{ id: 'split_line', label: 'Split into two lines', primary: true }, dismiss('Keep as one')]
        : [dismiss('Keep as one')];
    case 'lines_merged':
      return d?.kind === 'lines_merged' && d.line_ids.length >= 2
        ? [{ id: 'merge_lines', label: 'Merge lines', primary: true }, dismiss('Keep separate')]
        : [dismiss('Keep separate')];
    case 'line_empty':
      return d?.kind === 'line' ? [{ id: 'archive_line', label: 'Archive line', primary: true }, dismiss()] : [dismiss()];
    case 'orphaned_override':
      // No command clears a line override (assign/remove only upsert one), so those can only be dismissed.
      return d?.kind === 'overrides' && d.scope === 'membership'
        ? [{ id: 'clear_override', label: d.machine_keys.length > 1 ? 'Clear overrides' : 'Clear override', primary: true }]
        : [dismiss()];
    case 'unassigned_machine':
      return d?.kind === 'machines' ? [{ id: 'draw_factory', label: 'Draw a factory here', primary: true }, dismiss()] : [dismiss()];
    case 'ambiguous_storage':
      return d?.kind === 'storage'
        ? [
            { id: 'storage_pass_through', label: 'Pass-through' },
            { id: 'storage_endpoint', label: 'Endpoint' },
            dismiss(),
          ]
        : [dismiss()];
    case 'unwired_machine':
      // A production machine has no storage role; the only fix is in the game (or dismiss).
      return [dismiss()];
    case 'link_unconfirmed':
      return d?.kind === 'link' && d.suggestion_fingerprint
        ? [{ id: 'confirm_link', label: 'Confirm link', primary: true }, { id: 'reject_link', label: 'Reject link' }]
        : [dismiss()];
    case 'link_orphaned':
      return d?.kind === 'link' && d.link_id ? [{ id: 'remove_link', label: 'Remove link', primary: true }, dismiss()] : [dismiss()];
  }
}

/** The machines "Show on map" highlights, and a point to center on when the item has one. */
export function auditFocus(item: AuditItem, currentLineMembers: Record<string, string[]>): { keys: string[]; center: { x: number; y: number } | null } {
  const d = item.detail;
  if (!d) return { keys: [], center: null };
  switch (d.kind) {
    case 'line':
      return { keys: d.member_keys.length ? d.member_keys : currentLineMembers[d.line_id] ?? [], center: null };
    case 'line_split':
      return { keys: d.parts.flatMap((p) => p.member_keys), center: null };
    case 'lines_merged':
    case 'suggestion':
      return { keys: d.member_keys, center: null };
    case 'machines':
      return { keys: d.member_keys, center: d.center };
    case 'overrides':
      return { keys: d.machine_keys, center: null };
    case 'storage':
      return { keys: [d.machine_key], center: null };
    case 'link':
      return { keys: [...(currentLineMembers[d.from_line_id] ?? []), ...(currentLineMembers[d.to_line_id] ?? [])], center: null };
  }
}

/** The commands an action needs; each resolves true when it was written. */
export type AuditActionDeps = {
  /** Opens the confirm modal (name and section label) for a new-line item. */
  confirmLine: (item: AuditItem) => void;
  assignMachinesToLine: (lineId: string, keys: string[]) => Promise<boolean>;
  splitLine: (lineId: string, keysA: string[], keysB: string[]) => Promise<boolean>;
  mergeLines: (lineIds: string[], keepKeys?: string[]) => Promise<boolean>;
  archiveLine: (lineId: string) => Promise<boolean>;
  clearMachineOverrides: (factoryId: string, keys: string[]) => Promise<boolean>;
  drawFactoryAt: (center: { x: number; y: number }) => void;
  setStorageRole: (key: string, role: 'pass_through' | 'endpoint') => Promise<boolean>;
  confirmLink: (p: { suggestion_fingerprint: string; from_line: string; to_line: string; item_short: string; medium: 'belt' | 'pipe' }) => Promise<boolean>;
  rejectLink: (p: { link_id?: string | null; suggestion_fingerprint: string; from_line: string; to_line: string; item_short: string; medium: 'belt' | 'pipe' }) => Promise<boolean>;
  dismissAuditItem: (fingerprint: string) => Promise<boolean>;
};

/**
 * Runs an action. Resolves `'done'` when its command was written, `'opened'` when it only opened
 * a flow (confirm modal, drawing), `'failed'` otherwise.
 */
export async function runAuditAction(action: AuditAction, item: AuditItem, deps: AuditActionDeps): Promise<'done' | 'opened' | 'failed'> {
  const d = item.detail;
  const ok = (p: Promise<boolean>) => p.then((r) => (r ? ('done' as const) : ('failed' as const)));
  switch (action.id) {
    case 'dismiss':
      return ok(deps.dismissAuditItem(item.fingerprint));
    case 'confirm_line':
      deps.confirmLine(item);
      return 'opened';
    case 'add_to_line':
      return d?.kind === 'suggestion' && action.target ? ok(deps.assignMachinesToLine(action.target, d.member_keys)) : 'failed';
    case 'split_line': {
      if (d?.kind !== 'line_split' || d.parts.length < 2) return 'failed';
      const [a, ...rest] = d.parts;
      return ok(deps.splitLine(d.line_id, [...a.member_keys], rest.flatMap((p) => p.member_keys)));
    }
    case 'merge_lines':
      return d?.kind === 'lines_merged' ? ok(deps.mergeLines(d.line_ids, d.member_keys)) : 'failed';
    case 'archive_line':
      return d?.kind === 'line' ? ok(deps.archiveLine(d.line_id)) : 'failed';
    case 'clear_override':
      return d?.kind === 'overrides' && d.scope === 'membership' ? ok(deps.clearMachineOverrides(d.owner_id, d.machine_keys)) : 'failed';
    case 'draw_factory':
      if (d?.kind !== 'machines') return 'failed';
      deps.drawFactoryAt(d.center);
      return 'opened';
    case 'storage_pass_through':
    case 'storage_endpoint':
      return d?.kind === 'storage' ? ok(deps.setStorageRole(d.machine_key, action.id === 'storage_endpoint' ? 'endpoint' : 'pass_through')) : 'failed';
    case 'confirm_link':
    case 'reject_link': {
      if (d?.kind !== 'link' || !d.suggestion_fingerprint) return 'failed';
      const p = { suggestion_fingerprint: d.suggestion_fingerprint, from_line: d.from_line_id, to_line: d.to_line_id, item_short: d.item_short, medium: d.medium };
      return ok(action.id === 'confirm_link' ? deps.confirmLink(p) : deps.rejectLink({ ...p, link_id: d.link_id ?? null }));
    }
    case 'remove_link':
      return d?.kind === 'link' && d.link_id
        ? ok(deps.rejectLink({ link_id: d.link_id, suggestion_fingerprint: d.suggestion_fingerprint ?? '', from_line: d.from_line_id, to_line: d.to_line_id, item_short: d.item_short, medium: d.medium }))
        : 'failed';
  }
}
