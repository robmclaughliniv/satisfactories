// Phase 2.2 Track 1b: the factory screen's save data. Shown when the world has a linked save and the
// factory a shape or overrides. Rob's Dec 1 feedback: the save's lines are the factory's production
// lines (centre panel, `FactorySaveLines`, shown in the original production lines view), its balance fills the factory balance (right panel), and
// the rest (floors, counts by building and recipe, overrides) sits in a collapsed "Save details"
// section on the left (`FactoryFromSave`). The manual plan is untouched.
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useFactoryShapes } from '../decisions/useFactoryShapes';
import { useSaveLinks } from '../saveImport/useSaveLinks';
import { useActions } from '../state/store';
import { useFactoryLines, useFactorySave, useSaveSnapshot, useWorldBalance } from './useMembership';
import { useFactoryLineState } from './useLineState';
import { assignFloors } from './floors';
import type { SplitDraft } from './LinesSection';
import type { LineHighlight } from './lineHighlight';

const FromSavePanel = lazy(() => import('./FromSavePanel'));
const SaveLinesTable = lazy(() => import('./SaveLinesTable').then((m) => ({ default: m.SaveLinesTable })));
const FloorViewer = lazy(() => import('./FloorViewer'));
const FactoryAuditTray = lazy(() => import('../audit/AuditPanels').then((m) => ({ default: m.FactoryAuditTray })));

/** Everything the factory screen reads from the save, read once and shared by its three panels. */
export function useFactoryFromSave(worldId: string | null | undefined, factoryId: string | null | undefined) {
  const { links } = useSaveLinks();
  const save = worldId ? (links[worldId] ?? null) : null;
  const shapes = useFactoryShapes(worldId);
  const s = factoryId ? shapes.byId[factoryId] : undefined;
  const relevant = !!s && (!!s.polygon || s.include.length > 0 || s.exclude.length > 0);
  const snapshot = useSaveSnapshot(save && relevant ? save : null);
  const { view, error } = useFactorySave(snapshot, factoryId ?? null, shapes);
  const { lines, error: linesError } = useFactoryLines(snapshot, view ? view.membership.members : null);
  const lineState = useFactoryLineState(worldId ?? '', factoryId ?? '', view, lines);
  const balance = useWorldBalance(snapshot, shapes, relevant);
  const [split, setSplit] = useState<SplitDraft | null>(null);
  // A line or lane highlighted in the production lines graph, lit up on the Floor viewer too.
  const [highlight, setHighlight] = useState<LineHighlight | null>(null);
  useEffect(() => setHighlight(null), [worldId, factoryId]);
  // Every member's floor, shared by the production lines and the Floor viewer (see floors.ts).
  const floors = useMemo(() => (view ? assignFloors(view.floors, view.membership.machines, view.membership.members) : null), [view]);
  return {
    save,
    /** The world has a save and this factory a shape or overrides: the save's data applies. */
    linked: !!save && relevant,
    hasShape: !!s?.polygon,
    floorSettings: s?.floorSettings ?? { mode: 'auto' as const },
    snapshot,
    view,
    error,
    lines,
    linesError,
    lineState,
    /** Each member's floor (the factory's floors, or the machines' heights when none fit). */
    floors,
    balance,
    split,
    setSplit,
    highlight,
    setHighlight,
  };
}

export type FactorySaveData = ReturnType<typeof useFactoryFromSave>;

type PanelProps = {
  data: FactorySaveData;
  factoryId: string;
  factoryName: string;
  factoryNames: Record<string, string>;
};

function usePanelProps({ data, factoryId, factoryName, factoryNames }: PanelProps) {
  const actions = useActions();
  const { includeMachine, excludeMachine, clearMachineOverride, setFloorSettings } = actions;
  return {
    factoryId,
    factoryName,
    view: data.snapshot ? data.view : null,
    error: data.error,
    hasShape: data.hasShape,
    floorSettings: data.floorSettings,
    factoryNames,
    onSetFloorSettings: (fs: Parameters<typeof setFloorSettings>[1]) => void setFloorSettings(factoryId, fs),
    onInclude: (k: string) => void includeMachine(factoryId, k),
    onExclude: (k: string) => void excludeMachine(factoryId, k),
    onClearOverride: (k: string) => void clearMachineOverride(factoryId, k),
    lines: data.lines,
    linesError: data.linesError,
    lineState: data.lineState,
    lineActions: actions,
    split: data.split,
    onSplit: data.setSplit,
  };
}

const reading = <div style={{ fontSize: 11, color: '#5E646E', fontStyle: 'italic' }}>Reading the save…</div>;

/** Left panel: the audit tray, and the save's details in a collapsed section. */
export function FactoryFromSave(props: PanelProps & { worldId: string }) {
  const { data, worldId, factoryId, factoryNames } = props;
  const panel = usePanelProps(props);
  const factories = Object.entries(factoryNames).map(([id, name]) => ({ id, name }));
  const tray = (
    <Suspense fallback={null}>
      <FactoryAuditTray worldId={worldId} factoryId={factoryId} factories={factories} suggestions={data.lines?.lines ?? null} />
    </Suspense>
  );
  if (!data.save) return null;
  if (!data.linked) return <div style={{ marginTop: 18 }}>{tray}</div>;
  const total = data.view?.membership.summary.total;
  return (
    <div data-testid="factory-from-save" style={{ marginTop: 18 }}>
      {tray}
      <Suspense fallback={null}>
        <FloorViewer handle={data.snapshot} worldId={worldId} factoryId={factoryId} factoryName={props.factoryName} view={data.view} floors={data.floors} highlight={data.highlight} />
      </Suspense>
      <details data-testid="save-details" className="save-details">
        <summary style={{ fontSize: 10, letterSpacing: '.06em', textTransform: 'uppercase', color: '#5E646E', cursor: 'pointer', marginBottom: 9 }}>
          Save details{total !== undefined && <span style={{ color: '#4B515B' }}> · {total} machines</span>}
        </summary>
        <Suspense fallback={reading}>
          <FromSavePanel {...panel} sections="details" />
        </Suspense>
      </details>
    </div>
  );
}

/**
 * Centre panel: the save's lines in the production lines view a manual factory uses (Rob, Dec 5):
 * categories, one row per line, inputs → outputs and links when a row is opened.
 */
export function FactorySaveLines({ data, factoryId, factoryName, accent }: { data: FactorySaveData; factoryId: string; factoryName: string; accent: string }) {
  if (!data.linked) return null;
  return (
    <div data-testid="factory-save-lines">
      <Suspense fallback={reading}>
        <SaveLinesTable data={data} factoryId={factoryId} factoryName={factoryName} accent={accent} />
      </Suspense>
    </div>
  );
}
