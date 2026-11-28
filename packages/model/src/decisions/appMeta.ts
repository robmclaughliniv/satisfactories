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

/** Fold validated rows into an `AppMeta` record. Unknown or invalid rows are ignored. */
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
