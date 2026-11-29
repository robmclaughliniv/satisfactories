import { mapSave } from '@satisfactories/importer';
import { dataset } from '@satisfactories/reference';
import { savReader } from '@satisfactories/sav-parser';
import { defineGoldenSuite } from './vitest';

// Full-save golden tests (Step 6 Track 2): the same parse → map the app runs in the
// snapshot-store worker, minus the SQLite write. They skip when the saves aren't downloaded
// (`pnpm fixtures:fetch`) or a golden is pending. Refresh with `UPDATE_GOLDENS=1`.
defineGoldenSuite({
  runImport: async (buffer, fixture) => {
    const header = savReader.readHeader(buffer);
    const raw = await savReader.parseSave(buffer);
    const { report } = mapSave(raw, header, dataset, {
      snapshotId: `golden-${fixture.name}`,
      importedAt: '2026-01-01T00:00:00.000Z',
      fileSize: buffer.byteLength,
      fileMtime: header.saveDateTime,
    });
    return { header, report };
  },
});
