// Phase 2.2 Track 1b: the factory's "From save" section. What the save says is inside the factory's
// shape (after overrides): counts by building and recipe, the detected floors with the floor
// settings, and the include/exclude/contested lists. It sits beside the manual plan; nothing
// compares the two. Loaded lazily (it pulls the reference data for display names).
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { FloorSettingsInput, MemberMachine } from '@satisfactories/snapshot-store';
import { machineDisplayName, recipeDisplayName } from '../map/layers/machinesData';
import { MONO, SectionLabel } from '../components/bits';
import type { FactorySaveView } from './useMembership';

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

export default function FromSavePanel(props: FromSavePanelProps) {
  const { view, error, hasShape, factoryNames, floorFilter = null, onFloorFilter } = props;
  const nameOf = (id: string) => factoryNames[id] ?? 'another factory';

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
    <div data-testid="from-save" data-members={m.summary.total} data-floors={floors.floors.length} data-ms={view.ms.toFixed(1)}>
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
    </div>
  );
}
