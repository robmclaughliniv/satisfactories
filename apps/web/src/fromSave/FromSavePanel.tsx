// Phase 2.2 Track 1b: the factory's "From save" section. What the save says is inside the factory's
// shape (after overrides): counts by building and recipe, the detected floors with the floor
// settings, and the include/exclude/contested lists. It sits beside the manual plan; nothing
// compares the two. Loaded lazily (it pulls the reference data for display names).
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { FactoryLine, FactoryLines, FloorSettingsInput, MemberMachine } from '@satisfactories/snapshot-store';
import { getItem } from '@satisfactories/reference';
import { machineDisplayName, recipeDisplayName } from '../map/layers/machinesData';
import { MONO, SectionLabel } from '../components/bits';
import type { FactorySaveView } from './useMembership';
import LinesSection, { ConfirmLineModal, type LineActions, type SplitDraft } from './LinesSection';
import { confirmPayload, type FactoryLineState } from './lineState';

export type FromSavePanelProps = {
  factoryId: string;
  factoryName: string;
  view: FactorySaveView | null;
  error: string | null;
  /** The factory has an outline. Without one only its includes count. */
  hasShape: boolean;
  floorSettings: FloorSettingsInput;
  /** Names of the other factories, for the contested and claimed lists. */
  factoryNames: Record<string, string>;
  /** Map only: the floor the map shows (null = all floors). */
  floorFilter?: number | null;
  onFloorFilter?: (index: number | null) => void;
  onSetFloorSettings: (s: FloorSettingsInput) => void;
  onInclude: (key: string) => void;
  onExclude: (key: string) => void;
  onClearOverride: (key: string) => void;
  /** Track 1c: read-only line suggestions for the members (null while they load). */
  lines?: FactoryLines | null;
  linesError?: string | null;
  /** Map only: the suggestion whose machines the map highlights, and how to pick one. */
  selectedLine?: string | null;
  onSelectLine?: (fingerprint: string | null) => void;
  /** Phase 3 track 1b: confirmed lines, links and storage roles, and the commands that change them. */
  lineState?: FactoryLineState | null;
  lineActions?: LineActions;
  /** The split being set up (shared with the map, where shift-click moves machines to part B). */
  split?: SplitDraft | null;
  onSplit?: (d: SplitDraft | null) => void;
  /**
   * Which parts to show. The map shows `all`; the factory screen shows `lines` in its Production
   * panel and `details` (counts, floors, overrides) in a collapsed section.
   */
  sections?: 'all' | 'lines' | 'details';
};

const muted: CSSProperties = { fontSize: 11, color: '#5E646E', fontStyle: 'italic' };
const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '5px 8px',
  borderRadius: 6,
  background: '#0F1116',
  border: '1px solid #1A1E25',
  fontSize: 11.5,
};
const smallBtn: CSSProperties = {
  background: 'transparent',
  border: '1px solid #2A2F39',
  borderRadius: 6,
  color: '#C2C8D2',
  fontSize: 10.5,
  padding: '2px 7px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};
const chip = (on: boolean): CSSProperties => ({
  ...smallBtn,
  borderColor: on ? '#F5882E' : '#2A2F39',
  color: on ? '#F5A95B' : '#C2C8D2',
  background: on ? '#1E1710' : 'transparent',
});
const numInput: CSSProperties = {
  width: 64,
  background: '#0C0D11',
  border: '1px solid #2A2F39',
  borderRadius: 6,
  color: '#E7E9ED',
  padding: '4px 6px',
  fontSize: 11.5,
  fontFamily: MONO,
};

const metres = (cm: number) => `${(cm / 100).toLocaleString('en-US', { maximumFractionDigits: 1 })} m`;
/** `…Build_ConstructorMk1_C_2147` → `2147`: enough to tell two of a kind apart. */
const keySuffix = (key: string) => key.slice(key.lastIndexOf('_') + 1);

function machineLabel(key: string, m: MemberMachine | undefined) {
  return m ? `${machineDisplayName(m.class_short)} · ${keySuffix(key)}` : `Machine ${keySuffix(key)}`;
}

function CountList({ rows, limit = 8 }: { rows: { label: string; count: number }[]; limit?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, limit);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {shown.map((r) => (
        <div key={r.label} style={rowStyle}>
          <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.label}</span>
          <span style={{ fontFamily: MONO, color: '#E7E9ED' }}>{r.count.toLocaleString('en-US')}</span>
        </div>
      ))}
      {rows.length > limit && (
        <button type="button" onClick={() => setAll((v) => !v)} style={{ ...smallBtn, alignSelf: 'flex-start' }}>
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
      {rows.length === 0 && <div style={muted}>None</div>}
    </div>
  );
}

function OverrideList({
  title,
  keys,
  machines,
  render,
}: {
  title: string;
  keys: string[];
  machines: Record<string, MemberMachine>;
  render: (key: string) => ReactNode;
}) {
  if (keys.length === 0) return null;
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ fontSize: 10.5, color: '#8A909A', marginBottom: 5 }}>
        {title} <span style={{ color: '#5E646E' }}>{keys.length}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {keys.map((k) => (
          <div key={k} style={rowStyle} data-testid="override-row" data-key={k}>
            <span title={k} style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {machineLabel(k, machines[k])}
            </span>
            {render(k)}
          </div>
        ))}
      </div>
    </div>
  );
}

function FloorSettingsControl({ value, onSave }: { value: FloorSettingsInput; onSave: (s: FloorSettingsInput) => void }) {
  const [mode, setMode] = useState<'auto' | 'manual'>(value.mode);
  const [base, setBase] = useState(value.mode === 'manual' ? String(value.base_z_cm / 100) : '0');
  const [height, setHeight] = useState(value.mode === 'manual' ? String(value.floor_height_cm / 100) : '8');
  useEffect(() => {
    setMode(value.mode);
    if (value.mode === 'manual') {
      setBase(String(value.base_z_cm / 100));
      setHeight(String(value.floor_height_cm / 100));
    }
  }, [value]);
  const b = Number(base);
  const h = Number(height);
  const valid = Number.isFinite(b) && Number.isFinite(h) && h > 0;
  const dirty =
    mode !== value.mode ||
    (mode === 'manual' && (value.mode !== 'manual' || Math.round(b * 100) !== value.base_z_cm || Math.round(h * 100) !== value.floor_height_cm));
  return (
    <div data-testid="floor-settings" style={{ display: 'flex', flexDirection: 'column', gap: 7, marginTop: 8 }}>
      <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
        <span style={{ fontSize: 10.5, color: '#8A909A', marginRight: 2 }}>Floors</span>
        <button type="button" data-testid="floors-auto" style={chip(mode === 'auto')} onClick={() => setMode('auto')}>
          Auto
        </button>
        <button type="button" data-testid="floors-manual" style={chip(mode === 'manual')} onClick={() => setMode('manual')}>
          Manual
        </button>
      </div>
      {mode === 'manual' && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 10.5, color: '#8A909A' }}>
          <label>
            Base{' '}
            <input data-testid="floor-base" aria-label="Base height in metres" value={base} onChange={(e) => setBase(e.target.value)} inputMode="decimal" style={numInput} /> m
          </label>
          <label>
            Floor height{' '}
            <input data-testid="floor-height" aria-label="Floor height in metres" value={height} onChange={(e) => setHeight(e.target.value)} inputMode="decimal" style={numInput} /> m
          </label>
        </div>
      )}
      {dirty && (
        <button
          type="button"
          data-testid="floor-settings-apply"
          disabled={mode === 'manual' && !valid}
          onClick={() =>
            onSave(mode === 'auto' ? { mode: 'auto' } : { mode: 'manual', base_z_cm: Math.round(b * 100), floor_height_cm: Math.round(h * 100) })
          }
          style={{ ...smallBtn, alignSelf: 'flex-start', borderColor: '#F5882E', color: '#F5A95B', opacity: mode === 'manual' && !valid ? 0.5 : 1 }}
        >
          Apply
        </button>
      )}
    </div>
  );
}


type LineFlag = FactoryLine['flags'][number];

const FLAG_LABEL: Record<LineFlag, { label: string; title: string }> = {
  bus_multi_recipe: { label: 'bus, mixed recipes', title: 'An input belt or pipe also feeds machines on other recipes (a main bus)' },
  same_recipe_split_candidate: { label: 'same recipe nearby', title: 'Another suggestion with this recipe shares a belt or pipe with this one' },
  storage_in_path: { label: 'storage in path', title: 'A container or fluid buffer sits on one of its belts or pipes' },
  unwired: { label: 'no belts', title: 'Not connected to any belt or pipe' },
  direction_inferred: { label: 'direction guessed', title: 'The flow direction on one of its belts or pipes was inferred or is unknown' },
  partial_ports: { label: 'partial ports', title: "A machine has a belt or pipe port the save couldn't fully describe" },
};

const perMin = (v: number) => `${v.toLocaleString('en-US', { maximumFractionDigits: v < 10 ? 2 : 1 })}/min`;
const itemName = (cls: string) => getItem(cls)?.displayName ?? cls;

type ConfirmHooks = { heldBy: (fp: string) => string | null; onConfirm: (s: FactoryLine) => void };

function LineRow({ line, selected, onSelect, confirm }: { line: FactoryLine; selected: boolean; onSelect?: (fp: string | null) => void; confirm?: ConfirmHooks }) {
  const heldBy = confirm ? confirm.heldBy(line.fingerprint) : null;
  const products = Object.entries(line.products).sort((a, b) => b[1] - a[1]);
  const n = line.member_keys.length;
  return (
    <div
      data-testid="line-row"
      data-fingerprint={line.fingerprint}
      data-count={n}
      data-selected={selected ? 'true' : 'false'}
      role={onSelect ? 'button' : undefined}
      tabIndex={onSelect ? 0 : undefined}
      onClick={onSelect ? () => onSelect(selected ? null : line.fingerprint) : undefined}
      onKeyDown={onSelect ? (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect(selected ? null : line.fingerprint)) : undefined}
      title={onSelect ? (selected ? 'Stop highlighting on the map' : 'Highlight these machines on the map') : undefined}
      style={{
        ...rowStyle,
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: 3,
        cursor: onSelect ? 'pointer' : 'default',
        borderColor: selected ? '#F5882E' : '#1A1E25',
        background: selected ? '#1E1710' : '#0F1116',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: '#E7E9ED' }}>{line.recipe_name}</span>
        <span style={{ fontFamily: MONO, color: '#E7E9ED', whiteSpace: 'nowrap' }}>
          {n} × <span style={{ color: '#8A909A' }}>{machineDisplayName(line.machine_class)}</span>
        </span>
        {confirm && !line.flags.includes('unwired') &&
          (heldBy ? (
            <span data-testid="line-held" style={badge('#5BCB86')} title="A confirmed line holds these machines">
              {heldBy}
            </span>
          ) : (
            <button
              type="button"
              data-testid="line-confirm"
              style={{ ...smallBtn, borderColor: '#F5882E', color: '#F5A95B' }}
              onClick={(e) => {
                e.stopPropagation();
                confirm.onConfirm(line);
              }}
            >
              Confirm line
            </button>
          ))}
      </div>
      {products.length > 0 && (
        <div style={{ fontSize: 10.5, color: '#5BCB86', fontFamily: MONO }}>
          {products.map(([item, v]) => `${itemName(item)} ${perMin(v)}`).join(' · ')}
        </div>
      )}
      {(line.flags.length > 0 || line.outside > 0) && (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {line.outside > 0 && (
            <span data-testid="line-flag" data-flag="outside" title="Machines of this suggestion outside the factory" style={badge('#8A909A')}>
              +{line.outside} outside
            </span>
          )}
          {line.flags.map((f) => (
            <span key={f} data-testid="line-flag" data-flag={f} title={FLAG_LABEL[f].title} style={badge(f === 'unwired' ? '#8A909A' : '#F5D25B')}>
              {FLAG_LABEL[f].label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

const badge = (color: string): CSSProperties => ({
  fontSize: 9.5,
  color,
  border: `1px solid ${color}55`,
  borderRadius: 4,
  padding: '0 5px',
  whiteSpace: 'nowrap',
});

function LineList({
  lines,
  selected,
  onSelect,
  limit = 6,
  testId,
  confirm,
}: {
  lines: FactoryLine[];
  selected: string | null;
  onSelect?: (fp: string | null) => void;
  limit?: number;
  testId: string;
  confirm?: ConfirmHooks;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? lines : lines.slice(0, limit);
  return (
    <div data-testid={testId} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {shown.map((l) => (
        <LineRow key={l.fingerprint} line={l} selected={selected === l.fingerprint} onSelect={onSelect} confirm={confirm} />
      ))}
      {lines.length > limit && (
        <button type="button" onClick={() => setAll((v) => !v)} style={{ ...smallBtn, alignSelf: 'flex-start' }}>
          {all ? 'Show fewer' : `Show all ${lines.length}`}
        </button>
      )}
    </div>
  );
}

function SuggestedLines({
  lines,
  error,
  selected,
  onSelect,
  confirm,
}: {
  lines: FactoryLines | null | undefined;
  error: string | null | undefined;
  selected: string | null;
  onSelect?: (fp: string | null) => void;
  confirm?: ConfirmHooks;
}) {
  if (error) return <div style={{ fontSize: 11.5, color: '#E5604D' }}>Couldn't work out lines: {error}</div>;
  if (!lines) return <div data-testid="lines-loading" style={muted}>Working out lines…</div>;
  const empty = lines.lines.length === 0 && lines.unwired.length === 0;
  return (
    <div data-testid="suggested-lines" data-lines={lines.lines.length} data-unwired={lines.unwired.length}>
      <div style={{ fontSize: 10.5, color: '#5E646E', marginBottom: 6 }}>
        Machines with the same recipe on the same belts and pipes. Suggestions only{onSelect ? '; click one to see it on the map' : ''}.
      </div>
      {lines.lines.length > 0 && <LineList lines={lines.lines} selected={selected} onSelect={onSelect} testId="line-list" confirm={confirm} />}
      {lines.unwired.length > 0 && (
        <>
          <div style={{ fontSize: 10.5, color: '#8A909A', margin: '10px 0 5px' }}>
            Not on belts or pipes <span style={{ color: '#5E646E' }}>{lines.unwired.reduce((a, l) => a + l.member_keys.length, 0)}</span>
          </div>
          <LineList lines={lines.unwired} selected={selected} onSelect={onSelect} limit={4} testId="unwired-list" />
        </>
      )}
      {lines.idle > 0 && (
        <div style={{ ...muted, marginTop: 8 }}>
          {lines.idle} {lines.idle === 1 ? 'machine has' : 'machines have'} no recipe set
        </div>
      )}
      {empty && lines.idle === 0 && <div style={muted}>No production machines with a recipe here.</div>}
    </div>
  );
}

export default function FromSavePanel(props: FromSavePanelProps) {
  const { view, error, hasShape, factoryNames, floorFilter = null, onFloorFilter, sections = 'all' } = props;
  const showDetails = sections !== 'lines';
  const showLines = sections !== 'details';
  const nameOf = (id: string) => factoryNames[id] ?? 'another factory';
  const [confirming, setConfirming] = useState<FactoryLine | null>(null);
  const { lineState, lineActions } = props;
  const confirm: ConfirmHooks | undefined =
    lineState && lineActions ? { heldBy: (fp) => lineState.heldBy[fp]?.line.name ?? null, onConfirm: setConfirming } : undefined;

  if (error) {
    return (
      <div data-testid="from-save" style={{ fontSize: 11.5, color: '#E5604D' }}>
        Couldn't read the save: {error}
      </div>
    );
  }
  if (!view) {
    return (
      <div data-testid="from-save" style={muted}>
        Reading the save…
      </div>
    );
  }
  const { membership: m, floors } = view;
  const byBuilding = Object.entries(m.summary.byClass)
    .map(([cls, count]) => ({ label: machineDisplayName(cls), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const byRecipe = Object.entries(m.summary.byRecipe)
    .map(([r, count]) => ({ label: recipeDisplayName(r) ?? r, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const noFloor = Object.values(floors.floorByKey).filter((v) => v === null).length;
  const includedOnly = m.included.filter((k) => !m.excluded.includes(k));

  return (
    <div data-testid="from-save" data-sections={sections} data-members={m.summary.total} data-floors={floors.floors.length} data-ms={view.ms.toFixed(1)}>
      {showDetails && <>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 10 }}>
        <span data-testid="from-save-total" style={{ fontFamily: MONO, fontWeight: 600, fontSize: 15, color: '#E7E9ED' }}>
          {m.summary.total.toLocaleString('en-US')}
        </span>
        <span style={{ fontSize: 11.5, color: '#8A909A' }}>
          {m.summary.total === 1 ? 'machine' : 'machines'} in {hasShape ? 'the shape' : 'this factory'}
          {m.contested.length > 0 && <span style={{ color: '#F5D25B' }}> · {m.contested.length} contested</span>}
        </span>
      </div>

      <SectionLabel color="#5BA8F5" mb={6}>
        Floors <span style={{ color: '#5E646E' }}>{floors.floors.length}</span>
      </SectionLabel>
      {floors.floors.length > 0 && onFloorFilter && (
        <div data-testid="floor-filter" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 6 }}>
          <button type="button" data-testid="floor-chip-all" style={chip(floorFilter === null)} onClick={() => onFloorFilter(null)}>
            All
          </button>
          {floors.floors.map((fl) => (
            <button key={fl.index} type="button" data-testid={`floor-chip-${fl.index}`} style={chip(floorFilter === fl.index)} onClick={() => onFloorFilter(fl.index)}>
              Floor {fl.index + 1}
            </button>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {floors.floors.map((fl) => (
          <div key={fl.index} style={rowStyle} data-testid="floor-row">
            <span style={{ width: 52, color: '#C2C8D2' }}>Floor {fl.index + 1}</span>
            <span style={{ flex: 1, fontFamily: MONO, color: '#8A909A' }}>{metres(fl.zCm)}</span>
            <span style={{ fontFamily: MONO, color: '#E7E9ED' }}>{fl.machines}</span>
          </div>
        ))}
        {floors.floors.length === 0 && (
          <div style={muted}>{hasShape ? 'No foundations found inside the shape. Try manual floors.' : 'Draw a shape to find floors.'}</div>
        )}
        {noFloor > 0 && floors.floors.length > 0 && <div style={muted}>{noFloor} not on any floor</div>}
      </div>
      {hasShape && <FloorSettingsControl value={props.floorSettings} onSave={props.onSetFloorSettings} />}

      <div style={{ height: 14 }} />
      <SectionLabel color="#F5882E" mb={6}>
        By building <span style={{ color: '#5E646E' }}>{byBuilding.length}</span>
      </SectionLabel>
      <CountList rows={byBuilding} />
      <div style={{ height: 14 }} />
      <SectionLabel color="#5BCB86" mb={6}>
        By recipe <span style={{ color: '#5E646E' }}>{byRecipe.length}</span>
      </SectionLabel>
      <CountList rows={byRecipe} />
      </>}

      {showLines && lineState && lineActions && (
        <>
          {showDetails && <div style={{ height: 14 }} />}
          <SectionLabel color="#F5882E" mb={6}>
            Lines <span style={{ color: '#5E646E' }}>{lineState.confirmed.length}</span>
          </SectionLabel>
          <LinesSection
            state={lineState}
            suggestions={props.lines?.lines ?? []}
            rates={props.lines?.machineRates}
            machines={m.machines}
            highlighted={props.selectedLine ?? null}
            onHighlight={props.onSelectLine}
            actions={lineActions}
            split={props.split ?? null}
            onSplit={props.onSplit ?? (() => undefined)}
          />
        </>
      )}
      {confirming && lineActions && (
        <ConfirmLineModal
          suggestion={confirming}
          factoryName={props.factoryName}
          onClose={() => setConfirming(null)}
          onConfirm={(name, section) => {
            void lineActions.confirmLine(confirmPayload(props.factoryId, confirming, name, section));
            setConfirming(null);
          }}
        />
      )}

      {showLines && <>
      <div style={{ height: 14 }} />
      <SectionLabel color="#5BA8F5" mb={6}>
        Suggested lines {props.lines && <span style={{ color: '#5E646E' }}>{props.lines.lines.length}</span>}
      </SectionLabel>
      <SuggestedLines lines={props.lines} error={props.linesError} selected={props.selectedLine ?? null} onSelect={props.onSelectLine} confirm={confirm} />
      </>}

      {showDetails && <>
      <div style={{ height: 14 }} />
      <SectionLabel color="#B48CF0" mb={6}>
        Overrides
      </SectionLabel>
      <OverrideList
        title="Contested (also in another shape)"
        keys={m.contested.map((c) => c.key)}
        machines={m.machines}
        render={(k) => {
          const others = m.contested.find((c) => c.key === k)?.others ?? [];
          return (
            <>
              <span style={{ fontSize: 10, color: '#F5D25B', whiteSpace: 'nowrap' }}>also {others.map(nameOf).join(', ')}</span>
              <button type="button" style={smallBtn} title={`Keep it in ${props.factoryName}`} onClick={() => props.onInclude(k)}>
                Keep here
              </button>
              <button type="button" style={smallBtn} title={`Leave it to ${others.map(nameOf).join(', ')}`} onClick={() => props.onExclude(k)}>
                Drop
              </button>
            </>
          );
        }}
      />
      <OverrideList
        title="Added by hand"
        keys={includedOnly}
        machines={m.machines}
        render={(k) => (
          <button type="button" data-testid="override-remove" style={smallBtn} onClick={() => props.onClearOverride(k)}>
            Remove
          </button>
        )}
      />
      <OverrideList
        title="Excluded"
        keys={m.excluded}
        machines={m.machines}
        render={(k) => (
          <button type="button" data-testid="override-remove" style={smallBtn} onClick={() => props.onClearOverride(k)}>
            Remove
          </button>
        )}
      />
      <OverrideList
        title="In the shape, but added to another factory"
        keys={m.claimedElsewhere.map((c) => c.key)}
        machines={m.machines}
        render={(k) => (
          <span style={{ fontSize: 10, color: '#8A909A', whiteSpace: 'nowrap' }}>{(m.claimedElsewhere.find((c) => c.key === k)?.by ?? []).map(nameOf).join(', ')}</span>
        )}
      />
      <OverrideList
        title="No longer in the save"
        keys={m.missing}
        machines={m.machines}
        render={(k) => (
          <button type="button" style={smallBtn} onClick={() => props.onClearOverride(k)}>
            Remove
          </button>
        )}
      />
      {m.contested.length + includedOnly.length + m.excluded.length + m.claimedElsewhere.length + m.missing.length === 0 && (
        <div style={muted}>None. Click a machine on the map to add or exclude it.</div>
      )}
      </>}
    </div>
  );
}
