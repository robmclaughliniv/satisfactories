import { z } from 'zod';

/**
 * The `.sav` header, as read by `SaveReader.readHeader` without inflating the body.
 *
 * Plain JSON values only (no brands, no bigint), so `@satisfactories/sav-parser` can declare the
 * same shape without importing this package and the object can cross `postMessage`.
 *
 * Field sources (header v14, spike round 1 and 2): `headerVersion` is the header type
 * (13 on U8→1.0 saves, 14 on 1.1/1.2); `saveVersion` is 46 / 52 / 58 / 60 in the tested corpus.
 */
export const SaveHeaderSchema = z.object({
  /** Header type, e.g. 14. */
  headerVersion: z.number().int().nonnegative(),
  /** Save version, e.g. 60 on 1.2. */
  saveVersion: z.number().int().nonnegative(),
  /** Game build (changelist), e.g. 520140. Compared with the reference dataset's build. */
  buildVersion: z.number().int().nonnegative(),
  /** The save slot's name as the game shows it. */
  saveName: z.string(),
  /** Map name from the header, e.g. "Persistent_Level". */
  mapName: z.string(),
  /** The session's name; the default name for a new world. */
  sessionName: z.string(),
  playDurationSeconds: z.number().int().nonnegative(),
  /** When the game wrote the save, as ISO 8601 UTC (converted from the header's .NET ticks). */
  saveDateTime: z.string(),
  /** Stable per world across saves. The snapshot store keys one world DB by it. */
  saveIdentifier: z.string().min(1),
  /** Hash of the compressed body as lowercase hex. Same identifier + same hash = unchanged save. */
  saveDataHash: z.string().regex(/^[0-9a-f]+$/),
  isCreativeModeEnabled: z.boolean(),
  /** The header's modded-save flag. */
  isModdedSave: z.boolean(),
  /** The header's raw mod metadata string, when it has one. */
  modMetadata: z.string().nullable(),
});
export type SaveHeader = z.infer<typeof SaveHeaderSchema>;
