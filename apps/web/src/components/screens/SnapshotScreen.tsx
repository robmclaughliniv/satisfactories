// Step 6 §6: read-only Snapshot tab for a world linked to a save. Totals, then a sortable, paged
// table of production buildings. Loaded lazily, so the snapshot store and the reference dataset
// only load when someone opens this tab.
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import type { BuildableRow, SnapshotRow } from '@satisfactories/model';
import { getBuilding, getRecipe } from '@satisfactories/reference';
import { getSnapshotStore, publishStatus } from '../../snapshot/store';
import { useSaveLinks } from '../../saveImport/useSaveLinks';
import { useStore } from '../../state/store';
import { MONO, SG } from '../bits';
import { fmtPlaytime } from '../../saveImport/format';

const PAGE = 50;
/** Wider than any map: every production building. */
const EVERYWHERE = { minX: -1e9, maxX: 1e9, minY: -1e9, maxY: 1e9 };

type Loaded =
  | { state: 'loading' }
  | { state: 'locked' }
  | { state: 'empty'; recreated: boolean }
  | { state: 'error'; message: string }
  | {
      state: 'ready';
      snapshot: SnapshotRow;
      tables: Record<string, number>;
      categories: Record<string, number>;
      production: BuildableRow[];
    };

type Row = {
  id: number;
  building: string;
  recipe: string;
  clock: number | null;
  boost: number | null;
  shards: number | null;
  x: number;
  y: number;
  z: number;
};

type SortKey = keyof Omit<Row, 'id'>;

const COLUMNS: Array<{ key: SortKey; label: string; numeric: boolean }> = [
  { key: 'building', label: 'Building', numeric: false },
  { key: 'recipe', label: 'Recipe', numeric: false },
  { key: 'clock', label: 'Clock', numeric: true },
  { key: 'boost', label: 'Boost', numeric: true },
  { key: 'shards', label: 'Shards', numeric: true },
  { key: 'x', label: 'X (m)', numeric: true },
  { key: 'y', label: 'Y (m)', numeric: true },
  { key: 'z', label: 'Z (m)', numeric: true },
];

function toRow(b: BuildableRow): Row {
  return {
    id: b.id,
    building: getBuilding(b.class_short)?.displayName ?? b.class_short,
    recipe: b.recipe_short ? getRecipe(b.recipe_short)?.displayName ?? b.recipe_short : '—',
    clock: b.clock === null ? null : b.clock * 100,
    boost: b.production_boost,
    shards: b.shards,
    x: b.x / 100,
    y: b.y / 100,
    z: b.z / 100,
  };
}

function compare(a: Row, b: Row, key: SortKey): number {
  const va = a[key];
  const vb = b[key];
  if (va === vb) return a.id - b.id;
  if (va === null) return 1;
  if (vb === null) return -1;
  return typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
}

const cell: CSSProperties = { padding: '6px 10px', borderBottom: '1px solid #171A20', whiteSpace: 'nowrap' };
const btn: CSSProperties = { background: 'transparent', border: '1px solid #262B34', borderRadius: 7, padding: '4px 10px', cursor: 'pointer', color: '#9AA0AA', fontSize: 11.5 };

async function load(saveIdentifier: string): Promise<Loaded> {
  const store = getSnapshotStore();
  try {
    const opened = await store.open(saveIdentifier);
    const snapshot = await store.getCurrentSnapshot();
    if (!snapshot) return { state: 'empty', recreated: opened.recreated };
    const [tables, categories, production] = await Promise.all([
      store.tableCounts(snapshot.id),
      store.countByCategory(snapshot.id),
      store.buildablesInBBox(snapshot.id, EVERYWHERE, ['production']),
    ]);
    return { state: 'ready', snapshot, tables, categories: categories as Record<string, number>, production };
  } catch (err) {
    if (err instanceof Error && err.name === 'SnapshotLockedError') return { state: 'locked' };
    return { state: 'error', message: err instanceof Error ? err.message : String(err) };
  } finally {
    store.status().then(publishStatus, () => undefined);
  }
}

export function SnapshotScreen() {
  const { world } = useStore();
  const { links } = useSaveLinks();
  const save = world ? links[world.id] : undefined;
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [reload, setReload] = useState(0);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'building', dir: 1 });
  const [page, setPage] = useState(0);

  useEffect(() => {
    if (!save) return;
    let alive = true;
    setLoaded({ state: 'loading' });
    void load(save).then((l) => alive && setLoaded(l));
    return () => {
      alive = false;
    };
  }, [save, reload]);

  const rows = useMemo(() => (loaded.state === 'ready' ? loaded.production.map(toRow) : []), [loaded]);
  const sorted = useMemo(() => rows.slice().sort((a, b) => compare(a, b, sort.key) * sort.dir), [rows, sort]);
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE));
  const current = Math.min(page, pages - 1);
  const shown = sorted.slice(current * PAGE, current * PAGE + PAGE);

  const wrap = (body: ReactNode) => (
    <div data-m-screen="" data-testid="snapshot-screen" style={{ position: 'absolute', inset: 0, overflowY: 'auto', padding: 26 }}>
      <div style={{ maxWidth: 1000, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div>
          <h1 style={{ fontFamily: SG, fontWeight: 700, fontSize: 22, margin: 0 }}>Snapshot</h1>
          <div style={{ fontSize: 12.5, color: '#7B828D', marginTop: 3 }}>What the last imported save contains. Read-only.</div>
        </div>
        {body}
      </div>
    </div>
  );

  if (!world || !save) return wrap(<div style={{ color: '#7B828D' }}>This world isn't linked to a save. Import a .sav from Worlds.</div>);
  if (loaded.state === 'loading') return wrap(<div style={{ color: '#7B828D' }}>Loading snapshot…</div>);
  if (loaded.state === 'locked')
    return wrap(
      <div style={{ color: '#D9C7A6' }}>
        The snapshot store is open in another tab. Close it, then <button style={btn} onClick={() => setReload((n) => n + 1)}>try again</button>
      </div>,
    );
  if (loaded.state === 'error') return wrap(<div style={{ color: '#E5604D' }}>Couldn't read the snapshot: {loaded.message}</div>);
  if (loaded.state === 'empty')
    return wrap(
      <div data-testid="snapshot-empty" style={{ color: '#7B828D' }}>
        {loaded.recreated ? 'The snapshot format changed, so this save needs to be imported again.' : 'No snapshot yet. Import this save from Worlds.'}
      </div>,
    );

  const s = loaded.snapshot;
  const categories = Object.entries(loaded.categories).sort((a, b) => b[1] - a[1]);
  return wrap(
    <>
      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 14, rowGap: 4, fontSize: 12.5 }}>
        <span style={{ color: '#7B828D' }}>Session</span>
        <span>{s.session_name}</span>
        <span style={{ color: '#7B828D' }}>Save</span>
        <span>{s.save_name}</span>
        <span style={{ color: '#7B828D' }}>Imported</span>
        <span>{new Date(s.imported_at).toLocaleString()}</span>
        <span style={{ color: '#7B828D' }}>Play time</span>
        <span>{fmtPlaytime(s.play_seconds)}</span>
      </div>

      <div data-testid="snapshot-totals" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {[['buildings', loaded.tables.buildable ?? 0] as const, ...categories].map(([k, n]) => (
          <div key={k} data-count={k} style={{ background: '#0F1116', border: '1px solid #1C2027', borderRadius: 8, padding: '6px 11px' }}>
            <div style={{ fontSize: 10.5, color: '#7B828D' }}>{k}</div>
            <div style={{ fontFamily: MONO, fontSize: 14 }}>{n.toLocaleString()}</div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ fontFamily: SG, fontWeight: 600, fontSize: 15, flex: 1 }}>Production buildings · {sorted.length.toLocaleString()}</div>
        <button style={btn} disabled={current === 0} onClick={() => setPage(current - 1)} data-testid="snapshot-prev">
          ‹ Prev
        </button>
        <span style={{ fontSize: 11.5, color: '#7B828D' }}>
          Page {current + 1} of {pages}
        </span>
        <button style={btn} disabled={current >= pages - 1} onClick={() => setPage(current + 1)} data-testid="snapshot-next">
          Next ›
        </button>
      </div>

      <div style={{ border: '1px solid #1C2027', borderRadius: 10, overflowX: 'auto' }}>
        <table data-testid="snapshot-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ background: '#0F1116' }}>
              {COLUMNS.map((c) => (
                <th
                  key={c.key}
                  onClick={() => {
                    setSort((prev) => ({ key: c.key, dir: prev.key === c.key ? ((-prev.dir) as 1 | -1) : 1 }));
                    setPage(0);
                  }}
                  aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
                  style={{ ...cell, textAlign: c.numeric ? 'right' : 'left', color: '#9AA0AA', fontWeight: 600, cursor: 'pointer', userSelect: 'none' }}
                >
                  {c.label}
                  {sort.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                <td style={cell}>{r.building}</td>
                <td style={cell}>{r.recipe}</td>
                <td style={{ ...cell, textAlign: 'right', fontFamily: MONO }}>{r.clock === null ? '—' : `${r.clock.toFixed(1)}%`}</td>
                <td style={{ ...cell, textAlign: 'right', fontFamily: MONO }}>{r.boost === null ? '—' : `×${r.boost}`}</td>
                <td style={{ ...cell, textAlign: 'right', fontFamily: MONO }}>{r.shards ?? '—'}</td>
                <td style={{ ...cell, textAlign: 'right', fontFamily: MONO }}>{Math.round(r.x).toLocaleString()}</td>
                <td style={{ ...cell, textAlign: 'right', fontFamily: MONO }}>{Math.round(r.y).toLocaleString()}</td>
                <td style={{ ...cell, textAlign: 'right', fontFamily: MONO }}>{Math.round(r.z).toLocaleString()}</td>
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={COLUMNS.length} style={{ ...cell, color: '#7B828D' }}>
                  No production buildings in this snapshot.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>,
  );
}

export default SnapshotScreen;
