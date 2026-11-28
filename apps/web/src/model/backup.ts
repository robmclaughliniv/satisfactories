// Legacy v10 JSON backup. Since Step 5 only used in read-only mode (the one-time
// migration failed), so the data in localStorage can still be saved to a file.
import { defaultBackupFilename, serializeBackup, type PersistedStateV2 } from '@satisfactories/model';

export { buildBackupEnvelope, defaultBackupFilename } from '@satisfactories/model';

async function writeBackup(handle: FileSystemFileHandle, envelope: PersistedStateV2): Promise<void> {
  const writable = await handle.createWritable();
  await writable.write(serializeBackup(envelope));
  await writable.close();
}

async function saveViaFilePicker(envelope: PersistedStateV2): Promise<void> {
  const handle = await window.showSaveFilePicker!({
    suggestedName: defaultBackupFilename(),
    types: [
      {
        description: 'Satisfactories backup',
        accept: { 'application/json': ['.json'] },
      },
    ],
  });
  await writeBackup(handle, envelope);
}

function saveViaDownload(envelope: PersistedStateV2): void {
  const blob = new Blob([serializeBackup(envelope)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = defaultBackupFilename();
  anchor.click();
  URL.revokeObjectURL(url);
}

export async function saveBackupToFile(envelope: PersistedStateV2): Promise<boolean> {
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      await saveViaFilePicker(envelope);
      return true;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return false;
      throw err;
    }
  }
  saveViaDownload(envelope);
  return true;
}
