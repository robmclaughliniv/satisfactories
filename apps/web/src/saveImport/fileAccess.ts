// Step 6 §4: getting a `.sav` into the app.
// - Chromium: `showOpenFilePicker`, and drops carry a `FileSystemFileHandle` too. The handle is
//   remembered per save, so "Refresh from save" can re-read the file without a picker.
// - Everywhere else: `<input type="file" accept=".sav">` and drag-and-drop.

export type PickedSave = {
  file: File;
  /** Null when the browser gave no handle (file input, Firefox/Safari drops). */
  handle: FileSystemFileHandle | null;
};

/** Where the game keeps saves on Windows (shown with a copy button). */
export const SAVE_PATH_HINT = '%LOCALAPPDATA%\\FactoryGame\\Saved\\SaveGames\\';

export const SAV_ACCEPT = '.sav';

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export function hasFilePicker(): boolean {
  return typeof window !== 'undefined' && typeof window.showOpenFilePicker === 'function';
}

/**
 * Chromium's picker. Resolves null when cancelled. Callers without the picker use a file input
 * (rendered by the UI, so tests can drive it).
 */
export async function pickSaveWithPicker(): Promise<PickedSave | null> {
  try {
    const [handle] = await window.showOpenFilePicker!({
      multiple: false,
      types: [{ description: 'Satisfactory save', accept: { 'application/octet-stream': ['.sav'] } }],
    });
    return { file: await handle.getFile(), handle };
  } catch (err) {
    if (isAbort(err)) return null;
    throw err;
  }
}

/** The first file of a drop, with its handle where the browser offers one. */
export async function saveFromDrop(dt: DataTransfer): Promise<PickedSave | null> {
  const item = [...dt.items].find((i) => i.kind === 'file');
  if (item?.getAsFileSystemHandle) {
    try {
      const h = await item.getAsFileSystemHandle();
      if (h && h.kind === 'file') {
        const handle = h as FileSystemFileHandle;
        return { file: await handle.getFile(), handle };
      }
    } catch {
      // fall back to the plain file
    }
  }
  const file = item?.getAsFile() ?? dt.files[0] ?? null;
  return file ? { file, handle: null } : null;
}

export function looksLikeSave(file: File): boolean {
  return /\.sav$/i.test(file.name);
}

export type HandleRead = { ok: true; picked: PickedSave } | { ok: false; reason: 'denied' | 'missing' | 'unsupported' };

/**
 * Re-read a remembered handle. `queryPermission()` first; `requestPermission()` only when
 * `fromClick` (browsers only allow the prompt inside a user gesture).
 */
export async function readHandle(handle: unknown, fromClick: boolean): Promise<HandleRead> {
  const h = handle as FileSystemFileHandle | null;
  if (!h || typeof h.getFile !== 'function') return { ok: false, reason: 'unsupported' };
  try {
    let state: PermissionState = h.queryPermission ? await h.queryPermission({ mode: 'read' }) : 'granted';
    if (state === 'prompt' && fromClick && h.requestPermission) state = await h.requestPermission({ mode: 'read' });
    if (state !== 'granted') return { ok: false, reason: 'denied' };
    return { ok: true, picked: { file: await h.getFile(), handle: h } };
  } catch (err) {
    // NotFoundError: the file was moved or deleted since it was picked.
    if (err instanceof DOMException && err.name === 'NotFoundError') return { ok: false, reason: 'missing' };
    if (isAbort(err)) return { ok: false, reason: 'denied' };
    throw err;
  }
}
