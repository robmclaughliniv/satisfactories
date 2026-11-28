// Save and pick files: File System Access API where the browser has it, otherwise a
// download link / hidden file input.

export type PickedFile = { name: string; bytes: Uint8Array };

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/** Save bytes under `filename`. Returns false when the user cancelled the picker. */
export async function saveBytes(
  filename: string,
  bytes: Uint8Array,
  type: { mime: string; description: string; extensions: string[] },
): Promise<boolean> {
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: type.description, accept: { [type.mime]: type.extensions } }],
      });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return true;
    } catch (err) {
      if (isAbort(err)) return false;
      throw err;
    }
  }
  const blob = new Blob([bytes], { type: type.mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}

async function toPicked(file: File): Promise<PickedFile> {
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
}

/** Let the user pick one file. Resolves null when they cancel. */
export async function pickFile(accept: Record<string, string[]>, description: string): Promise<PickedFile | null> {
  if (typeof window.showOpenFilePicker === 'function') {
    try {
      const [handle] = await window.showOpenFilePicker({ multiple: false, types: [{ description, accept }] });
      return toPicked(await handle.getFile());
    } catch (err) {
      if (isAbort(err)) return null;
      throw err;
    }
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = Object.entries(accept)
      .flatMap(([mime, exts]) => [mime, ...exts])
      .join(',');
    input.style.display = 'none';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return resolve(null);
      try {
        resolve(await toPicked(file));
      } catch (err) {
        reject(err);
      }
    });
    input.addEventListener('cancel', () => {
      input.remove();
      resolve(null);
    });
    document.body.appendChild(input);
    input.click();
  });
}
