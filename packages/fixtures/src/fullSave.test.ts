import { defineGoldenSuite } from './vitest';

// Full-save golden tests. Every test skips until Step 6 Track 2 replaces `null` with the real
// pipeline, roughly:
//
//   runImport: async (buffer, fixture) => {
//     const header = reader.readHeader(buffer);
//     const raw = await reader.parseSave(buffer);
//     const { report } = mapSave(raw, header, reference, { snapshotId: fixture.name, ... });
//     return { header, report };
//   }
//
// They also skip when the saves aren't downloaded (`pnpm fixtures:fetch`) or a golden is pending.
defineGoldenSuite({ runImport: null });
