export {
  DecisionsDb,
  DECISIONS_DB_NAME,
  GLOBAL_SCOPE,
  DECISIONS_DEXIE_SCHEMA_DEFAULT,
  PLAN_STORES,
  NewerSchemaError,
  requirePlanSchema,
  type DecisionsSchema,
  type DecisionsDbOptions,
  type StoredCommand,
  type CheckpointRow,
} from './db';
export {
  readPlanRows,
  replacePlanRows,
  deletePlanRows,
  writeBackupV1,
  readBackupsV1,
  putPlanMigrationReport,
  readPlanMigrationReport,
} from './planStore';
export {
  createRepository,
  DispatchError,
  type Repository,
  type RepositoryOptions,
  type LoadedDecisions,
  type CommittedInfo,
  type ScopeChange,
} from './repository';
export {
  createUndoHistory,
  undoLabel,
  restorableHash,
  restorableView,
  UNDO_BARRIER_COMMANDS,
  UNDO_MAX_STEPS,
  UNDO_MAX_CHARS,
  type UndoHistory,
  type UndoState,
  type UndoResult,
  type UndoDeps,
} from './undo';
export {
  createDispatcher,
  hashWorld,
  COALESCE_WINDOW_MS,
  COALESCE_MAX_WAIT_MS,
  type Dispatcher,
  type DispatcherOptions,
} from './coalesce';
export { CHECKPOINT_EVERY, CHECKPOINTS_KEPT, latestCheckpoint, commandsAfter } from './checkpoints';
export {
  runFirstBootMigration,
  prepareFromStorage,
  readV10Raw,
  prepareFromV10Json,
  prepareFromV10Value,
  V10_STORAGE_KEY,
  V10_LEGACY_STORAGE_KEY,
  LAST_BACKUP_STORAGE_KEY,
  type MigrationResult,
  type MigrationOptions,
  type ReadOnlyStorage,
  type V10Loader,
  type PreparedV10,
} from './migrate';
export {
  exportAll,
  recordExport,
  exportFilename,
  parseImportFile,
  applyImport,
  importFile,
  EXPORT_EXTENSION,
  type ExportResult,
  type ExportOptions,
  type ExportedSnapshot,
  type SnapshotPort,
  type PreparedImport,
  type ImportFileInput,
} from './exportImport';
export { readStats, hasCommandsSinceExport, exportReminder, EXPORT_REMINDER_DAYS, type DecisionsStats } from './stats';
export { createChangeNotifier, DECISIONS_CHANNEL, type ChangeNotifier, type ChangeMessage } from './broadcast';
export { readAppMeta } from './tables';
export {
  worldForSave,
  saveLinks,
  linkableWorlds,
  planNewWorldFromSave,
  planLinkExistingWorld,
  planUnlinkSave,
  readSaveSource,
  listSaveSources,
  recordSaveSource,
  type EnvelopeFn,
  type LinkPlan,
  type LinkPlanError,
  type NewWorldFromSave,
  type UnlinkPlan,
  type UnlinkPlanError,
  type SaveSource,
} from './saveLink';
