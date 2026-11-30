// Phase 2.2 Track 1b: the "From save" section on the factory screen, beside the manual plan
// (nothing compares the two). Shown when the world has a linked save and the factory a shape or
// overrides.
import { Suspense, lazy, useState } from 'react';
import { useFactoryShapes } from '../decisions/useFactoryShapes';
import { useSaveLinks } from '../saveImport/useSaveLinks';
import { useActions } from '../state/store';
import { useFactoryLines, useFactorySave, useSaveSnapshot } from './useMembership';
import { useFactoryLineState } from './useLineState';
import type { SplitDraft } from './LinesSection';

const FromSavePanel = lazy(() => import('./FromSavePanel'));
const FactoryAuditTray = lazy(() => import('../audit/AuditPanels').then((m) => ({ default: m.FactoryAuditTray })));

export function FactoryFromSave({
  worldId,
  factoryId,
  factoryName,
  factoryNames,
}: {
  worldId: string;
  factoryId: string;
  factoryName: string;
  factoryNames: Record<string, string>;
}) {
  const { links } = useSaveLinks();
  const save = links[worldId] ?? null;
  const shapes = useFactoryShapes(worldId);
  const s = shapes.byId[factoryId];
  const relevant = !!s && (!!s.polygon || s.include.length > 0 || s.exclude.length > 0);
  const snapshot = useSaveSnapshot(save && relevant ? save : null);
  const { view, error } = useFactorySave(snapshot, factoryId, shapes);
  const { lines, error: linesError } = useFactoryLines(snapshot, view ? view.membership.members : null);
  const actions = useActions();
  const { includeMachine, excludeMachine, clearMachineOverride, setFloorSettings } = actions;
  const lineState = useFactoryLineState(worldId, factoryId, view, lines);
  const [split, setSplit] = useState<SplitDraft | null>(null);
  const factories = Object.entries(factoryNames).map(([id, name]) => ({ id, name }));
  const tray = (
    <Suspense fallback={null}>
      <FactoryAuditTray worldId={worldId} factoryId={factoryId} factories={factories} suggestions={lines?.lines ?? null} />
    </Suspense>
  );
  if (!save) return null;
  if (!relevant) return <div style={{ marginTop: 18 }}>{tray}</div>;
  return (
    <div data-testid="factory-from-save" style={{ marginTop: 18 }}>
      {tray}
      <div style={{ fontSize: 10, letterSpacing: '.06em', textTransform: 'uppercase', color: '#5E646E', marginBottom: 9 }}>From save</div>
      <Suspense fallback={<div style={{ fontSize: 11, color: '#5E646E', fontStyle: 'italic' }}>Reading the save…</div>}>
        <FromSavePanel
          factoryId={factoryId}
          factoryName={factoryName}
          view={snapshot ? view : null}
          error={error}
          hasShape={!!s.polygon}
          floorSettings={s.floorSettings}
          factoryNames={factoryNames}
          onSetFloorSettings={(fs) => void setFloorSettings(factoryId, fs)}
          onInclude={(k) => void includeMachine(factoryId, k)}
          onExclude={(k) => void excludeMachine(factoryId, k)}
          onClearOverride={(k) => void clearMachineOverride(factoryId, k)}
          lines={lines}
          linesError={linesError}
          lineState={lineState}
          lineActions={actions}
          split={split}
          onSplit={setSplit}
        />
      </Suspense>
    </div>
  );
}
