import { describe, expect, it } from 'vitest';
import { APP_META_KEYS, AppMetaRowSchema, appMetaFromRows, emptyAppMeta } from './appMeta';

describe('app_meta (D-5b)', () => {
  it('accepts each known key with its value type', () => {
    expect(AppMetaRowSchema.parse({ key: 'decisions_schema_version', value: 1 })).toEqual({
      key: 'decisions_schema_version',
      value: 1,
    });
    expect(AppMetaRowSchema.parse({ key: 'migrated_from_v10_at', value: '2026-01-01T00:00:00.000Z' }).key).toBe(
      'migrated_from_v10_at',
    );
    expect(AppMetaRowSchema.parse({ key: 'last_export_at', value: '2026-01-01T00:00:00.000Z' }).key).toBe(
      'last_export_at',
    );
    expect(APP_META_KEYS).toEqual(['decisions_schema_version', 'migrated_from_v10_at', 'last_export_at']);
  });

  it('rejects unknown keys and wrong value types', () => {
    expect(AppMetaRowSchema.safeParse({ key: 'other', value: 'x' }).success).toBe(false);
    expect(AppMetaRowSchema.safeParse({ key: 'decisions_schema_version', value: '1' }).success).toBe(false);
    expect(AppMetaRowSchema.safeParse({ key: 'migrated_from_v10_at', value: 5 }).success).toBe(false);
  });

  it('folds rows into a record and ignores junk', () => {
    expect(appMetaFromRows([])).toEqual(emptyAppMeta());
    expect(
      appMetaFromRows([
        { key: 'decisions_schema_version', value: 1 },
        { key: 'last_export_at', value: '2026-02-02T00:00:00.000Z' },
        { key: 'bogus', value: 1 },
      ]),
    ).toEqual({
      decisions_schema_version: 1,
      migrated_from_v10_at: null,
      last_export_at: '2026-02-02T00:00:00.000Z',
    });
  });
});
