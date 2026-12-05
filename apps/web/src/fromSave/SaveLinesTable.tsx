// Rob, Dec 5: an imported factory's production lines in the original production lines view (the
// one a manual factory uses): categories, a table row per line with building, machines, rate and
// power, and an opened row with inputs → outputs and what the line feeds and is fed by. The data is
// the save's lines (`saveLineTable`); every change is the same decisions command the line cards use.
import { useMemo, useState, type CSSProperties } from 'react';
import { getItem } from '@satisfactories/reference';
import { fmt } from '../data/gameData';
import { ItemSquare, MONO, SG } from '../components/bits';
import { machineDisplayName, recipeDisplayName } from '../map/layers/machinesData';
import { useActions } from '../state/store';
import { confirmPayload, type FactoryLineState } from './lineState';
import { ConfirmLineModal, LineDetail, LineTools, StorageRows, primaryBtn, smallBtn } from './LinesSection';
import { saveLineTable, type SaveLineConnection, type SaveLineNames, type SaveLineRow } from './lineTable';
import type { FactorySaveData } from './FactoryFromSave';
import type { FactoryLine, FactoryMachineRate, MemberMachine } from '@satisfactories/snapshot-store';

const names: SaveLineNames = {
  building: machineDisplayName,
  recipe: recipeDisplayName,
  item: (cls) => getItem(cls)?.displayName ?? cls,
};
const itemName = names.item;
const muted: CSSProperties = { fontSize: 11.5, color: '#5E646E', fontStyle: 'italic' };
/** Power in MW, at most one decimal so it fits the column ("300 MW", "1,933.2 MW"). */
const mw = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: 1 })} MW`;
const pct = (clock: number) => `${(clock * 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
const kindChip: Record<SaveLineRow['kind'], { label: string; title: string } | null> = {
  confirmed: null,
  suggested: { label: 'SUGGESTED', title: 'Found in your save, not confirmed yet' },
  unwired: { label: 'NO BELTS', title: 'Machines with this recipe that no belt or pipe connects' },
};

/** "at 100%", or "avg 87.5%" when the machines run at different clocks. */
function clockLabel(row: SaveLineRow): string | null {
  const { clocks } = row.totals;
  if (clocks.length === 0) return null;
  if (clocks.length === 1) return `at ${pct(clocks[0][0])}`;
  const n = clocks.reduce((a, [, c]) => a + c, 0);
  return `avg ${pct(clocks.reduce((a, [clock, c]) => a + clock * c, 0) / n)}`;
}

export function SaveLinesTable({ data, factoryId, factoryName, accent }: { data: FactorySaveData; factoryId: string; factoryName: string; accent: string }) {
  const actions = useActions();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [confirming, setConfirming] = useState<FactoryLine | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const state = data.lineState;
  const machines = data.view?.membership.machines;
  const table = useMemo(
    () => (state && machines ? saveLineTable({ state, lines: data.lines, rates: data.lines?.machineRates, machines, names }) : null),
    [state, machines, data.lines],
  );

  if (data.error) return <div style={{ fontSize: 11.5, color: '#E5604D' }}>Couldn't read the save: {data.error}</div>;
  if (data.linesError) return <div style={{ fontSize: 11.5, color: '#E5604D' }}>Couldn't work out lines: {data.linesError}</div>;
  if (!table || !state || !machines || !data.lines) return <div data-testid="save-lines-loading" style={muted}>Reading the save…</div>;

  return (
    <div
      data-testid="save-lines-table"
      data-confirmed={table.confirmed}
      data-suggested={table.suggested}
      data-archived={state.archived.length}
      data-categories={table.categories.length}
    >
      {(table.suggested > 0 || table.linksToReview > 0) && (
        <div data-testid="save-lines-summary" style={{ fontSize: 11, color: '#8A909A', marginBottom: 10 }}>
          {table.suggested > 0 && (
            <span>
              {table.suggested} {table.suggested === 1 ? 'line' : 'lines'} found in your save but not confirmed yet (marked suggested).
            </span>
          )}
          {table.linksToReview > 0 && (
            <span style={{ color: '#F5D25B' }}>
              {' '}
              {table.linksToReview} {table.linksToReview === 1 ? 'link' : 'links'} between lines to review.
            </span>
          )}
        </div>
      )}
      {table.categories.length === 0 && <div style={muted}>No production machines with a recipe here.</div>}
      {table.categories.map((cat) => (
        <div
          key={`${cat.custom}:${cat.label}`}
          data-testid="save-line-category"
          data-label={cat.label}
          style={{ marginBottom: 16, border: '1px solid #1C2027', borderRadius: 11, overflow: 'hidden', background: '#0F1116' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px', background: '#13151B', borderBottom: '1px solid #1C2027' }}>
            <span style={{ width: 3, height: 15, borderRadius: 2, background: accent }}></span>
            <span style={{ fontFamily: SG, fontWeight: 600, fontSize: 13.5, flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{cat.label}</span>
            <span style={{ fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 5, color: '#8A909A', background: '#15171D', border: '1px solid #262B34', whiteSpace: 'nowrap' }}>
              {cat.rows.length} {cat.rows.length === 1 ? 'line' : 'lines'} · {cat.machines} machines
            </span>
            <span style={{ fontSize: 11, color: '#6B7280', fontFamily: MONO }}>{mw(cat.powerMW)}</span>
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '7px 14px',
              fontSize: 10,
              letterSpacing: '.05em',
              textTransform: 'uppercase',
              color: '#5E646E',
              borderBottom: '1px solid #181B21',
            }}
          >
            <span style={{ width: 18 }}></span>
            <span style={{ flex: 1, minWidth: 70 }}>Production line</span>
            <span data-m-colhide="" style={{ width: 82 }}>Building</span>
            <span style={{ width: 58, textAlign: 'center' }}>Machines</span>
            <span style={{ width: 86, textAlign: 'right' }}>Rate</span>
            <span data-m-colhide="" style={{ width: 66, textAlign: 'right' }}>Power</span>
          </div>
          {cat.rows.map((row) => (
            <LineRow
              key={row.key}
              row={row}
              state={state}
              data={data}
              accent={accent}
              expanded={!!open[row.key]}
              onToggle={() => setOpen((o) => ({ ...o, [row.key]: !o[row.key] }))}
              onConfirm={setConfirming}
              actions={actions}
            />
          ))}
        </div>
      ))}

      <StorageRows state={state} actions={actions} />

      {state.archived.length > 0 && (
        <>
          <button type="button" data-testid="archived-toggle" style={{ ...smallBtn, marginTop: 10 }} onClick={() => setShowArchived((x) => !x)}>
            {showArchived ? 'Hide archived' : `Archived lines ${state.archived.length}`}
          </button>
          {showArchived && (
            <div data-testid="archived-lines" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 5, fontSize: 11.5 }}>
              {state.archived.map((v) => (
                <div key={v.line.id} style={{ color: '#8A909A', padding: '4px 0' }}>
                  {v.line.name} <span style={{ fontSize: 10.5, color: '#5E646E' }}>{recipeDisplayName(v.line.recipe_short) ?? v.line.recipe_short}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {confirming && (
        <ConfirmLineModal
          suggestion={confirming}
          factoryName={factoryName}
          onClose={() => setConfirming(null)}
          onConfirm={(name, section) => {
            void actions.confirmLine(confirmPayload(factoryId, confirming, name, section));
            setConfirming(null);
          }}
        />
      )}
    </div>
  );
}

function LineRow({
  row,
  state,
  data,
  accent,
  expanded,
  onToggle,
  onConfirm,
  actions,
}: {
  row: SaveLineRow;
  state: FactoryLineState;
  data: FactorySaveData;
  accent: string;
  expanded: boolean;
  onToggle: () => void;
  onConfirm: (s: FactoryLine) => void;
  actions: ReturnType<typeof useActions>;
}) {
  const prim = row.primary;
  const rate = prim ? (row.totals.products.find(([i]) => i === prim)?.[1] ?? 0) : 0;
  const chip = kindChip[row.kind];
  const clock = clockLabel(row);
  const toReview = [...row.fedBy, ...row.feeds].filter((c) => c.status === 'suggested').length;
  const machines = data.view?.membership.machines ?? {};
  const rates = data.lines?.machineRates;
  const splitting = data.split?.lineId === row.key;
  return (
    <div
      data-testid="save-line-row"
      data-kind={row.kind}
      data-line-id={row.view ? row.key : ''}
      data-count={row.keys.length}
      style={{ borderBottom: '1px solid #15181E', ...(splitting ? { boxShadow: 'inset 2px 0 0 #F5882E' } : {}) }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 14px', opacity: row.kind === 'confirmed' ? 1 : 0.82 }}>
        <span
          onClick={onToggle}
          style={{ width: 18, textAlign: 'center', cursor: 'pointer', color: '#5E646E', fontSize: 11, display: 'inline-block', transition: 'transform .12s', transform: `rotate(${expanded ? 90 : 0}deg)` }}
        >
          ▸
        </span>
        <button
          type="button"
          data-testid="save-line-toggle"
          aria-expanded={expanded}
          onClick={onToggle}
          title={expanded ? 'Collapse details' : 'Expand details'}
          style={{
            all: 'unset',
            flex: 1,
            minWidth: 70,
            display: 'flex',
            alignItems: 'center',
            gap: 9,
            cursor: 'pointer',
            borderRadius: 6,
            padding: '3px 6px',
            margin: '-3px -6px',
            background: expanded ? '#12141A' : 'transparent',
          }}
        >
          <ItemSquare item={prim ? itemName(prim) : row.recipeName} size={24} radius={6} fontSize={9} />
          <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <span data-testid="save-line-name" style={{ fontWeight: 500, fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {row.name}
            </span>
            {(row.name !== row.recipeName || row.notes.length > 0) && (
              <span data-testid="save-line-notes" style={{ fontSize: 10, color: '#6B7280', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {row.name !== row.recipeName && row.recipeName}
                {row.notes.map((n, i) => (
                  <span key={n.text} style={{ color: n.tone === 'warn' ? '#F5D25B' : '#B48CF0' }}>
                    {(i > 0 || row.name !== row.recipeName) && ' · '}
                    {n.text}
                  </span>
                ))}
              </span>
            )}
          </span>
          {chip && (
            <span title={chip.title} style={{ fontSize: 9, fontWeight: 600, letterSpacing: '.04em', color: '#5BA8F5', border: '1px solid #24405E', background: '#111A24', borderRadius: 4, padding: '1px 5px', flex: '0 0 auto' }}>
              {chip.label}
            </span>
          )}
          {toReview > 0 && (
            <span title="Links to confirm or reject" style={{ fontSize: 9, fontWeight: 600, color: '#F5D25B', border: '1px solid #4A4020', background: '#1E1A10', borderRadius: 4, padding: '1px 5px', flex: '0 0 auto' }}>
              {toReview} {toReview === 1 ? 'LINK' : 'LINKS'}
            </span>
          )}
        </button>
        <span data-m-colhide="" style={{ width: 82, fontSize: 11.5, color: '#9097A1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={row.building}>
          {row.building}
        </span>
        <span data-testid="save-line-count" style={{ width: 58, textAlign: 'center', fontFamily: MONO, fontSize: 12, color: '#E7E9ED' }}>
          {row.keys.length}
        </span>
        <span style={{ width: 86, textAlign: 'right', fontFamily: MONO, fontSize: 12, color: '#5BCB86' }}>
          <span data-testid="save-line-rate">{prim ? `+${fmt(rate)}/m` : '—'}</span>
          {clock && <span className="production-line-efficiency">{clock}</span>}
        </span>
        <span data-m-colhide="" style={{ width: 66, textAlign: 'right', fontFamily: MONO, fontSize: 11.5, color: '#F5A95B', whiteSpace: 'nowrap' }}>
          {mw(row.totals.powerMW)}
        </span>
      </div>
      {expanded && (
        <div data-testid="save-line-detail" style={{ padding: '10px 16px 14px 42px', background: '#0B0C10', borderTop: '1px solid #15181E' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14, flexWrap: 'wrap', marginBottom: 14 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 9, letterSpacing: '.06em', textTransform: 'uppercase', color: '#5E646E' }}>Inputs</span>
              {row.totals.ingredients.map(([item, r]) => (
                <div key={item} style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <ItemSquare item={itemName(item)} />
                  <span style={{ fontSize: 11.5, color: '#C2C8D2' }}>{itemName(item)}</span>
                  <span style={{ fontFamily: MONO, fontSize: 11, color: '#E5604D' }}>{fmt(r)}/m</span>
                </div>
              ))}
              {row.totals.ingredients.length === 0 && <span style={{ fontSize: 11, color: '#5E646E' }}>{rates ? 'Raw / none' : 'Rates not loaded'}</span>}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, color: '#4B515B', paddingTop: 14 }}>
              <span style={{ fontFamily: MONO, fontSize: 10, color: '#6B7280' }}>
                {row.keys.length}× {row.building}
              </span>
              <span style={{ fontSize: 18, color: accent }}>→</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 9, letterSpacing: '.06em', textTransform: 'uppercase', color: '#5E646E' }}>Outputs</span>
              {row.totals.products.map(([item, r]) => (
                <div key={item} style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <ItemSquare item={itemName(item)} />
                  <span style={{ fontSize: 11.5, color: '#C2C8D2' }}>{itemName(item)}</span>
                  <span style={{ fontFamily: MONO, fontSize: 11, color: '#5BCB86' }}>{fmt(r)}/m</span>
                </div>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20, flexWrap: 'wrap', borderTop: '1px solid #15181E', paddingTop: 12, marginBottom: 12 }}>
            <div className="line-connections">
              <Connections title="Fed by" list={row.fedBy} empty="No belts or pipes from another line here." actions={actions} />
              <Connections title="Feeds" list={row.feeds} empty="No belts or pipes to another line here." actions={actions} />
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid #15181E', paddingTop: 12 }}>
            {row.view && (
              <LineTools v={row.view} state={state} machines={machines} actions={actions} split={data.split} onSplit={data.setSplit} />
            )}
            {row.kind === 'suggested' && row.suggestion && (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" data-testid="save-line-confirm" style={primaryBtn} onClick={() => onConfirm(row.suggestion!)}>
                  Confirm line
                </button>
                <span style={{ fontSize: 10.5, color: '#8A909A' }}>Confirm it to rename, split or merge it and to confirm its links.</span>
              </div>
            )}
            {row.kind === 'unwired' && <span style={{ fontSize: 10.5, color: '#8A909A' }}>No belt or pipe connects these machines, so they aren't a line yet.</span>}
            {row.view && row.view.current.length > 0 && (
              <details data-testid="save-line-machines">
                <summary style={{ fontSize: 10.5, color: '#8A909A', cursor: 'pointer' }}>Machines and clocks</summary>
                <div style={{ marginTop: 6 }}>
                  <LineDetailLite row={row} machines={machines} rates={rates} />
                </div>
              </details>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function LineDetailLite({ row, machines, rates }: { row: SaveLineRow; machines: Record<string, MemberMachine>; rates: Record<string, FactoryMachineRate> | undefined }) {
  if (!row.view) return null;
  return <LineDetail v={row.view} totals={row.totals} rates={rates} machines={machines} />;
}

function Connections({ title, list, empty, actions }: { title: string; list: SaveLineConnection[]; empty: string; actions: ReturnType<typeof useActions> }) {
  return (
    <div className="line-connection-column">
      <div className="line-connection-heading">{title}</div>
      {list.map((c) => {
        const k = c.link;
        const payload = k
          ? { link_id: k.link_id, suggestion_fingerprint: k.suggestion?.fingerprint ?? k.key, from_line: k.from.line.id, to_line: k.to.line.id, item_short: k.item_short, medium: k.medium }
          : null;
        return (
          <div key={`${c.key}:${c.other}`} className="line-allocation" data-testid="line-link" data-status={c.status} data-key={c.key}>
            <span style={{ color: c.status === 'rejected' ? '#5E646E' : undefined }}>
              {c.other}
              <small>
                {itemName(c.item_short)} by {c.medium === 'mixed' ? 'belt and pipe' : c.medium}
                {c.status === 'unconfirmed' && ' · confirm both lines to link them'}
              </small>
            </span>
            {c.rate !== null && c.rate > 0 && <span style={{ fontFamily: MONO, color: '#9097A1' }}>{fmt(c.rate)}/m</span>}
            {payload && c.status !== 'confirmed' && (
              <button type="button" data-testid="link-confirm" style={c.status === 'suggested' ? primaryBtn : smallBtn} onClick={() => void actions.confirmLink(payload)}>
                Confirm
              </button>
            )}
            {payload && c.status !== 'rejected' && (
              <button type="button" data-testid="link-reject" style={smallBtn} onClick={() => void actions.rejectLink(payload)}>
                Reject
              </button>
            )}
            {c.status === 'confirmed' && <span style={{ fontSize: 10, color: '#5BCB86' }}>Confirmed</span>}
            {c.status === 'rejected' && <span style={{ fontSize: 10, color: '#5E646E' }}>Rejected</span>}
          </div>
        );
      })}
      {list.length === 0 && <span style={{ color: '#8A939F', fontSize: 11 }}>{empty}</span>}
    </div>
  );
}
