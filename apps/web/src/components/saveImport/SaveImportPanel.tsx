// Step 6 §4 and §6 on the Worlds screen: "Import .sav", the drop zone, the save path hint, and
// per linked world its save, last import and "Refresh from save". Behind `?feature=savImport`.
import { useCallback, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import { startImport, useImportState, type ImportHint } from '../../saveImport/controller';
import {
  hasFilePicker,
  looksLikeSave,
  pickSaveWithPicker,
  readHandle,
  SAV_ACCEPT,
  SAVE_PATH_HINT,
  saveFromDrop,
  type PickedSave,
} from '../../saveImport/fileAccess';
import { useSaveLinks } from '../../saveImport/useSaveLinks';
import { useStore } from '../../state/store';
import { MONO } from '../bits';

const ghostBtn: CSSProperties = {
  background: 'transparent',
  border: '1px solid #262B34',
  borderRadius: 7,
  padding: '5px 10px',
  cursor: 'pointer',
  color: '#9AA0AA',
  fontSize: 11.5,
};

function timeAgo(iso: string | null): string {
  if (!iso) return 'never';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** Shared picking logic: Chromium's picker when there is one, else the hidden file input. */
export function useSaveChooser() {
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingHint = useRef<ImportHint | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback((picked: PickedSave, hint: ImportHint | null) => {
    setError(null);
    if (!looksLikeSave(picked.file)) {
      setError(`${picked.file.name} isn't a .sav file.`);
      return;
    }
    void startImport(picked, hint);
  }, []);

  const choose = useCallback(
    async (hint: ImportHint | null) => {
      setError(null);
      if (hasFilePicker()) {
        try {
          const picked = await pickSaveWithPicker();
          if (picked) run(picked, hint);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Could not open the file.');
        }
        return;
      }
      pendingHint.current = hint;
      inputRef.current?.click();
    },
    [run],
  );

  const input = (
    <input
      ref={inputRef}
      type="file"
      accept={SAV_ACCEPT}
      data-testid="sav-file-input"
      style={{ display: 'none' }}
      onChange={(e) => {
        const file = e.target.files?.[0];
        const hint = pendingHint.current;
        pendingHint.current = null;
        e.target.value = '';
        if (file) run({ file, handle: null }, hint);
      }}
    />
  );

  return { choose, run, input, error, setError };
}

export type SaveChooser = ReturnType<typeof useSaveChooser>;

/** Drop handlers for the whole Worlds screen, plus whether a file is being dragged over it. */
export function useSaveDrop(chooser: SaveChooser) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');
  return {
    over,
    handlers: {
      onDragEnter: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        depth.current += 1;
        setOver(true);
      },
      onDragOver: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      },
      onDragLeave: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      },
      onDrop: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        void saveFromDrop(e.dataTransfer).then((picked) => picked && chooser.run(picked, null));
      },
    },
  };
}

export function ImportSaveButton({ chooser }: { chooser: SaveChooser }) {
  const { persistence } = useStore();
  const { run } = useImportState();
  const busy = !!run && !run.result && !run.crash;
  return (
    <button
      onClick={() => void chooser.choose(null)}
      disabled={persistence !== 'ready' || busy}
      style={{ ...ghostBtn, color: '#F5A95B', borderColor: '#3A2E17' }}
      data-testid="import-sav-button"
      title="Read a Satisfactory .sav into a snapshot"
    >
      Import .sav
    </button>
  );
}

export function SaveDropZone({ chooser, over }: { chooser: SaveChooser; over: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(SAVE_PATH_HINT);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt('Copy the save folder path:', SAVE_PATH_HINT);
    }
  };
  return (
    <div
      data-testid="sav-drop-zone"
      style={{
        border: `1px dashed ${over ? '#F5882E' : '#2E343F'}`,
        background: over ? 'rgba(245,136,46,.06)' : 'transparent',
        borderRadius: 12,
        padding: '14px 17px',
        marginBottom: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      <div style={{ fontSize: 12.5, color: '#C2C8D2' }}>
        Drop a <b>.sav</b> anywhere on this screen, or{' '}
        <span onClick={() => void chooser.choose(null)} style={{ color: '#F5882E', cursor: 'pointer' }}>
          choose a file
        </span>
        . Importing reads the save into a snapshot; your factories and plans aren't changed.
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: '#7B828D', flexWrap: 'wrap' }}>
        <span>Saves on Windows:</span>
        <code style={{ fontFamily: MONO, color: '#9AA0AA', background: '#0C0D11', border: '1px solid #1C2027', borderRadius: 5, padding: '2px 6px' }}>
          {SAVE_PATH_HINT}
        </code>
        <button onClick={copy} style={{ ...ghostBtn, padding: '2px 8px', fontSize: 11 }} data-testid="copy-save-path">
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {chooser.error && <div style={{ fontSize: 12, color: '#E5604D' }}>{chooser.error}</div>}
    </div>
  );
}

/** One linked world's save line under its name, or nothing for a manual world. */
export function WorldSaveLine({ worldId }: { worldId: string }): ReactNode {
  const { links, sources } = useSaveLinks();
  const save = links[worldId];
  if (!save) return null;
  const src = sources[save];
  return (
    <div data-testid="world-save-line" style={{ fontSize: 11.5, color: '#7B828D', marginTop: 3, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ fontSize: 9.5, fontWeight: 600, color: '#6FA8DC', border: '1px solid #1E3247', background: '#0D1620', borderRadius: 5, padding: '0 6px' }}>
        LINKED
      </span>
      <span>{src ? src.saveName : 'Save linked'}</span>
      <span>· last import {timeAgo(src?.lastImportAt ?? null)}</span>
    </div>
  );
}

/** "Refresh from save": re-read the remembered file, or ask for it when there's no handle. */
export function RefreshFromSaveButton({ worldId, chooser }: { worldId: string; chooser: SaveChooser }): ReactNode {
  const { links, sources } = useSaveLinks();
  const { persistence } = useStore();
  const { run } = useImportState();
  const save = links[worldId];
  if (!save) return null;
  const busy = !!run && !run.result && !run.crash;
  const hint: ImportHint = { worldId, saveIdentifier: save };
  const refresh = async () => {
    const handle = sources[save]?.handle ?? null;
    if (!handle) return chooser.choose(hint);
    const read = await readHandle(handle, true);
    if (read.ok) return chooser.run(read.picked, hint);
    chooser.setError(
      read.reason === 'missing'
        ? 'The remembered save file was moved or deleted. Choose it again.'
        : read.reason === 'denied'
          ? 'Permission to read the save was not granted. Choose the file instead.'
          : 'This browser cannot re-open the file. Choose it again.',
    );
    if (read.reason !== 'denied') await chooser.choose(hint);
  };
  return (
    <button
      onClick={() => void refresh()}
      disabled={persistence !== 'ready' || busy}
      style={{ ...ghostBtn, color: '#6FA8DC', borderColor: '#1E3247' }}
      data-testid="refresh-from-save"
      title={sources[save]?.fileName ? `Re-read ${sources[save]!.fileName}` : 'Choose the save file again'}
    >
      Refresh from save
    </button>
  );
}
