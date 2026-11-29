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
} from '@satisfactories/model';

/** Single decisions database (schema-design-step3 §2). */
export const DECISIONS_DB_NAME = 'satisfactories-decisions';

/**
 * Key in the `favorites` table for the app-wide row (`world_id: null`). IndexedDB keys
 * can't be null, so the table uses out-of-line keys: the world id, or this sentinel.
 * It is also the `world_id` that favorites commands carry (see `GLOBAL_SCOPE`).
 */
export const GLOBAL_SCOPE = '__global__';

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

  constructor(name = DECISIONS_DB_NAME, opts?: ConstructorParameters<typeof Dexie>[1]) {
    super(name, opts);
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
    ];
  }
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
