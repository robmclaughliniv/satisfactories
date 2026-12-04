// Phase 3 track 1c: the audit tray (one card per open item, with one-tap actions), the world
// overview (factories with their counts, plus "Outside factories"), and the import modal's
// "What changed" step. Loaded lazily: display names pull the reference data.
import { useMemo, useState, type CSSProperties } from 'react';
import type { AuditItem, FactoryChangeSummary } from '@satisfactories/model';
import { AUDIT_ITEM_TYPES } from '@satisfactories/model';
import type { FactoryLine } from '@satisfactories/snapshot-store';
import { useActions, useStore } from '../state/store';
import { useLineDecisions } from '../decisions/useLineDecisions';
import { useFactoryShapes } from '../decisions/useFactoryShapes';
import { ConfirmLineModal, smallBtn } from '../fromSave/LinesSection';
import { confirmPayload } from '../fromSave/lineState';
import { machineDisplayName, recipeDisplayName } from '../map/layers/machinesData';
import { SG } from '../components/bits';
import {
  AUDIT_TYPE_LABEL,
  auditActions,
  auditFocus,
  bulkAcceptable,
  bulkLabels,
  bulkLinePayloads,
  bulkLinkPayloads,
  bulkTransportLinkPayloads,
  runAuditAction,
  type AuditAction,
  type AuditActionDeps,
} from './actions';
import { closeAuditOverview, requestAuditMap, useAuditUi } from './uiState';
import { useWorldAudit, type WorldAudit } from './useAudit';
import { fmtRate, itemName, summaryText, summaryWeight } from './summary';

const primaryBtn: CSSProperties = { ...smallBtn, borderColor: '#F5882E', color: '#F5A95B' };
const muted: CSSProperties = { fontSize: 11, color: '#7B828D' };
/** Cards shown per type group before "Show N more". */
export const GROUP_PAGE = 25;


/** The building class in a save key (`…PersistentLevel.Build_SmelterMk1_C_123` → `Build_SmelterMk1_C`). */
export function classOfKey(key: string): string {
  return /(Build_[A-Za-z0-9]+_C)/.exec(key)?.[1] ?? '';
}

/**
 * The suggestion a "New line found" item stands for: the factory's real one when it's loaded (its
 * manifolds go in the line's signature), else one built from the item.
 */
export function suggestionForItem(item: AuditItem | null, suggestions?: readonly FactoryLine[] | null): FactoryLine | null {
  const d = item?.detail;
  if (!item || d?.kind !== 'suggestion') return null;
  const real = suggestions?.find((s) => s.fingerprint === d.suggestion_fingerprint);
  if (real) return real;
  return {
    fingerprint: d.suggestion_fingerprint,
    recipe_short: d.recipe_short,
    recipe_name: recipeDisplayName(d.recipe_short) ?? d.recipe_short,
    machine_class: classOfKey(d.member_keys[0] ?? ''),
    member_keys: d.member_keys,
    outside: 0,
    flags: [],
    products: {},
    powerMW: 0,
    input_manifolds: [],
    output_manifolds: [],
    center: { x: 0, y: 0 },
  };
}

function itemKeys(item: AuditItem): string[] {
  return auditFocus(item, {}).keys;
}

/** A short line of facts: recipe, machines by class. */
function facts(item: AuditItem): string {
  const d = item.detail;
  const parts: string[] = [];
  const recipe = d && 'recipe_short' in d ? d.recipe_short : null;
  if (recipe) parts.push(recipeDisplayName(recipe) ?? recipe);
  if (d?.kind === 'transport_link') {
    const ends = d.terminal_keys?.length ?? 0;
    if (ends) parts.push(`${ends} terminal${ends > 1 ? 's' : ''}`);
    parts.push(`${itemName(d.item_short)} by ${d.medium}`);
    if (d.measured_rate != null) parts.push(`about ${Math.round(d.measured_rate)}/min measured`);
  } else if (d?.kind === 'machines') {
    parts.push(
      Object.entries(d.byClass)
        .map(([c, n]) => `${n} × ${machineDisplayName(c)}`)
        .join(', '),
    );
  } else {
    const keys = itemKeys(item);
    if (keys.length) parts.push(`${keys.length} machine${keys.length > 1 ? 's' : ''}`);
  }
  if (d?.kind === 'link') parts.push(`${itemName(d.item_short)} by ${d.medium}`);
  return parts.join(' · ');
}

/** The commands the cards dispatch, plus the flows they open. */
function useAuditDeps(worldId: string, onConfirm: (item: AuditItem) => void): AuditActionDeps {
  const a = useActions();
  const { up } = useStore();
  const shapes = useFactoryShapes(worldId);
  return {
    confirmLine: onConfirm,
    assignMachinesToLine: a.assignMachinesToLine,
    splitLine: a.splitLine,
    mergeLines: a.mergeLines,
    archiveLine: a.archiveLine,
    // Only the overrides that still exist: one cleared elsewhere has nothing left to clear.
    clearMachineOverrides: (fid, keys) => {
      const s = shapes.byId[fid];
      const have = keys.filter((k) => s && (s.include.includes(k) || s.exclude.includes(k)));
      return have.length ? a.clearMachineOverrides(fid, have) : Promise.resolve(true);
    },
    setStorageRole: a.setStorageRole,
    confirmLink: a.confirmLink,
    rejectLink: a.rejectLink,
    confirmTransportLink: a.confirmTransportLink,
    rejectTransportLink: a.rejectTransportLink,
    dismissAuditItem: a.dismissAuditItem,
    drawFactoryAt: (center) => {
      requestAuditMap({ worldId, fingerprint: 'draw', keys: [], center, factoryId: null, draw: true });
      closeAuditOverview();
      up({ screen: 'map', mapLock: null, selFactory: null });
    },
  };
}

function showOnMap(worldId: string, item: AuditItem, currentLineMembers: Record<string, string[]>, up: ReturnType<typeof useStore>['up']) {
  const f = auditFocus(item, currentLineMembers);
  requestAuditMap({ worldId, fingerprint: item.fingerprint, keys: f.keys, center: f.center, factoryId: item.factory_id ?? null, draw: false });
  closeAuditOverview();
  up({ screen: 'map', mapLock: item.factory_id ? { type: 'factory', id: item.factory_id } : null });
}

export function AuditCard({
  item,
  actions,
  onAction,
  onShow,
  shown,
}: {
  item: AuditItem;
  actions: AuditAction[];
  onAction: (a: AuditAction) => Promise<'done' | 'opened' | 'failed'>;
  onShow: () => void;
  shown: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const f = facts(item);
  return (
    <div
      data-testid="audit-card"
      data-type={item.type}
      data-fingerprint={item.fingerprint}
      style={{ border: `1px solid ${shown ? '#F5882E' : '#20242D'}`, borderRadius: 8, padding: '7px 9px', background: '#0F1116', display: 'flex', flexDirection: 'column', gap: 4 }}
    >
      <div style={{ fontSize: 12, color: '#E7E9ED', lineHeight: 1.35 }}>{item.message}</div>
      {f && <div style={muted}>{f}</div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 2 }}>
        <button type="button" data-testid="audit-show" style={smallBtn} onClick={onShow}>
          Show on map
        </button>
        {actions.map((a) => (
          <button
            key={a.id + (a.target ?? '')}
            type="button"
            data-testid="audit-action"
            data-action={a.id}
            disabled={busy}
            style={a.primary ? primaryBtn : smallBtn}
            onClick={async () => {
              setBusy(true);
              setFailed(false);
              const r = await onAction(a);
              setBusy(false);
              if (r === 'failed') setFailed(true);
            }}
          >
            {a.label}
          </button>
        ))}
      </div>
      {failed && (
        <div data-testid="audit-action-failed" style={{ fontSize: 11, color: '#E5604D' }}>
          That didn't go through. The item may be out of date; it updates after the next check.
        </div>
      )}
    </div>
  );
}

/** Cards grouped by type in tray order, each group paged. */
export function AuditCardList({
  worldId,
  items,
  audit,
  suggestions,
}: {
  worldId: string;
  items: AuditItem[];
  audit: WorldAudit;
  /** The factory's current suggestions, so "Confirm as new line" can carry the real signature. */
  suggestions?: readonly FactoryLine[] | null;
}) {
  const { up } = useStore();
  const ui = useAuditUi();
  const { lines } = useLineDecisions(worldId);
  const [confirming, setConfirming] = useState<AuditItem | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const deps = useAuditDeps(worldId, setConfirming);
  const { confirmLine } = useActions();
  const lineName = useMemo(() => {
    const m = new Map(lines.map((l) => [l.id, l.name]));
    return (id: string) => m.get(id) ?? null;
  }, [lines]);
  const groups = useMemo(() => {
    const by = new Map<string, AuditItem[]>();
    for (const i of items) {
      const g = by.get(i.type) ?? [];
      g.push(i);
      by.set(i.type, g);
    }
    return AUDIT_ITEM_TYPES.filter((t) => by.has(t)).map((t) => ({ type: t, items: by.get(t)! }));
  }, [items]);

  const act = async (item: AuditItem, a: AuditAction) => {
    const r = await runAuditAction(a, item, deps);
    // Hidden until the reconcile that saw the write, so a second tap can't write it twice.
    if (r === 'done') audit.hide([item.fingerprint]);
    return r;
  };

  const confirmSuggestion = useMemo(() => suggestionForItem(confirming, suggestions), [confirming, suggestions]);

  return (
    <div data-testid="audit-list" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {groups.map((g) => {
        const all = open[g.type];
        const shown = all ? g.items : g.items.slice(0, GROUP_PAGE);
        return (
          <div key={g.type} data-testid="audit-group" data-type={g.type} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ fontSize: 10, color: '#8A909A' }}>
              {AUDIT_TYPE_LABEL[g.type]} <span style={{ color: '#5E646E' }}>{g.items.length}</span>
            </div>
            <BulkAccept type={g.type} items={g.items} audit={audit} suggestions={suggestions} />
            {shown.map((i) => (
              <AuditCard
                key={i.fingerprint}
                item={i}
                actions={auditActions(i, lineName)}
                onAction={(a) => act(i, a)}
                onShow={() => showOnMap(worldId, i, audit.currentLineMembers, up)}
                shown={ui.mapRequest?.fingerprint === i.fingerprint}
              />
            ))}
            {!all && g.items.length > GROUP_PAGE && (
              <button type="button" style={smallBtn} onClick={() => setOpen((o) => ({ ...o, [g.type]: true }))}>
                Show {g.items.length - GROUP_PAGE} more
              </button>
            )}
          </div>
        );
      })}
      {confirming && confirmSuggestion && confirming.factory_id && (
        <ConfirmLineModal
          suggestion={confirmSuggestion}
          factoryName=""
          onClose={() => setConfirming(null)}
          onConfirm={async (name, section) => {
            const item = confirming;
            setConfirming(null);
            const ok = await confirmLine(confirmPayload(item.factory_id!, confirmSuggestion, name, section));
            if (ok) audit.hide([item.fingerprint]);
          }}
        />
      )}
    </div>
  );
}

/**
 * "Accept all N" for a group of new lines or links to confirm: asks once with the count, then
 * writes every one in one batch (one transaction). New lines take their recipe's name, as the
 * confirm modal would offer. Covers the whole group, not just the cards shown.
 */
export function BulkAccept({
  type,
  items,
  audit,
  suggestions,
}: {
  type: AuditItem['type'];
  items: AuditItem[];
  audit: WorldAudit;
  suggestions?: readonly FactoryLine[] | null;
}) {
  const { confirmLines, confirmLinks, confirmTransportLinks } = useActions();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const acceptable = useMemo(() => bulkAcceptable(items), [items]);
  const labels = bulkLabels(type, acceptable.length);
  if (!labels) return null;
  const run = async () => {
    setBusy(true);
    setFailed(false);
    const ok =
      type === 'line_unmatched'
        ? await confirmLines(bulkLinePayloads(acceptable, (i) => suggestionForItem(i, suggestions)))
        : type === 'transport_link_unconfirmed'
          ? await confirmTransportLinks(bulkTransportLinkPayloads(acceptable))
          : await confirmLinks(bulkLinkPayloads(acceptable));
    setBusy(false);
    setAsking(false);
    if (ok) audit.hide(acceptable.map((i) => i.fingerprint));
    else setFailed(true);
  };
  return (
    <div data-testid="audit-bulk" data-type={type} data-count={acceptable.length} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {!asking ? (
        <button type="button" data-testid="audit-bulk-accept" style={{ ...primaryBtn, alignSelf: 'flex-start' }} onClick={() => (setFailed(false), setAsking(true))}>
          {labels.button}
        </button>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 11.5, color: '#E7E9ED' }}>
          <span data-testid="audit-bulk-question">{labels.question}</span>
          <button type="button" data-testid="audit-bulk-confirm" disabled={busy} style={primaryBtn} onClick={() => void run()}>
            {busy ? 'Confirming…' : 'Confirm all'}
          </button>
          <button type="button" data-testid="audit-bulk-cancel" disabled={busy} style={smallBtn} onClick={() => setAsking(false)}>
            Cancel
          </button>
        </div>
      )}
      {asking && type === 'line_unmatched' && <div style={muted}>Each line is named after its recipe. You can rename any of them later.</div>}
      {failed && (
        <div data-testid="audit-bulk-failed" style={{ fontSize: 11, color: '#E5604D' }}>
          That didn't go through, so nothing was confirmed. The list may be out of date; it updates after the next check.
        </div>
      )}
    </div>
  );
}

export function EmptyAudit() {
  return (
    <div data-testid="audit-empty" style={{ fontSize: 12, color: '#5BCB86' }}>
      All clear. Nothing to review.
    </div>
  );
}

/** The tray in a factory's panel (map sidebar and factory screen). Nothing until reconcile has run. */
export function FactoryAuditTray({
  worldId,
  factoryId,
  factories,
  suggestions,
}: {
  worldId: string;
  factoryId: string;
  factories: readonly { id: string; name: string }[];
  suggestions?: readonly FactoryLine[] | null;
}) {
  const audit = useWorldAudit(worldId, factories);
  if (!audit.ready) return null;
  const items = audit.byFactory[factoryId] ?? [];
  return (
    <div data-testid="audit-tray" data-count={items.length} style={{ border: '1px solid #2A2614', background: '#100F0B', borderRadius: 9, padding: '10px 11px', marginBottom: 16 }}>
      <div style={{ fontSize: 10, letterSpacing: '.06em', textTransform: 'uppercase', color: '#F5D25B', marginBottom: 8 }}>
        Review <span style={{ color: '#5E646E' }}>{items.length}</span>
      </div>
      {items.length === 0 ? <EmptyAudit /> : <AuditCardList worldId={worldId} items={items} audit={audit} suggestions={suggestions} />}
    </div>
  );
}

/** The world overview: every factory with its open count, then the items outside factories. */
export function AuditOverview({ worldId, factories }: { worldId: string; factories: readonly { id: string; name: string; color?: string }[] }) {
  const audit = useWorldAudit(worldId, factories);
  const { up } = useStore();
  const rows = factories
    .map((f) => ({ f, n: audit.byFactory[f.id]?.length ?? 0 }))
    .sort((a, b) => b.n - a.n || a.f.name.localeCompare(b.f.name));
  return (
    <div onClick={closeAuditOverview} style={{ position: 'fixed', inset: 0, background: 'rgba(6,7,9,.55)', zIndex: 80, display: 'flex', justifyContent: 'flex-end' }}>
      <div
        role="dialog"
        aria-label="Review"
        data-testid="audit-overview"
        data-total={audit.total}
        onClick={(e) => e.stopPropagation()}
        style={{ width: 400, maxWidth: '100vw', height: '100%', background: '#101218', borderLeft: '1px solid #262B34', display: 'flex', flexDirection: 'column' }}
      >
          <div style={{ padding: '14px 16px', borderBottom: '1px solid #1C2027', display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ fontFamily: SG, fontWeight: 600, fontSize: 16, flex: 1 }}>
            Review <span style={{ color: '#7B828D', fontWeight: 500 }}>{audit.total}</span>
          </div>
          <span data-testid="audit-overview-close" onClick={closeAuditOverview} style={{ color: '#6B7280', cursor: 'pointer', fontSize: 20 }} aria-label="Close">
            ×
          </span>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {!audit.ready && <div style={muted}>Nothing to review until a save is linked and read.</div>}
          {audit.ready && audit.total === 0 && <EmptyAudit />}
          {audit.ready && audit.total > 0 && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 10, letterSpacing: '.06em', textTransform: 'uppercase', color: '#8A909A' }}>Factories</div>
                {rows.map(({ f, n }) => (
                  <button
                    key={f.id}
                    type="button"
                    data-testid="audit-overview-factory"
                    data-factory-id={f.id}
                    data-count={n}
                    onClick={() => {
                      closeAuditOverview();
                      up({ screen: 'map', mapLock: { type: 'factory', id: f.id }, mapFocus: { type: 'factory', id: f.id } });
                    }}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'transparent', border: '1px solid #1E222B', borderRadius: 7, padding: '6px 9px', color: '#E7E9ED', cursor: 'pointer', textAlign: 'left' }}
                  >
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: f.color ?? '#F5882E' }} />
                    <span style={{ flex: 1, fontSize: 12.5 }}>{f.name}</span>
                    <span style={{ fontSize: 12, color: n ? '#F5D25B' : '#5BCB86' }}>{n ? n : 'clear'}</span>
                  </button>
                ))}
              </div>
              <div data-testid="audit-outside" data-count={audit.outside.length} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 10, letterSpacing: '.06em', textTransform: 'uppercase', color: '#8A909A' }}>
                  Outside factories <span style={{ color: '#5E646E' }}>{audit.outside.length}</span>
                </div>
                {audit.outside.length === 0 ? <div style={muted}>Every machine is in a factory.</div> : <AuditCardList worldId={worldId} items={audit.outside} audit={audit} />}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Factories shown before "Show all" in the import modal. */
export const WHAT_CHANGED_TOP = 5;

/** The import modal's "What changed" step for the linked world. */
export function WhatChangedStep({ worldId, factories, onReview }: { worldId: string; factories: readonly { id: string; name: string }[]; onReview: () => void }) {
  const audit = useWorldAudit(worldId, factories);
  const [all, setAll] = useState(false);
  const names = new Map(factories.map((f) => [f.id, f.name]));
  if (!audit.summaries) return null;
  const changed = audit.summaries.filter((s) => !s.unchanged && names.has(s.factory_id)).sort((a, b) => summaryWeight(b) - summaryWeight(a) || names.get(a.factory_id)!.localeCompare(names.get(b.factory_id)!));
  const shown = all ? changed : changed.slice(0, WHAT_CHANGED_TOP);
  return (
    <div data-testid="import-what-changed" data-changed={changed.length} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
      <div style={{ fontSize: 10, letterSpacing: '.08em', textTransform: 'uppercase', color: '#8A909A' }}>What changed</div>
      {changed.length === 0 && <div style={{ fontSize: 12.5, color: '#C2C8D2' }}>No factory changed since the last import.</div>}
      {shown.map((s) => (
        <div key={s.factory_id} data-testid="change-summary-row" data-factory-id={s.factory_id} style={{ fontSize: 12, lineHeight: 1.4 }}>
          <b style={{ color: '#E7E9ED' }}>{names.get(s.factory_id)}</b> <span style={{ color: '#C2C8D2' }}>{summaryText(s)}</span>
          {s.line_rates.map((l) => (
            <div key={l.line_id} style={{ ...muted, paddingLeft: 10 }}>
              {l.name}: {l.rates.map((r) => `${itemName(r.item_short)} ${fmtRate(r.before)} → ${fmtRate(r.after)}/min`).join(', ')}
            </div>
          ))}
        </div>
      ))}
      {!all && changed.length > WHAT_CHANGED_TOP && (
        <button type="button" data-testid="change-summary-show-all" style={{ ...smallBtn, alignSelf: 'flex-start' }} onClick={() => setAll(true)}>
          Show all {changed.length}
        </button>
      )}
      {audit.ready && (
        <button type="button" data-testid="review-items" data-count={audit.total} style={{ ...primaryBtn, alignSelf: 'flex-start', fontSize: 12, padding: '5px 11px' }} onClick={onReview}>
          {audit.total ? `Review ${audit.total} item${audit.total > 1 ? 's' : ''}` : 'All clear. Nothing to review.'}
        </button>
      )}
    </div>
  );
}
