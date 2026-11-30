// Step 6 §6: the import modal. Progress stages, then the summary, then (when the save has no
// world yet) the one decisions change an import may make: create a world or link an existing one.
import { Suspense, lazy, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { IMPORT_STAGES, type ImportResult, type ImportStage } from '@satisfactories/model';
import { closeImport, useImportState, type ImportRun } from '../../saveImport/controller';
import { useLinkActions, useSaveLinks } from '../../saveImport/useSaveLinks';
import { useStore } from '../../state/store';
import { MONO, SG } from '../bits';
import { fmtBytes, fmtMs, fmtPlaytime } from '../../saveImport/format';
import { openAuditOverview } from '../../audit/uiState';

const WhatChangedStep = lazy(() => import('../../audit/AuditPanels').then((m) => ({ default: m.WhatChangedStep })));

/** Phase 3: after a re-import of a linked save, what changed per factory and a way into the review tray. */
function ChangesStep({ saveIdentifier }: { saveIdentifier: string }) {
  const { st, up } = useStore();
  const { links } = useSaveLinks();
  const worldId = Object.entries(links).find(([, save]) => save === saveIdentifier)?.[0] ?? null;
  const world = worldId ? st.worlds.find((w) => w.id === worldId) : undefined;
  if (!world) return null;
  return (
    <Suspense fallback={null}>
      <WhatChangedStep
        worldId={world.id}
        factories={world.factories}
        onReview={() => {
          closeImport();
          // The overview shows the open world: open the one these changes are for first.
          if (st.worldId !== world.id) up({ worldId: world.id, selFactory: null, mapLock: null });
          openAuditOverview();
        }}
      />
    </Suspense>
  );
}

const STAGE_LABEL: Record<ImportStage, string> = {
  header: 'Read header',
  parse: 'Parse save',
  map: 'Map to snapshot',
  write: 'Write snapshot',
  done: 'Done',
};

const ERROR_LABEL: Record<string, string> = {
  not_a_save: "This file isn't a Satisfactory save.",
  unsupported_version: "This save's version isn't supported yet.",
  truncated: 'The save file ended early (it may still have been writing, or the copy is incomplete).',
  parse_failed: "The parser couldn't read this save.",
  map_failed: "The save was read but couldn't be mapped to a snapshot.",
  write_failed: "The snapshot couldn't be written.",
  store_locked: 'Satisfactories is open in another tab. Close it and try again.',
  unknown: 'Something went wrong.',
};

const btn: CSSProperties = {
  background: 'transparent',
  border: '1px solid #262B34',
  borderRadius: 8,
  padding: '7px 12px',
  cursor: 'pointer',
  color: '#C2C8D2',
  fontSize: 12,
};
const primaryBtn: CSSProperties = { ...btn, background: '#F5882E', color: '#120A03', border: 'none', fontWeight: 600 };
const sectionTitle: CSSProperties = { fontSize: 10.5, fontWeight: 600, letterSpacing: '.06em', color: '#7B828D', textTransform: 'uppercase', marginBottom: 7 };

function Stages({ run }: { run: ImportRun }) {
  const r = run.result;
  const failedAt = r?.status === 'failed' ? r.error.stage : null;
  // `unchanged` jumps from header to done.
  const stages: readonly ImportStage[] = r?.status === 'unchanged' ? ['header', 'done'] : IMPORT_STAGES;
  const reached = run.stage ? IMPORT_STAGES.indexOf(run.stage) : -1;
  return (
    <div data-testid="import-stages" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      {stages.map((s) => {
        const i = IMPORT_STAGES.indexOf(s);
        const failed = failedAt === s;
        const done = !failed && (r?.status === 'imported' || r?.status === 'unchanged' ? true : i < reached || (failedAt !== null && i < IMPORT_STAGES.indexOf(failedAt)));
        const active = !r && !run.crash && i === reached;
        const color = failed ? '#E5604D' : done ? '#5BCB86' : active ? '#F5A95B' : '#4B515B';
        return (
          <div key={s} style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 12.5, color: done || active || failed ? '#C2C8D2' : '#6B7280' }}>
            <span style={{ width: 14, textAlign: 'center', color }}>{failed ? '✕' : done ? '✓' : active ? '•' : '○'}</span>
            <span>{STAGE_LABEL[s]}</span>
            {s === 'parse' && active && run.parseFraction !== null && (
              <span style={{ fontFamily: MONO, fontSize: 11, color: '#9AA0AA' }}>{Math.round(run.parseFraction * 100)}%</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Warning({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div
      role="status"
      data-testid={testId}
      style={{ background: '#16130C', border: '1px solid #3A2E17', borderRadius: 9, padding: '9px 12px', fontSize: 12, color: '#D9C7A6', lineHeight: 1.45 }}
    >
      {children}
    </div>
  );
}

function KV({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 14, rowGap: 4, fontSize: 12 }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <span style={{ color: '#7B828D' }}>{k}</span>
          <span style={{ color: '#E7E9ED', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{v}</span>
        </div>
      ))}
    </div>
  );
}

function CountGrid({ counts, testId }: { counts: Record<string, number | undefined>; testId: string }) {
  const entries = Object.entries(counts)
    .filter((e): e is [string, number] => typeof e[1] === 'number')
    .sort((a, b) => b[1] - a[1]);
  if (!entries.length) return <div style={{ fontSize: 12, color: '#6B7280' }}>None</div>;
  return (
    <div data-testid={testId} style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
      {entries.map(([k, n]) => (
        <div key={k} data-count={k} style={{ background: '#0C0D11', border: '1px solid #1C2027', borderRadius: 7, padding: '6px 9px' }}>
          <div style={{ fontSize: 10.5, color: '#7B828D' }}>{k}</div>
          <div style={{ fontFamily: MONO, fontSize: 13, color: '#E7E9ED' }}>{n.toLocaleString()}</div>
        </div>
      ))}
    </div>
  );
}

function Summary({ result }: { result: ImportResult }) {
  const h = result.header;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {h && (
        <div>
          <div style={sectionTitle}>Save</div>
          <KV
            rows={[
              ['Session', h.sessionName],
              ['Save name', h.saveName],
              ['Saved', new Date(h.saveDateTime).toLocaleString()],
              ['Play time', fmtPlaytime(h.playDurationSeconds)],
              ['Version', `save ${h.saveVersion} · header ${h.headerVersion} · build ${h.buildVersion}`],
            ]}
          />
        </div>
      )}
      {result.status === 'imported' && <ReportDetails result={result} />}
      <div>
        <div style={sectionTitle}>Timings</div>
        <KV
          rows={[
            ['Header', fmtMs(result.timings.headerMs)],
            ['Parse', fmtMs(result.timings.parseMs)],
            ['Map', fmtMs(result.timings.mapMs)],
            ['Write', fmtMs(result.timings.writeMs)],
            ['Total', fmtMs(result.timings.totalMs)],
            ...(result.timings.peakWorkerMemoryMb !== null
              ? ([['Peak worker memory', `${Math.round(result.timings.peakWorkerMemoryMb)} MB`]] as Array<[string, ReactNode]>)
              : []),
          ]}
        />
      </div>
    </div>
  );
}

function ReportDetails({ result }: { result: Extract<ImportResult, { status: 'imported' }> }) {
  const r = result.report;
  const ports = r.ports;
  return (
    <>
      {r.hasMods && (
        <Warning testId="import-mods-warning">
          This save is flagged as modded. Modded buildings may show up as unresolved classes or be left out.
        </Warning>
      )}
      {r.reference.saveIsNewer && (
        <Warning testId="import-reference-warning">
          This save is from a newer game build than the reference data ({r.reference.datasetId}). Some names may be missing.
        </Warning>
      )}
      <div>
        <div style={sectionTitle}>Buildings by category</div>
        <CountGrid counts={r.categories} testId="import-categories" />
      </div>
      <div>
        <div style={sectionTitle}>Rows written</div>
        <CountGrid counts={r.tables} testId="import-tables" />
      </div>
      <div>
        <div style={sectionTitle}>Ports and partial objects</div>
        <KV
          rows={[
            ['Connected ports', (ports.connected ?? 0).toLocaleString()],
            ['Unconnected ports', (ports.unconnected ?? 0).toLocaleString()],
            ['Partial ports', (ports.partial ?? 0).toLocaleString()],
            ['Partial buildings', r.partial.buildables.toLocaleString()],
            ['Partial components', r.partial.components.toLocaleString()],
            ['Unknown objects', `${r.unknownObjects.total.toLocaleString()} (${r.unknownObjects.stored.toLocaleString()} stored)`],
            ['Parser warnings', r.warnings.total.toLocaleString()],
          ]}
        />
      </div>
      <div>
        <div style={sectionTitle}>
          Unresolved classes · {r.unresolvedClasses.distinct} distinct, {r.unresolvedClasses.total.toLocaleString()} objects
          {' · '}
          {(r.unresolvedProductionShare * 100).toFixed(1)}% of production
        </div>
        {r.unresolvedClasses.top.length ? (
          <div data-testid="import-unresolved" style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 130, overflowY: 'auto' }}>
            {r.unresolvedClasses.top.map((c) => (
              <div key={c.classPath} title={c.classPath} style={{ display: 'flex', gap: 10, fontFamily: MONO, fontSize: 11.5 }}>
                <span style={{ flex: 1, color: '#C2C8D2', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.classShort}</span>
                <span style={{ color: '#7B828D' }}>{c.count.toLocaleString()}</span>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: 12, color: '#6B7280' }}>None</div>
        )}
      </div>
      {r.provisionalTransport.missingPaths.length > 0 && (
        <div style={{ fontSize: 11.5, color: '#7B828D' }}>
          Transport data not found (provisional): {r.provisionalTransport.missingPaths.join(', ')}
        </div>
      )}
    </>
  );
}

type LinkChoice = 'new' | 'existing';

function LinkStep({ result, simulated }: { result: Extract<ImportResult, { status: 'imported' | 'unchanged' }>; simulated: boolean }) {
  const { st, persistence } = useStore();
  const { links } = useSaveLinks();
  const { createWorldFromSave, linkExistingWorld, openWorld } = useLinkActions();
  const linkedWorldId = useMemo(
    () => Object.entries(links).find(([, save]) => save === result.saveIdentifier)?.[0] ?? null,
    [links, result.saveIdentifier],
  );
  const candidates = st.worlds.filter((w) => !links[w.id]);
  const [choice, setChoice] = useState<LinkChoice>('new');
  const [target, setTarget] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target && candidates[0]) setTarget(candidates[0].id);
  }, [candidates, target]);

  const linkedWorld = linkedWorldId ? st.worlds.find((w) => w.id === linkedWorldId) : undefined;
  if (linkedWorld) {
    return (
      <div data-testid="import-linked" style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12.5 }}>
        <span style={{ flex: 1, color: '#C2C8D2' }}>
          Linked to <b style={{ color: '#E7E9ED' }}>{linkedWorld.name}</b>.
        </span>
        <button
          style={primaryBtn}
          onClick={() => {
            openWorld(linkedWorld.id, 'snapshot');
            closeImport();
          }}
        >
          Open snapshot
        </button>
      </div>
    );
  }

  const readOnly = persistence !== 'ready';
  const submit = async () => {
    setBusy(true);
    setError(null);
    const out =
      choice === 'new'
        ? await createWorldFromSave({
            saveIdentifier: result.saveIdentifier,
            name: result.header.sessionName,
            referenceDatasetId: result.status === 'imported' ? result.report.reference.datasetId : null,
          })
        : await linkExistingWorld(target, result.saveIdentifier);
    setBusy(false);
    if (!out.ok) setError(out.message);
  };

  return (
    <div data-testid="import-link-step" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
      <div style={sectionTitle}>Which world is this save?</div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, cursor: 'pointer' }}>
        <input type="radio" name="link-choice" checked={choice === 'new'} onChange={() => setChoice('new')} data-testid="link-new" />
        Create new world “{result.header.sessionName || 'Imported save'}”
      </label>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, cursor: candidates.length ? 'pointer' : 'default', color: candidates.length ? undefined : '#6B7280' }}>
        <input
          type="radio"
          name="link-choice"
          checked={choice === 'existing'}
          disabled={!candidates.length}
          onChange={() => setChoice('existing')}
          data-testid="link-existing"
        />
        Link to existing world
        <select
          value={target}
          disabled={choice !== 'existing' || !candidates.length}
          onChange={(e) => setTarget(e.target.value)}
          data-testid="link-existing-world"
          style={{ background: '#0C0D11', border: '1px solid #2A2F39', borderRadius: 7, color: '#E7E9ED', padding: '4px 8px', fontSize: 12, minWidth: 160 }}
        >
          {candidates.length === 0 && <option value="">No unlinked worlds</option>}
          {candidates.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </label>
      <div style={{ fontSize: 11.5, color: '#7B828D', lineHeight: 1.45 }}>
        Only the link is saved. Factories and lines in the world are not changed. Later imports of this save go straight to it.
      </div>
      {simulated && (
        <Warning testId="import-simulated-link-warning">
          This import is simulated. Linking is saved with this local copy's worlds only; the deployed site's worlds can't be reached from here.
        </Warning>
      )}
      {error && <div style={{ fontSize: 12, color: '#E5604D' }}>{error}</div>}
      <div>
        <button style={primaryBtn} disabled={busy || readOnly || (choice === 'existing' && !target)} onClick={submit} data-testid="link-confirm">
          {choice === 'new' ? 'Create world' : 'Link world'}
        </button>
      </div>
    </div>
  );
}

export function ImportSaveModal() {
  const { open, run } = useImportState();
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [run?.id]);
  if (!open || !run) return null;
  const r = run.result;
  const finished = !!r || !!run.crash;
  const hintMismatch = run.hint && r && r.status !== 'failed' && r.saveIdentifier !== run.hint.saveIdentifier;

  const copyReport = async () => {
    const payload = { file: { name: run.fileName, size: run.fileSize }, simulated: run.simulated, result: r, crash: run.crash };
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopied(true);
    } catch {
      window.prompt('Copy the report:', JSON.stringify(payload));
    }
  };

  return (
    <div
      onClick={() => finished && closeImport()}
      style={{ position: 'fixed', inset: 0, background: 'rgba(6,7,9,.72)', backdropFilter: 'blur(3px)', zIndex: 85, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
    >
      <div
        role="dialog"
        aria-label="Import save"
        data-testid="import-modal"
        data-status={r?.status ?? (run.crash ? 'crash' : 'running')}
        onClick={(e) => e.stopPropagation()}
        data-m-modal=""
        style={{
          width: 560,
          maxWidth: 'calc(100vw - 32px)',
          maxHeight: 'calc(100vh - 48px)',
          display: 'flex',
          flexDirection: 'column',
          background: '#101218',
          border: '1px solid #262B34',
          borderRadius: 16,
          boxShadow: '0 30px 80px rgba(0,0,0,.6)',
        }}
      >
        <div style={{ padding: '16px 22px', borderBottom: '1px solid #1C2027', display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontFamily: SG, fontWeight: 600, fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
              Import save
              {run.simulated && (
                <span data-testid="import-simulated" style={{ fontSize: 10, fontWeight: 600, color: '#F5A95B', border: '1px solid #3A2E17', background: '#16130C', borderRadius: 5, padding: '1px 7px' }}>
                  SIMULATED
                </span>
              )}
            </div>
            <div style={{ fontSize: 11.5, color: '#7B828D', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {run.fileName} · {fmtBytes(run.fileSize)}
            </div>
          </div>
          {finished && (
            <span onClick={closeImport} style={{ color: '#6B7280', cursor: 'pointer', fontSize: 20 }} aria-label="Close">
              ×
            </span>
          )}
        </div>

        <div style={{ padding: '16px 22px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Stages run={run} />

          {run.simulated && !finished && (
            <div style={{ fontSize: 11.5, color: '#7B828D' }}>Simulated import: nothing is read from the save yet. The snapshot rows are synthetic.</div>
          )}

          {run.crash && <div style={{ fontSize: 12.5, color: '#E5604D' }}>The import stopped: {run.crash}. Your worlds were not changed.</div>}

          {r?.status === 'failed' && (
            <div data-testid="import-failed" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 13, color: '#E5604D' }}>{ERROR_LABEL[r.error.code] ?? ERROR_LABEL.unknown}</div>
              <div style={{ fontFamily: MONO, fontSize: 11.5, color: '#9AA0AA' }}>
                {r.error.code} at {r.error.stage}: {r.error.message}
              </div>
              <div style={{ fontSize: 12, color: '#7B828D' }}>Your worlds and the previous snapshot are unchanged.</div>
            </div>
          )}

          {r?.status === 'unchanged' && (
            <div data-testid="import-unchanged" style={{ fontSize: 13, color: '#5BCB86' }}>
              No changes since the last import of this save. Nothing was re-read.
            </div>
          )}

          {hintMismatch && (
            <Warning testId="import-hint-mismatch">This file is a different save than the world you refreshed. It was imported as its own save.</Warning>
          )}

          {r && r.status !== 'failed' && <LinkStep result={r} simulated={run.simulated} />}
          {r && r.status === 'imported' && <ChangesStep saveIdentifier={r.saveIdentifier} />}
          {r && <Summary result={r} />}
        </div>

        <div style={{ padding: '12px 22px', borderTop: '1px solid #1C2027', display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button style={btn} onClick={copyReport} disabled={!finished} data-testid="import-copy-report">
            {copied ? 'Copied' : 'Copy report'}
          </button>
          <button style={btn} onClick={closeImport} disabled={!finished} data-testid="import-close">
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
