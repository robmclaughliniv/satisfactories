// Phase 3 track 1b: line management in the factory's "From save" section. Confirm a suggested line
// (name and section label), then rename, archive, split or merge the confirmed lines; confirm or
// reject the belt and pipe links between them; mark storage as pass-through or an endpoint. Every
// change is one decisions command (`confirmLine`, `splitLine`, …); nothing here writes anything else.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { FactoryLine, FactoryMachineRate, MemberMachine } from '@satisfactories/snapshot-store';
import { getItem } from '@satisfactories/reference';
import { machineDisplayName, recipeDisplayName } from '../map/layers/machinesData';
import { MONO } from '../components/bits';
import { confirmDefaults, confirmPayload, lineHighlightKey, lineNotes, lineTotals, mergeCandidates, splitProblem, toggleSplitPart, type FactoryLineState, type LineView, type LinkView, type SplitDraft } from './lineState';

export type LineActions = {
  confirmLine: (p: ReturnType<typeof confirmPayload>) => unknown;
  renameLine: (lineId: string, name: string) => unknown;
  archiveLine: (lineId: string) => unknown;
  splitLine: (lineId: string, keysA: string[], keysB: string[]) => unknown;
  mergeLines: (lineIds: string[], keepKeys?: string[]) => unknown;
  confirmLink: (p: { suggestion_fingerprint: string; from_line: string; to_line: string; item_short: string; medium: 'belt' | 'pipe' }) => unknown;
  rejectLink: (p: { link_id?: string | null; suggestion_fingerprint: string; from_line: string; to_line: string; item_short: string; medium: 'belt' | 'pipe' }) => unknown;
  setStorageRole: (key: string, role: 'pass_through' | 'endpoint') => unknown;
};

export type { SplitDraft } from './lineState';


const muted: CSSProperties = { fontSize: 11, color: '#5E646E', fontStyle: 'italic' };
const rowStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  padding: '6px 8px',
  borderRadius: 6,
  background: '#0F1116',
  border: '1px solid #1A1E25',
  fontSize: 11.5,
};
export const smallBtn: CSSProperties = {
  background: 'transparent',
  border: '1px solid #2A2F39',
  borderRadius: 6,
  color: '#C2C8D2',
  fontSize: 10.5,
  padding: '2px 7px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};
export const primaryBtn: CSSProperties = { ...smallBtn, borderColor: '#F5882E', color: '#F5A95B' };
const chip = (on: boolean): CSSProperties => ({ ...smallBtn, borderColor: on ? '#F5882E' : '#2A2F39', color: on ? '#F5A95B' : '#C2C8D2', background: on ? '#1E1710' : 'transparent' });
const textInput: CSSProperties = {
  background: '#0C0D11',
  border: '1px solid #2A2F39',
  borderRadius: 6,
  color: '#E7E9ED',
  padding: '5px 7px',
  fontSize: 12,
  width: '100%',
  boxSizing: 'border-box',
};
const subhead: CSSProperties = { fontSize: 10.5, color: '#8A909A', margin: '10px 0 5px' };

const keySuffix = (key: string) => key.slice(key.lastIndexOf('_') + 1);
const itemName = (cls: string) => getItem(cls)?.displayName ?? cls;
const perMin = (v: number) => `${v.toLocaleString('en-US', { maximumFractionDigits: v < 10 ? 2 : 1 })}/min`;
const pct = (clock: number) => `${(clock * 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
const mw = (v: number) => `${v.toLocaleString('en-US', { maximumFractionDigits: v < 10 ? 1 : 0 })} MW`;

// ---- Confirm modal ------------------------------------------------------------------------------

export function ConfirmLineModal({ suggestion, factoryName, onConfirm, onClose }: { suggestion: FactoryLine; factoryName: string; onConfirm: (name: string, sectionLabel: string) => void; onClose: () => void }) {
  const d = confirmDefaults(suggestion);
  const [name, setName] = useState(d.name);
  const [section, setSection] = useState(d.section_label);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameRef.current?.select();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), onClose());
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  const submit = () => onConfirm(name, section);
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(6,7,9,.72)', backdropFilter: 'blur(3px)', zIndex: 90, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <form
        role="dialog"
        aria-label="Confirm line"
        data-testid="confirm-line-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        style={{ width: 380, maxWidth: 'calc(100vw - 32px)', background: '#13151A', border: '1px solid #2A2F39', borderRadius: 12, padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <div style={{ fontSize: 14, color: '#E7E9ED', fontWeight: 600 }}>Confirm line in {factoryName}</div>
        <div style={{ fontSize: 11.5, color: '#8A909A' }}>
          {suggestion.member_keys.length} × {machineDisplayName(suggestion.machine_class)} on {suggestion.recipe_name}
        </div>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 10.5, color: '#8A909A' }}>
          Name
          <input ref={nameRef} data-testid="confirm-line-name" value={name} onChange={(e) => setName(e.target.value)} style={textInput} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 10.5, color: '#8A909A' }}>
          Section label
          <input data-testid="confirm-line-section" value={section} onChange={(e) => setSection(e.target.value)} style={textInput} />
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" onClick={onClose} style={smallBtn}>
            Cancel
          </button>
          <button type="submit" data-testid="confirm-line-submit" style={primaryBtn}>
            Confirm line
          </button>
        </div>
      </form>
    </div>
  );
}

// ---- Confirmed lines ------------------------------------------------------------------------------

function ConfirmedLine({
  v,
  state,
  suggestion,
  rates,
  machines,
  highlighted,
  onHighlight,
  actions,
  split,
  onSplit,
}: {
  v: LineView;
  state: FactoryLineState;
  suggestion: FactoryLine | null;
  rates: Record<string, FactoryMachineRate> | undefined;
  machines: Record<string, MemberMachine>;
  highlighted: boolean;
  onHighlight?: (key: string | null) => void;
  actions: LineActions;
  split: SplitDraft | null;
  onSplit: (d: SplitDraft | null) => void;
}) {
  const { line } = v;
  const [open, setOpen] = useState(false);
  const splitting = split?.lineId === line.id;
  // rates come from the line's own machines, so a split or merged line adds up; the suggestion's
  // figures are only a fallback for data from before machine rates were sent
  const totals = lineTotals(v.current, rates);
  const products: [string, number][] = rates ? totals.products : suggestion ? Object.entries(suggestion.products).sort((a, b) => b[1] - a[1]) : [];
  const notes = lineNotes(v);

  return (
    <div data-testid="confirmed-line" data-line-id={line.id} data-count={v.current.length} data-matched={v.matched ?? ''} style={{ ...rowStyle, borderColor: highlighted || splitting ? '#F5882E' : '#1A1E25' }}>
      <button
        type="button"
        data-testid="line-toggle"
        aria-expanded={open}
        disabled={v.current.length === 0}
        onClick={() => setOpen((x) => !x)}
        style={{ all: 'unset', display: 'flex', flexDirection: 'column', gap: 4, cursor: v.current.length ? 'pointer' : 'default' }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <span data-testid="confirmed-line-name" style={{ flex: 1, minWidth: 0, color: '#E7E9ED', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {line.name}
          </span>
          <span style={{ fontFamily: MONO, color: '#E7E9ED' }}>{v.current.length}</span>
          {v.current.length > 0 && <span style={{ color: '#5E646E', fontSize: 10 }}>{open ? '▾' : '▸'}</span>}
        </div>
        <div data-testid="confirmed-line-notes" style={{ fontSize: 10.5, color: '#8A909A' }}>
          {recipeDisplayName(line.recipe_short) ?? line.recipe_short}
          {line.section_label && line.section_label !== line.name && <span style={{ color: '#5E646E' }}> · {line.section_label}</span>}
          {notes.map((n) => (
            <span key={n.text} style={{ color: n.tone === 'warn' ? '#F5D25B' : '#B48CF0' }}> · {n.text}</span>
          ))}
        </div>
        {products.length > 0 && (
          <div data-testid="confirmed-line-rates" style={{ fontSize: 10.5, color: '#5BCB86', fontFamily: MONO }}>
            {products.map(([i, r]) => `${itemName(i)} ${perMin(r)}`).join(' · ')}
          </div>
        )}
      </button>
      {open && v.current.length > 0 && <LineDetail v={v} totals={totals} rates={rates} machines={machines} />}
      <LineTools v={v} state={state} machines={machines} highlighted={highlighted} onHighlight={onHighlight} actions={actions} split={split} onSplit={onSplit} />
    </div>
  );
}

/**
 * A confirmed line's actions: show on map, rename, split, merge, archive, with their editors.
 * Shared by the map's line cards and the factory screen's production lines table.
 */
export function LineTools({
  v,
  state,
  machines,
  highlighted = false,
  onHighlight,
  actions,
  split,
  onSplit,
}: {
  v: LineView;
  state: FactoryLineState;
  machines: Record<string, MemberMachine>;
  highlighted?: boolean;
  onHighlight?: (key: string | null) => void;
  actions: LineActions;
  split: SplitDraft | null;
  onSplit: (d: SplitDraft | null) => void;
}) {
  const { line } = v;
  const [mode, setMode] = useState<'idle' | 'rename' | 'merge'>('idle');
  const [name, setName] = useState(line.name);
  const [mergeWith, setMergeWith] = useState<string[]>([]);
  const candidates = mergeCandidates(state, line);
  const splitting = split?.lineId === line.id;
  const hk = lineHighlightKey(line.id);
  return (
    <>
      {mode === 'idle' && !splitting && (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {onHighlight && v.current.length > 0 && (
            <button type="button" data-testid="line-show" style={chip(highlighted)} onClick={() => onHighlight(highlighted ? null : hk)}>
              {highlighted ? 'Hide on map' : 'Show on map'}
            </button>
          )}
          <button type="button" data-testid="line-rename" style={smallBtn} onClick={() => (setName(line.name), setMode('rename'))}>
            Rename
          </button>
          {v.current.length >= 2 && (
            <button type="button" data-testid="line-split" style={smallBtn} onClick={() => onSplit({ lineId: line.id, b: [] })}>
              Split
            </button>
          )}
          {candidates.length > 0 && (
            <button type="button" data-testid="line-merge" style={smallBtn} onClick={() => (setMergeWith([]), setMode('merge'))}>
              Merge
            </button>
          )}
          <button type="button" data-testid="line-archive" style={smallBtn} onClick={() => void actions.archiveLine(line.id)}>
            Archive
          </button>
        </div>
      )}

      {mode === 'rename' && (
        <form
          style={{ display: 'flex', gap: 4 }}
          onSubmit={(e) => {
            e.preventDefault();
            const n = name.trim();
            if (n && n !== line.name) void actions.renameLine(line.id, n);
            setMode('idle');
          }}
        >
          <input data-testid="line-rename-input" autoFocus value={name} onChange={(e) => setName(e.target.value)} style={{ ...textInput, padding: '3px 6px', fontSize: 11.5 }} />
          <button type="submit" data-testid="line-rename-save" style={primaryBtn} disabled={!name.trim()}>
            Save
          </button>
          <button type="button" style={smallBtn} onClick={() => setMode('idle')}>
            Cancel
          </button>
        </form>
      )}

      {mode === 'merge' && (
        <div data-testid="line-merge-picker" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 10.5, color: '#8A909A' }}>Merge into {line.name} (same recipe only):</div>
          {candidates.map((c) => (
            <label key={c.line.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11 }}>
              <input
                type="checkbox"
                data-testid="line-merge-option"
                data-line-id={c.line.id}
                checked={mergeWith.includes(c.line.id)}
                onChange={(e) => setMergeWith((cur) => (e.target.checked ? [...cur, c.line.id] : cur.filter((x) => x !== c.line.id)))}
              />
              {c.line.name} <span style={{ color: '#5E646E', fontFamily: MONO }}>{c.current.length} machines</span>
            </label>
          ))}
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              type="button"
              data-testid="line-merge-apply"
              style={{ ...primaryBtn, opacity: mergeWith.length ? 1 : 0.5 }}
              disabled={mergeWith.length === 0}
              onClick={() => {
                const keep = new Set(v.current);
                for (const c of candidates) if (mergeWith.includes(c.line.id)) for (const k of c.current) keep.add(k);
                void actions.mergeLines([line.id, ...mergeWith], [...keep].sort());
                setMode('idle');
              }}
            >
              {mergeWith.length === 0 ? 'Pick lines to merge' : `Merge ${mergeWith.length + 1} lines`}
            </button>
            <button type="button" style={smallBtn} onClick={() => setMode('idle')}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {splitting && split && <SplitEditor v={v} machines={machines} split={split} onSplit={onSplit} actions={actions} />}
    </>
  );
}

export function LineDetail({ v, totals, rates, machines }: { v: LineView; totals: ReturnType<typeof lineTotals>; rates: Record<string, FactoryMachineRate> | undefined; machines: Record<string, MemberMachine> }) {
  const rows = (label: string, xs: [string, number][], color: string) =>
    xs.length > 0 && (
      <div style={{ display: 'flex', gap: 6 }}>
        <span style={{ width: 44, color: '#8A909A' }}>{label}</span>
        <span style={{ flex: 1, color, fontFamily: MONO }}>{xs.map(([i, r]) => `${itemName(i)} ${perMin(r)}`).join(' · ')}</span>
      </div>
    );
  return (
    <div data-testid="line-detail" style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 10.5, borderTop: '1px solid #1A1E25', paddingTop: 5 }}>
      {rates ? (
        <>
          {rows('In', totals.ingredients, '#C2C8D2')}
          {rows('Out', totals.products, '#5BCB86')}
          <div style={{ display: 'flex', gap: 6 }}>
            <span style={{ width: 44, color: '#8A909A' }}>Power</span>
            <span style={{ fontFamily: MONO, color: '#C2C8D2' }}>
              {mw(totals.powerMW)}
              {totals.unknown > 0 && <span style={{ color: '#5E646E' }}> · {totals.unknown} without a figure</span>}
            </span>
          </div>
          {totals.clocks.length > 0 && (
            <div style={{ display: 'flex', gap: 6 }}>
              <span style={{ width: 44, color: '#8A909A' }}>Clock</span>
              <span style={{ fontFamily: MONO, color: '#C2C8D2' }}>{totals.clocks.map(([c, n]) => `${n} at ${pct(c)}`).join(' · ')}</span>
            </div>
          )}
        </>
      ) : (
        <div style={muted}>Rates aren't loaded for this save yet.</div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 160, overflowY: 'auto' }}>
        {v.current.map((k) => {
          const m = machines[k];
          const r = rates?.[k];
          return (
            <div key={k} data-testid="line-detail-machine" data-key={k} style={{ display: 'flex', gap: 6, color: '#C2C8D2' }}>
              <span title={k} style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {m ? machineDisplayName(m.class_short) : 'Machine'} · {keySuffix(k)}
              </span>
              {r && (
                <span style={{ fontFamily: MONO, color: '#8A909A' }}>
                  {pct(r.clock)}
                  {r.boost > 1 && ` ×${r.boost}`}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SplitEditor({ v, machines, split, onSplit, actions }: { v: LineView; machines: Record<string, MemberMachine>; split: SplitDraft; onSplit: (d: SplitDraft | null) => void; actions: LineActions }) {
  const b = new Set(split.b);
  const keysA = v.current.filter((k) => !b.has(k));
  const keysB = v.current.filter((k) => b.has(k));
  const problem = splitProblem(v.current, keysA, keysB);
  const toggle = (k: string, toB: boolean) => onSplit(toggleSplitPart(split, k, toB));
  return (
    <div data-testid="split-editor" data-a={keysA.length} data-b={keysB.length} style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 }}>
      <div style={{ fontSize: 10.5, color: '#8A909A' }}>
        Pick the machines for part B here, or shift-click them on the map. The rest stay in part A.
      </div>
      <div style={{ display: 'flex', gap: 10, fontSize: 10.5, fontFamily: MONO }}>
        <span style={{ color: '#F5A95B' }}>A {keysA.length}</span>
        <span style={{ color: '#5BA8F5' }}>B {keysB.length}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 180, overflowY: 'auto' }}>
        {v.current.map((k) => {
          const inB = b.has(k);
          const m = machines[k];
          return (
            <div key={k} data-testid="split-member" data-key={k} data-part={inB ? 'B' : 'A'} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
              <span title={k} style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: '#C2C8D2' }}>
                {m ? machineDisplayName(m.class_short) : 'Machine'} · {keySuffix(k)}
              </span>
              <button type="button" data-testid="split-to-a" style={chip(!inB)} onClick={() => toggle(k, false)}>
                A
              </button>
              <button type="button" data-testid="split-to-b" style={{ ...chip(inB), ...(inB ? { borderColor: '#5BA8F5', color: '#8EC5FA', background: '#0F1822' } : {}) }} onClick={() => toggle(k, true)}>
                B
              </button>
            </div>
          );
        })}
      </div>
      {problem && <div style={{ fontSize: 10.5, color: '#F5D25B' }}>{problem}</div>}
      <div style={{ display: 'flex', gap: 4 }}>
        <button
          type="button"
          data-testid="split-apply"
          style={{ ...primaryBtn, opacity: problem ? 0.5 : 1 }}
          disabled={!!problem}
          onClick={() => {
            void actions.splitLine(v.line.id, keysA, keysB);
            onSplit(null);
          }}
        >
          Split into two lines
        </button>
        <button type="button" data-testid="split-cancel" style={smallBtn} onClick={() => onSplit(null)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

// ---- Links and storage ----------------------------------------------------------------------------

function LinkRowView({ k, actions }: { k: LinkView; actions: LineActions }) {
  const payload = {
    link_id: k.link_id,
    suggestion_fingerprint: k.suggestion?.fingerprint ?? k.key,
    from_line: k.from.line.id,
    to_line: k.to.line.id,
    item_short: k.item_short,
    medium: k.medium,
  };
  const rate = k.suggestion ? Math.min(k.suggestion.source_rate, k.suggestion.demand_rate) : null;
  return (
    <div data-testid="line-link" data-status={k.status} data-key={k.key} style={{ ...rowStyle, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <span style={{ flex: 1, minWidth: 0, color: k.status === 'rejected' ? '#5E646E' : '#C2C8D2' }}>
        {k.from.line.name} <span style={{ color: '#5E646E' }}>→</span> {k.to.line.name}
        <span style={{ display: 'block', fontSize: 10.5, color: '#8A909A' }}>
          {itemName(k.item_short)} by {k.medium}
          {rate !== null && rate > 0 && <span style={{ fontFamily: MONO }}> · {perMin(rate)}</span>}
        </span>
      </span>
      {k.status !== 'confirmed' && (
        <button type="button" data-testid="link-confirm" style={k.status === 'suggested' ? primaryBtn : smallBtn} onClick={() => void actions.confirmLink(payload)}>
          Confirm
        </button>
      )}
      {k.status !== 'rejected' && (
        <button type="button" data-testid="link-reject" style={smallBtn} onClick={() => void actions.rejectLink(payload)}>
          Reject
        </button>
      )}
      {k.status === 'confirmed' && <span style={{ fontSize: 10, color: '#5BCB86' }}>Confirmed</span>}
      {k.status === 'rejected' && <span style={{ fontSize: 10, color: '#5E646E' }}>Rejected</span>}
    </div>
  );
}

export function StorageRows({ state, actions }: { state: FactoryLineState; actions: LineActions }) {
  if (state.storage.length === 0) return null;
  const names = (vs: LineView[]) => (vs.length ? vs.map((v) => v.line.name).join(', ') : null);
  return (
    <>
      <div style={subhead}>
        Storage on lines <span style={{ color: '#5E646E' }}>{state.storage.length}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {state.storage.map((s) => {
          const from = names(s.fromLines);
          const to = names(s.toLines);
          return (
            <div key={s.key} data-testid="storage-row" data-key={s.key} data-role={s.role ?? ''} style={rowStyle}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <span style={{ flex: 1, color: '#C2C8D2' }}>
                  {machineDisplayName(s.class_short)} · {keySuffix(s.key)}
                </span>
              </div>
              {(from || to) && (
                <div style={{ fontSize: 10.5, color: '#8A909A' }}>
                  {from && <>from {from}</>}
                  {from && to && ' · '}
                  {to && <>to {to}</>}
                </div>
              )}
              <div style={{ display: 'flex', gap: 4 }}>
                <button type="button" data-testid="storage-pass-through" style={chip(s.role === 'pass_through')} onClick={() => s.role !== 'pass_through' && void actions.setStorageRole(s.key, 'pass_through')}>
                  Pass-through
                </button>
                <button type="button" data-testid="storage-endpoint" style={chip(s.role === 'endpoint')} onClick={() => s.role !== 'endpoint' && void actions.setStorageRole(s.key, 'endpoint')}>
                  Endpoint
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

// ---- The section ----------------------------------------------------------------------------------

export default function LinesSection({
  state,
  suggestions,
  rates,
  machines,
  highlighted,
  onHighlight,
  actions,
  split,
  onSplit,
}: {
  state: FactoryLineState;
  /** The factory's wired suggestions (fallback rates when `rates` is missing). */
  suggestions: readonly FactoryLine[];
  /** Per-machine rates (`FactoryLines.machineRates`): a line's totals are summed over its own members. */
  rates?: Record<string, FactoryMachineRate>;
  machines: Record<string, MemberMachine>;
  highlighted: string | null;
  onHighlight?: (key: string | null) => void;
  actions: LineActions;
  split: SplitDraft | null;
  onSplit: (d: SplitDraft | null) => void;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const byFp = new Map(suggestions.map((s) => [s.fingerprint, s]));
  const openLinks = state.links.filter((k) => k.status === 'suggested').length;
  return (
    <div data-testid="lines-section" data-confirmed={state.confirmed.length} data-archived={state.archived.length} data-links={state.links.length}>
      {state.confirmed.length === 0 ? (
        <div style={muted}>No confirmed lines yet. Confirm a suggestion below to start.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {state.confirmed.map((v) => (
            <ConfirmedLine
              key={v.line.id}
              v={v}
              state={state}
              suggestion={v.matched ? byFp.get(v.matched) ?? null : null}
              rates={rates}
              machines={machines}
              highlighted={highlighted === lineHighlightKey(v.line.id)}
              onHighlight={onHighlight}
              actions={actions}
              split={split}
              onSplit={onSplit}
            />
          ))}
        </div>
      )}

      {state.links.length > 0 && (
        <>
          <div style={subhead}>
            Links between lines <span style={{ color: '#5E646E' }}>{state.links.length}</span>
            {openLinks > 0 && <span style={{ color: '#F5D25B' }}> · {openLinks} to review</span>}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {state.links.map((k) => (
              <LinkRowView key={k.key} k={k} actions={actions} />
            ))}
          </div>
        </>
      )}

      <StorageRows state={state} actions={actions} />

      {state.archived.length > 0 && (
        <>
          <button type="button" data-testid="archived-toggle" style={{ ...smallBtn, marginTop: 10 }} onClick={() => setShowArchived((x) => !x)}>
            {showArchived ? 'Hide archived' : `Archived lines ${state.archived.length}`}
          </button>
          {showArchived && (
            <div data-testid="archived-lines" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 5 }}>
              {state.archived.map((v) => (
                <div key={v.line.id} style={{ ...rowStyle, color: '#8A909A' }}>
                  {v.line.name} <span style={{ fontSize: 10.5, color: '#5E646E' }}>{recipeDisplayName(v.line.recipe_short) ?? v.line.recipe_short}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
