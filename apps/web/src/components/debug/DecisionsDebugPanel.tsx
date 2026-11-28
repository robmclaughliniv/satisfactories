import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { readStats, runFirstBootMigration, type DecisionsStats } from '@satisfactories/decisions-store';
import { saveBytes } from '../../model/files';
import { bootDecisions, EXPORT_FILE_TYPE, exportDecisions, getDecisions, loadV10, markExported } from '../../decisions/runtime';

// Hidden panel for the Step 5 decisions store (`?debug=decisions`). Not in the nav.

const panel: CSSProperties = {
  position: 'fixed',
  right: 12,
  bottom: 12,
  zIndex: 2000,
  width: 360,
  maxHeight: 'calc(100vh - 24px)',
  overflowY: 'auto',
  background: '#0F1116',
  border: '1px solid #2E343F',
  borderRadius: 10,
  padding: 12,
  color: '#E7E9ED',
  fontFamily: "'IBM Plex Mono',ui-monospace,monospace",
  fontSize: 11.5,
  boxShadow: '0 6px 24px rgba(0,0,0,0.5)',
};

const btn: CSSProperties = {
  background: '#15171D',
  border: '1px solid #262B34',
  borderRadius: 6,
  padding: '5px 9px',
  color: '#E7E9ED',
  cursor: 'pointer',
  fontSize: 11.5,
};

const fmtKiB = (n: number) => `${(n / 1024).toFixed(1)} KiB`;

function Row({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
      <span style={{ color: '#7B828D' }}>{label}</span>
      <span data-testid={testId}>{value}</span>
    </div>
  );
}

export default function DecisionsDebugPanel() {
  const [open, setOpen] = useState(true);
  const [stats, setStats] = useState<DecisionsStats | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    await bootDecisions().catch(() => undefined);
    const { db, dispatcher } = getDecisions();
    await dispatcher.flushAll().catch(() => undefined);
    setStats(await readStats(db));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      setMessage(`${label} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const exportNow = () =>
    run('Export', async () => {
      const out = await exportDecisions();
      if (await saveBytes(out.filename, out.bytes, EXPORT_FILE_TYPE)) {
        await markExported(out.exportedAt);
        setMessage(`Exported ${out.filename}: ${fmtKiB(out.bytes.byteLength)} gz, ${fmtKiB(out.jsonBytes)} JSON`);
      }
      await refresh();
    });

  const rerunMigration = () =>
    run('Re-run migration', async () => {
      if (
        !window.confirm(
          "Re-run the migration from localStorage? This replaces every world in the decisions DB with the copy in localStorage (satisfactories:v2). Changes made since the first migration are lost unless they're in an export.",
        )
      )
        return;
      const { db, dispatcher } = getDecisions();
      dispatcher.discardPending();
      const r = await runFirstBootMigration({ db, storage: window.localStorage, loadV10, force: true });
      if (r.status === 'failed') throw new Error(r.error);
      window.location.reload();
    });

  const clearDb = () =>
    run('Clear decisions DB', async () => {
      if (
        !window.confirm(
          'Clear the decisions DB? Every world in it is deleted. On the next load the app migrates again from localStorage, if it has data.',
        )
      )
        return;
      const { repo, dispatcher } = getDecisions();
      dispatcher.discardPending();
      await repo.clearAll();
      window.location.reload();
    });

  if (!open) {
    return (
      <button type="button" style={{ ...panel, width: 'auto', padding: '6px 10px', cursor: 'pointer' }} onClick={() => setOpen(true)}>
        decisions
      </button>
    );
  }

  const meta = stats?.meta;
  return (
    <div style={panel} data-testid="decisions-debug">
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
        <strong style={{ flex: 1 }}>Decisions store</strong>
        <button type="button" style={{ ...btn, padding: '2px 7px' }} onClick={() => setOpen(false)} aria-label="Collapse">
          –
        </button>
      </div>
      {stats ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <Row label="schema version" value={String(meta?.decisions_schema_version ?? '—')} testId="dec-schema-version" />
          <Row label="migrated_from_v10_at" value={meta?.migrated_from_v10_at ?? '—'} testId="dec-marker" />
          <Row label="last_export_at" value={meta?.last_export_at ?? '—'} testId="dec-last-export" />
          <Row
            label="command_log"
            value={`${stats.commandLog.count} rows · ${fmtKiB(stats.commandLog.bytes)}`}
            testId="dec-command-log"
          />
          <Row
            label="checkpoints"
            value={`${stats.checkpoints.count} · ${fmtKiB(stats.checkpoints.bytes)}`}
            testId="dec-checkpoints"
          />
          <div style={{ borderTop: '1px solid #1C2027', margin: '6px 0' }} />
          {Object.entries(stats.counts).map(([name, n]) => (
            <Row key={name} label={name} value={String(n)} testId={`dec-count-${name}`} />
          ))}
        </div>
      ) : (
        <div>Loading…</div>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
        <button type="button" style={btn} disabled={!!busy} onClick={exportNow} data-testid="dec-export">
          Export now
        </button>
        <button type="button" style={btn} disabled={!!busy} onClick={() => void refresh()}>
          Refresh
        </button>
        <button type="button" style={btn} disabled={!!busy} onClick={rerunMigration} data-testid="dec-rerun">
          Re-run migration from localStorage
        </button>
        <button type="button" style={{ ...btn, color: '#E5604D' }} disabled={!!busy} onClick={clearDb} data-testid="dec-clear">
          Clear decisions DB
        </button>
      </div>
      {busy && <div style={{ marginTop: 8, color: '#7B828D' }}>{busy}…</div>}
      {message && (
        <div style={{ marginTop: 8 }} data-testid="dec-message">
          {message}
        </div>
      )}
    </div>
  );
}
