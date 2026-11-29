import { z } from 'zod';

/**
 * D-5b (Step 5): key/value bookkeeping for the decisions DB. Not a decision and not part of
 * the export envelope.
 * - `decisions_schema_version`: the decisions layer version the DB was written with.
 * - `migrated_from_v10_at`: set once the one-time v10 localStorage → Dexie migration has run
 *   (or was skipped because there was nothing to migrate). Never cleared by the app.
 * - `last_export_at`: when the user last exported a `.satisfactories.json.gz` (seeded from the
 *   legacy `satisfactories:last-backup-at` key during the migration).
 */
export const APP_META_KEYS = ['decisions_schema_version', 'migrated_from_v10_at', 'last_export_at'] as const;
export type AppMetaKey = (typeof APP_META_KEYS)[number];

export const AppMetaRowSchema = z.discriminatedUnion('key', [
  z.object({ key: z.literal('decisions_schema_version'), value: z.number().int().positive() }),
  z.object({ key: z.literal('migrated_from_v10_at'), value: z.string() }),
  z.object({ key: z.literal('last_export_at'), value: z.string() }),
]);
export type AppMetaRow = z.infer<typeof AppMetaRowSchema>;

export type AppMeta = {
  decisions_schema_version: number | null;
  migrated_from_v10_at: string | null;
  last_export_at: string | null;
};

export function emptyAppMeta(): AppMeta {
  return { decisions_schema_version: null, migrated_from_v10_at: null, last_export_at: null };
}

/** Fold validated rows into an `AppMeta` record. Unknown or invalid rows (save sources too) are ignored. */
export function appMetaFromRows(rows: unknown[]): AppMeta {
  const meta = emptyAppMeta();
  for (const raw of rows) {
    const parsed = AppMetaRowSchema.safeParse(raw);
    if (!parsed.success) continue;
    const row = parsed.data;
    (meta as Record<string, unknown>)[row.key] = row.value;
  }
  return meta;
}

// ---------------------------------------------------------------------------
// Remembered save files (Step 6 §4, §6). One `app_meta` row per save identifier, under
// `save_source:<saveIdentifier>`, beside the fixed keys above. App bookkeeping like the rest of
// `app_meta`: not a decision, not exported, not part of `AppMeta`.

export const SAVE_SOURCE_KEY_PREFIX = 'save_source:' as const;

export function saveSourceKey(saveIdentifier: string): string {
  return SAVE_SOURCE_KEY_PREFIX + saveIdentifier;
}

export const SaveSourceSchema = z.object({
  saveIdentifier: z.string().min(1),
  /** The `.sav` file's name when it was picked. */
  fileName: z.string().nullable(),
  /**
   * Chromium's `FileSystemFileHandle`, so "Refresh from save" can re-read the file. Null where the
   * file came from `<input type="file">` or a drop without a handle. Stored as is (IndexedDB
   * structured-clones handles), so the schema doesn't look inside it.
   */
  handle: z.unknown().nullable(),
  saveName: z.string(),
  sessionName: z.string(),
  /** ISO 8601: the last import that wrote a snapshot. */
  lastImportAt: z.string().nullable(),
  /** ISO 8601: the last import attempt that read this save, `unchanged` included. */
  lastCheckedAt: z.string(),
});
export type SaveSource = z.infer<typeof SaveSourceSchema> & { handle: unknown | null };

export const SaveSourceRowSchema = z
  .object({
    key: z.string().startsWith(SAVE_SOURCE_KEY_PREFIX),
    value: SaveSourceSchema,
  })
  .refine((row) => row.key === saveSourceKey(row.value.saveIdentifier), {
    message: 'save_source key must match its saveIdentifier',
  });
export type SaveSourceRow = { key: string; value: SaveSource };

/** Any row the `app_meta` table may hold. */
export type AnyAppMetaRow = AppMetaRow | SaveSourceRow;

/** A validated save source from a raw `app_meta` row, or null for anything else. */
export function saveSourceFromRow(raw: unknown): SaveSource | null {
  const parsed = SaveSourceRowSchema.safeParse(raw);
  return parsed.success ? (parsed.data.value as SaveSource) : null;
}
