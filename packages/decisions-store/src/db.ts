import Dexie, { type Table } from 'dexie';
import type {
  AnyAppMetaRow,
  AuditDismissalRow,
  CommandEnvelope,
  DraftRow,
  FactoryRow,
  FavoritesRow,
  LineOverrideRow,
  LineRow,
  LinkRow,
  ManualWorldRow,
  MembershipOverrideRow,
  MetricHistoryRow,
  StorageRoleRow,
  WorldDecisions,
  WorldRow,
  BackupV1Row,
  PlanMigrationReportRow,
  PlannedLineRow,
  PlannedLinkRow,
  PlannedRouteRow,
  PlannedStationRow,
  PlannedSupplyRow,
} from '@satisfactories/model';

/** Single decisions database (schema-design-step3 §2). */
export const DECISIONS_DB_NAME = 'satisfactories-decisions';

/**
 * Key in the `favorites` table for the app-wide row (`world_id: null`). IndexedDB keys
 * can't be null, so the table uses out-of-line keys: the world id, or this sentinel.
 * It is also the `world_id` that favorites commands carry (see `GLOBAL_SCOPE`).
 */
export const GLOBAL_SCOPE = '__global__';

/**
 * Dexie schema in use. **1** is what the app opens today. **2** adds the empty plan stores for
 * the Phase 5.1b cutover (design §3, §3.6) and is opt-in: nothing in the app passes it yet.
 *
 * Why opt-in: opening at 2 upgrades the database for every tab. Dexie 4 lets an older build open
 * the upgraded database (it retries a VersionError without a version, and a tab that's open
 * closes and reopens on `versionchange`), and the v2 stores are additive, so an older build keeps
 * working. But that build doesn't know the plan tables, so once the cutover writes them an older
 * tab would keep editing `manual_world`. The cutover must therefore make other tabs reload first
 * (see `planStore.ts`); until it ships, the app stays at 1.
 */
export type DecisionsSchema = 1 | 2;
export const DECISIONS_DEXIE_SCHEMA_DEFAULT: DecisionsSchema = 1;

export type DecisionsDbOptions = ConstructorParameters<typeof Dexie>[1] & { schema?: DecisionsSchema };

/** Stores added at Dexie version 2. All per-world, keyed like the v1 tables. */
export const PLAN_STORES = {
  planned_line: '[world_id+id], world_id, factory_id',
  planned_supply: '[world_id+id], world_id, factory_id',
  planned_link: '[world_id+id], world_id',
  planned_station: '[world_id+id], world_id, factory_id',
  planned_route: '[world_id+id], world_id',
  plan_migration_report: 'world_id',
  backup_v1: '[world_id+id], world_id',
} as const;

/** Command log row as stored: `seq` is assigned by IndexedDB (auto-increment, global across worlds). */
export type StoredCommand = { seq?: number; world_id: string; at: string; name: string; command: CommandEnvelope };

/** Snapshot of one scope's decisions after command `seq` (command_log not included). */
export type CheckpointRow = { id?: number; world_id: string; seq: number; created_at: string; decisions: WorldDecisions };

/**
 * Per-world tables use the compound primary key `[world_id+id]`: v10 factory ids are not
 * unique across worlds (the sample template reuses `f1`, `f2`, … every time it's loaded).
 */
export class DecisionsDb extends Dexie {
  world!: Table<WorldRow, string>;
  manual_world!: Table<ManualWorldRow, string>;
  factory!: Table<FactoryRow, [string, string]>;
  membership_override!: Table<MembershipOverrideRow, [string, string]>;
  line!: Table<LineRow, [string, string]>;
  line_override!: Table<LineOverrideRow, [string, string]>;
  link!: Table<LinkRow, [string, string]>;
  storage_role!: Table<StorageRoleRow, [string, string]>;
  audit_dismissal!: Table<AuditDismissalRow, [string, string]>;
  favorites!: Table<FavoritesRow, string>;
  metric_history!: Table<MetricHistoryRow, [string, string]>;
  draft!: Table<DraftRow, [string, string]>;
  command_log!: Table<StoredCommand, number>;
  checkpoint!: Table<CheckpointRow, number>;
  app_meta!: Table<AnyAppMetaRow, string>;

  /** Only defined when opened with `{ schema: 2 }`. Use `planTables()` or `requirePlanSchema()`. */
  planned_line!: Table<PlannedLineRow, [string, string]>;
  planned_supply!: Table<PlannedSupplyRow, [string, string]>;
  planned_link!: Table<PlannedLinkRow, [string, string]>;
  planned_station!: Table<PlannedStationRow, [string, string]>;
  planned_route!: Table<PlannedRouteRow, [string, string]>;
  plan_migration_report!: Table<PlanMigrationReportRow, string>;
  backup_v1!: Table<BackupV1Row, [string, string]>;

  readonly schema: DecisionsSchema;
  private newerSchema = false;

  constructor(name = DECISIONS_DB_NAME, opts?: DecisionsDbOptions) {
    const { schema = DECISIONS_DEXIE_SCHEMA_DEFAULT, ...dexieOpts } = opts ?? {};
    super(name, dexieOpts);
    this.schema = schema;
    this.guardAgainstNewerSchema();
    this.version(1).stores({
      world: 'id',
      manual_world: 'world_id',
      factory: '[world_id+id], world_id',
      membership_override: '[world_id+id], world_id, [world_id+machine_key]',
      line: '[world_id+id], world_id',
      line_override: '[world_id+id], world_id, [world_id+machine_key]',
      link: '[world_id+id], world_id',
      storage_role: '[world_id+id], world_id, [world_id+machine_key]',
      audit_dismissal: '[world_id+id], world_id',
      favorites: '',
      metric_history: '[world_id+id], world_id',
      draft: '[world_id+id], world_id',
      command_log: '++seq, world_id, [world_id+seq]',
      checkpoint: '++id, world_id, [world_id+seq]',
      app_meta: 'key',
    });
    // Additive only: no upgrade function, no change to a v1 store. The stores start empty.
    if (schema >= 2) this.version(2).stores(PLAN_STORES);
  }

  /**
   * True once a newer build has upgraded the database past this connection's schema (seen at
   * open, or when another tab upgrades it). From then on this connection refuses every write with
   * `NewerSchemaError`, so an out-of-date tab can't keep editing data the newer build moved
   * (e.g. `manual_world` after the plan cutover). Reads keep working; a reload fixes it.
   */
  get newerSchemaInstalled(): boolean {
    return this.newerSchema;
  }

  private guardAgainstNewerSchema(): void {
    const declared = () => Math.round(this.verno);
    // Native IDB versions are Dexie version × 10; Dexie may add 1 to patch a schema in place,
    // which stays in the same tens and isn't a newer schema.
    const isNewer = (native: number | null | undefined) => typeof native === 'number' && Math.floor(native / 10) > declared();
    this.on('versionchange', (ev: IDBVersionChangeEvent) => {
      if (isNewer(ev.newVersion)) this.newerSchema = true;
    });
    this.on('ready', () => {
      if (isNewer(this.backendDB()?.version)) this.newerSchema = true;
    });
    this.use({
      stack: 'dbcore',
      name: 'newer-schema-guard',
      create: (down) => ({
        ...down,
        table: (tableName) => {
          const table = down.table(tableName);
          return {
            ...table,
            mutate: (req) =>
              this.newerSchema ? Promise.reject(new NewerSchemaError()) : table.mutate(req),
          };
        },
      }),
    });
  }

  /** True when this connection declares the plan stores. */
  get hasPlanStores(): boolean {
    return this.schema >= 2;
  }

  /** The v2 plan stores, or [] at schema 1. */
  get planTables(): Table[] {
    if (!this.hasPlanStores) return [];
    return [
      this.planned_line,
      this.planned_supply,
      this.planned_link,
      this.planned_station,
      this.planned_route,
      this.plan_migration_report,
      this.backup_v1,
    ];
  }

  /** Every table, for transactions that touch them all. */
  get allTables(): Table[] {
    return [
      this.world,
      this.manual_world,
      this.factory,
      this.membership_override,
      this.line,
      this.line_override,
      this.link,
      this.storage_role,
      this.audit_dismissal,
      this.favorites,
      this.metric_history,
      this.draft,
      this.command_log,
      this.checkpoint,
      this.app_meta,
      ...this.planTables,
    ];
  }
}

/** A write was refused because a newer build upgraded the database. Reload the tab. */
export class NewerSchemaError extends Error {
  constructor() {
    super('A newer version of the app updated your data in another tab. Reload this tab to keep editing.');
    this.name = 'NewerSchemaError';
  }
}

/** Throws unless `db` was opened with the plan stores. */
export function requirePlanSchema(db: DecisionsDb): void {
  if (!db.hasPlanStores) throw new Error('the plan tables need the decisions database opened with { schema: 2 }');
}

/** Array tables of `WorldDecisions` keyed by `[world_id+id]`, and the Dexie table each lives in. */
export const ROW_TABLES = [
  ['factories', 'factory'],
  ['membership_overrides', 'membership_override'],
  ['lines', 'line'],
  ['line_overrides', 'line_override'],
  ['links', 'link'],
  ['storage_roles', 'storage_role'],
  ['audit_dismissals', 'audit_dismissal'],
  ['metric_history', 'metric_history'],
  ['drafts', 'draft'],
] as const;

export type RowTableField = (typeof ROW_TABLES)[number][0];
